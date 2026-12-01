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
  computeContentHash,
  createMemoryFolderDriver,
  executeTransactionalBookDelete,
  restoreLibraryFromFolder,
  setActiveFolderDriverForTest,
  syncFullBookToFolder,
  syncLibraryManifestToFolder,
} from "../src/lib/folderStorage";
import type { Book, PendingDeleteBatch } from "../src/types/book";

function makeSampleBook(id: string, title: string, hash: string): Book {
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
        ocrVersion: 1,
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
    originalExt: "pdf",
    originalFileName: `${title}.pdf`,
  };
}

async function runTests() {
  console.log("1) Testing folder write-through + appOnly & deleteFiles transactional delete...");
  const mem = createMemoryFolderDriver({}, { displayName: "Documents/KitabSuno" });
  setActiveFolderDriverForTest(mem, {
    backend: "opfs",
    displayName: "Documents/KitabSuno",
    configuredAt: Date.now(),
  });

  const bookA = makeSampleBook("book_a", "کتاب الف", "hash_a");
  const bookB = makeSampleBook("book_b", "کتاب ب", "hash_b");
  const idbBooks = new Map<string, Book>([
    [bookA.id, bookA],
    [bookB.id, bookB],
  ]);

  await syncFullBookToFolder(bookA, {
    sourceFile: new Blob(["%PDF-1.4-A"], { type: "application/pdf" }),
  });
  await syncFullBookToFolder(bookB, {
    sourceFile: new Blob(["%PDF-1.4-B"], { type: "application/pdf" }),
  });
  await syncLibraryManifestToFolder([bookA, bookB]);

  let stoppedBook = "";
  let cancelledOcrBook = "";

  // Delete bookA with appOnly -> keeps original in kept/, deletes books/book_a/ and covers/book_a.jpg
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
  assert.ok(
    Object.keys(filesAfterAppOnly).some((k) => k.startsWith("kept/") && k.endsWith(".pdf")),
    "appOnly must preserve original file in kept/"
  );
  assert.equal(
    Object.keys(filesAfterAppOnly).some((k) => k.startsWith("books/book_a/")),
    false,
    "books/book_a directory must be removed"
  );
  assert.ok(
    filesAfterAppOnly["books/book_b/meta.json"],
    "bookB files must stay intact when bookA is deleted"
  );

  // Delete bookB with deleteFiles -> removes everything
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
    "deleteFiles must delete all folder files for bookB"
  );

  console.log("2) Testing partial failure reporting + retry cleanup...");
  const failSet = new Set<string>(["books/book_c"]);
  const memFail = createMemoryFolderDriver({}, { failPaths: failSet });
  setActiveFolderDriverForTest(memFail, {
    backend: "opfs",
    displayName: "Documents/KitabSuno",
    configuredAt: Date.now(),
  });
  const bookC = makeSampleBook("book_c", "Retry Book", "hash_c");
  const idbC = new Map<string, Book>([[bookC.id, bookC]]);
  await syncFullBookToFolder(bookC, {
    sourceFile: new Blob(["%PDF-C"], { type: "application/pdf" }),
  });
  await syncLibraryManifestToFolder([bookC]);

  const partialFailure = await executeTransactionalBookDelete(bookC, "deleteFiles", {
    deleteFromIndexedDb: async (id) => {
      idbC.delete(id);
    },
    verifyIndexedDbEmpty: async (id) => !idbC.has(id),
    remainingBooksProvider: () => Array.from(idbC.values()),
  });

  assert.ok(partialFailure, "Partial failure detail must be returned");
  assert.deepEqual(partialFailure.failedSteps, ["folder_book_files"]);
  assert.equal(idbC.has("book_c"), false, "Other steps must continue on single step failure");

  // Retry after clearing failure
  failSet.clear();
  const retryFailure = await executeTransactionalBookDelete(bookC, "deleteFiles", {
    deleteFromIndexedDb: async (id) => {
      idbC.delete(id);
    },
    verifyIndexedDbEmpty: async (id) => !idbC.has(id),
    remainingBooksProvider: () => Array.from(idbC.values()),
  });
  assert.equal(retryFailure, null, "Retry cleanup must succeed cleanly");

  console.log("3) Testing corrupt manifest fallback scan + damaged item skipping + .bak recovery...");
  const memBak = createMemoryFolderDriver({
    "library.json.bak": JSON.stringify({
      schemaVersion: 1,
      books: [{ id: "bak_1", title: "Backup Book", sourceType: "pdf", primaryLanguage: "en", pageCount: 1, addedAt: 1, updatedAt: 2 }],
    }),
  });
  const bakRead = await memBak.readText("library.json");
  assert.equal(bakRead.exists, true);
  assert.equal(bakRead.recoveredFromBackup, true);

  const memRestore = createMemoryFolderDriver({
    "library.json": "{CORRUPT_JSON!!!",
    "books/good_1/meta.json": JSON.stringify({
      schemaVersion: 1,
      id: "good_1",
      title: "صحیح کتاب",
      author: "مصنف",
      sourceType: "pdf",
      primaryLanguage: "ur",
      pageCount: 1,
      addedAt: 1000,
      updatedAt: 2000,
      contentHash: "goodhash1",
      originalExt: "pdf",
    }),
    "books/good_1/book.pdf": new TextEncoder().encode("%PDF-GOOD"),
    "books/good_1/progress.json": JSON.stringify({
      pageIndex: 0,
      sentenceIndex: 1,
      wordIndexInSentence: 0,
      progressPct: 100,
      finished: true,
      updatedAt: 3000,
    }),
    "books/good_1/ocr/page-0001.json": JSON.stringify({
      pageNumber: 1,
      text: "بحال شدہ متن",
      confidence: 0.95,
      userEdited: true,
    }),
    "books/bad_corrupt/meta.json": "{BROKEN_META",
    "books/bad_corrupt/ocr/page-0001.json": "{BROKEN_OCR",
  });
  setActiveFolderDriverForTest(memRestore, {
    backend: "opfs",
    displayName: "Documents/KitabSuno",
    configuredAt: Date.now(),
  });

  const restored = await restoreLibraryFromFolder();
  assert.equal(restored.rebuiltFromScan, true, "Corrupt library.json triggers scan rebuild");
  assert.equal(restored.restoredBooks, 1, "Damaged book directory with zero pages skipped");
  assert.equal(restored.restoredOcrPages, 1);
  assert.equal(restored.books[0].id, "good_1");
  assert.equal(restored.books[0].pages[0].userEdited, true);
  assert.ok(restored.skippedItems.length >= 2, "Corrupt meta/ocr reported cleanly");

  // Verify pendingDeletes excluded during restore
  const pendingBatches: PendingDeleteBatch[] = [
    {
      batchId: "batch1",
      bookIds: ["good_1"],
      mode: "deleteFiles",
      snapshots: [],
      createdAt: Date.now(),
      expiresAt: Date.now() + 8000,
    },
  ];
  await syncLibraryManifestToFolder(restored.books, undefined, pendingBatches);
  const restoredWithPending = await restoreLibraryFromFolder();
  assert.equal(restoredWithPending.restoredBooks, 0, "Pending delete books excluded");
  assert.equal(restoredWithPending.pendingDeletesFromManifest.length, 1);

  console.log("4) Testing contentHash determinism for duplicate & re-import...");
  const h1 = await computeContentHash(new Blob(["KitabSuno Offline Data"]));
  const h2 = await computeContentHash(new Blob(["KitabSuno Offline Data"]));
  assert.equal(h1, h2);
  assert.ok(h1.length >= 8);

  console.log("ALL ADD-ON A & B VERIFICATION TESTS PASSED.");
}

runTests().catch((err) => {
  console.error("Verification failed:", err);
  process.exit(1);
});
