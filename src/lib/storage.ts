import type {
  Book,
  BookPage,
  ReaderSettings,
  ReadingProgress,
} from "../types/book";

const DB_NAME = "KitabSunoDB";
const DB_VERSION = 3;
const STORE_BOOKS = "books";
const STORE_BOOK_FILES = "bookFiles";
const STORE_AUDIO_CACHE = "audioCache";
const SETTINGS_KEY = "kitabsuno_settings_v1";
const VOICE_MIGRATED_KEY = "kitabsuno_voice_migrated_v2";
const SEEDED_KEY = "kitabsuno_seeded_v1";

export const DEFAULT_SETTINGS: ReaderSettings = {
  theme: "light",
  fontSize: 20,
  urduFont: "nastaliq",
  playbackRate: 1.0,
  voiceMode: "studio",
  cloudTtsProvider: "auto",
  studioVoice: "Kore",
  preferredAiVoices: {},
  ocrSpeedMode: "fast",
  preferredViewMode: "original",
  autoScroll: true,
  preferredVoices: {},
};

export function loadSettings(): ReaderSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) {
      localStorage.setItem(VOICE_MIGRATED_KEY, "1");
      return DEFAULT_SETTINGS;
    }
    const parsed = JSON.parse(raw) as Partial<ReaderSettings>;
    let voiceMode = parsed.voiceMode || DEFAULT_SETTINGS.voiceMode;
    if (!localStorage.getItem(VOICE_MIGRATED_KEY)) {
      voiceMode = "studio";
      localStorage.setItem(VOICE_MIGRATED_KEY, "1");
    }
    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
      voiceMode,
      preferredAiVoices: {
        ...DEFAULT_SETTINGS.preferredAiVoices,
        ...(parsed.preferredAiVoices || {}),
      },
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
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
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
            "آج کے دور میں Digital Reading اور Audio Books نے مطالعے کو بے حد آسان بنا دیا ہے۔ اب آپ سفر کے دوران بھی اردو، عربی اور انگریزی کتابیں سن سکتے ہیں۔",
            "In multilingual documents, seamless switching between Urdu Nastaliq and English helps readers follow every concept without breaking focus.",
            "کسی بھی لفظ پر ٹیپ کر کے آپ وہیں سے دوبارہ سننا شروع کر سکتے ہیں، اور ایپ آپ کی آخری پڑھی ہوئی جگہ خود بخود محفوظ رکھتی ہے۔",
          ].join("\n\n"),
        },
      ],
      rawText: [
        "کتابوں سے دوستی انسان کے ذہن کو روشن کرتی ہے۔ جب ہم کسی تحریر کو غور سے پڑھتے یا سنتے ہیں تو لفظوں کے پیچھے چھپا ہوا مفہوم واضح ہوتا جاتا ہے۔",
        "آج کے دور میں Digital Reading اور Audio Books نے مطالعے کو بے حد آسان بنا دیا ہے۔ اب آپ سفر کے دوران بھی اردو، عربی اور انگریزی کتابیں سن سکتے ہیں۔",
        "In multilingual documents, seamless switching between Urdu Nastaliq and English helps readers follow every concept without breaking focus.",
        "کسی بھی لفظ پر ٹیپ کر کے آپ وہیں سے دوبارہ سننا شروع کر سکتے ہیں، اور ایپ آپ کی آخری پڑھی ہوئی جگہ خود بخود محفوظ رکھتی ہے۔",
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
        "كل كلمةٍ تُقرأ بوضوحٍ تصبح خطوةً جديدةً في طريق المعرفة والتفكير السليم.",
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
            "Tap any word below to jump straight to that phrase, adjust the playback speed between 0.5x and 2.0x, or upload your own PDF, Word document, or photographed page.",
          ].join("\n\n"),
        },
      ],
      rawText: [
        "Deep reading is an unhurried dialogue between the author and the listener. When eyes and ears follow the exact rhythm of each sentence, complex ideas settle naturally into memory.",
        "Tap any word below to jump straight to that phrase, adjust the playback speed between 0.5x and 2.0x, or upload your own PDF, Word document, or photographed page.",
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

export async function getAllBooks(): Promise<Book[]> {
  try {
    const db = await openDB();
    const books: Book[] = await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_BOOKS, "readonly");
      const store = tx.objectStore(STORE_BOOKS);
      const req = store.getAll();
      req.onsuccess = () => resolve((req.result as Book[]) || []);
      req.onerror = () => reject(req.error);
    });

    if (books.length === 0 && !localStorage.getItem(SEEDED_KEY)) {
      const samples = getSampleBooks();
      for (const sample of samples) {
        await saveBook(sample);
      }
      localStorage.setItem(SEEDED_KEY, "1");
      return samples.sort((a, b) => b.updatedAt - a.updatedAt);
    }

    return books.sort((a, b) => b.updatedAt - a.updatedAt);
  } catch {
    return getSampleBooks();
  }
}

export async function saveBook(book: Book): Promise<void> {
  const db = await openDB();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_BOOKS, "readwrite");
    const store = tx.objectStore(STORE_BOOKS);
    const req = store.put(book);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

export async function saveBookFileBlob(
  bookId: string,
  fileBlob: Blob
): Promise<void> {
  const db = await openDB();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_BOOK_FILES, "readwrite");
    const store = tx.objectStore(STORE_BOOK_FILES);
    const req = store.put({ bookId, fileBlob });
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

export async function loadBookFileBlob(bookId: string): Promise<Blob | null> {
  try {
    const db = await openDB();
    return await new Promise<Blob | null>((resolve, reject) => {
      const tx = db.transaction(STORE_BOOK_FILES, "readonly");
      const store = tx.objectStore(STORE_BOOK_FILES);
      const req = store.get(bookId);
      req.onsuccess = () => {
        const res = req.result as { bookId: string; fileBlob: Blob } | undefined;
        resolve(res?.fileBlob || null);
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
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
      existing.pages = existing.pages.map((p) =>
        updatedPagesMap.has(p.pageNumber)
          ? { ...p, ...updatedPagesMap.get(p.pageNumber)! }
          : p
      );
      if (primaryLanguage) {
        existing.primaryLanguage = primaryLanguage;
      }
      const preview = existing.pages
        .filter((p) => p.text && p.ocrStatus !== "pending")
        .slice(0, 3)
        .map((p) => p.text)
        .join("\n\n")
        .slice(0, 500);
      if (preview) {
        existing.rawText = preview;
      }
      existing.updatedAt = Date.now();
      const putReq = store.put(existing);
      putReq.onsuccess = () => resolve();
      putReq.onerror = () => reject(putReq.error);
    };
    getReq.onerror = () => reject(getReq.error);
  });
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

export async function deleteBook(bookId: string): Promise<void> {
  const db = await openDB();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([STORE_BOOKS, STORE_BOOK_FILES], "readwrite");
    tx.objectStore(STORE_BOOKS).delete(bookId);
    tx.objectStore(STORE_BOOK_FILES).delete(bookId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function loadCachedTtsAudio(
  key: string
): Promise<{ blob: Blob; mimeType: string } | null> {
  try {
    const db = await openDB();
    return await new Promise<{ blob: Blob; mimeType: string } | null>(
      (resolve) => {
        const tx = db.transaction(STORE_AUDIO_CACHE, "readonly");
        const req = tx.objectStore(STORE_AUDIO_CACHE).get(key);
        req.onsuccess = () => {
          const item = req.result as
            | { key: string; mimeType: string; bytes: ArrayBuffer }
            | undefined;
          if (!item?.bytes) {
            resolve(null);
            return;
          }
          const mime = item.mimeType || "audio/mpeg";
          resolve({ blob: new Blob([item.bytes], { type: mime }), mimeType: mime });
        };
        req.onerror = () => resolve(null);
      }
    );
  } catch {
    return null;
  }
}

export async function saveCachedTtsAudio(
  key: string,
  mimeType: string,
  bytes: ArrayBuffer
): Promise<void> {
  try {
    const db = await openDB();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_AUDIO_CACHE, "readwrite");
      const store = tx.objectStore(STORE_AUDIO_CACHE);
      store.put({
        key,
        mimeType,
        bytes,
        createdAt: Date.now(),
      });

      // Keep cache bounded around ~300 audio clips
      const countReq = store.count();
      countReq.onsuccess = () => {
        const total = countReq.result || 0;
        if (total > 320) {
          const idx = store.index("createdAt");
          let toDelete = total - 280;
          const cursorReq = idx.openCursor();
          cursorReq.onsuccess = () => {
            const cursor = cursorReq.result;
            if (cursor && toDelete > 0) {
              cursor.delete();
              toDelete--;
              cursor.continue();
            }
          };
        }
      };

      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // Non-fatal offline cache issue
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
