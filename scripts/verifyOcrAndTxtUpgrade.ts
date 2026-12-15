import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { createWorker, PSM } from "tesseract.js";

// Minimal browser shims for Node verification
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

import { analyzeImagePixelsForOcr } from "../src/lib/ocrImageAnalyzer";
import { preprocessRgbaForOcr } from "../src/lib/ocrPreprocess.worker";
import {
  applySafeEnglishOcrPostCorrections,
  applySafeRtlOcrPostCorrections,
  decodeTextFileBytes,
  joinBrokenLines,
  parseTxtToStructuredPages,
} from "../src/lib/textProcessor";
import {
  evaluateOcrCoverage,
  scoreOcrQuality,
  shouldUnderlineLowConfidenceWord,
} from "../src/lib/ocrQualityGate";
import { PdfOcrScheduler } from "../src/lib/ocrScheduler";
import {
  cleanTesseractOcrText,
  extractParagraphBlocksFromPage,
  reconcileTwoPassParagraphs,
  spliceRegionBlocksIntoCandidate,
  type OcrPassMetrics,
  type TwoPassCandidate,
} from "../src/lib/ocrReconciler";
import { formatBookAsTxt, repairBookOnLoad } from "../src/lib/storage";
import type { Book } from "../src/types/book";

const ASSETS_DIR = path.resolve("public/assets/aistudio");
const TESSDATA_DIR = path.resolve("public/tessdata");

async function loadImageRgba(filePath: string) {
  const img = await loadImage(filePath);
  const canvas = createCanvas(img.width, img.height);
  const ctx = canvas.getContext("2d");
  ctx.drawImage(img, 0, 0);
  const imageData = ctx.getImageData(0, 0, img.width, img.height);
  return {
    width: img.width,
    height: img.height,
    rgba: new Uint8ClampedArray(imageData.data),
  };
}

function rgbaToPngBuffer(
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): Buffer {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  const imgData = ctx.createImageData(width, height);
  imgData.data.set(rgba);
  ctx.putImageData(imgData, 0, 0);
  return canvas.toBuffer("image/png");
}

function cropRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  x: number,
  y: number,
  w: number,
  h: number
): { rgba: Uint8ClampedArray; width: number; height: number } {
  const cx = Math.max(0, Math.min(width - 1, Math.round(x)));
  const cy = Math.max(0, Math.min(height - 1, Math.round(y)));
  const cw = Math.max(1, Math.min(width - cx, Math.round(w)));
  const ch = Math.max(1, Math.min(height - cy, Math.round(h)));
  const out = new Uint8ClampedArray(cw * ch * 4);
  for (let row = 0; row < ch; row++) {
    const srcOff = ((cy + row) * width + cx) * 4;
    const dstOff = row * cw * 4;
    out.set(rgba.subarray(srcOff, srcOff + cw * 4), dstOff);
  }
  return { rgba: out, width: cw, height: ch };
}

function encodeUtf16LeWithBom(str: string): Uint8Array {
  const out = new Uint8Array(2 + str.length * 2);
  out[0] = 0xff;
  out[1] = 0xfe;
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    out[2 + i * 2] = code & 0xff;
    out[2 + i * 2 + 1] = (code >> 8) & 0xff;
  }
  return out;
}

function encodeUtf16BeWithoutBom(str: string): Uint8Array {
  const out = new Uint8Array(str.length * 2);
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    out[i * 2] = (code >> 8) & 0xff;
    out[i * 2 + 1] = code & 0xff;
  }
  return out;
}

async function runTxtSuite() {
  console.log("1) Testing upgraded .txt byte decoding, pagination, chapters, and export round-trip...");

  // UTF-8 BOM
  const urSample = "عرضِ ناشر\n\nیہ کتاب سیرتِ نبوی ﷺ پر مشتمل ہے۔";
  const utf8BomBytes = new Uint8Array([
    0xef,
    0xbb,
    0xbf,
    ...new TextEncoder().encode(urSample),
  ]);
  const dBom = decodeTextFileBytes(utf8BomBytes);
  assert.equal(dBom.encoding, "utf-8-bom");
  assert.equal(dBom.text, urSample);

  // UTF-16LE BOM
  const dUtf16Le = decodeTextFileBytes(encodeUtf16LeWithBom(urSample));
  assert.equal(dUtf16Le.encoding, "utf-16le");
  assert.equal(dUtf16Le.text, urSample);

  // UTF-16BE without BOM (ASCII/mixed sample triggers evenZeros >= 28%)
  const enSample = "Chapter 1: Introduction to KitabSuno Offline Reader.";
  const dUtf16Be = decodeTextFileBytes(encodeUtf16BeWithoutBom(enSample));
  assert.equal(dUtf16Be.encoding, "utf-16be");
  assert.equal(dUtf16Be.text, enSample);

  // Pure Urdu/Arabic BOM-less UTF-16LE and UTF-16BE (0x06 high byte cadence, zero 0x00 bytes!)
  const pureUrUtf16 = "سیرت النبی اور اسلامی تاریخ کا مستند بیان یہاں درج ہے۔";
  const encodeUtf16LeNoBom = (s: string) => {
    const out = new Uint8Array(s.length * 2);
    for (let i = 0; i < s.length; i++) {
      const code = s.charCodeAt(i);
      out[i * 2] = code & 0xff;
      out[i * 2 + 1] = (code >> 8) & 0xff;
    }
    return out;
  };
  const dPureUrLe = decodeTextFileBytes(encodeUtf16LeNoBom(pureUrUtf16));
  assert.equal(dPureUrLe.encoding, "utf-16le", `Expected utf-16le on BOM-less pure Urdu, got ${dPureUrLe.encoding}`);
  assert.equal(dPureUrLe.text, pureUrUtf16);
  const dPureUrBe = decodeTextFileBytes(encodeUtf16BeWithoutBom(pureUrUtf16));
  assert.equal(dPureUrBe.encoding, "utf-16be", `Expected utf-16be on BOM-less pure Urdu, got ${dPureUrBe.encoding}`);
  assert.equal(dPureUrBe.text, pureUrUtf16);

  // Windows-1256 legacy Arabic bytes (e.g., "كتاب" in cp1256: 0xDF 0xCA 0xC7 0xC8)
  const cp1256Bytes = new Uint8Array([0xdf, 0xca, 0xc7, 0xc8]);
  const d1256 = decodeTextFileBytes(cp1256Bytes);
  assert.equal(d1256.encoding, "windows-1256");
  assert.ok(d1256.text.includes("كتاب"), `Expected Arabic 'كتاب', got: ${d1256.text}`);

  // Chapter-aware pagination (~2000 chars) + TOC generation
  const longParaA = Array(28)
    .fill("رسول اللہ ﷺ کی سیرت طیبہ مسلمانوں کے لیے بہترین نمونہ ہے۔")
    .join(" ");
  const longParaB = Array(28)
    .fill("مدینہ منورہ میں ہجرت کے بعد اسلامی ریاست کی بنیاد رکھی گئی۔")
    .join(" ");
  const structuredRaw = [
    "# عرض ناشر",
    longParaA,
    "باب اول: ہجرت مدینہ",
    longParaB,
  ].join("\n\n");

  const parsed = parseTxtToStructuredPages(structuredRaw, { targetCharsPerPage: 1600 });
  assert.ok(parsed.pages.length >= 2, `Expected multi-page pagination, got ${parsed.pages.length}`);
  assert.ok(
    parsed.chapters.some((c) => c.title.includes("عرض ناشر")) &&
      parsed.chapters.some((c) => c.title.includes("باب اول")),
    `Expected Urdu chapters in TOC, got: ${JSON.stringify(parsed.chapters)}`
  );

  // Export -> Re-import exact round-trip preservation
  const mockBook: Book = {
    id: "txt-roundtrip-1",
    title: "الرحیق المختوم (نمونہ)",
    author: "مولانا صفی الرحمن مبارکپوری",
    primaryLanguage: "ur",
    sourceType: "text",
    pages: parsed.pages,
    chapters: parsed.chapters,
    rawText: structuredRaw,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    lastRead: {
      pageIndex: 0,
      sentenceIndex: 0,
      wordIndexInSentence: 0,
      progressPct: 0,
      updatedAt: Date.now(),
    },
    bookmarks: [],
    bookmarkItems: [],
    highlights: [],
    notes: [],
  };

  const exportedTxt = formatBookAsTxt(mockBook);
  assert.ok(exportedTxt.includes("Title: الرحیق المختوم (نمونہ)"));
  assert.ok(exportedTxt.includes("=== Page 1 ==="));
  const reimported = parseTxtToStructuredPages(exportedTxt);
  assert.equal(
    reimported.pages.length,
    mockBook.pages.length,
    "Re-imported .txt page count must match exported book exactly without preamble shifting Page 1"
  );
  assert.ok(
    reimported.pages[0].text.includes("عرض ناشر"),
    "Page 1 after re-import must still start with Page 1 content"
  );

  // Windows-1252 English ANSI (smart quotes 0x93/0x94 & em-dash 0x97) vs Windows-1256 Arabic/Urdu ANSI
  const cp1252Sample = new Uint8Array([
    0x93, // “
    ...new TextEncoder().encode("Hello"),
    0x97, // —
    ...new TextEncoder().encode("World"),
    0x94, // ”
  ]);
  const d1252 = decodeTextFileBytes(cp1252Sample);
  assert.equal(d1252.encoding, "windows-1252");
  assert.ok(d1252.text.includes("“Hello—World”"), `Expected cp1252 punctuation, got: ${d1252.text}`);

  // Windows-1252 English with isolated accented character ("Café © 2024") must NOT misclassify as windows-1256 Arabic
  const cp1252Accent = new Uint8Array([
    ...new TextEncoder().encode("Caf"),
    0xe9, // é in cp1252 (also in 0xC1..0xED range!)
    0x20,
    0xa9, // ©
    ...new TextEncoder().encode(" 2024 University Press"),
  ]);
  const d1252Accent = decodeTextFileBytes(cp1252Accent);
  assert.equal(d1252Accent.encoding, "windows-1252", `Expected windows-1252, got ${d1252Accent.encoding}: ${d1252Accent.text}`);
  assert.ok(d1252Accent.text.includes("Café © 2024"), `Expected 'Café © 2024', got: ${d1252Accent.text}`);

  // Wrapped 42-54 char English/Urdu prose joins cleanly while short poetry stays line-broken
  const wrappedEn = [
    "This historic manuscript explains the entire",
    "journey across the desert Valley and cites",
    "several classical sources from early historians.",
  ].join("\n");
  const joinedEn = joinBrokenLines(wrappedEn);
  assert.ok(!joinedEn.includes("\n"), `Expected wrapped English prose to join, got: ${joinedEn}`);

  const shortPoetry = "دل ناداں تجھے ہوا کیا ہے\nآخر اس درد کی دوا کیا ہے";
  const keptPoetry = joinBrokenLines(shortPoetry);
  assert.ok(keptPoetry.includes("\n"), "Short poetry couplet must keep line break");

  // Trilingual TXT chapters (Arabic, Urdu, English)
  const trilingualTxt = [
    "المبحث الأول: التمهيد والمدخل",
    "هذا النص العربي التمهيدي يشرح مقاصد البحث ومنهجه العلمي.",
    "سبق دوم: ہجرتِ مدینہ کا پس منظر",
    "اس سبق میں ہجرت کے تاریخی اسباب بیان کیے گئے ہیں۔",
    "Lesson 3: Constitutional Foundations",
    "This lesson examines the foundational covenant and civic duties.",
  ].join("\n\n");
  const parsedTri = parseTxtToStructuredPages(trilingualTxt, { targetCharsPerPage: 2000 });
  assert.ok(
    parsedTri.chapters.some((c) => c.title.includes("المبحث")) &&
      parsedTri.chapters.some((c) => c.title.includes("سبق دوم")) &&
      parsedTri.chapters.some((c) => c.title.includes("Lesson 3")),
    `Expected trilingual TXT chapters, got: ${JSON.stringify(parsedTri.chapters)}`
  );

  // Windows-1256 Urdu extended letters (پ 0x81, چ 0x8D, ک 0x98, گ 0x90) + mixed script line joining
  const cp1256UrduBytes = new Uint8Array([0x81, 0xc7, 0x98, 0xd3, 0xca, 0xc7, 0xe4]); // پاکستان
  const d1256Ur = decodeTextFileBytes(cp1256UrduBytes);
  assert.equal(d1256Ur.encoding, "windows-1256");
  assert.ok(d1256Ur.text.includes("پاکستان"), `Expected cp1256 Urdu 'پاکستان', got: ${d1256Ur.text}`);

  const wrappedMixedTxt = [
    "اس ضخیم کتاب میں قدیم اسلامی تاریخ، تہذیب اور",
    "Modern Science دونوں کے اہم اصول و مباحث تفصیل سے بیان کیے گئے ہیں۔",
  ].join("\n");
  const joinedMixedTxt = joinBrokenLines(wrappedMixedTxt);
  assert.ok(!joinedMixedTxt.includes("\n"), `Expected mixed Urdu+English prose to join cleanly, got: ${joinedMixedTxt}`);

  const triExtendedTxt = [
    "آیت 12: سورۃ البقرہ",
    "یہ آیت کریمہ علم کی فضیلت بیان کرتی ہے۔",
    "Topic 4: Classical Rhetoric",
    "This topic explores rhetorical structures across Arabic and Urdu prose.",
  ].join("\n\n");
  const parsedTriExt = parseTxtToStructuredPages(triExtendedTxt, { targetCharsPerPage: 2000 });
  assert.ok(
    parsedTriExt.chapters.some((c) => c.title.includes("آیت 12")) &&
      parsedTriExt.chapters.some((c) => c.title.includes("Topic 4")),
    `Expected آیت / Topic chapters, got: ${JSON.stringify(parsedTriExt.chapters)}`
  );

  console.log(
    `   [PASS] .txt decode (BOM/16LE/16BE/cp1256+Urdu/cp1252), wrapped/mixed prose joining, trilingual chapters, pagination (${parsed.pages.length}p, ${parsed.chapters.length} chapters), export round-trip (${reimported.pages.length}p).`
  );
}

function makeMockCandidate(
  bundle: "urd" | "ara" | "urd+ara",
  lines: Array<{ text: string; y0: number; y1: number; conf?: number }>
): TwoPassCandidate {
  const defaultMetrics: OcrPassMetrics = {
    avgRowHeight: 0.03,
    ascenderDescenderRatio: 0.5,
    baselineSlopeRatio: 0.01,
    verticalWordJitter: 0.01,
    lineCount: lines.length,
    wordCount: lines.reduce((s, l) => s + l.text.split(/\s+/).length, 0),
    meanWordConfidence: 84,
    lowConfWordRatio: 0,
    likelyFontStyle: bundle === "ara" ? "naskh" : "nastaliq",
  };
  const builtLines = lines.map((l) => ({
    text: l.text,
    confidence: l.conf ?? 84,
    bbox: { x0: 0.1, y0: l.y0, x1: 0.9, y1: l.y1 },
    words: l.text
      .split(/\s+/)
      .filter(Boolean)
      .map((w, idx) => ({
        text: w,
        confidence: l.conf ?? 84,
        bbox: {
          x0: 0.1 + idx * 0.1,
          y0: l.y0,
          x1: 0.19 + idx * 0.1,
          y1: l.y1,
        },
      })),
  }));
  return {
    bundle,
    metricProfile: bundle === "ara" ? "naskh" : "nastaliq",
    confidence: 84,
    rawText: lines.map((l) => l.text).join("\n"),
    paragraphs: [lines.map((l) => l.text).join(" ")],
    blocks: [
      {
        text: lines.map((l) => l.text).join("\n"),
        confidence: 84,
        bbox: {
          x0: 0.1,
          y0: Math.min(...lines.map((l) => l.y0)),
          x1: 0.9,
          y1: Math.max(...lines.map((l) => l.y1)),
        },
        words: builtLines.flatMap((l) => l.words),
        lines: builtLines,
      },
    ],
    metrics: defaultMetrics,
  };
}

async function runPostCorrectionAndReconcilerSuite() {
  console.log("2) Testing safe Urdu/Arabic post-OCR repairs & footnote reconciler...");

  const noisyUrdu =
    "رسول اللہ صلءاٹہلیٹم ن ے فرمایا ک ہ آپ کی خدمت م یں حاضر ہونا سعادت تہا۔";
  const repaired = applySafeRtlOcrPostCorrections(noisyUrdu, { targetScript: "ur" });
  assert.ok(repaired.correctionsCount >= 4, `Expected >=4 safe repairs, got ${repaired.correctionsCount}`);
  assert.ok(repaired.text.includes("رسول اللہ ﷺ"), `Expected ﷺ repair, got: ${repaired.text}`);
  assert.ok(repaired.text.includes(" نے "), `Expected 'ن ے' -> 'نے', got: ${repaired.text}`);
  assert.ok(repaired.text.includes(" کہ "), `Expected 'ک ہ' -> 'کہ', got: ${repaired.text}`);
  assert.ok(repaired.text.includes(" میں "), `Expected 'م یں' -> 'میں', got: ${repaired.text}`);
  assert.ok(repaired.text.includes("تھا"), `Expected 'تہا' -> 'تھا', got: ${repaired.text}`);

  // Strip isolated mid-prose ASCII digit hallucinations while preserving citations/years/labeled numbers
  const digitNoisyUrdu =
    "یہ سنت باقی رہنے والا توشہ ہے 27 اور ا 27 ہان مسلمان کی عمر 8 سال تھی (5/130) سن 2002 میں۔";
  const digitRepaired = applySafeRtlOcrPostCorrections(digitNoisyUrdu, { targetScript: "ur" });
  assert.ok(!/\b27\b/.test(digitRepaired.text), `Isolated mid-prose '27' must be stripped, got: ${digitRepaired.text}`);
  assert.ok(digitRepaired.text.includes("8 سال"), `Labeled count '8 سال' must stay intact, got: ${digitRepaired.text}`);
  assert.ok(digitRepaired.text.includes("5/130"), `Citation '5/130' must stay intact, got: ${digitRepaired.text}`);
  assert.ok(digitRepaired.text.includes("2002"), `Year '2002' must stay intact, got: ${digitRepaired.text}`);

  // Footnote divider separation in reconciler (two-pass & single-pass)
  const primary = makeMockCandidate("urd", [
    { text: "پہلا جملہ یہاں ختم ہوتا ہے،", y0: 0.4, y1: 0.45, conf: 86 },
    { text: "ترمذی ۱/۲۳", y0: 0.91, y1: 0.95, conf: 82 },
  ]);
  const secondary = makeMockCandidate("urd+ara", [
    { text: "پہلا جملہ یہاں ختم ہوتا ہے،", y0: 0.4, y1: 0.45, conf: 84 },
    { text: "ترمذی ۱/۲۳", y0: 0.91, y1: 0.95, conf: 80 },
  ]);
  const reconciled = reconcileTwoPassParagraphs(primary, secondary, {
    footnoteDividerNormY: 0.88,
  });
  assert.equal(
    reconciled.paragraphs.length,
    2,
    `Expected footnote divider to force 2 paragraphs, got ${reconciled.paragraphs.length}`
  );
  const singlePassReconciled = reconcileTwoPassParagraphs(primary, null, {
    footnoteDividerNormY: 0.88,
  });
  assert.equal(singlePassReconciled.paragraphs.length, 2);

  // Mixed Arabic region splicing
  const baseMixed = makeMockCandidate("urd", [
    { text: "اس کا ذکر قرآن میں آیا ہے:", y0: 0.1, y1: 0.15, conf: 88 },
    { text: "گاربلڈ عربی سطر ۱", y0: 0.22, y1: 0.27, conf: 40 },
    { text: "گاربلڈ عربی سطر ۲", y0: 0.28, y1: 0.33, conf: 38 },
    { text: "ترجمہ اور وضاحت یہاں ہے", y0: 0.41, y1: 0.46, conf: 85 },
  ]);
  const araReplacement = makeMockCandidate("ara", [
    { text: "وَإِذْ يَقُولُ الْمُنَافِقُونَ ۝", y0: 0.225, y1: 0.325, conf: 86 },
  ]);
  const spliced = spliceRegionBlocksIntoCandidate(baseMixed, [
    { y0Norm: 0.2, y1Norm: 0.35, candidate: araReplacement },
  ]);
  assert.equal(spliced.paragraphs.length, 3);
  assert.equal(spliced.paragraphs[1], "وَإِذْ يَقُولُ الْمُنَافِقُونَ ۝");

  // English OCR safe post-corrections (ligatures, soft-hyphen wraps, digit confusions)
  const noisyEn = "ﬁrst edi-\ntion copyright 437l and 199O | printed cleanly";
  const cleanedEn = applySafeEnglishOcrPostCorrections(noisyEn);
  assert.ok(cleanedEn.text.includes("first edition"), `Expected ligature + dehyphenation, got: ${cleanedEn.text}`);
  assert.ok(cleanedEn.text.includes("4371") && cleanedEn.text.includes("1990"), `Expected digit repairs, got: ${cleanedEn.text}`);
  assert.ok(!cleanedEn.text.includes("|"), `Expected stray pipe stripped, got: ${cleanedEn.text}`);

  // Quality Gate: Clean English prose, Mixed Urdu+English (page22), and Short Framed RTL (page23) PASS
  const cleanEnglishScore = scoreOcrQuality({
    text: "All rights reserved. No part of this publication may be reproduced without written permission from the publisher.",
    pageConfidence: 82,
    languageHint: "en",
    expectedImageScript: "latin",
  });
  assert.equal(cleanEnglishScore.passed, true, `Clean English must pass, got: ${cleanEnglishScore.failureReasons.join(",")}`);

  const mixedCopyrightScore = scoreOcrQuality({
    text: "Registration number 4371 Copyright\nاس کتاب کے جملہ حقوقِ ترجمہ و اشاعت پاکستان میں المکتبۃ السلفیہ لاہور کے حق میں محفوظ ہیں۔\nقیمت تین سو روپے۔",
    pageConfidence: 54,
    languageHint: "ur",
    expectedImageScript: "arabic_script",
  });
  assert.equal(mixedCopyrightScore.passed, true, `Mixed Urdu+English copyright must pass, got: ${mixedCopyrightScore.failureReasons.join(",")}`);

  const shortFramedRtlScore = scoreOcrQuality({
    text: "اور اگر اُس کی فرمانبرداری کرو گے تو راہ پاؤ گے (القرآن)",
    pageConfidence: 46,
    languageHint: "ur",
    expectedImageScript: "arabic_script",
  });
  assert.equal(shortFramedRtlScore.passed, true, `Short framed RTL quote must pass, got: ${shortFramedRtlScore.failureReasons.join(",")}`);

  // Short English chapter/copyright header (3-4 words) & Urdu initial-ھ / dictionary-backed title cover PASS
  const shortEnHeader = scoreOcrQuality({
    text: "Chapter 1: Introduction",
    pageConfidence: 82,
    languageHint: "en",
    expectedImageScript: "latin",
  });
  assert.equal(shortEnHeader.passed, true, `Short English header must pass, got: ${shortEnHeader.failureReasons.join(",")}`);

  const initialHeCoverScore = scoreOcrQuality({
    text: "ھم نے سیرت نبوی کتاب لاہور پاکستان میں شائع کی ہے 2 7",
    pageConfidence: 48,
    languageHint: "ur",
    expectedImageScript: "arabic_script",
  });
  assert.equal(initialHeCoverScore.passed, true, `Urdu initial-ھ & dictionary-backed cover must pass, got: ${initialHeCoverScore.failureReasons.join(",")}`);

  // Bilingual mixed prose + citations/UI numbers must pass cleanly instead of failing noisy_symbols_and_digits
  const bilingualMixScore = scoreOcrQuality({
    text: "Page 16 Background OCR\nاس کتاب میں رسول اللہ ﷺ کی سیرت اور مسلمانوں کے لیے عملی نمونہ بیان کیا گیا ہے (5/130)۔",
    pageConfidence: 46,
    languageHint: "ur",
    expectedImageScript: "mixed",
  });
  assert.equal(bilingualMixScore.passed, true, `Bilingual mixed prose must pass, got: ${bilingualMixScore.failureReasons.join(",")}`);

  // Real scanned Nastaliq at low raw confidence (22%) and Vision per-line output must PASS
  const lowConfValidUrdu = scoreOcrQuality({
    text: "رسول اللہ ﷺ نے فرمایا کہ علم حاصل کرنا ہر مسلمان پر فرض ہے۔ کتابوں کا مطالعہ ذہن کو روشن کرتا ہے۔",
    pageConfidence: 22,
    languageHint: "ur",
    expectedImageScript: "arabic_script",
    isPerLineMode: true,
  });
  assert.equal(lowConfValidUrdu.passed, true, `Valid Urdu Nastaliq at 22% conf must pass, got: ${lowConfValidUrdu.failureReasons.join(",")}`);

  const visionLineScore = scoreOcrQuality({
    text: "بِسْمِ اللَّهِ الرَّحْمَٰنِ الرَّحِيمِ\nالحمد للہ رب العالمین اور اس کے بعد کتاب کی تمہید شروع ہوتی ہے۔",
    pageConfidence: 92,
    languageHint: "mixed",
    sourceEngine: "gemini-vision-per-line",
    isPerLineMode: true,
  });
  assert.equal(visionLineScore.passed, true, `Gemini Vision per-line output must pass, got: ${visionLineScore.failureReasons.join(",")}`);

  // Full-line extraction preservation: intact line.text wins over fragmented words, and per-line blocks stay split
  const extractedFullLine = extractParagraphBlocksFromPage(
    [
      {
        paragraphs: [
          {
            confidence: 82,
            bbox: { x0: 10, y0: 20, x1: 400, y1: 60 },
            lines: [
              {
                text: "یہ پوری سطر درست پڑھی گئی ہے۔",
                confidence: 82,
                bbox: { x0: 10, y0: 20, x1: 400, y1: 60 },
                words: [
                  { text: "یہ", confidence: 82, bbox: { x0: 350, y0: 20, x1: 395, y1: 58 } },
                  { text: "پوری", confidence: 82, bbox: { x0: 280, y0: 20, x1: 340, y1: 58 } },
                ],
              },
            ],
          },
        ],
      },
    ],
    "یہ پوری",
    "urd",
    500,
    800
  );
  assert.ok(
    extractedFullLine[0]?.text.includes("یہ پوری سطر درست پڑھی گئی ہے۔"),
    `Expected full line.text to be preserved over incomplete word tokens, got: ${JSON.stringify(extractedFullLine)}`
  );

  const perLineCand = makeMockCandidate("urd", [
    { text: "پہلی سطر مکمل طور پر الگ ہے", y0: 0.1, y1: 0.16, conf: 82 },
    { text: "دوسری سطر بھی اپنی جگہ الگ ہے", y0: 0.18, y1: 0.24, conf: 82 },
  ]);
  perLineCand.blocks = [
    {
      text: "پہلی سطر مکمل طور پر الگ ہے",
      confidence: 82,
      bbox: { x0: 0.1, y0: 0.1, x1: 0.9, y1: 0.16 },
      words: perLineCand.blocks[0].lines![0].words,
      lines: [perLineCand.blocks[0].lines![0]],
    },
    {
      text: "دوسری سطر بھی اپنی جگہ الگ ہے",
      confidence: 82,
      bbox: { x0: 0.1, y0: 0.18, x1: 0.9, y1: 0.24 },
      words: perLineCand.blocks[0].lines![1].words,
      lines: [perLineCand.blocks[0].lines![1]],
    },
  ];
  const altPerLineCand = makeMockCandidate("urd+ara", [
    { text: "پہلی سطر مکمل طور پر الگ ہے", y0: 0.1, y1: 0.16, conf: 78 },
    { text: "دوسری سطر بھی اپنی جگہ الگ ہے", y0: 0.18, y1: 0.24, conf: 78 },
  ]);
  const preservedPerLine = reconcileTwoPassParagraphs(perLineCand, altPerLineCand);
  assert.equal(
    preservedPerLine.paragraphs.length,
    2,
    `Expected per-line candidate to preserve 2 distinct line blocks, got ${preservedPerLine.paragraphs.length}`
  );

  // True OCR gibberish must still FAIL quality gate
  const gibberishScore = scoreOcrQuality({
    text: "x q z k v 1 9 ; ' # 2 3 @ % & * ^ ~ `",
    pageConfidence: 18,
    languageHint: "ur",
  });
  assert.equal(gibberishScore.passed, false, "Pure symbol/latin gibberish must still fail");

  // Coverage Gate: oversized floral/frame bands (>15% pageH) must NOT trigger false possiblyIncomplete
  const framedCov = evaluateOcrCoverage({
    lineBands: [
      { y0: 200, y1: 1100 }, // large decorative oval border (>15% of 1400)
      { y0: 420, y1: 470 },
      { y0: 510, y1: 560 },
    ],
    blocks: [
      {
        bbox: { x0: 0.25, y0: 0.3, x1: 0.75, y1: 0.41 },
        lines: [
          { text: "اور اگر اس کی فرمانبرداری کرو گے", bbox: { x0: 0.25, y0: 0.3, x1: 0.75, y1: 0.34 } },
          { text: "تو راہ پاؤ گے", bbox: { x0: 0.35, y0: 0.36, x1: 0.65, y1: 0.40 } },
        ],
      },
    ],
    pageHeightPx: 1400,
    text: "اور اگر اس کی فرمانبرداری کرو گے\nتو راہ پاؤ گے",
  });
  assert.equal(framedCov.expectedLineBands, 2);
  assert.equal(framedCov.possiblyIncomplete, false, "Oversized graphic border band must not cause false possiblyIncomplete");

  // Dictionary-aware reader underline suppression: verified dictionary words at ~20% stay clean, unknown noise is underlined
  const dictPrimary = makeMockCandidate("urd", [
    { text: "امت رسول عالم سکششتل", y0: 0.2, y1: 0.25, conf: 20 },
  ]);
  const dictReconciled = reconcileTwoPassParagraphs(dictPrimary, null);
  const rawLowWords = (dictReconciled.wordBoxes || [])
    .filter((w) => w.lowConfidence)
    .map((w) => w.text);
  const underlinedWords = (dictReconciled.wordBoxes || [])
    .filter((w) => w.lowConfidence && shouldUnderlineLowConfidenceWord(w.text, w.confidence))
    .map((w) => w.text);
  assert.equal(rawLowWords.length, 4, "Raw wordBoxes keep all <30% items for diagnostics");
  assert.ok(
    !underlinedWords.includes("امت") && !underlinedWords.includes("رسول") && !underlinedWords.includes("عالم"),
    `Verified dictionary words at 20% confidence must not be underlined, got: ${JSON.stringify(underlinedWords)}`
  );
  assert.ok(
    underlinedWords.includes("سکششتل"),
    `Unknown low-confidence token must remain underlined, got: ${JSON.stringify(underlinedWords)}`
  );

  // Scheduler check: valid short ocrStatus="done" quote page must NOT be flipped to low_quality by isSparseOrWatermarkText
  const shortBook: Book = {
    id: "short-done-test",
    title: "Short Page Test",
    primaryLanguage: "ur",
    sourceType: "pdf",
    rawText: "",
    pages: [{ pageNumber: 1, text: "", isScanned: true, ocrStatus: "pending" }],
    bookmarks: [],
    highlights: [],
    notes: [],
    createdAt: Date.now(),
    updatedAt: Date.now(),
    lastRead: { pageIndex: 0, sentenceIndex: 0, wordIndexInSentence: 0, progressPct: 0, updatedAt: Date.now() },
  };
  const scheduledHolder: { page: Book["pages"][number] | null } = { page: null };
  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("Scheduler short page test timeout")), 3000);
    const sched = new PdfOcrScheduler(
      shortBook,
      "balanced",
      {
        onPageUpdated: (pg) => {
          if (pg.ocrStatus && pg.ocrStatus !== "processing" && pg.ocrStatus !== "pending") {
            scheduledHolder.page = pg;
            clearTimeout(t);
            sched.dispose();
            resolve();
          }
        },
        onStatusChange: () => {},
      },
      "ur",
      true,
      false,
      {
        workerCount: 1,
        customRenderPage: async () => "data:image/png;base64,short",
        customRunOcr: async () => ({
          text: "اور اگر اُس کی فرمانبرداری کرو گے",
          paragraphs: [
            { id: "p1", pageNumber: 1, text: "اور اگر اُس کی فرمانبرداری کرو گے", language: "ur", dir: "rtl" },
          ],
          detectedPrimaryLanguage: "ur",
          engine: "tesseract-urdu-nastaliq",
          confidence: 52,
          ocrStatus: "done",
        }),
      }
    );
  });
  assert.equal(scheduledHolder.page?.ocrStatus, "done", "Scheduler must keep valid short quote page as done, not override to low_quality");
  assert.equal(scheduledHolder.page?.ocrVersion, 7, "Scheduler must stamp ocrVersion 7");

  // Storage migration check: pre-v7 low_quality recovery without local PDF
  const sampleDiag: NonNullable<Book["pages"][number]["ocrDiagnostics"]> = {
    detectedImageScript: "arabic_script",
    chosenEngine: "tesseract-urdu-nastaliq",
    chosenModel: "urd.traineddata",
    chosenLanguage: "ur",
    qualityScore: 54,
    meanConfidence: 0.52,
    dictionaryMatchRatio: 0.25,
    scriptConsistency: 0.9,
    charPlausibility: 0.85,
    passedGate: true,
    watermarkMasked: true,
    coverageRatio: 0.45,
    expectedLineBands: 8,
    recognizedLines: 4,
    possiblyIncomplete: true,
    psm: 6,
    enhanceMode: "soft_contrast",
    failureReason: "possibly_incomplete_coverage",
    timestamp: Date.now(),
  };

  const migNoSource = repairBookOnLoad({
    id: "mig-no-src",
    title: "Mig NoSrc",
    primaryLanguage: "ur",
    sourceType: "pdf",
    rawText: "",
    pages: [
      {
        pageNumber: 3,
        text: "Registration number 4371 Copyright\nاس کتاب کے جملہ حقوق محفوظ ہیں۔",
        isScanned: true,
        ocrStatus: "low_quality",
        ocrVersion: 5,
        ocrDiagnostics: sampleDiag,
      },
      {
        pageNumber: 4,
        text: "اس کتاب میں مسلمانوں کے لیے عملی نمونہ اور ہدایت کا بیان موجود ہے۔",
        isScanned: true,
        ocrStatus: "low_quality",
        ocrVersion: 6,
        ocrDiagnostics: { ...sampleDiag, failureReason: "noisy_symbols_and_digits" },
      },
    ],
    bookmarks: [],
    highlights: [],
    notes: [],
    createdAt: Date.now(),
    updatedAt: Date.now(),
    lastRead: { pageIndex: 0, sentenceIndex: 0, wordIndexInSentence: 0, progressPct: 0, updatedAt: Date.now() },
  });
  assert.equal(migNoSource.changed, true);
  assert.equal(migNoSource.book.pages[0].ocrStatus, "done");
  assert.equal(migNoSource.book.pages[0].ocrVersion, 7);
  assert.equal(migNoSource.book.pages[0].ocrDiagnostics?.failureReason, undefined);
  assert.equal(migNoSource.book.pages[1].ocrStatus, "done");
  assert.equal(migNoSource.book.pages[1].ocrVersion, 7);

  const migWithSource = repairBookOnLoad({
    ...migNoSource.book,
    id: "mig-with-src",
    hasFolderOriginal: true,
    pages: [
      {
        pageNumber: 3,
        text: "Registration number 4371 Copyright",
        isScanned: true,
        ocrStatus: "low_quality",
        ocrVersion: 6,
        ocrDiagnostics: sampleDiag,
      },
    ],
  });
  assert.equal(migWithSource.changed, true);
  assert.equal(migWithSource.book.pages[0].ocrStatus, "pending");

  // Verify Urdu Nastaliq line-height and line-by-line OCR block spacing CSS rules stay >= 2.65 / 2.9 to prevent overlap
  const indexCssText = fs.readFileSync(path.resolve("src/index.css"), "utf8");
  const nastaliqLhMatch = indexCssText.match(/\.font-urdu-nastaliq\s*\{[^}]*line-height:\s*([0-9.]+)/);
  const nastaliqLineBlockLhMatch = indexCssText.match(
    /\.font-urdu-nastaliq-lineblock\s*\{[^}]*line-height:\s*([0-9.]+)/
  );
  assert.ok(
    nastaliqLhMatch && Number(nastaliqLhMatch[1]) >= 3.0,
    `Expected .font-urdu-nastaliq line-height >= 3.0, got ${nastaliqLhMatch?.[1]}`
  );
  assert.ok(
    nastaliqLineBlockLhMatch && Number(nastaliqLineBlockLhMatch[1]) >= 3.45,
    `Expected .font-urdu-nastaliq-lineblock line-height >= 3.45, got ${nastaliqLineBlockLhMatch?.[1]}`
  );
  assert.ok(
    indexCssText.includes('[data-nastaliq-lineblock="1"]'),
    'Expected [data-nastaliq-lineblock="1"] containment/spacing rule in src/index.css'
  );
  assert.ok(
    indexCssText.includes("box-decoration-break: clone"),
    "Expected box-decoration-break: clone for clean wrapped Nastaliq sentence highlights"
  );

  console.log("   [PASS] Safe Urdu/Arabic/English post-OCR repairs, short/mixed/English quality gates, frame coverage, Nastaliq spacing, scheduler v7, and cache migration.");
}

async function runRealScannedPageTests() {
  console.log("3) Testing real scanned Seerah book pages (layout + Tesseract offline OCR)...");

  // A. Pixel & Layout analysis across page24..30
  const page24 = await loadImageRgba(path.join(ASSETS_DIR, "page24_3dad9d06.png"));
  const p24Analysis = analyzeImagePixelsForOcr(page24.rgba, page24.width, page24.height);
  assert.ok(
    p24Analysis.lineBands.length >= 12,
    `page24 tight Nastaliq must detect >=12 line bands (no collapse), got ${p24Analysis.lineBands.length}`
  );
  console.log(
    `   - page24 (tight Nastaliq): lineBands=${p24Analysis.lineBands.length}, script=${p24Analysis.detectedImageScript}`
  );

  const page25 = await loadImageRgba(path.join(ASSETS_DIR, "page25_ae1fc185.png"));
  const p25Analysis = analyzeImagePixelsForOcr(page25.rgba, page25.width, page25.height);
  assert.equal(p25Analysis.hasTwoColumns, true, "page25 (2-col TOC) must set hasTwoColumns=true");
  assert.ok(
    p25Analysis.columnSplitX !== undefined &&
      p25Analysis.columnSplitX > page25.width * 0.35 &&
      p25Analysis.columnSplitX < page25.width * 0.65,
    `page25 columnSplitX out of range: ${p25Analysis.columnSplitX}`
  );
  console.log(
    `   - page25 (2-col RTL TOC): hasTwoColumns=${p25Analysis.hasTwoColumns}, splitX=${p25Analysis.columnSplitX}/${page25.width}, bands=${p25Analysis.lineBands.length}`
  );

  // B. Preprocessing: chromatic watermark masking + footnote rule detection
  const page26 = await loadImageRgba(path.join(ASSETS_DIR, "page26_50f7e17a.png"));
  const prep26 = preprocessRgbaForOcr(page26.rgba, page26.width, page26.height, {
    enhanceMode: "adaptive_binary",
    skipWatermarks: true,
    cropMargins: false,
  });
  assert.ok(
    prep26.analysis.maskedBands.some((r) => r.role === "top_watermark"),
    "page26 chromatic top banner (www.KitaboSunnat.com) should be masked when skipWatermarks=true"
  );
  assert.ok(
    prep26.analysis.footnoteDividerYPx !== undefined,
    "page26 horizontal footnote rule should be detected in preprocessRgbaForOcr"
  );
  console.log(
    `   - page26 (prose + footnotes): masked=${prep26.analysis.maskedBands.length}, footnoteY=${prep26.analysis.footnoteDividerYPx}/${prep26.height}, bands=${prep26.analysis.lineBands.length}`
  );

  const page27 = await loadImageRgba(path.join(ASSETS_DIR, "page27_0a3ef546.png"));
  const prep27 = preprocessRgbaForOcr(page27.rgba, page27.width, page27.height, {
    enhanceMode: "adaptive_binary",
    skipWatermarks: true,
    cropMargins: false,
  });
  assert.ok(
    prep27.analysis.footnoteDividerYPx !== undefined,
    "page27 horizontal footnote rule should be detected"
  );

  const page30 = await loadImageRgba(path.join(ASSETS_DIR, "page30_3609b364.png"));
  const p30Analysis = analyzeImagePixelsForOcr(page30.rgba, page30.width, page30.height);
  console.log(
    `   - page30 (Surah Al-Ahzab + Urdu): lineBands=${p30Analysis.lineBands.length}, naskhBands=${
      p30Analysis.lineBands.filter((b) => b.likelyFontStyle === "naskh").length
    }`
  );

  // C. Real Tesseract offline worker benchmark on mixed Arabic region & 2-col RTL split
  const upscaleRgbaCanvas = (
    srcRgba: Uint8ClampedArray,
    srcW: number,
    srcH: number,
    targetMinW: number
  ) => {
    const scale = Math.max(1, targetMinW / Math.max(1, srcW));
    const dstW = Math.round(srcW * scale);
    const dstH = Math.round(srcH * scale);
    const srcC = createCanvas(srcW, srcH);
    const srcCtx = srcC.getContext("2d");
    const srcImg = srcCtx.createImageData(srcW, srcH);
    srcImg.data.set(srcRgba);
    srcCtx.putImageData(srcImg, 0, 0);

    const dstC = createCanvas(dstW, dstH);
    const dstCtx = dstC.getContext("2d");
    dstCtx.imageSmoothingEnabled = true;
    dstCtx.drawImage(srcC, 0, 0, dstW, dstH);
    const dstImg = dstCtx.getImageData(0, 0, dstW, dstH);
    return { rgba: new Uint8ClampedArray(dstImg.data), width: dstW, height: dstH };
  };

  const urdWorker = await createWorker("urd", 1, {
    langPath: TESSDATA_DIR,
    gzip: false,
    cacheMethod: "none",
  });
  const araWorker = await createWorker("ara", 1, {
    langPath: TESSDATA_DIR,
    gzip: false,
    cacheMethod: "none",
  });

  try {
    // Benchmark 1: page30 middle Quranic Arabic block (Surah Al-Ahzab ~ y=27%..70%)
    const quranCropRaw = cropRgba(
      page30.rgba,
      page30.width,
      page30.height,
      page30.width * 0.08,
      page30.height * 0.27,
      page30.width * 0.84,
      page30.height * 0.43
    );
    const quranCrop = upscaleRgbaCanvas(
      quranCropRaw.rgba,
      quranCropRaw.width,
      quranCropRaw.height,
      1500
    );
    const prepQuran = preprocessRgbaForOcr(
      quranCrop.rgba,
      quranCrop.width,
      quranCrop.height,
      { enhanceMode: "soft_contrast", skipWatermarks: false, cropMargins: false }
    );
    const quranPng = rgbaToPngBuffer(prepQuran.rgba, prepQuran.width, prepQuran.height);

    await urdWorker.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_BLOCK });
    const qUrdRes = await urdWorker.recognize(quranPng);
    const qUrdClean = cleanTesseractOcrText(qUrdRes.data.text || "", "urd");
    const qUrdScore = scoreOcrQuality({
      text: qUrdClean.join("\n\n"),
      pageConfidence: qUrdRes.data.confidence || 0,
      languageHint: "ar",
      expectedImageScript: "arabic_script",
    });

    await araWorker.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_BLOCK });
    const qAraRes = await araWorker.recognize(quranPng);
    const qAraClean = cleanTesseractOcrText(qAraRes.data.text || "", "ara");
    const qAraScore = scoreOcrQuality({
      text: qAraClean.join("\n\n"),
      pageConfidence: qAraRes.data.confidence || 0,
      languageHint: "ar",
      expectedImageScript: "arabic_script",
    });

    console.log(
      `   - Benchmark page30 Quran region: urd(score=${qUrdScore.qualityScore}, conf=${Math.round(
        qUrdRes.data.confidence || 0
      )}%, dict=${Math.round(qUrdScore.dictionaryMatchRatio * 100)}%) vs ara(score=${
        qAraScore.qualityScore
      }, conf=${Math.round(qAraRes.data.confidence || 0)}%, dict=${Math.round(
        qAraScore.dictionaryMatchRatio * 100
      )}%)`
    );
    assert.ok(
      qAraScore.qualityScore >= qUrdScore.qualityScore ||
        qAraScore.dictionaryMatchRatio >= qUrdScore.dictionaryMatchRatio,
      "ara engine must outperform or match urd on dense vocalized Surah Al-Ahzab Arabic block"
    );

    // Benchmark 2: page25 2-column RTL split scan (upscaled to ~1650px width)
    const p25Up = upscaleRgbaCanvas(page25.rgba, page25.width, page25.height, 1650);
    const prep25 = preprocessRgbaForOcr(p25Up.rgba, p25Up.width, p25Up.height, {
      enhanceMode: "soft_contrast",
      skipWatermarks: true,
      cropMargins: false,
    });
    const splitX =
      prep25.analysis.columnSplitX ||
      Math.round((p25Analysis.columnSplitX || page25.width / 2) * (prep25.width / page25.width));
    const topBodyY = Math.round(prep25.height * 0.16);
    const bodyH = Math.round(prep25.height * 0.8);

    const rightCol = cropRgba(
      prep25.rgba,
      prep25.width,
      prep25.height,
      splitX,
      topBodyY,
      prep25.width - splitX,
      bodyH
    );
    const leftCol = cropRgba(
      prep25.rgba,
      prep25.width,
      prep25.height,
      0,
      topBodyY,
      splitX,
      bodyH
    );

    await urdWorker.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_BLOCK });
    const rightRes = await urdWorker.recognize(
      rgbaToPngBuffer(rightCol.rgba, rightCol.width, rightCol.height)
    );
    const leftRes = await urdWorker.recognize(
      rgbaToPngBuffer(leftCol.rgba, leftCol.width, leftCol.height)
    );
    const rtlCombined = `${cleanTesseractOcrText(rightRes.data.text || "", "urd").join("\n")}\n\n${cleanTesseractOcrText(
      leftRes.data.text || "",
      "urd"
    ).join("\n")}`;
    const rtlScore = scoreOcrQuality({
      text: rtlCombined,
      pageConfidence: ((rightRes.data.confidence || 0) + (leftRes.data.confidence || 0)) / 2,
      languageHint: "ur",
      expectedImageScript: "arabic_script",
    });
    assert.ok(
      rtlCombined.length >= 120 && rtlScore.dictionaryMatchRatio > 0.12,
      `page25 RTL column scan produced usable text (${rtlCombined.length} chars, dict=${rtlScore.dictionaryMatchRatio})`
    );
    assert.ok(
      !/KitaboSunnat/i.test(rtlCombined),
      "Masked KitaboSunnat URL must not leak into page25 text"
    );
    console.log(
      `   - Benchmark page25 2-col RTL split: chars=${rtlCombined.length}, score=${rtlScore.qualityScore}, dict=${Math.round(
        rtlScore.dictionaryMatchRatio * 100
      )}%`
    );

    // Benchmark 3: page26 full prose page with Sauvola adaptive_binary + soft_contrast + post-corrections
    const p26Up = upscaleRgbaCanvas(page26.rgba, page26.width, page26.height, 1650);
    const prep26Scaled = preprocessRgbaForOcr(p26Up.rgba, p26Up.width, p26Up.height, {
      enhanceMode: "adaptive_binary",
      skipWatermarks: true,
      cropMargins: true,
    });
    const res26 = await urdWorker.recognize(
      rgbaToPngBuffer(prep26Scaled.rgba, prep26Scaled.width, prep26Scaled.height)
    );
    const cleaned26 = cleanTesseractOcrText(res26.data.text || "", "urd").join("\n\n");
    const score26 = scoreOcrQuality({
      text: cleaned26,
      pageConfidence: res26.data.confidence || 0,
      languageHint: "ur",
      expectedImageScript: "arabic_script",
    });
    assert.ok(
      cleaned26.length >= 250 && score26.qualityScore >= 35,
      `page26 expected usable Urdu extraction, got len=${cleaned26.length}, score=${score26.qualityScore}, dict=${score26.dictionaryMatchRatio}`
    );
    assert.ok(
      !/KitaboSunnat/i.test(cleaned26),
      "Masked KitaboSunnat URL must not leak into page26 text"
    );
    console.log(
      `   - Benchmark page26 prose: chars=${cleaned26.length}, score=${score26.qualityScore}, dict=${Math.round(
        score26.dictionaryMatchRatio * 100
      )}%, conf=${Math.round(res26.data.confidence || 0)}%`
    );

    // Benchmark 4: English UI screenshot script detection + image_78103c35 pastel highlight + mixed Naskh/Nastaliq
    const uiShot = await loadImageRgba(
      path.join(ASSETS_DIR, "WhatsApp_Image_2026-11-30_at_11.06.34_AM_fee36403.jpeg")
    );
    const uiAnalysis = analyzeImagePixelsForOcr(uiShot.rgba, uiShot.width, uiShot.height);
    assert.equal(
      uiAnalysis.detectedImageScript,
      "latin",
      `English UI screenshot must classify as latin, got ${uiAnalysis.detectedImageScript}`
    );

    const p78 = await loadImageRgba(path.join(ASSETS_DIR, "image_78103c35.png"));
    const p78Up = upscaleRgbaCanvas(p78.rgba, p78.width, p78.height, 1650);
    const prep78 = preprocessRgbaForOcr(p78Up.rgba, p78Up.width, p78Up.height, {
      enhanceMode: "soft_contrast",
      skipWatermarks: true,
      cropMargins: true,
    });
    const res78 = await urdWorker.recognize(
      rgbaToPngBuffer(prep78.rgba, prep78.width, prep78.height)
    );
    const cleaned78 = applySafeRtlOcrPostCorrections(
      cleanTesseractOcrText(res78.data.text || "", "urd").join("\n\n"),
      { targetScript: "ur" }
    ).text;
    const score78 = scoreOcrQuality({
      text: cleaned78,
      pageConfidence: res78.data.confidence || 0,
      languageHint: "ur",
      expectedImageScript: "arabic_script",
    });
    assert.equal(
      score78.passed,
      true,
      `image_78103c35 highlighted mixed page must pass quality gate, got: ${score78.failureReasons.join(",")}`
    );
    console.log(
      `   - Benchmark image_78103c35 mixed highlighted: score=${score78.qualityScore}, dict=${Math.round(
        score78.dictionaryMatchRatio * 100
      )}%, conf=${Math.round(res78.data.confidence || 0)}%, uiScript=${uiAnalysis.detectedImageScript}`
    );

    // Benchmark 5: image_5dc2289e (Page 18 low-res framed mixed Urdu + Quranic Ayah + Arabic Durood + clipped green URL)
    const p18 = await loadImageRgba(path.join(ASSETS_DIR, "image_5dc2289e.png"));
    const p18Up = upscaleRgbaCanvas(
      p18.rgba,
      p18.width,
      p18.height,
      Math.round(p18.width * 3.35)
    );
    const prep18 = preprocessRgbaForOcr(p18Up.rgba, p18Up.width, p18Up.height, {
      metricProfile: "nastaliq",
      enhanceMode: "soft_contrast",
      skipWatermarks: false,
      suppressBoxRules: true,
      cropMargins: true,
    });
    assert.ok(
      prep18.analysis.lineBands.length >= 7 && prep18.analysis.lineBands.length <= 15,
      `image_5dc2289e must preserve clean body line bands without splitting into fragments, got ${prep18.analysis.lineBands.length}`
    );
    await urdWorker.setParameters({
      tessedit_pageseg_mode: PSM.SINGLE_BLOCK,
      preserve_interword_spaces: "1",
      user_defined_dpi: "300",
    });
    const res18 = await urdWorker.recognize(
      rgbaToPngBuffer(prep18.rgba, prep18.width, prep18.height)
    );
    const cleaned18 = applySafeRtlOcrPostCorrections(
      cleanTesseractOcrText(res18.data.text || "", "urd").join("\n\n"),
      { targetScript: "ur" }
    ).text;
    const score18 = scoreOcrQuality({
      text: cleaned18,
      pageConfidence: res18.data.confidence || 0,
      languageHint: "ur",
      expectedImageScript: "arabic_script",
    });
    assert.equal(
      score18.passed,
      true,
      `image_5dc2289e Page 18 must pass quality gate, got: ${score18.failureReasons.join(",")} (text=${cleaned18.slice(0, 120)})`
    );
    assert.ok(
      score18.qualityScore >= 50,
      `image_5dc2289e Page 18 expected qualityScore >= 50, got ${score18.qualityScore}`
    );
    assert.ok(
      !/31108010|KitaboSunnat/i.test(cleaned18),
      `Clipped top URL sliver / frame border noise must not leak into Page 18 output, got: ${cleaned18.slice(0, 120)}`
    );
    console.log(
      `   - Benchmark image_5dc2289e Page 18 mixed Urdu/Arabic: bands=${prep18.analysis.lineBands.length}, score=${score18.qualityScore}, dict=${Math.round(
        score18.dictionaryMatchRatio * 100
      )}%, conf=${Math.round(res18.data.confidence || 0)}%`
    );
  } finally {
    await urdWorker.terminate();
    await araWorker.terminate();
  }
}

async function main() {
  console.log("=== KitabSuno Offline Urdu/Arabic OCR & .txt Upgrade Verification ===");
  await runTxtSuite();
  await runPostCorrectionAndReconcilerSuite();
  await runRealScannedPageTests();
  console.log("ALL OCR & TXT UPGRADE VERIFICATION CHECKS PASSED.");
}

main().catch((err) => {
  console.error("VERIFICATION FAILED:", err);
  process.exit(1);
});
