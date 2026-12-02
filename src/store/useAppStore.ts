import { create } from "zustand";
import type {
  Book,
  BookHighlight,
  BookNote,
  BookPage,
  DeleteBookMode,
  DeleteFailureDetail,
  HighlightColor,
  ImportPreviewDraft,
  LanguageCode,
  LibraryFolderConfig,
  LinkedFolder,
  OcrEngineId,
  OcrLanguageOverride,
  PendingDeleteBatch,
  ReaderSettings,
  ReadingProgress,
  SentenceChunk,
} from "../types/book";
import {
  DEFAULT_SETTINGS,
  clearOcrCacheForAllBooks,
  clearOcrCacheForBook,
  deleteBook,
  eraseAllUserData,
  getAllBooks,
  loadBookFileBlob,
  loadSettings,
  saveBook,
  saveSettings,
  updateBookProgress,
  verifyBookRemovedFromIndexedDb,
} from "../lib/storage";
import {
  commitImportPreviewToLibrary,
  createBookFromText,
  extractImageBookFromDataUrl,
  fileToPreviewDataUrl,
  importNativeExternalBookInPlace,
  prepareImportPreview,
  prepareImportPreviewFromContentUri,
  renderPdfPageToDataUrl,
  rescanPageOnDevice,
  runPreviewSampleOcr,
  type ExtractionProgress,
} from "../lib/documentExtractor";
import { openPdfForBook, PdfPasswordRequiredError } from "../lib/pdfConfig";
import { PdfOcrScheduler, type OcrSchedulerStatus } from "../lib/ocrScheduler";
import {
  HybridTtsController,
  clearNativeMediaNotification,
  registerMediaActionHandler,
  updateNativeMediaState,
  type TtsStateSnapshot,
} from "../lib/ttsEngine";
import {
  detectLanguage,
  parseDocumentText,
  preprocessSentencesForTts,
} from "../lib/textProcessor";
import { recordReadingSeconds } from "../lib/readingTimer";
import { learnFromPageEditDiff } from "../lib/adaptiveLearning";
import { t } from "../i18n";
import {
  cancelFolderScanNative,
  checkConfiguredFolderHealth,
  checkExternalUriStatusNative,
  clearAppCache,
  computeContentHash,
  computeUriFingerprintNative,
  ensurePersistentLibraryInitialized,
  eraseLibraryFolderContents,
  executeTransactionalBookDelete,
  findRelinkMatch,
  loadFolderConfig,
  loadLinkedFoldersLocal,
  loadPendingDeletesLocal,
  migrateToNewLibraryFolder,
  openPersistentFolderInFilesNative,
  pickBookFilesNative,
  pickLibraryFolderInteractive,
  pickSourceFolderNative,
  pruneAppCacheLru,
  restoreLibraryFromFolder,
  saveFolderConfig,
  saveLinkedFoldersLocal,
  savePendingDeletesLocal,
  scanSourceFolderNative,
  syncBookAnnotationsToFolder,
  syncBookMetaToFolder,
  syncBookPageOcrToFolder,
  syncBookProgressToFolder,
  syncFullBookToFolder,
  syncLibraryManifestToFolder,
  type RelinkMatchCandidate,
  type TransactionalDeleteDeps,
} from "../lib/folderStorage";

export type MainTab = "library" | "nowPlaying" | "settings";

export type SubScreen =
  | { type: "reader"; bookId: string; pageNumber?: number }
  | { type: "importPreview" }
  | { type: "search"; bookId?: string; initialQuery?: string }
  | { type: "annotations"; bookId?: string }
  | { type: "voices" }
  | { type: "ocrManager"; bookId?: string };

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
  canDeleteOriginal?: boolean;
}

interface AppStoreState {
  books: Book[];
  isLoadingLibrary: boolean;
  settings: ReaderSettings;
  activeTab: MainTab;
  subScreen: SubScreen | null;
  subScreenStack: SubScreen[];
  addSheetOpen: boolean;
  importPreviewDraft: ImportPreviewDraft | null;
  extractionProgress: ExtractionProgress | null;
  cropPrompt: { imageDataUrl: string; title: string } | null;
  passwordPrompt: {
    file?: File;
    contentUri?: IncomingContentUriPayload;
    incorrectPassword: boolean;
  } | null;
  toast: { id: number; message: string; tone: "info" | "success" | "error" } | null;
  playback: PlaybackState;
  ocrStatuses: Record<string, OcrSchedulerStatus>;
  legalRoute: "privacy" | "terms" | null;

  // Add-on A: Permanent Library Folder & Restore State
  folderConfig: LibraryFolderConfig | null;
  folderIssue: {
    reason: "permission_lost" | "not_found" | "not_configured";
    message: string;
  } | null;
  needsFolderSetup: boolean;
  migrationState: {
    active: boolean;
    current: number;
    total: number;
    detail: string;
  } | null;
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

  // Add-on B: Transactional Delete, Confirmation, 8s Undo & Retry State
  deletePrompt: { books: Book[]; totalBytes: number } | null;
  undoDeleteToast: {
    batchId: string;
    titles: string[];
    count: number;
    expiresAt: number;
  } | null;
  deleteProgress: { active: boolean; current: number; total: number } | null;
  failedCleanups: DeleteFailureDetail[];

  // Add-on D + F: Linked SAF Source Folders & Scan State
  linkedFolders: LinkedFolder[];
  folderScanState: {
    active: boolean;
    scanId: string;
    folderName: string;
    scannedDirs: number;
    foundCount: number;
    currentDir: string;
    importedCount: number;
  } | null;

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

  updateSettings: (patch: Partial<ReaderSettings>) => void;
  completeOnboarding: () => void;

  chooseLibraryFolder: (mode: "fresh" | "restore") => Promise<boolean>;
  relinkLibraryFolder: () => Promise<boolean>;
  rebuildFolderIndexAction: () => Promise<void>;
  changeLibraryFolderAction: (move: boolean) => Promise<void>;
  dismissRestoreSummary: () => void;

  importPickedNativeFiles: () => Promise<void>;
  addLinkedFolder: () => Promise<void>;
  refreshLinkedFolder: (folderId: string) => Promise<void>;
  removeLinkedFolder: (folderId: string) => Promise<void>;
  cancelActiveFolderScan: () => Promise<void>;
  relinkBookFile: (bookId: string) => Promise<boolean>;
  relinkAllMissingBooks: () => Promise<number>;
  clearAppCacheAction: () => Promise<void>;
  openPersistentFolderAction: () => Promise<void>;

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
  updateImportPreviewDraft: (patch: Partial<ImportPreviewDraft>) => void;
  runDraftPage1Ocr: () => Promise<void>;
  commitDraftToLibrary: () => Promise<void>;
  cancelDraft: () => void;
  createTextBookAndOpen: (
    title: string,
    text: string,
    author?: string
  ) => Promise<void>;

  openBookInReader: (bookId: string, pageNumber?: number) => void;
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

  const migrateIdbBooksToFolder = async (existingBooks: Book[]) => {
    const toMigrate = existingBooks.filter((b) => !b.isSample);
    if (toMigrate.length === 0) {
      await syncLibraryManifestToFolder(existingBooks, get().settings).catch(
        () => {}
      );
      return;
    }

    set({
      migrationState: {
        active: true,
        current: 0,
        total: toMigrate.length,
        detail: toMigrate[0].title,
      },
    });

    try {
      const updatedBooks = [...existingBooks];
      for (let i = 0; i < toMigrate.length; i++) {
        const b = toMigrate[i];
        set({
          migrationState: {
            active: true,
            current: i + 1,
            total: toMigrate.length,
            detail: b.title,
          },
        });
        const blob = b.hasStoredPdfBlob ? await loadBookFileBlob(b.id) : null;
        const hash =
          b.contentHash ||
          (blob ? await computeContentHash(blob) : undefined);
        const enriched: Book = {
          ...b,
          contentHash: hash,
          fileSizeBytes: blob ? blob.size : b.fileSizeBytes,
        };
        const syncedOrig = await syncFullBookToFolder(enriched, {
          sourceFile: blob || undefined,
        });
        const finalBook: Book = {
          ...enriched,
          hasFolderOriginal: syncedOrig || Boolean(enriched.hasFolderOriginal),
        };
        await saveBook(finalBook);
        const idx = updatedBooks.findIndex((x) => x.id === finalBook.id);
        if (idx >= 0) updatedBooks[idx] = finalBook;
      }

      set({ books: updatedBooks });
      await syncLibraryManifestToFolder(updatedBooks, get().settings);
    } finally {
      set({ migrationState: null });
    }
  };

  const runRestoreFromCurrentDriver = async () => {
    set({
      migrationState: {
        active: true,
        current: 0,
        total: 1,
        detail: "Scanning library folder...",
      },
    });
    try {
      const res = await restoreLibraryFromFolder((p) => {
        set({
          migrationState: {
            active: true,
            current: p.current,
            total: p.total,
            detail: p.detail,
          },
        });
      });

      const currentSettings = get().settings;
      if (res.restoredSettings) {
        const mergedSettings: ReaderSettings = {
          ...currentSettings,
          ...res.restoredSettings,
          voiceMode: "device",
          strictLocalPrivacy: true,
          onboardingCompleted: true,
        };
        saveSettings(mergedSettings);
        set({ settings: mergedSettings });
      }

      // Persist restored metadata + pages into IndexedDB cache
      for (const book of res.books) {
        await saveBook(book);
      }

      // Flush any pending deletes stored in the manifest
      if (res.pendingDeletesFromManifest.length > 0) {
        const deps = buildDeleteDeps();
        for (const batch of res.pendingDeletesFromManifest) {
          for (const snap of batch.snapshots) {
            await executeTransactionalBookDelete(snap, batch.mode, deps).catch(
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

      const restoredLinkedFolders =
        res.restoredLinkedFolders || loadLinkedFoldersLocal();
      const freshBooks = await getAllBooks();
      set({
        books: freshBooks,
        linkedFolders: restoredLinkedFolders,
        restoreSummary: {
          books: res.restoredBooks,
          ocrPages: res.restoredOcrPages,
          skippedItems: res.skippedItems,
          rebuiltFromScan: res.rebuiltFromScan,
        },
      });
    } finally {
      set({ migrationState: null });
    }
  };

  const scanAndImportLinkedFolder = async (folder: LinkedFolder) => {
    const scanId = `scan_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    set({
      folderScanState: {
        active: true,
        scanId,
        folderName: folder.displayName,
        scannedDirs: 0,
        foundCount: 0,
        currentDir: folder.displayName,
        importedCount: 0,
      },
    });

    try {
      const scanRes = await scanSourceFolderNative(
        folder.uri,
        scanId,
        (prog) => {
          set((prev) =>
            prev.folderScanState
              ? {
                  folderScanState: {
                    ...prev.folderScanState,
                    scannedDirs: prog.scannedDirs,
                    foundCount: prog.foundCount,
                    currentDir: prog.currentDir,
                  },
                }
              : prev
          );
        }
      );

      if (scanRes.cancelled) {
        get().showToast(t(get().settings.uiLanguage, "folderScanCancelled"), "info");
        return;
      }

      const candidates: RelinkMatchCandidate[] = scanRes.files.map((f) => ({
        uri: f.uri,
        name: f.name,
        size: f.size,
        lastModified: f.lastModified,
        canDeleteOriginal: f.canDeleteOriginal,
      }));

      // 1. Auto-relink any missing books first
      let workingBooks = [...get().books];
      let relinkedCount = 0;
      const computeFp = (u: string) =>
        computeUriFingerprintNative(u).then((r) => r.fingerprint);

      for (let i = 0; i < workingBooks.length; i++) {
        const b = workingBooks[i];
        if (!b.sourceUri || b.sourceUriAccess !== "missing") continue;
        const match = await findRelinkMatch(b, candidates, computeFp);
        if (match) {
          const updated: Book = {
            ...b,
            sourceUri: match.candidate.uri,
            sourceUriPersisted: true,
            sourceUriAccess: "persisted",
            canDeleteOriginal: Boolean(match.candidate.canDeleteOriginal),
            lastModified: match.candidate.lastModified || b.lastModified,
            fingerprint: match.fingerprint || b.fingerprint,
            updatedAt: Date.now(),
          };
          workingBooks[i] = updated;
          await saveBook(updated);
          await syncBookMetaToFolder(updated).catch(() => {});
          relinkedCount++;
        }
      }
      if (relinkedCount > 0) {
        set({ books: workingBooks });
      }

      // 2. Import new external books in place without copying
      const byFp = new Map<string, Book>();
      for (const b of workingBooks) {
        const fp = b.fingerprint || b.contentHash;
        if (fp) byFp.set(fp, b);
      }

      let importedCount = 0;
      let duplicateCount = 0;
      let firstImportedBookId: string | null = null;
      const newlyImported: Book[] = [];

      for (const f of scanRes.files) {
        const res = await importNativeExternalBookInPlace(
          {
            uri: f.uri,
            name: f.name,
            mimeType: f.mimeType,
            size: f.size,
            lastModified: f.lastModified,
            persisted: true,
            canDeleteOriginal: f.canDeleteOriginal,
            linkedFolderId: folder.id,
            linkedFolderName: folder.displayName,
          },
          {
            existingByFingerprint: byFp,
            ocrLanguageOverride: get().settings.ocrLanguageOverride,
          }
        );

        if (res.status === "duplicate") {
          duplicateCount++;
          continue;
        }
        if (res.status === "imported" && res.book) {
          if (res.book.fingerprint) byFp.set(res.book.fingerprint, res.book);
          await saveBook(res.book);
          newlyImported.push(res.book);
          if (!firstImportedBookId) firstImportedBookId = res.book.id;
          importedCount++;
          set((prev) =>
            prev.folderScanState
              ? {
                  folderScanState: {
                    ...prev.folderScanState,
                    importedCount,
                  },
                }
              : prev
          );
        }
      }

      const nextLinked = get().linkedFolders.map((lf) =>
        lf.id === folder.id
          ? {
              ...lf,
              lastScannedAt: Date.now(),
              bookCount: scanRes.files.length,
            }
          : lf
      );
      saveLinkedFoldersLocal(nextLinked);

      const finalBooks = [...newlyImported.reverse(), ...workingBooks];
      set({ books: finalBooks, linkedFolders: nextLinked });
      await syncLibraryManifestToFolder(
        finalBooks,
        get().settings,
        undefined,
        nextLinked
      ).catch(() => {});
      void pruneAppCacheLru(get().settings.cacheMaxMb).catch(() => {});

      const uiLang = get().settings.uiLanguage;
      if (importedCount > 0 || relinkedCount > 0) {
        get().showToast(
          t(uiLang, "folderImportSummary", {
            imported: importedCount,
            relinked: relinkedCount,
            skipped: duplicateCount,
          }),
          "success"
        );
      } else {
        get().showToast(t(uiLang, "folderScanNoNewBooks"), "info");
      }

      if (importedCount === 1 && firstImportedBookId) {
        get().openBookInReader(firstImportedBookId, 1);
      }
    } catch (err) {
      get().showToast(
        err instanceof Error ? err.message : "Could not scan folder.",
        "error"
      );
    } finally {
      set({ folderScanState: null });
    }
  };

  return {
    books: [],
    isLoadingLibrary: true,
    settings: loadSettings(),
    activeTab: "library",
    subScreen: null,
    subScreenStack: [],
    addSheetOpen: false,
    importPreviewDraft: null,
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
    ocrStatuses: {},
    legalRoute: (() => {
      if (typeof window === "undefined") return null;
      const p = window.location.pathname.replace(/\/+$/, "");
      if (p === "/privacy" || p === "/privacy-policy") return "privacy";
      if (p === "/terms") return "terms";
      return null;
    })(),

    folderConfig: loadFolderConfig(),
    folderIssue: null,
    needsFolderSetup: false,
    migrationState: null,
    restoreSummary: null,
    duplicatePrompt: null,

    deletePrompt: null,
    undoDeleteToast: null,
    deleteProgress: null,
    failedCleanups: [],

    linkedFolders: loadLinkedFoldersLocal(),
    folderScanState: null,

    initApp: async () => {
      try {
        // Add-on D1: Automatically & silently initialize persistent shared storage (no picker prompt)
        const initRes = await ensurePersistentLibraryInitialized().catch(
          () => null
        );
        if (initRes?.config) {
          set({ folderConfig: initRes.config, needsFolderSetup: false });
        }

        // Auto-commit any interrupted pending deletes from a prior killed session
        const leftoverPending = loadPendingDeletesLocal();
        if (leftoverPending.length > 0) {
          const deps = buildDeleteDeps();
          for (const batch of leftoverPending) {
            for (const snap of batch.snapshots) {
              await executeTransactionalBookDelete(
                snap,
                batch.mode,
                deps
              ).catch(() => {});
            }
          }
          savePendingDeletesLocal([]);
        }

        const pendingIds = new Set(
          loadPendingDeletesLocal().flatMap((b) => b.bookIds)
        );
        let books = (await getAllBooks()).filter((b) => !pendingIds.has(b.id));
        const cfg = initRes?.config || loadFolderConfig();

        // Auto-detect & restore previous library on fresh reinstall (like WhatsApp)
        if (
          initRes?.hasExistingLibrary &&
          (books.length === 0 || books.every((b) => b.isSample))
        ) {
          await runRestoreFromCurrentDriver().catch(() => {});
          books = (await getAllBooks()).filter((b) => !pendingIds.has(b.id));
        }

        let folderIssue: AppStoreState["folderIssue"] = null;
        if (cfg && cfg.backend === "android-saf") {
          const health = await checkConfiguredFolderHealth();
          if (!health.valid && health.reason !== "ok") {
            folderIssue = {
              reason: health.reason,
              message:
                health.reason === "not_found"
                  ? "Library folder was moved or deleted."
                  : "Library folder permission was lost.",
            };
          }
        }

        set({
          books,
          folderConfig: cfg,
          folderIssue,
          needsFolderSetup: false,
          linkedFolders: loadLinkedFoldersLocal(),
          isLoadingLibrary: false,
        });

        // Non-blocking background sync, LRU cache pruning & SAF external URI health check
        void (async () => {
          await pruneAppCacheLru(get().settings.cacheMaxMb).catch(() => {});
          let changedAny = false;
          const refreshedBooks = [...get().books];
          for (let i = 0; i < refreshedBooks.length; i++) {
            const b = refreshedBooks[i];
            if (!b.sourceUri || b.sourceUriAccess === "cache-copy") continue;
            const status = await checkExternalUriStatusNative(b.sourceUri);
            const nextAccess: Book["sourceUriAccess"] = status.readable
              ? status.persisted
                ? "persisted"
                : "temporary"
              : "missing";
            if (
              status.exists === false ||
              !status.readable ||
              nextAccess !== b.sourceUriAccess ||
              Boolean(status.canDeleteOriginal) !== Boolean(b.canDeleteOriginal)
            ) {
              if (status.readable || b.sourceUriAccess !== "missing") {
                const updated: Book = {
                  ...b,
                  sourceUriAccess: nextAccess,
                  sourceUriPersisted: status.readable
                    ? status.persisted
                    : false,
                  canDeleteOriginal: status.readable
                    ? Boolean(status.canDeleteOriginal)
                    : b.canDeleteOriginal,
                };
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
          if (cfg && refreshedBooks.length > 0 && !initRes?.hasExistingLibrary) {
            await syncLibraryManifestToFolder(
              refreshedBooks,
              get().settings
            ).catch(() => {});
          }
        })();
      } catch {
        set({ isLoadingLibrary: false, needsFolderSetup: false });
      }

      if (!mediaActionUnsub) {
        mediaActionUnsub = registerMediaActionHandler((action) => {
          const st = get();
          if (action === "play" || action === "pause") st.togglePlayPause();
          else if (action === "next") st.nextSentence();
          else if (action === "prev") st.prevSentence();
          else if (action === "stop") st.stopPlayback();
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
        const target = route ? `/${route}` : "/";
        if (window.location.pathname !== target) {
          window.history.pushState({}, "", target);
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

      if (loadFolderConfig()) {
        void syncLibraryManifestToFolder(get().books, next).catch(() => {});
      }
    },

    completeOnboarding: () => {
      get().updateSettings({ onboardingCompleted: true });
      set({ needsFolderSetup: false });
    },

    chooseLibraryFolder: async (mode) => {
      try {
        const res = await pickLibraryFolderInteractive();
        if (res.cancelled || !res.config) {
          return false;
        }
        set({
          folderConfig: res.config,
          folderIssue: null,
          needsFolderSetup: false,
        });

        if (mode === "restore") {
          await runRestoreFromCurrentDriver();
        } else {
          await migrateIdbBooksToFolder(get().books);
        }
        return true;
      } catch (err) {
        get().showToast(
          err instanceof Error ? err.message : "Could not select folder.",
          "error"
        );
        return false;
      }
    },

    relinkLibraryFolder: async () => {
      try {
        const res = await pickLibraryFolderInteractive();
        if (res.cancelled || !res.config) {
          return false;
        }
        set({
          folderConfig: res.config,
          folderIssue: null,
          needsFolderSetup: false,
        });
        await syncLibraryManifestToFolder(get().books, get().settings).catch(
          () => {}
        );
        return true;
      } catch (err) {
        get().showToast(
          err instanceof Error ? err.message : "Could not relink folder.",
          "error"
        );
        return false;
      }
    },

    rebuildFolderIndexAction: async () => {
      await runRestoreFromCurrentDriver();
    },

    changeLibraryFolderAction: async (move) => {
      set({
        migrationState: {
          active: true,
          current: 0,
          total: 1,
          detail: "Copying library files...",
        },
      });
      try {
        const res = await migrateToNewLibraryFolder(move, (p) => {
          set({
            migrationState: {
              active: true,
              current: p.current,
              total: p.total,
              detail: p.currentFile,
            },
          });
        });
        if (!res.cancelled && res.config) {
          set({
            folderConfig: res.config,
            folderIssue: null,
            needsFolderSetup: false,
          });
          await syncLibraryManifestToFolder(get().books, get().settings).catch(
            () => {}
          );
          get().showToast(
            `Library folder updated (${res.filesCopied || 0} files synced)`,
            "success"
          );
        }
      } catch (err) {
        get().showToast(
          err instanceof Error ? err.message : "Could not change folder.",
          "error"
        );
      } finally {
        set({ migrationState: null });
      }
    },

    dismissRestoreSummary: () => set({ restoreSummary: null }),

    importPickedNativeFiles: async () => {
      set({ addSheetOpen: false });
      try {
        const picked = await pickBookFilesNative();
        if (picked.cancelled || !picked.files || picked.files.length === 0) {
          return;
        }

        // Single file opens full Import Preview; multi-file imports rapidly in-place
        if (picked.files.length === 1) {
          const f = picked.files[0];
          await get().handleIncomingContentUri({
            name: f.name,
            mimeType: f.mimeType,
            contentUri: f.uri,
            size: f.size,
            persisted: f.persisted,
            lastModified: f.lastModified,
            canDeleteOriginal: f.canDeleteOriginal,
          });
          return;
        }

        const existing = [...get().books];
        const byFp = new Map<string, Book>();
        for (const b of existing) {
          const fp = b.fingerprint || b.contentHash;
          if (fp) byFp.set(fp, b);
        }

        const newlyImported: Book[] = [];
        let dupCount = 0;

        for (let i = 0; i < picked.files.length; i++) {
          const f = picked.files[i];
          set({
            extractionProgress: {
              stage: "Linking Books In Place",
              currentPage: i + 1,
              totalPages: picked.files.length,
              detail: f.name,
            },
          });

          const res = await importNativeExternalBookInPlace(
            {
              uri: f.uri,
              name: f.name,
              mimeType: f.mimeType,
              size: f.size,
              lastModified: f.lastModified,
              persisted: f.persisted,
              canDeleteOriginal: f.canDeleteOriginal,
            },
            {
              existingByFingerprint: byFp,
              ocrLanguageOverride: get().settings.ocrLanguageOverride,
            }
          );

          if (res.status === "duplicate") {
            dupCount++;
          } else if (res.status === "imported" && res.book) {
            if (res.book.fingerprint) byFp.set(res.book.fingerprint, res.book);
            await saveBook(res.book);
            newlyImported.push(res.book);
          }
        }

        if (newlyImported.length > 0) {
          const merged = [...newlyImported.reverse(), ...existing];
          set({ books: merged });
          await syncLibraryManifestToFolder(merged, get().settings).catch(
            () => {}
          );
          void pruneAppCacheLru(get().settings.cacheMaxMb).catch(() => {});
        }

        get().showToast(
          t(get().settings.uiLanguage, "folderImportSummary", {
            imported: newlyImported.length,
            relinked: 0,
            skipped: dupCount,
          }),
          newlyImported.length > 0 ? "success" : "info"
        );
      } catch (err) {
        get().showToast(
          err instanceof Error ? err.message : "Could not pick files.",
          "error"
        );
      } finally {
        set({ extractionProgress: null });
      }
    },

    addLinkedFolder: async () => {
      set({ addSheetOpen: false });
      try {
        const picked = await pickSourceFolderNative();
        if (picked.cancelled || !picked.uri) return;

        const existingFolders = loadLinkedFoldersLocal();
        const already = existingFolders.find((f) => f.uri === picked.uri);
        const targetFolder: LinkedFolder = already || {
          id: `fld-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          uri: picked.uri,
          displayName: picked.displayName || "Selected Folder",
          addedAt: Date.now(),
          lastScannedAt: 0,
          bookCount: 0,
          valid: true,
        };

        const nextFolders = already
          ? existingFolders
          : [targetFolder, ...existingFolders];
        saveLinkedFoldersLocal(nextFolders);
        set({ linkedFolders: nextFolders });

        await scanAndImportLinkedFolder(targetFolder);
      } catch (err) {
        get().showToast(
          err instanceof Error ? err.message : "Could not add folder.",
          "error"
        );
      }
    },

    refreshLinkedFolder: async (folderId) => {
      const folder = get().linkedFolders.find((f) => f.id === folderId);
      if (!folder) return;
      await scanAndImportLinkedFolder(folder);
    },

    removeLinkedFolder: async (folderId) => {
      const nextFolders = get().linkedFolders.filter((f) => f.id !== folderId);
      saveLinkedFoldersLocal(nextFolders);
      set({ linkedFolders: nextFolders });
      await syncLibraryManifestToFolder(
        get().books,
        get().settings,
        undefined,
        nextFolders
      ).catch(() => {});
    },

    cancelActiveFolderScan: async () => {
      const scanId = get().folderScanState?.scanId;
      if (scanId) {
        await cancelFolderScanNative(scanId);
      }
      set({ folderScanState: null });
    },

    relinkBookFile: async (bookId) => {
      const target = get().books.find((b) => b.id === bookId);
      if (!target) return false;
      try {
        const picked = await pickBookFilesNative();
        if (picked.cancelled || !picked.files || picked.files.length === 0) {
          return false;
        }
        const candidates: RelinkMatchCandidate[] = picked.files.map((f) => ({
          uri: f.uri,
          name: f.name,
          size: f.size,
          lastModified: f.lastModified,
          canDeleteOriginal: f.canDeleteOriginal,
        }));
        const match = await findRelinkMatch(target, candidates, (u) =>
          computeUriFingerprintNative(u).then((r) => r.fingerprint)
        );
        const chosen = match ? match.candidate : candidates[0];
        const fpRes = await computeUriFingerprintNative(chosen.uri).catch(
          () => null
        );
        const status = await checkExternalUriStatusNative(chosen.uri).catch(
          () => null
        );

        const updated: Book = {
          ...target,
          sourceUri: chosen.uri,
          sourceUriPersisted: status ? status.persisted : true,
          sourceUriAccess: status?.persisted === false ? "temporary" : "persisted",
          canDeleteOriginal: Boolean(
            status?.canDeleteOriginal ?? chosen.canDeleteOriginal
          ),
          lastModified: chosen.lastModified || target.lastModified,
          fileSizeBytes: fpRes?.size || chosen.size || target.fileSizeBytes,
          fingerprint: fpRes?.fingerprint || match?.fingerprint || target.fingerprint,
          updatedAt: Date.now(),
        };
        await saveBook(updated);
        const nextBooks = get().books.map((b) => (b.id === bookId ? updated : b));
        set({ books: nextBooks });
        await syncBookMetaToFolder(updated).catch(() => {});
        await syncLibraryManifestToFolder(nextBooks, get().settings).catch(
          () => {}
        );
        get().showToast(
          t(get().settings.uiLanguage, "relinkSuccessSingle", {
            title: updated.title,
          }),
          "success"
        );
        return true;
      } catch (err) {
        get().showToast(
          err instanceof Error ? err.message : "Could not relink file.",
          "error"
        );
        return false;
      }
    },

    relinkAllMissingBooks: async () => {
      const missing = get().books.filter(
        (b) => b.sourceUri && b.sourceUriAccess === "missing"
      );
      if (missing.length === 0) return 0;

      try {
        const picked = await pickSourceFolderNative();
        if (picked.cancelled || !picked.uri) return 0;

        const scanId = `relink_${Date.now()}`;
        set({
          folderScanState: {
            active: true,
            scanId,
            folderName: picked.displayName || "Relink Scan",
            scannedDirs: 0,
            foundCount: 0,
            currentDir: picked.displayName || "",
            importedCount: 0,
          },
        });
        const scanRes = await scanSourceFolderNative(
          picked.uri,
          scanId,
          (prog) => {
            set((prev) =>
              prev.folderScanState
                ? {
                    folderScanState: {
                      ...prev.folderScanState,
                      scannedDirs: prog.scannedDirs,
                      foundCount: prog.foundCount,
                      currentDir: prog.currentDir,
                    },
                  }
                : prev
            );
          }
        );
        if (scanRes.cancelled) return 0;

        const candidates: RelinkMatchCandidate[] = scanRes.files.map((f) => ({
          uri: f.uri,
          name: f.name,
          size: f.size,
          lastModified: f.lastModified,
          canDeleteOriginal: f.canDeleteOriginal,
        }));
        const computeFp = (u: string) =>
          computeUriFingerprintNative(u).then((r) => r.fingerprint);

        let count = 0;
        const nextBooks = [...get().books];
        for (let i = 0; i < nextBooks.length; i++) {
          const b = nextBooks[i];
          if (!b.sourceUri || b.sourceUriAccess !== "missing") continue;
          const match = await findRelinkMatch(b, candidates, computeFp);
          if (match) {
            const updated: Book = {
              ...b,
              sourceUri: match.candidate.uri,
              sourceUriPersisted: true,
              sourceUriAccess: "persisted",
              canDeleteOriginal: Boolean(match.candidate.canDeleteOriginal),
              lastModified: match.candidate.lastModified || b.lastModified,
              fingerprint: match.fingerprint || b.fingerprint,
              updatedAt: Date.now(),
            };
            nextBooks[i] = updated;
            await saveBook(updated);
            await syncBookMetaToFolder(updated).catch(() => {});
            count++;
          }
        }

        if (count > 0) {
          set({ books: nextBooks });
          await syncLibraryManifestToFolder(nextBooks, get().settings).catch(
            () => {}
          );
        }
        get().showToast(
          t(get().settings.uiLanguage, "relinkSummaryCount", { count }),
          count > 0 ? "success" : "info"
        );
        return count;
      } catch (err) {
        get().showToast(
          err instanceof Error ? err.message : "Could not relink files.",
          "error"
        );
        return 0;
      } finally {
        set({ folderScanState: null });
      }
    },

    clearAppCacheAction: async () => {
      await clearAppCache();
      get().showToast(
        t(get().settings.uiLanguage, "cacheClearedToast"),
        "success"
      );
    },

    openPersistentFolderAction: async () => {
      const res = await openPersistentFolderInFilesNative();
      if (!res.opened) {
        get().showToast(
          res.path || res.message || "Android/media/com.kitabsuno.app/KitabSuno",
          "info"
        );
      }
    },

    handleIncomingFile: async (file, password, skipDuplicateCheck = false) => {
      set({ addSheetOpen: false });

      if (!skipDuplicateCheck && !password) {
        try {
          const hash = await computeContentHash(file);
          const pendingIds = new Set(
            loadPendingDeletesLocal().flatMap((b) => b.bookIds)
          );
          const dup = get().books.find(
            (b) => !b.isSample && !pendingIds.has(b.id) && b.contentHash === hash
          );
          if (dup) {
            set({
              duplicatePrompt: { file, existingBook: dup, password },
            });
            return;
          }
        } catch {
          // Ignore hash read errors and proceed
        }
      }

      if (isImageFile(file) && !password) {
        try {
          const previewDataUrl = await fileToPreviewDataUrl(file, 1800);
          const baseTitle =
            file.name
              .replace(/\.[^.]+$/, "")
              .replace(/[_-]+/g, " ")
              .trim() || "Scanned Page";
          set({
            cropPrompt: { imageDataUrl: previewDataUrl, title: baseTitle },
          });
        } catch (err) {
          get().showToast(
            err instanceof Error ? err.message : "Could not open image.",
            "error"
          );
        }
        return;
      }

      set({
        extractionProgress: {
          stage: "Inspecting File",
          currentPage: 0,
          totalPages: 1,
          detail: file.name,
        },
      });
      try {
        const settings = get().settings;
        const draft = await prepareImportPreview(
          file,
          (prog) => set({ extractionProgress: prog }),
          {
            password,
            ocrLanguageOverride: settings.ocrLanguageOverride,
            autoOcrDefault: settings.autoOcr,
          }
        );
        set({
          passwordPrompt: null,
          importPreviewDraft: draft,
          subScreen: { type: "importPreview" },
          subScreenStack: [],
        });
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
        get().showToast(
          err instanceof Error ? err.message : "Could not read file.",
          "error"
        );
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
        try {
          const fpRes = await computeUriFingerprintNative(payload.contentUri);
          const pendingIds = new Set(
            loadPendingDeletesLocal().flatMap((b) => b.bookIds)
          );
          const dup = get().books.find(
            (b) =>
              !b.isSample &&
              !pendingIds.has(b.id) &&
              (b.fingerprint === fpRes.fingerprint ||
                b.contentHash === fpRes.fingerprint)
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
        } catch {
          // Proceed normally if URI fingerprint fails before preview
        }
      }

      set({
        extractionProgress: {
          stage: "Reading Shared File",
          currentPage: 0,
          totalPages: 1,
          detail: payload.name,
        },
      });
      try {
        const settings = get().settings;
        const draft = await prepareImportPreviewFromContentUri(
          payload,
          (prog) => set({ extractionProgress: prog }),
          {
            password,
            ocrLanguageOverride: settings.ocrLanguageOverride,
            autoOcrDefault: settings.autoOcr,
          }
        );
        set({
          passwordPrompt: null,
          importPreviewDraft: draft,
          subScreen: { type: "importPreview" },
          subScreenStack: [],
        });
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
        get().showToast(
          err instanceof Error ? err.message : "Could not open shared file.",
          "error"
        );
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
      set({
        cropPrompt: null,
        extractionProgress: {
          stage: "Scanning Page Offline",
          currentPage: 1,
          totalPages: 1,
          detail: "Running on-device OCR...",
        },
      });
      try {
        const book = await extractImageBookFromDataUrl(
          targetTitle,
          croppedDataUrl,
          get().settings.ocrLanguageOverride,
          (prog) => set({ extractionProgress: prog })
        );
        book.contentHash = await computeContentHash(croppedDataUrl);
        book.fileSizeBytes = croppedDataUrl.length;
        book.originalExt = "jpg";

        if (loadFolderConfig()) {
          const syncedOrig = await syncFullBookToFolder(book).catch(() => false);
          if (syncedOrig) book.hasFolderOriginal = true;
        }
        await saveBook(book);
        const nextBooks = [book, ...get().books];
        set({
          books: nextBooks,
          subScreen: { type: "reader", bookId: book.id, pageNumber: 1 },
          subScreenStack: [],
        });
        if (loadFolderConfig()) {
          await syncLibraryManifestToFolder(nextBooks, get().settings).catch(
            () => {}
          );
        }
        get().goToReaderPage(book.id, 1);
      } catch (err) {
        get().showToast(
          err instanceof Error ? err.message : "OCR failed for this image.",
          "error"
        );
      } finally {
        set({ extractionProgress: null });
      }
    },

    cancelCropPrompt: () => set({ cropPrompt: null }),
    cancelPasswordPrompt: () => set({ passwordPrompt: null }),

    updateImportPreviewDraft: (patch) => {
      set((prev) =>
        prev.importPreviewDraft
          ? { importPreviewDraft: { ...prev.importPreviewDraft, ...patch } }
          : prev
      );
    },

    runDraftPage1Ocr: async () => {
      const draft = get().importPreviewDraft;
      if (!draft) return;
      const updated = await runPreviewSampleOcr(draft, draft.languageOverride);
      set({ importPreviewDraft: updated });
    },

    commitDraftToLibrary: async () => {
      const draft = get().importPreviewDraft;
      if (!draft) return;
      set({
        extractionProgress: {
          stage: "Saving Book",
          currentPage: 1,
          totalPages: 1,
          detail: draft.title,
        },
      });
      try {
        const newBook = await commitImportPreviewToLibrary(
          draft,
          (written, total) => {
            if (total > 0) {
              set({
                extractionProgress: {
                  stage: "Saving to Library Folder",
                  currentPage: Math.round((written / total) * 100),
                  totalPages: 100,
                  detail: draft.title,
                },
              });
            }
          },
          { keepSharedIntentCopy: get().settings.keepSharedIntentCopy }
        );
        await saveBook(newBook);
        void pruneAppCacheLru(get().settings.cacheMaxMb).catch(() => {});
        const startAutoOcr = draft.autoRunOcr;
        const nextBooks = [newBook, ...get().books];
        set({
          books: nextBooks,
          importPreviewDraft: null,
          subScreen: { type: "reader", bookId: newBook.id, pageNumber: 1 },
          subScreenStack: [],
        });
        if (loadFolderConfig()) {
          await syncLibraryManifestToFolder(nextBooks, get().settings).catch(
            () => {}
          );
        }
        get().goToReaderPage(newBook.id, 1);
        if (
          startAutoOcr &&
          newBook.pages.some((p) => p.isScanned && p.ocrStatus !== "done")
        ) {
          get().ensureOcrScheduler(newBook.id, 1);
        }
      } catch (err) {
        get().showToast(
          err instanceof Error ? err.message : "Could not save book.",
          "error"
        );
      } finally {
        set({ extractionProgress: null });
      }
    },

    cancelDraft: () => {
      set({ importPreviewDraft: null });
      get().popSubScreen();
    },

    createTextBookAndOpen: async (title, text, author) => {
      const newBook = createBookFromText(title, text, author);
      newBook.contentHash = await computeContentHash(text);
      newBook.fileSizeBytes = new Blob([text]).size;
      newBook.originalExt = "txt";
      if (loadFolderConfig()) {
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
      if (loadFolderConfig()) {
        await syncLibraryManifestToFolder(nextBooks, get().settings).catch(
          () => {}
        );
      }
      get().goToReaderPage(newBook.id, 1);
    },

    openBookInReader: (bookId, pageNumber) => {
      const book = get().books.find((b) => b.id === bookId);
      if (!book) return;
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

    goToReaderPage: (bookId, pageNumber, options) => {
      const st = get();
      const book = st.books.find((b) => b.id === bookId);
      if (!book) return;
      const bounded = Math.max(1, Math.min(pageNumber, book.pages.length));
      const sentences = buildSentencesForPage(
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

      set((prev) => ({
        playback: {
          ...prev.playback,
          activeBookId: bookId,
          pageNumber: bounded,
          sentences,
        },
        subScreen:
          prev.subScreen?.type === "reader" && prev.subScreen.bookId === bookId
            ? { ...prev.subScreen, pageNumber: bounded }
            : prev.subScreen,
      }));

      const pgObj = book.pages.find((p) => p.pageNumber === bounded);
      if (pgObj?.isScanned && pgObj.ocrStatus !== "done") {
        const sched = st.ensureOcrScheduler(bookId, bounded);
        sched?.prioritizePage(bounded);
      }

      if (options?.autoPlay && sentences.length > 0) {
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
      if (sentences.length === 0) {
        if (currentBook) {
          const rebuilt = buildSentencesForPage(
            currentBook,
            pageNumber,
            st.settings.stripDiacriticsForSpeech
          );
          ctrl.setSentences(rebuilt, false);
          set((prev) => ({
            playback: { ...prev.playback, sentences: rebuilt },
          }));
        }
      }
      set((prev) => ({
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
      if (sentences.length === 0) return;
      const ctrl = getOrCreateTtsController();
      ctrl.setSentences(sentences, false);
      set((prev) => ({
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
        let size =
          b.fileSizeBytes ||
          b.pages.reduce((s, p) => s + (p.text?.length || 0) * 2, 0) +
            (b.coverDataUrl?.length || 0);
        if (!b.fileSizeBytes && b.hasStoredPdfBlob) {
          const blob = await loadBookFileBlob(b.id);
          if (blob) size += blob.size;
        }
        totalBytes += size;
      }

      set({ deletePrompt: { books: targets, totalBytes } });
    },

    cancelDeletePrompt: () => set({ deletePrompt: null }),

    confirmDeleteBooks: async (mode) => {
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

      // Optimistic removal from UI list
      const nextBooks = get().books.filter((b) => !idSet.has(b.id));
      const batch: PendingDeleteBatch = {
        batchId,
        bookIds,
        mode,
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

    deleteBooksByIds: async (ids, mode = "appOnly") => {
      const idSet = new Set(ids);
      const targets = get().books.filter((b) => idSet.has(b.id));
      if (targets.length === 0) return;

      cleanupBookRuntimeAndSubscreens(ids);
      set((prev) => ({
        books: prev.books.filter((b) => !idSet.has(b.id)),
      }));

      const deps = buildDeleteDeps();
      const failures: DeleteFailureDetail[] = [];
      for (const snap of targets) {
        const fail = await executeTransactionalBookDelete(snap, mode, deps);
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
      const updated: Book = {
        ...target,
        isFinished: nextFinished,
        lastRead: {
          ...target.lastRead,
          progressPct: nextFinished ? 100 : target.lastRead.progressPct,
          updatedAt: Date.now(),
        },
        updatedAt: Date.now(),
      };
      await saveBook(updated);
      const nextBooks = get().books.map((b) => (b.id === bookId ? updated : b));
      set({ books: nextBooks });

      if (loadFolderConfig()) {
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
      if (loadFolderConfig()) {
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
        learnFromPageEditDiff(page.text || "", trimmed, {
          bookId,
          pageNumber,
          imageCropDataUrl: page.imageDataUrl,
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

      if (loadFolderConfig()) {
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
      if (!loadFolderConfig()) return;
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
            onPagesUpdated: (
              pages: BookPage[],
              primaryLanguage: LanguageCode
            ) => {
              set((prev) => ({
                books: prev.books.map((b) =>
                  b.id === bookId
                    ? { ...b, pages, primaryLanguage, updatedAt: Date.now() }
                    : b
                ),
              }));
              const cur = get();
              const updatedBook = cur.books.find((b) => b.id === bookId);
              if (updatedBook && loadFolderConfig()) {
                void syncBookMetaToFolder(updatedBook).catch(() => {});
                void syncLibraryManifestToFolder(
                  cur.books,
                  cur.settings
                ).catch(() => {});
              }
              if (
                cur.playback.activeBookId === bookId &&
                cur.playback.sentences.length === 0
              ) {
                if (updatedBook) {
                  const s = buildSentencesForPage(
                    updatedBook,
                    cur.playback.pageNumber,
                    cur.settings.stripDiacriticsForSpeech
                  );
                  if (s.length > 0) {
                    ttsController?.setSentences(s, false);
                    set((prev) => ({
                      playback: { ...prev.playback, sentences: s },
                    }));
                  }
                }
              }
            },
            onStatusChange: (status) => {
              set((prev) => ({
                ocrStatuses: { ...prev.ocrStatuses, [bookId]: status },
              }));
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

      const shouldRunDirect =
        (book.sourceType === "image" && Boolean(page.imageDataUrl)) ||
        Boolean(options?.cropImageDataUrl) ||
        Boolean(options?.engine);

      if (shouldRunDirect) {
        let imgUrl = options?.cropImageDataUrl || page.imageDataUrl;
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
              ocrVersion: (page.ocrVersion || 1) + 1,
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
            if (loadFolderConfig()) {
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
          } catch {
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
      if (updated && loadFolderConfig()) {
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
      if (loadFolderConfig()) {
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
      if (loadFolderConfig()) {
        await eraseLibraryFolderContents().catch(() => {});
      }
      saveFolderConfig(null);
      savePendingDeletesLocal([]);
      await eraseAllUserData();
      const books = await getAllBooks();
      set({
        books,
        settings: DEFAULT_SETTINGS,
        folderConfig: null,
        folderIssue: null,
        needsFolderSetup: false,
        failedCleanups: [],
        undoDeleteToast: null,
        deletePrompt: null,
        ocrStatuses: {},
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
