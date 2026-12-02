import assert from "node:assert/strict";

// Provide lightweight localStorage shim for Node test execution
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

import {
  addManualOcrCorrection,
  applyLearnedOcrCorrections,
  exportAdaptiveDictionaryJson,
  exportTrainingPairsBundleJson,
  importAdaptiveDictionaryJson,
  learnFromPageEditDiff,
  loadAdaptiveProfile,
  resetAdaptiveLearning,
  setAutoApplyRepeatedFixes,
} from "../src/lib/adaptiveLearning";
import {
  computeContentHash,
  createMemoryFolderDriver,
  executeTransactionalBookDelete,
  findRelinkMatch,
  getAppCacheStats,
  readOcrPagesJsonl,
  restoreLibraryFromFolder,
  setActiveFolderDriverForTest,
  syncBookPageOcrToFolder,
  syncFullBookToFolder,
  syncLibraryManifestToFolder,
} from "../src/lib/folderStorage";
import { analyzeImagePixelsForOcr } from "../src/lib/ocrImageAnalyzer";
import {
  partitionWatermarkAndUrlLines,
  scoreOcrQuality,
} from "../src/lib/ocrQualityGate";
import type { Book, PendingDeleteBatch } from "../src/types/book";

function makeSampleBook(
  id: string,
  title: string,
  hash: string,
  extra?: Partial<Book>
): Book {
  const now = Date.now();
  return {
    id,
    title,
    author: "Test Author",
    sourceType: "pdf",
    primaryLanguage: "ur",
    createdAt: now,
    updatedAt: now,
    pages: [
      {
        pageNumber: 1,
        text: "یہ ایک آزمائشی صفحہ ہے۔",
        isScanned: true,
        ocrStatus: "done",
        ocrConfidence: 0.92,
        ocrEngine: "tesseract-urd",
        ocrVersion: 2,
        userEdited: true,
      },
      {
        pageNumber: 2,
        text: "دوسرا صفحہ بھی محفوظ ہے۔",
        isScanned: true,
        ocrStatus: "done",
        ocrConfidence: 0.9,
      },
    ],
    rawText: "یہ ایک آزمائشی صفحہ ہے۔",
    lastRead: {
      pageIndex: 1,
      sentenceIndex: 0,
      wordIndexInSentence: 0,
      progressPct: 50,
      updatedAt: now,
    },
    isFinished: false,
    bookmarks: [2],
    bookmarkItems: [{ pageNumber: 2, createdAt: now }],
    notes: [{ id: "n1", pageNumber: 1, text: "اہم حوالہ", createdAt: now, updatedAt: now }],
    highlights: [],
    hasFolderOriginal: true,
    contentHash: hash,
    fingerprint: hash,
    fileSizeBytes: 12345,
    originalExt: "pdf",
    originalFileName: `${title}.pdf`,
    ...extra,
  };
}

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

async function runTests() {
  console.log("1) Testing Add-on D ocr.jsonl + state.json + non-destructive delete...");
  const mem = createMemoryFolderDriver({}, { displayName: "Android/media/com.kitabsuno.app/KitabSuno" });
  setActiveFolderDriverForTest(mem, {
    backend: "android-media",
    displayName: "Android/media/com.kitabsuno.app/KitabSuno",
    configuredAt: Date.now(),
  });

  const bookA = makeSampleBook("book_a", "کتاب الف", "hash_a");
  const bookB = makeSampleBook("book_b", "کتاب ب", "hash_b", {
    sourceUri: "content://com.android.externalstorage.documents/document/primary%3ADownload%2FbookB.pdf",
    canDeleteOriginal: false,
    hasFolderOriginal: false,
  });
  const idbBooks = new Map<string, Book>([
    [bookA.id, bookA],
    [bookB.id, bookB],
  ]);

  await syncFullBookToFolder(bookA, {
    sourceFile: new Blob(["%PDF-1.4-A"], { type: "application/pdf" }),
    copyOriginal: true,
  });
  await syncFullBookToFolder(bookB, { copyOriginal: false });
  await syncBookPageOcrToFolder(
    bookA.id,
    {
      pageNumber: 3,
      text: "تیسرا صفحہ JSONL اپینڈ سے شامل ہوا۔",
      isScanned: true,
      ocrStatus: "done",
      ocrConfidence: 0.88,
      ocrEngine: "tesseract-urd",
    },
    "ur"
  );
  await syncLibraryManifestToFolder([bookA, bookB]);

  const initialFiles = mem.dumpFiles();
  assert.ok(initialFiles["books/book_a/meta.json"], "meta.json must exist");
  assert.ok(initialFiles["books/book_a/state.json"], "state.json must exist");
  assert.ok(initialFiles["books/book_a/ocr.jsonl"], "ocr.jsonl must exist");
  const jsonlRead = await readOcrPagesJsonl(bookA.id);
  assert.equal(jsonlRead.pages.length, 3, "ocr.jsonl append must persist 3 pages");

  let stoppedBook = "";
  let cancelledOcrBook = "";

  // Delete bookA with appOnly -> removes KitabSuno data only cleanly without touching bookB
  const failA = await executeTransactionalBookDelete(bookA, "appOnly", {
    stopActiveAudioAndNotification: (id) => {
      stoppedBook = id;
    },
    cancelAndDisposeOcr: (id) => {
      cancelledOcrBook = id;
    },
    deleteFromIndexedDb: async (id) => {
      idbBooks.delete(id);
    },
    verifyIndexedDbEmpty: async (id) => !idbBooks.has(id),
    remainingBooksProvider: () => Array.from(idbBooks.values()),
  });

  assert.equal(failA, null, "appOnly delete should succeed cleanly");
  assert.equal(stoppedBook, "book_a");
  assert.equal(cancelledOcrBook, "book_a");
  assert.equal(idbBooks.has("book_a"), false);
  assert.equal(idbBooks.has("book_b"), true, "bookB in IDB must remain untouched");

  const filesAfterAppOnly = mem.dumpFiles();
  assert.equal(
    Object.keys(filesAfterAppOnly).some((k) => k.startsWith("books/book_a/")),
    false,
    "books/book_a directory must be removed"
  );
  assert.ok(
    filesAfterAppOnly["books/book_b/meta.json"],
    "bookB files must stay intact when bookA is deleted"
  );

  // Delete bookB with deleteFiles (canDeleteOriginal=false) -> cleans app data safely
  const failB = await executeTransactionalBookDelete(bookB, "deleteFiles", {
    deleteFromIndexedDb: async (id) => {
      idbBooks.delete(id);
    },
    verifyIndexedDbEmpty: async (id) => !idbBooks.has(id),
    remainingBooksProvider: () => Array.from(idbBooks.values()),
  });
  assert.equal(failB, null);
  const filesAfterDeleteAll = mem.dumpFiles();
  assert.equal(
    Object.keys(filesAfterDeleteAll).some((k) => k.startsWith("books/book_b/")),
    false,
    "books/book_b metadata must be removed"
  );

  console.log("2) Testing partial failure reporting + retry cleanup...");
  const failSet = new Set<string>(["books/book_c"]);
  const memFail = createMemoryFolderDriver({}, { failPaths: failSet });
  setActiveFolderDriverForTest(memFail, {
    backend: "android-media",
    displayName: "Android/media/com.kitabsuno.app/KitabSuno",
    configuredAt: Date.now(),
  });
  const bookC = makeSampleBook("book_c", "Retry Book", "hash_c");
  const idbC = new Map<string, Book>([[bookC.id, bookC]]);
  await syncFullBookToFolder(bookC, {
    sourceFile: new Blob(["%PDF-C"], { type: "application/pdf" }),
    copyOriginal: true,
  });
  await syncLibraryManifestToFolder([bookC]);

  const partialFailure = await executeTransactionalBookDelete(bookC, "appOnly", {
    deleteFromIndexedDb: async (id) => {
      idbC.delete(id);
    },
    verifyIndexedDbEmpty: async (id) => !idbC.has(id),
    remainingBooksProvider: () => Array.from(idbC.values()),
  });

  assert.ok(partialFailure, "Partial failure detail must be returned");
  assert.deepEqual(partialFailure.failedSteps, ["folder_book_files"]);
  assert.equal(idbC.has("book_c"), false, "Other steps must continue on single step failure");

  failSet.clear();
  const retryFailure = await executeTransactionalBookDelete(bookC, "appOnly", {
    deleteFromIndexedDb: async (id) => {
      idbC.delete(id);
    },
    verifyIndexedDbEmpty: async (id) => !idbC.has(id),
    remainingBooksProvider: () => Array.from(idbC.values()),
  });
  assert.equal(retryFailure, null, "Retry cleanup must succeed cleanly");

  console.log("3) Testing corrupt manifest fallback scan + ocr.jsonl + state.json + .bak recovery...");
  const memBak = createMemoryFolderDriver({
    "library.json.bak": JSON.stringify({
      schemaVersion: 2,
      books: [{ id: "bak_1", title: "Backup Book", sourceType: "pdf", primaryLanguage: "en", pageCount: 1, addedAt: 1, updatedAt: 2 }],
    }),
  });
  const bakRead = await memBak.readText("library.json");
  assert.equal(bakRead.exists, true);
  assert.equal(bakRead.recoveredFromBackup, true);

  const memRestore = createMemoryFolderDriver({
    "library.json": "{CORRUPT_JSON!!!",
    "books/good_1/meta.json": JSON.stringify({
      schemaVersion: 2,
      id: "good_1",
      title: "صحیح کتاب",
      author: "مصنف",
      sourceType: "pdf",
      primaryLanguage: "ur",
      pageCount: 2,
      addedAt: 1000,
      updatedAt: 2000,
      contentHash: "goodhash1",
      fingerprint: "goodhash1",
      originalExt: "pdf",
    }),
    "books/good_1/book.pdf": new TextEncoder().encode("%PDF-GOOD"),
    "books/good_1/state.json": JSON.stringify({
      schemaVersion: 2,
      progress: {
        pageIndex: 1,
        sentenceIndex: 0,
        wordIndexInSentence: 0,
        progressPct: 100,
        updatedAt: 3000,
      },
      finished: true,
      bookmarks: [2],
      bookmarkItems: [{ pageNumber: 2, createdAt: 3000 }],
      notes: [],
      highlights: [],
      updatedAt: 3000,
    }),
    "books/good_1/ocr.jsonl": [
      JSON.stringify({ pageNumber: 1, text: "بحال شدہ متن اول", confidence: 0.95, userEdited: true }),
      "{CORRUPT_JSONL_LINE",
      JSON.stringify({ pageNumber: 2, text: "بحال شدہ متن دوم", confidence: 0.91 }),
    ].join("\n"),
    "books/bad_corrupt/meta.json": "{BROKEN_META",
    "books/bad_corrupt/ocr.jsonl": "{BROKEN_OCR",
  });
  setActiveFolderDriverForTest(memRestore, {
    backend: "android-media",
    displayName: "Android/media/com.kitabsuno.app/KitabSuno",
    configuredAt: Date.now(),
  });

  const restored = await restoreLibraryFromFolder();
  assert.equal(restored.rebuiltFromScan, true, "Corrupt library.json triggers scan rebuild");
  assert.equal(restored.restoredBooks, 1, "Damaged book directory with zero pages skipped");
  assert.equal(restored.restoredOcrPages, 2, "Both valid JSONL lines recovered despite corrupt line");
  assert.equal(restored.books[0].id, "good_1");
  assert.equal(restored.books[0].isFinished, true);
  assert.equal(restored.books[0].pages[0].userEdited, true);
  assert.ok(restored.skippedItems.length >= 2, "Corrupt meta/ocr reported cleanly");

  const pendingBatches: PendingDeleteBatch[] = [
    {
      batchId: "batch1",
      bookIds: ["good_1"],
      mode: "appOnly",
      snapshots: [],
      createdAt: Date.now(),
      expiresAt: Date.now() + 8000,
    },
  ];
  await syncLibraryManifestToFolder(restored.books, undefined, pendingBatches);
  const restoredWithPending = await restoreLibraryFromFolder();
  assert.equal(restoredWithPending.restoredBooks, 0, "Pending delete books excluded");
  assert.equal(restoredWithPending.pendingDeletesFromManifest.length, 1);

  console.log("4) Testing Add-on F relink matching (exact & renamed) + contentHash + cache stats...");
  const h1 = await computeContentHash(new Blob(["KitabSuno Offline Data"]));
  const h2 = await computeContentHash(new Blob(["KitabSuno Offline Data"]));
  assert.equal(h1, h2);
  assert.ok(h1.length >= 8);

  const missingBook = makeSampleBook("miss_1", "Book", "fp_book_999", {
    originalFileName: "Tafsir.pdf",
    fileSizeBytes: 500_000,
    fingerprint: "fp_book_999",
  });
  const candidates = [
    { uri: "content://doc/other", name: "Other.pdf", size: 500_000, lastModified: 1, fingerprint: "fp_other" },
    { uri: "content://doc/renamed", name: "Tafsir_Renamed_v2.pdf", size: 500_000, lastModified: 2, fingerprint: "fp_book_999" },
  ];
  const relinkMatch = await findRelinkMatch(missingBook, candidates);
  assert.ok(relinkMatch, "Renamed file with matching size & fingerprint must match");
  assert.equal(relinkMatch.candidate.uri, "content://doc/renamed");

  const cacheStats = await getAppCacheStats();
  assert.equal(typeof cacheStats.cacheBytes, "number");

  console.log("5) Testing Add-on E pixel watermark masking + script detection...");
  const imgW = 400;
  const imgH = 260;
  const rgba = new Uint8ClampedArray(imgW * imgH * 4);
  fillRect(rgba, imgW, 0, 0, imgW - 1, imgH - 1, 252, 250, 245); // Off-white paper
  // Green watermark banner at top (y=8..28) with small Latin URL-like stems
  fillRect(rgba, imgW, 0, 8, imgW - 1, 28, 190, 232, 195);
  for (let x = 70; x < 320; x += 9) {
    fillRect(rgba, imgW, x, 13, x + 3, 24, 15, 70, 25);
  }
  // Body RTL lines (y=60..210) with ascender stems + wide cursive ligatures + detached nuqta dots
  for (const lineY of [65, 115, 165]) {
    for (let x = 40; x < 350; x += 34) {
      fillRect(rgba, imgW, x, lineY, x + 22, lineY + 12, 18, 18, 18); // wide cursive ligature body
      fillRect(rgba, imgW, x + 25, lineY - 9, x + 28, lineY + 18, 18, 18, 18); // Alif/Lam vertical stroke bridging dot rows
      fillRect(rgba, imgW, x + 6, lineY - 7, x + 9, lineY - 4, 18, 18, 18); // nuqta above
      fillRect(rgba, imgW, x + 14, lineY + 15, x + 17, lineY + 18, 18, 18, 18); // nuqta below
    }
  }
  const pixelAnalysis = analyzeImagePixelsForOcr(rgba, imgW, imgH);
  assert.ok(
    pixelAnalysis.maskedBands.some((b) => b.role === "top_watermark"),
    "Top colored URL watermark banner must be masked"
  );
  assert.equal(
    pixelAnalysis.detectedImageScript,
    "arabic_script",
    "Wide ligature + nuqta dot geometry must classify as arabic_script"
  );

  console.log("6) Testing Add-on E OCR quality gate, watermark stripping, & adaptive dictionary...");
  const wmStrip = partitionWatermarkAndUrlLines(
    "www.KitaboSunnat.com\nعلم حاصل کرنا ہر مسلمان پر فرض ہے۔\nڈاؤن لوڈ کیجیے",
    true
  );
  assert.equal(wmStrip.cleanText, "علم حاصل کرنا ہر مسلمان پر فرض ہے۔");
  assert.equal(wmStrip.skippedLines.length, 2);

  const cleanUrduQ = scoreOcrQuality({
    text: "علم حاصل کرنا ہر مسلمان پر فرض ہے۔ یہ ایک کتاب ہے اور ہم اس کا مطالعہ کر رہے ہیں۔",
    pageConfidence: 88,
    expectedImageScript: "arabic_script",
    languageHint: "ur",
  });
  assert.equal(cleanUrduQ.passed, true, "Clean Urdu text must pass quality gate");
  assert.ok(cleanUrduQ.qualityScore >= 55);

  const garbledUrduQ = scoreOcrQuality({
    text: "tiie wet tole 6: Lh Laser turvyt xqz bnm qwp",
    pageConfidence: 32,
    expectedImageScript: "arabic_script",
    languageHint: "ur",
  });
  assert.equal(garbledUrduQ.passed, false, "Garbled Latin on Urdu scan must be rejected as low_quality");
  assert.ok(garbledUrduQ.qualityScore < 40);
  assert.ok(
    garbledUrduQ.failureReasons.includes("script_mismatch_latin_on_arabic_page"),
    "Must report script mismatch failure reason"
  );

  resetAdaptiveLearning();
  learnFromPageEditDiff(
    "یہ کتاپ بہت مفید ہے۔",
    "یہ کتاب بہت مفید ہے۔",
    { bookId: "book_diff", pageNumber: 1, language: "ur", engine: "tesseract-urd" }
  );
  addManualOcrCorrection("مفیدد", "مفید");
  const fixedOn = applyLearnedOcrCorrections("یہ کتاپ مفیدد ہے۔", "book_diff");
  assert.equal(fixedOn.text, "یہ کتاب مفید ہے۔");
  assert.equal(fixedOn.appliedCount, 2);

  setAutoApplyRepeatedFixes(false);
  const fixedOff = applyLearnedOcrCorrections("یہ کتاپ مفیدد ہے۔", "book_diff");
  assert.equal(fixedOff.text, "یہ کتاپ مفیدد ہے۔", "Disabling autoApplyRepeatedFixes stops auto rewrite");
  setAutoApplyRepeatedFixes(true);

  const dictJson = exportAdaptiveDictionaryJson();
  const pairsJson = exportTrainingPairsBundleJson();
  assert.ok(JSON.parse(pairsJson).pairCount >= 1, "Training pair must be exported");

  resetAdaptiveLearning();
  const importedCounts = importAdaptiveDictionaryJson(dictJson);
  assert.ok(importedCounts.importedCorrections >= 2);
  assert.ok(loadAdaptiveProfile().ocrCorrections.length >= 2);

  console.log("ALL ADD-ON D, E & F VERIFICATION TESTS PASSED.");
}

runTests().catch((err) => {
  console.error("Verification failed:", err);
  process.exit(1);
});
