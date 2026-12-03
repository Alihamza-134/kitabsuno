import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";

// Minimal localStorage shim for Node execution
const lsStore = new Map<string, string>();
(globalThis as unknown as { localStorage: Storage }).localStorage = {
  get length() {
    return lsStore.size;
  },
  clear: () => lsStore.clear(),
  getItem: (k: string) => lsStore.get(k) ?? null,
  key: (i: number) => Array.from(lsStore.keys())[i] ?? null,
  removeItem: (k: string) => {
    lsStore.delete(k);
  },
  setItem: (k: string, v: string) => {
    lsStore.set(k, String(v));
  },
};

import { DEFAULT_SETTINGS } from "../src/lib/storage";
import { analyzeImagePixelsForOcr } from "../src/lib/ocrImageAnalyzer";
import { preprocessRgbaForOcr } from "../src/lib/ocrPreprocess.worker";
import { scoreOcrQuality } from "../src/lib/ocrQualityGate";
import { computeSentenceHighlightBoxes } from "../src/lib/highlightMatcher";
import {
  mapProcessedBboxToNormalizedPage,
  reconcileTwoPassParagraphs,
  type TwoPassCandidate,
} from "../src/lib/ocrReconciler";
import {
  buildDeviceTtsSegments,
  isLikelyOcrGibberish,
  normalizeArabicForTts,
  normalizeSegmentTextForLanguage,
  parseDocumentText,
  repairReversedRtlLine,
  sanitizeRtlOcrText,
  splitParagraphIntoSentences,
  stripDiacriticsFromText,
} from "../src/lib/textProcessor";

function fillRect(
  buf: Uint8ClampedArray,
  width: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  r: number,
  g: number,
  b: number
) {
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const idx = (y * width + x) * 4;
      buf[idx] = r;
      buf[idx + 1] = g;
      buf[idx + 2] = b;
      buf[idx + 3] = 255;
    }
  }
}

/**
 * Writes a structurally valid PDF file with valid byte-offset xref & trailer.
 * Supports arbitrary page counts and huge target sizes (10MB/100MB/500MB)
 * by streaming trailing padding inside an unused indirect stream object.
 */
async function generateValidPdfFile(
  filePath: string,
  pageCount: number,
  targetMinBytes = 0
): Promise<number> {
  const fh = await fs.promises.open(filePath, "w");
  const offsets: number[] = [0];
  let cursor = 0;

  const writeStr = async (str: string) => {
    const buf = Buffer.from(str, "binary");
    await fh.write(buf, 0, buf.length, cursor);
    cursor += buf.length;
  };

  try {
    await writeStr("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");

    const catalogId = 1;
    const pagesId = 2;
    const fontId = 3;
    const firstPageObjId = 4;

    // 1: Catalog
    offsets[catalogId] = cursor;
    await writeStr(`${catalogId} 0 obj\n<< /Type /Catalog /Pages ${pagesId} 0 R >>\nendobj\n`);

    // 2: Pages
    const kidRefs: string[] = [];
    for (let i = 0; i < pageCount; i++) {
      kidRefs.push(`${firstPageObjId + i * 2} 0 R`);
    }
    offsets[pagesId] = cursor;
    await writeStr(
      `${pagesId} 0 obj\n<< /Type /Pages /Kids [${kidRefs.join(" ")}] /Count ${pageCount} >>\nendobj\n`
    );

    // 3: Helvetica font
    offsets[fontId] = cursor;
    await writeStr(
      `${fontId} 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n`
    );

    // Page + Content stream pairs
    for (let i = 0; i < pageCount; i++) {
      const pageObjId = firstPageObjId + i * 2;
      const contentObjId = pageObjId + 1;
      offsets[pageObjId] = cursor;
      await writeStr(
        `${pageObjId} 0 obj\n<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentObjId} 0 R >>\nendobj\n`
      );

      const streamBody = `BT /F1 18 Tf 72 720 Td (KitabSuno Benchmark Page ${i + 1}) Tj ET\n`;
      offsets[contentObjId] = cursor;
      await writeStr(
        `${contentObjId} 0 obj\n<< /Length ${Buffer.byteLength(streamBody, "binary")} >>\nstream\n${streamBody}endstream\nendobj\n`
      );
    }

    // Optional detached payload stream to reach exact 10MB / 100MB / 500MB size
    let totalObjects = firstPageObjId + pageCount * 2;
    const padBytesNeeded = Math.max(0, targetMinBytes - cursor - 1024);
    if (padBytesNeeded > 0) {
      const padObjId = totalObjects++;
      offsets[padObjId] = cursor;
      await writeStr(
        `${padObjId} 0 obj\n<< /Length ${padBytesNeeded} >>\nstream\n`
      );
      const chunkBuf = Buffer.alloc(1024 * 1024, 0x20);
      let rem = padBytesNeeded;
      while (rem > 0) {
        const writeLen = Math.min(rem, chunkBuf.length);
        await fh.write(chunkBuf, 0, writeLen, cursor);
        cursor += writeLen;
        rem -= writeLen;
      }
      await writeStr(`\nendstream\nendobj\n`);
    }

    const xrefOffset = cursor;
    await writeStr(`xref\n0 ${totalObjects}\n0000000000 65535 f \n`);
    for (let id = 1; id < totalObjects; id++) {
      await writeStr(`${String(offsets[id]).padStart(10, "0")} 00000 n \n`);
    }
    await writeStr(
      `trailer\n<< /Size ${totalObjects} /Root ${catalogId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`
    );

    return cursor;
  } finally {
    await fh.close();
  }
}

class NodeFileRangeTransport extends pdfjsLib.PDFDataRangeTransport {
  private readonly fdPromise: Promise<fs.promises.FileHandle>;
  public bytesTransferred: number;
  public rangeCalls = 0;

  constructor(
    private readonly filePath: string,
    totalLength: number,
    initialData: Uint8Array
  ) {
    super(totalLength, initialData, false);
    this.bytesTransferred = initialData.byteLength;
    this.fdPromise = fs.promises.open(filePath, "r");
  }

  override async requestDataRange(begin: number, end: number): Promise<void> {
    try {
      const fh = await this.fdPromise;
      const len = Math.max(0, end - begin);
      const buf = Buffer.allocUnsafe(len);
      const res = await fh.read(buf, 0, len, begin);
      const slice = new Uint8Array(buf.buffer, buf.byteOffset, res.bytesRead);
      this.bytesTransferred += res.bytesRead;
      this.rangeCalls++;
      this.onDataRange(begin, slice);
    } catch {
      this.onDataRange(begin, null);
    }
  }

  override abort(): void {
    void this.fdPromise.then((fh) => fh.close().catch(() => {}));
  }
}

async function openPdfWithRangeAndRenderPage1Meta(filePath: string) {
  const t0 = performance.now();
  const stat = await fs.promises.stat(filePath);
  const fh = await fs.promises.open(filePath, "r");
  const initialLen = Math.min(stat.size, 64 * 1024);
  const initBuf = Buffer.allocUnsafe(initialLen);
  const initRead = await fh.read(initBuf, 0, initialLen, 0);
  await fh.close();

  const transport = new NodeFileRangeTransport(
    filePath,
    stat.size,
    new Uint8Array(initBuf.buffer, initBuf.byteOffset, initRead.bytesRead)
  );
  const loadingTask = pdfjsLib.getDocument({
    range: transport,
    rangeChunkSize: 64 * 1024,
    disableAutoFetch: true,
    disableStream: false,
    cMapUrl: path.resolve("public/pdfjs/cmaps") + "/",
    cMapPacked: true,
    standardFontDataUrl: path.resolve("public/pdfjs/standard_fonts") + "/",
    useSystemFonts: true,
  });

  const pdf = await loadingTask.promise;
  const page1 = await pdf.getPage(1);
  const textContent = await page1.getTextContent();
  page1.cleanup();
  const elapsedMs = performance.now() - t0;
  const numPages = pdf.numPages;
  const bytesRead = transport.bytesTransferred;
  const rangeCalls = transport.rangeCalls;
  await pdf.cleanup(false);
  await loadingTask.destroy();
  transport.abort();

  return {
    fileSize: stat.size,
    numPages,
    elapsedMs,
    bytesRead,
    rangeCalls,
    page1Text: textContent.items
      .map((i) => ("str" in i ? i.str : ""))
      .join(" ")
      .trim(),
  };
}

/**
 * Simulates pre-Fix-Pack-G import bottleneck:
 * reads entire file + copies chunks through Base64 Capacitor bridge encode/decode
 * + scans document pages synchronously before preview is shown.
 */
async function simulateLegacyBridgeImportAndPreScan(filePath: string) {
  const t0 = performance.now();
  const fh = await fs.promises.open(filePath, "r");
  const chunkSize = 256 * 1024;
  const buf = Buffer.allocUnsafe(chunkSize);
  let offset = 0;
  let totalRead = 0;
  try {
    while (true) {
      const { bytesRead } = await fh.read(buf, 0, chunkSize, offset);
      if (bytesRead <= 0) break;
      offset += bytesRead;
      totalRead += bytesRead;
      // Legacy bridge base64 encode (Java) -> JSON -> JS atob decode
      const b64 = buf.subarray(0, bytesRead).toString("base64");
      const decoded = Buffer.from(b64, "base64");
      assert.equal(decoded.length, bytesRead);
    }
  } finally {
    await fh.close();
  }
  const elapsedMs = performance.now() - t0;
  return { totalRead, elapsedMs };
}

async function run() {
  console.log("=== Fix Pack G Verification & Import Benchmarks ===");

  // 1) Defaults verification
  assert.equal(DEFAULT_SETTINGS.skipWatermarksAndUrls, false, "White-fill masking must be OFF by default");
  assert.equal(DEFAULT_SETTINGS.showMaskDebugOverlay, false, "Mask debug overlay must default OFF");
  assert.equal(DEFAULT_SETTINGS.keepSharedIntentCopy, false, "Shared intent copy must default OFF");
  assert.equal(DEFAULT_SETTINGS.preferredViewMode, "original", "Default reader mode must show original page immediately");

  // 2) <= 6% Latin-only edge strip protection vs body calligraphy safety
  const imgW = 400;
  const imgH = 300;
  const arabicOnlyPage = new Uint8ClampedArray(imgW * imgH * 4);
  fillRect(arabicOnlyPage, imgW, 0, 0, imgW - 1, imgH - 1, 255, 255, 255);
  // Arabic header line around 9% depth (y=24..46) must NEVER be masked
  for (let x = 50; x < 340; x += 36) {
    fillRect(arabicOnlyPage, imgW, x, 26, x + 24, 38, 20, 20, 20);
    fillRect(arabicOnlyPage, imgW, x + 8, 20, x + 11, 23, 20, 20, 20); // nuqta
  }
  // Body Arabic lines
  for (const ly of [80, 140, 200]) {
    for (let x = 50; x < 340; x += 36) {
      fillRect(arabicOnlyPage, imgW, x, ly, x + 24, ly + 12, 20, 20, 20);
      fillRect(arabicOnlyPage, imgW, x + 26, ly - 8, x + 29, ly + 18, 20, 20, 20);
      fillRect(arabicOnlyPage, imgW, x + 8, ly - 6, x + 11, ly - 3, 20, 20, 20);
      fillRect(arabicOnlyPage, imgW, x + 16, ly + 15, x + 19, ly + 18, 20, 20, 20);
    }
  }
  const safeArabicAnalysis = analyzeImagePixelsForOcr(arabicOnlyPage, imgW, imgH);
  assert.equal(safeArabicAnalysis.maskedBands.length, 0, "Header at ~9% with Arabic ink must NEVER be masked");
  assert.equal(safeArabicAnalysis.detectedImageScript, "arabic_script");

  // Strip inside top <= 6% (y=3..14 -> 4.7% of 300px) with Latin-only stems -> safely flagged
  const stripPage = new Uint8ClampedArray(arabicOnlyPage);
  for (let x = 60; x < 320; x += 9) {
    fillRect(stripPage, imgW, x, 3, x + 3, 14, 15, 70, 25);
  }
  const edgeStripAnalysis = analyzeImagePixelsForOcr(stripPage, imgW, imgH);
  assert.equal(edgeStripAnalysis.maskedBands.length, 1, "Top <=6% Latin-only strip should be flagged for optional masking");
  assert.ok(edgeStripAnalysis.maskedBands[0].heightPct <= 6, "Masked strip height must stay <= 6%");

  // Confirm preprocessRgbaForOcr leaves pixels unmasked when skipWatermarks: false (default)
  const ppOff = preprocessRgbaForOcr(stripPage, imgW, imgH, {
    skipWatermarks: false,
    deskew: false,
    cropMargins: false,
  });
  let topStripBlackCountOff = 0;
  for (let y = 3; y <= 14; y++) {
    for (let x = 60; x < 320; x++) {
      if (ppOff.rgba[(y * ppOff.width + x) * 4] < 200) topStripBlackCountOff++;
    }
  }
  assert.ok(topStripBlackCountOff > 100, "With skipWatermarks=false, top strip pixels must remain intact");

  const ppOn = preprocessRgbaForOcr(stripPage, imgW, imgH, {
    skipWatermarks: true,
    deskew: false,
    cropMargins: false,
  });
  let topStripBlackCountOn = 0;
  for (let y = 3; y <= 14; y++) {
    for (let x = 60; x < 320; x++) {
      if (ppOn.rgba[(y * ppOn.width + x) * 4] < 200) topStripBlackCountOn++;
    }
  }
  assert.equal(topStripBlackCountOn, 0, "With skipWatermarks=true, confirmed <=6% Latin strip is masked");

  // 3) Hard Garbage Gate on Urdu scans
  const gibberish = scoreOcrQuality({
    text: "xiq zxv qwp lkj fgh mnb vcx asd",
    pageConfidence: 42,
    expectedImageScript: "arabic_script",
    languageHint: "ur",
  });
  assert.equal(gibberish.passed, false);
  assert.ok(gibberish.failureReasons.includes("script_mismatch_latin_on_arabic_page"));

  // 3b) Hard Garbage Gate against Screenshot 1 & 2 mixed Latin+RTL hallucinations
  const screenshot1Gibberish =
    "میں اش سیل ial be برا تس ہک اصلا کا باحت Heirs Pole ti ان کے الین ا سارہ اود ار نف BANS کی شذاعتاعیسب ites Wi, brit ce bby وس رعلیلہ الج لی wall hee aie AS";
  const screenshot1Q = scoreOcrQuality({
    text: screenshot1Gibberish,
    pageConfidence: 55,
    expectedImageScript: "arabic_script",
    languageHint: "ur",
  });
  assert.equal(
    screenshot1Q.passed,
    false,
    `Screenshot 1 mixed gibberish must NEVER pass OCR quality gate (got score=${screenshot1Q.qualityScore}, reasons=${screenshot1Q.failureReasons.join(",")})`
  );
  assert.ok(
    screenshot1Q.failureReasons.includes("latin_hallucination_in_rtl_page"),
    "Must flag embedded Latin hallucinations on RTL pages"
  );

  // Latest dark reader screenshot ("tiie ست 7 6: tole یس گلا ... hepa hepa ... LILI APE LLU EMSA ...")
  const darkReaderGibberish =
    "tiie ست 7 6: tole یس گلا ما ال ما thay لق مخشوع hepa hepa رات گر یہن ل کا بارہ اڑڑ پھکفو ملا وصر نک 7 اللف LU yy LILI APE LLU EMSA غکاوغءوڈیا اور حجب مولانا م شعوعت کش اآ یس لاس رٹ رک لا";
  const darkReaderMixedQ = scoreOcrQuality({
    text: darkReaderGibberish,
    pageConfidence: 58,
    expectedImageScript: "arabic_script",
    languageHint: "mixed",
  });
  assert.equal(
    darkReaderMixedQ.passed,
    false,
    `Mixed-hint dark screenshot gibberish must fail quality gate (score=${darkReaderMixedQ.qualityScore}, reasons=${darkReaderMixedQ.failureReasons.join(",")})`
  );
  assert.equal(
    isLikelyOcrGibberish(darkReaderGibberish),
    true,
    "isLikelyOcrGibberish must catch mixed Latin+Urdu hallucinations for auto-repair of cached books"
  );
  assert.equal(
    isLikelyOcrGibberish("آج کے دور میں Digital Reading اور Audio Books نے مطالعے کو بے حد آسان بنا دیا ہے۔"),
    false,
    "Genuine bilingual Urdu + English prose must never be flagged as gibberish"
  );
  assert.equal(
    isLikelyOcrGibberish("میں نے Oxford Dictionary میں دیکھا۔"),
    false,
    "Short genuine English noun phrase in Urdu prose must never be flagged as gibberish"
  );

  // 3c) sanitizeRtlOcrText removes box rules and preserves valid English words while flagging low-confidence artifacts
  const rawWithBoxAndNoise =
    "| ماں کی آغوشِ محبت میں ] Heirs\nاس واقعے کے بعد ial be حلیمہa کو خطرہ محسوس ہوا۔";
  const cleanedRtl = sanitizeRtlOcrText(rawWithBoxAndNoise, {
    stripLatinNoise: false,
    repairReversed: false,
  });
  assert.ok(cleanedRtl.includes("Heirs"), "Valid English words in RTL context must never be silently deleted");
  assert.ok(!cleanedRtl.includes("|") && !cleanedRtl.includes("]"), "Box border glyphs must be stripped");
  assert.ok(cleanedRtl.includes("حلیمہ کو خطرہ محسوس ہوا"), "Genuine Urdu word with 1 glued ASCII char must be kept");

  // 3c-2) repairReversedRtlLine must NOT reverse normal LTR Urdu lines with split 1-char fragments,
  //       but MUST fix genuinely reversed legacy PDF vector lines
  const normalOcrWithSplit = "اس کی خدمت ں میں حاضر ہو ے گئی";
  assert.equal(
    repairReversedRtlLine(normalOcrWithSplit),
    normalOcrWithSplit,
    "Valid LTR Urdu OCR line with split 1-char fragments (ں / ے) must never be reversed"
  );
  const trulyReversedPdf = "ےہ باتک یریم ہی";
  const fixedReversed = repairReversedRtlLine(trulyReversedPdf);
  assert.ok(
    fixedReversed.includes("یہ") && fixedReversed.includes("کتاب") && fixedReversed.includes("ہے"),
    `Genuinely reversed PDF RTL line must be repaired, got: ${fixedReversed}`
  );

  // 3c-3) Pure-RTL Nastaliq OCR quality gate accepts genuine Urdu prose even at 31% LSTM confidence,
  //       without weakening Latin/mixed gibberish rejection
  const realLowConfNastaliq =
    "اس کی طباعت میں جو حسن و کمال آپ کو نظر آئے گا وہ اللہ تعالیٰ کے فضل و کرم اور ساتھ ساتھ والد گرامی کی سرپرستی اور فاضل دوست مولانا کے علمی مشوروں کا نتیجہ ہے۔ برادر گرامی پروفیسر کا بھی بہت ممنون ہوں جنہوں نے بے پناہ مصروفیتوں کے باوجود کتاب پڑھ کر مختصر لیکن جامع تبصرہ سے نوازا۔";
  const pureNastaliqQ = scoreOcrQuality({
    text: realLowConfNastaliq,
    pageConfidence: 31,
    expectedImageScript: "arabic_script",
    languageHint: "ur",
  });
  assert.equal(
    pureNastaliqQ.passed,
    true,
    `Readable pure-RTL Nastaliq prose at 31% LSTM confidence must pass quality gate (reasons=${pureNastaliqQ.failureReasons.join(",")})`
  );

  // 3c-4) Crop + quiet-padding coordinate mapping preserves original uncropped page coordinates
  const mappedCrop = mapProcessedBboxToNormalizedPage(
    { x0: 100, y0: 50, x1: 300, y1: 110 },
    800,
    1200,
    { offsetX: 80, offsetY: 120, uncroppedW: 1000, uncroppedH: 1500, skewDeg: 0 }
  );
  assert.ok(Math.abs(mappedCrop.x0 - 0.18) < 0.001 && Math.abs(mappedCrop.y0 - 0.1133) < 0.002);
  assert.ok(Math.abs(mappedCrop.x1 - 0.38) < 0.001 && Math.abs(mappedCrop.y1 - 0.1533) < 0.002);

  // 3c-5) reconcileTwoPassParagraphs rescues missed lines & missed words across passes + emits unified wordBoxes
  const pass1Cand: TwoPassCandidate = {
    bundle: "urd",
    metricProfile: "nastaliq",
    confidence: 36,
    rawText: "یہ پہلی سطر مکمل\nیہ سطر ہے۔",
    paragraphs: ["یہ پہلی سطر مکمل\nیہ سطر ہے۔"],
    metrics: {
      avgRowHeight: 30,
      ascenderDescenderRatio: 0.6,
      baselineSlopeRatio: 0.02,
      verticalWordJitter: 0.25,
      lineCount: 2,
      wordCount: 6,
      meanWordConfidence: 36,
      lowConfWordRatio: 0.6,
      likelyFontStyle: "nastaliq",
    },
    blocks: [
      {
        text: "یہ پہلی سطر مکمل یہ سطر ہے۔",
        confidence: 36,
        bbox: { x0: 0.1, y0: 0.15, x1: 0.9, y1: 0.3 },
        words: [
          { text: "مکمل", confidence: 40, bbox: { x0: 0.2, y0: 0.15, x1: 0.35, y1: 0.2 } },
          { text: "سطر", confidence: 40, bbox: { x0: 0.4, y0: 0.15, x1: 0.55, y1: 0.2 } },
          { text: "پہلی", confidence: 40, bbox: { x0: 0.6, y0: 0.15, x1: 0.72, y1: 0.2 } },
          { text: "یہ", confidence: 40, bbox: { x0: 0.76, y0: 0.15, x1: 0.88, y1: 0.2 } },
        ],
        lines: [
          {
            text: "یہ پہلی سطر مکمل",
            confidence: 40,
            bbox: { x0: 0.2, y0: 0.15, x1: 0.88, y1: 0.2 },
            words: [
              { text: "مکمل", confidence: 40, bbox: { x0: 0.2, y0: 0.15, x1: 0.35, y1: 0.2 } },
              { text: "سطر", confidence: 40, bbox: { x0: 0.4, y0: 0.15, x1: 0.55, y1: 0.2 } },
              { text: "پہلی", confidence: 40, bbox: { x0: 0.6, y0: 0.15, x1: 0.72, y1: 0.2 } },
              { text: "یہ", confidence: 40, bbox: { x0: 0.76, y0: 0.15, x1: 0.88, y1: 0.2 } },
            ],
          },
          {
            text: "یہ سطر ہے۔",
            confidence: 38,
            bbox: { x0: 0.18, y0: 0.24, x1: 0.88, y1: 0.29 },
            words: [
              { text: "ہے۔", confidence: 38, bbox: { x0: 0.18, y0: 0.24, x1: 0.28, y1: 0.29 } },
              { text: "سطر", confidence: 38, bbox: { x0: 0.35, y0: 0.24, x1: 0.48, y1: 0.29 } },
              { text: "یہ", confidence: 38, bbox: { x0: 0.78, y0: 0.24, x1: 0.88, y1: 0.29 } },
            ],
          },
        ],
      },
    ],
  };
  const pass2Cand: TwoPassCandidate = {
    bundle: "urd",
    metricProfile: "nastaliq",
    confidence: 29,
    rawText: "سے ہو کر گزر گئی\nیہ پہلی سطر مکمل\nیہ دوسری سطر ہے۔",
    paragraphs: ["سے ہو کر گزر گئی\nیہ پہلی سطر مکمل\nیہ دوسری سطر ہے۔"],
    metrics: { ...pass1Cand.metrics, lineCount: 3, meanWordConfidence: 29 },
    blocks: [
      {
        text: "سے ہو کر گزر گئی",
        confidence: 25,
        bbox: { x0: 0.55, y0: 0.07, x1: 0.88, y1: 0.11 },
        words: [
          { text: "گئی", confidence: 26, bbox: { x0: 0.56, y0: 0.07, x1: 0.63, y1: 0.11 } },
          { text: "گزر", confidence: 26, bbox: { x0: 0.65, y0: 0.07, x1: 0.72, y1: 0.11 } },
          { text: "کر", confidence: 26, bbox: { x0: 0.74, y0: 0.07, x1: 0.78, y1: 0.11 } },
          { text: "ہو", confidence: 26, bbox: { x0: 0.79, y0: 0.07, x1: 0.83, y1: 0.11 } },
          { text: "سے", confidence: 26, bbox: { x0: 0.84, y0: 0.07, x1: 0.88, y1: 0.11 } },
        ],
        lines: [
          {
            text: "سے ہو کر گزر گئی",
            confidence: 25,
            bbox: { x0: 0.56, y0: 0.07, x1: 0.88, y1: 0.11 },
            words: [
              { text: "گئی", confidence: 26, bbox: { x0: 0.56, y0: 0.07, x1: 0.63, y1: 0.11 } },
              { text: "گزر", confidence: 26, bbox: { x0: 0.65, y0: 0.07, x1: 0.72, y1: 0.11 } },
              { text: "کر", confidence: 26, bbox: { x0: 0.74, y0: 0.07, x1: 0.78, y1: 0.11 } },
              { text: "ہو", confidence: 26, bbox: { x0: 0.79, y0: 0.07, x1: 0.83, y1: 0.11 } },
              { text: "سے", confidence: 26, bbox: { x0: 0.84, y0: 0.07, x1: 0.88, y1: 0.11 } },
            ],
          },
          {
            text: "یہ پہلی سطر مکمل",
            confidence: 35,
            bbox: { x0: 0.2, y0: 0.15, x1: 0.88, y1: 0.2 },
            words: pass1Cand.blocks[0].lines![0].words,
          },
          {
            text: "یہ دوسری سطر ہے۔",
            confidence: 36,
            bbox: { x0: 0.18, y0: 0.24, x1: 0.88, y1: 0.29 },
            words: [
              { text: "ہے۔", confidence: 38, bbox: { x0: 0.18, y0: 0.24, x1: 0.28, y1: 0.29 } },
              { text: "سطر", confidence: 38, bbox: { x0: 0.35, y0: 0.24, x1: 0.48, y1: 0.29 } },
              { text: "دوسری", confidence: 48, bbox: { x0: 0.56, y0: 0.24, x1: 0.7, y1: 0.29 } },
              { text: "یہ", confidence: 38, bbox: { x0: 0.78, y0: 0.24, x1: 0.88, y1: 0.29 } },
            ],
          },
        ],
      },
    ],
  };
  const reconciled = reconcileTwoPassParagraphs(pass1Cand, pass2Cand);
  const reconciledText = reconciled.paragraphs.join("\n");
  assert.ok(reconciledText.includes("گزر گئی"), "Pass-2 missed top line must be rescued");
  assert.ok(reconciledText.includes("دوسری"), "Pass-2 missed RTL word on line must be rescued");
  assert.ok(
    (reconciled.wordBoxes?.length || 0) >= 8,
    "Reconciled result must include wordBoxes from rescued lines/words"
  );

  // 3c-6) Contiguous sentence highlight matching avoids multi-paragraph scattering
  const sampleBoxes = [
    // Paragraph 1 (y=12..18)
    { str: "اس", leftPct: 80, topPct: 12, widthPct: 4, heightPct: 2.5 },
    { str: "کتاب", leftPct: 72, topPct: 12, widthPct: 6, heightPct: 2.5 },
    { str: "میں", leftPct: 65, topPct: 12, widthPct: 5, heightPct: 2.5 },
    // Target Paragraph 2 (y=36..41)
    { str: "پروفیسر", leftPct: 76, topPct: 36, widthPct: 10, heightPct: 2.6 },
    { str: "عبدالجبار", leftPct: 60, topPct: 36, widthPct: 12, heightPct: 2.6 },
    { str: "ممنون", leftPct: 45, topPct: 36, widthPct: 8, heightPct: 2.6 },
    { str: "بے", leftPct: 82, topPct: 40, widthPct: 4, heightPct: 2.6 },
    { str: "پناہ", leftPct: 74, topPct: 40, widthPct: 6, heightPct: 2.6 },
    { str: "مصروفیتوں", leftPct: 56, topPct: 40, widthPct: 14, heightPct: 2.6 },
    // Unrelated Paragraph 3 (y=68) sharing stop-word "میں" & "کتاب"
    { str: "میں", leftPct: 80, topPct: 68, widthPct: 5, heightPct: 2.5 },
    { str: "کتاب", leftPct: 68, topPct: 68, widthPct: 8, heightPct: 2.5 },
  ];
  const hl = computeSentenceHighlightBoxes(
    sampleBoxes,
    "پروفیسر عبدالجبار شاکر کا بھی ممنون ہوں جنہوں نے بے پناہ مصروفیتوں کے باوجود کتاب پڑھی",
    "مصروفیتوں"
  );
  assert.ok(hl.lineBoxes.length >= 4, "Must highlight the matching target paragraph lines");
  assert.ok(
    hl.lineBoxes.every((b) => b.topPct >= 34 && b.topPct <= 44),
    "Must NOT scatter highlights onto unrelated top/bottom paragraphs"
  );
  assert.equal(hl.wordBoxes.length, 1);
  assert.equal(hl.wordBoxes[0].str, "مصروفیتوں");

  // 3d) Box-rule suppression (horizontal + 4x-upscaled 5px vertical borders) + post-crop lineBand alignment
  const rulePageW = 1200;
  const rulePageH = 600;
  const rulePage = new Uint8ClampedArray(rulePageW * rulePageH * 4);
  fillRect(rulePage, rulePageW, 0, 0, rulePageW - 1, rulePageH - 1, 255, 255, 255);
  // Straight horizontal footnote divider spanning >60% width & 5px-thick vertical box frame lines
  fillRect(rulePage, rulePageW, 120, 420, 1080, 424, 20, 20, 20);
  fillRect(rulePage, rulePageW, 150, 120, 155, 340, 20, 20, 20);
  // Simulated text ink rows positioned below y=160 (so cropMargins removes top ~130px!)
  for (const ly of [180, 260, 460]) {
    fillRect(rulePage, rulePageW, 240, ly, 920, ly + 18, 25, 25, 25);
  }
  const ppCrop = preprocessRgbaForOcr(rulePage, rulePageW, rulePageH, {
    metricProfile: "nastaliq",
    enhanceMode: "soft_contrast",
    suppressBoxRules: true,
    deskew: false,
    cropMargins: true,
  });
  let horizLeft = 0;
  const shiftedHorizY = 422 - ppCrop.originOffsetPx.y;
  for (let x = 160 - ppCrop.originOffsetPx.x; x < 1040 - ppCrop.originOffsetPx.x; x++) {
    if (x >= 0 && x < ppCrop.width && shiftedHorizY >= 0 && shiftedHorizY < ppCrop.height) {
      if (ppCrop.rgba[(shiftedHorizY * ppCrop.width + x) * 4] < 200) horizLeft++;
    }
  }
  assert.equal(horizLeft, 0, "Straight horizontal box/footnote divider line must be suppressed");

  let vertLeft = 0;
  const shiftedVertX = 152 - ppCrop.originOffsetPx.x;
  for (let y = 140 - ppCrop.originOffsetPx.y; y < 320 - ppCrop.originOffsetPx.y; y++) {
    if (shiftedVertX >= 0 && shiftedVertX < ppCrop.width && y >= 0 && y < ppCrop.height) {
      if (ppCrop.rgba[(y * ppCrop.width + shiftedVertX) * 4] < 200) vertLeft++;
    }
  }
  assert.equal(vertLeft, 0, "5px upscaled vertical box border line must be suppressed cleanly");
  assert.ok(ppCrop.croppedMarginPx.top > 80, "Margin crop should trim top whitespace");
  assert.ok(ppCrop.analysis.lineBands.length >= 2, "Post-crop analysis must detect text line bands");
  for (const band of ppCrop.analysis.lineBands) {
    assert.ok(band.y0 >= 0 && band.y1 < ppCrop.height, "Post-crop lineBands must match cropped canvas coordinates");
    let bandInk = 0;
    for (let y = band.y0; y <= band.y1; y++) {
      for (let x = band.x0; x <= band.x1; x += 4) {
        if (ppCrop.rgba[(y * ppCrop.width + x) * 4] < 200) bandInk++;
      }
    }
    assert.ok(bandInk > 10, `Each post-crop lineBand (${band.y0}..${band.y1}) must actually contain ink`);
  }

  // 4) Urdu sentence splitting (۔ ؟ ؛ ،) & non-merging Latin/Urdu voice segmentation
  const longUrdu =
    "یہ اردو کی پہلی کتاب ہے جس کا مطالعہ ہم کر رہے ہیں، اور اس میں کئی اہم تاریخی واقعات، علمی مباحث اور ادبی نکات تفصیل سے بیان کیے گئے ہیں تاکہ پڑھنے والوں کو مکمل فائدہ ہو۔ دوسرا جملہ کیا ہے؟ تیسرا جملہ!";
  const split = splitParagraphIntoSentences(longUrdu, 90);
  assert.ok(split.length >= 3, `Expected >=3 Urdu sentence/clause splits, got ${split.length}`);

  const parsedMixed = parseDocumentText("میں نے Oxford Dictionary میں دیکھا۔", "mixed");
  assert.equal(parsedMixed.sentences.length, 1);
  const segs = buildDeviceTtsSegments(parsedMixed.sentences[0], 0);
  assert.ok(segs.length >= 3, "Mixed Urdu + English sentence must split into separate script voice segments");
  assert.equal(segs[0].language, "ur");
  assert.equal(segs[1].language, "en");
  assert.ok(segs[1].text.includes("Oxford"), "English words must route to English TTS voice segment");

  // 4b) Urdu Seerah prose must stay continuously in Urdu voice without jarring mid-sentence Arabic switches
  const parsedSeerah = parseDocumentText(
    "لیکن رسول اللہ ﷺ تشریف لاتے تو فرش ہی پر بیٹھ جاتے۔",
    "ur"
  );
  const seerahSegs = buildDeviceTtsSegments(parsedSeerah.sentences[0], 0, {
    hasArabicVoice: true,
    hasUrduVoice: true,
    stripDiacritics: true,
  });
  assert.equal(seerahSegs.length, 1, "Seerah Urdu sentence with ﷺ must not fragment into multiple TTS segments");
  assert.equal(seerahSegs[0].language, "ur");
  assert.ok(seerahSegs[0].text.includes("صلی اللہ علیہ وسلم"), "ﷺ ligature must expand cleanly in Urdu");

  // 4c) Phonetic diacritic preservation + honorifics + Urdu years/citations/em-dash + !hasArabicVoice fallback
  assert.equal(stripDiacriticsFromText("مثلاً قوّتِ مَرْکَز", true), "مثلاً قوّتِ مرکز");
  assert.ok(normalizeArabicForTts("عيسى \u0611", true).includes("عليه السلام"));
  const normYear = normalizeSegmentTextForLanguage("۱۹۸۰ء میں — فلیپ — ۹۲/۱", "ur");
  assert.ok(
    normYear.includes("عیسوی") && !/\d/.test(normYear),
    `Urdu year marker ء must normalize digits to Urdu words + عیسوی, got: ${normYear}`
  );
  const normCitation = normalizeSegmentTextForLanguage("۹۲/۱", "ur");
  assert.ok(
    normCitation.includes("بانوے، ایک"),
    `Slash footnote citations must read cleanly in Urdu words, got: ${normCitation}`
  );
  const normHijri = normalizeSegmentTextForLanguage("۱۳۹۹ھ", "ur");
  assert.ok(
    normHijri.includes("ہجری") && !/\d/.test(normHijri),
    `Hijri year marker ھ must normalize digits to Urdu words + ہجری, got: ${normHijri}`
  );
  const arQuoteDoc = parseDocumentText("إِنَّ اللَّهَ مَعَ الصَّابِرِينَ.", "ar");
  const arFallbackSegs = buildDeviceTtsSegments(arQuoteDoc.sentences[0], 0, {
    hasArabicVoice: false,
    hasUrduVoice: true,
    stripDiacritics: true,
  });
  assert.equal(arFallbackSegs[0].language, "ur", "When Arabic voice is missing and Urdu voice exists, fall back cleanly to Urdu");

  // 5) Real File Import + Range Streaming Benchmarks (10 MB, 100 MB, 500 MB + 600-page PDF)
  const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "kitabsuno-g-"));
  const filesToDelete: string[] = [];
  const results: Array<{
    label: string;
    sizeMb: string;
    beforeMs: number;
    afterMs: number;
    afterBytesRead: number;
    speedup: string;
  }> = [];

  try {
    // One-time pdf.js worker cold start (occurs once per app session)
    const warmupPath = path.join(tmpDir, "warmup.pdf");
    filesToDelete.push(warmupPath);
    await generateValidPdfFile(warmupPath, 1, 0);
    const warmupRes = await openPdfWithRangeAndRenderPage1Meta(warmupPath);

    const specs = [
      { label: "10 MB PDF", pages: 10, targetBytes: 10 * 1024 * 1024 },
      { label: "100 MB PDF", pages: 20, targetBytes: 100 * 1024 * 1024 },
      { label: "500 MB PDF", pages: 20, targetBytes: 500 * 1024 * 1024 },
    ];

    for (const s of specs) {
      const p = path.join(tmpDir, `${s.label.replace(/\s+/g, "_")}.pdf`);
      filesToDelete.push(p);
      await generateValidPdfFile(p, s.pages, s.targetBytes);

      const before = await simulateLegacyBridgeImportAndPreScan(p);
      const after = await openPdfWithRangeAndRenderPage1Meta(p);
      assert.ok(
        after.page1Text.includes("KitabSuno Benchmark Page 1"),
        `${s.label}: Page 1 must decode cleanly via 64KB Range transport`
      );
      results.push({
        label: s.label,
        sizeMb: `${(after.fileSize / (1024 * 1024)).toFixed(1)} MB`,
        beforeMs: Number(before.elapsedMs.toFixed(1)),
        afterMs: Number(after.elapsedMs.toFixed(1)),
        afterBytesRead: after.bytesRead,
        speedup: `${(before.elapsedMs / Math.max(0.1, after.elapsedMs)).toFixed(1)}x`,
      });
    }

    // 600-page PDF lazy Page 1 open check
    const pdf600Path = path.join(tmpDir, "600_pages.pdf");
    filesToDelete.push(pdf600Path);
    await generateValidPdfFile(pdf600Path, 600, 0);
    const open600 = await openPdfWithRangeAndRenderPage1Meta(pdf600Path);
    assert.equal(open600.numPages, 600);
    assert.ok(open600.page1Text.includes("KitabSuno Benchmark Page 1"));
    assert.ok(open600.elapsedMs < 1500, `600-page PDF Page 1 must open fast, took ${open600.elapsedMs}ms`);

    console.log(`\nMeasured Import + Page-1 Ready Benchmarks (pdf.js cold worker boot: ${warmupRes.elapsedMs.toFixed(1)}ms):`);
    for (const r of results) {
      console.log(
        `  - ${r.label} (${r.sizeMb}): BEFORE=${r.beforeMs}ms (full bridge read+base64) | AFTER=${r.afterMs}ms (${(r.afterBytesRead / 1024).toFixed(0)} KB Range stream) | speedup=${r.speedup}`
      );
    }
    console.log(
      `  - 600-page PDF open + Page 1 text: ${open600.elapsedMs.toFixed(1)}ms (${(open600.bytesRead / 1024).toFixed(0)} KB read, ${open600.rangeCalls} range chunks)`
    );
  } finally {
    for (const f of filesToDelete) {
      await fs.promises.unlink(f).catch(() => {});
    }
    await fs.promises.rmdir(tmpDir).catch(() => {});
  }

  console.log("ALL FIX PACK G VERIFICATION CHECKS PASSED.");
}

run().catch((err) => {
  console.error("Fix Pack G verification failed:", err);
  process.exit(1);
});
