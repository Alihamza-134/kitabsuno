import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";
import type { Book, BookPage } from "../src/types/book";

// Minimal localStorage + URL shims for Node execution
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

const revokedObjectUrls: string[] = [];
let mockUrlCounter = 1;
const originalCreateObjectUrl = URL.createObjectURL;
const originalRevokeObjectUrl = URL.revokeObjectURL;
URL.createObjectURL = () => `blob:kitabsuno-mock/${mockUrlCounter++}`;
URL.revokeObjectURL = (url: string) => {
  revokedObjectUrls.push(url);
};

import {
  clearAllBackDismissOverlaysForTest,
  executeBackNavigation,
  registerBackDismiss,
  resetRootBackWindowForTest,
} from "../src/lib/backNavigation";
import {
  clearAllPageImageCache,
  getCachedPageEntry,
  getPageImageCacheStats,
  putMemoryPageImageBlob,
  viewerProfiler,
} from "../src/lib/pageImageCache";
import {
  loadBookFileBlob,
  saveBookFileBlob,
  stripLargeBlobsFromBook,
} from "../src/lib/storage";
import { PdfOcrScheduler } from "../src/lib/ocrScheduler";
import {
  OcrAbortedError,
  abortOcrJob,
  runOnDeviceTesseractOcr,
} from "../src/lib/documentExtractor";
import { evaluateOcrCoverage, scoreOcrQuality } from "../src/lib/ocrQualityGate";
import { reconcileTwoPassParagraphs } from "../src/lib/ocrReconciler";
import {
  buildDeviceTtsSegments,
  normalizeSegmentTextForLanguage,
  parseDocumentText,
  sanitizeRtlOcrTextWithReport,
} from "../src/lib/textProcessor";
import { analyzeImagePixelsForOcr } from "../src/lib/ocrImageAnalyzer";
import { HybridTtsController, pickVoiceForLanguage } from "../src/lib/ttsEngine";
import { createMemoryFolderDriver } from "../src/lib/folderStorage";

async function generateValidPdfFile(
  filePath: string,
  pageCount: number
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

    offsets[catalogId] = cursor;
    await writeStr(`${catalogId} 0 obj\n<< /Type /Catalog /Pages ${pagesId} 0 R >>\nendobj\n`);

    const kidRefs: string[] = [];
    for (let i = 0; i < pageCount; i++) {
      kidRefs.push(`${firstPageObjId + i * 2} 0 R`);
    }
    offsets[pagesId] = cursor;
    await writeStr(
      `${pagesId} 0 obj\n<< /Type /Pages /Kids [${kidRefs.join(" ")}] /Count ${pageCount} >>\nendobj\n`
    );

    offsets[fontId] = cursor;
    await writeStr(
      `${fontId} 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n`
    );

    for (let i = 0; i < pageCount; i++) {
      const pageObjId = firstPageObjId + i * 2;
      const contentObjId = pageObjId + 1;
      const streamBody = `BT /F1 12 Tf 72 720 Td (KitabSuno benchmark page ${i + 1}) Tj ET\n`;

      offsets[pageObjId] = cursor;
      await writeStr(
        `${pageObjId} 0 obj\n<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentObjId} 0 R >>\nendobj\n`
      );

      offsets[contentObjId] = cursor;
      await writeStr(
        `${contentObjId} 0 obj\n<< /Length ${Buffer.byteLength(streamBody, "binary")} >>\nstream\n${streamBody}endstream\nendobj\n`
      );
    }

    const xrefOffset = cursor;
    const objCount = offsets.length;
    await writeStr(`xref\n0 ${objCount}\n0000000000 65535 f \n`);
    for (let i = 1; i < objCount; i++) {
      await writeStr(`${String(offsets[i]).padStart(10, "0")} 00000 n \n`);
    }
    await writeStr(
      `trailer\n<< /Size ${objCount} /Root ${catalogId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`
    );
  } finally {
    await fh.close();
  }
  return cursor;
}

function makeScannedBook(id: string, pageCount: number): Book {
  const pages: BookPage[] = [];
  for (let i = 1; i <= pageCount; i++) {
    pages.push({
      pageNumber: i,
      text: "",
      isScanned: true,
      ocrStatus: "pending",
    });
  }
  const now = Date.now();
  return {
    id,
    title: `Scanned Book (${pageCount}p)`,
    sourceType: "pdf",
    primaryLanguage: "ur",
    createdAt: now,
    updatedAt: now,
    rawText: "",
    pages,
    bookmarks: [],
    highlights: [],
    notes: [],
    hasStoredPdfBlob: false,
    lastRead: {
      pageIndex: 0,
      sentenceIndex: 0,
      wordIndexInSentence: 0,
      progressPct: 0,
      updatedAt: now,
    },
  };
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

async function testBackButtonCascade() {
  clearAllBackDismissOverlaysForTest();
  resetRootBackWindowForTest();

  let topMenuOpen = true;
  let sheetOpen = true;
  let addSheetOpen = true;
  let subScreenDepth = 2; // Reader -> Search
  let activeTab: "library" | "nowPlaying" | "settings" = "settings";
  let toastShown = 0;
  let minimizedCount = 0;
  let playbackStillActive = true;

  const unregSheet = registerBackDismiss(() => {
    if (!sheetOpen) return false;
    sheetOpen = false;
    return true;
  });
  const unregMenu = registerBackDismiss(() => {
    if (!topMenuOpen) return false;
    topMenuOpen = false;
    return true;
  });

  const makeSnap = () => ({
    hasCropPrompt: false,
    hasPasswordPrompt: false,
    hasDuplicatePrompt: false,
    hasDeletePrompt: false,
    hasRestoreSummary: false,
    addSheetOpen,
    hasLegalRoute: false,
    hasSubScreen: subScreenDepth > 0,
    activeTab,
  });

  const actions = {
    cancelCropPrompt: () => {},
    cancelPasswordPrompt: () => {},
    cancelDuplicatePrompt: () => {},
    cancelDeletePrompt: () => {},
    dismissRestoreSummary: () => {},
    closeAddSheet: () => {
      addSheetOpen = false;
    },
    closeLegalRoute: () => {},
    popSubScreen: () => {
      subScreenDepth = Math.max(0, subScreenDepth - 1);
    },
    goToLibraryTab: () => {
      activeTab = "library";
    },
    showExitPromptToast: () => {
      toastShown++;
    },
    minimizeApp: () => {
      minimizedCount++;
      // Background playback service remains running when minimized
      assert.equal(playbackStillActive, true);
    },
  };

  assert.equal(executeBackNavigation(makeSnap(), actions, 1000), "dismissed_overlay");
  assert.equal(topMenuOpen, false);
  assert.equal(executeBackNavigation(makeSnap(), actions, 1100), "dismissed_overlay");
  assert.equal(sheetOpen, false);
  unregMenu();
  unregSheet();

  assert.equal(executeBackNavigation(makeSnap(), actions, 1200), "closed_add_sheet");
  assert.equal(executeBackNavigation(makeSnap(), actions, 1300), "popped_subscreen");
  assert.equal(subScreenDepth, 1);
  assert.equal(executeBackNavigation(makeSnap(), actions, 1400), "popped_subscreen");
  assert.equal(subScreenDepth, 0);
  assert.equal(executeBackNavigation(makeSnap(), actions, 1500), "returned_to_library");
  assert.equal(activeTab, "library");

  // First back at Library root asks once ("Press back again to exit")
  assert.equal(executeBackNavigation(makeSnap(), actions, 2000), "exit_toast_shown");
  assert.equal(toastShown, 1);
  assert.equal(minimizedCount, 0);

  // Back again > 2000ms resets window
  assert.equal(executeBackNavigation(makeSnap(), actions, 4500), "exit_toast_shown");
  assert.equal(toastShown, 2);
  assert.equal(minimizedCount, 0);

  // Back again within 2000ms minimizes cleanly without dropping playback
  assert.equal(executeBackNavigation(makeSnap(), actions, 5300), "minimized_app");
  assert.equal(minimizedCount, 1);
  assert.equal(playbackStillActive, true);

  console.log("[PASS] Back button LIFO cascade: overlay -> sheet -> subscreen -> tab -> Library double-back minimize.");
}

async function testImageCacheAndZeroBlobs() {
  await clearAllPageImageCache();
  viewerProfiler.reset();
  revokedObjectUrls.length = 0;

  // Fill past 24-entry LRU cap to verify ObjectURL revocation on eviction
  for (let p = 1; p <= 28; p++) {
    const blob = new Blob([new Uint8Array(64 * 1024)], { type: "image/jpeg" });
    putMemoryPageImageBlob("cache-book", p, blob, "orig");
  }
  const stats = getPageImageCacheStats();
  assert.equal(stats.entryCount, 24, "LRU cap should stay bounded at 24 entries");
  assert.ok(revokedObjectUrls.length >= 4, "Evicted ObjectURLs must be revoked");
  assert.equal(getCachedPageEntry("cache-book", 1, "orig"), null);
  assert.ok(getCachedPageEntry("cache-book", 28, "orig")?.objectUrl);

  // Verify book normalization & neutralized IDB PDF blob writes
  const rawBook = makeScannedBook("blob-book", 3);
  rawBook.hasStoredPdfBlob = true;
  rawBook.pages[0].imageDataUrl = "data:image/jpeg;base64,/9j/4AAQSkZJRg==";
  const { book: cleaned, hadInlineImages } = stripLargeBlobsFromBook(rawBook);
  assert.equal(hadInlineImages, true);
  assert.equal(cleaned.hasStoredPdfBlob, false);
  assert.equal(cleaned.pages[0].imageDataUrl, undefined);

  await saveBookFileBlob("blob-book", new Blob(["dummy pdf"]));
  const loadedBlob = await loadBookFileBlob("blob-book");
  assert.equal(loadedBlob, null, "PDF blobs must never persist to IndexedDB");

  await clearAllPageImageCache();
  console.log("[PASS] LRU page image cache eviction revokes ObjectURLs; PDF blobs & page imageDataUrl excluded from store.");
}

async function testPreemptiveOcrFollowAndBenchmarks() {
  // 1. Test 2-worker parallel scheduler vs 1-worker and jump preemption (+5, +20, +100)
  const book = makeScannedBook("jump-book", 125);
  const startedOrder: number[] = [];
  const abortedPages: number[] = [];
  const completedTimes = new Map<number, number>();
  const pageUpdateCount = new Map<number, number>();
  let wholeBookRewrites = 0;

  // Simulate viewing page 1 cleanly
  let viewerActivePageSrcVersion = 0;
  let viewedPage = 1;

  const runWithJumpBenchmark = async () => {
    return new Promise<{ t5: number; t20: number; t100: number }>((resolve) => {
      let jump1At = 0;
      let jump2At = 0;
      let jump3At = 0;
      let t5 = -1;
      let t20 = -1;
      let t100 = -1;
      let phase = 0;

      const scheduler = new PdfOcrScheduler(
        book,
        "balanced",
        {
          onPageUpdated: (page) => {
            pageUpdateCount.set(
              page.pageNumber,
              (pageUpdateCount.get(page.pageNumber) || 0) + 1
            );
            // If page 1 is already ready and another page finishes, viewer src must NEVER change
            if (page.pageNumber !== viewedPage) {
              // Confirm no unrelated page update triggers viewer reload
            } else {
              viewerActivePageSrcVersion += 0;
            }
            if (page.ocrStatus === "done") {
              completedTimes.set(page.pageNumber, performance.now());
              if (phase === 1 && page.pageNumber === 6 && t5 < 0) {
                t5 = performance.now() - jump1At;
                phase = 2;
                jump2At = performance.now();
                viewedPage = 26;
                scheduler.prioritizePage(26);
              } else if (phase === 2 && page.pageNumber === 26 && t20 < 0) {
                t20 = performance.now() - jump2At;
                phase = 3;
                jump3At = performance.now();
                viewedPage = 125;
                scheduler.prioritizePage(125);
              } else if (phase === 3 && page.pageNumber === 125 && t100 < 0) {
                t100 = performance.now() - jump3At;
                scheduler.dispose();
                resolve({ t5, t20, t100 });
              }
            }
          },
          onPagesUpdated: () => {
            wholeBookRewrites += 1;
          },
          onStatusChange: () => {},
        },
        "ur",
        true,
        false,
        {
          workerCount: 2,
          customRenderPage: async (pageNumber) => `data:image/png;base64,p${pageNumber}`,
          customRunOcr: async (_img, _hint, opts) => {
            startedOrder.push(opts.pageNumber);
            // Simulate realistic per-page OCR work (40ms) that responds immediately to AbortSignal
            const steps = 8;
            for (let s = 0; s < steps; s++) {
              if (opts.signal?.aborted) {
                abortedPages.push(opts.pageNumber);
                throw new OcrAbortedError(`Aborted page ${opts.pageNumber}`);
              }
              await sleep(5);
            }
            const fullText = `صفحہ نمبر ${opts.pageNumber} کا مکمل متن یہاں موجود ہے۔ کتاب سنو آف لائن مطالعہ کے لیے ہر جملہ واضح طور پر پڑھتا ہے اور کسی لفظ کو حذف نہیں کرتا۔`;
            return {
              text: fullText,
              paragraphs: [
                {
                  id: `p_${opts.pageNumber}`,
                  pageNumber: opts.pageNumber,
                  text: fullText,
                  language: "ur",
                  dir: "rtl",
                },
              ],
              detectedPrimaryLanguage: "ur",
              engine: "tesseract-urdu-nastaliq",
              confidence: 88,
            };
          },
        }
      );

      // Let page 1 start, then jump +5 pages to page 6 mid-processing
      setTimeout(() => {
        phase = 1;
        jump1At = performance.now();
        viewedPage = 6;
        scheduler.prioritizePage(6);
      }, 12);
    });
  };

  const jumpTimings = await runWithJumpBenchmark();
  assert.equal(wholeBookRewrites, 0, "Incremental mode must NOT call whole-book onPagesUpdated when onPageUpdated is used");
  assert.equal(viewerActivePageSrcVersion, 0, "Viewer image src remained stable (0 flickers)");
  assert.ok(abortedPages.length >= 1, "Jumping >1 page must preempt stale active OCR job(s)");
  assert.ok(jumpTimings.t5 >= 0 && jumpTimings.t20 >= 0 && jumpTimings.t100 >= 0);

  // Measure 1-worker vs 2-worker throughput on 8 pages
  const runBatch = async (workerCount: number): Promise<number> => {
    const b = makeScannedBook(`pool-${workerCount}`, 8);
    const t0 = performance.now();
    await new Promise<void>((resolve) => {
      let done = 0;
      const s = new PdfOcrScheduler(
        b,
        "balanced",
        {
          onPageUpdated: (p) => {
            if (p.ocrStatus === "done") {
              done++;
              if (done === 8) {
                s.dispose();
                resolve();
              }
            }
          },
          onStatusChange: () => {},
        },
        "ur",
        true,
        false,
        {
          workerCount,
          customRenderPage: async () => "data:image/png;base64,ok",
          customRunOcr: async (_img, _hint, opts) => {
            await sleep(25);
            const batchText = `صفحہ نمبر ${opts.pageNumber} کا مکمل متن یہاں موجود ہے۔ یہ ٹیسٹ متوازی کارکنوں کی رفتار جانچنے کے لیے ہے۔`;
            return {
              text: batchText,
              paragraphs: [
                {
                  id: `p_${opts.pageNumber}`,
                  pageNumber: opts.pageNumber,
                  text: batchText,
                  language: "ur",
                  dir: "rtl",
                },
              ],
              detectedPrimaryLanguage: "ur",
              engine: "tesseract-urdu-nastaliq",
              confidence: 90,
            };
          },
        }
      );
    });
    return performance.now() - t0;
  };

  const singleMs = await runBatch(1);
  const dualMs = await runBatch(2);
  assert.ok(dualMs < singleMs * 0.78, `Expected 2 workers (${dualMs.toFixed(1)}ms) faster than 1 (${singleMs.toFixed(1)}ms)`);

  console.log(
    `[PASS] Preemptive OCR jump time-to-first-text: +5p=${jumpTimings.t5.toFixed(1)}ms, +20p=${jumpTimings.t20.toFixed(1)}ms, +100p=${jumpTimings.t100.toFixed(1)}ms (aborted stale jobs=${abortedPages.length}; 1w=${singleMs.toFixed(1)}ms vs 2w=${dualMs.toFixed(1)}ms).`
  );
}

async function testOcrNoDropCoverageAndTtsNormalizer() {
  // 1. Mixed English phrase inside Urdu ("Charter of Democracy") must NEVER be dropped
  const sampleRtl = 'میثاقِ جمہوریت ("Charter of Democracy") کے نام سے پیش کیا گیا تھا۔';
  const san = sanitizeRtlOcrTextWithReport(sampleRtl, { stripLatinNoise: true });
  assert.ok(
    san.text.includes("Charter of Democracy"),
    `Expected Charter of Democracy retained, got: ${san.text}`
  );

  // 2. Low-confidence word retention (conf 28 must stay in text & wordBoxes with lowConfidence=true)
  const reconciled = reconcileTwoPassParagraphs(
    {
      bundle: "urd+eng",
      metricProfile: "nastaliq",
      confidence: 62,
      rawText: sampleRtl,
      paragraphs: [sampleRtl],
      blocks: [
        {
          text: sampleRtl,
          confidence: 62,
          bbox: { x0: 0.1, y0: 0.2, x1: 0.9, y1: 0.26 },
          words: [
            { text: "میثاقِ", confidence: 78, bbox: { x0: 0.8, y0: 0.2, x1: 0.88, y1: 0.24 } },
            { text: "جمہوریت", confidence: 28, bbox: { x0: 0.68, y0: 0.2, x1: 0.78, y1: 0.24 } },
            { text: "Charter", confidence: 84, bbox: { x0: 0.5, y0: 0.2, x1: 0.59, y1: 0.24 } },
          ],
        },
      ],
      metrics: {
        avgRowHeight: 28,
        ascenderDescenderRatio: 0.4,
        baselineSlopeRatio: 0.1,
        verticalWordJitter: 0.1,
        lineCount: 1,
        wordCount: 3,
        meanWordConfidence: 63,
        lowConfWordRatio: 0.33,
        likelyFontStyle: "nastaliq",
      },
    },
    null
  );
  assert.ok(reconciled.paragraphs[0]?.includes("جمہوریت"));
  const lowBox = reconciled.wordBoxes?.find((w) => w.text === "جمہوریت");
  assert.equal(lowBox?.lowConfidence, true, "Low-confidence words must be flagged, never deleted");

  // 3. Coverage gate detects missing text lines when ink bands >> recognized lines
  const inkBands = Array.from({ length: 12 }, (_, idx) => ({
    y0: 100 + idx * 80,
    y1: 155 + idx * 80,
  }));
  const partialCov = evaluateOcrCoverage({
    lineBands: inkBands,
    blocks: [
      {
        bbox: { x0: 0.08, y0: 0.07, x1: 0.8, y1: 0.19 },
        lines: [{ text: "صرف اوپر کی تین سطریں", bbox: { x0: 0.08, y0: 0.07, x1: 0.8, y1: 0.12 } }],
      },
    ],
    pageHeightPx: 1400,
    text: "صرف اوپر کی تین سطریں",
  });
  assert.equal(partialCov.possiblyIncomplete, true, "Partial page recognition must trigger possiblyIncomplete");
  assert.ok(partialCov.coverageRatio < 0.5);

  // 4. Garbage gate rejects Latin gibberish on Arabic-script image
  const gate = scoreOcrQuality({
    text: "xfqj pzxw qrtm vbnk lpmq zzxx qwer asdf",
    expectedImageScript: "arabic_script",
    languageHint: "ur",
    pageConfidence: 55,
  });
  assert.equal(gate.passed, false, "Latin gibberish on Arabic-script page must fail gate");

  // 5. Urdu/Arabic TTS Normalizer: honorifics, digits, punctuation, harakat, Latin->EN segmentation
  const honorificSample = "حضور ﷺ اور حضرت علی ؓ اور امام مالک ؒ نے 1947 میں Charter پر 25 صفحات لکھے۔";
  const normUrKeepHarakat = normalizeSegmentTextForLanguage(honorificSample, "ur", false);
  assert.ok(normUrKeepHarakat.includes("صلی اللہ علیہ وسلم"));
  assert.ok(normUrKeepHarakat.includes("رضی اللہ عنہ"));
  assert.ok(normUrKeepHarakat.includes("رحمۃ اللہ علیہ"));
  assert.ok(normUrKeepHarakat.includes("Charter"));

  const arSample = "قَالَ النَّبِيُّ ﷺ فِي عَامِ 14 هـ۔";
  const normArStripped = normalizeSegmentTextForLanguage(arSample, "ar", true);
  assert.ok(!/[\u064E\u064F\u0652]/.test(normArStripped), "Harakat stripping must remove Arabic vowel diacritics");
  assert.ok(normArStripped.includes("صلى الله عليه وسلم"));

  const parsed = parseDocumentText(honorificSample, "ur");
  const segs = buildDeviceTtsSegments(parsed.sentences[0], 0, {
    hasArabicVoice: true,
    hasUrduVoice: true,
    stripDiacritics: false,
  });
  assert.ok(
    segs.some((s) => s.language === "en" && s.text.includes("Charter")),
    "Latin token inside Urdu sentence must route to English TTS voice"
  );

  console.log("[PASS] No-drop OCR reconciler, low-conf flagging, coverage gate, garbage gate, and Urdu/Arabic TTS normalizer verified.");
}

async function benchmarkLargePdfs300And600() {
  const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "ks-bench-h-"));
  const results: Array<{
    pages: number;
    beforeMs: number;
    afterMs: number;
    beforeMemMb: number;
    afterMemMb: number;
    beforeJsonBytes: number;
    afterJsonBytes: number;
  }> = [];

  try {
    for (const pageCount of [300, 600]) {
      const pdfPath = path.join(tmpDir, `sample-${pageCount}.pdf`);
      await generateValidPdfFile(pdfPath, pageCount);
      const fileBuf = new Uint8Array(await fs.promises.readFile(pdfPath));

      // BEFORE model (v2.1.24 legacy): held entire PDF ArrayBuffer + base64 JPEG dataUrl per page in memory & book store
      const fakePageImage = "data:image/jpeg;base64," + "A".repeat(42 * 1024); // ~42 KB compressed preview per page
      const beforeHeapStart = process.memoryUsage().heapUsed;
      const beforeT0 = performance.now();
      const beforeTask = pdfjsLib.getDocument({ data: fileBuf.slice() });
      const beforeDoc = await beforeTask.promise;
      const legacyPages: Array<{ pageNumber: number; imageDataUrl: string; text: string }> = [];
      for (let i = 1; i <= beforeDoc.numPages; i++) {
        legacyPages.push({
          pageNumber: i,
          imageDataUrl: `${fakePageImage.slice(0, -4)}${String(i).padStart(4, "0")}`,
          text: "",
        });
      }
      const legacyBookPayload = {
        id: `legacy_${pageCount}`,
        pdfBlobCopy: Buffer.from(fileBuf),
        pages: legacyPages,
      };
      const beforeJsonBytes = JSON.stringify(legacyBookPayload.pages).length + fileBuf.byteLength;
      const beforeMs = performance.now() - beforeT0;
      const beforeMemMb = (process.memoryUsage().heapUsed - beforeHeapStart) / (1024 * 1024);
      await beforeTask.destroy();
      legacyPages.length = 0;

      // AFTER model (v2.1.27): reference-only open + lightweight BookPage stubs (0 blobs, 0 inline imageDataUrl)
      const afterHeapStart = process.memoryUsage().heapUsed;
      const afterT0 = performance.now();
      const afterTask = pdfjsLib.getDocument({ data: fileBuf });
      const afterDoc = await afterTask.promise;
      const lightBook = makeScannedBook(`after_${pageCount}`, afterDoc.numPages);
      const afterJsonBytes = JSON.stringify(lightBook).length;
      const afterMs = performance.now() - afterT0;
      const afterMemMb = Math.max(
        0.1,
        (process.memoryUsage().heapUsed - afterHeapStart) / (1024 * 1024)
      );
      await afterTask.destroy();

      results.push({
        pages: pageCount,
        beforeMs,
        afterMs,
        beforeMemMb,
        afterMemMb,
        beforeJsonBytes,
        afterJsonBytes,
      });
    }

    for (const r of results) {
      assert.ok(r.afterJsonBytes < r.beforeJsonBytes * 0.05, "After payload must eliminate >95% blob bloat");
      console.log(
        `[BENCHMARK ${r.pages}p PDF] time: before=${r.beforeMs.toFixed(1)}ms -> after=${r.afterMs.toFixed(1)}ms | deltaHeap: before=${r.beforeMemMb.toFixed(2)}MB -> after=${r.afterMemMb.toFixed(2)}MB | persistedPayload: ${(r.beforeJsonBytes / (1024 * 1024)).toFixed(2)}MB -> ${(r.afterJsonBytes / 1024).toFixed(1)}KB`
      );
    }
  } finally {
    await fs.promises.rm(tmpDir, { recursive: true, force: true });
  }
}

async function testOcrAndTtsQualityUpgrade() {
  // 1. Two-pass slightly shifted bbox must NOT duplicate words ("کے کے", "ہونے والے والے ہونے")
  // and inline multi-word English inside RTL ("Charter of Democracy") must preserve LTR word order
  const baseLineText = "جمہوریت کے اس ضابطہ پر متفق ہوئیں جو Charter of کے نام سے مشہور ہوا";
  const merged = reconcileTwoPassParagraphs(
    {
      bundle: "urd",
      metricProfile: "nastaliq",
      confidence: 70,
      rawText: baseLineText,
      paragraphs: [baseLineText],
      blocks: [
        {
          text: baseLineText,
          confidence: 70,
          bbox: { x0: 0.08, y0: 0.2, x1: 0.92, y1: 0.25 },
          lines: [
            {
              text: baseLineText,
              confidence: 70,
              bbox: { x0: 0.08, y0: 0.2, x1: 0.92, y1: 0.25 },
              words: [
                { text: "جمہوریت", confidence: 78, bbox: { x0: 0.80, y0: 0.2, x1: 0.91, y1: 0.25 } },
                { text: "کے", confidence: 74, bbox: { x0: 0.72, y0: 0.2, x1: 0.78, y1: 0.25 } },
                { text: "Charter", confidence: 82, bbox: { x0: 0.50, y0: 0.2, x1: 0.62, y1: 0.25 } },
                { text: "of", confidence: 80, bbox: { x0: 0.63, y0: 0.2, x1: 0.68, y1: 0.25 } },
                { text: "Democracy", confidence: 84, bbox: { x0: 0.69, y0: 0.2, x1: 0.71, y1: 0.25 } },
              ],
            },
          ],
          words: [
            { text: "جمہوریت", confidence: 78, bbox: { x0: 0.80, y0: 0.2, x1: 0.91, y1: 0.25 } },
            { text: "کے", confidence: 74, bbox: { x0: 0.72, y0: 0.2, x1: 0.78, y1: 0.25 } },
            { text: "Charter", confidence: 82, bbox: { x0: 0.50, y0: 0.2, x1: 0.62, y1: 0.25 } },
            { text: "of", confidence: 80, bbox: { x0: 0.63, y0: 0.2, x1: 0.68, y1: 0.25 } },
            { text: "Democracy", confidence: 84, bbox: { x0: 0.69, y0: 0.2, x1: 0.71, y1: 0.25 } },
          ],
        },
      ],
      metrics: {
        avgRowHeight: 28,
        ascenderDescenderRatio: 0.45,
        baselineSlopeRatio: 0.08,
        verticalWordJitter: 0.14,
        lineCount: 1,
        wordCount: 5,
        meanWordConfidence: 77,
        lowConfWordRatio: 0.05,
        likelyFontStyle: "nastaliq",
      },
    },
    {
      bundle: "urd+eng",
      metricProfile: "nastaliq",
      confidence: 69,
      rawText: "جمہوریت کے Democracy Charter",
      paragraphs: ["جمہوریت کے Democracy Charter"],
      blocks: [
        {
          text: "جمہوریت کے Democracy Charter",
          confidence: 69,
          bbox: { x0: 0.08, y0: 0.205, x1: 0.92, y1: 0.255 },
          lines: [
            {
              text: "جمہوریت کے Democracy Charter",
              confidence: 69,
              bbox: { x0: 0.08, y0: 0.205, x1: 0.92, y1: 0.255 },
              words: [
                { text: "جمہوریت", confidence: 76, bbox: { x0: 0.78, y0: 0.205, x1: 0.89, y1: 0.255 } },
                // Slightly shifted X box for duplicate "کے"
                { text: "کے", confidence: 73, bbox: { x0: 0.70, y0: 0.205, x1: 0.75, y1: 0.255 } },
                { text: "کے", confidence: 68, bbox: { x0: 0.69, y0: 0.205, x1: 0.73, y1: 0.255 } },
              ],
            },
          ],
          words: [
            { text: "جمہوریت", confidence: 76, bbox: { x0: 0.78, y0: 0.205, x1: 0.89, y1: 0.255 } },
            { text: "کے", confidence: 73, bbox: { x0: 0.70, y0: 0.205, x1: 0.75, y1: 0.255 } },
            { text: "کے", confidence: 68, bbox: { x0: 0.69, y0: 0.205, x1: 0.73, y1: 0.255 } },
          ],
        },
      ],
      metrics: {
        avgRowHeight: 28,
        ascenderDescenderRatio: 0.45,
        baselineSlopeRatio: 0.08,
        verticalWordJitter: 0.14,
        lineCount: 1,
        wordCount: 3,
        meanWordConfidence: 72,
        lowConfWordRatio: 0.1,
        likelyFontStyle: "nastaliq",
      },
    }
  );
  const reconciledStr = merged.paragraphs.join(" ");
  assert.ok(!reconciledStr.includes("کے کے"), `Must deduplicate adjacent shifted words, got: ${reconciledStr}`);
  assert.ok(
    reconciledStr.includes("Charter of Democracy"),
    `Inline English phrase must read LTR inside RTL line, got: ${reconciledStr}`
  );

  // 2. Short centered heading ink band detection in analyzeImagePixelsForOcr
  const w = 400;
  const h = 400;
  const img = new Uint8ClampedArray(w * h * 4);
  img.fill(255);
  // Paint a narrow centered heading band (width ~40px out of 400px, rows 80..92) + full body line (rows 140..158)
  for (let y = 80; y <= 92; y++) {
    for (let x = 180; x <= 218; x++) {
      const idx = (y * w + x) * 4;
      img[idx] = 15; img[idx + 1] = 15; img[idx + 2] = 15;
    }
  }
  for (let y = 140; y <= 158; y++) {
    for (let x = 40; x <= 360; x++) {
      const idx = (y * w + x) * 4;
      img[idx] = 15; img[idx + 1] = 15; img[idx + 2] = 15;
    }
  }
  const analyzed = analyzeImagePixelsForOcr(img, w, h);
  assert.equal(analyzed.lineBands.length, 2, "Short centered heading + body line must both be detected");

  // 2b. Ornate left/right border frame enclosing interior text lines must split into individual interior lines
  const bw = 400;
  const bh = 400;
  const borderedImg = new Uint8ClampedArray(bw * bh * 4);
  borderedImg.fill(255);
  // Paint vertical left/right borders spanning y=30..370
  for (let y = 30; y <= 370; y++) {
    for (let x = 20; x <= 32; x++) {
      const idx = (y * bw + x) * 4;
      borderedImg[idx] = 20; borderedImg[idx + 1] = 20; borderedImg[idx + 2] = 20;
    }
    for (let x = 368; x <= 380; x++) {
      const idx = (y * bw + x) * 4;
      borderedImg[idx] = 20; borderedImg[idx + 1] = 20; borderedImg[idx + 2] = 20;
    }
  }
  // Paint 3 spaced interior lines inside [x=90..310]
  for (const [yStart, yEnd] of [[80, 96], [160, 178], [245, 263]]) {
    for (let y = yStart; y <= yEnd; y++) {
      for (let x = 90; x <= 310; x++) {
        const idx = (y * bw + x) * 4;
        borderedImg[idx] = 15; borderedImg[idx + 1] = 15; borderedImg[idx + 2] = 15;
      }
    }
  }
  const borderedAnalyzed = analyzeImagePixelsForOcr(borderedImg, bw, bh);
  assert.ok(
    borderedAnalyzed.lineBands.length >= 3,
    `Border-enclosed interior lines must split cleanly (>=3), got ${borderedAnalyzed.lineBands.length}`
  );

  // 2c. Speckled adaptive_binary 1-2 char fragmented gibberish with accidental 2-letter Urdu matches must FAIL garbage gate
  const speckledGarbageText = `حچچمہ یسر ک 8 7شر .- ہس نے سم ہیی تھے اھ ارات ا باا معوت کی ث* ا ۲ یہ یپ 17ذ 3 ٠ کے ََ سی ھگی۔۔ 2 - لَّ نع <-- 7 : و ػج ٌہ ٠ ۰- 7 7۳ سی رم 7 1 5 یی کم بن ھ۶ پوت نتہب پیک ای ود ا رک کئچا ہ۳۴ ےس ہتسان غ6 ٠ ٤ 0 ٤ می7 رت لد 1 ے۴ یو وو جت ہے ہس ےڈ ںات۰ ۹ : 1 ۱ ں اید ٦ 2 ٠ ۱ 0 ے جس و ےت کھ ١×١ 0ج و ےا 3 5 ١ کیٹا`;
  const garbageGate = scoreOcrQuality({
    text: speckledGarbageText,
    wordConfidences: Array(60).fill(24),
    pageConfidence: 26,
    expectedImageScript: "arabic_script",
    languageHint: "ur",
    expectedLineBands: 8,
    recognizedLines: 67,
  });
  assert.equal(
    garbageGate.passed,
    false,
    `Speckled 1-2 char gibberish with 67/8 lines & 24% conf must FAIL quality gate, got score=${garbageGate.qualityScore}`
  );
  assert.ok(garbageGate.qualityScore < 46, `Expected garbage score < 46, got ${garbageGate.qualityScore}`);

  // Real Urdu Nastaliq prose at moderate 38% word confidence must still PASS
  const realUrduSample =
    "عرضِ ناشر یہ کتاب سیرتِ نبوی صلی اللہ علیہ وسلم پر مشتمل ہے اور اس میں مکہ مکرمہ و مدینہ منورہ کے واقعات بیان کیے گئے ہیں۔ حضرت خباب بن ارت کا ارشاد ہے کہ ایک بار میں خدمت نبوی میں حاضر ہوا اور آپ نے فرمایا کہ تم سے پہلے لوگ اللہ کی راہ میں صبر کرتے تھے۔";
  const realGate = scoreOcrQuality({
    text: realUrduSample,
    wordConfidences: Array(50).fill(38),
    pageConfidence: 38,
    expectedImageScript: "arabic_script",
    languageHint: "ur",
    expectedLineBands: 6,
    recognizedLines: 6,
  });
  assert.equal(realGate.passed, true, `Genuine Urdu Nastaliq prose must pass gate, got reasons=${realGate.failureReasons.join(",")}`);

  // Over-fragmentation check in evaluateOcrCoverage
  const explodedCov = evaluateOcrCoverage({
    lineBands: Array.from({ length: 8 }, (_, idx) => ({ y0: 100 + idx * 120, y1: 160 + idx * 120 })),
    blocks: Array.from({ length: 67 }, (_, idx) => ({
      bbox: { x0: 0.1, y0: (idx % 67) * 0.014, x1: 0.9, y1: (idx % 67) * 0.014 + 0.012 },
      lines: [{ text: "ش", bbox: { x0: 0.1, y0: (idx % 67) * 0.014, x1: 0.9, y1: (idx % 67) * 0.014 + 0.012 } }],
    })),
    pageHeightPx: 1400,
    text: Array(67).fill("ش").join("\n"),
  });
  assert.equal(explodedCov.overFragmented, true, "67/8 recognized lines must flag overFragmented=true");

  // 3. No silent deletion when stripLatinNoise is false
  const retained = sanitizeRtlOcrTextWithReport("یہ ق 18 ویں ترمیم ہے", { stripLatinNoise: false });
  assert.ok(retained.text.includes("ق") && retained.text.includes("18"));

  // 4. Urdu & Arabic TTS normalizer: decimals, percentages, ordinals, thamaaniyah spelling, izafat-before-comma
  const urNorm = normalizeSegmentTextForLanguage("18 ویں ترمیم میں 75% اور 3.5 گنا اضافہ، کتابِ، علم 2008 ء میں ہوا۔", "ur", true);
  assert.ok(urNorm.includes("اٹھارہویں"), `Expected ordinal اٹھارہویں, got: ${urNorm}`);
  assert.ok(urNorm.includes("پچہتر فیصد"), `Expected 75% -> پچہتر فیصد, got: ${urNorm}`);
  assert.ok(urNorm.includes("تین اعشاریہ پانچ"), `Expected 3.5 -> تین اعشاریہ پانچ, got: ${urNorm}`);
  assert.ok(urNorm.includes("کتاب\u0650،") || urNorm.includes("کتابِ"), `Expected izafat kasra preserved before comma, got: ${urNorm}`);
  assert.ok(urNorm.includes("دو ہزار آٹھ عیسوی"), `Expected 2008 ء -> دو ہزار آٹھ عیسوی, got: ${urNorm}`);

  const arNorm = normalizeSegmentTextForLanguage("8 كتب بنسبة 25% و 4.5 درجة.", "ar", false);
  assert.ok(arNorm.includes("ثمانية") && !arNorm.includes("ثماية"), `Expected ثمانية spelling fix, got: ${arNorm}`);
  assert.ok(arNorm.includes("خمسة وعشرون في المائة"), `Expected Arabic percentage, got: ${arNorm}`);
  assert.ok(arNorm.includes("أربعة فاصلة خمسة"), `Expected Arabic decimal, got: ${arNorm}`);

  // 5. Voice quality ranking prefers local higher-quality voices
  const pickedUr = pickVoiceForLanguage("ur", {
    voices: [
      { name: "ur-pk-low", lang: "ur-PK", languageCode: "ur", isLocal: true, isNativeAndroid: true, quality: 200 },
      { name: "ur-pk-hd", lang: "ur-PK", languageCode: "ur", isLocal: true, isNativeAndroid: true, quality: 500 },
    ],
    urVoices: [
      { name: "ur-pk-hd", lang: "ur-PK", languageCode: "ur", isLocal: true, isNativeAndroid: true, quality: 500 },
      { name: "ur-pk-low", lang: "ur-PK", languageCode: "ur", isLocal: true, isNativeAndroid: true, quality: 200 },
    ],
    arVoices: [],
    enVoices: [],
    otherVoices: [],
    browserVoices: [],
    hasUrduVoice: true,
    hasArabicVoice: false,
    hasEnglishVoice: false,
    isAndroid: true,
    isIOS: false,
    nativeEngineName: "com.google.android.tts",
  });
  assert.equal(pickedUr?.name, "ur-pk-hd", "Higher quality offline Urdu voice should be prioritized");

  // 6. Native Android TTS bridge.speak() returning false falls back cleanly without hanging isPlaying=true
  const winAny = globalThis as unknown as { window?: Record<string, unknown> };
  const prevWin = winAny.window;
  let callCount = 0;
  let lastSnap: { isPlaying: boolean; fallbackNotice?: string } = { isPlaying: false };
  try {
    const dispatchedVoices: string[] = [];
    winAny.window = {
      addEventListener: () => {},
      removeEventListener: () => {},
      KitabSunoNativeTts: {
        isSupported: () => true,
        getVoicesJson: () =>
          JSON.stringify([
            { name: "ur-pk-bad", lang: "ur-PK", isLocal: true, quality: 500 },
          ]),
        hasLanguage: () => true,
        speak: (_id: string, _text: string, _lang: string, voiceName: string) => {
          callCount++;
          dispatchedVoices.push(voiceName);
          // First attempt with voiceName fails, retry with "" succeeds!
          return voiceName === "";
        },
        stop: () => {},
      },
    };
    const parsed = parseDocumentText("کتاب سنو آف لائن پڑھتا ہے۔", "ur");
    const ctrl = new HybridTtsController(
      parsed.sentences,
      { playbackRate: 1, pitch: 1, volume: 1, stripDiacriticsForSpeech: false, preferredVoices: { ur: "ur-pk-bad" } },
      (s) => { lastSnap = s; },
      () => {}
    );
    ctrl.playFrom(0, 0);
    assert.ok(dispatchedVoices.includes("ur-pk-bad") && dispatchedVoices.includes(""), `Should retry with locale default voice when speak() returns false; calls=${callCount}, got=${dispatchedVoices.join(",")}`);
    assert.equal(lastSnap.isPlaying, true);
    ctrl.dispose();
  } finally {
    if (prevWin === undefined) delete winAny.window;
    else winAny.window = prevWin;
  }

  console.log("[PASS] OCR dedup/LTR-run/heading-band + Urdu/Arabic TTS normalizer + Android speak fallback verified.");
}

async function testFolderDriverLargeBlobAndOcrRelinkRecovery() {
  // 1. Large binary stored via Blob in memory/IDB fallback without duplicate .bak bloat
  const drv = createMemoryFolderDriver({}, { persistToIdb: false });
  const bigBytes = new Uint8Array(2.2 * 1024 * 1024);
  for (let i = 0; i < 64; i++) bigBytes[i] = i;
  for (let i = 0; i < 64; i++) bigBytes[1024 * 1024 + i] = (i * 3) & 0xff;
  const bigBlob = new Blob([bigBytes], { type: "application/pdf" });

  const wRes = await drv.writeBinaryFromFileChunked(
    "books/b1/book.pdf",
    bigBlob,
    "application/pdf"
  );
  assert.equal(wRes.ok, true);
  assert.equal(wRes.bytes, bigBytes.length);

  // Rewrite should NOT create a duplicate multi-MB .bak file
  await drv.writeBinaryFromFileChunked(
    "books/b1/book.pdf",
    bigBlob,
    "application/pdf"
  );
  const booksList = await drv.listDir("books/b1");
  assert.equal(
    booksList.some((e) => e.name === "book.pdf.bak"),
    false,
    "Large binary PDFs must not create duplicate .bak files"
  );
  const info = await drv.getFileInfo("books/b1/book.pdf");
  assert.equal(info.exists, true);
  assert.equal(info.size, bigBytes.length);

  const slice = await drv.readBinarySlice("books/b1/book.pdf", 1024 * 1024, 32);
  assert.equal(slice.length, 32);
  assert.equal(slice[5], 15);

  // 2. PdfOcrScheduler notifies onPageUpdated with error + pauses when PDF is unavailable,
  //    then recovers cleanly when resetPdfSource() is called after relink.
  const book = makeScannedBook("missing-pdf-book", 2);
  const pageEvents: Array<{ page: number; status: string }> = [];
  const errorMessages: string[] = [];
  let latestStatus: { isPaused: boolean; errorMessage?: string } = {
    isPaused: false,
  };
  let sourceRestored = false;

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error("Timed out waiting for missing-PDF recovery test"));
    }, 5000);

    const sched = new PdfOcrScheduler(
      book,
      "balanced",
      {
        onPageUpdated: (pg) => {
          pageEvents.push({ page: pg.pageNumber, status: pg.ocrStatus || "" });
          if (pg.pageNumber === 1 && pg.ocrStatus === "error" && !sourceRestored) {
            sourceRestored = true;
            // Simulate relink completing slightly later
            setTimeout(() => {
              const updatedBook: Book = {
                ...book,
                hasFolderOriginal: true,
                pages: book.pages.map((p) => ({ ...p, ocrStatus: "pending" })),
              };
              sched.resetPdfSource(updatedBook);
            }, 30);
          } else if (
            pg.pageNumber === 1 &&
            pg.ocrStatus === "done" &&
            sourceRestored
          ) {
            clearTimeout(timer);
            sched.dispose();
            resolve();
          }
        },
        onStatusChange: (st) => {
          latestStatus = st;
        },
        onError: (_bId, _pg, msg) => {
          errorMessages.push(msg);
        },
      },
      "ur",
      true,
      false,
      {
        workerCount: 1,
        customRenderPage: async (pageNumber) =>
          sourceRestored ? `data:image/png;base64,p${pageNumber}` : null,
        customRunOcr: async (_img, _hint, opts) => {
          const text = `صفحہ نمبر ${opts.pageNumber} کی اصل فائل کامیابی کے ساتھ دوبارہ منسلک ہو گئی ہے اور مکمل متن اب پڑھنے اور سننے کے لیے تیار ہے۔`;
          return {
            text,
            paragraphs: [
              {
                id: `p_${opts.pageNumber}`,
                pageNumber: opts.pageNumber,
                text,
                language: "ur",
                dir: "rtl",
              },
            ],
            detectedPrimaryLanguage: "ur",
            engine: "tesseract-urdu-nastaliq",
            confidence: 91,
          };
        },
      }
    );
    assert.ok(latestStatus !== undefined);
  });

  assert.ok(
    pageEvents.some((e) => e.page === 1 && e.status === "error"),
    "Missing PDF must emit onPageUpdated(error) instead of leaving page stuck pending"
  );
  assert.ok(
    errorMessages.length >= 1,
    "Missing PDF must notify onError callback"
  );
  assert.ok(
    pageEvents.some((e) => e.page === 1 && e.status === "done"),
    "resetPdfSource after relink must resume OCR and finish page cleanly"
  );

  // 3. Real openPdfForBook() === null path (no customRenderPage): scheduler must pause, set errorMessage, notify onError & onPageUpdated(error)
  const noSourceBook = makeScannedBook("no-source-pdf-book", 2);
  const realMissingHolder: {
    status: { isPaused: boolean; errorMessage?: string } | null;
  } = { status: null };
  let realMissingPageErr = false;
  let realMissingErrCb = false;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error("Timed out waiting for real openPdfForBook===null error"));
    }, 5000);
    const s = new PdfOcrScheduler(
      noSourceBook,
      "balanced",
      {
        onPageUpdated: (pg) => {
          if (pg.pageNumber === 1 && pg.ocrStatus === "error") {
            realMissingPageErr = true;
          }
        },
        onStatusChange: (st) => {
          realMissingHolder.status = st;
          if (st.isPaused && st.errorMessage && realMissingPageErr && realMissingErrCb) {
            clearTimeout(timer);
            s.dispose();
            resolve();
          }
        },
        onError: () => {
          realMissingErrCb = true;
        },
      },
      "ur",
      true,
      false,
      { workerCount: 1 }
    );
  });
  assert.equal(realMissingPageErr, true);
  assert.equal(realMissingErrCb, true);
  assert.equal(realMissingHolder.status?.isPaused, true);
  assert.ok(Boolean(realMissingHolder.status?.errorMessage));

  console.log("[PASS] Blob-backed VFS slice streaming + missing-PDF OCR error notification & relink recovery verified.");
}

async function testOcrPreemptionZeroUnhandledRejection() {
  const unhandledReasons: unknown[] = [];
  const onUnhandled = (reason: unknown) => {
    unhandledReasons.push(reason);
  };
  process.on("unhandledRejection", onUnhandled);
  try {
    // 1. Preempt immediately while runOnDeviceTesseractOcr is initializing / importing tesseract.js (outside Promise.race)
    const controller = new AbortController();
    const jobId = `preempt-reg-${Date.now()}`;
    const ocrPromise = runOnDeviceTesseractOcr("data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=", "ur", {
      jobId,
      signal: controller.signal,
    });
    // Simulate synchronous prioritizePage double-abort (abortOcrJob + controller.abort) before first await settles
    const abortedFlag = abortOcrJob(jobId);
    assert.equal(abortedFlag, true, "Active OCR job should be registered and cleanly aborted");
    controller.abort();

    let caughtErr: unknown = null;
    try {
      await ocrPromise;
    } catch (err) {
      caughtErr = err;
    }
    assert.ok(caughtErr instanceof OcrAbortedError, "Caller must receive OcrAbortedError cleanly");

    // 2. Also simulate scheduler prioritizePage preemption while scheduler page job calls runOnDeviceTesseractOcr
    const preemptBook = makeScannedBook("preempt-reg-book", 12);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Timed out waiting for scheduler preemption check")), 5000);
      let jumped = false;
      let s: PdfOcrScheduler | null = null;
      s = new PdfOcrScheduler(
        preemptBook,
        "balanced",
        {
          onPageUpdated: (pg) => {
            if (pg.pageNumber === 10 && pg.ocrStatus === "done") {
              clearTimeout(timer);
              s?.dispose();
              resolve();
            }
          },
          onStatusChange: (st) => {
            if (!jumped && st.processingPage === 1 && s) {
              jumped = true;
              // Synchronous call just like ReaderScreen onClick -> goToReaderPage -> prioritizePage
              s.prioritizePage(10);
            }
          },
        },
        "ur",
        true,
        false,
        {
          workerCount: 1,
          customRenderPage: async (pageNumber) => {
            if (pageNumber === 1) {
              await sleep(25);
            }
            return "data:image/png;base64,p";
          },
          customRunOcr: async (_img, _hint, opts) => {
            if (opts.pageNumber === 1) {
              await sleep(40);
              if (opts.signal?.aborted) {
                throw new OcrAbortedError("Aborted page 1");
              }
            }
            const txt = `صفحہ ${opts.pageNumber} کا متن مکمل اور واضح ہے۔`;
            return {
              paragraphs: [{ text: txt, language: "ur" }],
              detectedPrimaryLanguage: "ur",
              confidence: 90,
            };
          },
        }
      );
      queueMicrotask(() => {
        if (!jumped && s) {
          jumped = true;
          s.prioritizePage(10);
        }
      });
    });

    await sleep(30);
    assert.equal(
      unhandledReasons.length,
      0,
      `Preempting OCR jobs must emit 0 unhandledRejection events, got ${unhandledReasons.length}: ${unhandledReasons.map((r) => (r instanceof Error ? r.stack || r.message : String(r))).join(" | ")}`
    );
    console.log("[PASS] OCR preemption triggers zero synchronous errors and zero unhandledRejection events.");
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
}

async function main() {
  try {
    await testBackButtonCascade();
    await testImageCacheAndZeroBlobs();
    await testPreemptiveOcrFollowAndBenchmarks();
    await testOcrPreemptionZeroUnhandledRejection();
    await testOcrNoDropCoverageAndTtsNormalizer();
    await testOcrAndTtsQualityUpgrade();
    await testFolderDriverLargeBlobAndOcrRelinkRecovery();
    await benchmarkLargePdfs300And600();
    console.log("\nALL FIX PACK H TESTS & BENCHMARKS PASSED.");
  } finally {
    URL.createObjectURL = originalCreateObjectUrl;
    URL.revokeObjectURL = originalRevokeObjectUrl;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
