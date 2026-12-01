import { create } from "zustand";
import type {
  Book,
  BookHighlight,
  BookNote,
  BookPage,
  HighlightColor,
  ImportPreviewDraft,
  LanguageCode,
  OcrLanguageOverride,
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
  loadSettings,
  saveBook,
  saveSettings,
  updateBookProgress,
} from "../lib/storage";
import {
  commitImportPreviewToLibrary,
  createBookFromText,
  extractImageBookFromDataUrl,
  fileToPreviewDataUrl,
  prepareImportPreview,
  rescanPageOnDevice,
  runPreviewSampleOcr,
  type ExtractionProgress,
} from "../lib/documentExtractor";
import { PdfPasswordRequiredError } from "../lib/pdfConfig";
import { PdfOcrScheduler, type OcrSchedulerStatus } from "../lib/ocrScheduler";
import {
  HybridTtsController,
  registerMediaActionHandler,
  updateNativeMediaState,
  type TtsStateSnapshot,
} from "../lib/ttsEngine";
import {
  parseDocumentText,
  preprocessSentencesForTts,
} from "../lib/textProcessor";
import { recordReadingSeconds } from "../lib/readingTimer";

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
  passwordPrompt: { file: File; incorrectPassword: boolean } | null;
  toast: { id: number; message: string; tone: "info" | "success" | "error" } | null;
  playback: PlaybackState;
  ocrStatuses: Record<string, OcrSchedulerStatus>;
  legalRoute: "privacy" | "terms" | null;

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

  handleIncomingFile: (file: File, password?: string) => Promise<void>;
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
  playSentenceAt: (bookId: string, pageNumber: number, sentenceIndex: number, wordIndex?: number) => void;
  nextSentence: () => void;
  prevSentence: () => void;
  stopPlayback: () => void;
  setSleepTimer: (mode: SleepTimerMode) => void;

  deleteBooksByIds: (ids: string[]) => Promise<void>;
  toggleBookFinished: (bookId: string, finished?: boolean) => Promise<void>;
  updateBook: (updated: Book) => Promise<void>;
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

  ensureOcrScheduler: (bookId: string, priorityPage?: number) => PdfOcrScheduler | null;
  pauseOcr: (bookId: string) => void;
  resumeOcr: (bookId: string) => void;
  cancelOcr: (bookId: string) => void;
  ocrAllPagesNow: (bookId: string) => void;
  retryPageOcr: (bookId: string, pageNumber: number) => Promise<void>;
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
let lastProgressSavedAt = 0;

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

function mapOcrSpeed(q: ReaderSettings["ocrQuality"]): "fast" | "balanced" | "accurate" {
  return q || "balanced";
}

function syncMediaNotification(state: AppStoreState) {
  const { activeBookId, pageNumber, ttsState, hasActiveSession } = state.playback;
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
  useAppStore.setState((prev) => ({
    books: prev.books.map((b) =>
      b.id === activeBookId
        ? {
            ...b,
            lastRead: progress,
            isFinished: progressPct >= 99 ? true : b.isFinished,
            updatedAt: now,
          }
        : b
    ),
  }));
  void updateBookProgress(activeBookId, progress).catch(() => {});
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

    initApp: async () => {
      try {
        const books = await getAllBooks();
        set({ books, isLoadingLibrary: false });
      } catch {
        set({ isLoadingLibrary: false });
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
    },

    reloadBooks: async () => {
      const books = await getAllBooks();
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
        patch.autoOcr !== undefined
      ) {
        for (const sched of ocrSchedulers.values()) {
          if (patch.ocrQuality) sched.setSpeedMode(mapOcrSpeed(patch.ocrQuality));
          if (patch.ocrLanguageOverride) {
            sched.setOcrLanguageOverride(patch.ocrLanguageOverride);
          }
          if (patch.autoOcr !== undefined) sched.setAutoOcr(patch.autoOcr);
        }
      }
    },

    completeOnboarding: () => {
      get().updateSettings({ onboardingCompleted: true });
    },

    handleIncomingFile: async (file, password) => {
      set({ addSheetOpen: false });
      if (isImageFile(file) && !password) {
        try {
          const previewDataUrl = await fileToPreviewDataUrl(file, 1800);
          const baseTitle =
            file.name
              .replace(/\.[^.]+$/, "")
              .replace(/[_-]+/g, " ")
              .trim() || "Scanned Page";
          set({ cropPrompt: { imageDataUrl: previewDataUrl, title: baseTitle } });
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
        await saveBook(book);
        set((prev) => ({
          books: [book, ...prev.books],
          subScreen: { type: "reader", bookId: book.id, pageNumber: 1 },
          subScreenStack: [],
        }));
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
        const newBook = await commitImportPreviewToLibrary(draft);
        await saveBook(newBook);
        const startAutoOcr = draft.autoRunOcr;
        set((prev) => ({
          books: [newBook, ...prev.books],
          importPreviewDraft: null,
          subScreen: { type: "reader", bookId: newBook.id, pageNumber: 1 },
          subScreenStack: [],
        }));
        get().goToReaderPage(newBook.id, 1);
        if (startAutoOcr && newBook.pages.some((p) => p.isScanned && p.ocrStatus !== "done")) {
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
      await saveBook(newBook);
      set((prev) => ({
        books: [newBook, ...prev.books],
        addSheetOpen: false,
        subScreen: { type: "reader", bookId: newBook.id, pageNumber: 1 },
        subScreenStack: [],
      }));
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
          pageNumber !== undefined && pageNumber !== (book.lastRead?.pageIndex ?? 0) + 1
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
        st.playback.activeBookId !== bookId || st.playback.pageNumber !== bounded;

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

      // Prioritize OCR on current page if it is scanned & pending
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

      const ctrl = getOrCreateTtsController();
      if (sentences.length === 0) {
        const book = st.books.find((b) => b.id === activeBookId);
        if (book) {
          const rebuilt = buildSentencesForPage(
            book,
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
      if (ttsController) ttsController.stop();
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
      syncMediaNotification(get());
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

    deleteBooksByIds: async (ids) => {
      for (const id of ids) {
        const sched = ocrSchedulers.get(id);
        if (sched) {
          sched.dispose();
          ocrSchedulers.delete(id);
        }
        if (get().playback.activeBookId === id) {
          get().stopPlayback();
        }
        await deleteBook(id);
      }
      const idSet = new Set(ids);
      set((prev) => ({
        books: prev.books.filter((b) => !idSet.has(b.id)),
        subScreen:
          prev.subScreen?.type === "reader" && idSet.has(prev.subScreen.bookId)
            ? null
            : prev.subScreen,
      }));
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
      set((prev) => ({
        books: prev.books.map((b) => (b.id === bookId ? updated : b)),
      }));
    },

    updateBook: async (updated) => {
      await saveBook(updated);
      set((prev) => ({
        books: prev.books.map((b) => (b.id === updated.id ? updated : b)),
      }));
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
        highlights: (book.highlights || []).filter((h) => h.id !== highlightId),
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
            onPagesUpdated: (pages: BookPage[], primaryLanguage: LanguageCode) => {
              set((prev) => ({
                books: prev.books.map((b) =>
                  b.id === bookId
                    ? { ...b, pages, primaryLanguage, updatedAt: Date.now() }
                    : b
                ),
              }));
              const cur = get();
              if (
                cur.playback.activeBookId === bookId &&
                cur.playback.sentences.length === 0
              ) {
                const updatedBook = cur.books.find((b) => b.id === bookId);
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
          settings.autoOcr
        );
        ocrSchedulers.set(bookId, sched);
      } else {
        sched.syncBookPages(book.pages);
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
      const sched = ocrSchedulers.get(bookId) || get().ensureOcrScheduler(bookId);
      sched?.resume();
    },

    cancelOcr: (bookId) => {
      ocrSchedulers.get(bookId)?.cancel();
    },

    ocrAllPagesNow: (bookId) => {
      const sched = get().ensureOcrScheduler(bookId);
      sched?.startAllPendingNow();
    },

    retryPageOcr: async (bookId, pageNumber) => {
      const st = get();
      const book = st.books.find((b) => b.id === bookId);
      if (!book) return;
      const page = book.pages.find((p) => p.pageNumber === pageNumber);
      if (!page) return;

      if (book.sourceType === "image" && page.imageDataUrl) {
        const updatedPages = book.pages.map((p) =>
          p.pageNumber === pageNumber
            ? { ...p, ocrStatus: "processing" as const }
            : p
        );
        set((prev) => ({
          books: prev.books.map((b) =>
            b.id === bookId ? { ...b, pages: updatedPages } : b
          ),
        }));
        try {
          const res = await rescanPageOnDevice(
            page.imageDataUrl,
            st.settings.ocrLanguageOverride
          );
          const donePages = book.pages.map((p) =>
            p.pageNumber === pageNumber
              ? {
                  ...p,
                  text: res.text || p.text,
                  ocrStatus: "done" as const,
                  ocrNotes: res.notes,
                }
              : p
          );
          await st.updateBook({
            ...book,
            pages: donePages,
            primaryLanguage: res.language || book.primaryLanguage,
            updatedAt: Date.now(),
          });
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

      const resetPages = book.pages.map((p) =>
        p.pageNumber === pageNumber
          ? { ...p, ocrStatus: "pending" as const, text: "" }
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
      return count;
    },

    clearAllOcrCache: async () => {
      for (const sched of ocrSchedulers.values()) {
        sched.dispose();
      }
      ocrSchedulers.clear();
      const count = await clearOcrCacheForAllBooks();
      await get().reloadBooks();
      set({ ocrStatuses: {} });
      return count;
    },

    eraseAllData: async () => {
      get().stopPlayback();
      for (const sched of ocrSchedulers.values()) {
        sched.dispose();
      }
      ocrSchedulers.clear();
      await eraseAllUserData();
      const books = await getAllBooks();
      set({
        books,
        settings: DEFAULT_SETTINGS,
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
