import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowLeft,
  BookOpen,
  Bookmark,
  Brain,
  Check,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Download,
  Edit3,
  ExternalLink,
  Eye,
  FileText,
  Highlighter,
  Languages,
  Loader2,
  Moon,
  PanelLeft,
  Pause,
  Play,
  RefreshCw,
  Search,
  ShieldCheck,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  Smartphone,
  Stethoscope,
  StickyNote,
  Sun,
  Timer,
  Trash2,
  Volume2,
  WifiOff,
  X,
} from "lucide-react";
import { OriginalPageViewer } from "./OriginalPageViewer";
import { BackgroundPageCanvas } from "./BackgroundPageCanvas";
import { VoiceDiagnosticView } from "./VoiceDiagnosticView";
import { SelfLearningPanel } from "./SelfLearningPanel";
import { ComplianceCenterModal } from "./ComplianceCenterModal";
import { UrduVoiceGuideModal } from "./UrduVoiceGuideModal";
import type {
  Book,
  BookHighlight,
  BookNote,
  BookPage,
  DeviceVoiceStatus,
  LineSpacingMode,
  MonolingualCode,
  OcrLanguageOverride,
  PageBookmark,
  PageWidthMode,
  ReaderSettings,
  ReadingProgress,
  ReadingSurfaceMode,
  SentenceChunk,
  ThemeMode,
  UiLanguage,
} from "../types/book";
import {
  cleanPdfExtractedText,
  detectBookScriptSummary,
  detectLanguage,
  parseDocumentText,
  preprocessSentencesForTts,
} from "../lib/textProcessor";
import {
  HybridTtsController,
  inspectDeviceVoices,
  inspectDeviceVoicesAsync,
  openDeviceTtsSettings,
  registerMediaActionHandler,
} from "../lib/ttsEngine";
import {
  isLikelyOcrGibberish,
  rescanPageOnDevice,
} from "../lib/documentExtractor";
import { PdfOcrScheduler, type OcrSchedulerStatus } from "../lib/ocrScheduler";
import { learnFromPageEditDiff } from "../lib/adaptiveLearning";
import { useOnlineStatus } from "../lib/usePwa";
import {
  clearOcrCacheForAllBooks,
  exportBookDocument,
  getStorageUsageEstimate,
  type StorageUsageSummary,
} from "../lib/storage";
import { t } from "../lib/i18n";
import {
  formatDurationClock,
  formatMinutesLabel,
  loadReadingTimerStats,
  recordReadingSeconds,
  setDailyReadingGoal,
  subscribeReadingTimerStats,
  type ReadingTimerStats,
} from "../lib/readingTimer";
import { BrandMark } from "./BrandMark";

type ComplianceTab = "privacy" | "accessibility" | "licenses";
type SleepStopMode = "off" | "countdown" | "page" | "chapter";

interface ReaderViewProps {
  book: Book;
  initialPageNumber?: number;
  settings: ReaderSettings;
  onUpdateSettings: (next: ReaderSettings) => void;
  onBackToLibrary: () => void;
  onSaveProgress: (bookId: string, progress: ReadingProgress) => void;
  onUpdateBook: (updatedBook: Book) => Promise<void>;
  onOpenDeviceSetup?: (focus?: "permissions" | "voices") => void;
}

const SPEED_STEPS = [0.5, 0.75, 1.0, 1.25, 1.5, 2.0, 2.5, 3.0];

function resolveInitialPageIndex(book: Book, initialPageNumber?: number): number {
  if (typeof initialPageNumber === "number" && Number.isFinite(initialPageNumber)) {
    const byNum = book.pages.findIndex((p) => p.pageNumber === initialPageNumber);
    if (byNum >= 0) return byNum;
    return Math.max(0, Math.min(book.pages.length - 1, initialPageNumber - 1));
  }
  return Math.min(
    book.lastRead?.pageIndex || 0,
    Math.max(0, book.pages.length - 1)
  );
}

export const ReaderView: React.FC<ReaderViewProps> = ({
  book,
  initialPageNumber,
  settings,
  onUpdateSettings,
  onBackToLibrary,
  onSaveProgress,
  onUpdateBook,
  onOpenDeviceSetup,
}) => {
  const [localPages, setLocalPages] = useState<BookPage[]>(book.pages);
  const [currentPageIndex, setCurrentPageIndex] = useState(() =>
    resolveInitialPageIndex(book, initialPageNumber)
  );

  const currentPage = localPages[currentPageIndex] || localPages[0];

  const parsed = useMemo(() => {
    const pageText = currentPage?.text || "";
    const langHint =
      book.primaryLanguage || (pageText ? detectLanguage(pageText) : "mixed");
    return parseDocumentText(pageText, langHint);
  }, [currentPage?.text, book.primaryLanguage]);

  const [learningVersion, setLearningVersion] = useState(0);
  const isOnline = useOnlineStatus();

  const ttsPreparedSentences = useMemo(
    () =>
      preprocessSentencesForTts(
        parsed.sentences,
        Boolean(settings.stripDiacriticsForSpeech)
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [parsed.sentences, learningVersion, settings.stripDiacriticsForSpeech]
  );

  const [isPlaying, setIsPlaying] = useState(false);
  const [isLoadingAudio, setIsLoadingAudio] = useState(false);
  const [activeSentenceIdx, setActiveSentenceIdx] = useState(
    initialPageNumber !== undefined ? 0 : book.lastRead?.sentenceIndex || 0
  );
  // -1 means no specific word highlighted yet until genuine OS boundary fires
  const [activeWordIdx, setActiveWordIdx] = useState(-1);
  const [notice, setNotice] = useState<string | null>(null);
  const [voiceStatus, setVoiceStatus] = useState<DeviceVoiceStatus>(() =>
    inspectDeviceVoices()
  );

  const [ocrStatus, setOcrStatus] = useState<OcrSchedulerStatus>({
    totalPages: book.pages.length,
    donePages: book.pages.filter((p) => !p.isScanned || p.ocrStatus === "done")
      .length,
    pendingPages: book.pages.filter(
      (p) => p.isScanned && p.ocrStatus !== "done"
    ).length,
    processingPage: null,
    isPaused: false,
    isRunning: false,
    cancelled: false,
    mode: "local-ocr",
  });

  // WPS / Adobe workspace panes
  const [showLeftPane, setShowLeftPane] = useState(() =>
    typeof window !== "undefined"
      ? window.innerWidth >= 1024 && book.pages.length > 1
      : false
  );
  const [leftPaneTab, setLeftPaneTab] = useState<"pages" | "notes" | "find">(
    "pages"
  );
  const [showBookmarkedOnly, setShowBookmarkedOnly] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [showInspector, setShowInspector] = useState(false);
  const [showDiagnosticOverlay, setShowDiagnosticOverlay] = useState(false);
  const [showLearningModal, setShowLearningModal] = useState(false);
  const [showUrduGuide, setShowUrduGuide] = useState(false);
  const [complianceTab, setComplianceTab] = useState<ComplianceTab | null>(
    null
  );
  const [storageSummary, setStorageSummary] =
    useState<StorageUsageSummary | null>(null);
  const [clearingOcrCache, setClearingOcrCache] = useState(false);
  const [srAnnouncement, setSrAnnouncement] = useState("");
  const [showEditModal, setShowEditModal] = useState(false);
  const [showBookmarkModal, setShowBookmarkModal] = useState(false);
  const [bookmarkLabelInput, setBookmarkLabelInput] = useState("");
  const [showTimerModal, setShowTimerModal] = useState(false);
  const [readingStats, setReadingStats] = useState<ReadingTimerStats>(() =>
    loadReadingTimerStats()
  );
  const [sessionSeconds, setSessionSeconds] = useState(0);
  const [sleepStopMode, setSleepStopMode] = useState<SleepStopMode>("off");
  const [countdownRemainingSec, setCountdownRemainingSec] = useState<
    number | null
  >(null);
  const [countdownTotalSec, setCountdownTotalSec] = useState<number | null>(
    null
  );
  const [pauseAudioOnTimerEnd, setPauseAudioOnTimerEnd] = useState(true);
  const [jumpInput, setJumpInput] = useState(String(currentPageIndex + 1));
  const [noteInput, setNoteInput] = useState("");

  const [editedPages, setEditedPages] = useState<BookPage[]>(book.pages);
  const [editingPageIdx, setEditingPageIdx] = useState(currentPageIndex);
  const [onDemandPreviewUrl, setOnDemandPreviewUrl] = useState<string | null>(
    null
  );
  const [rescanningPageIdx, setRescanningPageIdx] = useState<number | null>(
    null
  );
  const [editError, setEditError] = useState<string | null>(null);
  const [dismissedOfflineBanner, setDismissedOfflineBanner] = useState(false);
  const [dismissedOcrErrorMsg, setDismissedOcrErrorMsg] = useState<
    string | null
  >(null);

  const [manualScrollPaused, setManualScrollPaused] = useState(false);
  const manualScrollTimerRef = useRef<number | null>(null);
  const deskScrollRef = useRef<HTMLDivElement | null>(null);
  const transcriptStripRef = useRef<HTMLDivElement | null>(null);
  const ttsRef = useRef<HybridTtsController | null>(null);
  const schedulerRef = useRef<PdfOcrScheduler | null>(null);
  const progressTimerRef = useRef<number | null>(null);
  const pendingAutoPlayPageRef = useRef<number | null>(null);

  const latestPosRef = useRef({
    pageIndex: currentPageIndex,
    sentenceIndex: activeSentenceIdx,
    wordIndexInSentence: activeWordIdx,
  });
  latestPosRef.current = {
    pageIndex: currentPageIndex,
    sentenceIndex: activeSentenceIdx,
    wordIndexInSentence: activeWordIdx,
  };
  const localPagesRef = useRef(localPages);
  localPagesRef.current = localPages;
  const currentPageIndexRef = useRef(currentPageIndex);
  currentPageIndexRef.current = currentPageIndex;
  const isPlayingRef = useRef(isPlaying);
  isPlayingRef.current = isPlaying;
  const pauseOnTimerEndRef = useRef(pauseAudioOnTimerEnd);
  pauseOnTimerEndRef.current = pauseAudioOnTimerEnd;
  const sleepStopModeRef = useRef<SleepStopMode>(sleepStopMode);
  sleepStopModeRef.current = sleepStopMode;
  const pendingTimerSecRef = useRef(0);
  const countdownRemainingRef = useRef<number | null>(null);
  const lastActivityRef = useRef(Date.now());

  // Subscribe to reading timer stats & track active session + countdown
  useEffect(() => {
    return subscribeReadingTimerStats(setReadingStats);
  }, []);

  useEffect(() => {
    const bumpActivity = () => {
      lastActivityRef.current = Date.now();
    };
    window.addEventListener("pointerdown", bumpActivity, { passive: true });
    window.addEventListener("keydown", bumpActivity, { passive: true });
    window.addEventListener("wheel", bumpActivity, { passive: true });

    const interval = window.setInterval(() => {
      const isActiveReader =
        typeof document !== "undefined" &&
        document.visibilityState === "visible" &&
        (isPlayingRef.current || Date.now() - lastActivityRef.current < 90_000);

      if (isActiveReader) {
        setSessionSeconds((s) => s + 1);
        pendingTimerSecRef.current += 1;
        if (pendingTimerSecRef.current >= 5) {
          const updated = recordReadingSeconds(pendingTimerSecRef.current);
          pendingTimerSecRef.current = 0;
          setReadingStats(updated);
        }
      }

      if (countdownRemainingRef.current !== null) {
        if (countdownRemainingRef.current <= 1) {
          countdownRemainingRef.current = null;
          setCountdownRemainingSec(null);
          setCountdownTotalSec(null);
          if (pauseOnTimerEndRef.current) {
            ttsRef.current?.pause();
          }
          setNotice(
            "Reading timer finished — paused playback and saved your progress."
          );
          setSrAnnouncement("Reading timer finished.");
        } else {
          countdownRemainingRef.current -= 1;
          setCountdownRemainingSec(countdownRemainingRef.current);
        }
      }
    }, 1000);

    return () => {
      window.removeEventListener("pointerdown", bumpActivity);
      window.removeEventListener("keydown", bumpActivity);
      window.removeEventListener("wheel", bumpActivity);
      window.clearInterval(interval);
      if (pendingTimerSecRef.current > 0) {
        recordReadingSeconds(pendingTimerSecRef.current);
        pendingTimerSecRef.current = 0;
      }
    };
  }, []);

  // Refresh device voices + listen for resume from Android TTS Settings
  useEffect(() => {
    const refreshVoices = () => {
      setVoiceStatus(inspectDeviceVoices());
      void inspectDeviceVoicesAsync(1200).then((v) => setVoiceStatus(v));
    };
    refreshVoices();
    window.addEventListener("kitabsunoResume", refreshVoices);
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.addEventListener("voiceschanged", refreshVoices);
    }
    return () => {
      window.removeEventListener("kitabsunoResume", refreshVoices);
      if (typeof window !== "undefined" && "speechSynthesis" in window) {
        window.speechSynthesis.removeEventListener(
          "voiceschanged",
          refreshVoices
        );
      }
    };
  }, []);

  // Refresh storage stats when Inspector opens
  useEffect(() => {
    if (showInspector) {
      void getStorageUsageEstimate().then(setStorageSummary);
    }
  }, [showInspector]);

  // Sync pages when opening a different book or jumping to a bookmarked page
  useEffect(() => {
    setLocalPages(book.pages);
    setEditedPages(book.pages);
    const startPage = resolveInitialPageIndex(book, initialPageNumber);
    setCurrentPageIndex(startPage);
    setEditingPageIdx(startPage);
    setActiveWordIdx(-1);
    if (initialPageNumber !== undefined) {
      setActiveSentenceIdx(0);
    }
  }, [book.id, initialPageNumber]);

  // Background Priority + Queued On-Device OCR Scheduler for scanned PDFs
  useEffect(() => {
    const hasPending = book.pages.some(
      (p) =>
        p.isScanned &&
        (p.ocrStatus === "pending" ||
          p.ocrStatus === "processing" ||
          p.ocrStatus === "error")
    );
    if (!hasPending && !book.hasStoredPdfBlob) return;

    const scheduler = new PdfOcrScheduler(
      book,
      settings.ocrSpeedMode,
      {
        onPagesUpdated: (updatedPages) => {
          setLocalPages(updatedPages);
          setEditedPages(updatedPages);
        },
        onStatusChange: (status) => setOcrStatus(status),
      },
      settings.ocrLanguageOverride,
      settings.autoOcr
    );

    schedulerRef.current = scheduler;

    return () => {
      scheduler.dispose();
      schedulerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book.id]);

  useEffect(() => {
    schedulerRef.current?.setSpeedMode(settings.ocrSpeedMode);
  }, [settings.ocrSpeedMode]);

  useEffect(() => {
    schedulerRef.current?.setOcrLanguageOverride(settings.ocrLanguageOverride);
  }, [settings.ocrLanguageOverride]);

  useEffect(() => {
    schedulerRef.current?.setAutoOcr(settings.autoOcr);
  }, [settings.autoOcr]);

  // Screen Wake Lock during active playback (mobile-friendly reading)
  useEffect(() => {
    if (
      !isPlaying ||
      settings.keepScreenAwake === false ||
      typeof navigator === "undefined" ||
      !("wakeLock" in navigator)
    ) {
      return;
    }

    let sentinel: WakeLockSentinel | null = null;
    let cancelled = false;

    const acquireLock = async () => {
      try {
        const nav = navigator as Navigator & {
          wakeLock?: { request: (type: "screen") => Promise<WakeLockSentinel> };
        };
        if (!nav.wakeLock || cancelled) return;
        sentinel = await nav.wakeLock.request("screen");
      } catch {
        // Ignore if battery saver / browser denies wakeLock
      }
    };

    const handleVisibility = () => {
      if (document.visibilityState === "visible" && !cancelled) {
        void acquireLock();
      }
    };

    void acquireLock();
    document.addEventListener("visibilitychange", handleVisibility);

    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", handleVisibility);
      if (sentinel) {
        sentinel.release().catch(() => {});
        sentinel = null;
      }
    };
  }, [isPlaying, settings.keepScreenAwake]);

  // Optional native notification when multi-page OCR completes
  const prevOcrDoneRef = useRef<number>(ocrStatus.donePages);
  useEffect(() => {
    const prev = prevOcrDoneRef.current;
    prevOcrDoneRef.current = ocrStatus.donePages;
    if (
      ocrStatus.totalPages > 1 &&
      prev < ocrStatus.totalPages &&
      ocrStatus.donePages === ocrStatus.totalPages &&
      settings.notifyOcrComplete &&
      typeof window !== "undefined" &&
      "Notification" in window &&
      Notification.permission === "granted"
    ) {
      try {
        new Notification("KitabSuno OCR Complete", {
          body: `${book.title} — all ${ocrStatus.totalPages} pages are ready offline.`,
          icon: "/pwa-192x192.png",
        });
      } catch {
        // Ignore browser notification restrictions
      }
    }
  }, [
    ocrStatus.donePages,
    ocrStatus.totalPages,
    settings.notifyOcrComplete,
    book.title,
  ]);

  const missingUrduVoice = useMemo(() => {
    if (voiceStatus.hasUrduVoice) return false;
    return (
      book.primaryLanguage === "ur" ||
      book.primaryLanguage === "mixed" ||
      parsed.primaryLanguage === "ur"
    );
  }, [voiceStatus.hasUrduVoice, book.primaryLanguage, parsed.primaryLanguage]);

  const computeBookProgressPct = (
    pIdx: number,
    sIdx: number,
    wIdx: number
  ): number => {
    const totalPages = Math.max(1, localPagesRef.current.length);
    let withinPageRatio = 0;
    if (parsed.totalWords > 0 && parsed.sentences.length > 0) {
      const sentence = parsed.sentences[sIdx];
      const safeWordIdx = Math.max(0, wIdx);
      const token = sentence?.words[safeWordIdx] || sentence?.words[0];
      if (token) {
        withinPageRatio = (token.globalWordIndex + 1) / parsed.totalWords;
      }
    }
    const rawPct = Math.round(((pIdx + withinPageRatio) / totalPages) * 100);
    if (pIdx > 0 || sIdx > 0 || wIdx > 0) {
      return Math.min(100, Math.max(1, rawPct));
    }
    return Math.min(100, rawPct);
  };

  // Initialize HybridTtsController + Media Controls + Background Cursor Persistence
  useEffect(() => {
    const controller = new HybridTtsController(
      ttsPreparedSentences,
      {
        playbackRate: settings.playbackRate,
        pitch: settings.pitch,
        volume: settings.volume,
        stripDiacriticsForSpeech: Boolean(settings.stripDiacriticsForSpeech),
        preferredVoices: settings.preferredVoices,
      },
      (snapshot) => {
        setIsPlaying(snapshot.isPlaying);
        setIsLoadingAudio(snapshot.isBuffering);
        setActiveSentenceIdx(snapshot.activeSentenceIdx);
        setActiveWordIdx(snapshot.activeWordIdx);
        if (snapshot.fallbackNotice) {
          setNotice(snapshot.fallbackNotice);
        }
        latestPosRef.current = {
          pageIndex: currentPageIndexRef.current,
          sentenceIndex: snapshot.activeSentenceIdx,
          wordIndexInSentence: snapshot.activeWordIdx,
        };
      },
      () => {
        const curIdx = currentPageIndexRef.current;
        const curPageNum = localPagesRef.current[curIdx]?.pageNumber || curIdx + 1;

        if (sleepStopModeRef.current === "page") {
          setSleepStopMode("off");
          sleepStopModeRef.current = "off";
          setNotice(`Sleep timer: stopped at end of Page ${curPageNum}.`);
          setSrAnnouncement("Playback stopped at end of page.");
          return;
        }

        const total = localPagesRef.current.length;
        if (curIdx + 1 < total) {
          const nextIdx = curIdx + 1;
          const nextPageNum = localPagesRef.current[nextIdx]?.pageNumber || nextIdx + 1;

          if (
            sleepStopModeRef.current === "chapter" &&
            (book.chapters || []).some((ch) => ch.pageNumber === nextPageNum)
          ) {
            setSleepStopMode("off");
            sleepStopModeRef.current = "off";
            setNotice(`Sleep timer: stopped at end of chapter (Page ${curPageNum}).`);
            setSrAnnouncement("Playback stopped at end of chapter.");
            return;
          }

          pendingAutoPlayPageRef.current = nextIdx;
          setCurrentPageIndex(nextIdx);
          setActiveSentenceIdx(0);
          setActiveWordIdx(-1);
          deskScrollRef.current?.scrollTo({ top: 0, behavior: "smooth" });
        } else {
          onSaveProgress(book.id, {
            pageIndex: curIdx,
            sentenceIndex: Math.max(0, parsed.sentences.length - 1),
            wordIndexInSentence: -1,
            progressPct: 100,
            updatedAt: Date.now(),
          });
        }
      }
    );

    const safeS = Math.min(
      book.lastRead?.sentenceIndex || 0,
      Math.max(0, ttsPreparedSentences.length - 1)
    );
    controller.setCursorSilently(safeS, -1);
    ttsRef.current = controller;

    const unregisterMedia = registerMediaActionHandler((action) => {
      if (action === "play") {
        controller.togglePlayPause();
      } else if (action === "pause") {
        controller.pause();
      } else if (action === "next") {
        controller.nextSentence();
      } else if (action === "prev") {
        controller.prevSentence();
      } else if (action === "stop") {
        controller.stop();
      }
    });

    const flushCursorNow = () => {
      const pos = latestPosRef.current;
      const pct = computeBookProgressPct(
        pos.pageIndex,
        pos.sentenceIndex,
        pos.wordIndexInSentence
      );
      onSaveProgress(book.id, {
        pageIndex: pos.pageIndex,
        sentenceIndex: pos.sentenceIndex,
        wordIndexInSentence: Math.max(0, pos.wordIndexInSentence),
        progressPct: pct,
        updatedAt: Date.now(),
      });
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        flushCursorNow();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pagehide", flushCursorNow);

    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pagehide", flushCursorNow);
      unregisterMedia();
      if (progressTimerRef.current !== null) {
        window.clearTimeout(progressTimerRef.current);
      }
      flushCursorNow();
      controller.dispose();
      ttsRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book.id]);

  // Keep Android foreground media notification synced with play state & page
  useEffect(() => {
    const mediaBridge = (
      window as unknown as {
        KitabSunoMedia?: {
          updateState?: (
            title: string,
            subtitle: string,
            isPlaying: boolean
          ) => void;
        };
      }
    ).KitabSunoMedia;
    if (mediaBridge && typeof mediaBridge.updateState === "function") {
      try {
        mediaBridge.updateState(
          book.title,
          `Page ${currentPage?.pageNumber || currentPageIndex + 1} of ${localPages.length}`,
          isPlaying
        );
      } catch {
        // Ignore bridge call if outside Android
      }
    }
  }, [book.title, currentPage?.pageNumber, currentPageIndex, localPages.length, isPlaying]);

  // Update TTS sentences when page changes or OCR finishes
  useEffect(() => {
    if (!ttsRef.current) return;
    ttsRef.current.setSentences(ttsPreparedSentences);

    if (
      pendingAutoPlayPageRef.current === currentPageIndex &&
      ttsPreparedSentences.length > 0 &&
      currentPage?.ocrStatus !== "pending" &&
      currentPage?.ocrStatus !== "processing"
    ) {
      pendingAutoPlayPageRef.current = null;
      ttsRef.current.playFrom(0, 0);
    }
  }, [ttsPreparedSentences, currentPageIndex, currentPage?.ocrStatus]);

  // Whenever user switches to a page that is pending OCR, prioritize it immediately
  useEffect(() => {
    if (!currentPage) return;
    if (
      currentPage.ocrStatus === "pending" ||
      currentPage.ocrStatus === "error"
    ) {
      schedulerRef.current?.prioritizePage(currentPage.pageNumber);
    }
    setJumpInput(String(currentPageIndex + 1));
  }, [book.id, currentPageIndex, currentPage?.pageNumber, currentPage?.ocrStatus]);

  // Update playback rate / pitch / volume / preferred voices live
  useEffect(() => {
    ttsRef.current?.updateConfig({
      playbackRate: settings.playbackRate,
      pitch: settings.pitch,
      volume: settings.volume,
      stripDiacriticsForSpeech: Boolean(settings.stripDiacriticsForSpeech),
      preferredVoices: settings.preferredVoices,
    });
  }, [
    settings.playbackRate,
    settings.pitch,
    settings.volume,
    settings.stripDiacriticsForSpeech,
    settings.preferredVoices,
  ]);

  // Debounced progress saving
  useEffect(() => {
    const targetBookId = book.id;
    if (progressTimerRef.current !== null) {
      window.clearTimeout(progressTimerRef.current);
    }
    progressTimerRef.current = window.setTimeout(() => {
      progressTimerRef.current = null;
      const pct = computeBookProgressPct(
        currentPageIndex,
        activeSentenceIdx,
        activeWordIdx
      );
      onSaveProgress(targetBookId, {
        pageIndex: currentPageIndex,
        sentenceIndex: activeSentenceIdx,
        wordIndexInSentence: Math.max(0, activeWordIdx),
        progressPct: pct,
        updatedAt: Date.now(),
      });
    }, 700);
    return () => {
      if (progressTimerRef.current !== null) {
        window.clearTimeout(progressTimerRef.current);
        progressTimerRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentPageIndex, activeSentenceIdx, activeWordIdx, book.id]);

  // Load original scan preview on demand when Edit Modal opens
  useEffect(() => {
    if (!showEditModal) {
      setOnDemandPreviewUrl(null);
      return;
    }
    const targetPage = editedPages[editingPageIdx];
    if (!targetPage) return;
    if (targetPage.imageDataUrl) {
      setOnDemandPreviewUrl(targetPage.imageDataUrl);
      return;
    }
    if (book.hasStoredPdfBlob && schedulerRef.current) {
      let cancelled = false;
      schedulerRef.current
        .renderPagePreview(targetPage.pageNumber)
        .then((url) => {
          if (!cancelled) setOnDemandPreviewUrl(url);
        });
      return () => {
        cancelled = true;
      };
    }
  }, [showEditModal, editingPageIdx, editedPages, book.hasStoredPdfBlob]);

  // Smart Auto-Scroll inside Reading Desk (falls back cleanly to active sentence when word boundaries aren't emitted)
  const activeWordToken =
    activeWordIdx >= 0
      ? parsed.sentences[activeSentenceIdx]?.words[activeWordIdx]
      : undefined;
  const activeWordId = activeWordToken?.id;
  const activeSentenceDomId = parsed.sentences[activeSentenceIdx]?.id;

  useEffect(() => {
    if (
      !isPlaying ||
      !settings.autoScroll ||
      manualScrollPaused ||
      (!activeWordId && !activeSentenceDomId)
    ) {
      return;
    }
    const el = activeWordId
      ? document.querySelector<HTMLElement>(`[data-word-id="${activeWordId}"]`)
      : document.querySelector<HTMLElement>(
          `[data-sentence-id="${activeSentenceDomId}"]`
        );
    if (!el) return;
    const desk = deskScrollRef.current;
    if (desk) {
      const deskRect = desk.getBoundingClientRect();
      const elRect = el.getBoundingClientRect();
      if (
        elRect.top < deskRect.top + deskRect.height * 0.18 ||
        elRect.bottom > deskRect.bottom - deskRect.height * 0.22
      ) {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    } else {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [
    activeWordId,
    activeSentenceDomId,
    isPlaying,
    settings.autoScroll,
    manualScrollPaused,
  ]);

  const handleUserScrollIntent = () => {
    if (!isPlaying || !settings.autoScroll) return;
    setManualScrollPaused(true);
    if (manualScrollTimerRef.current !== null) {
      window.clearTimeout(manualScrollTimerRef.current);
    }
    manualScrollTimerRef.current = window.setTimeout(() => {
      setManualScrollPaused(false);
    }, 4500);
  };

  const handleJumpToCenter = () => {
    setManualScrollPaused(false);
    const el = activeWordId
      ? document.querySelector<HTMLElement>(`[data-word-id="${activeWordId}"]`)
      : activeSentenceDomId
        ? document.querySelector<HTMLElement>(
            `[data-sentence-id="${activeSentenceDomId}"]`
          )
        : null;
    el?.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  const handleGoToPage = (targetIdx: number) => {
    const clamped = Math.max(0, Math.min(localPages.length - 1, targetIdx));
    if (clamped === currentPageIndex) return;
    ttsRef.current?.pause();
    pendingAutoPlayPageRef.current = null;
    setCurrentPageIndex(clamped);
    setActiveSentenceIdx(0);
    setActiveWordIdx(-1);
    ttsRef.current?.setCursorSilently(0, -1);
    deskScrollRef.current?.scrollTo({ top: 0, behavior: "smooth" });
  };

  const currentPageNum = currentPage?.pageNumber || currentPageIndex + 1;
  const bookmarkItemsMap = useMemo(() => {
    const map = new Map<number, PageBookmark>();
    for (const item of book.bookmarkItems || []) {
      map.set(item.pageNumber, item);
    }
    for (const pgNum of book.bookmarks || []) {
      if (!map.has(pgNum)) {
        const pg = localPages.find((p) => p.pageNumber === pgNum);
        map.set(pgNum, {
          pageNumber: pgNum,
          excerpt: (pg?.text || "").replace(/\s+/g, " ").trim().slice(0, 140),
          createdAt: book.updatedAt || book.createdAt,
        });
      }
    }
    return map;
  }, [book.bookmarkItems, book.bookmarks, book.updatedAt, book.createdAt, localPages]);

  const bookmarksSet = useMemo(
    () => new Set<number>(Array.from(bookmarkItemsMap.keys())),
    [bookmarkItemsMap]
  );
  const currentBookmarkItem = bookmarkItemsMap.get(currentPageNum);
  const isCurrentPageBookmarked = bookmarksSet.has(currentPageNum);

  const suggestBookmarkLabel = () => {
    if (currentBookmarkItem?.label) return currentBookmarkItem.label;
    const firstLine = (currentPage?.text || "")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.length > 2);
    if (firstLine && firstLine.length <= 64) return firstLine;
    if (firstLine) return `${firstLine.slice(0, 58).trim()}...`;
    return `Page ${currentPageNum}`;
  };

  const savePageBookmark = async (customLabel?: string) => {
    const trimmed = (customLabel || "").trim();
    const excerpt = (currentPage?.text || "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 150);
    const nextMap = new Map(bookmarkItemsMap);
    nextMap.set(currentPageNum, {
      pageNumber: currentPageNum,
      label: trimmed || `Page ${currentPageNum}`,
      excerpt,
      createdAt: currentBookmarkItem?.createdAt || Date.now(),
    });
    const nextItems = Array.from(nextMap.values()).sort(
      (a, b) => a.pageNumber - b.pageNumber
    );
    await onUpdateBook({
      ...book,
      pages: localPagesRef.current,
      bookmarks: nextItems.map((i) => i.pageNumber),
      bookmarkItems: nextItems,
      updatedAt: Date.now(),
    });
    setSrAnnouncement(
      `Saved bookmark for page ${currentPageNum}${trimmed ? `: ${trimmed}` : ""}`
    );
  };

  const removePageBookmark = async (pageNum = currentPageNum) => {
    const nextMap = new Map(bookmarkItemsMap);
    nextMap.delete(pageNum);
    const nextItems = Array.from(nextMap.values()).sort(
      (a, b) => a.pageNumber - b.pageNumber
    );
    await onUpdateBook({
      ...book,
      pages: localPagesRef.current,
      bookmarks: nextItems.map((i) => i.pageNumber),
      bookmarkItems: nextItems,
      updatedAt: Date.now(),
    });
    setSrAnnouncement(`Removed bookmark from page ${pageNum}`);
  };

  const handleToggleBookmark = async () => {
    if (isCurrentPageBookmarked) {
      await removePageBookmark(currentPageNum);
    } else {
      await savePageBookmark(suggestBookmarkLabel());
    }
  };

  const openBookmarkModal = () => {
    setBookmarkLabelInput(suggestBookmarkLabel());
    setShowBookmarkModal(true);
  };

  // Keyboard shortcuts for desktop PDF reading & WCAG accessibility
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        target?.isContentEditable ||
        showEditModal ||
        showBookmarkModal ||
        Boolean(complianceTab) ||
        Boolean(document.querySelector('[role="dialog"][aria-modal="true"]'))
      ) {
        return;
      }
      if (e.key === "PageDown" || (e.key === "ArrowRight" && !e.altKey)) {
        if (currentPageIndexRef.current < localPagesRef.current.length - 1) {
          e.preventDefault();
          handleGoToPage(currentPageIndexRef.current + 1);
        }
      } else if (e.key === "PageUp" || (e.key === "ArrowLeft" && !e.altKey)) {
        if (currentPageIndexRef.current > 0) {
          e.preventDefault();
          handleGoToPage(currentPageIndexRef.current - 1);
        }
      } else if (e.key === " ") {
        e.preventDefault();
        ttsRef.current?.togglePlayPause();
      } else if (e.key.toLowerCase() === "b" && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        void handleToggleBookmark();
      } else if (e.key === "?") {
        e.preventDefault();
        setComplianceTab("accessibility");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    showEditModal,
    showBookmarkModal,
    complianceTab,
    currentPageNum,
    book.bookmarks,
    book.bookmarkItems,
  ]);

  const handleCycleSpeed = () => {
    const idx = SPEED_STEPS.indexOf(settings.playbackRate);
    const nextRate = SPEED_STEPS[(idx + 1) % SPEED_STEPS.length];
    onUpdateSettings({ ...settings, playbackRate: nextRate });
  };

  const handleScrub = (e: React.ChangeEvent<HTMLInputElement>) => {
    const pct = Number(e.target.value);
    if (parsed.sentences.length === 0) return;
    const targetGlobalIdx = Math.min(
      parsed.totalWords - 1,
      Math.floor((pct / 100) * parsed.totalWords)
    );
    for (const s of parsed.sentences) {
      const found = s.words.find((w) => w.globalWordIndex >= targetGlobalIdx);
      if (found) {
        if (isPlaying) {
          ttsRef.current?.playFrom(s.sentenceIndex, found.wordIndexInSentence);
        } else {
          ttsRef.current?.setCursorSilently(
            s.sentenceIndex,
            found.wordIndexInSentence
          );
        }
        break;
      }
    }
  };

  const handleRescanPage = async (pageIdx: number) => {
    const page = editedPages[pageIdx];
    const previewUrl = page?.imageDataUrl || onDemandPreviewUrl;
    if (!page || !previewUrl) return;
    setRescanningPageIdx(pageIdx);
    setEditError(null);
    try {
      const cleanSample = localPages
        .filter(
          (p) =>
            p.ocrStatus === "done" &&
            p.text &&
            !p.text.startsWith("[") &&
            !isLikelyOcrGibberish(p.text)
        )
        .slice(0, 4)
        .map((p) => p.text)
        .join("\n");
      const rescanHint =
        settings.ocrLanguageOverride && settings.ocrLanguageOverride !== "auto"
          ? settings.ocrLanguageOverride
          : cleanSample.trim().length >= 40
            ? detectLanguage(cleanSample, book.primaryLanguage)
            : book.primaryLanguage === "ur" || book.primaryLanguage === "ar"
              ? book.primaryLanguage
              : "mixed";
      const res = await rescanPageOnDevice(previewUrl, rescanHint);
      setEditedPages((prev) =>
        prev.map((p, idx) =>
          idx === pageIdx
            ? {
                ...p,
                text: res.text || p.text,
                ocrStatus: "done",
                ocrNotes: res.notes,
              }
            : p
        )
      );
    } catch (err) {
      setEditError(
        err instanceof Error ? err.message : "Could not re-scan page locally."
      );
    } finally {
      setRescanningPageIdx(null);
    }
  };

  const handleSaveEdits = async () => {
    ttsRef.current?.pause();

    let totalLearned = 0;
    for (let i = 0; i < editedPages.length; i++) {
      const prevText = localPages[i]?.text || "";
      const nextText = editedPages[i]?.text || "";
      if (prevText !== nextText) {
        totalLearned += learnFromPageEditDiff(prevText, nextText);
      }
    }
    if (totalLearned > 0) {
      setLearningVersion((v) => v + 1);
      setNotice(
        `Saved ${totalLearned} OCR word correction${
          totalLearned === 1 ? "" : "s"
        } locally.`
      );
    }

    setLocalPages(editedPages);
    schedulerRef.current?.syncBookPages(editedPages);
    const previewText = editedPages
      .filter((p) => p.text)
      .slice(0, 5)
      .map((p) => p.text.trim())
      .join("\n\n");
    const updatedBook: Book = {
      ...book,
      pages: editedPages,
      rawText: previewText.slice(0, 1200) || book.rawText,
      primaryLanguage: previewText
        ? detectLanguage(previewText)
        : book.primaryLanguage,
      updatedAt: Date.now(),
    };
    await onUpdateBook(updatedBook);
    setShowEditModal(false);
  };

  const handleToggleSentenceHighlight = async (
    sentence: SentenceChunk,
    color: "yellow" | "green" | "blue"
  ) => {
    const existing = book.highlights || [];
    const match = existing.find(
      (h) =>
        h.pageNumber === currentPageNum &&
        h.sentenceIndex === sentence.sentenceIndex
    );
    let nextHighlights: BookHighlight[];
    if (match && match.color === color) {
      nextHighlights = existing.filter((h) => h.id !== match.id);
    } else if (match) {
      nextHighlights = existing.map((h) =>
        h.id === match.id ? { ...h, color } : h
      );
    } else {
      nextHighlights = [
        ...existing,
        {
          id: `hl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          pageNumber: currentPageNum,
          sentenceIndex: sentence.sentenceIndex,
          text: sentence.text.slice(0, 180),
          color,
          createdAt: Date.now(),
        },
      ];
    }
    await onUpdateBook({
      ...book,
      pages: localPagesRef.current,
      highlights: nextHighlights,
      updatedAt: Date.now(),
    });
  };

  const handleSavePageNote = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = noteInput.trim();
    if (!trimmed) return;
    const now = Date.now();
    const newNote: BookNote = {
      id: `note-${now}-${Math.random().toString(36).slice(2, 6)}`,
      pageNumber: currentPageNum,
      text: trimmed,
      excerpt: activeSentence?.text.slice(0, 120),
      createdAt: now,
      updatedAt: now,
    };
    await onUpdateBook({
      ...book,
      pages: localPagesRef.current,
      notes: [newNote, ...(book.notes || [])],
      updatedAt: now,
    });
    setNoteInput("");
  };

  const handleDeletePageNote = async (noteId: string) => {
    await onUpdateBook({
      ...book,
      pages: localPagesRef.current,
      notes: (book.notes || []).filter((n) => n.id !== noteId),
      updatedAt: Date.now(),
    });
  };

  const handleDeleteHighlight = async (hlId: string) => {
    await onUpdateBook({
      ...book,
      pages: localPagesRef.current,
      highlights: (book.highlights || []).filter((h) => h.id !== hlId),
      updatedAt: Date.now(),
    });
  };

  const findResults = useMemo(() => {
    const q = findQuery.trim().toLowerCase();
    if (!q) return [];
    const matches: Array<{
      pageIndex: number;
      pageNumber: number;
      snippet: string;
    }> = [];
    for (let idx = 0; idx < localPages.length; idx++) {
      const txt = localPages[idx].text || "";
      const pos = txt.toLowerCase().indexOf(q);
      if (pos >= 0) {
        const start = Math.max(0, pos - 32);
        const end = Math.min(txt.length, pos + q.length + 64);
        matches.push({
          pageIndex: idx,
          pageNumber: localPages[idx].pageNumber,
          snippet: txt.slice(start, end).replace(/\s+/g, " ").trim(),
        });
      }
    }
    return matches;
  }, [findQuery, localPages]);

  const pageProgressPct =
    parsed.totalWords > 0 && activeWordToken
      ? Math.min(
          100,
          Math.round(
            ((activeWordToken.globalWordIndex + 1) / parsed.totalWords) * 100
          )
        )
      : 0;
  const bookProgressPct = computeBookProgressPct(
    currentPageIndex,
    activeSentenceIdx,
    activeWordIdx
  );

  const getParagraphFontClass = (lang: string, dir: "rtl" | "ltr") => {
    if (lang === "ur") {
      return settings.urduFont === "nastaliq"
        ? "font-urdu-nastaliq"
        : "font-arabic-naskh";
    }
    if (lang === "ar") {
      return "font-arabic-naskh";
    }
    if (lang === "mixed") {
      return dir === "rtl" ? "font-arabic-naskh" : "font-prose-en";
    }
    return "font-prose-en";
  };

  const getWordFontClass = (scriptTag?: MonolingualCode) => {
    if (scriptTag === "ur") {
      return settings.urduFont === "nastaliq"
        ? "font-urdu-nastaliq"
        : "font-arabic-naskh";
    }
    if (scriptTag === "ar") {
      return "font-arabic-naskh";
    }
    if (scriptTag === "en") {
      return "font-prose-en";
    }
    return "";
  };

  const isCurrentPageLoadingOcr =
    currentPage?.ocrStatus === "pending" ||
    currentPage?.ocrStatus === "processing";

  const hasPendingBackgroundOcr =
    ocrStatus.totalPages > 1 && ocrStatus.donePages < ocrStatus.totalPages;

  const hasOriginalVisual = Boolean(
    book.hasStoredPdfBlob || currentPage?.imageDataUrl
  );
  const effectiveViewMode = hasOriginalVisual
    ? settings.preferredViewMode || "original"
    : "text";
  const activeSentence =
    parsed.sentences[activeSentenceIdx] || parsed.sentences[0];

  // Smooth horizontal follow-scroll for the single-line Transcript teleprompter strip
  useEffect(() => {
    if (effectiveViewMode !== "original" || !activeWordId) return;
    const strip = transcriptStripRef.current;
    if (!strip) return;
    const el = strip.querySelector<HTMLElement>(
      `[data-strip-word-id="${activeWordId}"]`
    );
    if (!el) return;
    const stripRect = strip.getBoundingClientRect();
    const elRect = el.getBoundingClientRect();
    const stripCenter = stripRect.left + stripRect.width / 2;
    const elCenter = elRect.left + elRect.width / 2;
    const deltaX = elCenter - stripCenter;
    if (Math.abs(deltaX) > 12) {
      strip.scrollBy({
        left: deltaX,
        behavior: settings.reduceMotion ? "auto" : "smooth",
      });
    }
  }, [activeWordId, activeSentenceIdx, effectiveViewMode, settings.reduceMotion]);

  const inspectorBody = (
    <div className="space-y-5">
      <div className="flex items-center justify-between pb-3 border-b border-slate-200 dark:border-slate-800">
        <h2 className="text-base font-semibold">Reader &amp; Voice Inspector</h2>
        <button
          type="button"
          onClick={() => setShowInspector(false)}
          aria-label="Close inspector"
          className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Theme & App UI Language */}
      <div className="space-y-2.5">
        <div className="grid grid-cols-3 gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800/80">
          {(["light", "dark", "sepia"] as ThemeMode[]).map((mode) => (
            <button
              key={mode}
              type="button"
              onClick={() => onUpdateSettings({ ...settings, theme: mode })}
              className={`min-h-[36px] rounded-md text-xs font-medium capitalize transition-colors flex items-center justify-center gap-1 ${
                settings.theme === mode
                  ? "bg-white dark:bg-slate-900 shadow-xs text-slate-900 dark:text-white font-semibold"
                  : "text-slate-600 dark:text-slate-400"
              }`}
            >
              {mode === "dark" ? (
                <Moon className="w-3.5 h-3.5" />
              ) : mode === "light" ? (
                <Sun className="w-3.5 h-3.5" />
              ) : (
                <BookOpen className="w-3.5 h-3.5" />
              )}
              <span>{mode}</span>
            </button>
          ))}
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800/80">
            {(["en", "ur"] as UiLanguage[]).map((langOpt) => (
              <button
                key={langOpt}
                type="button"
                onClick={() =>
                  onUpdateSettings({ ...settings, uiLanguage: langOpt })
                }
                className={`min-h-[34px] rounded-md text-xs font-semibold ${
                  settings.uiLanguage === langOpt
                    ? "bg-white dark:bg-slate-900 shadow-xs text-slate-900 dark:text-white"
                    : "text-slate-600 dark:text-slate-400"
                }`}
              >
                {langOpt === "ur" ? "اردو UI" : "English"}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() =>
              onUpdateSettings({
                ...settings,
                autoScroll: !settings.autoScroll,
              })
            }
            className={`min-h-[42px] px-3 rounded-lg border flex items-center justify-between text-xs font-medium ${
              settings.autoScroll
                ? "border-teal-600 bg-teal-50/70 dark:bg-teal-950/30 text-teal-800 dark:text-teal-300"
                : "border-slate-200 dark:border-slate-700"
            }`}
          >
            <span>Auto-Scroll</span>
            {settings.autoScroll && <Check className="w-4 h-4" />}
          </button>
        </div>
      </div>

      {/* Font Size */}
      <div className="space-y-2">
        <div className="flex items-center justify-between text-xs">
          <span className="font-semibold text-slate-700 dark:text-slate-300">
            {t(settings.uiLanguage, "fontSize")}
          </span>
          <span className="font-mono-tabular text-slate-500 dark:text-slate-400">
            {settings.fontSize}px
          </span>
        </div>
        <input
          type="range"
          min={16}
          max={30}
          step={1}
          value={settings.fontSize}
          onChange={(e) =>
            onUpdateSettings({
              ...settings,
              fontSize: Number(e.target.value),
            })
          }
          className="w-full accent-teal-700 dark:accent-teal-400"
        />
      </div>

      {/* Urdu Font Selection */}
      <div className="space-y-1.5">
        <span className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
          Urdu Script Face
        </span>
        <div className="grid grid-cols-2 gap-1.5 p-1 rounded-lg bg-slate-100 dark:bg-slate-800/80">
          <button
            type="button"
            onClick={() =>
              onUpdateSettings({ ...settings, urduFont: "nastaliq" })
            }
            className={`min-h-[38px] rounded-md text-xs font-medium transition-colors ${
              settings.urduFont === "nastaliq"
                ? "bg-white dark:bg-slate-900 shadow-xs text-slate-900 dark:text-white"
                : "text-slate-600 dark:text-slate-400"
            }`}
          >
            نستعلیق · Nastaliq
          </button>
          <button
            type="button"
            onClick={() =>
              onUpdateSettings({ ...settings, urduFont: "naskh" })
            }
            className={`min-h-[38px] rounded-md text-xs font-medium transition-colors ${
              settings.urduFont === "naskh"
                ? "bg-white dark:bg-slate-900 shadow-xs text-slate-900 dark:text-white"
                : "text-slate-600 dark:text-slate-400"
            }`}
          >
            نسخ · Naskh
          </button>
        </div>
      </div>

      {/* Accessibility Surface, Line Spacing & Page Width */}
      <div className="space-y-3 pt-3 border-t border-slate-200 dark:border-slate-800">
        <span className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
          Accessibility &amp; Reading Surface
        </span>

        <div className="grid grid-cols-3 gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800/80">
          {(
            [
              { id: "standard", label: "Paper" },
              { id: "sepia", label: "Sepia" },
              { id: "high-contrast", label: "AAA" },
            ] as Array<{ id: ReadingSurfaceMode; label: string }>
          ).map((surf) => (
            <button
              key={surf.id}
              type="button"
              onClick={() =>
                onUpdateSettings({ ...settings, readingSurface: surf.id })
              }
              className={`min-h-[34px] rounded-md text-xs font-medium transition-colors ${
                (settings.readingSurface || "standard") === surf.id
                  ? "bg-white dark:bg-slate-900 shadow-xs text-slate-900 dark:text-white"
                  : "text-slate-600 dark:text-slate-400"
              }`}
            >
              {surf.label}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
              {t(settings.uiLanguage, "lineSpacing")}
            </label>
            <select
              value={settings.lineSpacing || "comfortable"}
              onChange={(e) =>
                onUpdateSettings({
                  ...settings,
                  lineSpacing: e.target.value as LineSpacingMode,
                })
              }
              className="w-full min-h-[36px] px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0D1117] text-xs"
            >
              <option value="compact">Compact</option>
              <option value="comfortable">Comfortable</option>
              <option value="relaxed">Relaxed (WCAG)</option>
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
              Page Width
            </label>
            <select
              value={settings.pageWidth || "standard"}
              onChange={(e) =>
                onUpdateSettings({
                  ...settings,
                  pageWidth: e.target.value as PageWidthMode,
                })
              }
              className="w-full min-h-[36px] px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0D1117] text-xs"
            >
              <option value="narrow">Narrow (60ch)</option>
              <option value="standard">Standard</option>
              <option value="wide">Wide</option>
            </select>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            role="switch"
            aria-checked={Boolean(settings.dyslexiaFriendly)}
            onClick={() =>
              onUpdateSettings({
                ...settings,
                dyslexiaFriendly: !settings.dyslexiaFriendly,
              })
            }
            className={`min-h-[38px] px-2.5 rounded-lg border flex items-center justify-between text-xs font-medium ${
              settings.dyslexiaFriendly
                ? "border-teal-600 bg-teal-50/70 dark:bg-teal-950/30 text-teal-800 dark:text-teal-300"
                : "border-slate-200 dark:border-slate-700"
            }`}
          >
            <span>Dyslexia Space</span>
            {settings.dyslexiaFriendly && <Check className="w-3.5 h-3.5" />}
          </button>

          <button
            type="button"
            role="switch"
            aria-checked={Boolean(settings.focusRuler)}
            onClick={() =>
              onUpdateSettings({
                ...settings,
                focusRuler: !settings.focusRuler,
              })
            }
            className={`min-h-[38px] px-2.5 rounded-lg border flex items-center justify-between text-xs font-medium ${
              settings.focusRuler
                ? "border-teal-600 bg-teal-50/70 dark:bg-teal-950/30 text-teal-800 dark:text-teal-300"
                : "border-slate-200 dark:border-slate-700"
            }`}
          >
            <span>Focus Guide</span>
            {settings.focusRuler && <Check className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>

      {/* On-Device OCR Options */}
      <div className="space-y-2.5 pt-3 border-t border-slate-200 dark:border-slate-800">
        <span className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
          On-Device Offline OCR
        </span>
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
              {t(settings.uiLanguage, "ocrLanguage")}
            </label>
            <select
              value={settings.ocrLanguageOverride || "auto"}
              onChange={(e) =>
                onUpdateSettings({
                  ...settings,
                  ocrLanguageOverride: e.target.value as OcrLanguageOverride,
                })
              }
              className="w-full min-h-[36px] px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0D1117] text-xs"
            >
              <option value="auto">Auto-Detect</option>
              <option value="ur">Urdu (اردو)</option>
              <option value="ar">Arabic (العربية)</option>
              <option value="en">English</option>
              <option value="mixed">Mixed (UR+AR+EN)</option>
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
              OCR Accuracy
            </label>
            <select
              value={settings.ocrSpeedMode}
              onChange={(e) =>
                onUpdateSettings({
                  ...settings,
                  ocrSpeedMode: e.target.value as "fast" | "accurate",
                })
              }
              className="w-full min-h-[36px] px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0D1117] text-xs"
            >
              <option value="fast">Fast Scan</option>
              <option value="accurate">High Detail (2.6x)</option>
            </select>
          </div>
        </div>

        <label className="flex items-center justify-between gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer pt-1">
          <span>{t(settings.uiLanguage, "autoOcr")}</span>
          <input
            type="checkbox"
            checked={settings.autoOcr}
            onChange={(e) =>
              onUpdateSettings({ ...settings, autoOcr: e.target.checked })
            }
            className="w-4 h-4 accent-teal-700"
          />
        </label>
      </div>

      {/* Native On-Device TTS Voice Picker, Pitch, Speed & Volume */}
      <div className="space-y-3 pt-3 border-t border-slate-200 dark:border-slate-800">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
            {t(settings.uiLanguage, "voicePicker")} (Offline)
          </span>
          <button
            type="button"
            onClick={() => openDeviceTtsSettings()}
            className="text-[11px] font-semibold text-teal-700 dark:text-[#E5F463] flex items-center gap-1 hover:underline"
          >
            <ExternalLink className="w-3 h-3" />
            <span>Android TTS Settings</span>
          </button>
        </div>

        {missingUrduVoice && (
          <div className="rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 p-3 space-y-2 text-xs">
            <p className="font-semibold text-amber-900 dark:text-amber-200">
              {t(settings.uiLanguage, "urduVoiceMissingTitle")}
            </p>
            <button
              type="button"
              onClick={() => setShowUrduGuide(true)}
              className="min-h-[34px] px-3 rounded-lg bg-amber-700 hover:bg-amber-800 text-white text-xs font-semibold"
            >
              Install Free Urdu Voice Guide
            </button>
          </div>
        )}

        {/* Speed, Pitch & Volume Sliders */}
        <div className="space-y-2.5">
          <div>
            <div className="flex items-center justify-between text-xs mb-1">
              <span className="text-slate-600 dark:text-slate-400">
                {t(settings.uiLanguage, "speed")}
              </span>
              <span className="font-mono-tabular font-semibold">
                {settings.playbackRate.toFixed(2)}x
              </span>
            </div>
            <input
              type="range"
              min={0.5}
              max={3.0}
              step={0.05}
              value={settings.playbackRate}
              onChange={(e) =>
                onUpdateSettings({
                  ...settings,
                  playbackRate: Number(e.target.value),
                })
              }
              className="w-full accent-teal-700 dark:accent-teal-400"
            />
          </div>

          <div>
            <div className="flex items-center justify-between text-xs mb-1">
              <span className="text-slate-600 dark:text-slate-400">
                {t(settings.uiLanguage, "pitch")}
              </span>
              <span className="font-mono-tabular font-semibold">
                {settings.pitch.toFixed(2)}
              </span>
            </div>
            <input
              type="range"
              min={0.5}
              max={2.0}
              step={0.05}
              value={settings.pitch}
              onChange={(e) =>
                onUpdateSettings({
                  ...settings,
                  pitch: Number(e.target.value),
                })
              }
              className="w-full accent-teal-700 dark:accent-teal-400"
            />
          </div>

          <div>
            <div className="flex items-center justify-between text-xs mb-1">
              <span className="text-slate-600 dark:text-slate-400">
                {t(settings.uiLanguage, "volume")}
              </span>
              <span className="font-mono-tabular font-semibold">
                {Math.round(settings.volume * 100)}%
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={settings.volume}
              onChange={(e) =>
                onUpdateSettings({
                  ...settings,
                  volume: Number(e.target.value),
                })
              }
              className="w-full accent-teal-700 dark:accent-teal-400"
            />
          </div>
        </div>

        <label className="flex items-center justify-between gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
          <span>{t(settings.uiLanguage, "stripDiacritics")}</span>
          <input
            type="checkbox"
            checked={Boolean(settings.stripDiacriticsForSpeech)}
            onChange={(e) =>
              onUpdateSettings({
                ...settings,
                stripDiacriticsForSpeech: e.target.checked,
              })
            }
            className="w-4 h-4 accent-teal-700"
          />
        </label>

        {/* Grouped Voice Dropdowns (Urdu First) */}
        {(
          [
            {
              code: "ur" as const,
              label: "Urdu Voice (ur-PK first)",
              list: voiceStatus.urVoices,
            },
            {
              code: "ar" as const,
              label: "Arabic Voice",
              list: voiceStatus.arVoices,
            },
            {
              code: "en" as const,
              label: "English Voice",
              list: voiceStatus.enVoices,
            },
          ] as const
        ).map(
          (group) =>
            group.list.length > 0 && (
              <div key={group.code}>
                <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                  {group.label}
                </label>
                <select
                  value={settings.preferredVoices[group.code] || ""}
                  onChange={(e) =>
                    onUpdateSettings({
                      ...settings,
                      preferredVoices: {
                        ...settings.preferredVoices,
                        [group.code]: e.target.value || undefined,
                      },
                    })
                  }
                  className="w-full min-h-[38px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0D1117] text-xs"
                >
                  <option value="">Automatic Best Match</option>
                  {group.list.map((v) => (
                    <option key={v.name} value={v.name}>
                      {v.name} ({v.lang}){v.isLocal ? " · Offline" : ""}
                    </option>
                  ))}
                </select>
              </div>
            )
        )}
      </div>

      {/* Tool Buttons */}
      <div className="space-y-2 pt-2 border-t border-slate-200 dark:border-slate-800">
        <button
          type="button"
          onClick={() => {
            setShowInspector(false);
            setEditingPageIdx(currentPageIndex);
            setShowEditModal(true);
          }}
          className="w-full min-h-[42px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0D1117] hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-between text-xs font-medium transition-colors"
        >
          <span className="flex items-center gap-2">
            <Edit3 className="w-4 h-4 text-teal-700 dark:text-teal-400" />
            <span>Edit Text &amp; Re-scan OCR</span>
          </span>
          <ChevronRight className="w-4 h-4 text-slate-400" />
        </button>

        <button
          type="button"
          onClick={() => setShowLearningModal(true)}
          className="w-full min-h-[42px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0D1117] hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-between text-xs font-medium transition-colors"
        >
          <span className="flex items-center gap-2">
            <Brain className="w-4 h-4 text-teal-700 dark:text-teal-400" />
            <span>{t(settings.uiLanguage, "pronunciationDict")}</span>
          </span>
          <ChevronRight className="w-4 h-4 text-slate-400" />
        </button>

        <button
          type="button"
          onClick={() => setShowDiagnosticOverlay(true)}
          className="w-full min-h-[42px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0D1117] hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-between text-xs font-medium transition-colors"
        >
          <span className="flex items-center gap-2">
            <Stethoscope className="w-4 h-4 text-teal-700 dark:text-teal-400" />
            <span>Voice Diagnostic &amp; Check</span>
          </span>
          <ChevronRight className="w-4 h-4 text-slate-400" />
        </button>

        <button
          type="button"
          onClick={() => setComplianceTab("privacy")}
          className="w-full min-h-[42px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0D1117] hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-between text-xs font-medium transition-colors"
        >
          <span className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-teal-700 dark:text-teal-400" />
            <span>Privacy, Storage &amp; Licenses</span>
          </span>
          <ChevronRight className="w-4 h-4 text-slate-400" />
        </button>

        {onOpenDeviceSetup && (
          <button
            type="button"
            onClick={() => {
              setShowInspector(false);
              onOpenDeviceSetup("permissions");
            }}
            className="w-full min-h-[42px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0D1117] hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-between text-xs font-medium transition-colors"
          >
            <span className="flex items-center gap-2">
              <Smartphone className="w-4 h-4 text-teal-700 dark:text-teal-400" />
              <span>Device Setup &amp; Permissions</span>
            </span>
            <ChevronRight className="w-4 h-4 text-slate-400" />
          </button>
        )}
      </div>

      {/* Storage Used & Clear OCR Cache */}
      <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2">
        <div className="flex items-center justify-between text-xs">
          <span className="font-semibold text-slate-700 dark:text-slate-300">
            {t(settings.uiLanguage, "storageUsed")}
          </span>
          <span className="font-mono-tabular text-slate-500 dark:text-slate-400">
            {storageSummary
              ? `${(storageSummary.usedBytes / (1024 * 1024)).toFixed(1)} MB · ${storageSummary.ocrCachedPages} OCR`
              : "..."}
          </span>
        </div>
        <button
          type="button"
          disabled={clearingOcrCache}
          onClick={async () => {
            setClearingOcrCache(true);
            try {
              const count = await clearOcrCacheForAllBooks();
              setStorageSummary(await getStorageUsageEstimate());
              setNotice(`Cleared cached OCR text for ${count} page(s).`);
            } finally {
              setClearingOcrCache(false);
            }
          }}
          className="w-full min-h-[36px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium"
        >
          {clearingOcrCache
            ? "Clearing..."
            : t(settings.uiLanguage, "clearOcrCache")}
        </button>
      </div>

      {/* Export Clean UTF-8 Book Text */}
      <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2">
        <span className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
          Export Extracted Text (UTF-8)
        </span>
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() =>
              exportBookDocument({ ...book, pages: localPages }, "txt")
            }
            className="min-h-[38px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium flex items-center justify-center gap-1.5"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export .TXT</span>
          </button>
          <button
            type="button"
            onClick={() =>
              exportBookDocument({ ...book, pages: localPages }, "md")
            }
            className="min-h-[38px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium flex items-center justify-center gap-1.5"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export .MD</span>
          </button>
        </div>
      </div>
    </div>
  );

  const leftSidebarContent = (
    <div className="flex flex-col h-full min-h-0">
      <div className="p-2.5 border-b border-[#E5E0D5] dark:border-slate-800 flex items-center justify-between gap-2">
        <div className="grid grid-cols-3 gap-1 p-1 rounded-full bg-[#EFEBE0] dark:bg-slate-800 flex-1">
          <button
            type="button"
            onClick={() => setLeftPaneTab("pages")}
            className={`min-h-[32px] px-2 rounded-full text-xs font-medium transition-colors ${
              leftPaneTab === "pages"
                ? "bg-[#FCFBF7] dark:bg-slate-900 text-[#14171A] dark:text-white shadow-xs font-semibold"
                : "text-slate-600 dark:text-slate-400"
            }`}
          >
            Pages ({localPages.length})
          </button>
          <button
            type="button"
            onClick={() => setLeftPaneTab("notes")}
            className={`min-h-[32px] px-2 rounded-full text-xs font-medium transition-colors ${
              leftPaneTab === "notes"
                ? "bg-[#FCFBF7] dark:bg-slate-900 text-[#14171A] dark:text-white shadow-xs font-semibold"
                : "text-slate-600 dark:text-slate-400"
            }`}
          >
            Notes ({(book.notes?.length || 0) + (book.highlights?.length || 0)})
          </button>
          <button
            type="button"
            onClick={() => setLeftPaneTab("find")}
            className={`min-h-[32px] px-2 rounded-full text-xs font-medium transition-colors ${
              leftPaneTab === "find"
                ? "bg-[#FCFBF7] dark:bg-slate-900 text-[#14171A] dark:text-white shadow-xs font-semibold"
                : "text-slate-600 dark:text-slate-400"
            }`}
          >
            Find
          </button>
        </div>

        <button
          type="button"
          onClick={() => setShowLeftPane(false)}
          aria-label="Close pages sidebar"
          className="lg:hidden min-h-[34px] min-w-[34px] flex items-center justify-center rounded-full text-slate-600 hover:bg-[#EFEBE0] dark:hover:bg-slate-800"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {leftPaneTab === "pages" ? (
        <div className="flex-1 overflow-y-auto desk-scroll p-2.5 space-y-2">
          {bookmarksSet.size > 0 && (
            <button
              type="button"
              onClick={() => setShowBookmarkedOnly((v) => !v)}
              className={`w-full min-h-[34px] px-3 rounded-full border text-xs font-medium flex items-center justify-between transition-colors ${
                showBookmarkedOnly
                  ? "border-[#D9EC45] bg-[#E5F463] text-[#14171A] font-semibold"
                  : "border-[#E5E0D5] dark:border-slate-800 text-slate-700 dark:text-slate-300 bg-[#FCFBF7] dark:bg-[#151A20]"
              }`}
            >
              <span>Bookmarked Pages</span>
              <span className="font-mono-tabular">
                {bookmarksSet.size}
              </span>
            </button>
          )}
          {localPages.map((pg, idx) => {
            if (showBookmarkedOnly && !bookmarksSet.has(pg.pageNumber)) {
              return null;
            }
            const isActive = idx === currentPageIndex;
            const bmItem = bookmarkItemsMap.get(pg.pageNumber);
            const isBookmarked = Boolean(bmItem);
            const thumbImg =
              pg.imageDataUrl || (idx === 0 ? book.coverDataUrl : undefined);
            const isOcrPending =
              pg.ocrStatus === "pending" || pg.ocrStatus === "processing";
            const snippet = (pg.text || "").slice(0, 90).replace(/\s+/g, " ");

            return (
              <button
                key={pg.pageNumber}
                type="button"
                onClick={() => {
                  handleGoToPage(idx);
                  if (typeof window !== "undefined" && window.innerWidth < 1024) {
                    setShowLeftPane(false);
                  }
                }}
                className={`w-full text-left rounded-2xl border p-2 transition-colors flex flex-col gap-1.5 ${
                  isActive
                    ? "border-[#14171A] dark:border-[#E5F463] bg-[#E5F463]/35 dark:bg-[#E5F463]/15"
                    : "border-[#E5E0D5] dark:border-slate-800 bg-[#FCFBF7] dark:bg-[#10151D] hover:border-[#CFC8B8] dark:hover:border-slate-700"
                }`}
              >
                <div className="w-full h-24 rounded-xl overflow-hidden border border-[#E5E0D5] dark:border-slate-800 bg-white dark:bg-[#181F2A] flex items-center justify-center p-2">
                  {thumbImg ? (
                    <img
                      src={thumbImg}
                      alt={`Page ${pg.pageNumber}`}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-contain bg-white"
                    />
                  ) : snippet ? (
                    <p
                      dir="auto"
                      className="text-[10px] leading-relaxed text-slate-500 dark:text-slate-400 line-clamp-4 w-full"
                    >
                      {snippet}
                    </p>
                  ) : (
                    <BookOpen className="w-4 h-4 text-slate-300 dark:text-slate-600" />
                  )}
                </div>

                <div className="flex items-center justify-between text-[11px] px-0.5">
                  <span
                    className={`font-mono-tabular font-semibold flex items-center gap-1 ${
                      isActive
                        ? "text-[#14171A] dark:text-[#E5F463]"
                        : "text-slate-700 dark:text-slate-300"
                    }`}
                  >
                    <span>Page {pg.pageNumber}</span>
                    {isBookmarked && (
                      <Bookmark className="w-3 h-3 fill-current text-[#14171A] dark:text-[#E5F463]" />
                    )}
                  </span>
                  <span className="text-slate-500 dark:text-slate-400">
                    {isOcrPending ? "OCR..." : pg.isScanned ? "Scan" : "Text"}
                  </span>
                </div>
                {bmItem?.label && bmItem.label !== `Page ${pg.pageNumber}` && (
                  <p
                    dir="auto"
                    className="text-[11px] font-medium text-[#14171A] dark:text-slate-200 truncate px-0.5"
                  >
                    {bmItem.label}
                  </p>
                )}
              </button>
            );
          })}
        </div>
      ) : leftPaneTab === "notes" ? (
        <div className="flex-1 flex flex-col min-h-0 p-2.5 space-y-3">
          <form onSubmit={handleSavePageNote} className="space-y-1.5">
            <textarea
              dir="auto"
              rows={2}
              value={noteInput}
              onChange={(e) => setNoteInput(e.target.value)}
              placeholder={`Add note for Page ${currentPageNum}...`}
              className="w-full p-2.5 rounded-xl border border-[#E5E0D5] dark:border-slate-700 bg-[#FCFBF7] dark:bg-[#0D1117] text-xs focus:outline-none"
            />
            <button
              type="submit"
              disabled={!noteInput.trim()}
              className="w-full min-h-[34px] rounded-full bg-[#14171A] dark:bg-[#E5F463] text-white dark:text-[#14171A] text-xs font-semibold disabled:opacity-45"
            >
              {t(settings.uiLanguage, "addNote")}
            </button>
          </form>

          <div className="flex-1 overflow-y-auto desk-scroll space-y-2">
            {(book.notes || []).map((n) => (
              <div
                key={n.id}
                className="rounded-xl border border-[#E5E0D5] dark:border-slate-800 bg-[#FCFBF7] dark:bg-[#10151D] p-2.5 text-xs space-y-1"
              >
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      const targetIdx = localPages.findIndex(
                        (p) => p.pageNumber === n.pageNumber
                      );
                      if (targetIdx >= 0) handleGoToPage(targetIdx);
                    }}
                    className="font-mono-tabular font-semibold text-teal-700 dark:text-[#E5F463] hover:underline"
                  >
                    Page {n.pageNumber}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDeletePageNote(n.id)}
                    aria-label="Delete note"
                    className="text-slate-400 hover:text-red-600 p-0.5"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
                <p dir="auto" className="text-slate-800 dark:text-slate-200 leading-relaxed">
                  {n.text}
                </p>
              </div>
            ))}

            {(book.highlights || []).map((hl) => (
              <div
                key={hl.id}
                className="rounded-xl border border-[#E5E0D5] dark:border-slate-800 bg-[#FCFBF7] dark:bg-[#10151D] p-2.5 text-xs space-y-1"
              >
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      const targetIdx = localPages.findIndex(
                        (p) => p.pageNumber === hl.pageNumber
                      );
                      if (targetIdx >= 0) handleGoToPage(targetIdx);
                    }}
                    className="font-mono-tabular font-semibold flex items-center gap-1.5 text-teal-700 dark:text-[#E5F463]"
                  >
                    <span
                      className={`w-2.5 h-2.5 rounded-full ${
                        hl.color === "green"
                          ? "bg-emerald-400"
                          : hl.color === "blue"
                            ? "bg-sky-400"
                            : "bg-amber-300"
                      }`}
                    />
                    <span>Highlight · p.{hl.pageNumber}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDeleteHighlight(hl.id)}
                    aria-label="Delete highlight"
                    className="text-slate-400 hover:text-red-600 p-0.5"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
                <p dir="auto" className="text-slate-600 dark:text-slate-300 line-clamp-2">
                  {hl.text}
                </p>
              </div>
            ))}

            {(book.notes?.length || 0) === 0 &&
              (book.highlights?.length || 0) === 0 && (
                <p className="text-xs text-slate-500 dark:text-slate-400 text-center py-6">
                  Tap the highlight swatch or write a note above to save study notes offline.
                </p>
              )}
          </div>
        </div>
      ) : (
        <div className="flex-1 flex flex-col min-h-0 p-2.5 space-y-2.5">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              dir="auto"
              value={findQuery}
              onChange={(e) => setFindQuery(e.target.value)}
              placeholder={t(settings.uiLanguage, "searchInBook")}
              className="w-full min-h-[38px] pl-8 pr-3 rounded-full border border-[#E5E0D5] dark:border-slate-700 bg-[#FCFBF7] dark:bg-[#0D1117] text-xs focus:outline-none focus:ring-2 focus:ring-[#14171A]/20 dark:focus:ring-[#E5F463]/40"
            />
          </div>

          <div className="flex-1 overflow-y-auto desk-scroll space-y-1.5">
            {!findQuery.trim() ? (
              <p className="text-xs text-slate-500 dark:text-slate-400 px-1 py-4 text-center">
                Type Urdu, Arabic, or English words to locate matching pages.
              </p>
            ) : findResults.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400 px-1 py-4 text-center">
                No matches found in loaded pages.
              </p>
            ) : (
              findResults.map((res) => (
                <button
                  key={res.pageIndex}
                  type="button"
                  onClick={() => {
                    handleGoToPage(res.pageIndex);
                    if (typeof window !== "undefined" && window.innerWidth < 1024) {
                      setShowLeftPane(false);
                    }
                  }}
                  className={`w-full text-left p-2.5 rounded-2xl border text-xs space-y-1 transition-colors ${
                    res.pageIndex === currentPageIndex
                      ? "border-[#14171A] dark:border-[#E5F463] bg-[#E5F463]/35 dark:bg-[#E5F463]/15"
                      : "border-[#E5E0D5] dark:border-slate-800 bg-[#FCFBF7] dark:bg-[#10151D] hover:border-[#CFC8B8] dark:hover:border-slate-700"
                  }`}
                >
                  <div className="font-mono-tabular font-semibold text-[#14171A] dark:text-[#E5F463]">
                    Page {res.pageNumber}
                  </div>
                  <p
                    dir="auto"
                    className="text-[11px] text-slate-600 dark:text-slate-300 line-clamp-3 leading-relaxed"
                  >
                    {res.snippet}
                  </p>
                </button>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );

  return (
    <div className="h-dvh w-full max-w-full flex flex-col overflow-hidden app-ambient-canvas text-[#14171A] dark:text-slate-100">
      {/* Single Focused Top Reading Bar */}
      <header className="shrink-0 z-30 pt-safe px-safe bg-[#FAF8F2]/95 dark:bg-[#13171C]/95 backdrop-blur-md border-b border-[#E5E0D5] dark:border-slate-800">
        <div className="h-[52px] px-2 sm:px-4 flex items-center justify-between gap-1.5 sm:gap-4 min-w-0">
        {/* Left: Back, Pages Toggle & Book Title */}
        <div className="flex items-center gap-1.5 min-w-0">
          <button
            type="button"
            onClick={() => {
              ttsRef.current?.pause();
              onBackToLibrary();
            }}
            aria-label="Back to KitabSuno library"
            className="min-h-[38px] px-2.5 rounded-full hover:bg-[#EFEBE0] dark:hover:bg-slate-800 text-[#14171A] dark:text-slate-200 flex items-center gap-2 text-xs font-medium whitespace-nowrap shrink-0 transition-colors"
          >
            <ArrowLeft className="w-4 h-4" />
            <BrandMark size={20} className="rounded-md hidden sm:block" />
            <span className="hidden sm:inline font-semibold text-[#14171A] dark:text-white">
              KitabSuno
            </span>
          </button>

          <span
            className="hidden sm:inline-block h-4 w-px bg-[#DFD9CB] dark:bg-slate-700 shrink-0"
            aria-hidden="true"
          />

          <button
            type="button"
            onClick={() => setShowLeftPane((v) => !v)}
            aria-label="Toggle pages and find sidebar"
            title="Pages & Find"
            className={`min-h-[38px] px-2.5 rounded-full flex items-center gap-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
              showLeftPane
                ? "bg-[#E5F463] text-[#14171A] font-semibold"
                : "text-slate-600 dark:text-slate-300 hover:bg-[#EFEBE0] dark:hover:bg-slate-800"
            }`}
          >
            <PanelLeft className="w-4 h-4" />
            <span className="hidden lg:inline">Pages</span>
          </button>

          <h1
            dir="auto"
            className="text-xs sm:text-sm font-semibold truncate text-[#14171A] dark:text-white px-1"
          >
            {book.title}
          </h1>

          <span className="hidden xl:inline text-xs font-mono-tabular text-[#14171A] dark:text-[#E5F463] font-semibold whitespace-nowrap shrink-0">
            · {bookProgressPct}%
          </span>
        </div>

        {/* Center: View Mode Switcher (Desktop & Tablet) */}
        {hasOriginalVisual && (
          <div className="hidden md:flex items-center gap-0.5 p-1 rounded-full bg-[#EFEBE0]/90 dark:bg-slate-800/90 shrink-0">
            <button
              type="button"
              onClick={() =>
                onUpdateSettings({
                  ...settings,
                  preferredViewMode: "original",
                })
              }
              className={`min-h-[30px] px-3 rounded-full text-xs font-medium flex items-center gap-1.5 whitespace-nowrap transition-colors ${
                effectiveViewMode === "original"
                  ? "bg-[#FCFBF7] dark:bg-slate-900 text-[#14171A] dark:text-white shadow-xs font-semibold"
                  : "text-slate-600 dark:text-slate-400 hover:text-[#14171A] dark:hover:text-white"
              }`}
            >
              <Eye className="w-3.5 h-3.5" />
              <span>Original PDF</span>
            </button>
            <button
              type="button"
              onClick={() =>
                onUpdateSettings({ ...settings, preferredViewMode: "text" })
              }
              className={`min-h-[30px] px-3 rounded-full text-xs font-medium flex items-center gap-1.5 whitespace-nowrap transition-colors ${
                effectiveViewMode === "text"
                  ? "bg-[#FCFBF7] dark:bg-slate-900 text-[#14171A] dark:text-white shadow-xs font-semibold"
                  : "text-slate-600 dark:text-slate-400 hover:text-[#14171A] dark:hover:text-white"
              }`}
            >
              <FileText className="w-3.5 h-3.5" />
              <span>Reader Text</span>
            </button>
            <button
              type="button"
              onClick={() =>
                onUpdateSettings({ ...settings, preferredViewMode: "split" })
              }
              className={`min-h-[30px] px-3 rounded-full text-xs font-medium flex items-center gap-1.5 whitespace-nowrap transition-colors ${
                effectiveViewMode === "split"
                  ? "bg-[#FCFBF7] dark:bg-slate-900 text-[#14171A] dark:text-white shadow-xs font-semibold"
                  : "text-slate-600 dark:text-slate-400 hover:text-[#14171A] dark:hover:text-white"
              }`}
            >
              <Columns2 className="w-3.5 h-3.5" />
              <span>Split Desk</span>
            </button>
          </div>
        )}

        {/* Right: Bookmark, Timer, Edit/OCR & Tools Inspector */}
        <div className="flex items-center gap-1 shrink-0">
          {hasOriginalVisual && (
            <button
              type="button"
              onClick={() =>
                onUpdateSettings({
                  ...settings,
                  preferredViewMode:
                    effectiveViewMode === "original" ? "text" : "original",
                })
              }
              className="md:hidden min-h-[36px] px-3 rounded-full border border-[#E2DDD0] dark:border-slate-700 bg-white dark:bg-[#1B222C] text-xs font-medium flex items-center gap-1 whitespace-nowrap"
            >
              {effectiveViewMode === "original" ? (
                <>
                  <FileText className="w-3.5 h-3.5" />
                  <span>Text</span>
                </>
              ) : (
                <>
                  <Eye className="w-3.5 h-3.5" />
                  <span>PDF</span>
                </>
              )}
            </button>
          )}

          <button
            type="button"
            onClick={openBookmarkModal}
            aria-pressed={isCurrentPageBookmarked}
            aria-label={
              isCurrentPageBookmarked
                ? "Edit or remove page bookmark"
                : "Bookmark current page or chapter"
            }
            title="Bookmark Page / Chapter (B)"
            className={`min-h-[38px] px-2.5 sm:px-3 rounded-full flex items-center gap-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
              isCurrentPageBookmarked
                ? "bg-[#E5F463] text-[#14171A] font-semibold"
                : "text-slate-700 dark:text-slate-300 hover:bg-[#EFEBE0] dark:hover:bg-slate-800"
            }`}
          >
            <Bookmark
              className={`w-4 h-4 ${
                isCurrentPageBookmarked ? "fill-current" : ""
              }`}
            />
            <span className="hidden lg:inline">
              {isCurrentPageBookmarked ? "Bookmarked" : "Bookmark"}
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              if (pendingTimerSecRef.current > 0) {
                const updated = recordReadingSeconds(pendingTimerSecRef.current);
                pendingTimerSecRef.current = 0;
                setReadingStats(updated);
              }
              setShowTimerModal(true);
            }}
            aria-label="Reading timer"
            title="Reading & Sleep Timer"
            className={`min-h-[38px] px-2.5 sm:px-3 rounded-full flex items-center gap-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
              countdownRemainingSec !== null
                ? "bg-[#E5F463] text-[#14171A] font-semibold"
                : "text-slate-700 dark:text-slate-300 hover:bg-[#EFEBE0] dark:hover:bg-slate-800"
            }`}
          >
            <Timer className="w-4 h-4" />
            <span className="font-mono-tabular">
              {countdownRemainingSec !== null
                ? formatDurationClock(countdownRemainingSec)
                : formatDurationClock(sessionSeconds)}
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              setLeftPaneTab("notes");
              setShowLeftPane(true);
            }}
            aria-label={t(settings.uiLanguage, "notesHighlights")}
            title={t(settings.uiLanguage, "notesHighlights")}
            className="min-h-[38px] px-2.5 rounded-full text-slate-700 dark:text-slate-300 hover:bg-[#EFEBE0] dark:hover:bg-slate-800 flex items-center gap-1.5 text-xs font-medium whitespace-nowrap transition-colors"
          >
            <StickyNote className="w-4 h-4" />
            <span className="hidden lg:inline">Notes</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setEditingPageIdx(currentPageIndex);
              setShowEditModal(true);
            }}
            aria-label="Edit text or re-scan OCR"
            title="Edit Text & OCR"
            className="hidden sm:flex min-h-[38px] px-2.5 sm:px-3 rounded-full text-slate-700 dark:text-slate-300 hover:bg-[#EFEBE0] dark:hover:bg-slate-800 items-center gap-1.5 text-xs font-medium whitespace-nowrap transition-colors"
          >
            <Edit3 className="w-4 h-4" />
            <span className="hidden xl:inline">Edit / OCR</span>
          </button>

          <button
            type="button"
            onClick={() => setShowInspector((v) => !v)}
            aria-label="Toggle display and voice tools"
            title="Display, Typography, Voices & Export"
            className={`min-h-[38px] px-3 rounded-full flex items-center gap-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
              showInspector
                ? "bg-[#14171A] text-white dark:bg-[#E5F463] dark:text-[#14171A] font-semibold"
                : "text-slate-700 dark:text-slate-300 hover:bg-[#EFEBE0] dark:hover:bg-slate-800"
            }`}
          >
            <SlidersHorizontal className="w-4 h-4" />
            <span className="hidden sm:inline">Tools</span>
          </button>
        </div>
        </div>
      </header>

      {/* Main 3-Pane Reader Body */}
      <div className="flex-1 min-h-0 flex relative overflow-hidden">
        {/* Desktop Left Thumbnails / Find Sidebar */}
        {showLeftPane && (
          <aside className="hidden lg:flex w-60 shrink-0 border-r border-[#E5E0D5] dark:border-slate-800 bg-[#FAF7F0] dark:bg-[#13171C] flex-col min-h-0">
            {leftSidebarContent}
          </aside>
        )}

        {/* Mobile Left Drawer Overlay */}
        {showLeftPane && (
          <div
            className="lg:hidden fixed inset-0 z-40 flex bg-black/40 backdrop-blur-[1px]"
            onClick={() => setShowLeftPane(false)}
          >
            <aside
              onClick={(e) => e.stopPropagation()}
              className="w-72 max-w-[85vw] h-full pt-safe pb-safe bg-[#FAF7F0] dark:bg-[#13171C] border-r border-[#E5E0D5] dark:border-slate-800 shadow-xl flex flex-col"
            >
              {leftSidebarContent}
            </aside>
          </div>
        )}

        {/* Screen Reader Polite Live Region */}
        <div role="status" aria-live="polite" className="sr-only">
          {srAnnouncement}
        </div>

        {/* Center Document Desk */}
        <main
          id="main-content"
          ref={deskScrollRef}
          onWheel={handleUserScrollIntent}
          onTouchMove={handleUserScrollIntent}
          className="flex-1 min-w-0 overflow-y-auto desk-scroll px-3 sm:px-6 lg:px-8 py-4 sm:py-6"
        >
          <div
            className={`mx-auto space-y-5 ${
              effectiveViewMode === "split"
                ? "max-w-6xl"
                : settings.pageWidth === "narrow"
                  ? "max-w-xl"
                  : settings.pageWidth === "wide"
                    ? "max-w-5xl"
                    : "max-w-3xl"
            }`}
          >
            {/* Background OCR Progress Strip with Progress Bar, Pause/Resume & Cancel */}
            {hasPendingBackgroundOcr && (
              <div className="rounded-2xl border border-[#E5E0D5] dark:border-slate-800 bg-white/95 dark:bg-[#151A20] px-3.5 py-2.5 space-y-1.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono-tabular text-slate-600 dark:text-slate-300">
                    {t(settings.uiLanguage, "offlineOcrQueue")}: {ocrStatus.donePages}/
                    {ocrStatus.totalPages} pages ready
                    {ocrStatus.processingPage
                      ? ` · Scanning p.${ocrStatus.processingPage}`
                      : ""}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        ocrStatus.isPaused
                          ? schedulerRef.current?.resume()
                          : schedulerRef.current?.pause()
                      }
                      className="min-h-[28px] px-2.5 rounded-full bg-[#14171A] text-white dark:bg-[#E5F463] dark:text-[#14171A] font-semibold"
                    >
                      {ocrStatus.isPaused ? "Resume" : "Pause"}
                    </button>
                    <button
                      type="button"
                      onClick={() => schedulerRef.current?.cancel()}
                      className="min-h-[28px] px-2.5 rounded-full border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 font-medium"
                    >
                      {t(settings.uiLanguage, "cancel")}
                    </button>
                  </div>
                </div>
                <div className="h-1.5 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                  <div
                    className="h-full bg-[#0F766E] dark:bg-[#E5F463] transition-all"
                    style={{
                      width: `${Math.round(
                        (ocrStatus.donePages / Math.max(1, ocrStatus.totalPages)) *
                          100
                      )}%`,
                    }}
                  />
                </div>
              </div>
            )}

            {/* Offline Status Strip (dismissible) */}
            {!isOnline && !dismissedOfflineBanner && (
              <div
                role="status"
                className="rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-900 text-slate-100 px-3.5 py-2 text-xs flex items-center justify-between gap-2"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <WifiOff className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  <span>
                    100% Offline Mode — local PDF/OCR extraction and device speech active.
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setDismissedOfflineBanner(true)}
                  aria-label="Dismiss offline status"
                  className="min-h-[28px] min-w-[28px] flex items-center justify-center rounded-md text-slate-300 hover:bg-slate-800 shrink-0"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {/* OCR Background Notice / Action Bar (dismissible) */}
            {hasPendingBackgroundOcr &&
              ocrStatus.errorMessage &&
              dismissedOcrErrorMsg !== ocrStatus.errorMessage && (
                <div className="rounded-lg border border-amber-300/80 dark:border-amber-800/70 bg-amber-50/80 dark:bg-amber-950/30 px-3.5 py-2.5 text-xs text-amber-900 dark:text-amber-200 flex items-start sm:items-center justify-between gap-2.5">
                  <span className="flex-1">{ocrStatus.errorMessage}</span>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {currentPage &&
                      (currentPage.ocrStatus === "pending" ||
                        currentPage.ocrStatus === "error") && (
                        <button
                          type="button"
                          onClick={() => {
                            schedulerRef.current?.prioritizePage(
                              currentPage.pageNumber
                            );
                          }}
                          className="min-h-[32px] px-3 rounded-lg bg-amber-900 text-white dark:bg-amber-400 dark:text-slate-950 text-xs font-semibold whitespace-nowrap"
                        >
                          Scan Page {currentPage.pageNumber}
                        </button>
                      )}
                    <button
                      type="button"
                      onClick={() =>
                        setDismissedOcrErrorMsg(ocrStatus.errorMessage || null)
                      }
                      aria-label="Dismiss OCR notice"
                      className="min-h-[32px] min-w-[32px] flex items-center justify-center rounded-lg hover:bg-amber-200/40 dark:hover:bg-amber-900/40"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              )}

            {/* Urdu Voice Missing Guide Callout */}
            {missingUrduVoice && (
              <div
                role="status"
                className="rounded-lg border border-amber-300/70 dark:border-amber-800/70 bg-amber-50/80 dark:bg-amber-950/30 p-3.5 text-xs sm:text-sm text-slate-900 dark:text-slate-100 flex items-start justify-between gap-3"
              >
                <div className="flex items-start gap-2.5">
                  <Languages className="w-4 h-4 mt-0.5 shrink-0 text-amber-700 dark:text-amber-400" />
                  <div className="space-y-2">
                    <p>
                      <strong>{t(settings.uiLanguage, "urduVoiceMissingTitle")}.</strong>{" "}
                      Install free Google Urdu voice in Android TTS settings for natural Urdu playback.
                    </p>
                    <button
                      type="button"
                      onClick={() => setShowUrduGuide(true)}
                      className="min-h-[34px] px-3 py-1 rounded-md bg-amber-700 hover:bg-amber-800 text-white text-xs font-semibold flex items-center gap-1.5"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>{t(settings.uiLanguage, "urduVoiceGuideBtn")}</span>
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Voice Notice Banner */}
            {notice && (
              <div className="rounded-lg border border-amber-300/80 dark:border-amber-800/70 bg-amber-50/90 dark:bg-amber-950/40 p-3.5 text-xs sm:text-sm text-amber-950 dark:text-amber-100 flex items-start justify-between gap-3">
                <div className="flex items-start gap-2.5">
                  <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-amber-700 dark:text-amber-400" />
                  <div className="space-y-1.5">
                    <p>{notice}</p>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setShowInspector(true)}
                        className="min-h-[34px] px-3 py-1 rounded-md border border-amber-400/60 dark:border-amber-700 text-xs font-medium"
                      >
                        Voice Settings
                      </button>
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setNotice(null)}
                  aria-label="Dismiss notice"
                  className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded-md hover:bg-amber-200/40 dark:hover:bg-amber-900/40 shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}

            {/* Paper Sheets: Original PDF, Reader Text, or Split Desk */}
            <div
              className={
                effectiveViewMode === "split"
                  ? "grid grid-cols-1 lg:grid-cols-2 gap-6 items-start"
                  : "space-y-5"
              }
            >
              {(effectiveViewMode === "original" ||
                effectiveViewMode === "split") &&
                hasOriginalVisual && (
                  <div className="space-y-4">
                    <OriginalPageViewer
                      bookId={book.id}
                      hasStoredPdfBlob={book.hasStoredPdfBlob}
                      pageNumber={currentPage?.pageNumber || 1}
                      imageDataUrl={currentPage?.imageDataUrl}
                      isScanned={currentPage?.isScanned}
                      activeSentenceText={activeSentence?.text}
                      activeWordText={activeWordToken?.text}
                    />

                    {/* Synchronized Spoken-Word Strip when viewing Original PDF (single-line horizontal scroll) */}
                    {effectiveViewMode === "original" && (
                      <section
                        aria-label="Synchronized reading caption"
                        className="rounded-2xl border border-[#E5E0D5] dark:border-slate-800 bg-[#FCFBF7] dark:bg-[#151A20] shadow-[0_6px_24px_rgba(20,23,26,0.06)] px-3.5 py-2.5 sm:px-4 sm:py-3 space-y-1.5"
                      >
                        <div className="flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                          <span className="font-semibold text-[#14171A] dark:text-slate-200 truncate">
                            {isCurrentPageLoadingOcr
                              ? "Extracting text offline..."
                              : isPlaying
                                ? activeWordIdx >= 0
                                  ? "Transcript · Following spoken words"
                                  : "Transcript · Sentence highlighted"
                                : "Transcript · Tap any word or scroll sideways"}
                          </span>
                          <div className="flex items-center gap-1.5 shrink-0">
                            {activeWordToken && !isCurrentPageLoadingOcr && (
                              <button
                                type="button"
                                onClick={() => setShowLearningModal(true)}
                                title="Fix pronunciation or language for selected word"
                                className="min-h-[28px] px-2.5 rounded-full border border-[#E2DDD0] dark:border-slate-700 hover:bg-[#EFEBE0] dark:hover:bg-slate-800 text-[11px] font-medium text-[#14171A] dark:text-[#E5F463] flex items-center gap-1 whitespace-nowrap"
                              >
                                <Brain className="w-3 h-3" />
                                <span>Teach Word</span>
                              </button>
                            )}
                            {parsed.sentences.length > 1 && (
                              <div className="flex items-center gap-0.5">
                              <button
                                type="button"
                                disabled={activeSentenceIdx === 0}
                                onClick={() => ttsRef.current?.prevSentence()}
                                aria-label="Previous sentence"
                                className="min-h-[30px] min-w-[30px] flex items-center justify-center rounded-full hover:bg-[#EFEBE0] dark:hover:bg-slate-800 disabled:opacity-35"
                              >
                                <ChevronLeft className="w-4 h-4" />
                              </button>
                              <span className="font-mono-tabular px-1">
                                {activeSentenceIdx + 1}/
                                {parsed.sentences.length}
                              </span>
                              <button
                                type="button"
                                disabled={
                                  activeSentenceIdx >=
                                  parsed.sentences.length - 1
                                }
                                onClick={() => ttsRef.current?.nextSentence()}
                                aria-label="Next sentence"
                                className="min-h-[30px] min-w-[30px] flex items-center justify-center rounded-full hover:bg-[#EFEBE0] dark:hover:bg-slate-800 disabled:opacity-35"
                              >
                                <ChevronRight className="w-4 h-4" />
                              </button>
                              </div>
                            )}
                          </div>
                        </div>

                        {isCurrentPageLoadingOcr ? (
                          <div className="flex items-center gap-2 py-2 text-xs text-slate-500 dark:text-slate-400">
                            <Loader2 className="w-4 h-4 animate-spin text-[#14171A] dark:text-[#E5F463]" />
                            <span>
                              Extracting Nastaliq/Arabic/English text in the
                              background...
                            </span>
                          </div>
                        ) : activeSentence ? (
                          <div
                            ref={transcriptStripRef}
                            dir={activeSentence.dir}
                            style={{
                              fontSize: `${Math.min(22, settings.fontSize)}px`,
                              lineHeight:
                                activeSentence.language === "ur" ? 1.85 : 1.55,
                            }}
                            className={`${getParagraphFontClass(
                              activeSentence.language,
                              activeSentence.dir
                            )} flex items-center gap-1.5 overflow-x-auto whitespace-nowrap desk-scroll py-1.5 px-1 text-[#14171A] dark:text-slate-100`}
                          >
                            {activeSentence.words.map((word) => {
                              const isWordActive =
                                activeWordIdx >= 0 &&
                                word.wordIndexInSentence === activeWordIdx;
                              return (
                                <span
                                  key={word.id}
                                  data-strip-word-id={word.id}
                                  role="button"
                                  tabIndex={0}
                                  dir={
                                    word.isLatin &&
                                    activeSentence.dir === "rtl"
                                      ? "ltr"
                                      : undefined
                                  }
                                  style={
                                    word.isLatin &&
                                    activeSentence.dir === "rtl"
                                      ? { unicodeBidi: "isolate" }
                                      : undefined
                                  }
                                  onClick={() =>
                                    ttsRef.current?.playFrom(
                                      activeSentence.sentenceIndex,
                                      word.wordIndexInSentence
                                    )
                                  }
                                  onKeyDown={(e) => {
                                    if (e.key === "Enter" || e.key === " ") {
                                      e.preventDefault();
                                      ttsRef.current?.playFrom(
                                        activeSentence.sentenceIndex,
                                        word.wordIndexInSentence
                                      );
                                    }
                                  }}
                                  className={`word-token inline-flex items-center shrink-0 whitespace-nowrap cursor-pointer px-2 py-0.5 rounded-lg select-text transition-colors ${getWordFontClass(
                                    word.scriptTag
                                  )} ${
                                    isWordActive
                                      ? "bg-[#E5F463] text-[#14171A] font-semibold"
                                      : "hover:bg-[#EFEBE0] dark:hover:bg-slate-800/80"
                                  }`}
                                >
                                  {word.text}
                                </span>
                              );
                            })}
                          </div>
                        ) : null}
                      </section>
                    )}
                  </div>
                )}

              {(effectiveViewMode === "text" ||
                effectiveViewMode === "split") && (
                <div
                  className={`relative rounded-2xl overflow-clip border px-6 sm:px-11 py-7 sm:py-10 min-h-[560px] ${
                    settings.readingSurface === "sepia"
                      ? "border-[#D9CCB4] dark:border-[#3A3124] bg-[#F8F1E3] dark:bg-[#1E1912] text-[#2D2418] dark:text-[#EDE2D0]"
                      : settings.readingSurface === "high-contrast"
                        ? "border-slate-900 dark:border-white bg-white dark:bg-black text-black dark:text-white"
                        : "border-[#E5E0D5] dark:border-slate-800 bg-[#FCFBF7] dark:bg-[#151A20] text-[#14171A] dark:text-slate-100"
                  } shadow-[0_6px_28px_rgba(20,23,26,0.06)] dark:shadow-[0_8px_32px_rgba(0,0,0,0.45)]`}
                >
                  {hasOriginalVisual && (
                    <BackgroundPageCanvas
                      bookId={book.id}
                      hasStoredPdfBlob={book.hasStoredPdfBlob}
                      pageNumber={currentPage?.pageNumber || 1}
                      imageDataUrl={currentPage?.imageDataUrl}
                    />
                  )}

                  <div className="relative z-10">
                    {/* Subtle Paper Header */}
                    <div className="flex flex-wrap items-center justify-between gap-2 pb-4 mb-6 border-b border-[#ECE7DC] dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                      <span className="font-mono-tabular">
                        Page {currentPage?.pageNumber || 1}
                      </span>
                      <div className="flex flex-wrap items-center gap-2">
                        {activeSentence && (
                          <div className="flex items-center gap-1 rounded-full border border-[#E2DDD0] dark:border-slate-700 px-2 py-0.5">
                            <Highlighter className="w-3 h-3 text-slate-500" />
                            {(["yellow", "green", "blue"] as const).map(
                              (col) => (
                                <button
                                  key={col}
                                  type="button"
                                  aria-label={`Highlight sentence ${col}`}
                                  onClick={() =>
                                    void handleToggleSentenceHighlight(
                                      activeSentence,
                                      col
                                    )
                                  }
                                  className={`w-3.5 h-3.5 rounded-full border border-slate-400/40 ${
                                    col === "yellow"
                                      ? "bg-amber-300"
                                      : col === "green"
                                        ? "bg-emerald-300"
                                        : "bg-sky-300"
                                  }`}
                                />
                              )
                            )}
                          </div>
                        )}
                        {activeWordToken && (
                          <button
                            type="button"
                            onClick={() => setShowLearningModal(true)}
                            title="Teach pronunciation for selected word"
                            className="min-h-[28px] px-2.5 rounded-full border border-[#E2DDD0] dark:border-slate-700 hover:bg-[#EFEBE0] dark:hover:bg-slate-800 text-[11px] font-medium text-[#14171A] dark:text-[#E5F463] flex items-center gap-1 whitespace-nowrap"
                          >
                            <Brain className="w-3 h-3" />
                            <span>Teach Word</span>
                          </button>
                        )}
                        <span>
                          {detectBookScriptSummary(
                            currentPage?.text || "",
                            parsed.primaryLanguage
                          )}
                        </span>
                      </div>
                    </div>

                    {isCurrentPageLoadingOcr ? (
                      <div className="py-16 text-center space-y-3">
                        <Loader2 className="w-7 h-7 mx-auto animate-spin text-[#14171A] dark:text-[#E5F463]" />
                        <p className="text-sm font-semibold">
                          Reading Page {currentPage?.pageNumber} with On-Device OCR...
                        </p>
                        <p className="text-xs text-slate-500 dark:text-slate-400">
                          Prioritizing this page locally so you can read and listen right away.
                        </p>
                      </div>
                    ) : parsed.paragraphs.length === 0 ? (
                      <div className="py-16 text-center space-y-3 text-sm text-slate-500 dark:text-slate-400">
                        <p>No readable text on this page.</p>
                        <div className="flex flex-wrap items-center justify-center gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingPageIdx(currentPageIndex);
                              setShowEditModal(true);
                            }}
                            className="min-h-[38px] px-4 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                          >
                            Edit or Re-scan Page
                          </button>
                        </div>
                      </div>
                    ) : (
                      <article className="space-y-6">
                        {parsed.paragraphs.map((para) => {
                          const fontClass = getParagraphFontClass(
                            para.language,
                            para.dir
                          );
                          const spacingDelta =
                            settings.lineSpacing === "compact"
                              ? -0.22
                              : settings.lineSpacing === "relaxed"
                                ? 0.35
                                : 0;
                          const baseLineHeight =
                            para.language === "ur" ||
                            (para.language === "mixed" &&
                              para.dir === "rtl" &&
                              book.primaryLanguage === "ur")
                              ? settings.urduFont === "nastaliq"
                                ? 2.45
                                : 2.05
                              : para.dir === "rtl"
                                ? 2.05
                                : 1.75;
                          const computedLineHeight = Math.max(
                            1.5,
                            baseLineHeight +
                              spacingDelta +
                              (settings.dyslexiaFriendly ? 0.2 : 0)
                          );

                          return (
                            <p
                              key={para.id}
                              lang={
                                para.language === "mixed"
                                  ? undefined
                                  : para.language
                              }
                              dir={para.dir}
                              style={{
                                fontSize: `${settings.fontSize}px`,
                                lineHeight: computedLineHeight,
                              }}
                              className={`${fontClass} ${
                                settings.dyslexiaFriendly
                                  ? "dyslexia-spacing"
                                  : ""
                              } transition-all`}
                            >
                              {para.sentences.map((sentence) => {
                                const isSentenceActive =
                                  sentence.sentenceIndex === activeSentenceIdx;
                                const savedHl = (book.highlights || []).find(
                                  (h) =>
                                    h.pageNumber === currentPageNum &&
                                    h.sentenceIndex === sentence.sentenceIndex
                                );
                                const savedHlClass =
                                  savedHl?.color === "green"
                                    ? "bg-emerald-200/45 dark:bg-emerald-800/35"
                                    : savedHl?.color === "blue"
                                      ? "bg-sky-200/45 dark:bg-sky-800/35"
                                      : savedHl?.color === "yellow"
                                        ? "bg-amber-200/45 dark:bg-amber-800/35"
                                        : "";
                                const dimByFocusRuler =
                                  Boolean(settings.focusRuler) &&
                                  !isSentenceActive;

                                return (
                                  <span
                                    key={sentence.id}
                                    data-sentence-id={sentence.id}
                                    className={`rounded-md px-0.5 py-0.5 transition-opacity ${
                                      isSentenceActive
                                        ? "bg-[#E5F463]/28 dark:bg-[#E5F463]/14"
                                        : savedHlClass
                                          ? savedHlClass
                                          : dimByFocusRuler
                                            ? "opacity-45"
                                            : ""
                                    }`}
                                  >
                                    {sentence.words.map((word) => {
                                      const isWordActive =
                                        isSentenceActive &&
                                        activeWordIdx >= 0 &&
                                        word.wordIndexInSentence ===
                                          activeWordIdx;

                                      return (
                                        <React.Fragment key={word.id}>
                                          <span
                                            data-word-id={word.id}
                                            lang={word.scriptTag}
                                            role="button"
                                            tabIndex={0}
                                            dir={
                                              word.isLatin &&
                                              para.dir === "rtl"
                                                ? "ltr"
                                                : undefined
                                            }
                                            style={
                                              word.isLatin &&
                                              para.dir === "rtl"
                                                ? { unicodeBidi: "isolate" }
                                                : undefined
                                            }
                                            onClick={() =>
                                              ttsRef.current?.playFrom(
                                                sentence.sentenceIndex,
                                                word.wordIndexInSentence
                                              )
                                            }
                                            onKeyDown={(e) => {
                                              if (
                                                e.key === "Enter" ||
                                                e.key === " "
                                              ) {
                                                e.preventDefault();
                                                ttsRef.current?.playFrom(
                                                  sentence.sentenceIndex,
                                                  word.wordIndexInSentence
                                                );
                                              }
                                            }}
                                            className={`word-token cursor-pointer px-1.5 py-0.5 rounded-md select-text ${getWordFontClass(
                                              word.scriptTag
                                            )} ${
                                              isWordActive
                                                ? "bg-[#E5F463] text-[#14171A] font-semibold"
                                                : "hover:bg-[#EFEBE0] dark:hover:bg-slate-800/80"
                                            }`}
                                          >
                                            {word.text}
                                          </span>{" "}
                                        </React.Fragment>
                                      );
                                    })}
                                  </span>
                                );
                              })}
                            </p>
                          );
                        })}
                      </article>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        </main>

        {/* Desktop Right Docked Inspector Panel */}
        {showInspector && (
          <aside className="hidden lg:flex w-[340px] shrink-0 border-l border-[#E5E0D5] dark:border-slate-800 bg-[#FAF7F0] dark:bg-[#13171C] flex-col min-h-0">
            <div className="flex-1 overflow-y-auto desk-scroll p-5">
              {inspectorBody}
            </div>
          </aside>
        )}
      </div>

      {/* Follow Reading Floating Prompt */}
      {isPlaying && settings.autoScroll && manualScrollPaused && (
        <div className="fixed bottom-[calc(4.5rem+env(safe-area-inset-bottom,0px))] left-1/2 -translate-x-1/2 z-30">
          <button
            type="button"
            onClick={handleJumpToCenter}
            className="min-h-[38px] px-4 py-1.5 rounded-full bg-[#E5F463] text-[#14171A] text-xs font-semibold shadow-lg transition-transform active:scale-95"
          >
            Follow Reading
          </button>
        </div>
      )}

      {/* Docked Audio Transport & Status Bar */}
      <footer className="shrink-0 z-30 bg-[#FAF8F2]/95 dark:bg-[#13171C]/95 backdrop-blur-md border-t border-[#E5E0D5] dark:border-slate-800 pb-[max(0.35rem,env(safe-area-inset-bottom,0px))] px-safe">
        <div className="relative w-full h-1.5 bg-[#E6E0D3] dark:bg-slate-800">
          <div
            className="absolute inset-y-0 left-0 bg-[#14171A] dark:bg-[#E5F463] transition-all duration-150"
            style={{ width: `${pageProgressPct}%` }}
          />
          <input
            type="range"
            min={0}
            max={100}
            value={pageProgressPct}
            onChange={handleScrub}
            aria-label="Page reading progress"
            className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
          />
        </div>

        <div className="h-[54px] px-2 sm:px-5 flex items-center justify-between gap-1.5 sm:gap-2 min-w-0">
          <div className="flex items-center gap-2 sm:gap-3 min-w-0 shrink-0">
            <button
              type="button"
              onClick={handleCycleSpeed}
              aria-label="Playback speed"
              className="min-h-[36px] min-w-[44px] sm:min-w-[50px] px-2.5 sm:px-3 rounded-full bg-[#EFEBE0] dark:bg-slate-800 text-xs font-semibold font-mono-tabular text-[#14171A] dark:text-slate-200 hover:bg-[#E5DFD0] dark:hover:bg-slate-700 transition-colors"
            >
              {settings.playbackRate.toFixed(
                settings.playbackRate % 1 === 0 ? 1 : 2
              )}
              x
            </button>
            {parsed.sentences.length > 0 && (
              <span className="hidden md:inline text-xs font-mono-tabular text-slate-500 dark:text-slate-400 whitespace-nowrap">
                Sentence {Math.min(activeSentenceIdx + 1, parsed.sentences.length)} /{" "}
                {parsed.sentences.length}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5 sm:gap-3 shrink-0">
            <button
              type="button"
              onClick={() => ttsRef.current?.prevSentence()}
              aria-label={t(settings.uiLanguage, "prevSentence")}
              title={t(settings.uiLanguage, "prevSentence")}
              className="min-h-[36px] min-w-[36px] sm:min-h-[40px] sm:min-w-[40px] flex items-center justify-center rounded-full bg-[#EFEBE0]/80 dark:bg-slate-800/80 text-[#14171A] dark:text-slate-200 hover:bg-[#E5DFD0] dark:hover:bg-slate-700 transition-colors"
            >
              <SkipBack className="w-4 h-4" />
            </button>

            <button
              type="button"
              disabled={isCurrentPageLoadingOcr}
              onClick={() => {
                if (parsed.sentences.length === 0) {
                  setNotice(
                    "No readable text was detected on this page. Try Next Page or Edit / OCR → Strict Re-scan."
                  );
                  return;
                }
                ttsRef.current?.togglePlayPause();
              }}
              aria-label={isPlaying ? "Pause reading" : "Play reading"}
              className="w-10 h-10 sm:w-11 sm:h-11 rounded-full bg-[#E5F463] hover:bg-[#D9EC45] text-[#14171A] flex items-center justify-center shadow-sm active:scale-95 transition-transform disabled:opacity-50"
            >
              {isLoadingAudio ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : isPlaying ? (
                <Pause className="w-4 h-4 fill-current" />
              ) : (
                <Play className="w-4 h-4 fill-current ml-0.5" />
              )}
            </button>

            <button
              type="button"
              onClick={() => ttsRef.current?.nextSentence()}
              aria-label={t(settings.uiLanguage, "nextSentence")}
              title={t(settings.uiLanguage, "nextSentence")}
              className="min-h-[36px] min-w-[36px] sm:min-h-[40px] sm:min-w-[40px] flex items-center justify-center rounded-full bg-[#EFEBE0]/80 dark:bg-slate-800/80 text-[#14171A] dark:text-slate-200 hover:bg-[#E5DFD0] dark:hover:bg-slate-700 transition-colors"
            >
              <SkipForward className="w-4 h-4" />
            </button>
          </div>

          {localPages.length > 1 ? (
            <div className="flex items-center gap-0.5 sm:gap-1 shrink-0">
              <button
                type="button"
                disabled={currentPageIndex === 0}
                onClick={() => handleGoToPage(currentPageIndex - 1)}
                aria-label="Previous page"
                className="min-h-[34px] min-w-[34px] sm:min-h-[36px] sm:min-w-[36px] flex items-center justify-center rounded-full bg-[#EFEBE0] dark:bg-slate-800 text-[#14171A] dark:text-slate-200 hover:bg-[#E5DFD0] dark:hover:bg-slate-700 disabled:opacity-35 transition-colors"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const num = Number(jumpInput);
                  if (Number.isFinite(num) && num >= 1) {
                    handleGoToPage(num - 1);
                  }
                }}
                className="flex items-center gap-1 px-0.5 sm:px-1"
              >
                <input
                  type="number"
                  min={1}
                  max={localPages.length}
                  value={jumpInput}
                  onChange={(e) => setJumpInput(e.target.value)}
                  onBlur={() => {
                    const num = Number(jumpInput);
                    if (Number.isFinite(num) && num >= 1) {
                      handleGoToPage(num - 1);
                    } else {
                      setJumpInput(String(currentPageIndex + 1));
                    }
                  }}
                  aria-label="Current page number"
                  className="w-10 sm:w-11 h-8 px-1 rounded-full border border-[#DDD7C8] dark:border-slate-700 bg-white dark:bg-[#141922] text-center text-xs font-mono-tabular focus:outline-none focus:ring-2 focus:ring-[#14171A]/20 dark:focus:ring-[#E5F463]/40"
                />
                <span className="text-xs font-mono-tabular text-slate-500 dark:text-slate-400 hidden sm:inline">
                  / {localPages.length}
                </span>
              </form>
              <button
                type="button"
                disabled={currentPageIndex >= localPages.length - 1}
                onClick={() => handleGoToPage(currentPageIndex + 1)}
                aria-label="Next page"
                className="min-h-[34px] min-w-[34px] sm:min-h-[36px] sm:min-w-[36px] flex items-center justify-center rounded-full bg-[#EFEBE0] dark:bg-slate-800 text-[#14171A] dark:text-slate-200 hover:bg-[#E5DFD0] dark:hover:bg-slate-700 disabled:opacity-35 transition-colors"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          ) : (
            <span className="hidden sm:inline text-xs font-mono-tabular text-slate-500 dark:text-slate-400 whitespace-nowrap">
              {parsed.totalWords} words
            </span>
          )}
        </div>
      </footer>

      {/* Mobile / Tablet Inspector Sheet */}
      {showInspector && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Display and voice settings"
          className="lg:hidden fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-xs pt-[max(0.75rem,env(safe-area-inset-top,0px))] pb-[max(0px,env(safe-area-inset-bottom,0px))]"
          onClick={() => setShowInspector(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-lg bg-[#FCFBF7] dark:bg-[#151A20] rounded-t-3xl sm:rounded-2xl border border-[#E5E0D5] dark:border-slate-800 p-5 sm:p-6 pb-[calc(1.25rem+env(safe-area-inset-bottom,0px))] sm:pb-6 max-h-[calc(100dvh-env(safe-area-inset-top,0px)-env(safe-area-inset-bottom,0px)-1.5rem)] overflow-y-auto"
          >
            <div className="w-10 h-1.5 bg-[#D9D2C4] dark:bg-slate-700 rounded-full mx-auto mb-3 sm:hidden" />
            {inspectorBody}
          </div>
        </div>
      )}

      {/* Edit Text & Re-Scan OCR Modal */}
      {showEditModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Edit extracted text or re-scan OCR"
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-xs pt-[max(0.75rem,env(safe-area-inset-top,0px))] pb-[max(0px,env(safe-area-inset-bottom,0px))] sm:p-4"
        >
          <div className="w-full sm:max-w-3xl bg-white dark:bg-[#141922] rounded-t-2xl sm:rounded-xl border border-slate-200 dark:border-slate-800 p-5 sm:p-6 pb-[calc(1.25rem+env(safe-area-inset-bottom,0px))] sm:pb-6 space-y-4 max-h-[calc(100dvh-env(safe-area-inset-top,0px)-env(safe-area-inset-bottom,0px)-1.5rem)] flex flex-col">
            <div className="w-10 h-1.5 bg-slate-300 dark:bg-slate-700 rounded-full mx-auto sm:hidden" />

            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="text-lg font-semibold">
                  Edit Text & OCR (Page {editedPages[editingPageIdx]?.pageNumber})
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Fix OCR typos or re-scan this page in Strict Nastaliq mode.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowEditModal(false)}
                aria-label="Close editor"
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {editError && (
              <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-200 text-xs">
                {editError}
              </div>
            )}

            <div className="flex-1 overflow-y-auto grid grid-cols-1 md:grid-cols-2 gap-4 min-h-0">
              {(editedPages[editingPageIdx]?.imageDataUrl ||
                onDemandPreviewUrl) && (
                <div className="space-y-2 flex flex-col">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
                      Original Scan (Page{" "}
                      {editedPages[editingPageIdx]?.pageNumber})
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={rescanningPageIdx !== null}
                        onClick={() => handleRescanPage(editingPageIdx)}
                        className="min-h-[34px] px-3 rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-950 text-xs font-medium flex items-center gap-1.5 disabled:opacity-50"
                      >
                        <RefreshCw
                          className={`w-3.5 h-3.5 ${
                            rescanningPageIdx === editingPageIdx
                              ? "animate-spin"
                              : ""
                          }`}
                        />
                        <span>
                          {rescanningPageIdx === editingPageIdx
                            ? "Scanning..."
                            : "Strict Re-scan"}
                        </span>
                      </button>
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-200 dark:border-slate-800 overflow-hidden bg-slate-50 dark:bg-[#0D1117] max-h-72 md:max-h-96 overflow-y-auto">
                    <img
                      src={
                        editedPages[editingPageIdx]?.imageDataUrl ||
                        onDemandPreviewUrl ||
                        ""
                      }
                      alt={`Scanned page ${editedPages[editingPageIdx]?.pageNumber}`}
                      referrerPolicy="no-referrer"
                      className="w-full h-auto object-contain"
                    />
                  </div>
                </div>
              )}

              <div
                className={`flex flex-col space-y-1.5 ${
                  editedPages[editingPageIdx]?.imageDataUrl ||
                  onDemandPreviewUrl
                    ? ""
                    : "md:col-span-2"
                }`}
              >
                <label className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  Extracted Text
                </label>
                <textarea
                  dir="auto"
                  rows={12}
                  value={editedPages[editingPageIdx]?.text || ""}
                  onChange={(e) => {
                    const val = e.target.value;
                    setEditedPages((prev) =>
                      prev.map((p, idx) =>
                        idx === editingPageIdx ? { ...p, text: val } : p
                      )
                    );
                  }}
                  className="flex-1 w-full p-3.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0D1117] text-sm sm:text-base leading-relaxed focus:outline-none focus:ring-2 focus:ring-teal-600/40"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setShowEditModal(false)}
                className="min-h-[42px] px-4 rounded-lg text-sm font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSaveEdits}
                className="min-h-[42px] px-5 rounded-lg bg-teal-700 hover:bg-teal-800 dark:bg-teal-400 dark:text-slate-950 text-white text-sm font-semibold"
              >
                Save Changes
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Bookmark Page / Chapter Modal */}
      {showBookmarkModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Save page bookmark"
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-xs pt-[max(0.75rem,env(safe-area-inset-top,0px))] pb-[max(0px,env(safe-area-inset-bottom,0px))] sm:p-4"
          onClick={() => setShowBookmarkModal(false)}
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={async (e) => {
              e.preventDefault();
              await savePageBookmark(bookmarkLabelInput);
              setShowBookmarkModal(false);
            }}
            className="w-full sm:max-w-md bg-[#FCFBF7] dark:bg-[#151A20] rounded-t-3xl sm:rounded-2xl border border-[#E5E0D5] dark:border-slate-800 p-5 sm:p-6 pb-[calc(1.25rem+env(safe-area-inset-bottom,0px))] sm:pb-6 space-y-4 max-h-[calc(100dvh-env(safe-area-inset-top,0px)-env(safe-area-inset-bottom,0px)-1.5rem)] overflow-y-auto"
          >
            <div className="w-10 h-1.5 bg-[#D9D2C4] dark:bg-slate-700 rounded-full mx-auto sm:hidden" />

            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-full bg-[#E5F463] text-[#14171A] flex items-center justify-center shrink-0">
                  <Bookmark className="w-4 h-4 fill-current" />
                </div>
                <div>
                  <h2 className="text-base font-bold text-[#14171A] dark:text-white">
                    {isCurrentPageBookmarked
                      ? `Edit Bookmark · Page ${currentPageNum}`
                      : `Bookmark Page ${currentPageNum}`}
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Save this chapter or section to your Bookmarks tab.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowBookmarkModal(false)}
                aria-label="Close bookmark dialog"
                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-full hover:bg-[#EFEBE0] dark:hover:bg-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="bookmark-label-input"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
              >
                Chapter or section name
              </label>
              <input
                id="bookmark-label-input"
                type="text"
                dir="auto"
                autoFocus
                value={bookmarkLabelInput}
                onChange={(e) => setBookmarkLabelInput(e.target.value)}
                placeholder={`Chapter or section on Page ${currentPageNum}`}
                className="w-full min-h-[42px] px-4 rounded-full border border-[#DFD9CB] dark:border-slate-700 bg-white dark:bg-[#0D1117] text-sm focus:outline-none focus:ring-2 focus:ring-[#14171A]/20 dark:focus:ring-[#E5F463]/40"
              />
            </div>

            <div className="flex items-center justify-between gap-2 pt-2 border-t border-[#ECE7DC] dark:border-slate-800">
              {isCurrentPageBookmarked ? (
                <button
                  type="button"
                  onClick={async () => {
                    await removePageBookmark(currentPageNum);
                    setShowBookmarkModal(false);
                  }}
                  className="min-h-[40px] px-4 rounded-full text-xs font-semibold text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 transition-colors"
                >
                  Remove Bookmark
                </button>
              ) : (
                <span className="text-xs text-slate-500 dark:text-slate-400 font-mono-tabular">
                  Page {currentPageNum} / {localPages.length}
                </span>
              )}

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowBookmarkModal(false)}
                  className="min-h-[40px] px-4 rounded-full text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-[#EFEBE0] dark:hover:bg-slate-800"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="min-h-[40px] px-5 rounded-full bg-[#E5F463] hover:bg-[#D9EC45] text-[#14171A] text-xs font-semibold transition-colors"
                >
                  {isCurrentPageBookmarked ? "Update Bookmark" : "Save Bookmark"}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* Reading Timer & Sleep Countdown Modal */}
      {showTimerModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Reading timer and sleep countdown"
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-xs pt-[max(0.75rem,env(safe-area-inset-top,0px))] pb-[max(0px,env(safe-area-inset-bottom,0px))] sm:p-4"
          onClick={() => setShowTimerModal(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-md bg-[#FCFBF7] dark:bg-[#151A20] rounded-t-3xl sm:rounded-2xl border border-[#E5E0D5] dark:border-slate-800 p-5 sm:p-6 pb-[calc(1.25rem+env(safe-area-inset-bottom,0px))] sm:pb-6 space-y-5 max-h-[calc(100dvh-env(safe-area-inset-top,0px)-env(safe-area-inset-bottom,0px)-1.5rem)] overflow-y-auto"
          >
            <div className="w-10 h-1.5 bg-[#D9D2C4] dark:bg-slate-700 rounded-full mx-auto sm:hidden" />

            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-full bg-[#E5F463] text-[#14171A] flex items-center justify-center shrink-0">
                  <Timer className="w-4 h-4" />
                </div>
                <div>
                  <h2 className="text-base font-bold text-[#14171A] dark:text-white">
                    Reading Timer
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Session stopwatch, daily goal &amp; sleep countdown.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowTimerModal(false)}
                aria-label="Close reading timer"
                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-full hover:bg-[#EFEBE0] dark:hover:bg-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="rounded-2xl border border-[#E5E0D5] dark:border-slate-800 bg-white dark:bg-[#10151D] p-3.5 space-y-1">
                <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  This Session
                </div>
                <div className="text-xl font-bold font-mono-tabular text-[#14171A] dark:text-white">
                  {formatDurationClock(sessionSeconds)}
                </div>
                <button
                  type="button"
                  onClick={() => setSessionSeconds(0)}
                  className="text-[11px] font-medium text-teal-700 dark:text-[#E5F463] hover:underline"
                >
                  Reset session
                </button>
              </div>

              <div className="rounded-2xl border border-[#E5E0D5] dark:border-slate-800 bg-white dark:bg-[#10151D] p-3.5 space-y-1">
                <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  Today&apos;s Total
                </div>
                <div className="text-xl font-bold font-mono-tabular text-[#14171A] dark:text-white">
                  {formatMinutesLabel(readingStats.todaySeconds)}
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono-tabular">
                  Goal: {readingStats.dailyGoalMinutes}m
                </div>
              </div>
            </div>

            {/* Focus / Sleep Countdown */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-slate-700 dark:text-slate-300">
                  Focus / Sleep Countdown
                </span>
                {countdownRemainingSec !== null && (
                  <span className="font-mono-tabular font-semibold text-[#14171A] dark:text-[#E5F463]">
                    {formatDurationClock(countdownRemainingSec)} left
                  </span>
                )}
              </div>

              <div className="grid grid-cols-4 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    countdownRemainingRef.current = null;
                    setCountdownRemainingSec(null);
                    setCountdownTotalSec(null);
                    setSleepStopMode("off");
                  }}
                  className={`min-h-[38px] rounded-full text-xs font-semibold transition-colors ${
                    sleepStopMode === "off" && countdownRemainingSec === null
                      ? "bg-[#14171A] text-white dark:bg-[#E5F463] dark:text-[#14171A]"
                      : "border border-[#DFD9CB] dark:border-slate-700 bg-white dark:bg-[#10151D] text-slate-700 dark:text-slate-300"
                  }`}
                >
                  Off
                </button>
                {[15, 30, 60].map((mins) => {
                  const sec = mins * 60;
                  const active =
                    sleepStopMode === "countdown" &&
                    countdownTotalSec === sec &&
                    countdownRemainingSec !== null;
                  return (
                    <button
                      key={mins}
                      type="button"
                      onClick={() => {
                        countdownRemainingRef.current = sec;
                        setCountdownTotalSec(sec);
                        setCountdownRemainingSec(sec);
                        setSleepStopMode("countdown");
                        setShowTimerModal(false);
                      }}
                      className={`min-h-[38px] rounded-full text-xs font-semibold font-mono-tabular transition-colors ${
                        active
                          ? "bg-[#E5F463] text-[#14171A]"
                          : "border border-[#DFD9CB] dark:border-slate-700 bg-white dark:bg-[#10151D] text-slate-700 dark:text-slate-300 hover:bg-[#EFEBE0] dark:hover:bg-slate-800"
                      }`}
                    >
                      {mins}m
                    </button>
                  );
                })}
              </div>

              <div className="grid grid-cols-2 gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    countdownRemainingRef.current = null;
                    setCountdownRemainingSec(null);
                    setCountdownTotalSec(null);
                    setSleepStopMode("page");
                    setShowTimerModal(false);
                  }}
                  className={`min-h-[38px] px-3 rounded-full text-xs font-semibold transition-colors ${
                    sleepStopMode === "page"
                      ? "bg-[#E5F463] text-[#14171A]"
                      : "border border-[#DFD9CB] dark:border-slate-700 bg-white dark:bg-[#10151D] text-slate-700 dark:text-slate-300"
                  }`}
                >
                  End of Page
                </button>
                <button
                  type="button"
                  onClick={() => {
                    countdownRemainingRef.current = null;
                    setCountdownRemainingSec(null);
                    setCountdownTotalSec(null);
                    setSleepStopMode("chapter");
                    setShowTimerModal(false);
                  }}
                  className={`min-h-[38px] px-3 rounded-full text-xs font-semibold transition-colors ${
                    sleepStopMode === "chapter"
                      ? "bg-[#E5F463] text-[#14171A]"
                      : "border border-[#DFD9CB] dark:border-slate-700 bg-white dark:bg-[#10151D] text-slate-700 dark:text-slate-300"
                  }`}
                >
                  End of Chapter
                </button>
              </div>

              <label className="flex items-center justify-between gap-3 pt-1 cursor-pointer text-xs text-slate-700 dark:text-slate-300">
                <span>Pause audio automatically when countdown finishes</span>
                <input
                  type="checkbox"
                  checked={pauseAudioOnTimerEnd}
                  onChange={(e) => setPauseAudioOnTimerEnd(e.target.checked)}
                  className="w-4 h-4 accent-[#14171A] dark:accent-[#E5F463]"
                />
              </label>
            </div>

            {/* Daily Goal Quick Selector */}
            <div className="pt-2 border-t border-[#ECE7DC] dark:border-slate-800 flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-slate-600 dark:text-slate-400">
                Daily goal
              </span>
              <div className="flex items-center gap-1.5">
                {[15, 30, 45, 60].map((mins) => (
                  <button
                    key={mins}
                    type="button"
                    onClick={() => setReadingStats(setDailyReadingGoal(mins))}
                    className={`min-h-[30px] px-2.5 rounded-full text-xs font-mono-tabular font-semibold transition-colors ${
                      readingStats.dailyGoalMinutes === mins
                        ? "bg-[#E5F463] text-[#14171A]"
                        : "bg-[#EFEBE0] dark:bg-slate-800 text-slate-700 dark:text-slate-300"
                    }`}
                  >
                    {mins}m
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Voice Diagnostic Overlay */}
      {showDiagnosticOverlay && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Voice Diagnostic"
          className="fixed inset-0 z-50 overflow-y-auto bg-white dark:bg-[#0e1114]"
        >
          <VoiceDiagnosticView
            settings={settings}
            onUpdateSettings={(next) =>
              onUpdateSettings({ ...settings, ...next })
            }
            onBack={() => setShowDiagnosticOverlay(false)}
            onOpenDeviceSetup={() => {
              setShowDiagnosticOverlay(false);
              onOpenDeviceSetup?.("voices");
            }}
          />
        </div>
      )}

      {/* Pronunciation Dictionary & OCR Auto-Fixes */}
      <SelfLearningPanel
        isOpen={showLearningModal}
        initialWrittenWord={activeWordToken?.text || ""}
        initialLanguage={parsed.primaryLanguage}
        onClose={() => setShowLearningModal(false)}
        onRulesChanged={() => setLearningVersion((v) => v + 1)}
      />

      {/* Urdu Voice Missing Guide */}
      <UrduVoiceGuideModal
        isOpen={showUrduGuide}
        uiLanguage={settings.uiLanguage}
        onVoicesUpdated={() => {
          setVoiceStatus(inspectDeviceVoices());
          ttsRef.current?.refreshVoices();
        }}
        onClose={() => setShowUrduGuide(false)}
      />

      {/* Offline Privacy & Licenses Modal */}
      <ComplianceCenterModal
        isOpen={Boolean(complianceTab)}
        initialTab={complianceTab || "privacy"}
        settings={settings}
        onUpdateSettings={(next) =>
          onUpdateSettings({ ...settings, ...next })
        }
        onAllDataErased={() => {
          onBackToLibrary();
        }}
        onClose={() => setComplianceTab(null)}
      />
    </div>
  );
};
