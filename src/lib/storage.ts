import JSZip from "jszip";
import type {
  Book,
  BookPage,
  ImportErrorLogEntry,
  ReaderSettings,
  ReadingProgress,
} from "../types/book";
import {
  cleanPdfExtractedText,
  detectLanguage,
  isLikelyOcrGibberish,
  isSparseOrWatermarkText,
} from "./textProcessor";
import { scoreOcrQuality } from "./ocrQualityGate";
import {
  getActiveFolderDriver,
  inferOriginalExtension,
  readExternalUriBlobNative,
  readOriginalBookBlobFromFolder,
  syncFullBookToFolder,
  syncLibraryManifestToFolder,
} from "./folderStorage";
import {
  deleteBookPageImages,
  putPersistedPageImageDataUrl,
  clearAllPageImageCache,
} from "./pageImageCache";
import { hasSessionFileBlob } from "./pdfConfig";
import { isNativeCapacitorApp } from "./apiClient";

const IDB_BLOB_PURGE_KEY = "kitabsuno_idb_blobs_purged_v27";

export const MAX_IDB_BLOB_BYTES = 80 * 1024 * 1024;
const DB_NAME = "KitabSunoDB";
const DB_VERSION = 3;
const STORE_BOOKS = "books";
const STORE_BOOK_FILES = "bookFiles";
const STORE_AUDIO_CACHE = "audioCache";
const SETTINGS_KEY = "kitabsuno_settings_v1";
const VOICE_MIGRATED_KEY = "kitabsuno_voice_migrated_v3_offline";
const SEEDED_KEY = "kitabsuno_seeded_v1";
const IMPORT_ERROR_LOGS_KEY = "kitabsuno_import_error_logs_v1";

export const DEFAULT_SETTINGS: ReaderSettings = {
  theme: "system",
  readingSurface: "standard",
  fontSize: 20,
  fontScalePct: 100,
  lineSpacing: "comfortable",
  pageWidth: "standard",
  dyslexiaFriendly: false,
  focusRuler: false,
  reduceMotion: false,
  strictLocalPrivacy: isNativeCapacitorApp(),
  uiLanguage: "ur",
  urduFont: "nastaliq",
  playbackRate: 1.0,
  pitch: 1.0,
  volume: 1.0,
  voiceMode: "device",
  ocrLanguageOverride: "auto",
  stripDiacriticsForSpeech: false,
  autoOcr: true,
  skipWatermarksAndUrls: false,
  autoContinueNextPage: true,
  volumeButtonPageTurn: false,
  highlightColor: "gold",
  ocrSpeedMode: "fast",
  ocrQuality: "balanced",
  preferredViewMode: "original",
  autoScroll: true,
  keepScreenAwake: true,
  notifyOcrComplete: false,
  onboardingCompleted: false,
  cacheMaxMb: 250,
  keepSharedIntentCopy: false,
  showMaskDebugOverlay: false,
  preferredVoices: {},
};

export function loadImportErrorLogs(): ImportErrorLogEntry[] {
  try {
    const raw = localStorage.getItem(IMPORT_ERROR_LOGS_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw) as ImportErrorLogEntry[];
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

export function appendImportErrorLog(
  entry: Omit<ImportErrorLogEntry, "id" | "timestamp"> & { timestamp?: number }
): ImportErrorLogEntry[] {
  const nextEntry: ImportErrorLogEntry = {
    id: `err_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    timestamp: entry.timestamp ?? Date.now(),
    bookId: entry.bookId,
    title: entry.title,
    step: entry.step,
    message: entry.message,
  };
  const updated = [nextEntry, ...loadImportErrorLogs()].slice(0, 100);
  try {
    localStorage.setItem(IMPORT_ERROR_LOGS_KEY, JSON.stringify(updated));
  } catch {
    // Ignore storage quota issues
  }
  return updated;
}

export function clearImportErrorLogs(): void {
  try {
    localStorage.removeItem(IMPORT_ERROR_LOGS_KEY);
  } catch {
    // Ignore
  }
}

export function isStrictLocalPrivacyEnabled(): boolean {
  if (isNativeCapacitorApp()) return true;
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return Boolean(DEFAULT_SETTINGS.strictLocalPrivacy);
    const parsed = JSON.parse(raw) as Partial<ReaderSettings>;
    return Boolean(parsed.strictLocalPrivacy ?? DEFAULT_SETTINGS.strictLocalPrivacy);
  } catch {
    return Boolean(DEFAULT_SETTINGS.strictLocalPrivacy);
  }
}

export function loadSettings(): ReaderSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) {
      localStorage.setItem(VOICE_MIGRATED_KEY, "1");
      return DEFAULT_SETTINGS;
    }
    const parsed = JSON.parse(raw) as Partial<ReaderSettings> & {
      voiceMode?: string;
    };
    const theme =
      parsed.theme === "system" ||
      parsed.theme === "light" ||
      parsed.theme === "dark" ||
      parsed.theme === "sepia" ||
      parsed.theme === "amoled"
        ? parsed.theme
        : DEFAULT_SETTINGS.theme;
    const playbackRate =
      typeof parsed.playbackRate === "number"
        ? Math.max(0.5, Math.min(3.0, parsed.playbackRate))
        : DEFAULT_SETTINGS.playbackRate;
    const pitch =
      typeof parsed.pitch === "number"
        ? Math.max(0.5, Math.min(2.0, parsed.pitch))
        : DEFAULT_SETTINGS.pitch;
    const volume =
      typeof parsed.volume === "number"
        ? Math.max(0, Math.min(1.0, parsed.volume))
        : DEFAULT_SETTINGS.volume;
    const fontScalePct =
      typeof parsed.fontScalePct === "number"
        ? Math.max(80, Math.min(200, Math.round(parsed.fontScalePct)))
        : DEFAULT_SETTINGS.fontScalePct;

    if (!localStorage.getItem(VOICE_MIGRATED_KEY)) {
      localStorage.setItem(VOICE_MIGRATED_KEY, "1");
    }

    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
      theme,
      playbackRate,
      pitch,
      volume,
      fontScalePct,
      voiceMode: "device",
      strictLocalPrivacy: isNativeCapacitorApp()
        ? true
        : Boolean(parsed.strictLocalPrivacy ?? DEFAULT_SETTINGS.strictLocalPrivacy),
      uiLanguage: parsed.uiLanguage === "en" ? "en" : "ur",
      ocrLanguageOverride: parsed.ocrLanguageOverride || "auto",
      stripDiacriticsForSpeech: Boolean(parsed.stripDiacriticsForSpeech),
      autoOcr: parsed.autoOcr !== false,
      skipWatermarksAndUrls: Boolean(parsed.skipWatermarksAndUrls),
      autoContinueNextPage: parsed.autoContinueNextPage !== false,
      volumeButtonPageTurn: Boolean(parsed.volumeButtonPageTurn),
      highlightColor:
        parsed.highlightColor === "teal" ||
        parsed.highlightColor === "amber" ||
        parsed.highlightColor === "sage"
          ? parsed.highlightColor
          : "gold",
      ocrQuality:
        parsed.ocrQuality === "fast" ||
        parsed.ocrQuality === "balanced" ||
        parsed.ocrQuality === "accurate"
          ? parsed.ocrQuality
          : parsed.ocrSpeedMode === "accurate"
            ? "accurate"
            : "balanced",
      onboardingCompleted: Boolean(parsed.onboardingCompleted),
      cacheMaxMb:
        typeof parsed.cacheMaxMb === "number" && parsed.cacheMaxMb >= 50
          ? Math.min(2000, Math.round(parsed.cacheMaxMb))
          : DEFAULT_SETTINGS.cacheMaxMb,
      keepSharedIntentCopy: Boolean(parsed.keepSharedIntentCopy),
      showMaskDebugOverlay: Boolean(parsed.showMaskDebugOverlay),
      preferredVoices: {
        ...DEFAULT_SETTINGS.preferredVoices,
        ...(parsed.preferredVoices || {}),
      },
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function saveSettings(settings: ReaderSettings): void {
  try {
    localStorage.setItem(
      SETTINGS_KEY,
      JSON.stringify({
        ...settings,
        voiceMode: "device",
        strictLocalPrivacy: isNativeCapacitorApp()
          ? true
          : Boolean(settings.strictLocalPrivacy),
      })
    );
  } catch {
    // Ignore storage quota issues
  }
}

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_BOOKS)) {
        db.createObjectStore(STORE_BOOKS, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(STORE_BOOK_FILES)) {
        db.createObjectStore(STORE_BOOK_FILES, { keyPath: "bookId" });
      }
      if (!db.objectStoreNames.contains(STORE_AUDIO_CACHE)) {
        const audioStore = db.createObjectStore(STORE_AUDIO_CACHE, {
          keyPath: "key",
        });
        audioStore.createIndex("createdAt", "createdAt", { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("IndexedDB unavailable"));
  });
}

function getSampleBooks(): Book[] {
  const now = Date.now();
  return [
    {
      id: "sample-urdu-tech",
      title: "اردو ادب اور جدید ٹیکنالوجی — Urdu & Technology",
      sourceType: "text",
      primaryLanguage: "ur",
      createdAt: now - 3600_000 * 3,
      updatedAt: now - 3600_000 * 3,
      isSample: true,
      pages: [
        {
          pageNumber: 1,
          isScanned: false,
          ocrStatus: "done",
          text: [
            "کتابوں سے دوستی انسان کے ذہن کو روشن کرتی ہے۔ جب ہم کسی تحریر کو غور سے پڑھتے یا سنتے ہیں تو لفظوں کے پیچھے چھپا ہوا مفہوم واضح ہوتا جاتا ہے۔",
            "آج کے دور میں Digital Reading اور Audio Books نے مطالعے کو بے حد آسان بنا دیا ہے۔ اب آپ سفر کے دوران بھی اردو، عربی اور انگریزی کتابیں آف لائن سن سکتے ہیں۔",
            "In multilingual documents, seamless switching between Urdu Nastaliq and English helps readers follow every concept without breaking focus.",
            "کسی بھی لفظ پر ٹیپ کر کے آپ وہیں سے دوبارہ سننا شروع کر سکتے ہیں، اور ایپ آپ کی آخری پڑھی ہوئی جگہ خود بخود محفوظ رکھتی ہے۔",
          ].join("\n\n"),
        },
      ],
      rawText: [
        "کتابوں سے دوستی انسان کے ذہن کو روشن کرتی ہے۔ جب ہم کسی تحریر کو غور سے پڑھتے یا سنتے ہیں تو لفظوں کے پیچھے چھپا ہوا مفہوم واضح ہوتا جاتا ہے۔",
        "آج کے دور میں Digital Reading اور Audio Books نے مطالعے کو بے حد آسان بنا دیا ہے۔ اب آپ سفر کے دوران بھی اردو، عربی اور انگریزی کتابیں آف لائن سن سکتے ہیں۔",
      ].join("\n\n"),
      lastRead: {
        pageIndex: 0,
        sentenceIndex: 0,
        wordIndexInSentence: 0,
        progressPct: 0,
        updatedAt: now - 3600_000 * 3,
      },
    },
    {
      id: "sample-arabic-wisdom",
      title: "في قيمة العلم والقراءة — Arabic Reflections",
      sourceType: "text",
      primaryLanguage: "ar",
      createdAt: now - 3600_000 * 2,
      updatedAt: now - 3600_000 * 2,
      isSample: true,
      pages: [
        {
          pageNumber: 1,
          isScanned: false,
          ocrStatus: "done",
          text: [
            "القراءة نافذةٌ واسعةٌ يطلُّ منها الإنسان على تجارب الأمم وحكمتها عبر العصور.",
            "إن الاستماع إلى النصوص بتركيزٍ وتأنٍّ يساعد على تثبيت المعاني وتعميق الفهم، كما يمنح العين راحةً أثناء التنقل.",
            "كل كلمةٍ تُقرأ بوضوحٍ تصبح خطوةً جديدةً في طريق المعرفة والتفكير السليم.",
          ].join("\n\n"),
        },
      ],
      rawText: [
        "القراءة نافذةٌ واسعةٌ يطلُّ منها الإنسان على تجارب الأمم وحكمتها عبر العصور.",
        "إن الاستماع إلى النصوص بتركيزٍ وتأنٍّ يساعد على تثبيت المعاني وتعميق الفهم، كما يمنح العين راحةً أثناء التنقل.",
      ].join("\n\n"),
      lastRead: {
        pageIndex: 0,
        sentenceIndex: 0,
        wordIndexInSentence: 0,
        progressPct: 0,
        updatedAt: now - 3600_000 * 2,
      },
    },
    {
      id: "sample-english-reading",
      title: "The Art of Deep Reading",
      sourceType: "text",
      primaryLanguage: "en",
      createdAt: now - 3600_000,
      updatedAt: now - 3600_000,
      isSample: true,
      pages: [
        {
          pageNumber: 1,
          isScanned: false,
          ocrStatus: "done",
          text: [
            "Deep reading is an unhurried dialogue between the author and the listener. When eyes and ears follow the exact rhythm of each sentence, complex ideas settle naturally into memory.",
            "Tap any sentence to jump straight to that phrase, adjust playback speed from 0.5x to 3.0x, or open your own PDF, EPUB, DOCX, TXT, or photographed book page completely offline.",
          ].join("\n\n"),
        },
      ],
      rawText: [
        "Deep reading is an unhurried dialogue between the author and the listener. When eyes and ears follow the exact rhythm of each sentence, complex ideas settle naturally into memory.",
      ].join("\n\n"),
      lastRead: {
        pageIndex: 0,
        sentenceIndex: 0,
        wordIndexInSentence: 0,
        progressPct: 0,
        updatedAt: now - 3600_000,
      },
    },
  ];
}

export function stripLargeBlobsFromBook(book: Book): {
  book: Book;
  hadInlineImages: boolean;
} {
  let hadInlineImages = false;
  const pages = book.pages.map((p) => {
    if (p.imageDataUrl) {
      hadInlineImages = true;
      void putPersistedPageImageDataUrl(
        book.id,
        p.pageNumber,
        p.imageDataUrl,
        "orig"
      ).catch(() => {});
      const rest = { ...p };
      delete rest.imageDataUrl;
      return rest;
    }
    return p;
  });

  if (!hadInlineImages && !book.hasStoredPdfBlob) {
    return { book, hadInlineImages: false };
  }

  return {
    hadInlineImages: true,
    book: {
      ...book,
      hasStoredPdfBlob: false,
      pages,
    },
  };
}

export function repairBookOnLoad(book: Book): { book: Book; changed: boolean } {
  if (book.isSample) {
    return { book, changed: false };
  }

  let changed = false;
  const stripped = stripLargeBlobsFromBook(book);
  if (stripped.hadInlineImages) {
    changed = true;
  }
  const baseBook = stripped.book;
  const hasReadablePdfSource = Boolean(
    baseBook.hasFolderOriginal ||
      baseBook.sourceUri ||
      hasSessionFileBlob(baseBook.id)
  );

  const repairedPages = baseBook.pages.map((p) => {
    const raw = p.text || "";
    const cleaned = !p.isScanned ? cleanPdfExtractedText(raw) : raw;

    if (
      !p.isScanned &&
      p.ocrStatus === "done" &&
      baseBook.sourceType === "pdf" &&
      hasReadablePdfSource &&
      (isLikelyOcrGibberish(cleaned) || isSparseOrWatermarkText(cleaned))
    ) {
      changed = true;
      return {
        ...p,
        text: "",
        isScanned: true,
        ocrStatus: "pending" as const,
      };
    }

    const isPreV4UneditedScanned =
      p.isScanned && !p.userEdited && (p.ocrVersion || 0) < 4;
    const isPreV7UneditedScanned =
      p.isScanned && !p.userEdited && (p.ocrVersion || 0) < 7;
    const canReOcr = Boolean(
      baseBook.sourceUri ||
        baseBook.hasFolderOriginal ||
        hasSessionFileBlob(baseBook.id) ||
        baseBook.sourceType === "image"
    );
    const hasOutdatedWordBoxes =
      isPreV4UneditedScanned &&
      canReOcr &&
      Array.isArray(p.ocrWordBoxes) &&
      p.ocrWordBoxes.length > 0;
    const isPreV7RetryableLowQuality =
      isPreV7UneditedScanned &&
      canReOcr &&
      p.ocrStatus === "low_quality";
    const evalConfidence =
      p.ocrConfidence !== undefined
        ? p.ocrConfidence <= 1
          ? p.ocrConfidence * 100
          : p.ocrConfidence
        : 54;
    const evalLangHint =
      baseBook.primaryLanguage === "ur" ||
      baseBook.primaryLanguage === "ar" ||
      baseBook.primaryLanguage === "en"
        ? baseBook.primaryLanguage
        : undefined;
    const isPreV7RecoverableWithoutSource =
      isPreV7UneditedScanned &&
      !canReOcr &&
      p.ocrStatus === "low_quality" &&
      Boolean(cleaned) &&
      !isLikelyOcrGibberish(cleaned) &&
      (p.ocrDiagnostics?.failureReason === "possibly_incomplete_coverage" ||
        scoreOcrQuality({
          text: cleaned,
          pageConfidence: evalConfidence,
          languageHint: evalLangHint,
        }).passed);
    const hasEmbeddedRtlNoise =
      isPreV4UneditedScanned &&
      Boolean(cleaned) &&
      (() => {
        const q = scoreOcrQuality({
          text: cleaned,
          pageConfidence: evalConfidence,
          languageHint:
            baseBook.primaryLanguage === "ur" || baseBook.primaryLanguage === "ar"
              ? baseBook.primaryLanguage
              : undefined,
        });
        return (
          !q.passed &&
          (q.failureReasons.includes("latin_hallucination_in_rtl_page") ||
            q.failureReasons.includes("script_mismatch_latin_on_arabic_page") ||
            q.failureReasons.includes("latin_gibberish_low_dictionary_match") ||
            q.failureReasons.includes("excessive_single_char_fragments"))
        );
      })();

    if (isPreV7RecoverableWithoutSource) {
      changed = true;
      return {
        ...p,
        text: cleaned,
        ocrStatus: "done" as const,
        ocrVersion: 7,
        ocrNotes: undefined,
        ocrDiagnostics: p.ocrDiagnostics
          ? {
              ...p.ocrDiagnostics,
              passedGate: true,
              possiblyIncomplete: false,
              failureReason: undefined,
            }
          : undefined,
      };
    }

    if (
      p.isScanned &&
      !p.userEdited &&
      (isPreV7RetryableLowQuality ||
        hasOutdatedWordBoxes ||
        ((p.ocrStatus === "done" || isPreV4UneditedScanned) &&
          cleaned &&
          (isLikelyOcrGibberish(cleaned) || hasEmbeddedRtlNoise)))
    ) {
      changed = true;
      return {
        ...p,
        text: "",
        ocrStatus: "pending" as const,
        ocrNotes: undefined,
        ocrDiagnostics: undefined,
        ocrWordBoxes: undefined,
      };
    }

    if (p.isScanned && p.ocrStatus === "processing") {
      changed = true;
      return {
        ...p,
        ocrStatus: "pending" as const,
      };
    }

    if (cleaned !== raw) {
      changed = true;
      return {
        ...p,
        text: cleaned,
      };
    }

    return p;
  });

  const cleanPreviewPages = repairedPages.filter(
    (p) =>
      p.text &&
      p.ocrStatus !== "pending" &&
      p.ocrStatus !== "processing" &&
      p.ocrStatus !== "low_quality" &&
      !isLikelyOcrGibberish(p.text)
  );
  const nextRawText = cleanPreviewPages
    .slice(0, 5)
    .map((p) => p.text)
    .join("\n\n")
    .slice(0, 1200);

  const hasScanned = repairedPages.some((p) => p.isScanned);
  const nextPrimaryLanguage = nextRawText.trim()
    ? detectLanguage(nextRawText, hasScanned ? "mixed" : undefined)
    : hasScanned
      ? "mixed"
      : baseBook.primaryLanguage;

  if (
    nextRawText !== (baseBook.rawText || "") ||
    nextPrimaryLanguage !== baseBook.primaryLanguage
  ) {
    changed = true;
  }

  if (!changed) {
    return { book: baseBook, changed: false };
  }

  return {
    changed: true,
    book: {
      ...baseBook,
      hasStoredPdfBlob: false,
      pages: repairedPages,
      rawText: nextRawText,
      primaryLanguage: nextPrimaryLanguage,
    },
  };
}

export async function getAllBooks(): Promise<Book[]> {
  try {
    const db = await openDB();
    const rawBooks: Book[] = await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_BOOKS, "readonly");
      const store = tx.objectStore(STORE_BOOKS);
      const req = store.getAll();
      req.onsuccess = () => resolve((req.result as Book[]) || []);
      req.onerror = () => reject(req.error);
    });

    if (rawBooks.length === 0 && !localStorage.getItem(SEEDED_KEY)) {
      const samples = getSampleBooks();
      for (const sample of samples) {
        await saveBook(sample);
      }
      localStorage.setItem(SEEDED_KEY, "1");
      return samples.sort((a, b) => b.updatedAt - a.updatedAt);
    }

    const books: Book[] = [];
    const repairedToPersist: Book[] = [];
    for (const rawBook of rawBooks) {
      const { book, changed } = repairBookOnLoad(rawBook);
      books.push(book);
      if (changed) {
        repairedToPersist.push(book);
      }
    }

    if (repairedToPersist.length > 0) {
      Promise.all(repairedToPersist.map((b) => saveBook(b))).catch(() => {});
    }

    // One-time cleanup: purge any legacy binary PDF blobs from IndexedDB STORE_BOOK_FILES
    try {
      if (!localStorage.getItem(IDB_BLOB_PURGE_KEY)) {
        const tx = db.transaction(STORE_BOOK_FILES, "readwrite");
        tx.objectStore(STORE_BOOK_FILES).clear();
        localStorage.setItem(IDB_BLOB_PURGE_KEY, "1");
      }
    } catch {
      // Ignore cleanup errors on restricted/mocked IDB
    }

    return books.sort((a, b) => b.updatedAt - a.updatedAt);
  } catch {
    return getSampleBooks();
  }
}

export async function saveBook(book: Book): Promise<void> {
  const { book: sanitized } = stripLargeBlobsFromBook(book);
  const db = await openDB();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_BOOKS, "readwrite");
    const store = tx.objectStore(STORE_BOOKS);
    const req = store.put(sanitized);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

export async function saveBookFileBlob(
  _bookId: string,
  _fileBlob: Blob
): Promise<void> {
  // No-op: PDF blobs are never stored inside IndexedDB (Fix Pack H).
}

export async function loadBookFileBlob(_bookId: string): Promise<Blob | null> {
  return null;
}

export async function inspectIndexedDbBlobUsage(): Promise<{
  storedBlobCount: number;
  inlineImageCount: number;
}> {
  try {
    const db = await openDB();
    const storedBlobCount = await new Promise<number>((resolve) => {
      const tx = db.transaction(STORE_BOOK_FILES, "readonly");
      const req = tx.objectStore(STORE_BOOK_FILES).count();
      req.onsuccess = () => resolve(req.result || 0);
      req.onerror = () => resolve(0);
    });
    const books = await new Promise<Book[]>((resolve) => {
      const tx = db.transaction(STORE_BOOKS, "readonly");
      const req = tx.objectStore(STORE_BOOKS).getAll();
      req.onsuccess = () => resolve((req.result as Book[]) || []);
      req.onerror = () => resolve([]);
    });
    let inlineImageCount = 0;
    for (const b of books) {
      for (const p of b.pages || []) {
        if (p.imageDataUrl) inlineImageCount += 1;
      }
    }
    return { storedBlobCount, inlineImageCount };
  } catch {
    return { storedBlobCount: 0, inlineImageCount: 0 };
  }
}

export async function updateBookPagesPatch(
  bookId: string,
  updatedPagesMap: Map<number, BookPage>,
  primaryLanguage?: Book["primaryLanguage"]
): Promise<void> {
  const db = await openDB();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_BOOKS, "readwrite");
    const store = tx.objectStore(STORE_BOOKS);
    const getReq = store.get(bookId);
    getReq.onsuccess = () => {
      const existing = getReq.result as Book | undefined;
      if (!existing) {
        resolve();
        return;
      }
      existing.pages = existing.pages.map((p) => {
        if (!updatedPagesMap.has(p.pageNumber)) return p;
        const patch = { ...updatedPagesMap.get(p.pageNumber)! };
        if (patch.imageDataUrl) {
          void putPersistedPageImageDataUrl(
            bookId,
            p.pageNumber,
            patch.imageDataUrl,
            "orig"
          ).catch(() => {});
          delete patch.imageDataUrl;
        }
        return { ...p, ...patch };
      });
      if (primaryLanguage) {
        existing.primaryLanguage = primaryLanguage;
      }
      const preview = existing.pages
        .filter(
          (p) =>
            p.text &&
            p.ocrStatus !== "pending" &&
            p.ocrStatus !== "processing" &&
            p.ocrStatus !== "low_quality" &&
            !isLikelyOcrGibberish(p.text)
        )
        .slice(0, 5)
        .map((p) => p.text)
        .join("\n\n")
        .slice(0, 1200);
      existing.rawText = preview;
      existing.hasStoredPdfBlob = false;
      existing.updatedAt = Date.now();
      const putReq = store.put(existing);
      putReq.onsuccess = () => resolve();
      putReq.onerror = () => reject(putReq.error);
    };
    getReq.onerror = () => reject(getReq.error);
  });
}

const pendingIncrementalSaves = new Map<
  string,
  {
    pages: Map<number, BookPage>;
    primaryLanguage?: Book["primaryLanguage"];
    timer: ReturnType<typeof setTimeout> | null;
  }
>();

export function scheduleIncrementalPageSave(
  bookId: string,
  pagePatch: BookPage,
  primaryLanguage?: Book["primaryLanguage"],
  delayMs = 350
): void {
  const cleanPatch = { ...pagePatch };
  if (cleanPatch.imageDataUrl) {
    void putPersistedPageImageDataUrl(
      bookId,
      cleanPatch.pageNumber,
      cleanPatch.imageDataUrl,
      "orig"
    ).catch(() => {});
    delete cleanPatch.imageDataUrl;
  }

  let entry = pendingIncrementalSaves.get(bookId);
  if (!entry) {
    entry = {
      pages: new Map(),
      primaryLanguage,
      timer: null,
    };
    pendingIncrementalSaves.set(bookId, entry);
  }
  entry.pages.set(cleanPatch.pageNumber, cleanPatch);
  if (primaryLanguage) {
    entry.primaryLanguage = primaryLanguage;
  }
  if (entry.timer !== null) {
    clearTimeout(entry.timer);
  }
  entry.timer = setTimeout(() => {
    void flushIncrementalPageSaves(bookId);
  }, delayMs);
}

export async function flushIncrementalPageSaves(bookId?: string): Promise<void> {
  const keys = bookId ? [bookId] : Array.from(pendingIncrementalSaves.keys());
  for (const id of keys) {
    const entry = pendingIncrementalSaves.get(id);
    if (!entry) continue;
    if (entry.timer !== null) {
      clearTimeout(entry.timer);
    }
    pendingIncrementalSaves.delete(id);
    if (entry.pages.size > 0) {
      await updateBookPagesPatch(id, entry.pages, entry.primaryLanguage).catch(
        () => {}
      );
    }
  }
}

export async function updateBookProgress(
  bookId: string,
  progress: ReadingProgress
): Promise<void> {
  const db = await openDB();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_BOOKS, "readwrite");
    const store = tx.objectStore(STORE_BOOKS);
    const getReq = store.get(bookId);
    getReq.onsuccess = () => {
      const existing = getReq.result as Book | undefined;
      if (!existing) {
        resolve();
        return;
      }
      existing.lastRead = progress;
      existing.updatedAt = Date.now();
      const putReq = store.put(existing);
      putReq.onsuccess = () => resolve();
      putReq.onerror = () => reject(putReq.error);
    };
    getReq.onerror = () => reject(getReq.error);
  });
}

export async function verifyBookRemovedFromIndexedDb(
  bookId: string
): Promise<boolean> {
  try {
    const db = await openDB();
    return await new Promise<boolean>((resolve) => {
      const tx = db.transaction([STORE_BOOKS, STORE_BOOK_FILES], "readonly");
      const reqBook = tx.objectStore(STORE_BOOKS).get(bookId);
      const reqFile = tx.objectStore(STORE_BOOK_FILES).get(bookId);
      let bookRes: unknown = undefined;
      let fileRes: unknown = undefined;
      reqBook.onsuccess = () => {
        bookRes = reqBook.result;
      };
      reqFile.onsuccess = () => {
        fileRes = reqFile.result;
      };
      tx.oncomplete = () => resolve(bookRes === undefined && fileRes === undefined);
      tx.onerror = () => resolve(false);
    });
  } catch {
    return false;
  }
}

export async function deleteBook(bookId: string): Promise<void> {
  pendingIncrementalSaves.delete(bookId);
  await deleteBookPageImages(bookId).catch(() => {});
  const db = await openDB();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([STORE_BOOKS, STORE_BOOK_FILES], "readwrite");
    tx.objectStore(STORE_BOOKS).delete(bookId);
    tx.objectStore(STORE_BOOK_FILES).delete(bookId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error("IndexedDB delete failed"));
    tx.onabort = () => reject(tx.error || new Error("IndexedDB delete aborted"));
  });

  const clean = await verifyBookRemovedFromIndexedDb(bookId);
  if (!clean) {
    // Second explicit pass before reporting error
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE_BOOKS, STORE_BOOK_FILES], "readwrite");
      tx.objectStore(STORE_BOOKS).delete(bookId);
      tx.objectStore(STORE_BOOK_FILES).delete(bookId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error("IndexedDB delete retry failed"));
    });
    const cleanAfterRetry = await verifyBookRemovedFromIndexedDb(bookId);
    if (!cleanAfterRetry) {
      throw new Error(`IndexedDB still contains records for ${bookId}`);
    }
  }
}

export async function clearOcrCacheForBook(bookId: string): Promise<number> {
  const books = await getAllBooks();
  const book = books.find((b) => b.id === bookId);
  if (!book || book.isSample || book.sourceType !== "pdf") return 0;
  let resetPages = 0;
  const nextPages = book.pages.map((p) => {
    if (p.isScanned && (p.ocrStatus === "done" || p.ocrStatus === "low_quality")) {
      resetPages++;
      return {
        ...p,
        text: "",
        ocrStatus: "pending" as const,
        ocrNotes: undefined,
        ocrDiagnostics: undefined,
        ocrWordBoxes: undefined,
      };
    }
    return p;
  });
  if (resetPages > 0) {
    await saveBook({
      ...book,
      pages: nextPages,
      updatedAt: Date.now(),
    });
  }
  return resetPages;
}

export interface BookStorageInfo {
  bookId: string;
  title: string;
  estimatedBytes: number;
  ocrPages: number;
}

export async function getPerBookStorageBreakdown(
  books: Book[]
): Promise<BookStorageInfo[]> {
  const out: BookStorageInfo[] = [];
  for (const b of books) {
    let bytes = (b.coverDataUrl?.length || 0) + (b.rawText?.length || 0) * 2;
    let ocrPages = 0;
    for (const p of b.pages) {
      bytes += (p.text?.length || 0) * 2;
      if (p.imageDataUrl) bytes += p.imageDataUrl.length;
      if (p.isScanned && p.ocrStatus === "done") ocrPages++;
    }
    if (b.hasStoredPdfBlob) {
      const blob = await loadBookFileBlob(b.id);
      if (blob) bytes += blob.size;
      else if (b.fileSizeBytes) bytes += b.fileSizeBytes;
    } else if (b.hasFolderOriginal && b.fileSizeBytes) {
      bytes += b.fileSizeBytes;
    }
    out.push({
      bookId: b.id,
      title: b.title,
      estimatedBytes: bytes,
      ocrPages,
    });
  }
  return out.sort((a, b) => b.estimatedBytes - a.estimatedBytes);
}

export async function clearOcrCacheForAllBooks(): Promise<number> {
  const books = await getAllBooks();
  let resetPages = 0;
  for (const book of books) {
    if (book.isSample || book.sourceType !== "pdf") continue;
    let bookChanged = false;
    const nextPages = book.pages.map((p) => {
      if (p.isScanned && (p.ocrStatus === "done" || p.ocrStatus === "low_quality")) {
        bookChanged = true;
        resetPages++;
        return {
          ...p,
          text: "",
          ocrStatus: "pending" as const,
          ocrNotes: undefined,
          ocrDiagnostics: undefined,
          ocrWordBoxes: undefined,
        };
      }
      return p;
    });
    if (bookChanged) {
      await saveBook({
        ...book,
        pages: nextPages,
        updatedAt: Date.now(),
      });
    }
  }
  return resetPages;
}

export async function clearOfflineAudioCache(): Promise<void> {
  try {
    const db = await openDB();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_AUDIO_CACHE, "readwrite");
      tx.objectStore(STORE_AUDIO_CACHE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // Ignore
  }
}

export async function getOfflineAudioCacheCount(): Promise<number> {
  try {
    const db = await openDB();
    return await new Promise<number>((resolve) => {
      const tx = db.transaction(STORE_AUDIO_CACHE, "readonly");
      const req = tx.objectStore(STORE_AUDIO_CACHE).count();
      req.onsuccess = () => resolve(req.result || 0);
      req.onerror = () => resolve(0);
    });
  } catch {
    return 0;
  }
}

export interface StorageUsageSummary {
  usedBytes: number;
  quotaBytes: number;
  bookCount: number;
  ocrCachedPages: number;
}

export async function getStorageUsageEstimate(): Promise<StorageUsageSummary> {
  let usedBytes = 0;
  let quotaBytes = 0;
  try {
    if (typeof navigator !== "undefined" && navigator.storage?.estimate) {
      const est = await navigator.storage.estimate();
      usedBytes = est.usage || 0;
      quotaBytes = est.quota || 0;
    }
  } catch {
    // Optional browser API
  }
  const books = await getAllBooks();
  const ocrCachedPages = books.reduce(
    (sum, b) =>
      sum + b.pages.filter((p) => p.isScanned && p.ocrStatus === "done").length,
    0
  );
  return {
    usedBytes,
    quotaBytes,
    bookCount: books.length,
    ocrCachedPages,
  };
}

export async function saveBlobAsFile(
  filename: string,
  blob: Blob
): Promise<void> {
  if (typeof window !== "undefined") {
    const nativeSaver = (
      window as unknown as {
        KitabSunoFileSaver?: {
          saveBase64File?: (
            name: string,
            mime: string,
            b64: string
          ) => boolean;
        };
      }
    ).KitabSunoFileSaver;

    if (nativeSaver && typeof nativeSaver.saveBase64File === "function") {
      try {
        const buffer = await blob.arrayBuffer();
        const bytes = new Uint8Array(buffer);
        let binary = "";
        const CHUNK = 0x8000;
        for (let i = 0; i < bytes.length; i += CHUNK) {
          binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
        }
        const b64 = btoa(binary);
        if (
          nativeSaver.saveBase64File(
            filename,
            blob.type || "application/octet-stream",
            b64
          )
        ) {
          return;
        }
      } catch {
        // Fall through to browser download
      }
    }
  }

  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1200);
}

function triggerFileDownload(
  filename: string,
  content: string,
  mimeType: string,
  includeUtf8Bom = true
): void {
  const parts: BlobPart[] = includeUtf8Bom ? ["\uFEFF", content] : [content];
  const blob = new Blob(parts, { type: mimeType });
  void saveBlobAsFile(filename, blob);
}

export interface ExportTxtOptions {
  includeMetadata?: boolean;
  includeToc?: boolean;
  includePageMarkers?: boolean;
  crlf?: boolean;
}

function sanitizeExportFilename(rawTitle: string): string {
  return (
    (rawTitle || "")
      .replace(/[\\/:*?"<>|]+/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 64) || "kitabsuno-document"
  );
}

export function formatBookAsTxt(
  book: Book,
  options: ExportTxtOptions = {}
): string {
  const includeMetadata = options.includeMetadata !== false;
  const includeToc = options.includeToc !== false;
  const includePageMarkers = options.includePageMarkers !== false;
  const useCrlf = Boolean(options.crlf);

  const blocks: string[] = [];

  if (includeMetadata) {
    const metaLines: string[] = [`Title: ${book.title}`];
    if (book.author && book.author.trim()) {
      metaLines.push(`Author: ${book.author.trim()}`);
    }
    metaLines.push(`Language: ${book.primaryLanguage.toUpperCase()}`);
    metaLines.push(`Pages: ${book.pages.length}`);
    if (includeToc && book.chapters && book.chapters.length > 0) {
      metaLines.push("Chapters:");
      for (const ch of book.chapters.slice(0, 80)) {
        metaLines.push(`  - ${ch.title} (p. ${ch.pageNumber})`);
      }
    }
    metaLines.push("----------------------------------------");
    blocks.push(metaLines.join("\n"));
  }

  for (const pg of book.pages) {
    const cleanText = (pg.text || "")
      .replace(/\r\n?/g, "\n")
      .trim() || "[No extracted text]";
    if (includePageMarkers) {
      const hasHeadingPrefix =
        pg.chapterTitle && cleanText.startsWith(pg.chapterTitle.trim());
      const chSuffix =
        pg.chapterTitle && !hasHeadingPrefix ? `\n${pg.chapterTitle.trim()}` : "";
      blocks.push(`=== Page ${pg.pageNumber} ===${chSuffix}\n\n${cleanText}`);
    } else {
      blocks.push(cleanText);
    }
  }

  const rawOut = blocks.join("\n\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
  return useCrlf ? rawOut.replace(/\r?\n/g, "\r\n") : rawOut;
}

export function exportPageAsTxt(
  book: Book,
  pageNumber: number,
  options: { crlf?: boolean } = {}
): boolean {
  const page = book.pages.find((p) => p.pageNumber === pageNumber);
  if (!page) return false;
  const safeName = sanitizeExportFilename(book.title);
  const cleanText =
    (page.text || "").replace(/\r\n?/g, "\n").trim() || "[No extracted text]";
  const lines = [
    `Title: ${book.title}`,
    `=== Page ${page.pageNumber} ===`,
    ...(page.chapterTitle ? [page.chapterTitle] : []),
    "",
    cleanText,
    "",
  ];
  const joined = options.crlf
    ? lines.join("\r\n")
    : lines.join("\n");
  triggerFileDownload(
    `${safeName}-p${page.pageNumber}.txt`,
    joined,
    "text/plain;charset=utf-8",
    true
  );
  return true;
}

export function exportBookDocument(
  book: Book,
  format: "txt" | "md" = "txt",
  txtOptions?: ExportTxtOptions
): void {
  const safeName = sanitizeExportFilename(book.title);

  if (format === "md") {
    const lines: string[] = [
      `# ${book.title}`,
      "",
      `- Language: ${book.primaryLanguage.toUpperCase()}`,
      `- Source: ${book.sourceType.toUpperCase()}`,
      `- Pages: ${book.pages.length}`,
      `- Exported from KitabSuno (Offline)`,
      "",
      "---",
      "",
    ];
    for (const pg of book.pages) {
      lines.push(`## Page ${pg.pageNumber}`);
      if (pg.chapterTitle) {
        lines.push(`### ${pg.chapterTitle}`);
      }
      lines.push("");
      lines.push((pg.text || "").trim() || "[No extracted text]");
      lines.push("");
    }
    triggerFileDownload(
      `${safeName}.md`,
      lines.join("\n"),
      "text/markdown;charset=utf-8",
      true
    );
    return;
  }

  const txtBody = formatBookAsTxt(book, txtOptions);
  triggerFileDownload(
    `${safeName}.txt`,
    txtBody,
    "text/plain;charset=utf-8",
    true
  );
}

export interface BackupImportResult {
  importedBooks: number;
  skippedBooks: number;
  restoredSettings: boolean;
}

export async function buildLibraryBackupZipBlob(
  includePdfFiles = true
): Promise<Blob> {
  const zip = new JSZip();
  const books = await getAllBooks();

  const payload = {
    schema: "kitabsuno.backup.v2",
    exportedAt: new Date().toISOString(),
    application: "KitabSuno",
    settings: loadSettings(),
    adaptiveLearning: (() => {
      try {
        const raw = localStorage.getItem("kitabsuno_adaptive_ai_v1");
        return raw ? JSON.parse(raw) : null;
      } catch {
        return null;
      }
    })(),
    readingTimer: (() => {
      try {
        const raw = localStorage.getItem("kitabsuno_reading_stats_v1");
        return raw ? JSON.parse(raw) : null;
      } catch {
        return null;
      }
    })(),
    books,
  };

  zip.file("library.json", JSON.stringify(payload, null, 2));

  if (includePdfFiles) {
    const filesFolder = zip.folder("files");
    if (filesFolder) {
      for (const b of books) {
        const ext = inferOriginalExtension(b);
        let blob: Blob | null = null;
        if (b.hasStoredPdfBlob) {
          blob = await loadBookFileBlob(b.id);
        }
        if (
          !blob &&
          b.hasFolderOriginal &&
          (b.fileSizeBytes || 0) <= 150 * 1024 * 1024
        ) {
          blob = await readOriginalBookBlobFromFolder(
            b.id,
            ext,
            b.sourceType === "pdf" ? "application/pdf" : "application/octet-stream"
          );
        }
        if (
          !blob &&
          b.sourceUri &&
          b.sourceUriAccess !== "missing" &&
          (b.fileSizeBytes || 0) <= 150 * 1024 * 1024
        ) {
          blob = await readExternalUriBlobNative(
            b.sourceUri,
            b.sourceType === "pdf" ? "application/pdf" : "application/octet-stream",
            150 * 1024 * 1024,
            b.id
          );
        }
        if (blob && blob.size > 0 && blob.size <= 150 * 1024 * 1024) {
          const buf = await blob.arrayBuffer();
          filesFolder.file(`${b.id}.${ext}`, buf);
        }
      }
    }
  }

  return await zip.generateAsync({
    type: "blob",
    compression: "DEFLATE",
    compressionOptions: { level: 6 },
  });
}

export async function exportLibraryBackupZip(
  includePdfFiles = true
): Promise<void> {
  const blob = await buildLibraryBackupZipBlob(includePdfFiles);
  const stamp = new Date().toISOString().slice(0, 10);
  await saveBlobAsFile(`kitabsuno-backup-${stamp}.zip`, blob);
}

export async function importLibraryBackupZip(
  source: File | Blob | ArrayBuffer
): Promise<BackupImportResult> {
  const zip = await JSZip.loadAsync(source);
  const libraryEntry = zip.file("library.json");
  if (!libraryEntry) {
    throw new Error(
      "Invalid KitabSuno backup file: missing library.json inside the .zip archive."
    );
  }
  const rawJson = await libraryEntry.async("string");
  const parsed = JSON.parse(rawJson) as {
    schema?: string;
    settings?: Partial<ReaderSettings>;
    adaptiveLearning?: unknown;
    readingTimer?: unknown;
    books?: Book[];
  };

  let importedBooks = 0;
  let skippedBooks = 0;
  let restoredSettings = false;

  if (parsed.settings && typeof parsed.settings === "object") {
    saveSettings({
      ...loadSettings(),
      ...parsed.settings,
      voiceMode: "device",
      strictLocalPrivacy: isNativeCapacitorApp()
        ? true
        : Boolean(parsed.settings.strictLocalPrivacy ?? DEFAULT_SETTINGS.strictLocalPrivacy),
    });
    restoredSettings = true;
  }

  if (parsed.adaptiveLearning) {
    try {
      localStorage.setItem(
        "kitabsuno_adaptive_ai_v1",
        JSON.stringify(parsed.adaptiveLearning)
      );
    } catch {
      // Ignore
    }
  }
  if (parsed.readingTimer) {
    try {
      localStorage.setItem(
        "kitabsuno_reading_stats_v1",
        JSON.stringify(parsed.readingTimer)
      );
    } catch {
      // Ignore
    }
  }

  const existingIds = new Set((await getAllBooks()).map((b) => b.id));
  const incomingBooks = Array.isArray(parsed.books) ? parsed.books : [];

  for (const book of incomingBooks) {
    if (!book || !book.id || !Array.isArray(book.pages)) {
      skippedBooks++;
      continue;
    }

    // Restore associated original binary if bundled (folder cache only — never store PDF blob in IDB)
    const ext = inferOriginalExtension(book);
    const hasPdf = false;
    let hasFolderOriginal = Boolean(book.hasFolderOriginal);
    const fileEntry =
      zip.file(`files/${book.id}.${ext}`) || zip.file(`files/${book.id}.pdf`);
    let restoredBlob: Blob | undefined;

    if (fileEntry) {
      const bytes = await fileEntry.async("uint8array");
      const mime =
        book.sourceType === "pdf"
          ? "application/pdf"
          : "application/octet-stream";
      restoredBlob = new Blob([new Uint8Array(bytes)], { type: mime });
    } else if (!existingIds.has(book.id)) {
      hasFolderOriginal = false;
    }

    const nextBook: Book = {
      ...book,
      originalExt: ext,
      hasStoredPdfBlob: hasPdf,
      hasFolderOriginal,
      updatedAt: Date.now(),
    };

    if (await getActiveFolderDriver()) {
      try {
        const syncedOrig = await syncFullBookToFolder(nextBook, {
          sourceFile: restoredBlob,
        });
        if (syncedOrig) nextBook.hasFolderOriginal = true;
      } catch {
        // Keep IDB save even if persistent root write hits transient error
      }
    }

    await saveBook(nextBook);
    importedBooks++;
  }

  localStorage.setItem(SEEDED_KEY, "1");
  if (await getActiveFolderDriver()) {
    const allBooks = await getAllBooks();
    await syncLibraryManifestToFolder(allBooks, loadSettings()).catch(() => {});
  }
  return { importedBooks, skippedBooks, restoredSettings };
}

export async function exportAllUserDataJson(): Promise<void> {
  const books = await getAllBooks();
  const payload = {
    schema: "kitabsuno.gdpr.export.v1",
    exportedAt: new Date().toISOString(),
    application: "KitabSuno",
    author: "Ali Hamza",
    settings: loadSettings(),
    adaptiveLearning: (() => {
      try {
        const raw = localStorage.getItem("kitabsuno_adaptive_ai_v1");
        return raw ? JSON.parse(raw) : null;
      } catch {
        return null;
      }
    })(),
    books: books.map((b) => ({
      id: b.id,
      title: b.title,
      sourceType: b.sourceType,
      primaryLanguage: b.primaryLanguage,
      createdAt: b.createdAt,
      updatedAt: b.updatedAt,
      lastRead: b.lastRead,
      bookmarks: b.bookmarks || [],
      notes: b.notes || [],
      highlights: b.highlights || [],
      pages: b.pages.map((p) => ({
        pageNumber: p.pageNumber,
        text: p.text,
        isScanned: p.isScanned,
        ocrStatus: p.ocrStatus,
      })),
    })),
  };

  triggerFileDownload(
    `kitabsuno-data-export-${new Date().toISOString().slice(0, 10)}.json`,
    JSON.stringify(payload, null, 2),
    "application/json;charset=utf-8",
    false
  );
}

export async function eraseAllUserData(): Promise<void> {
  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith("kitabsuno")) {
        keysToRemove.push(k);
      }
    }
    for (const k of keysToRemove) {
      localStorage.removeItem(k);
    }
    localStorage.setItem(SEEDED_KEY, "1");
  } catch {
    // Ignore storage error
  }

  try {
    const db = await openDB();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(
        [STORE_BOOKS, STORE_BOOK_FILES, STORE_AUDIO_CACHE],
        "readwrite"
      );
      tx.objectStore(STORE_BOOKS).clear();
      tx.objectStore(STORE_BOOK_FILES).clear();
      tx.objectStore(STORE_AUDIO_CACHE).clear();
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    });
  } catch {
    // Ignore store clear error
  }

  try {
    await new Promise<void>((resolve) => {
      const req = indexedDB.deleteDatabase(DB_NAME);
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
      req.onblocked = () => resolve();
    });
  } catch {
    // Ignore IndexedDB deletion error
  }

  pendingIncrementalSaves.clear();
  await clearAllPageImageCache().catch(() => {});
  try {
    if (typeof caches !== "undefined") {
      const names = await caches.keys();
      await Promise.all(
        names
          .filter((n) => n.includes("kitabsuno") || n.includes("workbox"))
          .map((n) => caches.delete(n))
      );
    }
  } catch {
    // Ignore cache wipe failure
  }
}
