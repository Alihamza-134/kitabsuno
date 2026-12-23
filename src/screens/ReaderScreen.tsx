import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  Bookmark,
  Check,

  Copy,
  Crop,
  Download,
  FileText,
  Highlighter,
  Layers,
  Link2,
  Loader2,
  Minus,
  MoreVertical,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  ScanText,
  Search,
  Settings,
  StickyNote,
  Type,
  Volume2,
} from "lucide-react";
import type {
  HighlightColor,
  LineSpacingMode,
  MonolingualCode,
  PageWidthMode,
  SentenceChunk,
  ThemeMode,
  WordToken,
} from "../types/book";
import { getHighlightSwatchColor, useAppStore } from "../store/useAppStore";
import { OriginalPageViewer } from "../components/OriginalPageViewer";
import { BackgroundPageCanvas } from "../components/BackgroundPageCanvas";
import { ImageCropModal } from "../components/ImageCropModal";
import { ReaderPlayerSheet } from "../components/ReaderPlayerSheet";
import { BottomSheet } from "../components/BottomSheet";
import { hasSessionFileBlob, openPdfForBook } from "../lib/pdfConfig";
import {

  getPersistedPageImageDataUrl,
} from "../lib/pageImageCache";
import { renderPdfPageToDataUrl } from "../lib/documentExtractor";
import { parseDocumentText, preprocessSentencesForTts } from "../lib/textProcessor";
import { exportBookDocument } from "../lib/storage";
import { learnWordPronunciationRule } from "../lib/adaptiveLearning";
import { shouldUnderlineLowConfidenceWord } from "../lib/ocrQualityGate";
import { isRtlLanguage, triggerHaptic } from "../lib/rtl";
import {
  recordEncounteredVocabulary,
  recordReadingSeconds,
} from "../lib/readingTimer";
import { t } from "../i18n";

interface ReaderScreenProps {
  bookId: string;
}

interface SelectedWordTarget {
  word: WordToken;
  sentence: SentenceChunk;
}

export const ReaderScreen: React.FC<ReaderScreenProps> = ({ bookId }) => {
  const book = useAppStore((s) => s.books.find((b) => b.id === bookId) || null);
  const subScreen = useAppStore((s) => s.subScreen);
  const settings = useAppStore((s) => s.settings);
  const playback = useAppStore((s) => s.playback);
  const pendingTtsRequest = useAppStore((s) => s.pendingTtsRequest);
  const ocrStatus = useAppStore((s) => s.ocrStatuses[bookId]);
  const bookSourceVersion = useAppStore(
    (s) => s.bookSourceVersions[bookId] || 0
  );
  const uiLang = settings.uiLanguage;
  const uiIsRtl = isRtlLanguage(uiLang);

  const popSubScreen = useAppStore((s) => s.popSubScreen);
  const pushSubScreen = useAppStore((s) => s.pushSubScreen);
  const goToReaderPage = useAppStore((s) => s.goToReaderPage);
  const playSentenceAt = useAppStore((s) => s.playSentenceAt);
  const togglePlayPause = useAppStore((s) => s.togglePlayPause);
  const nextSentence = useAppStore((s) => s.nextSentence);
  const prevSentence = useAppStore((s) => s.prevSentence);
  const togglePageBookmark = useAppStore((s) => s.togglePageBookmark);
  const addHighlight = useAppStore((s) => s.addHighlight);
  const addNote = useAppStore((s) => s.addNote);
  const retryPageOcr = useAppStore((s) => s.retryPageOcr);
  const relinkBookFile = useAppStore((s) => s.relinkBookFile);
  const updatePageText = useAppStore((s) => s.updatePageText);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const showToast = useAppStore((s) => s.showToast);
  const setActiveTab = useAppStore((s) => s.setActiveTab);
  const markPdfPageCorruptedForOcr = useAppStore(
    (s) => s.markPdfPageCorruptedForOcr
  );

  const currentPageNumber =
    subScreen?.type === "reader" && subScreen.bookId === bookId
      ? subScreen.pageNumber || (book?.lastRead?.pageIndex ?? 0) + 1
      : playback.activeBookId === bookId
        ? playback.pageNumber
        : (book?.lastRead?.pageIndex ?? 0) + 1;

  const canShowOriginal = Boolean(
    book &&
      (book.sourceType === "pdf" ||
        book.sourceType === "image" ||
        hasSessionFileBlob(book.id) ||
        book.hasFolderOriginal ||
        Boolean(book.sourceUri && book.sourceUriAccess !== "missing"))
  );
  const [viewMode, setViewMode] = useState<"original" | "text">(() =>
    canShowOriginal && settings.preferredViewMode === "original"
      ? "original"
      : "text"
  );
  const [showChrome, setShowChrome] = useState(true);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [typographyOpen, setTypographyOpen] = useState(false);
  const [wordTarget, setWordTarget] = useState<SelectedWordTarget | null>(null);
  const [noteSheetTarget, setNoteSheetTarget] =
    useState<SelectedWordTarget | null>(null);
  const [noteInput, setNoteInput] = useState("");
  const [editPageOpen, setEditPageOpen] = useState(false);
  const [editPageText, setEditPageText] = useState("");
  const [readerCropUrl, setReaderCropUrl] = useState<string | null>(null);
  const [preparingCrop, setPreparingCrop] = useState(false);

  const [originalZoom, setOriginalZoom] = useState(1);
  const [textPinchBadgeVisible, setTextPinchBadgeVisible] = useState(false);

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const activeSentenceElRef = useRef<HTMLDivElement | null>(null);
  const tapTimerRef = useRef<number | null>(null);
  const lastTapTimeRef = useRef(0);
  const swipeStartRef = useRef<{ x: number; y: number; t: number } | null>(null);
  const textPinchRef = useRef<{ startDist: number; startFontSize: number } | null>(null);
  const textPinchBadgeTimerRef = useRef<number | null>(null);
  const wordPressTimerRef = useRef<number | null>(null);
  const fontSizeRef = useRef(settings.fontSize || 20);
  fontSizeRef.current = settings.fontSize || 20;
  const viewModeRef = useRef(viewMode);
  viewModeRef.current = viewMode;
  const updateSettingsRef = useRef(updateSettings);
  updateSettingsRef.current = updateSettings;

  // Native non-passive pinch-to-zoom for Text mode (prevents browser zoom hijacking)
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;

    const flashSizeBadge = () => {
      setTextPinchBadgeVisible(true);
      if (textPinchBadgeTimerRef.current) {
        window.clearTimeout(textPinchBadgeTimerRef.current);
      }
      textPinchBadgeTimerRef.current = window.setTimeout(() => {
        setTextPinchBadgeVisible(false);
      }, 1200);
    };

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 2 && viewModeRef.current === "text") {
        e.preventDefault();
        el.style.touchAction = "none";
        const dx = e.touches[0].clientX - e.touches[1].clientX;
        const dy = e.touches[0].clientY - e.touches[1].clientY;
        textPinchRef.current = {
          startDist: Math.max(12, Math.hypot(dx, dy)),
          startFontSize: fontSizeRef.current,
        };
        swipeStartRef.current = null;
        flashSizeBadge();
      }
    };

    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length === 2 && textPinchRef.current && viewModeRef.current === "text") {
        e.preventDefault();
        const dx = e.touches[0].clientX - e.touches[1].clientX;
        const dy = e.touches[0].clientY - e.touches[1].clientY;
        const dist = Math.hypot(dx, dy);
        const nextSize = Math.round(
          Math.max(
            14,
            Math.min(38, textPinchRef.current.startFontSize * (dist / textPinchRef.current.startDist))
          )
        );
        if (nextSize !== fontSizeRef.current) {
          updateSettingsRef.current({ fontSize: nextSize });
        }
        flashSizeBadge();
      }
    };

    const onTouchEnd = (e: TouchEvent) => {
      if (textPinchRef.current && e.touches.length < 2) {
        textPinchRef.current = null;
        el.style.touchAction = "";
      }
    };

    el.addEventListener("touchstart", onTouchStart, { passive: false });
    el.addEventListener("touchmove", onTouchMove, { passive: false });
    el.addEventListener("touchend", onTouchEnd, { passive: true });
    el.addEventListener("touchcancel", onTouchEnd, { passive: true });
    return () => {
      el.removeEventListener("touchstart", onTouchStart);
      el.removeEventListener("touchmove", onTouchMove);
      el.removeEventListener("touchend", onTouchEnd);
      el.removeEventListener("touchcancel", onTouchEnd);
      if (textPinchBadgeTimerRef.current) {
        window.clearTimeout(textPinchBadgeTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!canShowOriginal && viewMode === "original") {
      setViewMode("text");
    }
  }, [canShowOriginal, viewMode]);

  // Desktop keyboard shortcuts (Space, ArrowLeft/Right, +/-/0 zoom)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.code === "Space") {
        e.preventDefault();
        togglePlayPause();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        nextSentence();
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        prevSentence();
      } else if (e.key === "+" || e.key === "=") {
        e.preventDefault();
        if (viewMode === "original") {
          setOriginalZoom((z) => Math.min(3, Number((z + 0.25).toFixed(2))));
        } else {
          updateSettings({
            fontSize: Math.min(38, (settings.fontSize || 20) + 2),
          });
        }
      } else if (e.key === "-") {
        e.preventDefault();
        if (viewMode === "original") {
          setOriginalZoom((z) => Math.max(0.5, Number((z - 0.25).toFixed(2))));
        } else {
          updateSettings({
            fontSize: Math.max(14, (settings.fontSize || 20) - 2),
          });
        }
      } else if (e.key === "0") {
        e.preventDefault();
        if (viewMode === "original") {
          setOriginalZoom(1);
        } else {
          updateSettings({ fontSize: 20 });
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [nextSentence, prevSentence, settings.fontSize, togglePlayPause, updateSettings, viewMode]);

  // Listen to native Android volume button navigation events when enabled
  useEffect(() => {
    if (!book || !settings.volumeButtonPageTurn) return;
    const onVolumeKey = (ev: Event) => {
      const rawDetail = (
        ev as CustomEvent<string | { direction?: "prev" | "next" }>
      ).detail;
      const direction =
        typeof rawDetail === "string" ? rawDetail : rawDetail?.direction;
      if (direction !== "prev" && direction !== "next") return;
      const target =
        direction === "next"
          ? Math.min(book.pages.length, currentPageNumber + 1)
          : Math.max(1, currentPageNumber - 1);
      if (target !== currentPageNumber) {
        goToReaderPage(book.id, target, {
          autoPlay: playback.ttsState.isPlaying,
        });
      }
    };
    window.addEventListener("kitabsunoVolumeKey", onVolumeKey);
    return () => window.removeEventListener("kitabsunoVolumeKey", onVolumeKey);
  }, [
    book,
    currentPageNumber,
    goToReaderPage,
    playback.ttsState.isPlaying,
    settings.volumeButtonPageTurn,
  ]);

  const currentPage = useMemo(() => {
    if (!book) return null;
    return (
      book.pages.find((p) => p.pageNumber === currentPageNumber) ||
      book.pages[0] ||
      null
    );
  }, [book, currentPageNumber]);

  const parsedPage = useMemo(() => {
    if (!book || !currentPage?.text?.trim()) {
      return { paragraphs: [], sentences: [] };
    }
    const parsed = parseDocumentText(currentPage.text, book.primaryLanguage);
    const sentences = preprocessSentencesForTts(
      parsed.sentences,
      settings.stripDiacriticsForSpeech
    );
    return { paragraphs: parsed.paragraphs, sentences };
  }, [book, currentPage?.text, settings.stripDiacriticsForSpeech]);

  const activeBookMatch = playback.activeBookId === bookId;
  const activePageMatch = activeBookMatch && playback.pageNumber === currentPageNumber;
  const activeSentenceIdx = activePageMatch
    ? playback.ttsState.activeSentenceIdx
    : -1;
  const activeWordIdx = activePageMatch ? playback.ttsState.activeWordIdx : -1;

  // Record active silent-reading time (when TTS isn't already counting) & page vocabulary
  useEffect(() => {
    if (!book || !currentPage?.text?.trim()) return;
    if (currentPage.ocrStatus === "error") return;
    recordEncounteredVocabulary(currentPage.text, book.primaryLanguage);
  }, [book, currentPage?.pageNumber, currentPage?.text, currentPage?.ocrStatus]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    let lastInteractionAt = Date.now();
    const bump = () => {
      lastInteractionAt = Date.now();
    };
    window.addEventListener("pointerdown", bump, { passive: true });
    window.addEventListener("wheel", bump, { passive: true });
    window.addEventListener("keydown", bump, { passive: true });

    const interval = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      if (useAppStore.getState().playback.ttsState.isPlaying) return;
      if (Date.now() - lastInteractionAt <= 90_000) {
        recordReadingSeconds(15);
      }
    }, 15_000);

    return () => {
      window.clearInterval(interval);
      window.removeEventListener("pointerdown", bump);
      window.removeEventListener("wheel", bump);
      window.removeEventListener("keydown", bump);
    };
  }, [bookId]);

  // Auto-scroll active sentence to ~35% from top of reader viewport
  useEffect(() => {
    if (!settings.autoScroll || viewMode !== "text") return;
    const container = scrollContainerRef.current;
    const el = activeSentenceElRef.current;
    if (!container || !el || activeSentenceIdx < 0) return;

    const cRect = container.getBoundingClientRect();
    const eRect = el.getBoundingClientRect();
    const elTopRelative = eRect.top - cRect.top + container.scrollTop;
    const desiredTop = Math.max(0, elTopRelative - container.clientHeight * 0.35);

    container.scrollTo({
      top: desiredTop,
      behavior: settings.reduceMotion ? "auto" : "smooth",
    });
  }, [
    activeSentenceIdx,
    currentPageNumber,
    settings.autoScroll,
    settings.reduceMotion,
    viewMode,
  ]);

  const pageHighlights = useMemo(() => {
    if (!book) return new Map<number, HighlightColor>();
    const map = new Map<number, HighlightColor>();
    for (const h of book.highlights || []) {
      if (h.pageNumber === currentPageNumber) {
        map.set(h.sentenceIndex, h.color);
      }
    }
    return map;
  }, [book, currentPageNumber]);

  const isBookmarked = Boolean(book?.bookmarks?.includes(currentPageNumber));

  const lowConfidenceWordSet = useMemo(() => {
    const set = new Set<string>();
    for (const box of currentPage?.ocrWordBoxes || []) {
      if (
        box.lowConfidence &&
        box.text &&
        shouldUnderlineLowConfidenceWord(box.text, box.confidence)
      ) {
        set.add(box.text.trim().toLowerCase());
      }
    }
    return set;
  }, [currentPage?.ocrWordBoxes]);

  const isWaitingForTts = Boolean(
    pendingTtsRequest &&
      pendingTtsRequest.bookId === bookId &&
      pendingTtsRequest.pageNumber === currentPageNumber
  );

  if (!book || !currentPage) return null;

  const activeSentence =
    activeSentenceIdx >= 0 ? parsedPage.sentences[activeSentenceIdx] : undefined;
  const activeWord =
    activeSentence && activeWordIdx >= 0
      ? activeSentence.words[activeWordIdx]
      : undefined;

  const computedFontSize = Math.round(
    (settings.fontSize || 20) * ((settings.fontScalePct || 100) / 100)
  );
  const lineSpacingMode = settings.lineSpacing || "comfortable";
  const hasNastaliqParagraph =
    settings.urduFont === "nastaliq" &&
    parsedPage.paragraphs.some(
      (p) => p.language === "ur" || p.language === "mixed"
    );
  const isLineByLineOcrPage = Boolean(
    currentPage?.ocrEngine === "tesseract-per-line" ||
      currentPage?.ocrEngine?.includes("per-line") ||
      currentPage?.ocrDiagnostics?.chosenEngine?.includes("per-line") ||
      currentPage?.ocrDiagnostics?.chosenEngine?.includes("line-rescue")
  );
  const isPerLineNastaliqMode =
    hasNastaliqParagraph &&
    (isLineByLineOcrPage ||
      (parsedPage.paragraphs.length >= 4 &&
        parsedPage.paragraphs.filter(
          (p) =>
            (p.language === "ur" || p.language === "mixed") &&
            p.text.length <= 95
        ).length >= Math.ceil(parsedPage.paragraphs.length * 0.55)));

  const paragraphRowGapPx = isPerLineNastaliqMode
    ? lineSpacingMode === "compact"
      ? Math.max(28, Math.round(computedFontSize * 1.1))
      : lineSpacingMode === "relaxed"
        ? Math.max(54, Math.round(computedFontSize * 1.95))
        : Math.max(40, Math.round(computedFontSize * 1.5))
    : hasNastaliqParagraph
      ? lineSpacingMode === "compact"
        ? Math.max(20, Math.round(computedFontSize * 0.8))
        : lineSpacingMode === "relaxed"
          ? Math.max(42, Math.round(computedFontSize * 1.55))
          : Math.max(30, Math.round(computedFontSize * 1.15))
      : lineSpacingMode === "compact"
        ? 12
        : lineSpacingMode === "relaxed"
          ? 28
          : 20;

  const widthClass =
    settings.pageWidth === "narrow"
      ? "max-w-lg"
      : settings.pageWidth === "wide"
        ? "max-w-4xl"
        : "max-w-2xl";

  const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length === 2) {
      swipeStartRef.current = null;
      return;
    }
    if (e.touches.length === 1) {
      swipeStartRef.current = {
        x: e.touches[0].clientX,
        y: e.touches[0].clientY,
        t: Date.now(),
      };
    }
  };

  const handleTouchMove = (_e: React.TouchEvent<HTMLDivElement>) => {
    // Handled natively via non-passive listeners for smooth pinch-to-zoom
  };

  const handleTouchEnd = (e: React.TouchEvent<HTMLDivElement>) => {
    if (textPinchRef.current && e.touches.length < 2) {
      return;
    }
    if (!swipeStartRef.current || e.changedTouches.length !== 1) return;
    const endX = e.changedTouches[0].clientX;
    const endY = e.changedTouches[0].clientY;
    const dx = endX - swipeStartRef.current.x;
    const dy = endY - swipeStartRef.current.y;
    const dt = Date.now() - swipeStartRef.current.t;
    swipeStartRef.current = null;

    const isOriginalZoomed = viewMode === "original" && originalZoom > 1.05;
    if (
      dt < 450 &&
      Math.abs(dx) > 70 &&
      Math.abs(dx) > Math.abs(dy) * 1.6 &&
      !isOriginalZoomed
    ) {
      const isRtlBook =
        book.primaryLanguage === "ur" ||
        book.primaryLanguage === "ar" ||
        uiIsRtl;
      const goNext = isRtlBook ? dx > 0 : dx < 0;
      const target = goNext
        ? Math.min(book.pages.length, currentPageNumber + 1)
        : Math.max(1, currentPageNumber - 1);
      if (target !== currentPageNumber) {
        triggerHaptic("light");
        goToReaderPage(book.id, target, {
          autoPlay: playback.ttsState.isPlaying,
        });
      }
    }
  };

  const handleCanvasTap = (e: React.MouseEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("button, input, select, [data-word-token]")) {
      return;
    }
    const now = Date.now();
    if (now - lastTapTimeRef.current < 260) {
      lastTapTimeRef.current = 0;
      if (tapTimerRef.current) window.clearTimeout(tapTimerRef.current);
      triggerHaptic("medium");
      togglePlayPause();
      return;
    }
    lastTapTimeRef.current = now;
    if (tapTimerRef.current) window.clearTimeout(tapTimerRef.current);
    tapTimerRef.current = window.setTimeout(() => {
      setShowChrome((v) => !v);
    }, 220);
  };

  const startWordLongPress = (word: WordToken, sentence: SentenceChunk) => {
    if (wordPressTimerRef.current) window.clearTimeout(wordPressTimerRef.current);
    wordPressTimerRef.current = window.setTimeout(() => {
      triggerHaptic("medium");
      setWordTarget({ word, sentence });
    }, 420);
  };

  const cancelWordLongPress = () => {
    if (wordPressTimerRef.current) {
      window.clearTimeout(wordPressTimerRef.current);
      wordPressTimerRef.current = null;
    }
  };

  const ocrProgressPct =
    ocrStatus && ocrStatus.totalPages > 0
      ? Math.round((ocrStatus.donePages / ocrStatus.totalPages) * 100)
      : null;

  const handleOpenCropForCurrentPage = async () => {
    if (!book || !currentPage || preparingCrop) return;
    setPreparingCrop(true);
    try {
      const cachedDataUrl = await getPersistedPageImageDataUrl(
        book.id,
        currentPageNumber,
        "orig"
      );
      if (cachedDataUrl) {
        setReaderCropUrl(cachedDataUrl);
        return;
      }
      const managed = await openPdfForBook(book, book.originalExt || "pdf");
      if (!managed) {
        showToast(t(uiLang, "readerOcrError"), "error");
        return;
      }
      try {
        const pdfPage = await managed.pdf.getPage(currentPageNumber);
        try {
          const dataUrl = await renderPdfPageToDataUrl(pdfPage, 1900);
          setReaderCropUrl(dataUrl);
        } finally {
          pdfPage.cleanup();
        }
      } finally {
        await managed.destroy();
      }
    } catch {
      showToast(t(uiLang, "readerOcrError"), "error");
    } finally {
      setPreparingCrop(false);
    }
  };

  return (
    <div className="relative h-dvh flex flex-col ks-surface overflow-hidden">
      {/* Top Floating Chrome */}
      {showChrome && (
        <header className="pt-safe ks-chrome border-b border-[var(--ks-border)] px-2 py-1.5 flex items-center justify-between gap-1 z-30 ks-fade-enter shrink-0">
          <div className="flex items-center gap-1 min-w-0">
            <button
              type="button"
              onClick={() => {
                triggerHaptic("selection");
                popSubScreen();
              }}
              aria-label={t(uiLang, "back")}
              className="touch-target flex items-center justify-center rounded-xl text-[var(--ks-text)] hover:bg-[var(--ks-bg-subtle)]"
            >
              <ArrowLeft className="w-5 h-5 rtl-flip" />
            </button>
            <div className="min-w-0">
              <h1 className="text-sm font-semibold truncate">{book.title}</h1>
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {canShowOriginal && (
              <button
                type="button"
                onClick={() => {
                  triggerHaptic("selection");
                  const next = viewMode === "original" ? "text" : "original";
                  setViewMode(next);
                  updateSettings({ preferredViewMode: next });
                }}
                aria-label={
                  viewMode === "original"
                    ? t(uiLang, "readerModeText")
                    : t(uiLang, "readerModeOriginal")
                }
                className="min-h-[44px] px-2.5 rounded-xl border border-[var(--ks-border)] text-xs font-medium flex items-center gap-1.5 text-[var(--ks-text)] hover:bg-[var(--ks-bg-subtle)]"
              >
                {viewMode === "original" ? (
                  <>
                    <FileText className="w-4 h-4 text-[var(--ks-accent)]" />
                    <span className="hidden sm:inline">
                      {t(uiLang, "readerModeText")}
                    </span>
                  </>
                ) : (
                  <>
                    <Layers className="w-4 h-4 text-[var(--ks-accent)]" />
                    <span className="hidden sm:inline">
                      {t(uiLang, "readerModeOriginal")}
                    </span>
                  </>
                )}
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                triggerHaptic("selection");
                setTypographyOpen(true);
              }}
              aria-label={t(uiLang, "readerTypography")}
              className="touch-target flex items-center justify-center rounded-xl text-[var(--ks-text)] hover:bg-[var(--ks-bg-subtle)]"
            >
              <Type className="w-5 h-5" />
            </button>

            <button
              type="button"
              onClick={async () => {
                triggerHaptic("light");
                const added = await togglePageBookmark(
                  book.id,
                  currentPageNumber
                );
                showToast(
                  added
                    ? t(uiLang, "bookmarkAdded")
                    : t(uiLang, "bookmarkRemoved"),
                  "success"
                );
              }}
              aria-label={
                isBookmarked
                  ? t(uiLang, "readerBookmarkRemove")
                  : t(uiLang, "readerBookmarkAdd")
              }
              className={`touch-target flex items-center justify-center rounded-xl hover:bg-[var(--ks-bg-subtle)] ${
                isBookmarked
                  ? "text-[var(--ks-accent)]"
                  : "text-[var(--ks-text)]"
              }`}
            >
              <Bookmark
                className={`w-5 h-5 ${isBookmarked ? "fill-current" : ""}`}
              />
            </button>

            <button
              type="button"
              onClick={() => {
                triggerHaptic("selection");
                setMoreMenuOpen(true);
              }}
              aria-label={t(uiLang, "settingsTitle")}
              className="touch-target flex items-center justify-center rounded-xl text-[var(--ks-text)] hover:bg-[var(--ks-bg-subtle)]"
            >
              <MoreVertical className="w-5 h-5" />
            </button>
          </div>
        </header>
      )}

      {/* Subtle thin OCR queue progress indicator */}
      {ocrStatus?.isRunning && ocrProgressPct !== null && (
        <div className="h-1 w-full bg-[var(--ks-bg-subtle)] shrink-0">
          <div
            className="h-full bg-[var(--ks-accent)] transition-all duration-300"
            style={{ width: `${ocrProgressPct}%` }}
          />
        </div>
      )}

      {/* Main Scrollable Reader Surface */}
      <div
        ref={scrollContainerRef}
        onClick={handleCanvasTap}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-3 sm:px-6 pt-4 pb-40 relative desk-scroll"
      >
        <div className={`${widthClass} mx-auto relative`}>
          {/* OCR Scanning Shimmer, Manual-Paused Notice, or Error/Relink Card */}
          {(() => {
            const hasMissingLocalPdf =
              book.sourceType === "pdf" &&
              (book.sourceUriAccess === "missing" ||
                (!ocrStatus?.isRunning &&
                  Boolean(ocrStatus?.errorMessage) &&
                  /unavailable|expired|missing/i.test(
                    ocrStatus?.errorMessage || ""
                  )));

            const isManuallyPausedPending =
              !settings.autoOcr &&
              currentPage.ocrStatus === "pending" &&
              !ocrStatus?.isRunning &&
              !isWaitingForTts;

            const showQueueCard =
              !hasMissingLocalPdf &&
              currentPage.ocrStatus !== "error" &&
              (currentPage.ocrStatus === "processing" ||
                isWaitingForTts ||
                currentPage.ocrStatus === "pending");

            return (
              <>
                {showQueueCard && (
                  <div className="mb-4 ks-card p-4 space-y-3">
                    <div className="flex items-center justify-between gap-2 text-xs font-medium text-[var(--ks-accent)]">
                      <span className="flex items-center gap-2">
                        {currentPage.ocrStatus === "processing" ||
                        isWaitingForTts ? (
                          <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                        ) : (
                          <ScanText
                            className={`w-4 h-4 shrink-0 ${
                              isManuallyPausedPending ? "" : "animate-pulse"
                            }`}
                          />
                        )}
                        <span>
                          {isWaitingForTts
                            ? t(uiLang, "ttsWaitingForOcr", {
                                page: currentPageNumber,
                              })
                            : currentPage.ocrStatus === "processing"
                              ? t(uiLang, "readingPageProgress", {
                                  page: currentPageNumber,
                                })
                              : isManuallyPausedPending
                                ? t(uiLang, "readerOcrPausedManual")
                                : t(uiLang, "readerOcrPending")}
                        </span>
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          void retryPageOcr(book.id, currentPageNumber)
                        }
                        className="text-xs font-semibold underline shrink-0"
                      >
                        {t(uiLang, "readerRetryOcr")}
                      </button>
                    </div>
                    {!isManuallyPausedPending && (
                      <div className="space-y-2 animate-pulse">
                        <div className="h-3.5 rounded bg-[var(--ks-bg-subtle)] w-11/12" />
                        <div className="h-3.5 rounded bg-[var(--ks-bg-subtle)] w-full" />
                        <div className="h-3.5 rounded bg-[var(--ks-bg-subtle)] w-4/5" />
                      </div>
                    )}
                  </div>
                )}

                {currentPage.ocrDiagnostics?.possiblyIncomplete &&
                  currentPage.ocrStatus === "done" && (
                    <div className="mb-4 rounded-2xl border border-[var(--ks-warning)]/45 bg-[var(--ks-warning-soft)] px-3.5 py-2.5 flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <AlertTriangle className="w-4 h-4 text-[var(--ks-warning)] shrink-0" />
                        <span className="text-xs font-semibold text-[var(--ks-text)] truncate">
                          {t(uiLang, "ocrIncompleteBadge", {
                            coverage: Math.round(
                              (currentPage.ocrDiagnostics.coverageRatio ?? 0) *
                                100
                            ),
                          })}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          void retryPageOcr(book.id, currentPageNumber)
                        }
                        className="min-h-[34px] px-2.5 rounded-lg bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] text-[11px] font-semibold shrink-0"
                      >
                        {t(uiLang, "readerRetryOcr")}
                      </button>
                    </div>
                  )}

                {(book.sourceUriAccess === "missing" ||
                  (hasMissingLocalPdf && currentPage.ocrStatus !== "error")) && (
                  <div className="mb-4 rounded-2xl border border-[var(--ks-warning)]/40 bg-[var(--ks-warning-soft)] p-3 flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[var(--ks-text)]">
                      {book.sourceUriAccess === "missing"
                        ? t(uiLang, "linkedFileMissingBadge")
                        : t(uiLang, "readerOcrPdfMissing")}
                    </span>
                    <button
                      type="button"
                      onClick={() => void relinkBookFile(book.id)}
                      className="min-h-[38px] px-3 rounded-xl bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] text-xs font-semibold flex items-center gap-1 shrink-0"
                    >
                      <Link2 className="w-3.5 h-3.5" />
                      <span>
                        {book.sourceUriAccess === "missing"
                          ? t(uiLang, "tapToRelink")
                          : t(uiLang, "relinkFileBtn")}
                      </span>
                    </button>
                  </div>
                )}

                {currentPage.ocrStatus === "error" && (
                  <div className="mb-4 ks-card p-4 flex flex-wrap items-center justify-between gap-3 border-[var(--ks-danger)]/40">
                    <span className="text-xs text-[var(--ks-danger)] font-medium">
                      {hasMissingLocalPdf
                        ? t(uiLang, "readerOcrPdfMissing")
                        : t(uiLang, "readerOcrError")}
                    </span>
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      {book.sourceType === "pdf" &&
                        book.sourceUriAccess !== "missing" && (
                          <button
                            type="button"
                            onClick={() => void relinkBookFile(book.id)}
                            className="min-h-[40px] px-3 rounded-xl border border-[var(--ks-border-strong)] bg-[var(--ks-bg-elevated)] text-xs font-semibold flex items-center gap-1.5"
                          >
                            <Link2 className="w-3.5 h-3.5 text-[var(--ks-accent)]" />
                            <span>{t(uiLang, "relinkFileBtn")}</span>
                          </button>
                        )}
                      <button
                        type="button"
                        onClick={() =>
                          void retryPageOcr(book.id, currentPageNumber)
                        }
                        className="min-h-[40px] px-3 rounded-xl bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] text-xs font-semibold flex items-center gap-1.5"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        {t(uiLang, "readerRetryOcr")}
                      </button>
                    </div>
                  </div>
                )}
              </>
            );
          })()}

          {currentPage.ocrStatus === "low_quality" && (
            <div className="mb-2.5 px-3 py-2 rounded-xl border border-[var(--ks-warning)]/45 bg-[var(--ks-warning-soft)] flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <AlertTriangle className="w-4 h-4 text-[var(--ks-warning)] shrink-0" />
                <span className="text-[11px] font-semibold text-[var(--ks-text)] truncate">
                  {t(uiLang, "ocrLowQualityTitle")}
                </span>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => void retryPageOcr(book.id, currentPageNumber)}
                  aria-label={t(uiLang, "readerRetryOcr")}
                  title={t(uiLang, "readerRetryOcr")}
                  className="min-h-[32px] px-2 rounded-lg bg-[var(--ks-bg-elevated)] border border-[var(--ks-border-strong)] text-[11px] font-semibold inline-flex items-center gap-1"
                >
                  <RefreshCw className="w-3.5 h-3.5 text-[var(--ks-accent)]" />
                  <span className="hidden sm:inline">{t(uiLang, "readerRetryOcr")}</span>
                </button>
                <button
                  type="button"
                  disabled={preparingCrop}
                  onClick={() => void handleOpenCropForCurrentPage()}
                  aria-label={t(uiLang, "ocrCropAndRetry")}
                  title={t(uiLang, "ocrCropAndRetry")}
                  className="min-h-[32px] px-2 rounded-lg bg-[var(--ks-bg-elevated)] border border-[var(--ks-border-strong)] text-[11px] font-semibold inline-flex items-center gap-1 disabled:opacity-50"
                >
                  <Crop className="w-3.5 h-3.5 text-[var(--ks-accent)]" />
                  <span className="hidden sm:inline">Crop</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEditPageText(currentPage.text || "");
                    setEditPageOpen(true);
                  }}
                  aria-label={t(uiLang, "ocrEditManually")}
                  title={t(uiLang, "ocrEditManually")}
                  className="min-h-[32px] px-2.5 rounded-lg bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] text-[11px] font-semibold inline-flex items-center gap-1"
                >
                  <Pencil className="w-3 h-3" />
                  <span>Edit</span>
                </button>
              </div>
            </div>
          )}

          {/* Mode A: Original Page View — unified unclipped zoom owned by OriginalPageViewer */}
          {viewMode === "original" && canShowOriginal && (
            <OriginalPageViewer
              bookId={book.id}
              bookTitle={book.title}
              sourceType={book.sourceType}
              sourceUri={book.sourceUri}
              sourceUriAccess={book.sourceUriAccess}
              hasFolderOriginal={book.hasFolderOriginal}
              fileSizeBytes={book.fileSizeBytes}
              sourceVersion={bookSourceVersion}
              originalExt={book.originalExt}
              pageNumber={currentPageNumber}
              isScanned={currentPage.isScanned}
              ocrWordBoxes={currentPage.ocrWordBoxes}
              maskedBands={currentPage.ocrDiagnostics?.maskedBands}
              activeSentenceText={activeSentence?.text}
              activeWordText={activeWord?.text}
              zoom={originalZoom}
              onZoomChange={setOriginalZoom}
              onCorruptedTextLayer={(pn) =>
                markPdfPageCorruptedForOcr(book.id, pn)
              }
            />
          )}

          {/* Mode B: Clean Reflowable Reader Text Mode */}
          {viewMode === "text" && (
            <div className="relative rounded-[18px] bg-[var(--ks-bg-elevated)] border border-[var(--ks-border)] shadow-[var(--ks-shadow-card)] p-4 sm:p-7 overflow-hidden">
              {canShowOriginal && (
                <BackgroundPageCanvas
                  bookId={book.id}
                  sourceType={book.sourceType}
                  sourceUri={book.sourceUri}
                  sourceUriAccess={book.sourceUriAccess}
                  hasFolderOriginal={book.hasFolderOriginal}
                  fileSizeBytes={book.fileSizeBytes}
                  sourceVersion={bookSourceVersion}
                  originalExt={book.originalExt}
                  pageNumber={currentPageNumber}
                />
              )}

              {parsedPage.sentences.length === 0 ? (
                <div className="relative z-10 py-14 text-center space-y-3">
                  <p className="text-sm text-[var(--ks-text-muted)]">
                    {t(uiLang, "readerNoPageText")}
                  </p>
                  {currentPage.isScanned && (
                    <button
                      type="button"
                      onClick={() =>
                        void retryPageOcr(book.id, currentPageNumber)
                      }
                      className="min-h-[48px] px-4 rounded-xl bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] text-sm font-semibold inline-flex items-center gap-2"
                    >
                      <RefreshCw className="w-4 h-4" />
                      {t(uiLang, "readerRetryOcr")}
                    </button>
                  )}
                </div>
              ) : (
                <div className="relative z-10 space-y-4">
                  {/* Transient floating size indicator during two-finger pinch */}
                  {textPinchBadgeVisible && (
                    <div className="sticky top-2 z-20 flex justify-end pointer-events-none">
                      <span className="px-2.5 py-1 rounded-full bg-slate-900/80 text-white text-[11px] font-mono-tabular font-semibold shadow-md">
                        {computedFontSize}px
                      </span>
                    </div>
                  )}
                  {currentPage.ocrStatus === "low_quality" &&
                    !currentPage.userEdited && (
                      <p className="text-[11px] font-medium text-[var(--ks-warning)] bg-[var(--ks-warning-soft)] border border-[var(--ks-warning)]/35 rounded-lg px-2.5 py-1.5">
                        {t(uiLang, "ocrLowQualityInlineNotice")}
                      </p>
                    )}
                  <div
                    className="flex flex-col"
                    style={{ rowGap: `${paragraphRowGapPx}px` }}
                  >
                    {parsedPage.paragraphs.map((para) => {
                      const isRtlPara = para.dir === "rtl";
                      const isNastaliqPara =
                        (para.language === "ur" || para.language === "mixed") &&
                        settings.urduFont === "nastaliq";
                      const isNastaliqLineBlock =
                        isNastaliqPara && isPerLineNastaliqMode;
                      const paraFontClass =
                        para.language === "ur" || para.language === "mixed"
                          ? settings.urduFont === "nastaliq"
                            ? isNastaliqLineBlock
                              ? "font-urdu-nastaliq font-urdu-nastaliq-lineblock"
                              : "font-urdu-nastaliq"
                            : "font-arabic-naskh"
                          : para.language === "ar"
                            ? "font-arabic-naskh"
                            : "font-prose-en";

                      const paraLineHeight = isNastaliqPara
                        ? lineSpacingMode === "compact"
                          ? isNastaliqLineBlock
                            ? 3.15
                            : 2.85
                          : lineSpacingMode === "relaxed"
                            ? isNastaliqLineBlock
                              ? 3.95
                              : 3.6
                            : isNastaliqLineBlock
                              ? 3.55
                              : 3.2
                        : paraFontClass === "font-arabic-naskh"
                          ? lineSpacingMode === "compact"
                            ? 1.98
                            : lineSpacingMode === "relaxed"
                              ? 2.45
                              : 2.18
                          : lineSpacingMode === "compact"
                            ? 1.62
                            : lineSpacingMode === "relaxed"
                              ? 1.95
                              : 1.78;

                      return (
                        <div
                          key={para.id}
                          dir={para.dir}
                          data-nastaliq-lineblock={isNastaliqLineBlock ? "1" : undefined}
                          className={`${paraFontClass} ${
                            settings.dyslexiaFriendly ? "dyslexia-spacing" : ""
                          } ${
                            isRtlPara
                              ? "text-right"
                              : "text-left max-w-[66ch] mx-auto w-full"
                          } isolate flow-root overflow-visible`}
                          style={{
                            fontSize: `${computedFontSize}px`,
                            lineHeight: paraLineHeight,
                            paddingBlock: isNastaliqPara
                              ? isNastaliqLineBlock
                                ? `${Math.max(12, Math.round(computedFontSize * 0.45))}px`
                                : `${Math.max(8, Math.round(computedFontSize * 0.3))}px`
                              : undefined,
                          }}
                        >
                          {para.sentences.map((sent) => {
                            const isSentActive =
                              sent.sentenceIndex === activeSentenceIdx;
                            const savedHlColor = pageHighlights.get(
                              sent.sentenceIndex
                            );
                            const savedHlClass = savedHlColor
                              ? getHighlightSwatchColor(savedHlColor)
                              : "";

                            return (
                              <span
                                key={sent.id}
                                ref={
                                  isSentActive
                                    ? (node) => {
                                        activeSentenceElRef.current = node as HTMLDivElement | null;
                                      }
                                    : undefined
                                }
                                onClick={() => {
                                  triggerHaptic("light");
                                  playSentenceAt(
                                    book.id,
                                    currentPageNumber,
                                    sent.sentenceIndex,
                                    0
                                  );
                                }}
                                style={
                                  isSentActive
                                    ? isNastaliqPara
                                      ? {
                                          backgroundColor:
                                            "var(--ks-highlight-sentence)",
                                        }
                                      : {
                                          backgroundColor:
                                            "var(--ks-highlight-sentence)",
                                          boxShadow:
                                            "0 0 0 1px var(--ks-highlight-sentence-ring)",
                                          boxDecorationBreak: "clone",
                                          WebkitBoxDecorationBreak: "clone",
                                        }
                                    : undefined
                                }
                                className={`inline ks-sentence-span rounded-md cursor-pointer transition-colors ${
                                  isNastaliqPara ? "px-1.5 py-0" : "px-1 py-0.5"
                                } ${savedHlClass}`}
                              >
                                {sent.words.map((w) => {
                                  const isWordActive =
                                    isSentActive &&
                                    activeWordIdx >= 0 &&
                                    w.wordIndexInSentence === activeWordIdx;
                                  const isLowConf =
                                    lowConfidenceWordSet.size > 0 &&
                                    lowConfidenceWordSet.has(
                                      (w.cleanText || w.text).toLowerCase()
                                    );

                                  return (
                                    <React.Fragment key={w.id}>
                                      <span
                                        data-word-token="1"
                                        onPointerDown={() =>
                                          startWordLongPress(w, sent)
                                        }
                                        onPointerUp={cancelWordLongPress}
                                        onPointerLeave={cancelWordLongPress}
                                        onContextMenu={(e) => {
                                          e.preventDefault();
                                          setWordTarget({ word: w, sentence: sent });
                                        }}
                                        style={
                                          isWordActive
                                            ? {
                                                backgroundColor:
                                                  "var(--ks-highlight-word)",
                                                color:
                                                  "var(--ks-highlight-word-text)",
                                              }
                                            : undefined
                                        }
                                        className={`word-token px-0.5 select-text ${
                                          isLowConf && !isWordActive
                                            ? isNastaliqPara
                                              ? "underline decoration-dotted decoration-amber-500/80 underline-offset-[0.75em] decoration-1"
                                              : "border-b border-dotted border-amber-500/80"
                                            : ""
                                        }`}
                                      >
                                        {w.text}
                                      </span>{" "}
                                    </React.Fragment>
                                  );
                                })}
                              </span>
                            );
                          })}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>



      {/* Single Unified Docked Player & Page Bar */}
      {showChrome && (
        <div className="fixed bottom-0 inset-x-0 z-30 pointer-events-none ks-fade-enter">
          <div className="max-w-2xl mx-auto pointer-events-auto pb-1">
            <ReaderPlayerSheet
              book={book}
              pageNumber={currentPageNumber}
              visible={showChrome}
            />
          </div>
        </div>
      )}
      <BottomSheet
        isOpen={typographyOpen}
        onClose={() => setTypographyOpen(false)}
        title={t(uiLang, "readerTypography")}
        closeLabel={t(uiLang, "close")}
      >
        <div className="space-y-5">
          {/* Page Zoom (Original view) — moved out of reader chrome */}
          {viewMode === "original" && canShowOriginal && (
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold">Page Zoom</span>
                <button
                  type="button"
                  onClick={() => {
                    triggerHaptic("selection");
                    setOriginalZoom(1);
                  }}
                  className="font-mono-tabular font-semibold text-[var(--ks-accent)] inline-flex items-center gap-1"
                >
                  <span>{Math.round(originalZoom * 100)}%</span>
                  {Math.abs(originalZoom - 1) > 0.02 && (
                    <RotateCcw className="w-3 h-3" />
                  )}
                </button>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={originalZoom <= 0.51}
                  onClick={() => {
                    triggerHaptic("selection");
                    setOriginalZoom((z) => Math.max(0.5, Number((z - 0.25).toFixed(2))));
                  }}
                  aria-label={t(uiLang, "readerZoomOut")}
                  className="min-h-[42px] min-w-[42px] rounded-xl border border-[var(--ks-border)] flex items-center justify-center disabled:opacity-35"
                >
                  <Minus className="w-4 h-4" />
                </button>
                <input
                  type="range"
                  min={0.5}
                  max={3}
                  step={0.05}
                  value={originalZoom}
                  onChange={(e) => setOriginalZoom(Number(e.target.value))}
                  aria-label="Page Zoom"
                  className="flex-1 accent-[var(--ks-accent)]"
                />
                <button
                  type="button"
                  disabled={originalZoom >= 2.99}
                  onClick={() => {
                    triggerHaptic("selection");
                    setOriginalZoom((z) => Math.min(3, Number((z + 0.25).toFixed(2))));
                  }}
                  aria-label={t(uiLang, "readerZoomIn")}
                  className="min-h-[42px] min-w-[42px] rounded-xl border border-[var(--ks-border)] flex items-center justify-center disabled:opacity-35"
                >
                  <Plus className="w-4 h-4" />
                </button>
              </div>
              <p className="text-[11px] text-[var(--ks-text-muted)]">
                Pinch with two fingers or double-tap any page to zoom.
              </p>
            </div>
          )}

          {/* Urdu Script Font — only shown when viewing an Urdu/mixed book */}
          {(book.primaryLanguage === "ur" || book.primaryLanguage === "mixed") && (
            <div className="space-y-2">
              <label className="text-xs font-semibold block">
                {t(uiLang, "urduFontLabel")}
              </label>
              <div className="grid grid-cols-2 gap-2">
                {(["nastaliq", "naskh"] as const).map((font) => {
                  const active = settings.urduFont === font;
                  return (
                    <button
                      key={font}
                      type="button"
                      onClick={() => updateSettings({ urduFont: font })}
                      className={`min-h-[48px] px-3 rounded-xl border text-sm font-medium ${
                        active
                          ? "bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] border-[var(--ks-accent)]"
                          : "border-[var(--ks-border)]"
                      }`}
                    >
                      {font === "nastaliq"
                        ? t(uiLang, "fontNastaliq")
                        : t(uiLang, "fontNaskh")}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Font Size 14 - 38px (Text view) */}
          {viewMode === "text" && (
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold">{t(uiLang, "fontSize")}</span>
                <button
                  type="button"
                  onClick={() => {
                    triggerHaptic("selection");
                    updateSettings({ fontSize: 20 });
                  }}
                  className="font-mono-tabular font-semibold text-[var(--ks-accent)] inline-flex items-center gap-1"
                >
                  <span>{computedFontSize}px</span>
                  {(settings.fontSize || 20) !== 20 && (
                    <RotateCcw className="w-3 h-3" />
                  )}
                </button>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={(settings.fontSize || 20) <= 14}
                  onClick={() => {
                    triggerHaptic("selection");
                    updateSettings({
                      fontSize: Math.max(14, (settings.fontSize || 20) - 2),
                    });
                  }}
                  aria-label={t(uiLang, "readerZoomOut")}
                  className="min-h-[42px] min-w-[42px] rounded-xl border border-[var(--ks-border)] flex items-center justify-center disabled:opacity-35"
                >
                  <Minus className="w-4 h-4" />
                </button>
                <input
                  type="range"
                  min={14}
                  max={38}
                  step={1}
                  value={settings.fontSize}
                  onChange={(e) =>
                    updateSettings({ fontSize: Number(e.target.value) })
                  }
                  aria-label={t(uiLang, "fontSize")}
                  className="flex-1 accent-[var(--ks-accent)]"
                />
                <button
                  type="button"
                  disabled={(settings.fontSize || 20) >= 38}
                  onClick={() => {
                    triggerHaptic("selection");
                    updateSettings({
                      fontSize: Math.min(38, (settings.fontSize || 20) + 2),
                    });
                  }}
                  aria-label={t(uiLang, "readerZoomIn")}
                  className="min-h-[42px] min-w-[42px] rounded-xl border border-[var(--ks-border)] flex items-center justify-center disabled:opacity-35"
                >
                  <Plus className="w-4 h-4" />
                </button>
              </div>
              <p className="text-[11px] text-[var(--ks-text-muted)]">
                Pinch with two fingers to resize text anytime.
              </p>
            </div>
          )}

          {/* Line Spacing */}
          <div className="space-y-2">
            <label className="text-xs font-semibold block">
              {t(uiLang, "lineSpacing")}
            </label>
            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  ["compact", "spacingCompact"],
                  ["comfortable", "spacingComfortable"],
                  ["relaxed", "spacingRelaxed"],
                ] as Array<[LineSpacingMode, "spacingCompact" | "spacingComfortable" | "spacingRelaxed"]>
              ).map(([val, labelKey]) => {
                const active = (settings.lineSpacing || "comfortable") === val;
                return (
                  <button
                    key={val}
                    type="button"
                    onClick={() => updateSettings({ lineSpacing: val })}
                    className={`min-h-[46px] rounded-xl border text-xs font-medium ${
                      active
                        ? "bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] border-[var(--ks-accent)]"
                        : "border-[var(--ks-border)]"
                    }`}
                  >
                    {t(uiLang, labelKey)}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Page Width */}
          <div className="space-y-2">
            <label className="text-xs font-semibold block">
              {t(uiLang, "pageWidthLabel")}
            </label>
            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  ["narrow", "widthNarrow"],
                  ["standard", "widthStandard"],
                  ["wide", "widthWide"],
                ] as Array<[PageWidthMode, "widthNarrow" | "widthStandard" | "widthWide"]>
              ).map(([val, labelKey]) => {
                const active = (settings.pageWidth || "standard") === val;
                return (
                  <button
                    key={val}
                    type="button"
                    onClick={() => updateSettings({ pageWidth: val })}
                    className={`min-h-[46px] rounded-xl border text-xs font-medium ${
                      active
                        ? "bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] border-[var(--ks-accent)]"
                        : "border-[var(--ks-border)]"
                    }`}
                  >
                    {t(uiLang, labelKey)}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Quick Theme Switch */}
          <div className="space-y-2">
            <label className="text-xs font-semibold block">
              {t(uiLang, "themeLabel")}
            </label>
            <div className="grid grid-cols-4 gap-1.5">
              {(
                [
                  ["light", "themeLight"],
                  ["sepia", "themeSepia"],
                  ["dark", "themeDark"],
                  ["amoled", "themeAmoled"],
                ] as Array<[ThemeMode, "themeLight" | "themeSepia" | "themeDark" | "themeAmoled"]>
              ).map(([themeVal, key]) => {
                const active = settings.theme === themeVal;
                return (
                  <button
                    key={themeVal}
                    type="button"
                    onClick={() => updateSettings({ theme: themeVal })}
                    className={`min-h-[46px] px-1.5 rounded-xl border text-[11px] font-medium ${
                      active
                        ? "bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] border-[var(--ks-accent)]"
                        : "border-[var(--ks-border)]"
                    }`}
                  >
                    {t(uiLang, key)}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Auto-scroll toggle */}
          <label className="min-h-[48px] flex items-center justify-between gap-3 cursor-pointer">
            <span className="text-sm font-medium">
              {t(uiLang, "autoScrollLabel")}
            </span>
            <input
              type="checkbox"
              checked={settings.autoScroll}
              onChange={(e) => updateSettings({ autoScroll: e.target.checked })}
              className="w-5 h-5 accent-[var(--ks-accent)]"
            />
          </label>
        </div>
      </BottomSheet>

      {/* More Menu Bottom Sheet */}
      <BottomSheet
        isOpen={moreMenuOpen}
        onClose={() => setMoreMenuOpen(false)}
        title={book.title}
        closeLabel={t(uiLang, "close")}
      >
        <div className="space-y-2">
          <button
            type="button"
            onClick={() => {
              setMoreMenuOpen(false);
              pushSubScreen({ type: "search", bookId: book.id });
            }}
            className="w-full min-h-[52px] px-3 rounded-xl flex items-center gap-3 hover:bg-[var(--ks-bg-subtle)] text-start"
          >
            <Search className="w-5 h-5 text-[var(--ks-accent)]" />
            <span className="text-sm font-medium">{t(uiLang, "readerSearch")}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setMoreMenuOpen(false);
              pushSubScreen({ type: "annotations", bookId: book.id });
            }}
            className="w-full min-h-[52px] px-3 rounded-xl flex items-center gap-3 hover:bg-[var(--ks-bg-subtle)] text-start"
          >
            <StickyNote className="w-5 h-5 text-[var(--ks-accent)]" />
            <span className="text-sm font-medium">
              {t(uiLang, "readerAnnotations")}
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              setMoreMenuOpen(false);
              setEditPageText(currentPage.text || "");
              setEditPageOpen(true);
            }}
            className="w-full min-h-[52px] px-3 rounded-xl flex items-center gap-3 hover:bg-[var(--ks-bg-subtle)] text-start"
          >
            <Pencil className="w-5 h-5 text-[var(--ks-accent)]" />
            <span className="text-sm font-medium">
              {t(uiLang, "readerEditPageText")}
            </span>
          </button>

          {(canShowOriginal || currentPage.isScanned) && (
            <button
              type="button"
              onClick={() => {
                setMoreMenuOpen(false);
                void retryPageOcr(book.id, currentPageNumber);
              }}
              className="w-full min-h-[52px] px-3 rounded-xl flex items-center gap-3 hover:bg-[var(--ks-bg-subtle)] text-start"
            >
              <RefreshCw className="w-5 h-5 text-[var(--ks-accent)]" />
              <span className="text-sm font-medium">
                {t(uiLang, "readerRetryOcr")}
              </span>
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              setMoreMenuOpen(false);
              exportBookDocument(book, "txt");
              showToast(t(uiLang, "bookTextExported"), "success");
            }}
            className="w-full min-h-[52px] px-3 rounded-xl flex items-center gap-3 hover:bg-[var(--ks-bg-subtle)] text-start"
          >
            <Download className="w-5 h-5 text-[var(--ks-accent)]" />
            <span className="text-sm font-medium">
              {t(uiLang, "readerExportBookTxt")}
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              setMoreMenuOpen(false);
              setActiveTab("settings");
            }}
            className="w-full min-h-[52px] px-3 rounded-xl flex items-center gap-3 hover:bg-[var(--ks-bg-subtle)] text-start border-t border-[var(--ks-border)] pt-2"
          >
            <Settings className="w-5 h-5 text-[var(--ks-accent)]" />
            <span className="text-sm font-medium">
              {t(uiLang, "settingsTitle")}
            </span>
          </button>
        </div>
      </BottomSheet>

      {/* Word Long-Press Action Sheet */}
      <BottomSheet
        isOpen={Boolean(wordTarget)}
        onClose={() => setWordTarget(null)}
        title={wordTarget?.word.text || t(uiLang, "wordActionsTitle")}
        closeLabel={t(uiLang, "close")}
      >
        {wordTarget && (
          <div className="space-y-4">
            <p className="text-xs text-[var(--ks-text-muted)] line-clamp-2">
              {wordTarget.sentence.text}
            </p>

            {/* Highlight Color Swatches */}
            <div className="space-y-2">
              <div className="text-xs font-semibold flex items-center gap-1.5">
                <Highlighter className="w-4 h-4 text-[var(--ks-accent)]" />
                {t(uiLang, "wordHighlight")}
              </div>
              <div className="grid grid-cols-4 gap-2">
                {(
                  [
                    ["yellow", "highlightYellow", "bg-amber-300 text-slate-900"],
                    ["green", "highlightGreen", "bg-emerald-300 text-slate-900"],
                    ["blue", "highlightBlue", "bg-sky-300 text-slate-900"],
                    ["pink", "highlightPink", "bg-rose-300 text-slate-900"],
                  ] as Array<[HighlightColor, "highlightYellow" | "highlightGreen" | "highlightBlue" | "highlightPink", string]>
                ).map(([color, key, swatch]) => (
                  <button
                    key={color}
                    type="button"
                    onClick={async () => {
                      await addHighlight(book.id, {
                        pageNumber: currentPageNumber,
                        sentenceIndex: wordTarget.sentence.sentenceIndex,
                        wordIndex: wordTarget.word.wordIndexInSentence,
                        text: wordTarget.sentence.text,
                        color,
                      });
                      setWordTarget(null);
                      showToast(t(uiLang, "highlightSaved"), "success");
                    }}
                    className={`min-h-[46px] rounded-xl text-xs font-semibold ${swatch}`}
                  >
                    {t(uiLang, key)}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(wordTarget.word.text);
                  setWordTarget(null);
                  showToast(t(uiLang, "wordCopied"), "success");
                }}
                className="w-full min-h-[50px] px-3 rounded-xl flex items-center gap-3 hover:bg-[var(--ks-bg-subtle)] text-start"
              >
                <Copy className="w-4 h-4 text-[var(--ks-accent)]" />
                <span className="text-sm font-medium">{t(uiLang, "wordCopy")}</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setNoteSheetTarget(wordTarget);
                  setNoteInput("");
                  setWordTarget(null);
                }}
                className="w-full min-h-[50px] px-3 rounded-xl flex items-center gap-3 hover:bg-[var(--ks-bg-subtle)] text-start"
              >
                <StickyNote className="w-4 h-4 text-[var(--ks-accent)]" />
                <span className="text-sm font-medium">
                  {t(uiLang, "wordAddNote")}
                </span>
              </button>

              <button
                type="button"
                onClick={() => {
                  const script: MonolingualCode =
                    wordTarget.word.scriptTag || wordTarget.sentence.language;
                  learnWordPronunciationRule({
                    word: wordTarget.word.text,
                    forcedScript: script,
                    spokenAs: wordTarget.word.cleanText || wordTarget.word.text,
                  });
                  setWordTarget(null);
                  showToast(t(uiLang, "wordPronunciationSaved"), "success");
                  pushSubScreen({ type: "voices" });
                }}
                className="w-full min-h-[50px] px-3 rounded-xl flex items-center gap-3 hover:bg-[var(--ks-bg-subtle)] text-start"
              >
                <Volume2 className="w-4 h-4 text-[var(--ks-accent)]" />
                <span className="text-sm font-medium">
                  {t(uiLang, "wordTeachPronunciation")}
                </span>
              </button>

              <button
                type="button"
                onClick={() => {
                  const q = wordTarget.word.cleanText || wordTarget.word.text;
                  setWordTarget(null);
                  pushSubScreen({
                    type: "search",
                    bookId: book.id,
                    initialQuery: q,
                  });
                }}
                className="w-full min-h-[50px] px-3 rounded-xl flex items-center gap-3 hover:bg-[var(--ks-bg-subtle)] text-start"
              >
                <Search className="w-4 h-4 text-[var(--ks-accent)]" />
                <span className="text-sm font-medium">
                  {t(uiLang, "wordSearchBook")}
                </span>
              </button>
            </div>
          </div>
        )}
      </BottomSheet>

      {/* Add Note Bottom Sheet */}
      <BottomSheet
        isOpen={Boolean(noteSheetTarget)}
        onClose={() => setNoteSheetTarget(null)}
        title={t(uiLang, "wordAddNote")}
        closeLabel={t(uiLang, "close")}
      >
        <div className="space-y-4">
          {noteSheetTarget && (
            <p className="text-xs text-[var(--ks-text-muted)] line-clamp-2">
              “{noteSheetTarget.sentence.text}”
            </p>
          )}
          <textarea
            rows={4}
            value={noteInput}
            onChange={(e) => setNoteInput(e.target.value)}
            placeholder={t(uiLang, "notePlaceholder", {
              page: currentPageNumber,
            })}
            className="w-full rounded-xl border border-[var(--ks-border)] bg-[var(--ks-bg)] p-3 text-sm text-[var(--ks-text)]"
          />
          <button
            type="button"
            disabled={!noteInput.trim()}
            onClick={async () => {
              if (!noteInput.trim()) return;
              await addNote(book.id, {
                pageNumber: currentPageNumber,
                text: noteInput.trim(),
                excerpt: noteSheetTarget?.sentence.text.slice(0, 120),
              });
              setNoteSheetTarget(null);
              setNoteInput("");
              showToast(t(uiLang, "noteSaved"), "success");
            }}
            className="w-full min-h-[50px] rounded-xl bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] font-semibold text-sm flex items-center justify-center gap-2 disabled:opacity-45"
          >
            <Check className="w-4 h-4" />
            {t(uiLang, "save")}
          </button>
        </div>
      </BottomSheet>

      {/* Edit Page Text Bottom Sheet */}
      <BottomSheet
        isOpen={editPageOpen}
        onClose={() => setEditPageOpen(false)}
        title={t(uiLang, "readerEditPageText")}
        closeLabel={t(uiLang, "close")}
      >
        <div className="space-y-4">
          {currentPage.ocrDiagnostics && (
            <div className="rounded-xl border border-[var(--ks-border)] bg-[var(--ks-bg-subtle)] p-2.5 text-[11px] font-mono-tabular text-[var(--ks-text-secondary)] flex flex-wrap gap-x-3 gap-y-1">
              <span>
                {t(uiLang, "ocrDebugEngine")}: {currentPage.ocrDiagnostics.chosenEngine}
              </span>
              <span>
                {t(uiLang, "ocrDebugScore")}: {currentPage.ocrDiagnostics.qualityScore}
              </span>
              <span>
                {t(uiLang, "ocrDebugConfidence")}:{" "}
                {Math.round(
                  currentPage.ocrDiagnostics.meanConfidence <= 1
                    ? currentPage.ocrDiagnostics.meanConfidence * 100
                    : currentPage.ocrDiagnostics.meanConfidence
                )}
                %
              </span>
            </div>
          )}
          <textarea
            rows={10}
            dir="auto"
            value={editPageText}
            onChange={(e) => setEditPageText(e.target.value)}
            className="w-full rounded-xl border border-[var(--ks-border)] bg-[var(--ks-bg)] p-3 text-sm text-[var(--ks-text)] leading-relaxed"
          />
          <button
            type="button"
            onClick={async () => {
              await updatePageText(book.id, currentPageNumber, editPageText);
              setEditPageOpen(false);
              showToast(t(uiLang, "readerPageTextSaved"), "success");
            }}
            className="w-full min-h-[50px] rounded-xl bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] font-semibold text-sm flex items-center justify-center gap-2"
          >
            <Check className="w-4 h-4" />
            {t(uiLang, "save")}
          </button>
        </div>
      </BottomSheet>

      <ImageCropModal
        isOpen={Boolean(readerCropUrl)}
        imageDataUrl={readerCropUrl || ""}
        title={`${book.title} · p. ${currentPageNumber}`}
        uiLanguage={uiLang}
        onConfirm={(croppedUrl) => {
          setReaderCropUrl(null);
          void retryPageOcr(book.id, currentPageNumber, {
            cropImageDataUrl: croppedUrl,
          });
        }}
        onCancel={() => setReaderCropUrl(null)}
      />
    </div>
  );
};
