import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowLeft,
  Check,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Edit3,
  Eye,
  FileText,
  Loader2,
  Moon,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  RotateCw,
  SlidersHorizontal,
  Stethoscope,
  Sun,
  Volume2,
  X,
} from "lucide-react";
import { OriginalPageViewer } from "./OriginalPageViewer";
import { BackgroundPageCanvas } from "./BackgroundPageCanvas";
import { VoiceDiagnosticView } from "./VoiceDiagnosticView";
import type {
  Book,
  BookPage,
  CloudTtsProvider,
  DeviceVoiceStatus,
  ReaderSettings,
  ReadingProgress,
} from "../types/book";
import {
  detectLanguage,
  formatLanguageLabel,
  parseDocumentText,
  preprocessSentencesForTts,
} from "../lib/textProcessor";
import {
  HybridTtsController,
  inspectDeviceVoices,
  previewAiVoice,
} from "../lib/ttsEngine";
import { ALL_AI_VOICES, type AiVoiceOption } from "../lib/aiVoices";
import { rescanPageWithGemini } from "../lib/documentExtractor";
import { PdfOcrScheduler } from "../lib/ocrScheduler";

interface ReaderViewProps {
  book: Book;
  settings: ReaderSettings;
  onUpdateSettings: (next: ReaderSettings) => void;
  onBackToLibrary: () => void;
  onSaveProgress: (bookId: string, progress: ReadingProgress) => void;
  onUpdateBook: (updatedBook: Book) => Promise<void>;
}

const SPEED_STEPS = [0.5, 0.75, 1.0, 1.25, 1.5, 2.0];

export const ReaderView: React.FC<ReaderViewProps> = ({
  book,
  settings,
  onUpdateSettings,
  onBackToLibrary,
  onSaveProgress,
  onUpdateBook,
}) => {
  const [localPages, setLocalPages] = useState<BookPage[]>(book.pages);
  const [currentPageIndex, setCurrentPageIndex] = useState(
    Math.min(
      book.lastRead?.pageIndex || 0,
      Math.max(0, book.pages.length - 1)
    )
  );

  const currentPage = localPages[currentPageIndex] || localPages[0];

  const parsed = useMemo(() => {
    const pageText = currentPage?.text || "";
    const langHint =
      book.primaryLanguage || (pageText ? detectLanguage(pageText) : "mixed");
    return parseDocumentText(pageText, langHint);
  }, [currentPage?.text, book.primaryLanguage]);

  const ttsPreparedSentences = useMemo(
    () => preprocessSentencesForTts(parsed.sentences),
    [parsed.sentences]
  );

  const [isPlaying, setIsPlaying] = useState(false);
  const [isLoadingAudio, setIsLoadingAudio] = useState(false);
  const [activeSentenceIdx, setActiveSentenceIdx] = useState(
    book.lastRead?.sentenceIndex || 0
  );
  const [activeWordIdx, setActiveWordIdx] = useState(
    book.lastRead?.wordIndexInSentence || 0
  );
  const [notice, setNotice] = useState<string | null>(null);
  const [voiceStatus, setVoiceStatus] = useState<DeviceVoiceStatus>(() =>
    inspectDeviceVoices()
  );

  const [ocrStatus, setOcrStatus] = useState({
    isRunning: false,
    isPaused: false,
    completedCount: book.pages.filter(
      (p) => p.ocrStatus !== "pending" && p.ocrStatus !== "processing"
    ).length,
    totalCount: book.pages.length,
    errorMessage: null as string | null,
  });

  const [showSettingsSheet, setShowSettingsSheet] = useState(false);
  const [settingsSubPage, setSettingsSubPage] = useState<"main" | "diagnostic">(
    "main"
  );
  const [showEditModal, setShowEditModal] = useState(false);
  const [showPageJump, setShowPageJump] = useState(false);
  const [jumpInput, setJumpInput] = useState(String(currentPageIndex + 1));

  const [editedPages, setEditedPages] = useState<BookPage[]>(book.pages);
  const [editingPageIdx, setEditingPageIdx] = useState(currentPageIndex);
  const [onDemandPreviewUrl, setOnDemandPreviewUrl] = useState<string | null>(
    null
  );
  const [rescanningPageIdx, setRescanningPageIdx] = useState<number | null>(null);
  const [editError, setEditError] = useState<string | null>(null);
  const [isPreviewingVoice, setIsPreviewingVoice] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [activeVoiceCategory, setActiveVoiceCategory] = useState<
    AiVoiceOption["category"]
  >(() => {
    const found = ALL_AI_VOICES.find((v) => v.id === settings.studioVoice);
    return found ? found.category : "Warm & Clear";
  });
  const [cloudTtsStatus, setCloudTtsStatus] = useState<{
    hasGeminiStudio: boolean;
    hasGoogleCloudTts: boolean;
  } | null>(null);
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);

  const [manualScrollPaused, setManualScrollPaused] = useState(false);
  const manualScrollTimerRef = useRef<number | null>(null);
  const ttsRef = useRef<HybridTtsController | null>(null);
  const schedulerRef = useRef<PdfOcrScheduler | null>(null);
  const progressTimerRef = useRef<number | null>(null);
  const pendingAutoPlayPageRef = useRef<number | null>(null);

  const latestPosRef = useRef({
    pageIndex: currentPageIndex,
    sentenceIndex: activeSentenceIdx,
    wordIndexInSentence: activeWordIdx,
  });
  const localPagesRef = useRef(localPages);
  localPagesRef.current = localPages;
  const currentPageIndexRef = useRef(currentPageIndex);
  currentPageIndexRef.current = currentPageIndex;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  // Refresh device voices
  useEffect(() => {
    const refreshVoices = () => setVoiceStatus(inspectDeviceVoices());
    refreshVoices();
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.addEventListener("voiceschanged", refreshVoices);
      return () => {
        window.speechSynthesis.removeEventListener(
          "voiceschanged",
          refreshVoices
        );
      };
    }
  }, []);

  // Check available server-side cloud TTS providers once
  useEffect(() => {
    fetch("/api/tts/status")
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data) setCloudTtsStatus(data);
      })
      .catch(() => {});
  }, []);

  // Sync pages when opening a different book
  useEffect(() => {
    setLocalPages(book.pages);
    setEditedPages(book.pages);
    const startPage = Math.min(
      book.lastRead?.pageIndex || 0,
      Math.max(0, book.pages.length - 1)
    );
    setCurrentPageIndex(startPage);
    setEditingPageIdx(startPage);
  }, [book.id]);

  // Background Priority + Batched OCR Scheduler for scanned PDFs
  useEffect(() => {
    const hasPending = book.pages.some(
      (p) => p.ocrStatus === "pending" || p.ocrStatus === "error"
    );
    if (!hasPending && !book.hasStoredPdfBlob) return;

    const scheduler = new PdfOcrScheduler(book, settings.ocrSpeedMode, {
      onPagesUpdated: (patchMap) => {
        setLocalPages((prev) =>
          prev.map((p) =>
            patchMap.has(p.pageNumber)
              ? { ...p, ...patchMap.get(p.pageNumber)! }
              : p
          )
        );
        setEditedPages((prev) =>
          prev.map((p) =>
            patchMap.has(p.pageNumber)
              ? { ...p, ...patchMap.get(p.pageNumber)! }
              : p
          )
        );
      },
      onStatusChange: (status) => setOcrStatus(status),
    });

    schedulerRef.current = scheduler;
    void scheduler.initAndStart((book.lastRead?.pageIndex || 0) + 1);

    return () => {
      scheduler.dispose();
      schedulerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book.id]);

  useEffect(() => {
    schedulerRef.current?.setSpeedMode(settings.ocrSpeedMode);
  }, [settings.ocrSpeedMode]);

  const computeBookProgressPct = (
    pIdx: number,
    sIdx: number,
    wIdx: number
  ): number => {
    const totalPages = Math.max(1, localPagesRef.current.length);
    let withinPageRatio = 0;
    if (parsed.totalWords > 0 && parsed.sentences.length > 0) {
      const sentence = parsed.sentences[sIdx];
      const token = sentence?.words[wIdx] || sentence?.words[0];
      if (token) {
        withinPageRatio = (token.globalWordIndex + 1) / parsed.totalWords;
      }
    }
    return Math.min(
      100,
      Math.round(((pIdx + withinPageRatio) / totalPages) * 100)
    );
  };

  // Initialize HybridTtsController
  useEffect(() => {
    const controller = new HybridTtsController(settings, {
      onPositionChange: (sIdx, wIdx) => {
        setActiveSentenceIdx(sIdx);
        setActiveWordIdx(wIdx);
        latestPosRef.current = {
          pageIndex: currentPageIndexRef.current,
          sentenceIndex: sIdx,
          wordIndexInSentence: wIdx,
        };
      },
      onPlayStateChange: (playing) => setIsPlaying(playing),
      onLoadingAudioChange: (loading) => setIsLoadingAudio(loading),
      onNotice: (msg) => setNotice(msg),
      onFinishedBook: () => {
        const curIdx = currentPageIndexRef.current;
        const total = localPagesRef.current.length;
        if (curIdx + 1 < total) {
          const nextIdx = curIdx + 1;
          pendingAutoPlayPageRef.current = nextIdx;
          setCurrentPageIndex(nextIdx);
          setActiveSentenceIdx(0);
          setActiveWordIdx(0);
          window.scrollTo({ top: 0, behavior: "smooth" });
        } else {
          onSaveProgress(book.id, {
            pageIndex: curIdx,
            sentenceIndex: Math.max(0, parsed.sentences.length - 1),
            wordIndexInSentence: 0,
            progressPct: 100,
            updatedAt: Date.now(),
          });
        }
      },
    });

    controller.setSentences(ttsPreparedSentences);
    const safeS = Math.min(
      book.lastRead?.sentenceIndex || 0,
      Math.max(0, ttsPreparedSentences.length - 1)
    );
    const safeW = book.lastRead?.wordIndexInSentence || 0;
    controller.setCursorSilently(safeS, safeW);

    ttsRef.current = controller;

    return () => {
      if (progressTimerRef.current !== null) {
        window.clearTimeout(progressTimerRef.current);
      }
      const pos = latestPosRef.current;
      const pct = computeBookProgressPct(
        pos.pageIndex,
        pos.sentenceIndex,
        pos.wordIndexInSentence
      );
      onSaveProgress(book.id, {
        pageIndex: pos.pageIndex,
        sentenceIndex: pos.sentenceIndex,
        wordIndexInSentence: pos.wordIndexInSentence,
        progressPct: pct,
        updatedAt: Date.now(),
      });
      controller.dispose();
      ttsRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book.id]);

  // Update TTS sentences when page changes or background OCR populates current page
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

  // Whenever user switches to a page that is pending OCR, prioritize it immediately!
  useEffect(() => {
    if (!currentPage) return;
    if (
      currentPage.ocrStatus === "pending" ||
      currentPage.ocrStatus === "error"
    ) {
      void schedulerRef.current?.prioritizePage(currentPage.pageNumber);
    }
    setJumpInput(String(currentPageIndex + 1));
  }, [currentPageIndex, currentPage?.pageNumber, currentPage?.ocrStatus]);

  // Update settings live on TTS controller
  useEffect(() => {
    ttsRef.current?.updateSettings(settings);
  }, [settings]);

  // Debounced progress saving
  useEffect(() => {
    if (progressTimerRef.current !== null) {
      window.clearTimeout(progressTimerRef.current);
    }
    progressTimerRef.current = window.setTimeout(() => {
      const pct = computeBookProgressPct(
        currentPageIndex,
        activeSentenceIdx,
        activeWordIdx
      );
      onSaveProgress(book.id, {
        pageIndex: currentPageIndex,
        sentenceIndex: activeSentenceIdx,
        wordIndexInSentence: activeWordIdx,
        progressPct: pct,
        updatedAt: Date.now(),
      });
    }, 700);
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

  // Smart Auto-Scroll
  const activeWordToken =
    parsed.sentences[activeSentenceIdx]?.words[activeWordIdx];
  const activeWordId = activeWordToken?.id;

  useEffect(() => {
    if (
      !isPlaying ||
      !settings.autoScroll ||
      manualScrollPaused ||
      !activeWordId
    ) {
      return;
    }
    const el = document.querySelector<HTMLElement>(
      `[data-word-id="${activeWordId}"]`
    );
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const vh = window.innerHeight;
    if (rect.top < vh * 0.22 || rect.bottom > vh * 0.72) {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [activeWordId, isPlaying, settings.autoScroll, manualScrollPaused]);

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
    if (!activeWordId) return;
    const el = document.querySelector<HTMLElement>(
      `[data-word-id="${activeWordId}"]`
    );
    el?.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  const handleGoToPage = (targetIdx: number) => {
    const clamped = Math.max(0, Math.min(localPages.length - 1, targetIdx));
    if (clamped === currentPageIndex) return;
    ttsRef.current?.pause();
    pendingAutoPlayPageRef.current = null;
    setCurrentPageIndex(clamped);
    setActiveSentenceIdx(0);
    setActiveWordIdx(0);
    ttsRef.current?.setCursorSilently(0, 0);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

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
      const res = await rescanPageWithGemini(previewUrl, page.pageNumber);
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
        err instanceof Error ? err.message : "Could not re-scan page."
      );
    } finally {
      setRescanningPageIdx(null);
    }
  };

  const handleSaveEdits = async () => {
    ttsRef.current?.pause();
    setLocalPages(editedPages);
    schedulerRef.current?.syncPages(editedPages);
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
    if (
      lang === "ur" ||
      (lang === "mixed" && dir === "rtl" && book.primaryLanguage === "ur")
    ) {
      return settings.urduFont === "nastaliq"
        ? "font-urdu-nastaliq"
        : "font-arabic-naskh";
    }
    if (lang === "ar" || (lang === "mixed" && dir === "rtl")) {
      return "font-arabic-naskh";
    }
    return "font-prose-en";
  };

  const isCurrentPageLoadingOcr =
    currentPage?.ocrStatus === "pending" ||
    currentPage?.ocrStatus === "processing";

  const hasPendingBackgroundOcr =
    ocrStatus.totalCount > 1 && ocrStatus.completedCount < ocrStatus.totalCount;

  const hasOriginalVisual = Boolean(
    book.hasStoredPdfBlob || currentPage?.imageDataUrl
  );
  const effectiveViewMode = hasOriginalVisual
    ? settings.preferredViewMode || "original"
    : "text";
  const activeSentence =
    parsed.sentences[activeSentenceIdx] || parsed.sentences[0];

  return (
    <div
      onWheel={handleUserScrollIntent}
      onTouchMove={handleUserScrollIntent}
      className="min-h-screen flex flex-col bg-[#FAF9F6] dark:bg-[#0C0F12] text-zinc-900 dark:text-slate-100"
    >
      {/* Compact Sticky Top Bar (52px) */}
      <header className="sticky top-0 z-30 h-[52px] border-b border-zinc-200/80 dark:border-slate-800/80 bg-[#FAF9F6]/90 dark:bg-[#0C0F12]/90 backdrop-blur-md">
        <div className="max-w-5xl mx-auto h-full px-2 sm:px-6 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => {
              ttsRef.current?.pause();
              onBackToLibrary();
            }}
            aria-label="Back to library"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl hover:bg-zinc-200/60 dark:hover:bg-slate-800/70 transition-colors shrink-0"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>

          <div className="min-w-0 flex-1 text-center px-2">
            <h1 dir="auto" className="text-sm sm:text-base font-semibold truncate">
              {book.title}
            </h1>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => {
                setEditingPageIdx(currentPageIndex);
                setShowEditModal(true);
              }}
              aria-label="Edit text or re-scan OCR"
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-zinc-700 dark:text-slate-300 hover:bg-zinc-200/60 dark:hover:bg-slate-800/70 transition-colors"
            >
              <Edit3 className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={() => setShowSettingsSheet(true)}
              aria-label="Display and voice settings"
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-zinc-700 dark:text-slate-300 hover:bg-zinc-200/60 dark:hover:bg-slate-800/70 transition-colors"
            >
              <SlidersHorizontal className="w-4 h-4" />
            </button>
          </div>
        </div>
      </header>

      {/* Main Reading Canvas */}
      <main
        className={`flex-1 w-full mx-auto px-4 sm:px-8 pt-4 pb-36 space-y-5 ${
          effectiveViewMode === "split" ? "max-w-6xl" : "max-w-3xl"
        }`}
      >
        {/* Multi-page Navigator & Background OCR Status */}
        {localPages.length > 1 && (
          <div className="rounded-2xl border border-zinc-200 dark:border-slate-800 bg-[#F3F1EC]/70 dark:bg-[#151A20] p-3 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                disabled={currentPageIndex === 0}
                onClick={() => handleGoToPage(currentPageIndex - 1)}
                className="min-h-[44px] px-3.5 rounded-xl border border-zinc-200 dark:border-slate-700 bg-white dark:bg-[#1B222A] text-xs font-medium flex items-center gap-1 disabled:opacity-40"
              >
                <ChevronLeft className="w-4 h-4" />
                <span>Prev</span>
              </button>

              {showPageJump ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const num = Number(jumpInput);
                    if (Number.isFinite(num) && num >= 1) {
                      handleGoToPage(num - 1);
                    }
                    setShowPageJump(false);
                  }}
                  className="flex items-center gap-1.5"
                >
                  <input
                    type="number"
                    min={1}
                    max={localPages.length}
                    value={jumpInput}
                    onChange={(e) => setJumpInput(e.target.value)}
                    autoFocus
                    className="w-20 min-h-[42px] px-2.5 rounded-lg border border-teal-600 bg-white dark:bg-[#0C0F12] text-center text-xs font-mono-tabular"
                  />
                  <button
                    type="submit"
                    className="min-h-[42px] px-3 rounded-lg bg-teal-700 text-white dark:bg-teal-400 dark:text-zinc-950 text-xs font-semibold"
                  >
                    Go
                  </button>
                </form>
              ) : (
                <button
                  type="button"
                  onClick={() => setShowPageJump(true)}
                  className="min-h-[44px] px-3 rounded-xl text-xs font-medium font-mono-tabular hover:bg-zinc-200/60 dark:hover:bg-slate-800 transition-colors"
                >
                  Page {currentPageIndex + 1} / {localPages.length}
                </button>
              )}

              <button
                type="button"
                disabled={currentPageIndex >= localPages.length - 1}
                onClick={() => handleGoToPage(currentPageIndex + 1)}
                className="min-h-[44px] px-3.5 rounded-xl border border-zinc-200 dark:border-slate-700 bg-white dark:bg-[#1B222A] text-xs font-medium flex items-center gap-1 disabled:opacity-40"
              >
                <span>Next</span>
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>

            {hasPendingBackgroundOcr && (
              <div className="pt-2 border-t border-zinc-200/80 dark:border-slate-800 space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="text-zinc-600 dark:text-slate-300 font-mono-tabular">
                    Background OCR: {ocrStatus.completedCount} /{" "}
                    {ocrStatus.totalCount} pages ready
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        onUpdateSettings({
                          ...settings,
                          ocrSpeedMode:
                            settings.ocrSpeedMode === "fast"
                              ? "accurate"
                              : "fast",
                        })
                      }
                      className="px-2.5 py-1 rounded-lg border border-zinc-300 dark:border-slate-700 bg-white dark:bg-[#1B222A] font-medium"
                    >
                      {settings.ocrSpeedMode === "fast"
                        ? "Fast Mode"
                        : "Strict Nastaliq"}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        ocrStatus.isPaused
                          ? schedulerRef.current?.resume()
                          : schedulerRef.current?.pause()
                      }
                      className="px-2.5 py-1 rounded-lg bg-zinc-900 text-white dark:bg-slate-100 dark:text-zinc-950 font-medium"
                    >
                      {ocrStatus.isPaused ? "Resume" : "Pause"}
                    </button>
                  </div>
                </div>
                <div className="h-1.5 w-full rounded-full bg-zinc-200 dark:bg-slate-800 overflow-hidden">
                  <div
                    className="h-full bg-teal-600 dark:bg-teal-400 transition-all duration-300"
                    style={{
                      width: `${Math.round(
                        (ocrStatus.completedCount /
                          Math.max(1, ocrStatus.totalCount)) *
                          100
                      )}%`,
                    }}
                  />
                </div>
                {ocrStatus.errorMessage && (
                  <p className="text-[11px] text-amber-700 dark:text-amber-300">
                    {ocrStatus.errorMessage}
                  </p>
                )}
              </div>
            )}
          </div>
        )}

        {/* Document Metadata + Original/Text/Split View Switcher */}
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-zinc-200/70 dark:border-slate-800/80">
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-zinc-500 dark:text-slate-400">
            <span>{formatLanguageLabel(parsed.primaryLanguage)}</span>
            {parsed.totalWords > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono-tabular">
                  {parsed.totalWords} words
                </span>
              </>
            )}
            <span aria-hidden="true">·</span>
            <span className="font-mono-tabular text-teal-700 dark:text-teal-400 font-medium">
              {bookProgressPct}% book
            </span>
          </div>

          {hasOriginalVisual && (
            <div className="flex items-center gap-1 p-1 rounded-xl bg-zinc-200/70 dark:bg-slate-800/80">
              <button
                type="button"
                onClick={() =>
                  onUpdateSettings({
                    ...settings,
                    preferredViewMode: "original",
                  })
                }
                className={`min-h-[34px] px-2.5 rounded-lg text-xs font-medium flex items-center gap-1.5 whitespace-nowrap transition-colors ${
                  effectiveViewMode === "original"
                    ? "bg-white dark:bg-slate-900 text-zinc-900 dark:text-white shadow-xs"
                    : "text-zinc-600 dark:text-slate-400"
                }`}
              >
                <Eye className="w-3.5 h-3.5" />
                <span>Original</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  onUpdateSettings({ ...settings, preferredViewMode: "text" })
                }
                className={`min-h-[34px] px-2.5 rounded-lg text-xs font-medium flex items-center gap-1.5 whitespace-nowrap transition-colors ${
                  effectiveViewMode === "text"
                    ? "bg-white dark:bg-slate-900 text-zinc-900 dark:text-white shadow-xs"
                    : "text-zinc-600 dark:text-slate-400"
                }`}
              >
                <FileText className="w-3.5 h-3.5" />
                <span>Text</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  onUpdateSettings({ ...settings, preferredViewMode: "split" })
                }
                className={`hidden md:flex min-h-[34px] px-2.5 rounded-lg text-xs font-medium items-center gap-1.5 whitespace-nowrap transition-colors ${
                  effectiveViewMode === "split"
                    ? "bg-white dark:bg-slate-900 text-zinc-900 dark:text-white shadow-xs"
                    : "text-zinc-600 dark:text-slate-400"
                }`}
              >
                <Columns2 className="w-3.5 h-3.5" />
                <span>Split</span>
              </button>
            </div>
          )}
        </div>

        {/* Voice Notice Banner */}
        {notice && (
          <div className="rounded-2xl border border-amber-300/80 dark:border-amber-800/70 bg-amber-50/80 dark:bg-amber-950/30 p-3.5 text-xs sm:text-sm text-amber-950 dark:text-amber-100 flex items-start justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-amber-700 dark:text-amber-400" />
              <div className="space-y-1.5">
                <p>{notice}</p>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateSettings({ ...settings, voiceMode: "studio" })
                    }
                    className="min-h-[36px] px-3 py-1 rounded-lg bg-amber-900 text-white dark:bg-amber-400 dark:text-zinc-950 text-xs font-semibold"
                  >
                    Use Built-in Natural Voice
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowSettingsSheet(true)}
                    className="min-h-[36px] px-3 py-1 rounded-lg border border-amber-400/60 dark:border-amber-700 text-xs font-medium"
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
              className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg hover:bg-amber-200/40 dark:hover:bg-amber-900/40 shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Reading Content: Original Page View, Text View, or Split View */}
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

                {/* Synchronized Spoken-Word Strip when viewing Original Page */}
                {effectiveViewMode === "original" && (
                  <section
                    aria-label="Synchronized reading caption"
                    className="rounded-2xl border border-zinc-200/90 dark:border-slate-800 bg-white dark:bg-[#151A20] shadow-[0_2px_12px_rgba(0,0,0,0.04)] p-4 space-y-2.5"
                  >
                    <div className="flex items-center justify-between gap-2 text-xs text-zinc-500 dark:text-slate-400">
                      <span className="font-medium text-zinc-700 dark:text-slate-300">
                        {isCurrentPageLoadingOcr
                          ? "Preparing audio text for this page..."
                          : isPlaying
                            ? "Now Reading"
                            : "Tap any word to listen from there"}
                      </span>
                      {parsed.sentences.length > 1 && (
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            disabled={activeSentenceIdx === 0}
                            onClick={() => {
                              const prev = Math.max(0, activeSentenceIdx - 1);
                              if (isPlaying) {
                                ttsRef.current?.playFrom(prev, 0);
                              } else {
                                ttsRef.current?.setCursorSilently(prev, 0);
                              }
                            }}
                            aria-label="Previous sentence"
                            className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg hover:bg-zinc-100 dark:hover:bg-slate-800 disabled:opacity-35"
                          >
                            <ChevronLeft className="w-4 h-4" />
                          </button>
                          <span className="font-mono-tabular px-1">
                            {activeSentenceIdx + 1}/{parsed.sentences.length}
                          </span>
                          <button
                            type="button"
                            disabled={
                              activeSentenceIdx >= parsed.sentences.length - 1
                            }
                            onClick={() => {
                              const next = Math.min(
                                parsed.sentences.length - 1,
                                activeSentenceIdx + 1
                              );
                              if (isPlaying) {
                                ttsRef.current?.playFrom(next, 0);
                              } else {
                                ttsRef.current?.setCursorSilently(next, 0);
                              }
                            }}
                            aria-label="Next sentence"
                            className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg hover:bg-zinc-100 dark:hover:bg-slate-800 disabled:opacity-35"
                          >
                            <ChevronRight className="w-4 h-4" />
                          </button>
                        </div>
                      )}
                    </div>

                    {isCurrentPageLoadingOcr ? (
                      <div className="flex items-center gap-2 py-2 text-xs text-zinc-500 dark:text-slate-400">
                        <Loader2 className="w-4 h-4 animate-spin text-teal-700 dark:text-teal-400" />
                        <span>
                          Extracting Nastaliq/Arabic/English audio text in the
                          background...
                        </span>
                      </div>
                    ) : activeSentence ? (
                      <p
                        dir={activeSentence.dir}
                        style={{
                          fontSize: `${Math.min(24, settings.fontSize)}px`,
                        }}
                        className={`${getParagraphFontClass(
                          activeSentence.language,
                          activeSentence.dir
                        )} text-zinc-900 dark:text-slate-100`}
                      >
                        {activeSentence.words.map((word) => {
                          const isWordActive =
                            word.wordIndexInSentence === activeWordIdx;
                          return (
                            <React.Fragment key={word.id}>
                              <span
                                role="button"
                                tabIndex={0}
                                dir={
                                  word.isLatin && activeSentence.dir === "rtl"
                                    ? "ltr"
                                    : undefined
                                }
                                style={
                                  word.isLatin && activeSentence.dir === "rtl"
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
                                className={`word-token cursor-pointer px-1 py-0.5 select-text ${
                                  isWordActive
                                    ? "bg-teal-700 text-white dark:bg-teal-400 dark:text-zinc-950 font-medium"
                                    : "hover:bg-zinc-200/70 dark:hover:bg-slate-800/80"
                                }`}
                              >
                                {word.text}
                              </span>{" "}
                            </React.Fragment>
                          );
                        })}
                      </p>
                    ) : null}
                  </section>
                )}
              </div>
            )}

          {(effectiveViewMode === "text" || effectiveViewMode === "split") && (
            <div
              className={`relative rounded-2xl overflow-clip ${
                hasOriginalVisual
                  ? "border border-zinc-200/80 dark:border-slate-800/80 bg-[#FAF9F6] dark:bg-[#0C0F12] p-5 sm:p-7 min-h-[420px]"
                  : ""
              }`}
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
                {isCurrentPageLoadingOcr ? (
                  <div className="rounded-2xl border border-zinc-200/90 dark:border-slate-800/90 bg-white/85 dark:bg-[#151A20]/85 backdrop-blur-xs p-8 text-center space-y-3">
                    <Loader2 className="w-7 h-7 mx-auto animate-spin text-teal-700 dark:text-teal-400" />
                    <p className="text-sm font-semibold">
                      Reading Page {currentPage?.pageNumber} with OCR...
                    </p>
                    <p className="text-xs text-zinc-500 dark:text-slate-400">
                      Prioritizing this page now so you can read and listen right
                      away.
                    </p>
                  </div>
                ) : (
                  <article className="space-y-6">
                    {parsed.paragraphs.map((para) => {
                      const fontClass = getParagraphFontClass(
                        para.language,
                        para.dir
                      );

                    return (
                      <p
                        key={para.id}
                        dir={para.dir}
                        style={{ fontSize: `${settings.fontSize}px` }}
                        className={`${fontClass} text-zinc-900 dark:text-slate-100 transition-all`}
                      >
                        {para.sentences.map((sentence) => {
                          const isSentenceActive =
                            sentence.sentenceIndex === activeSentenceIdx;

                          return (
                            <span
                              key={sentence.id}
                              className={`rounded-xl px-1 py-0.5 transition-colors ${
                                isSentenceActive
                                  ? "bg-teal-600/[0.06] dark:bg-teal-400/[0.08]"
                                  : ""
                              }`}
                            >
                              {sentence.words.map((word) => {
                                const isWordActive =
                                  isSentenceActive &&
                                  word.wordIndexInSentence === activeWordIdx;

                                return (
                                  <React.Fragment key={word.id}>
                                    <span
                                      data-word-id={word.id}
                                      role="button"
                                      tabIndex={0}
                                      dir={
                                        word.isLatin && para.dir === "rtl"
                                          ? "ltr"
                                          : undefined
                                      }
                                      style={
                                        word.isLatin && para.dir === "rtl"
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
                                      className={`word-token cursor-pointer px-1 py-0.5 select-text ${
                                        isWordActive
                                          ? "bg-teal-700 text-white dark:bg-teal-400 dark:text-zinc-950 font-medium"
                                          : "hover:bg-zinc-200/70 dark:hover:bg-slate-800/80"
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

        {/* Bottom Page Next/Prev Quick Row */}
        {localPages.length > 1 && !isCurrentPageLoadingOcr && (
          <div className="pt-6 border-t border-zinc-200 dark:border-slate-800 flex items-center justify-between gap-3">
            <button
              type="button"
              disabled={currentPageIndex === 0}
              onClick={() => handleGoToPage(currentPageIndex - 1)}
              className="min-h-[44px] px-4 rounded-xl border border-zinc-200 dark:border-slate-800 text-sm font-medium flex items-center gap-1.5 disabled:opacity-40"
            >
              <ChevronLeft className="w-4 h-4" />
              <span>Previous Page</span>
            </button>
            <button
              type="button"
              disabled={currentPageIndex >= localPages.length - 1}
              onClick={() => handleGoToPage(currentPageIndex + 1)}
              className="min-h-[44px] px-4 rounded-xl bg-zinc-900 text-white dark:bg-slate-100 dark:text-zinc-950 text-sm font-medium flex items-center gap-1.5 disabled:opacity-40"
            >
              <span>Next Page</span>
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        )}
      </main>

      {/* Follow Reading button when scrolled away */}
      {isPlaying && settings.autoScroll && manualScrollPaused && (
        <div className="fixed bottom-20 left-1/2 -translate-x-1/2 z-30">
          <button
            type="button"
            onClick={handleJumpToCenter}
            className="min-h-[40px] px-4 py-2 rounded-xl bg-zinc-900 text-white dark:bg-slate-100 dark:text-zinc-950 text-xs font-semibold shadow-lg transition-transform active:scale-95"
          >
            Follow Reading
          </button>
        </div>
      )}

      {/* Compact Sticky Bottom Audio Player (64px) */}
      <footer className="fixed bottom-0 left-0 right-0 z-30 bg-white/95 dark:bg-[#151A20]/95 backdrop-blur-md border-t border-zinc-200 dark:border-slate-800 pb-safe">
        <div className="relative w-full h-1.5 bg-zinc-200 dark:bg-slate-800">
          <div
            className="absolute inset-y-0 left-0 bg-teal-600 dark:bg-teal-400 transition-all duration-150"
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

        <div className="max-w-3xl mx-auto h-[60px] px-3 sm:px-6 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={handleCycleSpeed}
            aria-label="Playback speed"
            className="min-h-[44px] min-w-[52px] px-2 rounded-xl text-xs font-semibold font-mono-tabular text-zinc-700 dark:text-slate-200 hover:bg-zinc-100 dark:hover:bg-slate-800 transition-colors"
          >
            {settings.playbackRate.toFixed(
              settings.playbackRate % 1 === 0 ? 1 : 2
            )}
            x
          </button>

          <div className="flex items-center gap-2 sm:gap-4">
            <button
              type="button"
              onClick={() => ttsRef.current?.skipSeconds(-10)}
              aria-label="Rewind 10 seconds"
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-zinc-700 dark:text-slate-200 hover:bg-zinc-100 dark:hover:bg-slate-800 transition-colors relative"
            >
              <RotateCcw className="w-5 h-5" />
              <span className="text-[9px] font-bold font-mono-tabular absolute mt-0.5">
                10
              </span>
            </button>

            <button
              type="button"
              disabled={isCurrentPageLoadingOcr}
              onClick={() => {
                if (parsed.sentences.length === 0) {
                  setNotice(
                    "No readable text was detected on this page. Try Next Page or tap Edit → Strict Re-scan."
                  );
                  return;
                }
                ttsRef.current?.togglePlayPause();
              }}
              aria-label={isPlaying ? "Pause reading" : "Play reading"}
              className="w-12 h-12 rounded-full bg-teal-700 hover:bg-teal-800 dark:bg-teal-400 dark:hover:bg-teal-300 text-white dark:text-zinc-950 flex items-center justify-center shadow-sm active:scale-95 transition-transform disabled:opacity-50"
            >
              {isLoadingAudio ? (
                <Loader2 className="w-5 h-5 animate-spin" />
              ) : isPlaying ? (
                <Pause className="w-5 h-5 fill-current" />
              ) : (
                <Play className="w-5 h-5 fill-current ml-0.5" />
              )}
            </button>

            <button
              type="button"
              onClick={() => ttsRef.current?.skipSeconds(10)}
              aria-label="Forward 10 seconds"
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-zinc-700 dark:text-slate-200 hover:bg-zinc-100 dark:hover:bg-slate-800 transition-colors relative"
            >
              <RotateCw className="w-5 h-5" />
              <span className="text-[9px] font-bold font-mono-tabular absolute mt-0.5">
                10
              </span>
            </button>
          </div>

          <button
            type="button"
            onClick={() => setShowSettingsSheet(true)}
            aria-label="Voice engine settings"
            className="min-h-[44px] px-2.5 rounded-xl text-xs font-medium text-zinc-700 dark:text-slate-200 hover:bg-zinc-100 dark:hover:bg-slate-800 flex items-center gap-1.5 whitespace-nowrap transition-colors"
          >
            <Volume2 className="w-4 h-4 text-teal-700 dark:text-teal-400" />
            <span className="hidden xs:inline">
              {settings.voiceMode === "studio" ? "Cloud" : "Device"}
            </span>
          </button>
        </div>
      </footer>

      {/* Display & Voice Settings Bottom Sheet */}
      {showSettingsSheet && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Display and voice settings"
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-xs"
          onClick={() => {
            setShowSettingsSheet(false);
            setSettingsSubPage("main");
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-lg bg-white dark:bg-[#151A20] rounded-t-3xl sm:rounded-2xl border border-zinc-200 dark:border-slate-800 p-5 sm:p-6 space-y-5 max-h-[88vh] overflow-y-auto"
          >
            <div className="w-10 h-1.5 bg-zinc-300 dark:bg-slate-700 rounded-full mx-auto sm:hidden" />

            {settingsSubPage === "diagnostic" ? (
              <VoiceDiagnosticView
                settings={settings}
                onUpdateSettings={onUpdateSettings}
                onBack={() => setSettingsSubPage("main")}
              />
            ) : (
              <>
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-semibold">Reader & Voice Settings</h2>
              <button
                type="button"
                onClick={() => {
                  setShowSettingsSheet(false);
                  setSettingsSubPage("main");
                }}
                aria-label="Close settings"
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl hover:bg-zinc-100 dark:hover:bg-slate-800"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() =>
                  onUpdateSettings({
                    ...settings,
                    theme: settings.theme === "dark" ? "light" : "dark",
                  })
                }
                className="min-h-[48px] px-4 rounded-xl border border-zinc-200 dark:border-slate-700 flex items-center justify-between text-sm font-medium"
              >
                <span>{settings.theme === "dark" ? "Dark Mode" : "Light Mode"}</span>
                {settings.theme === "dark" ? (
                  <Moon className="w-4 h-4 text-teal-400" />
                ) : (
                  <Sun className="w-4 h-4 text-amber-600" />
                )}
              </button>

              <button
                type="button"
                onClick={() =>
                  onUpdateSettings({
                    ...settings,
                    autoScroll: !settings.autoScroll,
                  })
                }
                className={`min-h-[48px] px-4 rounded-xl border flex items-center justify-between text-sm font-medium ${
                  settings.autoScroll
                    ? "border-teal-600 bg-teal-50/70 dark:bg-teal-950/30 text-teal-800 dark:text-teal-300"
                    : "border-zinc-200 dark:border-slate-700"
                }`}
              >
                <span>Auto-Scroll</span>
                {settings.autoScroll && <Check className="w-4 h-4" />}
              </button>
            </div>

            {/* Font Size */}
            <div className="space-y-2">
              <div className="flex items-center justify-between text-sm">
                <span className="font-medium">Text Size</span>
                <span className="font-mono-tabular text-zinc-500 dark:text-slate-400">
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
            <div className="space-y-2">
              <span className="block text-sm font-medium">Urdu Font Style</span>
              <div className="grid grid-cols-2 gap-2 p-1 rounded-xl bg-zinc-100 dark:bg-slate-800/80">
                <button
                  type="button"
                  onClick={() =>
                    onUpdateSettings({ ...settings, urduFont: "nastaliq" })
                  }
                  className={`min-h-[44px] rounded-lg text-sm font-medium transition-colors ${
                    settings.urduFont === "nastaliq"
                      ? "bg-white dark:bg-slate-900 shadow-xs text-zinc-900 dark:text-white"
                      : "text-zinc-600 dark:text-slate-400"
                  }`}
                >
                  نستعلیق · Nastaliq
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onUpdateSettings({ ...settings, urduFont: "naskh" })
                  }
                  className={`min-h-[44px] rounded-lg text-sm font-medium transition-colors ${
                    settings.urduFont === "naskh"
                      ? "bg-white dark:bg-slate-900 shadow-xs text-zinc-900 dark:text-white"
                      : "text-zinc-600 dark:text-slate-400"
                  }`}
                >
                  نسخ · Naskh
                </button>
              </div>
            </div>

            {/* OCR Speed vs Accuracy */}
            <div className="space-y-2 pt-2 border-t border-zinc-200 dark:border-slate-800">
              <span className="block text-sm font-medium">
                Scanned PDF OCR Engine
              </span>
              <div className="grid grid-cols-2 gap-2 p-1 rounded-xl bg-zinc-100 dark:bg-slate-800/80">
                <button
                  type="button"
                  onClick={() =>
                    onUpdateSettings({ ...settings, ocrSpeedMode: "fast" })
                  }
                  className={`min-h-[44px] rounded-lg text-xs sm:text-sm font-medium transition-colors ${
                    settings.ocrSpeedMode === "fast"
                      ? "bg-white dark:bg-slate-900 shadow-xs text-zinc-900 dark:text-white"
                      : "text-zinc-600 dark:text-slate-400"
                  }`}
                >
                  Fast Batch (Recommended)
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onUpdateSettings({ ...settings, ocrSpeedMode: "accurate" })
                  }
                  className={`min-h-[44px] rounded-lg text-xs sm:text-sm font-medium transition-colors ${
                    settings.ocrSpeedMode === "accurate"
                      ? "bg-white dark:bg-slate-900 shadow-xs text-zinc-900 dark:text-white"
                      : "text-zinc-600 dark:text-slate-400"
                  }`}
                >
                  Strict Nastaliq
                </button>
              </div>
            </div>

            {/* Voice Engine Switch */}
            <div className="space-y-3 pt-2 border-t border-zinc-200 dark:border-slate-800">
              <span className="block text-sm font-medium">Voice Engine</span>
              <div className="grid grid-cols-2 gap-2 p-1 rounded-xl bg-zinc-100 dark:bg-slate-800/80">
                <button
                  type="button"
                  onClick={() =>
                    onUpdateSettings({ ...settings, voiceMode: "studio" })
                  }
                  className={`min-h-[44px] rounded-lg text-xs sm:text-sm font-medium transition-colors ${
                    settings.voiceMode === "studio"
                      ? "bg-white dark:bg-slate-900 shadow-xs text-zinc-900 dark:text-white"
                      : "text-zinc-600 dark:text-slate-400"
                  }`}
                >
                  Cloud Natural Voice
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onUpdateSettings({ ...settings, voiceMode: "device" })
                  }
                  className={`min-h-[44px] rounded-lg text-xs sm:text-sm font-medium transition-colors ${
                    settings.voiceMode === "device"
                      ? "bg-white dark:bg-slate-900 shadow-xs text-zinc-900 dark:text-white"
                      : "text-zinc-600 dark:text-slate-400"
                  }`}
                >
                  Local Device TTS
                </button>
              </div>

              {settings.voiceMode === "studio" ? (
                <div className="space-y-3">
                  <p className="text-xs text-zinc-600 dark:text-slate-400 leading-relaxed">
                    High-quality cloud voice synthesis for Urdu, Arabic, and
                    English using Gemini Studio AI, Google Cloud Text-to-Speech
                    (WaveNet/Neural2), and Built-in Neural voices.
                  </p>

                  {/* Cloud Provider Selector */}
                  <div className="space-y-1.5">
                    <span className="block text-xs font-medium text-zinc-600 dark:text-slate-400">
                      Cloud Synthesis Provider
                    </span>
                    <div className="grid grid-cols-2 gap-1.5">
                      {(
                        [
                          {
                            id: "auto",
                            label: "Auto Best",
                            sub: "Smart cloud routing",
                          },
                          {
                            id: "google_cloud",
                            label: "Google Cloud TTS",
                            sub: "WaveNet & Neural2",
                          },
                          {
                            id: "gemini",
                            label: "Gemini Studio AI",
                            sub: "30 expressive voices",
                          },
                          {
                            id: "neural",
                            label: "Built-in Neural",
                            sub: "Instant ur-PK / ar-SA",
                          },
                        ] as Array<{
                          id: CloudTtsProvider;
                          label: string;
                          sub: string;
                        }>
                      ).map((opt) => {
                        const active =
                          (settings.cloudTtsProvider || "auto") === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() =>
                              onUpdateSettings({
                                ...settings,
                                cloudTtsProvider: opt.id,
                              })
                            }
                            className={`min-h-[44px] px-3 py-2 rounded-xl border text-left transition-colors ${
                              active
                                ? "border-teal-600 bg-teal-50/80 dark:bg-teal-950/35 text-zinc-900 dark:text-white"
                                : "border-zinc-200 dark:border-slate-800 bg-zinc-50/70 dark:bg-[#0C0F12] text-zinc-700 dark:text-slate-300"
                            }`}
                          >
                            <div className="text-xs font-semibold">
                              {opt.label}
                            </div>
                            <div className="text-[11px] text-zinc-500 dark:text-slate-400">
                              {opt.sub}
                            </div>
                          </button>
                        );
                      })}
                    </div>

                    {settings.cloudTtsProvider === "google_cloud" &&
                      cloudTtsStatus &&
                      !cloudTtsStatus.hasGoogleCloudTts && (
                        <p className="text-[11px] text-zinc-500 dark:text-slate-400 leading-relaxed">
                          Add <code className="font-mono">GOOGLE_CLOUD_TTS_API_KEY</code> in
                          server Secrets to enable WaveNet voices directly; Built-in
                          Neural Urdu/Arabic/English handles playback automatically
                          in the meantime.
                        </p>
                      )}
                  </div>

                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-zinc-600 dark:text-slate-400">
                        Default AI Narrator (30 Voices)
                      </span>
                      <button
                        type="button"
                        disabled={isPreviewingVoice}
                        onClick={async () => {
                          setPreviewError(null);
                          setIsPreviewingVoice(true);
                          try {
                            previewAudioRef.current?.pause();
                            const audio = await previewAiVoice(
                              settings.studioVoice,
                              settings.cloudTtsProvider || "auto"
                            );
                            previewAudioRef.current = audio;
                          } catch (err) {
                            setPreviewError(
                              err instanceof Error
                                ? err.message
                                : "Voice preview failed."
                            );
                          } finally {
                            setIsPreviewingVoice(false);
                          }
                        }}
                        className="min-h-[38px] px-3 rounded-xl bg-teal-700 hover:bg-teal-800 dark:bg-teal-400 dark:text-zinc-950 text-white text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
                      >
                        {isPreviewingVoice ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Volume2 className="w-3.5 h-3.5" />
                        )}
                        <span>Test {settings.studioVoice}</span>
                      </button>
                    </div>

                    {/* 4-Category Tabs */}
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-1 p-1 rounded-xl bg-zinc-100 dark:bg-slate-800/80">
                      {(
                        [
                          "Warm & Clear",
                          "Deep & Calm",
                          "Bright & Lively",
                          "Soft & Gentle",
                        ] as const
                      ).map((cat) => (
                        <button
                          key={cat}
                          type="button"
                          onClick={() => setActiveVoiceCategory(cat)}
                          className={`min-h-[36px] px-2 rounded-lg text-[11px] font-medium transition-colors ${
                            activeVoiceCategory === cat
                              ? "bg-white dark:bg-slate-900 shadow-xs text-zinc-900 dark:text-white"
                              : "text-zinc-600 dark:text-slate-400"
                          }`}
                        >
                          {cat}
                        </button>
                      ))}
                    </div>

                    {/* Voices in Active Category */}
                    <div className="grid grid-cols-2 gap-1.5 max-h-44 overflow-y-auto pr-0.5">
                      {ALL_AI_VOICES.filter(
                        (v) => v.category === activeVoiceCategory
                      ).map((v) => {
                        const selected = settings.studioVoice === v.id;
                        return (
                          <button
                            key={v.id}
                            type="button"
                            onClick={() =>
                              onUpdateSettings({
                                ...settings,
                                studioVoice: v.id,
                              })
                            }
                            className={`min-h-[44px] px-3 py-2 rounded-xl border text-left transition-colors flex items-center justify-between gap-2 ${
                              selected
                                ? "border-teal-600 bg-teal-50/80 dark:bg-teal-950/35 text-zinc-900 dark:text-white"
                                : "border-zinc-200 dark:border-slate-800 bg-zinc-50/70 dark:bg-[#0C0F12] text-zinc-800 dark:text-slate-200 hover:border-zinc-300 dark:hover:border-slate-700"
                            }`}
                          >
                            <div className="min-w-0">
                              <div className="text-xs font-semibold truncate">
                                {v.name}
                              </div>
                              <div className="text-[11px] text-zinc-500 dark:text-slate-400 truncate">
                                {v.tone}
                              </div>
                            </div>
                            {selected && (
                              <Check className="w-3.5 h-3.5 shrink-0 text-teal-700 dark:text-teal-400" />
                            )}
                          </button>
                        );
                      })}
                    </div>

                    {previewError && (
                      <p className="text-xs text-red-600 dark:text-red-400">
                        {previewError}
                      </p>
                    )}
                  </div>

                  {/* Per-Language AI Voice Overrides */}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1">
                    {(
                      [
                        { code: "ur", label: "Urdu AI Voice" },
                        { code: "ar", label: "Arabic AI Voice" },
                        { code: "en", label: "English AI Voice" },
                      ] as const
                    ).map((langItem) => (
                      <div key={langItem.code}>
                        <label className="block text-[11px] font-medium text-zinc-500 dark:text-slate-400 mb-1">
                          {langItem.label}
                        </label>
                        <select
                          value={
                            settings.preferredAiVoices?.[langItem.code] || ""
                          }
                          onChange={(e) =>
                            onUpdateSettings({
                              ...settings,
                              preferredAiVoices: {
                                ...(settings.preferredAiVoices || {}),
                                [langItem.code]: e.target.value || undefined,
                              },
                            })
                          }
                          className="w-full min-h-[40px] px-2.5 rounded-xl border border-zinc-200 dark:border-slate-700 bg-zinc-50 dark:bg-[#0C0F12] text-xs"
                        >
                          <option value="">
                            Default ({settings.studioVoice})
                          </option>
                          {ALL_AI_VOICES.map((v) => (
                            <option key={v.id} value={v.id}>
                              {v.name} ({v.tone})
                            </option>
                          ))}
                        </select>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="rounded-xl border border-zinc-200 dark:border-slate-800 p-3 space-y-2 text-xs">
                    <div className="font-semibold text-zinc-800 dark:text-slate-200">
                      Phone Voice Check
                    </div>
                    <div className="grid grid-cols-3 gap-2">
                      <div>
                        <div className="text-zinc-500 dark:text-slate-400">
                          Urdu
                        </div>
                        <div
                          className={`font-medium ${
                            voiceStatus.hasUrduVoice
                              ? "text-teal-700 dark:text-teal-400"
                              : "text-amber-700 dark:text-amber-400"
                          }`}
                        >
                          {voiceStatus.hasUrduVoice
                            ? `${voiceStatus.urVoices.length} ready`
                            : "Not found"}
                        </div>
                      </div>
                      <div>
                        <div className="text-zinc-500 dark:text-slate-400">
                          Arabic
                        </div>
                        <div
                          className={`font-medium ${
                            voiceStatus.hasArabicVoice
                              ? "text-teal-700 dark:text-teal-400"
                              : "text-amber-700 dark:text-amber-400"
                          }`}
                        >
                          {voiceStatus.hasArabicVoice
                            ? `${voiceStatus.arVoices.length} ready`
                            : "Not found"}
                        </div>
                      </div>
                      <div>
                        <div className="text-zinc-500 dark:text-slate-400">
                          English
                        </div>
                        <div
                          className={`font-medium ${
                            voiceStatus.hasEnglishVoice
                              ? "text-teal-700 dark:text-teal-400"
                              : "text-amber-700 dark:text-amber-400"
                          }`}
                        >
                          {voiceStatus.hasEnglishVoice
                            ? `${voiceStatus.enVoices.length} ready`
                            : "Not found"}
                        </div>
                      </div>
                    </div>

                    {!voiceStatus.hasUrduVoice && (
                      <p className="text-zinc-600 dark:text-slate-400 leading-relaxed pt-1 border-t border-zinc-200/70 dark:border-slate-800">
                        Your device does not have an offline Urdu OS voice, so
                        Urdu sentences automatically use the{" "}
                        <strong>Built-in Natural Voice</strong> seamlessly.
                      </p>
                    )}
                  </div>

                  {(
                    [
                      { code: "ur", label: "Urdu Voice", list: voiceStatus.urVoices },
                      { code: "ar", label: "Arabic Voice", list: voiceStatus.arVoices },
                      { code: "en", label: "English Voice", list: voiceStatus.enVoices },
                    ] as const
                  ).map(
                    (group) =>
                      group.list.length > 0 && (
                        <div key={group.code}>
                          <label className="block text-xs font-medium text-zinc-600 dark:text-slate-400 mb-1">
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
                            className="w-full min-h-[44px] px-3 rounded-xl border border-zinc-200 dark:border-slate-700 bg-zinc-50 dark:bg-[#0C0F12] text-xs sm:text-sm"
                          >
                            <option value="">Automatic Best Match</option>
                            {group.list.map((v) => (
                              <option key={v.name} value={v.name}>
                                {v.name} ({v.lang})
                              </option>
                            ))}
                          </select>
                        </div>
                      )
                  )}
                </div>
              )}

              {/* Voice Diagnostic Entry */}
              <div className="pt-2">
                <button
                  type="button"
                  onClick={() => setSettingsSubPage("diagnostic")}
                  className="w-full min-h-[46px] px-4 rounded-xl border border-zinc-200 dark:border-slate-700 bg-zinc-50 dark:bg-[#0C0F12] hover:bg-zinc-100 dark:hover:bg-slate-800 flex items-center justify-between text-xs sm:text-sm font-medium transition-colors"
                >
                  <span className="flex items-center gap-2">
                    <Stethoscope className="w-4 h-4 text-teal-700 dark:text-teal-400" />
                    <span>Voice Diagnostic & Google Urdu TTS Check</span>
                  </span>
                  <ChevronRight className="w-4 h-4 text-zinc-400" />
                </button>
              </div>
            </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* Edit Text & Re-Scan OCR Modal */}
      {showEditModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Edit extracted text or re-scan OCR"
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-xs sm:p-4"
        >
          <div className="w-full sm:max-w-3xl bg-white dark:bg-[#151A20] rounded-t-3xl sm:rounded-2xl border border-zinc-200 dark:border-slate-800 p-5 sm:p-6 space-y-4 max-h-[92vh] flex flex-col">
            <div className="w-10 h-1.5 bg-zinc-300 dark:bg-slate-700 rounded-full mx-auto sm:hidden" />

            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="text-lg font-semibold">
                  Edit Text & OCR (Page {editedPages[editingPageIdx]?.pageNumber})
                </h2>
                <p className="text-xs text-zinc-500 dark:text-slate-400">
                  Fix OCR typos or re-scan this page in Strict Nastaliq mode.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowEditModal(false)}
                aria-label="Close editor"
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl hover:bg-zinc-100 dark:hover:bg-slate-800"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {editError && (
              <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-200 text-xs">
                {editError}
              </div>
            )}

            <div className="flex-1 overflow-y-auto grid grid-cols-1 md:grid-cols-2 gap-4 min-h-0">
              {(editedPages[editingPageIdx]?.imageDataUrl ||
                onDemandPreviewUrl) && (
                <div className="space-y-2 flex flex-col">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-zinc-500 dark:text-slate-400">
                      Original Scan (Page{" "}
                      {editedPages[editingPageIdx]?.pageNumber})
                    </span>
                    <button
                      type="button"
                      disabled={rescanningPageIdx !== null}
                      onClick={() => handleRescanPage(editingPageIdx)}
                      className="min-h-[36px] px-3 rounded-lg bg-zinc-900 dark:bg-slate-100 text-white dark:text-zinc-950 text-xs font-medium flex items-center gap-1.5 disabled:opacity-50"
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
                  <div className="rounded-xl border border-zinc-200 dark:border-slate-800 overflow-hidden bg-zinc-50 dark:bg-[#0C0F12] max-h-72 md:max-h-96 overflow-y-auto">
                    <img
                      src={
                        editedPages[editingPageIdx]?.imageDataUrl ||
                        onDemandPreviewUrl ||
                        ""
                      }
                      alt={`Scanned page ${editedPages[editingPageIdx]?.pageNumber}`}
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
                <label className="text-xs font-medium text-zinc-500 dark:text-slate-400">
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
                  className="flex-1 w-full p-3.5 rounded-xl border border-zinc-200 dark:border-slate-700 bg-zinc-50 dark:bg-[#0C0F12] text-sm sm:text-base leading-relaxed focus:outline-none focus:ring-2 focus:ring-teal-600/40"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-zinc-100 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setShowEditModal(false)}
                className="min-h-[44px] px-4 rounded-xl text-sm font-medium text-zinc-600 dark:text-slate-300 hover:bg-zinc-100 dark:hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSaveEdits}
                className="min-h-[44px] px-5 rounded-xl bg-teal-700 hover:bg-teal-800 dark:bg-teal-400 dark:text-zinc-950 text-white text-sm font-semibold"
              >
                Save Changes
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
