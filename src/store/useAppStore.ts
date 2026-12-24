import { create } from "zustand";
import type {
  Book,
  BookHighlight,
  BookNote,
  BookPage,
  DeleteBookMode,
  DeleteFailureDetail,
  HighlightColor,
  ImportErrorLogEntry,
  LanguageCode,
  OcrEngineId,
  OcrLanguageOverride,
  PendingDeleteBatch,
  ReaderSettings,
  ReadingProgress,
  SentenceChunk,
} from "../types/book";
import {
  DEFAULT_SETTINGS,
  appendImportErrorLog,
  clearImportErrorLogs,
  clearOcrCacheForAllBooks,
  clearOcrCacheForBook,
  deleteBook,
  eraseAllUserData,
  getAllBooks,
  loadImportErrorLogs,
  loadSettings,
  saveBook,
  saveSettings,
  updateBookProgress,
  verifyBookRemovedFromIndexedDb,
} from "../lib/storage";
import {
  getPersistedPageImageDataUrl,
  putPersistedPageImageDataUrl,
} from "../lib/pageImageCache";
import {
  OcrAbortedError,
  createBookFromText,
  createInstantBookFromFile,
  createInstantBookFromNativeUri,
  fileToPreviewDataUrl,
  inspectPdfBookInBackground,
  renderPdfPageToDataUrl,
  rescanPageOnDevice,
  type ExtractionProgress,
} from "../lib/documentExtractor";
import {
  openPdfForBook,
  PdfPasswordRequiredError,
  registerSessionFileBlob,
  unregisterSessionFileBlob,
} from "../lib/pdfConfig";
import { PdfOcrScheduler, type OcrSchedulerStatus } from "../lib/ocrScheduler";
import {
  HybridTtsController,
  clearNativeMediaNotification,
  registerMediaActionHandler,
  updateNativeMediaState,
  type TtsStateSnapshot,
} from "../lib/ttsEngine";
import { isNativeCapacitorApp } from "../lib/apiClient";
import {
  detectLanguage,
  hasCorruptedPdfText,
  parseDocumentText,
  preprocessSentencesForTts,
} from "../lib/textProcessor";
import { recordReadingSeconds } from "../lib/readingTimer";
import { learnFromPageEditDiff } from "../lib/adaptiveLearning";
import { buildAppRouteHash } from "../lib/backNavigation";
import { t } from "../i18n";
import {
  checkExternalUriStatusNative,
  clearAppCache,
  computeContentHash,
  computeUriFingerprintNative,
  ensurePersistentLibraryInitialized,
  eraseLibraryFolderContents,
  executeTransactionalBookDelete,
  findRelinkMatch,
  getOriginalBookInfoFromFolder,
  hasPersistentStorageDriver,
  inferOriginalExtension,
  isNativeAndroidPlatform,
  loadPendingDeletesLocal,
  pickBookFilesNative,
  pickSingleBookFileNative,
  pruneAppCacheLru,
  readExternalUriBlobNative,
  registerBookUriNative,
  registerBookUrisNative,
  restoreLibraryFromFolder,
  savePendingDeletesLocal,
  syncBookAnnotationsToFolder,
  syncBookMetaToFolder,
  syncBookPageOcrToFolder,
  syncBookProgressToFolder,
  syncFullBookToFolder,
  syncLibraryManifestToFolder,
  unregisterBookUriNative,
  writeOriginalBookFileToFolder,
  type TransactionalDeleteDeps,
} from "../lib/folderStorage";

export type MainTab = "library" | "tools" | "nowPlaying" | "settings";

export type SubScreen =
  | { type: "reader"; bookId: string; pageNumber?: number }
  | { type: "search"; bookId?: string; initialQuery?: string }
  | { type: "annotations"; bookId?: string }
  | { type: "voices" }
  | { type: "ocrManager"; bookId?: string }
  | { type: "stats" };

export type SleepTimerMode =
  | "off"
  | "15"
  | "30"
  | "60"
  | "endPage"
  | "endChapter";

interface PlaybackState {
  activeBookId: string | null;
  pageNumber: number;
  sentences: SentenceChunk[];
  ttsState: TtsStateSnapshot;
  hasActiveSession: boolean;
  sleepTimerMode: SleepTimerMode;
  sleepTimerEndsAt: number | null;
}

export interface IncomingContentUriPayload {
  name: string;
  mimeType?: string;
  contentUri: string;
  size?: number;
  scheme?: string;
  persisted?: boolean;
  lastModified?: number;
}

interface AppStoreState {
  books: Book[];
  isLoadingLibrary: boolean;
  settings: ReaderSettings;
  activeTab: MainTab;
  subScreen: SubScreen | null;
  subScreenStack: SubScreen[];
  addSheetOpen: boolean;
  extractionProgress: ExtractionProgress | null;
  cropPrompt: { imageDataUrl: string; title: string } | null;
  passwordPrompt: {
    file?: File;
    contentUri?: IncomingContentUriPayload;
    incorrectPassword: boolean;
  } | null;
  toast: { id: number; message: string; tone: "info" | "success" | "error" } | null;
  playback: PlaybackState;
  pendingTtsRequest: {
    bookId: string;
    pageNumber: number;
    sentenceIndex: number;
    wordIndex: number;
  } | null;
  ocrStatuses: Record<string, OcrSchedulerStatus>;
  bookSourceVersions: Record<string, number>;
  legalRoute: "privacy" | "terms" | null;
  importErrorLogs: ImportErrorLogEntry[];

  restoreSummary: {
    books: number;
    ocrPages: number;
    skippedItems: string[];
    rebuiltFromScan: boolean;
  } | null;
  duplicatePrompt: {
    file?: File;
    contentUri?: IncomingContentUriPayload;
    existingBook: Book;
    password?: string;
  } | null;

  // Transactional Delete, Confirmation, 8s Undo & Retry State (always appOnly)
  deletePrompt: { books: Book[]; totalBytes: number } | null;
  undoDeleteToast: {
    batchId: string;
    titles: string[];
    count: number;
    expiresAt: number;
  } | null;
  deleteProgress: { active: boolean; current: number; total: number } | null;
  failedCleanups: DeleteFailureDetail[];

  initApp: () => Promise<void>;
  reloadBooks: () => Promise<void>;
  setActiveTab: (tab: MainTab) => void;
  pushSubScreen: (screen: SubScreen) => void;
  popSubScreen: () => void;
  clearSubScreens: () => void;
  setAddSheetOpen: (open: boolean) => void;
  setLegalRoute: (route: "privacy" | "terms" | null) => void;
  showToast: (message: string, tone?: "info" | "success" | "error") => void;
  dismissToast: () => void;
  logImportError: (entry: Omit<ImportErrorLogEntry, "id" | "timestamp">) => void;
  clearImportErrorLogsAction: () => void;

  updateSettings: (patch: Partial<ReaderSettings>) => void;
  completeOnboarding: () => void;
  dismissRestoreSummary: () => void;

  importPickedNativeFiles: () => Promise<void>;
  relinkBookFile: (bookId: string) => Promise<boolean>;
  retryBookPreview: (bookId: string) => Promise<boolean>;
  clearAppCacheAction: () => Promise<void>;

  handleIncomingFile: (
    file: File,
    password?: string,
    skipDuplicateCheck?: boolean
  ) => Promise<void>;
  handleIncomingContentUri: (
    payload: IncomingContentUriPayload,
    password?: string,
    skipDuplicateCheck?: boolean
  ) => Promise<void>;
  resolveDuplicateImport: (action: "open" | "importAnyway") => Promise<void>;
  cancelDuplicatePrompt: () => void;
  confirmCroppedImage: (croppedDataUrl: string) => Promise<void>;
  cancelCropPrompt: () => void;
  cancelPasswordPrompt: () => void;
  createTextBookAndOpen: (
    title: string,
    text: string,
    author?: string
  ) => Promise<void>;

  openBookInReader: (bookId: string, pageNumber?: number) => void;
  markPdfPageCorruptedForOcr: (bookId: string, pageNumber: number) => void;
  goToReaderPage: (
    bookId: string,
    pageNumber: number,
    options?: { autoPlay?: boolean; sentenceIndex?: number }
  ) => void;
  togglePlayPause: () => void;
  playSentenceAt: (
    bookId: string,
    pageNumber: number,
    sentenceIndex: number,
    wordIndex?: number
  ) => void;
  nextSentence: () => void;
  prevSentence: () => void;
  stopPlayback: () => void;
  setSleepTimer: (mode: SleepTimerMode) => void;

  requestDeleteBooks: (ids: string[]) => Promise<void>;
  cancelDeletePrompt: () => void;
  confirmDeleteBooks: (mode: DeleteBookMode) => Promise<void>;
  undoPendingDelete: (batchId: string) => Promise<void>;
  retryFailedCleanup: (bookId: string) => Promise<void>;
  dismissFailedCleanup: (bookId: string) => void;
  deleteBooksByIds: (ids: string[], mode?: DeleteBookMode) => Promise<void>;

  toggleBookFinished: (bookId: string, finished?: boolean) => Promise<void>;
  updateBook: (updated: Book) => Promise<void>;
  updatePageText: (
    bookId: string,
    pageNumber: number,
    nextText: string
  ) => Promise<void>;
  syncPronunciationDictionaryToFolder: () => Promise<void>;
  togglePageBookmark: (bookId: string, pageNumber: number) => Promise<boolean>;
  addHighlight: (
    bookId: string,
    highlight: Omit<BookHighlight, "id" | "createdAt">
  ) => Promise<void>;
  deleteHighlight: (bookId: string, highlightId: string) => Promise<void>;
  addNote: (
    bookId: string,
    note: Omit<BookNote, "id" | "createdAt" | "updatedAt">
  ) => Promise<void>;
  deleteNote: (bookId: string, noteId: string) => Promise<void>;

  ensureOcrScheduler: (
    bookId: string,
    priorityPage?: number
  ) => PdfOcrScheduler | null;
  pauseOcr: (bookId: string) => void;
  resumeOcr: (bookId: string) => void;
  cancelOcr: (bookId: string) => void;
  ocrAllPagesNow: (bookId: string) => void;
  retryPageOcr: (
    bookId: string,
    pageNumber: number,
    options?: { engine?: OcrEngineId; cropImageDataUrl?: string }
  ) => Promise<void>;
  clearBookOcrCache: (bookId: string) => Promise<number>;
  clearAllOcrCache: () => Promise<number>;
  eraseAllData: () => Promise<void>;
}

const initialTtsState: TtsStateSnapshot = {
  isPlaying: false,
  isBuffering: false,
  activeSentenceIdx: 0,
  activeWordIdx: -1,
  activeEngineLabel: "On-Device TTS",
};

let ttsController: HybridTtsController | null = null;
const ocrSchedulers = new Map<string, PdfOcrScheduler>();
let sleepTimerInterval: number | null = null;
let readingTickInterval: number | null = null;
let mediaActionUnsub: (() => void) | null = null;
let lifecycleListenersBound = false;
let lastProgressSavedAt = 0;
let lastFolderProgressSavedAt = 0;
let lastManifestSyncAt = 0;
let manifestSyncTimer: number | null = null;

const UNDO_WINDOW_MS = 8000;
const pendingDeleteTimers = new Map<string, number>();
const pendingDeleteBatchesMap = new Map<string, PendingDeleteBatch>();
const failedSnapshotMap = new Map<string, Book>();

function isImageFile(file: File): boolean {
  const ext = file.name.split(".").pop()?.toLowerCase() || "";
  return (
    file.type.startsWith("image/") ||
    ["png", "jpg", "jpeg", "webp", "bmp", "gif", "heic", "heif"].includes(ext)
  );
}

function pickSingleBookFileWeb(accept = ".pdf,application/pdf"): Promise<File | null> {
  if (typeof document === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.style.position = "fixed";
    input.style.left = "-9999px";
    input.style.opacity = "0";
    let settled = false;
    const finish = (file: File | null) => {
      if (settled) return;
      settled = true;
      window.removeEventListener("focus", onFocusBack, true);
      input.remove();
      resolve(file);
    };
    const onFocusBack = () => {
      window.setTimeout(() => {
        if (!settled && (!input.files || input.files.length === 0)) {
          finish(null);
        }
      }, 450);
    };
    input.addEventListener("change", () => {
      finish(input.files?.[0] ?? null);
    });
    input.addEventListener("cancel", () => {
      finish(null);
    });
    document.body.appendChild(input);
    window.addEventListener("focus", onFocusBack, true);
    input.click();
  });
}

function buildSentencesForPage(
  book: Book,
  pageNumber: number,
  stripDiacritics: boolean
): SentenceChunk[] {
  const page = book.pages.find((p) => p.pageNumber === pageNumber);
  if (!page || !page.text?.trim()) return [];
  const parsed = parseDocumentText(page.text, book.primaryLanguage);
  return preprocessSentencesForTts(parsed.sentences, stripDiacritics);
}

function mapOcrSpeed(
  q: ReaderSettings["ocrQuality"]
): "fast" | "balanced" | "accurate" {
  return q || "balanced";
}

function syncMediaNotification(state: AppStoreState) {
  const { activeBookId, pageNumber, ttsState, hasActiveSession } =
    state.playback;
  if (!hasActiveSession || !activeBookId) return;
  const book = state.books.find((b) => b.id === activeBookId);
  if (!book) return;
  const page = book.pages.find((p) => p.pageNumber === pageNumber);
  const subtitle = page?.chapterTitle
    ? `${page.chapterTitle} · ${pageNumber}/${book.pages.length}`
    : `${pageNumber}/${book.pages.length}`;
  updateNativeMediaState(book.title, subtitle, ttsState.isPlaying);
}

function persistProgressForPlayback(state: AppStoreState, force = false) {
  const now = Date.now();
  if (!force && now - lastProgressSavedAt < 1200) return;
  lastProgressSavedAt = now;
  const { activeBookId, pageNumber, sentences, ttsState } = state.playback;
  if (!activeBookId) return;
  const book = state.books.find((b) => b.id === activeBookId);
  if (!book) return;
  const pageIdx = Math.max(0, pageNumber - 1);
  const totalPages = Math.max(1, book.pages.length);
  const sentenceFrac =
    sentences.length > 0
      ? Math.min(1, (ttsState.activeSentenceIdx + 1) / sentences.length)
      : 0;
  const progressPct = Math.min(
    100,
    Math.round(((pageIdx + sentenceFrac) / totalPages) * 100)
  );
  const progress: ReadingProgress = {
    pageIndex: pageIdx,
    sentenceIndex: ttsState.activeSentenceIdx,
    wordIndexInSentence: Math.max(0, ttsState.activeWordIdx),
    progressPct,
    updatedAt: now,
  };
  const nextFinished = progressPct >= 99 ? true : Boolean(book.isFinished);
  useAppStore.setState((prev) => ({
    books: prev.books.map((b) =>
      b.id === activeBookId
        ? {
            ...b,
            lastRead: progress,
            isFinished: nextFinished,
            updatedAt: now,
          }
        : b
    ),
  }));
  void updateBookProgress(activeBookId, progress).catch(() => {});

  // Debounce folder progress.json writes every ~4s during playback, or flush immediately on pause/background
  if (force || now - lastFolderProgressSavedAt >= 4000) {
    lastFolderProgressSavedAt = now;
    void syncBookProgressToFolder(
      activeBookId,
      progress,
      state.settings,
      nextFinished
    ).catch(() => {});
  }
}

function cleanupBookRuntimeAndSubscreens(bookIds: string[]) {
  const idSet = new Set(bookIds);
  const state = useAppStore.getState();

  for (const id of bookIds) {
    const sched = ocrSchedulers.get(id);
    if (sched) {
      sched.dispose();
      ocrSchedulers.delete(id);
    }
    if (state.playback.activeBookId === id) {
      if (ttsController) ttsController.stop();
      clearNativeMediaNotification();
    }
  }

  useAppStore.setState((prev) => {
    const deletingActive = Boolean(
      prev.playback.activeBookId && idSet.has(prev.playback.activeBookId)
    );
    const shouldCloseSub =
      prev.subScreen &&
      "bookId" in prev.subScreen &&
      prev.subScreen.bookId &&
      idSet.has(prev.subScreen.bookId);

    const nextStack = prev.subScreenStack.filter(
      (s) => !("bookId" in s && s.bookId && idSet.has(s.bookId))
    );

    const nextStatuses = { ...prev.ocrStatuses };
    for (const id of bookIds) delete nextStatuses[id];

    return {
      ocrStatuses: nextStatuses,
      playback: deletingActive
        ? {
            ...prev.playback,
            activeBookId: null,
            sentences: [],
            ttsState: initialTtsState,
            hasActiveSession: false,
            sleepTimerMode: "off",
            sleepTimerEndsAt: null,
          }
        : prev.playback,
      subScreen: shouldCloseSub ? nextStack.pop() || null : prev.subScreen,
      subScreenStack: nextStack,
    };
  });
}

function buildDeleteDeps(): TransactionalDeleteDeps {
  return {
    stopActiveAudioAndNotification: async (bookId: string) => {
      if (useAppStore.getState().playback.activeBookId === bookId) {
        useAppStore.getState().stopPlayback();
        clearNativeMediaNotification();
      }
    },
    cancelAndDisposeOcr: async (bookId: string) => {
      const sched = ocrSchedulers.get(bookId);
      if (sched) {
        sched.dispose();
        ocrSchedulers.delete(bookId);
      }
      bgInspectionCancels.get(bookId)?.();
      bgInspectionCancels.delete(bookId);
      await unregisterBookUriNative(bookId).catch(() => {});
    },
    deleteFromIndexedDb: async (bookId: string) => {
      await deleteBook(bookId);
    },
    verifyIndexedDbEmpty: verifyBookRemovedFromIndexedDb,
    remainingBooksProvider: () => useAppStore.getState().books,
    settingsProvider: () => useAppStore.getState().settings,
    pendingDeletesProvider: () => loadPendingDeletesLocal(),
  };
}

const bgInspectionCancels = new Map<string, () => void>();

export const useAppStore = create<AppStoreState>((set, get) => {
  const getOrCreateTtsController = (): HybridTtsController => {
    if (ttsController) return ttsController;
    const settings = get().settings;
    ttsController = new HybridTtsController(
      [],
      {
        playbackRate: settings.playbackRate,
        pitch: settings.pitch,
        volume: settings.volume,
        stripDiacriticsForSpeech: settings.stripDiacriticsForSpeech,
        preferredVoices: settings.preferredVoices,
      },
      (snapshot) => {
        set((prev) => ({
          playback: {
            ...prev.playback,
            ttsState: snapshot,
          },
        }));
        const nextState = get();
        syncMediaNotification(nextState);
        persistProgressForPlayback(nextState, !snapshot.isPlaying);
      },
      () => {
        const st = get();
        const { activeBookId, pageNumber, sleepTimerMode } = st.playback;
        if (!activeBookId) return;
        const book = st.books.find((b) => b.id === activeBookId);
        if (!book) return;

        if (sleepTimerMode === "endPage") {
          set((prev) => ({
            playback: {
              ...prev.playback,
              sleepTimerMode: "off",
              sleepTimerEndsAt: null,
            },
          }));
          syncMediaNotification(get());
          return;
        }

        const nextPageNum = pageNumber + 1;
        if (nextPageNum > book.pages.length) {
          void st.toggleBookFinished(book.id, true);
          syncMediaNotification(get());
          return;
        }

        const currPage = book.pages.find((p) => p.pageNumber === pageNumber);
        const nextPage = book.pages.find((p) => p.pageNumber === nextPageNum);
        if (
          sleepTimerMode === "endChapter" &&
          nextPage?.chapterTitle &&
          nextPage.chapterTitle !== currPage?.chapterTitle
        ) {
          set((prev) => ({
            playback: {
              ...prev.playback,
              sleepTimerMode: "off",
              sleepTimerEndsAt: null,
            },
          }));
          syncMediaNotification(get());
          return;
        }

        if (st.settings.autoContinueNextPage) {
          st.goToReaderPage(activeBookId, nextPageNum, {
            autoPlay: true,
            sentenceIndex: 0,
          });
        }
      }
    );
    return ttsController;
  };

  const commitPendingDeleteBatch = async (batch: PendingDeleteBatch) => {
    const timerId = pendingDeleteTimers.get(batch.batchId);
    if (timerId !== undefined && typeof window !== "undefined") {
      window.clearTimeout(timerId);
    }
    pendingDeleteTimers.delete(batch.batchId);
    pendingDeleteBatchesMap.delete(batch.batchId);

    set((prev) => ({
      undoDeleteToast:
        prev.undoDeleteToast?.batchId === batch.batchId
          ? null
          : prev.undoDeleteToast,
      deleteProgress: {
        active: true,
        current: 0,
        total: batch.snapshots.length,
      },
    }));

    const deps = buildDeleteDeps();
    const failures: DeleteFailureDetail[] = [];

    for (let i = 0; i < batch.snapshots.length; i++) {
      const snap = batch.snapshots[i];
      set({
        deleteProgress: {
          active: true,
          current: i + 1,
          total: batch.snapshots.length,
        },
      });
      const fail = await executeTransactionalBookDelete(snap, batch.mode, deps);
      if (fail) {
        failedSnapshotMap.set(snap.id, snap);
        failures.push(fail);
      } else {
        failedSnapshotMap.delete(snap.id);
      }
    }

    const remainingPending = loadPendingDeletesLocal().filter(
      (b) => b.batchId !== batch.batchId
    );
    savePendingDeletesLocal(remainingPending);

    await syncLibraryManifestToFolder(
      get().books,
      get().settings,
      remainingPending
    ).catch(() => {});

    set((prev) => ({
      deleteProgress: null,
      failedCleanups:
        failures.length > 0
          ? [
              ...prev.failedCleanups.filter(
                (f) => !failures.some((nf) => nf.bookId === f.bookId)
              ),
              ...failures,
            ]
          : prev.failedCleanups,
    }));
  };

  const runRestoreFromCurrentDriver = async (isFirstLaunch = false) => {
    const res = await restoreLibraryFromFolder();

    const currentSettings = get().settings;
    if (res.restoredSettings) {
      const mergedSettings: ReaderSettings = {
        ...currentSettings,
        ...res.restoredSettings,
        voiceMode: "device",
        strictLocalPrivacy: isNativeCapacitorApp()
          ? true
          : Boolean(res.restoredSettings.strictLocalPrivacy ?? DEFAULT_SETTINGS.strictLocalPrivacy),
        onboardingCompleted: true,
      };
      saveSettings(mergedSettings);
      set({ settings: mergedSettings });
    }

    for (const book of res.books) {
      await saveBook(book);
    }

    if (res.pendingDeletesFromManifest.length > 0) {
      const deps = buildDeleteDeps();
      for (const batch of res.pendingDeletesFromManifest) {
        for (const snap of batch.snapshots) {
          await executeTransactionalBookDelete(snap, "appOnly", deps).catch(
            () => {}
          );
        }
      }
      savePendingDeletesLocal([]);
      await syncLibraryManifestToFolder(res.books, get().settings, []).catch(
        () => {}
      );
    }

    try {
      localStorage.setItem("kitabsuno_seeded_v1", "1");
    } catch {
      // Ignore
    }

    const freshBooks = await getAllBooks();
    const shouldShowRestoreSummary =
      res.restoredBooks > 0 ||
      res.restoredOcrPages > 0 ||
      (res.skippedItems.length > 0 && !isFirstLaunch);
    set({
      books: freshBooks,
      restoreSummary: shouldShowRestoreSummary
        ? {
            books: res.restoredBooks,
            ocrPages: res.restoredOcrPages,
            skippedItems: res.skippedItems,
            rebuiltFromScan: res.rebuiltFromScan,
          }
        : null,
    });
  };

  /**
   * Fix Pack G: Runs fingerprinting, optional cache copy for temporary shared intents,
   * PDF background text-layer inspection, and OCR queueing STRICTLY AFTER Page 1
   * preview is visible in library & reader.
   */
  const runPostImportBackgroundTasks = (
    initialBook: Book,
    options?: { sessionFile?: File }
  ) => {
    void (async () => {
      let current = initialBook;
      try {
        // 1. Fingerprint (native 32KB fast read or browser 128KB hash) & persist metadata
        let fp = current.fingerprint || current.contentHash;
        let size = current.fileSizeBytes || 0;
        if (current.sourceUri && !fp) {
          const fpRes = await computeUriFingerprintNative(current.sourceUri).catch(
            () => null
          );
          if (fpRes) {
            fp = fpRes.fingerprint;
            size = fpRes.size || size;
          }
        } else if (options?.sessionFile && !fp) {
          fp = await computeContentHash(options.sessionFile).catch(() => undefined);
          size = options.sessionFile.size;
        }

        const hasStoredPdfBlob = false;

        // Optional shared-intent cache copy ONLY when temporary AND user explicitly opted in (OFF by default),
        // OR browser <input type="file"> import (no content:// URI exists on web/PWA, so copy into OPFS/VFS so reloads keep the PDF)
        let sourceUriAccess = current.sourceUriAccess;
        let hasFolderOriginal = Boolean(current.hasFolderOriginal);
        let shareCopyBlob: Blob | undefined;
        if (
          get().settings.keepSharedIntentCopy &&
          current.sourceUriAccess === "temporary" &&
          current.sourceUri
        ) {
          shareCopyBlob =
            (await readExternalUriBlobNative(current.sourceUri).catch(() => null)) ||
            undefined;
          if (shareCopyBlob) {
            sourceUriAccess = "cache-copy";
          }
        }

        const shouldPersistWebOriginal =
          !current.sourceUri &&
          Boolean(options?.sessionFile) &&
          current.sourceType !== "image";
        const persistentOriginalBlob =
          shareCopyBlob ||
          (shouldPersistWebOriginal ? options?.sessionFile : undefined);

        current = {
          ...current,
          fingerprint: fp,
          contentHash: fp,
          fileSizeBytes: size,
          hasStoredPdfBlob,
          sourceUriAccess,
          updatedAt: Date.now(),
        };
        await saveBook(current).catch(() => {});
        set((prev) => ({
          books: prev.books.map((b) => (b.id === current.id ? current : b)),
        }));

        if (!hasPersistentStorageDriver()) {
          await ensurePersistentLibraryInitialized().catch(() => null);
        }

        if (hasPersistentStorageDriver()) {
          const syncedOrig = await syncFullBookToFolder(current, {
            sourceFile: persistentOriginalBlob,
            copyOriginal: Boolean(persistentOriginalBlob),
          }).catch(() => false);
          if (syncedOrig) {
            hasFolderOriginal = true;
            current = { ...current, hasFolderOriginal };
            await saveBook(current).catch(() => {});
            set((prev) => ({
              books: prev.books.map((b) =>
                b.id === current.id ? { ...b, hasFolderOriginal: true } : b
              ),
              bookSourceVersions: {
                ...prev.bookSourceVersions,
                [current.id]: (prev.bookSourceVersions[current.id] || 0) + 1,
              },
            }));
          }
          await syncLibraryManifestToFolder(get().books, get().settings).catch(
            () => {}
          );
        }

        // 2. PDF background text-layer inspection (pages 2..N in batches of 6)
        if (current.sourceType === "pdf") {
          let cancelled = false;
          bgInspectionCancels.set(current.id, () => {
            cancelled = true;
          });
          set((prev) => ({
            books: prev.books.map((b) =>
              b.id === current.id ? { ...b, backgroundStatus: "inspecting" } : b
            ),
          }));

          await inspectPdfBookInBackground(current, {
            isCancelled: () =>
              cancelled || !get().books.some((b) => b.id === current.id),
            onBatch: (inspectedPages, resolvedLang) => {
              const live = get().books.find((b) => b.id === current.id);
              if (!live) return;
              const mergedPages = live.pages.map((existingPg, idx) => {
                const freshPg = inspectedPages[idx];
                if (!freshPg) return existingPg;
                if (
                  existingPg.userEdited ||
                  existingPg.ocrStatus === "done" ||
                  existingPg.ocrStatus === "low_quality" ||
                  existingPg.ocrStatus === "processing" ||
                  (existingPg.ocrStatus === "error" && freshPg.isScanned)
                ) {
                  return existingPg;
                }
                return freshPg;
              });
              const updatedBook: Book = {
                ...live,
                pages: mergedPages,
                primaryLanguage: resolvedLang,
                updatedAt: Date.now(),
              };
              set((prev) => ({
                books: prev.books.map((b) =>
                  b.id === current.id ? updatedBook : b
                ),
              }));
              ocrSchedulers.get(current.id)?.syncBookPages(mergedPages, updatedBook);
            },
            onComplete: async (inspectedPages, resolvedLang) => {
              bgInspectionCancels.delete(current.id);
              const live = get().books.find((b) => b.id === current.id);
              if (!live) return;
              const mergedPages = live.pages.map((existingPg, idx) => {
                const freshPg = inspectedPages[idx];
                if (!freshPg) return existingPg;
                if (
                  existingPg.userEdited ||
                  existingPg.ocrStatus === "done" ||
                  existingPg.ocrStatus === "low_quality" ||
                  existingPg.ocrStatus === "processing" ||
                  (existingPg.ocrStatus === "error" && freshPg.isScanned)
                ) {
                  return existingPg;
                }
                return freshPg;
              });
              const finalBook: Book = {
                ...live,
                pages: mergedPages,
                primaryLanguage: resolvedLang,
                backgroundStatus: "ready",
                rawText:
                  mergedPages
                    .filter((p) => p.text)
                    .slice(0, 5)
                    .map((p) => p.text)
                    .join("\n\n")
                    .slice(0, 1200) || live.rawText,
                updatedAt: Date.now(),
              };
              await saveBook(finalBook).catch(() => {});
              set((prev) => ({
                books: prev.books.map((b) =>
                  b.id === current.id ? finalBook : b
                ),
              }));
              if (hasPersistentStorageDriver()) {
                await syncBookMetaToFolder(finalBook).catch(() => {});
                await syncLibraryManifestToFolder(
                  get().books,
                  get().settings
                ).catch(() => {});
              }
              if (
                get().settings.autoOcr &&
                mergedPages.some((p) => p.isScanned && p.ocrStatus === "pending")
              ) {
                get().ensureOcrScheduler(current.id);
              }
            },
            onError: (msg) => {
              bgInspectionCancels.delete(current.id);
              set((prev) => ({
                books: prev.books.map((b) =>
                  b.id === current.id ? { ...b, backgroundStatus: "error" } : b
                ),
              }));
              get().logImportError({
                bookId: current.id,
                title: current.title,
                step: "background_pdf_inspect",
                message: msg,
              });
            },
          });
        } else if (
          current.sourceType === "image" &&
          get().settings.autoOcr &&
          current.pages[0]?.ocrStatus === "pending"
        ) {
          void get().retryPageOcr(current.id, 1);
        }

        void pruneAppCacheLru(get().settings.cacheMaxMb).catch(() => {});
      } catch (err) {
        get().logImportError({
          bookId: initialBook.id,
          title: initialBook.title,
          step: "background_post_import",
          message:
            err instanceof Error ? err.message : "Background import task failed.",
        });
      }
    })();
  };

  return {
    books: [],
    isLoadingLibrary: true,
    settings: loadSettings(),
    activeTab: "library",
    subScreen: null,
    subScreenStack: [],
    addSheetOpen: false,
    extractionProgress: null,
    cropPrompt: null,
    passwordPrompt: null,
    toast: null,
    playback: {
      activeBookId: null,
      pageNumber: 1,
      sentences: [],
      ttsState: initialTtsState,
      hasActiveSession: false,
      sleepTimerMode: "off",
      sleepTimerEndsAt: null,
    },
    pendingTtsRequest: null,
    ocrStatuses: {},
    bookSourceVersions: {},
    legalRoute: (() => {
      if (typeof window === "undefined") return null;
      const p = window.location.pathname.replace(/\/+$/, "");
      if (p === "/privacy" || p === "/privacy-policy") return "privacy";
      if (p === "/terms") return "terms";
      return null;
    })(),
    importErrorLogs: loadImportErrorLogs(),

    restoreSummary: null,
    duplicatePrompt: null,

    deletePrompt: null,
    undoDeleteToast: null,
    deleteProgress: null,
    failedCleanups: [],

    initApp: async () => {
      try {
        let wasSeededBefore = false;
        try {
          wasSeededBefore = localStorage.getItem("kitabsuno_seeded_v1") === "1";
        } catch {
          wasSeededBefore = false;
        }

        // 1. Load & fully seed starter sample book BEFORE any folder restore/integrity check runs
        const pendingIds = new Set(
          loadPendingDeletesLocal().flatMap((b) => b.bookIds)
        );
        let books = (await getAllBooks()).filter((b) => !pendingIds.has(b.id));

        // 2. Silently initialize persistent storage in Android/media/com.kitabsuno.app/KitabSuno
        const initRes = await ensurePersistentLibraryInitialized().catch(
          () => null
        );

        const leftoverPending = loadPendingDeletesLocal();
        if (leftoverPending.length > 0) {
          const deps = buildDeleteDeps();
          for (const batch of leftoverPending) {
            for (const snap of batch.snapshots) {
              await executeTransactionalBookDelete(
                snap,
                "appOnly",
                deps
              ).catch(() => {});
            }
          }
          savePendingDeletesLocal([]);
        }

        const refreshedPendingIds = new Set(
          loadPendingDeletesLocal().flatMap((b) => b.bookIds)
        );
        books = books.filter((b) => !refreshedPendingIds.has(b.id));

        if (
          initRes?.hasExistingLibrary &&
          (books.length === 0 || books.every((b) => b.isSample))
        ) {
          await runRestoreFromCurrentDriver(!wasSeededBefore).catch(() => {});
          books = (await getAllBooks()).filter(
            (b) => !refreshedPendingIds.has(b.id)
          );
        }

        // Register all existing linked book URIs with native HTTP Range stream server immediately
        const streamEntries = books
          .filter((b) => b.sourceUri && b.sourceUriAccess !== "missing")
          .map((b) => ({ bookId: b.id, uri: b.sourceUri! }));
        if (streamEntries.length > 0) {
          void registerBookUrisNative(streamEntries).catch(() => {});
        }

        set({
          books,
          isLoadingLibrary: false,
        });

        // Non-blocking background LRU cache pruning & external URI health check
        void (async () => {
          await pruneAppCacheLru(get().settings.cacheMaxMb).catch(() => {});
          let changedAny = false;
          const refreshedBooks = [...get().books];
          for (let i = 0; i < refreshedBooks.length; i++) {
            const b = refreshedBooks[i];
            if (b.sourceUri && b.sourceUriAccess !== "cache-copy") {
              const status = await checkExternalUriStatusNative(b.sourceUri);
              const nextAccess: Book["sourceUriAccess"] = status.readable
                ? status.persisted
                  ? "persisted"
                  : "temporary"
                : "missing";
              if (
                status.exists === false ||
                !status.readable ||
                nextAccess !== b.sourceUriAccess
              ) {
                if (status.readable || b.sourceUriAccess !== "missing") {
                  const updated: Book = {
                    ...b,
                    sourceUriAccess: nextAccess,
                    sourceUriPersisted: status.readable
                      ? status.persisted
                      : false,
                  };
                  refreshedBooks[i] = updated;
                  changedAny = true;
                  await saveBook(updated).catch(() => {});
                  await syncBookMetaToFolder(updated).catch(() => {});
                }
              }
            } else if (
              !isNativeAndroidPlatform() &&
              !b.sourceUri &&
              b.sourceType === "pdf" &&
              !b.hasFolderOriginal &&
              hasPersistentStorageDriver()
            ) {
              const origInfo = await getOriginalBookInfoFromFolder(
                b.id,
                inferOriginalExtension(b)
              ).catch(() => ({ exists: false, size: 0, path: "" }));
              if (origInfo.exists && origInfo.size > 0) {
                const updated: Book = { ...b, hasFolderOriginal: true };
                refreshedBooks[i] = updated;
                changedAny = true;
                await saveBook(updated).catch(() => {});
                await syncBookMetaToFolder(updated).catch(() => {});
              }
            }
          }
          if (changedAny) {
            set({ books: refreshedBooks });
          }
          if (
            hasPersistentStorageDriver() &&
            refreshedBooks.some((b) => !b.isSample) &&
            !initRes?.hasExistingLibrary
          ) {
            await syncLibraryManifestToFolder(
              refreshedBooks,
              get().settings
            ).catch(() => {});
          }
        })();
      } catch {
        set({ isLoadingLibrary: false });
      }

      if (!mediaActionUnsub) {
        mediaActionUnsub = registerMediaActionHandler((action) => {
          const st = get();
          if (action === "play") {
            if (!st.playback.ttsState.isPlaying) st.togglePlayPause();
          } else if (action === "pause") {
            if (st.playback.ttsState.isPlaying) st.togglePlayPause();
          } else if (action === "next") {
            st.nextSentence();
          } else if (action === "prev") {
            st.prevSentence();
          } else if (action === "stop") {
            st.stopPlayback();
          }
        });
      }

      if (!readingTickInterval && typeof window !== "undefined") {
        readingTickInterval = window.setInterval(() => {
          const st = get();
          if (st.playback.ttsState.isPlaying) {
            recordReadingSeconds(5);
          }
        }, 5000);
      }

      if (!lifecycleListenersBound && typeof window !== "undefined") {
        lifecycleListenersBound = true;
        const flushProgress = () => {
          persistProgressForPlayback(get(), true);
        };
        document.addEventListener("visibilitychange", () => {
          if (document.visibilityState === "hidden") flushProgress();
        });
        window.addEventListener("pagehide", flushProgress);
        window.addEventListener("beforeunload", flushProgress);
      }
    },

    reloadBooks: async () => {
      const pendingIds = new Set(
        loadPendingDeletesLocal().flatMap((b) => b.bookIds)
      );
      const books = (await getAllBooks()).filter((b) => !pendingIds.has(b.id));
      set({ books });
    },

    setActiveTab: (tab) => {
      set({ activeTab: tab, subScreen: null, subScreenStack: [] });
    },

    pushSubScreen: (screen) => {
      set((prev) => ({
        subScreenStack: prev.subScreen
          ? [...prev.subScreenStack, prev.subScreen]
          : prev.subScreenStack,
        subScreen: screen,
      }));
    },

    popSubScreen: () => {
      set((prev) => {
        if (prev.subScreenStack.length > 0) {
          const nextStack = [...prev.subScreenStack];
          const top = nextStack.pop() || null;
          return { subScreen: top, subScreenStack: nextStack };
        }
        return { subScreen: null, subScreenStack: [] };
      });
    },

    clearSubScreens: () => {
      set({ subScreen: null, subScreenStack: [] });
    },

    setAddSheetOpen: (open) => set({ addSheetOpen: open }),

    setLegalRoute: (route) => {
      set({ legalRoute: route });
      if (typeof window !== "undefined") {
        if (route) {
          const target = `/${route}`;
          if (window.location.pathname !== target) {
            window.history.pushState(
              { kitabsunoLegal: route },
              "",
              target
            );
          }
        } else {
          const { activeTab, subScreen } = get();
          const hash = buildAppRouteHash(activeTab, subScreen);
          window.history.replaceState(
            { kitabsunoRoute: hash, kitabsunoDepth: activeTab === "library" && !subScreen ? 0 : 1 },
            "",
            `/${hash}`
          );
        }
      }
    },

    showToast: (message, tone = "info") => {
      const id = Date.now() + Math.random();
      set({ toast: { id, message, tone } });
      if (typeof window !== "undefined") {
        window.setTimeout(() => {
          set((prev) => (prev.toast?.id === id ? { toast: null } : prev));
        }, 3200);
      }
    },

    dismissToast: () => set({ toast: null }),

    logImportError: (entry) => {
      const next = appendImportErrorLog(entry);
      set({ importErrorLogs: next });
    },

    clearImportErrorLogsAction: () => {
      clearImportErrorLogs();
      set({ importErrorLogs: [] });
    },

    updateSettings: (patch) => {
      const next: ReaderSettings = {
        ...get().settings,
        ...patch,
      };
      saveSettings(next);
      set({ settings: next });

      if (ttsController) {
        ttsController.updateConfig({
          playbackRate: next.playbackRate,
          pitch: next.pitch,
          volume: next.volume,
          stripDiacriticsForSpeech: next.stripDiacriticsForSpeech,
          preferredVoices: next.preferredVoices,
        });
      }

      if (
        patch.ocrQuality !== undefined ||
        patch.ocrLanguageOverride !== undefined ||
        patch.autoOcr !== undefined ||
        patch.skipWatermarksAndUrls !== undefined
      ) {
        for (const sched of ocrSchedulers.values()) {
          if (patch.ocrQuality) sched.setSpeedMode(mapOcrSpeed(patch.ocrQuality));
          if (patch.ocrLanguageOverride) {
            sched.setOcrLanguageOverride(patch.ocrLanguageOverride);
          }
          if (patch.autoOcr !== undefined) sched.setAutoOcr(patch.autoOcr);
          if (patch.skipWatermarksAndUrls !== undefined) {
            sched.setSkipWatermarksAndUrls(patch.skipWatermarksAndUrls);
          }
        }
      }

      if (patch.cacheMaxMb !== undefined) {
        void pruneAppCacheLru(next.cacheMaxMb).catch(() => {});
      }

      if (hasPersistentStorageDriver()) {
        void syncLibraryManifestToFolder(get().books, next).catch(() => {});
      }
    },

    completeOnboarding: () => {
      get().updateSettings({ onboardingCompleted: true });
    },

    dismissRestoreSummary: () => set({ restoreSummary: null }),

    importPickedNativeFiles: async () => {
      set({ addSheetOpen: false });
      try {
        const picked = await pickBookFilesNative();
        if (picked.cancelled || !picked.files || picked.files.length === 0) {
          return;
        }

        const existing = [...get().books];
        const pendingIds = new Set(
          loadPendingDeletesLocal().flatMap((b) => b.bookIds)
        );
        const importedBooks: Book[] = [];

        for (let i = 0; i < picked.files.length; i++) {
          const f = picked.files[i];
          set({
            extractionProgress: {
              stage: "Opening Page 1",
              currentPage: i + 1,
              totalPages: picked.files.length,
              detail: f.name,
            },
          });

          // Fast duplicate check using metadata / URI fingerprint (no file copying)
          const existingSame = existing.find(
            (b) =>
              !b.isSample &&
              !pendingIds.has(b.id) &&
              (b.sourceUri === f.uri ||
                (f.size &&
                  f.size > 0 &&
                  b.fileSizeBytes === f.size &&
                  b.originalFileName === f.name))
          );
          if (existingSame && picked.files.length === 1) {
            set({
              extractionProgress: null,
              duplicatePrompt: {
                contentUri: {
                  name: f.name,
                  mimeType: f.mimeType,
                  contentUri: f.uri,
                  size: f.size,
                  persisted: f.persisted,
                  lastModified: f.lastModified,
                },
                existingBook: existingSame,
              },
            });
            return;
          }
          if (existingSame) continue;

          try {
            const book = await createInstantBookFromNativeUri({
              uri: f.uri,
              name: f.name,
              mimeType: f.mimeType,
              size: f.size,
              lastModified: f.lastModified,
              persisted: f.persisted,
            });
            await saveBook(book);
            importedBooks.push(book);
            runPostImportBackgroundTasks(book);
          } catch (err) {
            if (err instanceof PdfPasswordRequiredError && picked.files.length === 1) {
              set({
                passwordPrompt: {
                  contentUri: {
                    name: f.name,
                    mimeType: f.mimeType,
                    contentUri: f.uri,
                    size: f.size,
                    persisted: f.persisted,
                    lastModified: f.lastModified,
                  },
                  incorrectPassword: err.incorrectPassword,
                },
              });
              return;
            }
            const msg = err instanceof Error ? err.message : "Could not open file.";
            get().logImportError({
              title: f.name,
              step: "native_picker_import",
              message: msg,
            });
            get().showToast(msg, "error");
          }
        }

        if (importedBooks.length > 0) {
          const merged = [...importedBooks.reverse(), ...get().books];
          set({ books: merged });
          get().openBookInReader(importedBooks[0].id, 1);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Could not pick files.";
        get().logImportError({
          title: "Document Picker",
          step: "pick_document",
          message: msg,
        });
        get().showToast(msg, "error");
      } finally {
        set({ extractionProgress: null });
      }
    },

    relinkBookFile: async (bookId) => {
      const target = get().books.find((b) => b.id === bookId);
      if (!target) return false;
      try {
        if (!isNativeAndroidPlatform()) {
          const accept =
            target.sourceType === "pdf"
              ? ".pdf,application/pdf"
              : ".pdf,.docx,.epub,.txt";
          const chosenFile = await pickSingleBookFileWeb(accept);
          if (!chosenFile) return false;

          const fp = await computeContentHash(chosenFile).catch(() => undefined);
          const match = await findRelinkMatch(target, [
            {
              uri: chosenFile.name,
              name: chosenFile.name,
              size: chosenFile.size,
              lastModified: chosenFile.lastModified,
              fingerprint: fp,
            },
          ]);

          if (
            !match &&
            target.fileSizeBytes &&
            chosenFile.size > 0 &&
            Math.abs(target.fileSizeBytes - chosenFile.size) > 4096
          ) {
            get().showToast(
              t(get().settings.uiLanguage, "relinkMismatchWarning", {
                title: target.title,
              }),
              "error"
            );
            return false;
          }

          registerSessionFileBlob(bookId, chosenFile);
          if (!hasPersistentStorageDriver()) {
            await ensurePersistentLibraryInitialized().catch(() => null);
          }
          const ext = inferOriginalExtension(target);
          const writeRes = hasPersistentStorageDriver()
            ? await writeOriginalBookFileToFolder(bookId, ext, {
                file: chosenFile,
                mimeType: chosenFile.type || "application/pdf",
              }).catch(() => ({ ok: false, bytes: 0 }))
            : { ok: false, bytes: 0 };

          const healedPages = target.pages.map((p) =>
            p.isScanned && p.ocrStatus === "error"
              ? { ...p, ocrStatus: "pending" as const }
              : p
          );

          const updated: Book = {
            ...target,
            pages: healedPages,
            sourceUri: undefined,
            sourceUriPersisted: undefined,
            sourceUriAccess: undefined,
            hasFolderOriginal: writeRes.ok || Boolean(target.hasFolderOriginal),
            lastModified: chosenFile.lastModified || target.lastModified,
            fileSizeBytes: chosenFile.size || target.fileSizeBytes,
            fingerprint: fp || match?.fingerprint || target.fingerprint,
            contentHash: fp || target.contentHash,
            previewStatus: "ready",
            previewError: undefined,
            updatedAt: Date.now(),
          };
          await saveBook(updated);
          const nextBooks = get().books.map((b) => (b.id === bookId ? updated : b));
          set((prev) => ({
            books: nextBooks,
            bookSourceVersions: {
              ...prev.bookSourceVersions,
              [bookId]: (prev.bookSourceVersions[bookId] || 0) + 1,
            },
          }));
          if (hasPersistentStorageDriver()) {
            await syncBookMetaToFolder(updated).catch(() => {});
            await syncLibraryManifestToFolder(nextBooks, get().settings).catch(
              () => {}
            );
          }

          const existingSched = ocrSchedulers.get(bookId);
          if (existingSched) {
            existingSched.resetPdfSource(updated);
          } else if (
            updated.sourceType === "pdf" &&
            get().settings.autoOcr &&
            updated.pages.some(
              (p) =>
                p.isScanned &&
                p.ocrStatus !== "done" &&
                p.ocrStatus !== "low_quality"
            )
          ) {
            get().ensureOcrScheduler(
              bookId,
              (updated.lastRead?.pageIndex ?? 0) + 1
            );
          }

          get().showToast(
            t(get().settings.uiLanguage, "relinkSuccessSingle", {
              title: updated.title,
            }),
            "success"
          );
          return true;
        }

        const picked = await pickSingleBookFileNative();
        if (picked.cancelled || !picked.file) {
          return false;
        }
        const chosen = picked.file;
        const fpRes = await computeUriFingerprintNative(chosen.uri).catch(
          () => null
        );
        const match = await findRelinkMatch(
          target,
          [
            {
              uri: chosen.uri,
              name: chosen.name,
              size: fpRes?.size || chosen.size,
              lastModified: chosen.lastModified,
              fingerprint: fpRes?.fingerprint,
            },
          ]
        );

        if (
          !match &&
          target.fileSizeBytes &&
          fpRes?.size &&
          Math.abs(target.fileSizeBytes - fpRes.size) > 4096
        ) {
          get().showToast(
            t(get().settings.uiLanguage, "relinkMismatchWarning", {
              title: target.title,
            }),
            "error"
          );
          return false;
        }

        await registerBookUriNative(bookId, chosen.uri).catch(() => false);
        const status = await checkExternalUriStatusNative(chosen.uri).catch(
          () => null
        );

        const healedPages = target.pages.map((p) =>
          p.isScanned && p.ocrStatus === "error"
            ? { ...p, ocrStatus: "pending" as const }
            : p
        );

        const updated: Book = {
          ...target,
          pages: healedPages,
          sourceUri: chosen.uri,
          sourceUriPersisted: status ? status.persisted : chosen.persisted ?? true,
          sourceUriAccess: status?.persisted === false ? "temporary" : "persisted",
          lastModified: chosen.lastModified || target.lastModified,
          fileSizeBytes: fpRes?.size || chosen.size || target.fileSizeBytes,
          fingerprint: fpRes?.fingerprint || match?.fingerprint || target.fingerprint,
          previewStatus: "ready",
          previewError: undefined,
          updatedAt: Date.now(),
        };
        await saveBook(updated);
        const nextBooks = get().books.map((b) => (b.id === bookId ? updated : b));
        set((prev) => ({
          books: nextBooks,
          bookSourceVersions: {
            ...prev.bookSourceVersions,
            [bookId]: (prev.bookSourceVersions[bookId] || 0) + 1,
          },
        }));
        await syncBookMetaToFolder(updated).catch(() => {});
        await syncLibraryManifestToFolder(nextBooks, get().settings).catch(
          () => {}
        );

        const existingSched = ocrSchedulers.get(bookId);
        if (existingSched) {
          existingSched.resetPdfSource(updated);
        } else if (
          updated.sourceType === "pdf" &&
          get().settings.autoOcr &&
          updated.pages.some(
            (p) =>
              p.isScanned &&
              p.ocrStatus !== "done" &&
              p.ocrStatus !== "low_quality"
          )
        ) {
          get().ensureOcrScheduler(
            bookId,
            (updated.lastRead?.pageIndex ?? 0) + 1
          );
        }

        get().showToast(
          t(get().settings.uiLanguage, "relinkSuccessSingle", {
            title: updated.title,
          }),
          "success"
        );
        return true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Could not relink file.";
        get().logImportError({
          bookId,
          title: target.title,
          step: "relink_file",
          message: msg,
        });
        get().showToast(msg, "error");
        return false;
      }
    },

    retryBookPreview: async (bookId) => {
      const target = get().books.find((b) => b.id === bookId);
      if (!target) return false;
      if (target.sourceUri) {
        await registerBookUriNative(bookId, target.sourceUri).catch(() => false);
      }
      const managedPdf = await openPdfForBook(
        target,
        target.originalExt || "pdf"
      ).catch(() => null);
      if (!managedPdf) {
        const msg = "Could not reopen PDF for preview. Check file link or relink.";
        get().logImportError({
          bookId,
          title: target.title,
          step: "retry_preview",
          message: msg,
        });
        await get().updateBook({
          ...target,
          previewStatus: "error",
          previewError: msg,
          updatedAt: Date.now(),
        });
        return false;
      }
      try {
        const p1 = await managedPdf.pdf.getPage(1);
        try {
          const thumb = await renderPdfPageToDataUrl(p1, 900);
          await get().updateBook({
            ...target,
            coverDataUrl: thumb || target.coverDataUrl,
            previewStatus: "ready",
            previewError: undefined,
            updatedAt: Date.now(),
          });
          set((prev) => ({
            bookSourceVersions: {
              ...prev.bookSourceVersions,
              [bookId]: (prev.bookSourceVersions[bookId] || 0) + 1,
            },
          }));
          return true;
        } finally {
          p1.cleanup();
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Page 1 render failed.";
        get().logImportError({
          bookId,
          title: target.title,
          step: "retry_preview",
          message: msg,
        });
        await get().updateBook({
          ...target,
          previewStatus: "error",
          previewError: msg,
          updatedAt: Date.now(),
        });
        return false;
      } finally {
        await managedPdf.destroy().catch(() => {});
      }
    },

    clearAppCacheAction: async () => {
      await clearAppCache();
      get().showToast(
        t(get().settings.uiLanguage, "cacheClearedToast"),
        "success"
      );
    },

    handleIncomingFile: async (file, password, skipDuplicateCheck = false) => {
      set({ addSheetOpen: false });

      if (!skipDuplicateCheck && !password) {
        const pendingIds = new Set(
          loadPendingDeletesLocal().flatMap((b) => b.bookIds)
        );
        const dup = get().books.find(
          (b) =>
            !b.isSample &&
            !pendingIds.has(b.id) &&
            b.fileSizeBytes === file.size &&
            b.originalFileName === file.name
        );
        if (dup) {
          set({
            duplicatePrompt: { file, existingBook: dup, password },
          });
          return;
        }
      }

      if (isImageFile(file) && !password) {
        try {
          const previewDataUrl = await fileToPreviewDataUrl(file, 2200);
          const baseTitle =
            file.name
              .replace(/\.[^.]+$/, "")
              .replace(/[_-]+/g, " ")
              .trim() || "Scanned Page";
          set({
            cropPrompt: { imageDataUrl: previewDataUrl, title: baseTitle },
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : "Could not open image.";
          get().logImportError({
            title: file.name,
            step: "image_preview",
            message: msg,
          });
          get().showToast(msg, "error");
        }
        return;
      }

      set({
        extractionProgress: {
          stage: "Opening Page 1",
          currentPage: 1,
          totalPages: 1,
          detail: file.name,
        },
      });
      try {
        const newBook = await createInstantBookFromFile(file, { password });
        registerSessionFileBlob(newBook.id, file);
        await saveBook(newBook);
        const nextBooks = [newBook, ...get().books];
        set({
          passwordPrompt: null,
          books: nextBooks,
          subScreen: { type: "reader", bookId: newBook.id, pageNumber: 1 },
          subScreenStack: [],
        });
        get().goToReaderPage(newBook.id, 1);
        runPostImportBackgroundTasks(newBook, { sessionFile: file });
      } catch (err) {
        if (err instanceof PdfPasswordRequiredError) {
          set({
            passwordPrompt: {
              file,
              incorrectPassword: err.incorrectPassword,
            },
          });
          return;
        }
        const msg = err instanceof Error ? err.message : "Could not open file.";
        get().logImportError({
          title: file.name,
          step: "file_import",
          message: msg,
        });
        get().showToast(msg, "error");
      } finally {
        set({ extractionProgress: null });
      }
    },

    handleIncomingContentUri: async (
      payload,
      password,
      skipDuplicateCheck = false
    ) => {
      set({ addSheetOpen: false });
      if (!skipDuplicateCheck && !password) {
        const pendingIds = new Set(
          loadPendingDeletesLocal().flatMap((b) => b.bookIds)
        );
        const dup = get().books.find(
          (b) =>
            !b.isSample &&
            !pendingIds.has(b.id) &&
            (b.sourceUri === payload.contentUri ||
              (payload.size &&
                payload.size > 0 &&
                b.fileSizeBytes === payload.size &&
                b.originalFileName === payload.name))
        );
        if (dup) {
          set({
            duplicatePrompt: {
              contentUri: payload,
              existingBook: dup,
              password,
            },
          });
          return;
        }
      }

      set({
        extractionProgress: {
          stage: "Opening Page 1",
          currentPage: 1,
          totalPages: 1,
          detail: payload.name,
        },
      });
      try {
        const newBook = await createInstantBookFromNativeUri(
          {
            uri: payload.contentUri,
            name: payload.name,
            mimeType: payload.mimeType,
            size: payload.size,
            lastModified: payload.lastModified,
            persisted: payload.persisted,
          },
          { password }
        );
        await saveBook(newBook);
        const nextBooks = [newBook, ...get().books];
        set({
          passwordPrompt: null,
          books: nextBooks,
          subScreen: { type: "reader", bookId: newBook.id, pageNumber: 1 },
          subScreenStack: [],
        });
        get().goToReaderPage(newBook.id, 1);
        runPostImportBackgroundTasks(newBook);
      } catch (err) {
        if (err instanceof PdfPasswordRequiredError) {
          set({
            passwordPrompt: {
              contentUri: payload,
              incorrectPassword: err.incorrectPassword,
            },
          });
          return;
        }
        const msg =
          err instanceof Error ? err.message : "Could not open shared file.";
        get().logImportError({
          title: payload.name,
          step: "content_uri_import",
          message: msg,
        });
        get().showToast(msg, "error");
      } finally {
        set({ extractionProgress: null });
      }
    },

    resolveDuplicateImport: async (action) => {
      const prompt = get().duplicatePrompt;
      if (!prompt) return;
      set({ duplicatePrompt: null });
      if (action === "open") {
        get().openBookInReader(prompt.existingBook.id);
        return;
      }
      if (prompt.file) {
        await get().handleIncomingFile(prompt.file, prompt.password, true);
      } else if (prompt.contentUri) {
        await get().handleIncomingContentUri(
          prompt.contentUri,
          prompt.password,
          true
        );
      }
    },

    cancelDuplicatePrompt: () => set({ duplicatePrompt: null }),

    confirmCroppedImage: async (croppedDataUrl) => {
      const targetTitle = get().cropPrompt?.title || "Scanned Page";
      const now = Date.now();
      const bookId = `book-${now}-${Math.random().toString(36).slice(2, 7)}`;
      await putPersistedPageImageDataUrl(bookId, 1, croppedDataUrl, "orig").catch(() => false);
      const instantBook: Book = {
        id: bookId,
        title: targetTitle,
        sourceType: "image",
        primaryLanguage: "mixed",
        createdAt: now,
        updatedAt: now,
        pages: [
          {
            pageNumber: 1,
            text: "",
            isScanned: true,
            ocrStatus: "pending",
          },
        ],
        rawText: "",
        hasStoredPdfBlob: false,
        coverDataUrl: croppedDataUrl,
        previewStatus: "ready",
        backgroundStatus: "idle",
        fileSizeBytes: croppedDataUrl.length,
        originalExt: "jpg",
        lastRead: {
          pageIndex: 0,
          sentenceIndex: 0,
          wordIndexInSentence: 0,
          progressPct: 0,
          updatedAt: now,
        },
      };

      await saveBook(instantBook);
      const nextBooks = [instantBook, ...get().books];
      set({
        cropPrompt: null,
        books: nextBooks,
        subScreen: { type: "reader", bookId, pageNumber: 1 },
        subScreenStack: [],
      });
      get().goToReaderPage(bookId, 1);

      // Run fingerprinting, persistent folder sync, and OCR in background after preview is shown
      void (async () => {
        const hash = await computeContentHash(croppedDataUrl).catch(() => undefined);
        const enriched = hash ? { ...instantBook, contentHash: hash } : instantBook;
        if (hash) await get().updateBook(enriched);
        if (hasPersistentStorageDriver()) {
          await syncFullBookToFolder(enriched).catch(() => {});
          await syncLibraryManifestToFolder(get().books, get().settings).catch(
            () => {}
          );
        }
        if (get().settings.autoOcr) {
          await get().retryPageOcr(bookId, 1, { cropImageDataUrl: croppedDataUrl });
        }
      })();
    },

    cancelCropPrompt: () => set({ cropPrompt: null }),
    cancelPasswordPrompt: () => set({ passwordPrompt: null }),

    createTextBookAndOpen: async (title, text, author) => {
      const newBook = createBookFromText(title, text, author);
      newBook.contentHash = await computeContentHash(text);
      newBook.fileSizeBytes = new Blob([text]).size;
      newBook.originalExt = "txt";
      if (hasPersistentStorageDriver()) {
        await syncFullBookToFolder(newBook, {
          sourceFile: new Blob([text], { type: "text/plain;charset=utf-8" }),
        })
          .then((synced) => {
            if (synced) newBook.hasFolderOriginal = true;
          })
          .catch(() => {});
      }
      await saveBook(newBook);
      const nextBooks = [newBook, ...get().books];
      set({
        books: nextBooks,
        addSheetOpen: false,
        subScreen: { type: "reader", bookId: newBook.id, pageNumber: 1 },
        subScreenStack: [],
      });
      if (hasPersistentStorageDriver()) {
        await syncLibraryManifestToFolder(nextBooks, get().settings).catch(
          () => {}
        );
      }
      get().goToReaderPage(newBook.id, 1);
    },

    openBookInReader: (bookId, pageNumber) => {
      const initialBook = get().books.find((b) => b.id === bookId);
      if (!initialBook) return;
      let book = initialBook;

      // Auto-heal previously imported PDFs whose stored text layer was corrupted
      // by broken /ToUnicode CMaps or duplicated /ActualText chunks.
      if (book.sourceType === "pdf") {
        let healedAny = false;
        const healedPages = book.pages.map((p) => {
          if (!p.userEdited && !p.isScanned && hasCorruptedPdfText(p.text)) {
            healedAny = true;
            return {
              ...p,
              text: "",
              isScanned: true,
              ocrStatus: "pending" as const,
              ocrWordBoxes: undefined,
            };
          }
          return p;
        });
        if (healedAny) {
          const nextPrimaryLanguage: LanguageCode =
            book.primaryLanguage === "ur" ||
            book.primaryLanguage === "ar" ||
            book.primaryLanguage === "mixed"
              ? book.primaryLanguage
              : "mixed";
          const cleanSample = healedPages
            .filter((p) => p.text?.trim())
            .slice(0, 5)
            .map((p) => p.text)
            .join("\n\n");
          book = {
            ...book,
            pages: healedPages,
            rawText: cleanSample.slice(0, 1200),
            primaryLanguage: nextPrimaryLanguage,
            updatedAt: Date.now(),
          };
          set((prev) => ({
            books: prev.books.map((b) => (b.id === bookId ? book : b)),
          }));
          void saveBook(book).catch(() => {});
          if (hasPersistentStorageDriver()) {
            void syncBookMetaToFolder(book).catch(() => {});
          }
        }
      }

      if (book.sourceUri && book.sourceUriAccess !== "missing") {
        void registerBookUriNative(book.id, book.sourceUri).catch(() => {});
      }
      const targetPage = Math.max(
        1,
        Math.min(
          pageNumber ?? (book.lastRead?.pageIndex ?? 0) + 1,
          book.pages.length
        )
      );
      set({
        subScreen: { type: "reader", bookId, pageNumber: targetPage },
        subScreenStack: [],
      });
      get().goToReaderPage(bookId, targetPage, {
        sentenceIndex:
          pageNumber !== undefined &&
          pageNumber !== (book.lastRead?.pageIndex ?? 0) + 1
            ? 0
            : book.lastRead?.sentenceIndex ?? 0,
      });
      if (
        get().settings.autoOcr &&
        book.pages.some((p) => p.isScanned && p.ocrStatus !== "done")
      ) {
        get().ensureOcrScheduler(bookId, targetPage);
      }
    },

    markPdfPageCorruptedForOcr: (bookId, pageNumber) => {
      const book = get().books.find((b) => b.id === bookId);
      if (!book || book.sourceType !== "pdf") return;
      const page = book.pages.find((p) => p.pageNumber === pageNumber);
      if (!page || page.userEdited || page.isScanned) return;

      const updatedPage: BookPage = {
        ...page,
        text: "",
        isScanned: true,
        ocrStatus: "pending",
        ocrWordBoxes: undefined,
      };
      const updatedPages = book.pages.map((p) =>
        p.pageNumber === pageNumber ? updatedPage : p
      );
      const nextPrimaryLanguage: LanguageCode =
        book.primaryLanguage === "ur" ||
        book.primaryLanguage === "ar" ||
        book.primaryLanguage === "mixed"
          ? book.primaryLanguage
          : "mixed";
      const cleanSample = updatedPages
        .filter((p) => p.text?.trim())
        .slice(0, 5)
        .map((p) => p.text)
        .join("\n\n");
      const updatedBook: Book = {
        ...book,
        pages: updatedPages,
        rawText: cleanSample.slice(0, 1200),
        primaryLanguage: nextPrimaryLanguage,
        updatedAt: Date.now(),
      };

      set((prev) => {
        const isActivePage =
          prev.playback.activeBookId === bookId &&
          prev.playback.pageNumber === pageNumber;
        if (isActivePage) {
          ttsController?.pause();
          ttsController?.setSentences([], false);
        }
        return {
          books: prev.books.map((b) => (b.id === bookId ? updatedBook : b)),
          playback: isActivePage
            ? { ...prev.playback, sentences: [] }
            : prev.playback,
        };
      });

      void saveBook(updatedBook).catch(() => {});
      if (hasPersistentStorageDriver()) {
        void syncBookMetaToFolder(updatedBook).catch(() => {});
      }
      if (get().settings.autoOcr) {
        get().ensureOcrScheduler(bookId, pageNumber);
      }
    },

    goToReaderPage: (bookId, pageNumber, options) => {
      const st = get();
      const book = st.books.find((b) => b.id === bookId);
      if (!book) return;
      const bounded = Math.max(1, Math.min(pageNumber, book.pages.length));
      const pgObj = book.pages.find((p) => p.pageNumber === bounded);
      const isLowQualityBlocked =
        pgObj?.ocrStatus === "low_quality" && !pgObj.userEdited;

      const sentences = isLowQualityBlocked
        ? []
        : buildSentencesForPage(
            book,
            bounded,
            st.settings.stripDiacriticsForSpeech
          );
      const ctrl = getOrCreateTtsController();
      const targetSentence = Math.max(
        0,
        Math.min(options?.sentenceIndex ?? 0, Math.max(0, sentences.length - 1))
      );

      const switchingBookOrPage =
        st.playback.activeBookId !== bookId ||
        st.playback.pageNumber !== bounded;

      if (switchingBookOrPage && !options?.autoPlay) {
        ctrl.pause();
      }
      ctrl.setSentences(sentences, false);
      if (!options?.autoPlay) {
        ctrl.setCursorSilently(targetSentence, -1);
      }

      const isWaitingOcrForAutoPlay =
        Boolean(options?.autoPlay) &&
        !isLowQualityBlocked &&
        sentences.length === 0 &&
        Boolean(pgObj?.isScanned) &&
        (pgObj?.ocrStatus === "pending" || pgObj?.ocrStatus === "processing");

      set((prev) => ({
        playback: {
          ...prev.playback,
          activeBookId: bookId,
          pageNumber: bounded,
          sentences,
        },
        pendingTtsRequest: isWaitingOcrForAutoPlay
          ? {
              bookId,
              pageNumber: bounded,
              sentenceIndex: options?.sentenceIndex ?? 0,
              wordIndex: 0,
            }
          : null,
        subScreen:
          prev.subScreen?.type === "reader" && prev.subScreen.bookId === bookId
            ? { ...prev.subScreen, pageNumber: bounded }
            : prev.subScreen,
      }));

      // Unconditionally notify OCR scheduler of the active reading page so it preempts & prioritizes immediately
      const existingSched = ocrSchedulers.get(bookId);
      if (existingSched) {
        existingSched.prioritizePage(bounded);
      } else if (
        book.sourceType === "pdf" &&
        (st.settings.autoOcr || isWaitingOcrForAutoPlay) &&
        book.pages.some(
          (p) => p.isScanned && p.ocrStatus !== "done" && p.ocrStatus !== "low_quality"
        )
      ) {
        const sched = st.ensureOcrScheduler(bookId, bounded);
        sched?.prioritizePage(bounded);
      }

      if (options?.autoPlay && isLowQualityBlocked) {
        get().showToast(
          t(st.settings.uiLanguage, "ocrTtsBlockedLowQuality"),
          "error"
        );
      } else if (isWaitingOcrForAutoPlay) {
        get().showToast(
          t(st.settings.uiLanguage, "readingPageProgress", { page: String(bounded) }),
          "info"
        );
      } else if (options?.autoPlay && sentences.length > 0) {
        set((prev) => ({
          playback: { ...prev.playback, hasActiveSession: true },
        }));
        ctrl.playFrom(targetSentence, 0);
      } else {
        persistProgressForPlayback(get(), true);
      }
    },

    togglePlayPause: () => {
      const st = get();
      let { activeBookId, pageNumber, sentences } = st.playback;
      if (!activeBookId) {
        const recent = st.books[0];
        if (!recent) return;
        activeBookId = recent.id;
        pageNumber = (recent.lastRead?.pageIndex ?? 0) + 1;
        sentences = buildSentencesForPage(
          recent,
          pageNumber,
          st.settings.stripDiacriticsForSpeech
        );
        const ctrl = getOrCreateTtsController();
        ctrl.setSentences(sentences, false);
        ctrl.setCursorSilently(recent.lastRead?.sentenceIndex ?? 0, -1);
        set((prev) => ({
          playback: {
            ...prev.playback,
            activeBookId,
            pageNumber,
            sentences,
            hasActiveSession: true,
          },
        }));
      }

      const currentBook = st.books.find((b) => b.id === activeBookId);
      const currentPage = currentBook?.pages.find(
        (p) => p.pageNumber === pageNumber
      );
      if (
        !st.playback.ttsState.isPlaying &&
        currentPage?.ocrStatus === "low_quality" &&
        !currentPage.userEdited
      ) {
        get().showToast(
          t(st.settings.uiLanguage, "ocrTtsBlockedLowQuality"),
          "error"
        );
        return;
      }

      const ctrl = getOrCreateTtsController();
      if (sentences.length === 0 && currentBook) {
        const rebuilt = buildSentencesForPage(
          currentBook,
          pageNumber,
          st.settings.stripDiacriticsForSpeech
        );
        if (rebuilt.length > 0) {
          sentences = rebuilt;
          ctrl.setSentences(rebuilt, false);
          set((prev) => ({
            playback: { ...prev.playback, sentences: rebuilt },
          }));
        } else if (
          currentPage?.isScanned &&
          (currentPage.ocrStatus === "pending" || currentPage.ocrStatus === "processing")
        ) {
          set({
            pendingTtsRequest: {
              bookId: activeBookId,
              pageNumber,
              sentenceIndex: 0,
              wordIndex: 0,
            },
          });
          const sched =
            ocrSchedulers.get(activeBookId) ||
            st.ensureOcrScheduler(activeBookId, pageNumber);
          sched?.prioritizePage(pageNumber);
          get().showToast(
            t(st.settings.uiLanguage, "ttsWaitingForOcr"),
            "info"
          );
          return;
        }
      }
      set((prev) => ({
        pendingTtsRequest: null,
        playback: { ...prev.playback, hasActiveSession: true },
      }));
      ctrl.togglePlayPause();
    },

    playSentenceAt: (bookId, pageNumber, sentenceIndex, wordIndex = 0) => {
      const st = get();
      const book = st.books.find((b) => b.id === bookId);
      if (!book) return;
      const targetPage = book.pages.find((p) => p.pageNumber === pageNumber);
      if (targetPage?.ocrStatus === "low_quality" && !targetPage.userEdited) {
        get().showToast(
          t(st.settings.uiLanguage, "ocrTtsBlockedLowQuality"),
          "error"
        );
        return;
      }
      const sentences = buildSentencesForPage(
        book,
        pageNumber,
        st.settings.stripDiacriticsForSpeech
      );
      if (sentences.length === 0) {
        if (
          targetPage?.isScanned &&
          (targetPage.ocrStatus === "pending" || targetPage.ocrStatus === "processing")
        ) {
          set({
            pendingTtsRequest: {
              bookId,
              pageNumber,
              sentenceIndex,
              wordIndex,
            },
          });
          const sched =
            ocrSchedulers.get(bookId) ||
            st.ensureOcrScheduler(bookId, pageNumber);
          sched?.prioritizePage(pageNumber);
          get().showToast(
            t(st.settings.uiLanguage, "ttsWaitingForOcr"),
            "info"
          );
        }
        return;
      }
      const ctrl = getOrCreateTtsController();
      ctrl.setSentences(sentences, false);
      set((prev) => ({
        pendingTtsRequest: null,
        playback: {
          ...prev.playback,
          activeBookId: bookId,
          pageNumber,
          sentences,
          hasActiveSession: true,
        },
      }));
      ctrl.playFrom(sentenceIndex, wordIndex);
    },

    nextSentence: () => {
      getOrCreateTtsController().nextSentence();
    },

    prevSentence: () => {
      getOrCreateTtsController().prevSentence();
    },

    stopPlayback: () => {
      persistProgressForPlayback(get(), true);
      if (ttsController) ttsController.stop();
      clearNativeMediaNotification();
      if (sleepTimerInterval) {
        window.clearInterval(sleepTimerInterval);
        sleepTimerInterval = null;
      }
      set((prev) => ({
        pendingTtsRequest: null,
        playback: {
          ...prev.playback,
          hasActiveSession: false,
          sleepTimerMode: "off",
          sleepTimerEndsAt: null,
        },
      }));
    },

    setSleepTimer: (mode) => {
      if (sleepTimerInterval) {
        window.clearInterval(sleepTimerInterval);
        sleepTimerInterval = null;
      }
      if (mode === "15" || mode === "30" || mode === "60") {
        const ms = Number(mode) * 60_000;
        const endsAt = Date.now() + ms;
        set((prev) => ({
          playback: {
            ...prev.playback,
            sleepTimerMode: mode,
            sleepTimerEndsAt: endsAt,
          },
        }));
        sleepTimerInterval = window.setInterval(() => {
          const current = get().playback.sleepTimerEndsAt;
          if (current && Date.now() >= current) {
            ttsController?.pause();
            if (sleepTimerInterval) {
              window.clearInterval(sleepTimerInterval);
              sleepTimerInterval = null;
            }
            set((prev) => ({
              playback: {
                ...prev.playback,
                sleepTimerMode: "off",
                sleepTimerEndsAt: null,
              },
            }));
          }
        }, 1000);
        return;
      }
      set((prev) => ({
        playback: {
          ...prev.playback,
          sleepTimerMode: mode,
          sleepTimerEndsAt: null,
        },
      }));
    },

    // ---------- Add-on B: Reliable Confirmation + 8s Undo + Transactional Delete ----------
    requestDeleteBooks: async (ids) => {
      const idSet = new Set(ids);
      const targets = get().books.filter((b) => idSet.has(b.id));
      if (targets.length === 0) return;

      let totalBytes = 0;
      for (const b of targets) {
        const size =
          b.fileSizeBytes ||
          b.pages.reduce((s, p) => s + (p.text?.length || 0) * 2, 0) +
            (b.coverDataUrl?.length || 0);
        totalBytes += size;
      }

      set({ deletePrompt: { books: targets, totalBytes } });
    },

    cancelDeletePrompt: () => set({ deletePrompt: null }),

    confirmDeleteBooks: async () => {
      const prompt = get().deletePrompt;
      if (!prompt || prompt.books.length === 0) return;

      const snapshots = prompt.books;
      const bookIds = snapshots.map((b) => b.id);
      const idSet = new Set(bookIds);
      const now = Date.now();
      const batchId = `del-${now}-${Math.random().toString(36).slice(2, 6)}`;

      set({ deletePrompt: null });

      // Pre-delete runtime cleanup: stop TTS, clear notification, cancel OCR queue, close reader/modals
      cleanupBookRuntimeAndSubscreens(bookIds);

      // Optimistic removal from UI list — ALWAYS appOnly (never deletes original files)
      const nextBooks = get().books.filter((b) => !idSet.has(b.id));
      const batch: PendingDeleteBatch = {
        batchId,
        bookIds,
        mode: "appOnly",
        createdAt: now,
        expiresAt: now + UNDO_WINDOW_MS,
        snapshots,
      };
      pendingDeleteBatchesMap.set(batchId, batch);

      const nextPending = [...loadPendingDeletesLocal(), batch];
      savePendingDeletesLocal(nextPending);

      set({
        books: nextBooks,
        undoDeleteToast: {
          batchId,
          titles: snapshots.map((b) => b.title),
          count: snapshots.length,
          expiresAt: batch.expiresAt,
        },
      });

      await syncLibraryManifestToFolder(
        nextBooks,
        get().settings,
        nextPending
      ).catch(() => {});

      if (typeof window !== "undefined") {
        const tId = window.setTimeout(() => {
          void commitPendingDeleteBatch(batch);
        }, UNDO_WINDOW_MS);
        pendingDeleteTimers.set(batchId, tId);
      } else {
        await commitPendingDeleteBatch(batch);
      }
    },

    undoPendingDelete: async (batchId) => {
      const timerId = pendingDeleteTimers.get(batchId);
      if (timerId !== undefined && typeof window !== "undefined") {
        window.clearTimeout(timerId);
      }
      pendingDeleteTimers.delete(batchId);

      const batch =
        pendingDeleteBatchesMap.get(batchId) ||
        loadPendingDeletesLocal().find((b) => b.batchId === batchId);
      pendingDeleteBatchesMap.delete(batchId);

      const nextPending = loadPendingDeletesLocal().filter(
        (b) => b.batchId !== batchId
      );
      savePendingDeletesLocal(nextPending);

      if (!batch) {
        set({ undoDeleteToast: null });
        return;
      }

      const existingIds = new Set(get().books.map((b) => b.id));
      const restored = [
        ...batch.snapshots.filter((s) => !existingIds.has(s.id)),
        ...get().books,
      ].sort((a, b) => b.updatedAt - a.updatedAt);

      set({
        books: restored,
        undoDeleteToast: null,
      });

      await syncLibraryManifestToFolder(
        restored,
        get().settings,
        nextPending
      ).catch(() => {});
    },

    retryFailedCleanup: async (bookId) => {
      const failItem = get().failedCleanups.find((f) => f.bookId === bookId);
      if (!failItem) return;
      const snap: Book = failedSnapshotMap.get(bookId) || {
        id: failItem.bookId,
        title: failItem.title,
        sourceType: "pdf",
        primaryLanguage: "mixed",
        createdAt: Date.now(),
        updatedAt: Date.now(),
        pages: [],
        rawText: "",
        lastRead: { sentenceIndex: 0, wordIndexInSentence: 0, progressPct: 0, updatedAt: 0 },
      };

      const retryRes = await executeTransactionalBookDelete(
        snap,
        failItem.mode,
        buildDeleteDeps()
      );
      if (retryRes) {
        set((prev) => ({
          failedCleanups: prev.failedCleanups.map((f) =>
            f.bookId === bookId ? retryRes : f
          ),
        }));
      } else {
        failedSnapshotMap.delete(bookId);
        set((prev) => ({
          failedCleanups: prev.failedCleanups.filter(
            (f) => f.bookId !== bookId
          ),
        }));
      }
    },

    dismissFailedCleanup: (bookId) => {
      failedSnapshotMap.delete(bookId);
      set((prev) => ({
        failedCleanups: prev.failedCleanups.filter((f) => f.bookId !== bookId),
      }));
    },

    deleteBooksByIds: async (ids) => {
      const idSet = new Set(ids);
      const targets = get().books.filter((b) => idSet.has(b.id));
      if (targets.length === 0) return;

      for (const id of ids) unregisterSessionFileBlob(id);
      cleanupBookRuntimeAndSubscreens(ids);
      set((prev) => ({
        books: prev.books.filter((b) => !idSet.has(b.id)),
      }));

      const deps = buildDeleteDeps();
      const failures: DeleteFailureDetail[] = [];
      for (const snap of targets) {
        const fail = await executeTransactionalBookDelete(snap, "appOnly", deps);
        if (fail) {
          failedSnapshotMap.set(snap.id, snap);
          failures.push(fail);
        }
      }
      if (failures.length > 0) {
        set((prev) => ({
          failedCleanups: [...prev.failedCleanups, ...failures],
        }));
      }
    },

    toggleBookFinished: async (bookId, finished) => {
      const target = get().books.find((b) => b.id === bookId);
      if (!target) return;
      const nextFinished =
        finished !== undefined ? finished : !Boolean(target.isFinished);
      const now = Date.now();
      const updated: Book = {
        ...target,
        isFinished: nextFinished,
        finishedAt: nextFinished ? target.finishedAt || now : undefined,
        lastRead: {
          ...target.lastRead,
          progressPct: nextFinished ? 100 : target.lastRead.progressPct,
          updatedAt: now,
        },
        updatedAt: now,
      };
      await saveBook(updated);
      const nextBooks = get().books.map((b) => (b.id === bookId ? updated : b));
      set({ books: nextBooks });

      if (hasPersistentStorageDriver()) {
        await Promise.all([
          syncBookMetaToFolder(updated),
          syncBookProgressToFolder(
            bookId,
            updated.lastRead,
            get().settings,
            nextFinished
          ),
          syncLibraryManifestToFolder(nextBooks, get().settings),
        ]).catch(() => {});
      }
    },

    updateBook: async (updated) => {
      await saveBook(updated);
      const nextBooks = get().books.map((b) =>
        b.id === updated.id ? updated : b
      );
      set({ books: nextBooks });
      if (hasPersistentStorageDriver()) {
        await Promise.all([
          syncBookMetaToFolder(updated),
          syncBookAnnotationsToFolder(updated),
          syncLibraryManifestToFolder(nextBooks, get().settings),
        ]).catch(() => {});
      }
    },

    updatePageText: async (bookId, pageNumber, nextText) => {
      const book = get().books.find((b) => b.id === bookId);
      if (!book) return;
      const page = book.pages.find((p) => p.pageNumber === pageNumber);
      if (!page) return;

      const trimmed = nextText.trim();
      if (trimmed && page.text !== trimmed) {
        const cachedCropUrl =
          (await getPersistedPageImageDataUrl(bookId, pageNumber, "orig").catch(
            () => null
          )) || undefined;
        learnFromPageEditDiff(page.text || "", trimmed, {
          bookId,
          pageNumber,
          imageCropDataUrl: cachedCropUrl,
          language: book.primaryLanguage,
          engine: page.ocrEngine,
        });
      }

      const updatedPage: BookPage = {
        ...page,
        text: trimmed,
        ocrStatus: "done",
        userEdited: true,
        ocrVersion: (page.ocrVersion || 1) + 1,
      };
      const updatedPages = book.pages.map((p) =>
        p.pageNumber === pageNumber ? updatedPage : p
      );
      const sample = updatedPages
        .filter((p) => p.text)
        .slice(0, 5)
        .map((p) => p.text)
        .join("\n\n");
      const updatedBook: Book = {
        ...book,
        pages: updatedPages,
        rawText: sample.slice(0, 1200),
        primaryLanguage: sample.trim()
          ? detectLanguage(sample, book.primaryLanguage)
          : book.primaryLanguage,
        updatedAt: Date.now(),
      };

      await saveBook(updatedBook);
      const nextBooks = get().books.map((b) =>
        b.id === bookId ? updatedBook : b
      );
      set({ books: nextBooks });

      // Refresh sentences if reader/playback is currently on this page
      const pb = get().playback;
      if (pb.activeBookId === bookId && pb.pageNumber === pageNumber) {
        const rebuilt = buildSentencesForPage(
          updatedBook,
          pageNumber,
          get().settings.stripDiacriticsForSpeech
        );
        ttsController?.setSentences(rebuilt, false);
        set((prev) => ({
          playback: { ...prev.playback, sentences: rebuilt },
        }));
      }

      if (hasPersistentStorageDriver()) {
        await Promise.all([
          syncBookPageOcrToFolder(
            bookId,
            updatedPage,
            updatedBook.primaryLanguage
          ),
          syncBookMetaToFolder(updatedBook),
          syncLibraryManifestToFolder(nextBooks, get().settings),
        ]).catch(() => {});
      }
    },

    syncPronunciationDictionaryToFolder: async () => {
      if (!hasPersistentStorageDriver()) return;
      const books = get().books;
      await syncLibraryManifestToFolder(books, get().settings).catch(() => {});
      await Promise.all(
        books.slice(0, 25).map((b) => syncBookAnnotationsToFolder(b))
      ).catch(() => {});
    },

    togglePageBookmark: async (bookId, pageNumber) => {
      const book = get().books.find((b) => b.id === bookId);
      if (!book) return false;
      const existingNums = new Set(book.bookmarks || []);
      const items = [...(book.bookmarkItems || [])];
      let added = false;
      if (existingNums.has(pageNumber)) {
        existingNums.delete(pageNumber);
        const filtered = items.filter((it) => it.pageNumber !== pageNumber);
        const updated: Book = {
          ...book,
          bookmarks: Array.from(existingNums).sort((a, b) => a - b),
          bookmarkItems: filtered,
          updatedAt: Date.now(),
        };
        await get().updateBook(updated);
      } else {
        added = true;
        existingNums.add(pageNumber);
        const page = book.pages.find((p) => p.pageNumber === pageNumber);
        items.push({
          pageNumber,
          excerpt: (page?.text || "").trim().slice(0, 120),
          createdAt: Date.now(),
        });
        const updated: Book = {
          ...book,
          bookmarks: Array.from(existingNums).sort((a, b) => a - b),
          bookmarkItems: items,
          updatedAt: Date.now(),
        };
        await get().updateBook(updated);
      }
      return added;
    },

    addHighlight: async (bookId, highlightInput) => {
      const book = get().books.find((b) => b.id === bookId);
      if (!book) return;
      const next: BookHighlight = {
        id: `hl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        createdAt: Date.now(),
        ...highlightInput,
      };
      const updated: Book = {
        ...book,
        highlights: [next, ...(book.highlights || [])],
        updatedAt: Date.now(),
      };
      await get().updateBook(updated);
    },

    deleteHighlight: async (bookId, highlightId) => {
      const book = get().books.find((b) => b.id === bookId);
      if (!book) return;
      const updated: Book = {
        ...book,
        highlights: (book.highlights || []).filter(
          (h) => h.id !== highlightId
        ),
        updatedAt: Date.now(),
      };
      await get().updateBook(updated);
    },

    addNote: async (bookId, noteInput) => {
      const book = get().books.find((b) => b.id === bookId);
      if (!book) return;
      const now = Date.now();
      const next: BookNote = {
        id: `note-${now}-${Math.random().toString(36).slice(2, 6)}`,
        createdAt: now,
        updatedAt: now,
        ...noteInput,
      };
      const updated: Book = {
        ...book,
        notes: [next, ...(book.notes || [])],
        updatedAt: now,
      };
      await get().updateBook(updated);
    },

    deleteNote: async (bookId, noteId) => {
      const book = get().books.find((b) => b.id === bookId);
      if (!book) return;
      const updated: Book = {
        ...book,
        notes: (book.notes || []).filter((n) => n.id !== noteId),
        updatedAt: Date.now(),
      };
      await get().updateBook(updated);
    },

    ensureOcrScheduler: (bookId, priorityPage) => {
      const book = get().books.find((b) => b.id === bookId);
      if (!book || book.sourceType !== "pdf") return null;
      let sched = ocrSchedulers.get(bookId);
      if (!sched) {
        const settings = get().settings;
        sched = new PdfOcrScheduler(
          book,
          mapOcrSpeed(settings.ocrQuality),
          {
            onPageUpdated: (
              savedPage: BookPage,
              primaryLanguage: LanguageCode
            ) => {
              // Targeted update: mutate ONLY the updated book and ONLY the single page index cleanly
              set((prev) => ({
                books: prev.books.map((b) => {
                  if (b.id !== bookId) return b;
                  const pIdx = b.pages.findIndex(
                    (pg) => pg.pageNumber === savedPage.pageNumber
                  );
                  if (pIdx === -1) return b;
                  const nextPages = [...b.pages];
                  nextPages[pIdx] = savedPage;
                  return {
                    ...b,
                    pages: nextPages,
                    primaryLanguage,
                    updatedAt: Date.now(),
                  };
                }),
              }));

              const cur = get();
              const updatedBook = cur.books.find((b) => b.id === bookId);
              if (updatedBook && hasPersistentStorageDriver()) {
                const nowMs = Date.now();
                if (nowMs - lastManifestSyncAt >= 5000) {
                  lastManifestSyncAt = nowMs;
                  void syncBookMetaToFolder(updatedBook).catch(() => {});
                  void syncLibraryManifestToFolder(
                    cur.books,
                    cur.settings
                  ).catch(() => {});
                } else if (typeof window !== "undefined") {
                  if (manifestSyncTimer !== null) {
                    window.clearTimeout(manifestSyncTimer);
                  }
                  manifestSyncTimer = window.setTimeout(() => {
                    manifestSyncTimer = null;
                    lastManifestSyncAt = Date.now();
                    const latest = get();
                    const latestBook = latest.books.find((b) => b.id === bookId);
                    if (latestBook) {
                      void syncBookMetaToFolder(latestBook).catch(() => {});
                      void syncLibraryManifestToFolder(
                        latest.books,
                        latest.settings
                      ).catch(() => {});
                    }
                  }, 5000);
                }
              }

              // Refresh playback sentences & auto-start TTS if waiting for this page's OCR
              const pendingReq = cur.pendingTtsRequest;
              const isActivePage =
                cur.playback.activeBookId === bookId &&
                cur.playback.pageNumber === savedPage.pageNumber;

              if (updatedBook && isActivePage) {
                const rebuilt =
                  savedPage.ocrStatus === "low_quality" && !savedPage.userEdited
                    ? []
                    : buildSentencesForPage(
                        updatedBook,
                        savedPage.pageNumber,
                        cur.settings.stripDiacriticsForSpeech
                      );

                const shouldAutoPlay =
                  pendingReq &&
                  pendingReq.bookId === bookId &&
                  pendingReq.pageNumber === savedPage.pageNumber;

                if (shouldAutoPlay && savedPage.ocrStatus === "done" && rebuilt.length > 0) {
                  const ctrl = getOrCreateTtsController();
                  ctrl.setSentences(rebuilt, false);
                  set((prev) => ({
                    pendingTtsRequest: null,
                    playback: {
                      ...prev.playback,
                      sentences: rebuilt,
                      hasActiveSession: true,
                    },
                  }));
                  ctrl.playFrom(pendingReq.sentenceIndex, pendingReq.wordIndex);
                } else if (shouldAutoPlay && savedPage.ocrStatus === "low_quality") {
                  set({ pendingTtsRequest: null });
                  get().showToast(
                    t(cur.settings.uiLanguage, "ocrTtsBlockedLowQuality"),
                    "error"
                  );
                } else if (
                  cur.playback.sentences.length === 0 &&
                  rebuilt.length > 0
                ) {
                  ttsController?.setSentences(rebuilt, false);
                  set((prev) => ({
                    playback: { ...prev.playback, sentences: rebuilt },
                  }));
                }
              }
            },
            onPagesUpdated: (
              pages: BookPage[],
              primaryLanguage: LanguageCode
            ) => {
              // Used strictly for batch reset / cancel synchronization
              set((prev) => ({
                books: prev.books.map((b) =>
                  b.id === bookId
                    ? { ...b, pages, primaryLanguage, updatedAt: Date.now() }
                    : b
                ),
              }));
            },
            onStatusChange: (status) => {
              set((prev) => ({
                ocrStatuses: { ...prev.ocrStatuses, [bookId]: status },
              }));
            },
            onError: (_bId, pageNum, msg) => {
              get().logImportError({
                bookId,
                title: `${book.title} (p.${pageNum})`,
                step: "background_ocr",
                message: msg,
              });
            },
          },
          settings.ocrLanguageOverride,
          settings.autoOcr,
          settings.skipWatermarksAndUrls
        );
        ocrSchedulers.set(bookId, sched);
      } else {
        sched.syncBookPages(book.pages, book);
      }
      if (priorityPage) {
        sched.prioritizePage(priorityPage);
      }
      return sched;
    },

    pauseOcr: (bookId) => {
      ocrSchedulers.get(bookId)?.pause();
    },

    resumeOcr: (bookId) => {
      const sched =
        ocrSchedulers.get(bookId) || get().ensureOcrScheduler(bookId);
      sched?.resume();
    },

    cancelOcr: (bookId) => {
      ocrSchedulers.get(bookId)?.cancel();
    },

    ocrAllPagesNow: (bookId) => {
      const sched = get().ensureOcrScheduler(bookId);
      sched?.startAllPendingNow();
    },

    retryPageOcr: async (bookId, pageNumber, options) => {
      const st = get();
      const book = st.books.find((b) => b.id === bookId);
      if (!book) return;
      const page = book.pages.find((p) => p.pageNumber === pageNumber);
      if (!page) return;

      const cachedImgUrl =
        options?.cropImageDataUrl ||
        (await getPersistedPageImageDataUrl(bookId, pageNumber, "orig").catch(
          () => undefined
        ));

      const shouldRunDirect =
        (book.sourceType === "image" && Boolean(cachedImgUrl || book.coverDataUrl)) ||
        Boolean(options?.cropImageDataUrl) ||
        Boolean(options?.engine);

      if (shouldRunDirect) {
        let imgUrl = cachedImgUrl || (book.sourceType === "image" ? book.coverDataUrl : undefined);
        if (!imgUrl && book.sourceType === "pdf") {
          const sched = ocrSchedulers.get(bookId);
          if (sched) {
            imgUrl = (await sched.renderPagePreview(pageNumber)) || undefined;
          }
          if (!imgUrl) {
            const loaded = await openPdfForBook(
              book,
              book.originalExt || "pdf"
            ).catch(() => null);
            if (loaded) {
              try {
                const pdfPage = await loaded.pdf.getPage(pageNumber);
                try {
                  imgUrl = await renderPdfPageToDataUrl(pdfPage, 2200);
                } finally {
                  pdfPage.cleanup();
                }
              } finally {
                await loaded.destroy().catch(() => {});
              }
            }
          }
        }

        if (imgUrl) {
          const processingPages = book.pages.map((p) =>
            p.pageNumber === pageNumber
              ? { ...p, ocrStatus: "processing" as const }
              : p
          );
          set((prev) => ({
            books: prev.books.map((b) =>
              b.id === bookId ? { ...b, pages: processingPages } : b
            ),
          }));

          try {
            const res = await rescanPageOnDevice(
              imgUrl,
              st.settings.ocrLanguageOverride,
              {
                engine: options?.engine,
                skipWatermarksAndUrls: st.settings.skipWatermarksAndUrls,
                bookId,
              }
            );
            const nextPage: BookPage = {
              ...page,
              text:
                res.ocrStatus === "low_quality"
                  ? res.text
                  : res.text || page.text,
              ocrStatus: res.ocrStatus || "done",
              ocrNotes: res.notes,
              ocrConfidence: res.confidence,
              ocrEngine: res.engine || page.ocrEngine,
              ocrVersion: Math.max(7, (page.ocrVersion || 6) + 1),
              ocrDiagnostics: res.diagnostics,
              ocrWordBoxes: res.wordBoxes,
              userEdited: false,
            };
            const donePages = book.pages.map((p) =>
              p.pageNumber === pageNumber ? nextPage : p
            );
            const updatedBook: Book = {
              ...book,
              pages: donePages,
              primaryLanguage: res.language || book.primaryLanguage,
              updatedAt: Date.now(),
            };
            await st.updateBook(updatedBook);
            if (hasPersistentStorageDriver()) {
              await syncBookPageOcrToFolder(
                bookId,
                nextPage,
                updatedBook.primaryLanguage
              ).catch(() => {});
            }

            const curPb = get().playback;
            if (curPb.activeBookId === bookId && curPb.pageNumber === pageNumber) {
              const rebuilt = buildSentencesForPage(
                updatedBook,
                pageNumber,
                get().settings.stripDiacriticsForSpeech
              );
              ttsController?.setSentences(rebuilt, false);
              set((prev) => ({
                playback: { ...prev.playback, sentences: rebuilt },
              }));
            }
          } catch (err) {
            if (
              err instanceof OcrAbortedError ||
              (err instanceof Error && err.name === "OcrAbortedError")
            ) {
              const pendingPages = book.pages.map((p) =>
                p.pageNumber === pageNumber
                  ? { ...p, ocrStatus: "pending" as const }
                  : p
              );
              await st.updateBook({ ...book, pages: pendingPages });
              return;
            }
            const msg = err instanceof Error ? err.message : "OCR failed on retry.";
            get().logImportError({
              bookId,
              title: `${book.title} (p.${pageNumber})`,
              step: "retry_page_ocr",
              message: msg,
            });
            const errPages = book.pages.map((p) =>
              p.pageNumber === pageNumber
                ? { ...p, ocrStatus: "error" as const }
                : p
            );
            await st.updateBook({ ...book, pages: errPages });
          }
          return;
        }
      }

      const resetPages = book.pages.map((p) =>
        p.pageNumber === pageNumber
          ? {
              ...p,
              ocrStatus: "pending" as const,
              text: "",
              ocrNotes: undefined,
              ocrDiagnostics: undefined,
            }
          : p
      );
      await st.updateBook({ ...book, pages: resetPages });
      const sched = st.ensureOcrScheduler(bookId, pageNumber);
      sched?.prioritizePage(pageNumber);
    },

    clearBookOcrCache: async (bookId) => {
      const sched = ocrSchedulers.get(bookId);
      if (sched) {
        sched.dispose();
        ocrSchedulers.delete(bookId);
      }
      const count = await clearOcrCacheForBook(bookId);
      await get().reloadBooks();
      const updated = get().books.find((b) => b.id === bookId);
      if (updated && hasPersistentStorageDriver()) {
        await Promise.all(
          updated.pages
            .filter((p) => p.isScanned)
            .map((p) =>
              syncBookPageOcrToFolder(bookId, p, updated.primaryLanguage)
            )
        ).catch(() => {});
      }
      return count;
    },

    clearAllOcrCache: async () => {
      for (const sched of ocrSchedulers.values()) {
        sched.dispose();
      }
      ocrSchedulers.clear();
      const count = await clearOcrCacheForAllBooks();
      await get().reloadBooks();
      if (hasPersistentStorageDriver()) {
        for (const b of get().books) {
          for (const p of b.pages.filter((pg) => pg.isScanned)) {
            await syncBookPageOcrToFolder(b.id, p, b.primaryLanguage).catch(
              () => {}
            );
          }
        }
      }
      set({ ocrStatuses: {} });
      return count;
    },

    eraseAllData: async () => {
      get().stopPlayback();
      for (const sched of ocrSchedulers.values()) {
        sched.dispose();
      }
      ocrSchedulers.clear();
      for (const cancelFn of bgInspectionCancels.values()) cancelFn();
      bgInspectionCancels.clear();
      if (hasPersistentStorageDriver()) {
        await eraseLibraryFolderContents().catch(() => {});
      }
      savePendingDeletesLocal([]);
      clearImportErrorLogs();
      await eraseAllUserData();
      const books = await getAllBooks();
      set({
        books,
        settings: DEFAULT_SETTINGS,
        failedCleanups: [],
        importErrorLogs: [],
        undoDeleteToast: null,
        deletePrompt: null,
        ocrStatuses: {},
        bookSourceVersions: {},
        subScreen: null,
        subScreenStack: [],
        activeTab: "library",
      });
    },
  };
});

export function getHighlightSwatchColor(color: HighlightColor): string {
  switch (color) {
    case "yellow":
      return "bg-amber-200/70 dark:bg-amber-400/30";
    case "green":
      return "bg-emerald-200/70 dark:bg-emerald-400/30";
    case "blue":
      return "bg-sky-200/70 dark:bg-sky-400/30";
    case "pink":
      return "bg-rose-200/70 dark:bg-rose-400/30";
  }
}

export function getOcrLangLabelKey(override: OcrLanguageOverride) {
  switch (override) {
    case "ur":
      return "langUrdu" as const;
    case "ar":
      return "langArabic" as const;
    case "en":
      return "langEnglish" as const;
    case "mixed":
      return "langMixed" as const;
    default:
      return "langAuto" as const;
  }
}
