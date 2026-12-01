import React, { useMemo, useRef, useState } from "react";
import {
  Archive,
  ArrowUpRight,
  BookOpen,
  Bookmark,
  Brain,
  Camera,
  Download,
  FileText,
  Flame,
  FolderUp,
  Languages,
  LayoutGrid,
  List,
  Moon,
  Play,
  Plus,
  Search,
  Share,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  Stethoscope,
  Sun,
  Timer,
  Trash2,
  Upload,
  WifiOff,
  X,
} from "lucide-react";
import type {
  Book,
  PageBookmark,
  ReaderSettings,
  ThemeMode,
} from "../types/book";
import type { ExtractionProgress } from "../lib/documentExtractor";
import {
  cleanPdfExtractedText,
  detectBookScriptSummary,
} from "../lib/textProcessor";
import { t } from "../lib/i18n";
import {
  exportLibraryBackupZip,
  importLibraryBackupZip,
} from "../lib/storage";
import { useOnlineStatus, usePWAInstall } from "../lib/usePwa";
import {
  formatMinutesLabel,
  loadReadingTimerStats,
  setDailyReadingGoal,
  subscribeReadingTimerStats,
  type ReadingTimerStats,
} from "../lib/readingTimer";
import { VoiceDiagnosticView } from "./VoiceDiagnosticView";
import { SelfLearningPanel } from "./SelfLearningPanel";
import { ComplianceCenterModal } from "./ComplianceCenterModal";
import { BrandMark } from "./BrandMark";

type ComplianceTab = "privacy" | "accessibility" | "licenses";
type LibrarySortMode = "recent" | "title" | "progress" | "newest";

interface LibraryViewProps {
  books: Book[];
  settings: ReaderSettings;
  onUpdateSettings: (next: ReaderSettings) => void;
  theme: ThemeMode;
  onToggleTheme: () => void;
  onOpenBook: (book: Book, pageNumber?: number) => void;
  onUploadFile: (file: File) => Promise<void>;
  onCreateTextBook: (title: string, text: string) => Promise<void>;
  onDeleteBook: (bookId: string) => Promise<void>;
  onUpdateBook?: (updatedBook: Book) => Promise<void>;
  onBooksReloaded?: () => Promise<void>;
  onEraseAllData: () => Promise<void>;
  onOpenDeviceSetup: (focus?: "permissions" | "voices") => void;
  setupAttentionCount?: number;
  setupBannerDismissed?: boolean;
  onDismissSetupBanner?: () => void;
  extractionProgress: ExtractionProgress | null;
  uploadError: string | null;
  onClearError: () => void;
}

type LibraryFilterTab = "all" | "reading" | "scanned" | "bookmarks";

interface LibraryBookmarkEntry {
  key: string;
  book: Book;
  pageNumber: number;
  label: string;
  excerpt: string;
  createdAt: number;
}

export const LibraryView: React.FC<LibraryViewProps> = ({
  books,
  settings,
  onUpdateSettings,
  theme,
  onToggleTheme,
  onOpenBook,
  onUploadFile,
  onCreateTextBook,
  onDeleteBook,
  onUpdateBook,
  onBooksReloaded,
  onEraseAllData,
  onOpenDeviceSetup,
  setupAttentionCount = 0,
  setupBannerDismissed = false,
  onDismissSetupBanner,
  extractionProgress,
  uploadError,
  onClearError,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const backupInputRef = useRef<HTMLInputElement | null>(null);
  const inlineSearchRef = useRef<HTMLInputElement | null>(null);
  const headerSearchRef = useRef<HTMLInputElement | null>(null);
  const errorBannerRef = useRef<HTMLDivElement | null>(null);

  const [filterLang, setFilterLang] = useState<LibraryFilterTab>("all");
  const [sortMode, setSortMode] = useState<LibrarySortMode>("recent");
  const [searchQuery, setSearchQuery] = useState("");
  const [viewMode, setViewMode] = useState<"grid" | "list">("grid");
  const [isDragging, setIsDragging] = useState(false);
  const [showPasteModal, setShowPasteModal] = useState(false);
  const [showDiagnosticModal, setShowDiagnosticModal] = useState(false);
  const [showLearningModal, setShowLearningModal] = useState(false);
  const [showTimerModal, setShowTimerModal] = useState(false);
  const [showAddMenu, setShowAddMenu] = useState(false);
  const [showToolsMenu, setShowToolsMenu] = useState(false);
  const [backupNotice, setBackupNotice] = useState<string | null>(null);
  const [readingStats, setReadingStats] = useState<ReadingTimerStats>(() =>
    loadReadingTimerStats()
  );
  const [complianceTab, setComplianceTab] = useState<ComplianceTab | null>(
    null
  );
  const [showIOSInstallModal, setShowIOSInstallModal] = useState(false);
  const [pasteTitle, setPasteTitle] = useState("");
  const [pasteBody, setPasteBody] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [dismissedOfflineBanner, setDismissedOfflineBanner] = useState(false);

  React.useEffect(() => {
    return subscribeReadingTimerStats(setReadingStats);
  }, []);

  React.useEffect(() => {
    if (uploadError && errorBannerRef.current) {
      errorBannerRef.current.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [uploadError]);

  const focusLibrarySearch = () => {
    const headerEl = headerSearchRef.current;
    if (headerEl && headerEl.offsetParent !== null) {
      headerEl.focus();
      return;
    }
    const inlineEl = inlineSearchRef.current;
    if (inlineEl) {
      inlineEl.scrollIntoView({ behavior: "smooth", block: "center" });
      window.setTimeout(() => inlineEl.focus(), 220);
    }
  };

  const isOnline = useOnlineStatus();
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const canShowInstall = (isInstallable || isIOS) && !isInstalled;

  const handleInstallClick = async () => {
    if (isInstallable) {
      await install();
    } else if (isIOS) {
      setShowIOSInstallModal(true);
    }
  };

  const handleFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    await onUploadFile(files[0]);
  };

  const handlePasteSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pasteBody.trim()) return;
    await onCreateTextBook(pasteTitle, pasteBody);
    setPasteTitle("");
    setPasteBody("");
    setShowPasteModal(false);
  };

  const allBookmarks = useMemo<LibraryBookmarkEntry[]>(() => {
    const entries: LibraryBookmarkEntry[] = [];
    for (const book of books) {
      const byPage = new Map<number, PageBookmark>();
      for (const item of book.bookmarkItems || []) {
        byPage.set(item.pageNumber, item);
      }
      for (const pgNum of book.bookmarks || []) {
        if (!byPage.has(pgNum)) {
          byPage.set(pgNum, {
            pageNumber: pgNum,
            createdAt: book.updatedAt || book.createdAt,
          });
        }
      }
      for (const item of byPage.values()) {
        const pg = book.pages.find((p) => p.pageNumber === item.pageNumber);
        const fallbackExcerpt = (pg?.text || "")
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 150);
        entries.push({
          key: `${book.id}::${item.pageNumber}`,
          book,
          pageNumber: item.pageNumber,
          label: item.label?.trim() || `Page ${item.pageNumber}`,
          excerpt: item.excerpt?.trim() || fallbackExcerpt,
          createdAt: item.createdAt || book.updatedAt || book.createdAt,
        });
      }
    }
    return entries.sort((a, b) => b.createdAt - a.createdAt);
  }, [books]);

  const filteredBookmarks = useMemo(() => {
    if (!searchQuery.trim()) return allBookmarks;
    const q = searchQuery.toLowerCase();
    return allBookmarks.filter(
      (bm) =>
        bm.label.toLowerCase().includes(q) ||
        bm.book.title.toLowerCase().includes(q) ||
        bm.excerpt.toLowerCase().includes(q)
    );
  }, [allBookmarks, searchQuery]);

  const handleRemoveBookmarkFromLibrary = async (
    book: Book,
    pageNumber: number
  ) => {
    if (!onUpdateBook) return;
    const nextNumbers = (book.bookmarks || []).filter((n) => n !== pageNumber);
    const nextItems = (book.bookmarkItems || []).filter(
      (i) => i.pageNumber !== pageNumber
    );
    await onUpdateBook({
      ...book,
      bookmarks: nextNumbers,
      bookmarkItems: nextItems,
      updatedAt: Date.now(),
    });
  };

  const isBookInProgress = (b: Book) => {
    const pct = b.lastRead?.progressPct || 0;
    const hasCursor =
      (b.lastRead?.pageIndex || 0) > 0 ||
      (b.lastRead?.sentenceIndex || 0) > 0 ||
      (b.lastRead?.wordIndexInSentence || 0) > 0;
    return (pct > 0 && pct < 100) || (hasCursor && pct < 100);
  };

  const isBookScanned = (b: Book) =>
    b.sourceType === "image" || b.pages.some((p) => p.isScanned);

  const countsByTab = useMemo(() => {
    return {
      all: books.length,
      reading: books.filter(isBookInProgress).length,
      scanned: books.filter(isBookScanned).length,
      bookmarks: allBookmarks.length,
    };
  }, [books, allBookmarks.length]);

  const filteredBooks = useMemo(() => {
    const byShelf =
      filterLang === "reading"
        ? books.filter(isBookInProgress)
        : filterLang === "scanned"
          ? books.filter(isBookScanned)
          : books;

    const searched = !searchQuery.trim()
      ? byShelf
      : byShelf.filter((b) => {
          const q = searchQuery.toLowerCase();
          return (
            b.title.toLowerCase().includes(q) ||
            b.rawText.toLowerCase().includes(q)
          );
        });

    return [...searched].sort((a, b) => {
      if (sortMode === "title") {
        return a.title.localeCompare(b.title);
      }
      if (sortMode === "progress") {
        return (b.lastRead?.progressPct || 0) - (a.lastRead?.progressPct || 0);
      }
      if (sortMode === "newest") {
        return (b.createdAt || 0) - (a.createdAt || 0);
      }
      return (
        Math.max(b.lastRead?.updatedAt || 0, b.updatedAt || 0) -
        Math.max(a.lastRead?.updatedAt || 0, a.updatedAt || 0)
      );
    });
  }, [books, filterLang, searchQuery, sortMode]);

  const resumeBook = useMemo(() => {
    if (books.length === 0) return null;
    const inProgress = books.filter((b) => {
      const pct = b.lastRead?.progressPct || 0;
      const hasCursor =
        (b.lastRead?.pageIndex || 0) > 0 ||
        (b.lastRead?.sentenceIndex || 0) > 0 ||
        (b.lastRead?.wordIndexInSentence || 0) > 0;
      return (pct > 0 && pct < 100) || (hasCursor && pct < 100);
    });
    if (inProgress.length > 0) {
      return [...inProgress].sort(
        (a, b) =>
          Math.max(b.lastRead?.updatedAt || 0, b.updatedAt || 0) -
          Math.max(a.lastRead?.updatedAt || 0, a.updatedAt || 0)
      )[0];
    }
    return [...books].sort(
      (a, b) =>
        Math.max(b.lastRead?.updatedAt || 0, b.updatedAt || 0) -
        Math.max(a.lastRead?.updatedAt || 0, a.updatedAt || 0)
    )[0];
  }, [books]);

  return (
    <div className="min-h-dvh w-full max-w-full overflow-x-clip flex flex-col app-ambient-canvas text-[#14171A] dark:text-slate-100">
      {/* Clean 3-Zone Top Bar */}
      <header className="sticky top-0 z-30 pt-safe px-safe border-b border-[#E5E0D5]/90 dark:border-slate-800 bg-[#FAF8F2]/92 dark:bg-[#13171C]/92 backdrop-blur-md">
        <div className="h-[56px] sm:h-[60px] max-w-5xl mx-auto px-3 sm:px-6 flex items-center justify-between gap-2 sm:gap-6">
          <div className="flex items-center gap-2.5 whitespace-nowrap shrink-0">
            <BrandMark size={30} className="shadow-xs rounded-lg" />
            <span className="text-lg font-bold tracking-tight text-[#14171A] dark:text-white">
              KitabSuno
            </span>
          </div>

          {/* Single Desktop/Tablet Search Bar */}
          <div className="hidden md:block relative flex-1 max-w-md">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              ref={headerSearchRef}
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search books, chapters, or bookmarks..."
              aria-label="Search books, chapters, or bookmarks"
              className="w-full min-h-[38px] pl-10 pr-4 rounded-full border border-[#E2DDD0] dark:border-slate-800 bg-white/95 dark:bg-[#151A20] text-xs sm:text-sm placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#14171A]/20 dark:focus:ring-[#E5F463]/40"
            />
          </div>

          <div className="flex items-center gap-2 shrink-0 relative">
            {/* Desktop Reading Timer (hidden on < lg where bottom dock carries Timer) */}
            <button
              type="button"
              onClick={() => setShowTimerModal(true)}
              aria-label="Reading timer and daily goal"
              title="Reading Timer & Daily Goal"
              className="hidden lg:flex min-h-[38px] px-3 py-1.5 rounded-full border border-[#E2DDD0] dark:border-slate-700 bg-white/95 dark:bg-[#181E25] hover:bg-[#EFEBE0] dark:hover:bg-slate-800 text-[#14171A] dark:text-slate-100 text-xs font-semibold items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
            >
              <Timer className="w-3.5 h-3.5 text-teal-700 dark:text-[#E5F463]" />
              <span className="font-mono-tabular">
                {formatMinutesLabel(readingStats.todaySeconds)}
              </span>
              <span className="text-slate-400 dark:text-slate-500 font-normal">
                / {readingStats.dailyGoalMinutes}m
              </span>
            </button>

            <button
              type="button"
              onClick={() =>
                onUpdateSettings({
                  ...settings,
                  uiLanguage: settings.uiLanguage === "ur" ? "en" : "ur",
                })
              }
              aria-label={t(settings.uiLanguage, "uiLanguageLabel")}
              title={t(settings.uiLanguage, "uiLanguageLabel")}
              className="min-h-[38px] px-2.5 rounded-full border border-[#E2DDD0] dark:border-slate-700 bg-white/95 dark:bg-[#181E25] hover:bg-[#EFEBE0] dark:hover:bg-slate-800 text-xs font-semibold text-[#14171A] dark:text-slate-200 flex items-center gap-1 transition-colors"
            >
              <Languages className="w-3.5 h-3.5 text-teal-700 dark:text-[#E5F463]" />
              <span>{settings.uiLanguage === "ur" ? "اردو" : "EN"}</span>
            </button>

            <button
              type="button"
              onClick={onToggleTheme}
              aria-label={`Theme: ${theme}`}
              title={`Theme: ${theme}`}
              className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-full border border-[#E2DDD0] dark:border-slate-700 bg-white/95 dark:bg-[#181E25] hover:bg-[#EFEBE0] dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 transition-colors"
            >
              {theme === "dark" ? (
                <Moon className="w-4 h-4 text-amber-400" />
              ) : theme === "sepia" ? (
                <BookOpen className="w-4 h-4 text-amber-800" />
              ) : (
                <Sun className="w-4 h-4" />
              )}
            </button>

            {/* Unified Workspace Tools Popover */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setShowToolsMenu((v) => !v);
                  setShowAddMenu(false);
                }}
                aria-expanded={showToolsMenu}
                aria-label="Workspace tools and settings"
                title="Tools, Voices & Privacy"
                className="relative min-h-[38px] min-w-[38px] flex items-center justify-center rounded-full border border-[#E2DDD0] dark:border-slate-700 bg-white/95 dark:bg-[#181E25] hover:bg-[#EFEBE0] dark:hover:bg-slate-800 text-[#14171A] dark:text-slate-200 transition-colors"
              >
                <SlidersHorizontal className="w-4 h-4" />
                {setupAttentionCount > 0 && (
                  <span
                    aria-label={`${setupAttentionCount} setup items`}
                    className="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-amber-500 ring-2 ring-[#FAF8F2] dark:ring-[#13171C]"
                  />
                )}
              </button>

              {showToolsMenu && (
                <>
                  <div
                    className="fixed inset-0 z-30"
                    onClick={() => setShowToolsMenu(false)}
                  />
                  <div
                    role="menu"
                    className="absolute right-0 mt-2 w-60 z-40 rounded-2xl border border-[#E5E0D5] dark:border-slate-800 bg-[#FCFBF7] dark:bg-[#151A20] shadow-xl p-1.5 space-y-0.5"
                  >
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setShowToolsMenu(false);
                        onOpenDeviceSetup("permissions");
                      }}
                      className="w-full min-h-[40px] px-3 rounded-xl text-left text-xs sm:text-sm font-medium text-[#14171A] dark:text-slate-200 hover:bg-[#EFEBE0] dark:hover:bg-slate-800 flex items-center justify-between gap-2"
                    >
                      <span className="flex items-center gap-2.5">
                        <Smartphone className="w-4 h-4 text-teal-700 dark:text-[#E5F463]" />
                        <span>Setup &amp; Voices</span>
                      </span>
                      {setupAttentionCount > 0 && (
                        <span className="font-mono-tabular text-xs font-semibold text-amber-700 dark:text-amber-400">
                          {setupAttentionCount}
                        </span>
                      )}
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setShowToolsMenu(false);
                        setShowLearningModal(true);
                      }}
                      className="w-full min-h-[40px] px-3 rounded-xl text-left text-xs sm:text-sm font-medium text-[#14171A] dark:text-slate-200 hover:bg-[#EFEBE0] dark:hover:bg-slate-800 flex items-center gap-2.5"
                    >
                      <Brain className="w-4 h-4 text-teal-700 dark:text-[#E5F463]" />
                      <span>{t(settings.uiLanguage, "pronunciationDict")}</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setShowToolsMenu(false);
                        setShowDiagnosticModal(true);
                      }}
                      className="w-full min-h-[40px] px-3 rounded-xl text-left text-xs sm:text-sm font-medium text-[#14171A] dark:text-slate-200 hover:bg-[#EFEBE0] dark:hover:bg-slate-800 flex items-center gap-2.5"
                    >
                      <Stethoscope className="w-4 h-4 text-teal-700 dark:text-[#E5F463]" />
                      <span>Voice Diagnostic</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={async () => {
                        setShowToolsMenu(false);
                        try {
                          await exportLibraryBackupZip(true);
                          setBackupNotice("Backup archive (.zip) exported.");
                        } catch (err) {
                          setBackupNotice(
                            err instanceof Error ? err.message : "Could not export backup."
                          );
                        }
                      }}
                      className="w-full min-h-[40px] px-3 rounded-xl text-left text-xs sm:text-sm font-medium text-[#14171A] dark:text-slate-200 hover:bg-[#EFEBE0] dark:hover:bg-slate-800 flex items-center gap-2.5"
                    >
                      <Archive className="w-4 h-4 text-teal-700 dark:text-[#E5F463]" />
                      <span>{t(settings.uiLanguage, "exportBackup")}</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setShowToolsMenu(false);
                        backupInputRef.current?.click();
                      }}
                      className="w-full min-h-[40px] px-3 rounded-xl text-left text-xs sm:text-sm font-medium text-[#14171A] dark:text-slate-200 hover:bg-[#EFEBE0] dark:hover:bg-slate-800 flex items-center gap-2.5"
                    >
                      <FolderUp className="w-4 h-4 text-teal-700 dark:text-[#E5F463]" />
                      <span>{t(settings.uiLanguage, "importBackup")}</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setShowToolsMenu(false);
                        setComplianceTab("privacy");
                      }}
                      className="w-full min-h-[40px] px-3 rounded-xl text-left text-xs sm:text-sm font-medium text-[#14171A] dark:text-slate-200 hover:bg-[#EFEBE0] dark:hover:bg-slate-800 flex items-center gap-2.5"
                    >
                      <ShieldCheck className="w-4 h-4 text-teal-700 dark:text-[#E5F463]" />
                      <span>Privacy &amp; Licenses</span>
                    </button>
                    {canShowInstall && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setShowToolsMenu(false);
                          void handleInstallClick();
                        }}
                        className="w-full min-h-[40px] px-3 rounded-xl text-left text-xs sm:text-sm font-semibold text-teal-800 dark:text-[#E5F463] hover:bg-[#EFEBE0] dark:hover:bg-slate-800 flex items-center gap-2.5"
                      >
                        <Download className="w-4 h-4" />
                        <span>Install Mobile App</span>
                      </button>
                    )}
                  </div>
                </>
              )}
            </div>

            {/* Single Primary Add Book Menu */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setShowAddMenu((v) => !v);
                  setShowToolsMenu(false);
                }}
                disabled={Boolean(extractionProgress)}
                aria-expanded={showAddMenu}
                className="min-h-[38px] px-4 py-2 rounded-full bg-[#14171A] hover:bg-[#262B30] dark:bg-[#E5F463] dark:hover:bg-[#EEF98A] text-white dark:text-[#14171A] text-xs sm:text-sm font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors disabled:opacity-60"
              >
                <Plus className="w-4 h-4" />
                <span>Add Book</span>
              </button>

              {showAddMenu && (
                <>
                  <div
                    className="fixed inset-0 z-30"
                    onClick={() => setShowAddMenu(false)}
                  />
                  <div
                    role="menu"
                    className="absolute right-0 mt-2 w-56 z-40 rounded-2xl border border-[#E5E0D5] dark:border-slate-800 bg-[#FCFBF7] dark:bg-[#151A20] shadow-xl p-1.5 space-y-0.5"
                  >
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        fileInputRef.current?.click();
                        setShowAddMenu(false);
                      }}
                      className="w-full min-h-[42px] px-3 rounded-xl text-left text-xs sm:text-sm font-medium text-[#14171A] dark:text-slate-200 hover:bg-[#EFEBE0] dark:hover:bg-slate-800 flex items-center gap-2.5"
                    >
                      <Upload className="w-4 h-4 text-teal-700 dark:text-[#E5F463]" />
                      <span>{t(settings.uiLanguage, "uploadDocument")}</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        cameraInputRef.current?.click();
                        setShowAddMenu(false);
                      }}
                      className="w-full min-h-[42px] px-3 rounded-xl text-left text-xs sm:text-sm font-medium text-[#14171A] dark:text-slate-200 hover:bg-[#EFEBE0] dark:hover:bg-slate-800 flex items-center gap-2.5"
                    >
                      <Camera className="w-4 h-4 text-teal-700 dark:text-[#E5F463]" />
                      <span>{t(settings.uiLanguage, "scanCamera")}</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setShowAddMenu(false);
                        setShowPasteModal(true);
                      }}
                      className="w-full min-h-[42px] px-3 rounded-xl text-left text-xs sm:text-sm font-medium text-[#14171A] dark:text-slate-200 hover:bg-[#EFEBE0] dark:hover:bg-slate-800 flex items-center gap-2.5"
                    >
                      <FileText className="w-4 h-4 text-teal-700 dark:text-[#E5F463]" />
                      <span>{t(settings.uiLanguage, "pasteText")}</span>
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      </header>

      {!isOnline && !dismissedOfflineBanner && (
        <div
          role="status"
          className="bg-[#14171A] text-slate-100 dark:bg-slate-900 border-b border-slate-800 px-4 sm:px-6 py-2 text-xs flex items-center justify-between gap-2"
        >
          <div className="flex items-center justify-center gap-2 text-center flex-1">
            <WifiOff className="w-3.5 h-3.5 text-[#E5F463] shrink-0" />
            <span>
              100% Offline Ready — saved PDFs, EPUBs, OCR, and device voices work without internet.
            </span>
          </div>
          <button
            type="button"
            onClick={() => setDismissedOfflineBanner(true)}
            aria-label="Dismiss offline notice"
            className="min-h-[30px] min-w-[30px] flex items-center justify-center rounded-full text-slate-300 hover:bg-slate-800 shrink-0 transition-colors"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Focused Single-Column Library Workspace */}
      <main
        id="main-content"
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setIsDragging(false);
          handleFiles(e.dataTransfer.files);
        }}
        className="flex-1 min-w-0 px-3 sm:px-6 lg:px-8 pt-5 sm:pt-6 pb-[calc(6.5rem+env(safe-area-inset-bottom,0px))] lg:pb-10"
      >
        <div className="max-w-5xl mx-auto space-y-6">
          <input
            ref={fileInputRef}
            type="file"
            accept="application/pdf,.pdf,application/epub+zip,.epub,application/vnd.openxmlformats-officedocument.wordprocessingml.document,.docx,text/plain,.txt,image/*"
            className="sr-only"
            onChange={(e) => {
              const selectedFile = e.target.files?.[0];
              e.target.value = "";
              if (selectedFile) {
                void onUploadFile(selectedFile);
              }
            }}
          />
          <input
            ref={cameraInputRef}
            type="file"
            accept="image/*"
            capture="environment"
            className="sr-only"
            onChange={(e) => {
              const selectedFile = e.target.files?.[0];
              e.target.value = "";
              if (selectedFile) {
                void onUploadFile(selectedFile);
              }
            }}
          />
          <input
            ref={backupInputRef}
            type="file"
            accept=".zip,application/zip"
            className="sr-only"
            onChange={async (e) => {
              const zipFile = e.target.files?.[0];
              e.target.value = "";
              if (!zipFile) return;
              try {
                const res = await importLibraryBackupZip(zipFile);
                if (onBooksReloaded) {
                  await onBooksReloaded();
                }
                setBackupNotice(
                  `Restored ${res.importedBooks} book(s) from backup.`
                );
              } catch (err) {
                setBackupNotice(
                  err instanceof Error ? err.message : "Invalid backup file."
                );
              }
            }}
          />
          {backupNotice && (
            <div className="rounded-xl border border-teal-200 dark:border-teal-800 bg-teal-50/90 dark:bg-teal-950/30 px-4 py-2.5 text-xs text-teal-900 dark:text-teal-200 flex items-center justify-between gap-2">
              <span>{backupNotice}</span>
              <button
                type="button"
                onClick={() => setBackupNotice(null)}
                aria-label="Dismiss backup notice"
                className="p-1"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Extraction Progress / Error Feedback */}
          {(extractionProgress || uploadError || isDragging) && (
            <section className="space-y-3">
              {isDragging && (
                <div className="rounded-3xl border-2 border-dashed border-[#14171A] dark:border-[#E5F463] bg-[#E5F463]/20 dark:bg-[#19231E] p-6 text-center text-sm font-semibold">
                  Drop your PDF, Word document, or page image to add it to KitabSuno
                </div>
              )}

              {extractionProgress && (
                <div className="rounded-2xl border border-[#E5E0D5] dark:border-slate-800 bg-white/95 dark:bg-[#151A20] p-4 space-y-2">
                  <div className="flex items-center justify-between text-xs sm:text-sm font-medium">
                    <span>{extractionProgress.stage}</span>
                    <span className="font-mono-tabular text-slate-600 dark:text-slate-400">
                      {extractionProgress.currentPage}/{extractionProgress.totalPages}
                    </span>
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                    <div
                      className="h-full bg-[#14171A] dark:bg-[#E5F463] transition-all duration-300"
                      style={{
                        width: `${Math.max(
                          12,
                          Math.round(
                            (extractionProgress.currentPage /
                              Math.max(1, extractionProgress.totalPages)) *
                              100
                          )
                        )}%`,
                      }}
                    />
                  </div>
                  <p className="text-xs text-slate-600 dark:text-slate-400">
                    {extractionProgress.detail}
                  </p>
                </div>
              )}

              {uploadError && (
                <div
                  ref={errorBannerRef}
                  role="alert"
                  className="p-3.5 rounded-2xl border border-red-300 dark:border-red-900/70 bg-red-50 dark:bg-red-950/40 text-red-800 dark:text-red-200 text-sm flex items-start justify-between gap-3"
                >
                  <span>{uploadError}</span>
                  <button
                    type="button"
                    onClick={onClearError}
                    aria-label="Dismiss error"
                    className="min-h-[32px] min-w-[32px] flex items-center justify-center rounded-full hover:bg-red-200/50 dark:hover:bg-red-900/40"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              )}
            </section>
          )}

          {/* Welcome Import Card only when library is empty */}
          {books.length === 0 && !extractionProgress && (
            <section
              aria-label="Open or import your first book"
              className="rounded-3xl border border-[#E5E0D5] dark:border-slate-800 bg-white/95 dark:bg-[#151A20] p-6 sm:p-8 space-y-5"
            >
              <div className="space-y-1.5 max-w-xl">
                <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-balance text-[#14171A] dark:text-white">
                  Listen &amp; Learn
                </h1>
                <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                  Open any PDF, Word file, or scanned page in Urdu Nastaliq,
                  Arabic, or English and listen along word by word.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="min-h-[44px] px-5 py-2 rounded-full bg-[#14171A] hover:bg-[#262B30] dark:bg-[#E5F463] dark:hover:bg-[#EEF98A] text-white dark:text-[#14171A] text-xs sm:text-sm font-semibold flex items-center gap-2 whitespace-nowrap transition-colors"
                >
                  <Upload className="w-4 h-4" />
                  <span>Upload PDF / Word</span>
                </button>
                <button
                  type="button"
                  onClick={() => cameraInputRef.current?.click()}
                  className="min-h-[44px] px-4 py-2 rounded-full border border-[#DED8CA] dark:border-slate-700 bg-[#F6F3EC] dark:bg-[#1C2229] hover:bg-[#ECE7DA] dark:hover:bg-slate-800 text-xs sm:text-sm font-medium flex items-center gap-2 whitespace-nowrap transition-colors"
                >
                  <Camera className="w-4 h-4" />
                  <span>Scan Page</span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowPasteModal(true)}
                  className="min-h-[44px] px-4 py-2 rounded-full border border-[#DED8CA] dark:border-slate-700 bg-[#F6F3EC] dark:bg-[#1C2229] hover:bg-[#ECE7DA] dark:hover:bg-slate-800 text-xs sm:text-sm font-medium flex items-center gap-2 whitespace-nowrap transition-colors"
                >
                  <FileText className="w-4 h-4" />
                  <span>Paste Text</span>
                </button>
              </div>
            </section>
          )}

            {!setupBannerDismissed && setupAttentionCount > 0 && (
              <section
                aria-label="Device setup and language voices"
                className="rounded-xl border border-amber-300/80 dark:border-amber-800/70 bg-amber-50/60 dark:bg-amber-950/20 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="flex items-start sm:items-center gap-2.5 min-w-0 flex-1">
                  <Smartphone className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5 sm:mt-0" />
                  <p className="text-xs sm:text-sm text-slate-800 dark:text-slate-200">
                    <strong>Setup ({setupAttentionCount}):</strong>{" "}
                    Allow protected offline storage, camera scanner, and check
                    your device voices for smooth reading.
                  </p>
                </div>
                <div className="flex items-center gap-2 self-end sm:self-center shrink-0">
                  <button
                    type="button"
                    onClick={() => onOpenDeviceSetup("permissions")}
                    className="min-h-[38px] px-3.5 rounded-lg bg-slate-900 hover:bg-slate-800 dark:bg-slate-100 dark:hover:bg-white text-white dark:text-slate-950 text-xs font-semibold whitespace-nowrap transition-colors"
                  >
                    Allow &amp; Configure
                  </button>
                  {onDismissSetupBanner && (
                    <button
                      type="button"
                      onClick={onDismissSetupBanner}
                      aria-label="Close setup notification"
                      title="Dismiss setup notification"
                      className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg text-amber-900/70 dark:text-amber-300/80 hover:bg-amber-200/50 dark:hover:bg-amber-900/40 transition-colors"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  )}
                </div>
              </section>
            )}

            {/* Continue Listening Spotlight Card */}
            {resumeBook && (
              <section
                aria-label="Continue listening"
                className="rounded-3xl border border-[#B2BFF0] dark:border-[#2C3759] bg-[#C4D0FA]/90 dark:bg-[#1A223A] p-5 sm:p-6 space-y-4 shadow-[0_8px_28px_rgba(64,84,158,0.08)]"
              >
                <div className="flex items-center justify-between gap-3">
                  <button
                    type="button"
                    onClick={() => onOpenBook(resumeBook)}
                    className="min-h-[36px] px-4 py-1.5 rounded-full bg-white/95 dark:bg-white/10 text-[#14171A] dark:text-white text-xs sm:text-sm font-semibold hover:bg-white transition-colors"
                  >
                    {(resumeBook.lastRead?.progressPct || 0) > 0 ||
                    (resumeBook.lastRead?.pageIndex || 0) > 0 ||
                    (resumeBook.lastRead?.sentenceIndex || 0) > 0
                      ? "Continue listening"
                      : "Ready to listen"}
                  </button>
                  <button
                    type="button"
                    onClick={() => onOpenBook(resumeBook)}
                    aria-label={`Resume ${resumeBook.title}`}
                    className="w-10 h-10 rounded-full bg-[#14171A] hover:bg-[#272D33] dark:bg-[#E5F463] dark:hover:bg-[#EEF98A] text-white dark:text-[#14171A] flex items-center justify-center shrink-0 transition-colors"
                  >
                    <ArrowUpRight className="w-4 h-4" />
                  </button>
                </div>

                <div className="flex items-center gap-4">
                  <button
                    type="button"
                    onClick={() => onOpenBook(resumeBook)}
                    className="w-20 h-24 sm:w-24 sm:h-28 shrink-0 rounded-2xl overflow-hidden border border-white/75 dark:border-slate-700 bg-white dark:bg-[#0D1117] flex items-center justify-center shadow-sm"
                  >
                    {resumeBook.coverDataUrl ? (
                      <img
                        src={resumeBook.coverDataUrl}
                        alt=""
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover object-top"
                      />
                    ) : (
                      <div className="w-full h-full bg-gradient-to-br from-[#FAF7EE] to-[#DDE7E1] dark:from-[#162122] dark:to-[#0F1419] flex flex-col items-center justify-center gap-1.5 px-2">
                        <span className="text-base font-bold text-teal-800 dark:text-[#E5F463]">
                          {resumeBook.primaryLanguage === "ur"
                            ? "اردو"
                            : resumeBook.primaryLanguage === "ar"
                              ? "عربي"
                              : "Aa"}
                        </span>
                        <span className="w-6 h-0.5 rounded-full bg-amber-500/80" />
                      </div>
                    )}
                  </button>
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <button
                      type="button"
                      onClick={() => onOpenBook(resumeBook)}
                      dir="auto"
                      className="block text-left text-base sm:text-lg font-bold text-[#14171A] dark:text-white line-clamp-2 w-full hover:underline underline-offset-4"
                    >
                      {resumeBook.title}
                    </button>
                    <div className="flex flex-wrap items-center gap-1.5 text-xs text-[#2B3345] dark:text-slate-300">
                      <span>
                        {detectBookScriptSummary(
                          resumeBook.rawText,
                          resumeBook.primaryLanguage
                        )}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono-tabular">
                        Page {(resumeBook.lastRead?.pageIndex || 0) + 1} of{" "}
                        {resumeBook.pages.length}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono-tabular font-semibold">
                        {Math.round(resumeBook.lastRead?.progressPct || 0)}%
                      </span>
                    </div>
                    <div className="pt-1 flex items-center gap-3">
                      <div className="h-2 flex-1 rounded-full bg-white/80 dark:bg-slate-800 overflow-hidden">
                        <div
                          className="h-full rounded-full bg-[#14171A] dark:bg-[#E5F463] transition-all"
                          style={{
                            width: `${Math.max(
                              6,
                              Math.round(resumeBook.lastRead?.progressPct || 0)
                            )}%`,
                          }}
                        />
                      </div>
                      <button
                        type="button"
                        onClick={() => onOpenBook(resumeBook)}
                        aria-label={`Play ${resumeBook.title}`}
                        className="w-10 h-10 rounded-full bg-[#14171A] hover:bg-[#262B30] dark:bg-[#E5F463] text-white dark:text-[#14171A] flex items-center justify-center shrink-0 transition-transform active:scale-95"
                      >
                        <Play className="w-4 h-4 fill-current ml-0.5" />
                      </button>
                    </div>
                  </div>
                </div>
              </section>
            )}

            {/* Saved Books / Bookmarks Section with Compact Tabs */}
            <section className="space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-center gap-2 flex-wrap max-w-full">
                  <div
                    role="tablist"
                    aria-label="Library sections"
                    className="inline-flex items-center gap-1 p-1 rounded-full border border-[#E2DDD0] dark:border-slate-800 bg-white/95 dark:bg-[#151A20] max-w-full overflow-x-auto desk-scroll"
                  >
                    {(
                      [
                        { id: "all", label: "All Books", count: countsByTab.all },
                        ...(countsByTab.reading > 0
                          ? [{ id: "reading" as const, label: "Reading", count: countsByTab.reading }]
                          : []),
                        ...(countsByTab.scanned > 0
                          ? [{ id: "scanned" as const, label: "Scanned", count: countsByTab.scanned }]
                          : []),
                        { id: "bookmarks", label: "Bookmarks", count: countsByTab.bookmarks },
                      ] as Array<{ id: LibraryFilterTab; label: string; count: number }>
                    ).map((tab) => {
                      const selected = filterLang === tab.id;
                      return (
                        <button
                          key={tab.id}
                          type="button"
                          role="tab"
                          aria-selected={selected}
                          onClick={() => setFilterLang(tab.id)}
                          className={`min-h-[36px] px-3 sm:px-3.5 rounded-full text-xs sm:text-sm font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
                            selected
                              ? "bg-[#E5F463] text-[#14171A] shadow-xs"
                              : "text-slate-600 dark:text-slate-300 hover:text-[#14171A] dark:hover:text-white"
                          }`}
                        >
                          <span>{tab.label}</span>
                          <span
                            className={`font-mono-tabular text-[11px] px-1.5 py-0.5 rounded-full ${
                              selected
                                ? "bg-[#14171A] text-white"
                                : "bg-[#F3EFE5] dark:bg-slate-800 text-slate-700 dark:text-slate-300"
                            }`}
                          >
                            {tab.count}
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  {searchQuery.trim() && (
                    <span className="text-xs text-slate-500 dark:text-slate-400 font-mono-tabular">
                      {filterLang === "bookmarks"
                        ? `${filteredBookmarks.length} matching`
                        : `${filteredBooks.length} matching`}
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {/* Search (mobile & tablet, also synced with header search) */}
                  <div className="relative flex-1 sm:flex-initial sm:w-64 md:hidden">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      ref={inlineSearchRef}
                      type="search"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder={
                        filterLang === "bookmarks"
                          ? "Find a bookmark or chapter..."
                          : "Find a book or page..."
                      }
                      className="w-full min-h-[42px] pl-10 pr-4 rounded-full border border-[#E2DDD0] dark:border-slate-800 bg-white/95 dark:bg-[#151A20] text-sm placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#14171A]/20 dark:focus:ring-[#E5F463]/40"
                    />
                  </div>

                  {/* Sort Dropdown */}
                  {filterLang !== "bookmarks" && (
                    <select
                      value={sortMode}
                      onChange={(e) =>
                        setSortMode(e.target.value as LibrarySortMode)
                      }
                      aria-label={t(settings.uiLanguage, "sortBy")}
                      className="min-h-[38px] px-3 rounded-full border border-[#E2DDD0] dark:border-slate-800 bg-white/95 dark:bg-[#151A20] text-xs font-medium text-slate-700 dark:text-slate-200"
                    >
                      <option value="recent">{t(settings.uiLanguage, "sortRecent")}</option>
                      <option value="title">{t(settings.uiLanguage, "sortTitle")}</option>
                      <option value="progress">{t(settings.uiLanguage, "sortProgress")}</option>
                      <option value="newest">{t(settings.uiLanguage, "sortNewest")}</option>
                    </select>
                  )}

                  {/* Grid / List View Switch */}
                  {filterLang !== "bookmarks" && (
                    <div
                      role="group"
                      aria-label="Library view mode"
                      className="flex items-center gap-0.5 p-1 rounded-full border border-[#E2DDD0] dark:border-slate-800 bg-white/95 dark:bg-[#151A20]"
                    >
                      <button
                        type="button"
                        onClick={() => setViewMode("grid")}
                        aria-label="Grid view"
                        title="Grid view"
                        className={`min-h-[34px] min-w-[36px] flex items-center justify-center rounded-full transition-colors ${
                          viewMode === "grid"
                            ? "bg-[#14171A] text-white dark:bg-[#E5F463] dark:text-[#14171A]"
                            : "text-slate-500 dark:text-slate-400 hover:text-[#14171A] dark:hover:text-white"
                        }`}
                      >
                        <LayoutGrid className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setViewMode("list")}
                        aria-label="List view"
                        title="List view"
                        className={`min-h-[34px] min-w-[36px] flex items-center justify-center rounded-full transition-colors ${
                          viewMode === "list"
                            ? "bg-[#14171A] text-white dark:bg-[#E5F463] dark:text-[#14171A]"
                            : "text-slate-500 dark:text-slate-400 hover:text-[#14171A] dark:hover:text-white"
                        }`}
                      >
                        <List className="w-4 h-4" />
                      </button>
                    </div>
                  )}
                </div>
              </div>

              {filterLang === "bookmarks" ? (
                filteredBookmarks.length === 0 ? (
                  <div className="rounded-3xl border border-dashed border-[#DDD6C7] dark:border-slate-800 bg-[#FCFBF7]/80 dark:bg-[#151A20]/70 py-14 px-6 text-center space-y-2.5">
                    <Bookmark className="w-8 h-8 mx-auto text-slate-400 dark:text-slate-500" />
                    <p className="text-sm font-semibold text-[#14171A] dark:text-slate-200">
                      {searchQuery.trim()
                        ? "No matching bookmarks found"
                        : "No saved bookmarks yet"}
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
                      {searchQuery.trim()
                        ? "Try another chapter title, book name, or clear your search filter."
                        : "Open any book and tap Bookmark in the reader toolbar to save favorite chapters or important pages here."}
                    </p>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                    {filteredBookmarks.map((bm) => {
                      const isRtlBook =
                        bm.book.primaryLanguage === "ur" ||
                        bm.book.primaryLanguage === "ar";
                      return (
                        <article
                          key={bm.key}
                          className="group relative flex flex-col justify-between rounded-2xl border border-[#E5E0D5] dark:border-slate-800 bg-white/95 dark:bg-[#151A20] hover:border-[#14171A]/35 dark:hover:border-[#E5F463]/45 transition-colors overflow-hidden"
                        >
                          <button
                            type="button"
                            onClick={() => onOpenBook(bm.book, bm.pageNumber)}
                            className="text-left p-4 flex-1 flex items-start gap-3.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600"
                          >
                            <div className="w-16 h-22 shrink-0 rounded-xl overflow-hidden border border-[#E5E0D5] dark:border-slate-700 bg-gradient-to-br from-[#F4EFE4] to-[#DCE8E2] dark:from-[#172121] dark:to-[#0F1418] flex items-center justify-center relative">
                              {bm.book.coverDataUrl ? (
                                <img
                                  src={bm.book.coverDataUrl}
                                  alt=""
                                  referrerPolicy="no-referrer"
                                  className="w-full h-full object-cover object-top"
                                />
                              ) : (
                                <Bookmark className="w-5 h-5 text-teal-800 dark:text-[#E5F463] fill-current" />
                              )}
                            </div>

                            <div className="min-w-0 flex-1 space-y-1.5">
                              <div className="flex items-center justify-between gap-2">
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#E5F463] text-[#14171A] text-[11px] font-semibold font-mono-tabular">
                                  <Bookmark className="w-3 h-3 fill-current" />
                                  Page {bm.pageNumber}
                                </span>
                                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                                  {detectBookScriptSummary(
                                    bm.book.rawText,
                                    bm.book.primaryLanguage
                                  )}
                                </span>
                              </div>

                              <h3
                                dir="auto"
                                className={`font-semibold text-base text-[#14171A] dark:text-slate-100 line-clamp-1 ${
                                  isRtlBook ? "font-arabic-naskh" : ""
                                }`}
                              >
                                {bm.label}
                              </h3>

                              <p
                                dir="auto"
                                className="text-xs font-medium text-slate-600 dark:text-slate-300 truncate"
                              >
                                {bm.book.title}
                              </p>

                              {bm.excerpt && (
                                <p
                                  dir="auto"
                                  className="text-xs text-slate-500 dark:text-slate-400 line-clamp-2 leading-relaxed"
                                >
                                  {bm.excerpt}
                                </p>
                              )}
                            </div>
                          </button>

                          <div className="px-4 pb-3 pt-2 flex items-center justify-between gap-2 border-t border-[#EFECE3] dark:border-slate-800/80">
                            <button
                              type="button"
                              onClick={() => onOpenBook(bm.book, bm.pageNumber)}
                              className="min-h-[36px] px-3.5 py-1.5 rounded-full text-xs font-semibold bg-[#14171A] hover:bg-[#262B30] text-white dark:bg-[#E5F463] dark:text-[#14171A] dark:hover:bg-[#EEF98A] transition-colors flex items-center gap-1.5"
                            >
                              <Play className="w-3 h-3 fill-current" />
                              <span>Open Page {bm.pageNumber}</span>
                            </button>

                            {onUpdateBook && (
                              <button
                                type="button"
                                onClick={() =>
                                  void handleRemoveBookmarkFromLibrary(
                                    bm.book,
                                    bm.pageNumber
                                  )
                                }
                                aria-label={`Remove bookmark for ${bm.label}`}
                                title="Remove bookmark"
                                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-full text-slate-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-[#F4F1E8] dark:hover:bg-slate-800 transition-colors"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            )}
                          </div>
                        </article>
                      );
                    })}
                  </div>
                )
              ) : filteredBooks.length === 0 ? (
                <div className="rounded-3xl border border-dashed border-[#DDD6C7] dark:border-slate-800 bg-[#FCFBF7]/80 dark:bg-[#151A20]/70 py-14 px-6 text-center space-y-2.5">
                  <BookOpen className="w-8 h-8 mx-auto text-slate-400 dark:text-slate-500" />
                  <p className="text-sm font-semibold text-[#14171A] dark:text-slate-200">
                    No documents found
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Open a PDF, DOCX, photo, or clear your search filter to view
                    your library.
                  </p>
                </div>
              ) : viewMode === "list" ? (
                /* Acrobat / WPS Detail Table View */
                <div className="rounded-2xl border border-[#E5E0D5] dark:border-slate-800 bg-[#FCFBF7] dark:bg-[#151A20] overflow-hidden shadow-[0_2px_12px_rgba(20,23,26,0.03)]">
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-sm">
                      <thead>
                        <tr className="border-b border-[#E5E0D5] dark:border-slate-800 bg-[#F3EFE5]/85 dark:bg-[#181F2A] text-xs font-semibold text-slate-600 dark:text-slate-400">
                          <th className="py-3 px-4">Document</th>
                          <th className="py-3 px-3">Script Detection</th>
                          <th className="py-3 px-3">Type</th>
                          <th className="py-3 px-3 text-right">Pages</th>
                          <th className="py-3 px-3 text-right">Progress</th>
                          <th className="py-3 px-4 text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#ECE7DC] dark:divide-slate-800/80">
                        {filteredBooks.map((book) => {
                          const isRtlTitle =
                            book.primaryLanguage === "ur" ||
                            book.primaryLanguage === "ar";
                          const progressPct = Math.round(
                            book.lastRead?.progressPct || 0
                          );
                          return (
                            <tr
                              key={book.id}
                              className="hover:bg-[#F5F1E8]/70 dark:hover:bg-slate-800/40 transition-colors"
                            >
                              <td className="py-2.5 px-4 max-w-xs sm:max-w-md">
                                <button
                                  type="button"
                                  onClick={() => onOpenBook(book)}
                                  className="flex items-center gap-3 text-left w-full group"
                                >
                                  <div className="w-8 h-10 shrink-0 rounded-lg overflow-hidden border border-[#E5E0D5] dark:border-slate-700 bg-[#EFEBE0] dark:bg-[#0D1117] flex items-center justify-center">
                                    {book.coverDataUrl ? (
                                      <img
                                        src={book.coverDataUrl}
                                        alt=""
                                        referrerPolicy="no-referrer"
                                        className="w-full h-full object-cover object-top"
                                      />
                                    ) : (
                                      <FileText className="w-4 h-4 text-slate-400" />
                                    )}
                                  </div>
                                  <span
                                    dir="auto"
                                    className={`font-medium text-[#14171A] dark:text-slate-100 group-hover:underline truncate ${
                                      isRtlTitle ? "font-arabic-naskh" : ""
                                    }`}
                                  >
                                    {book.title}
                                  </span>
                                </button>
                              </td>
                              <td className="py-2.5 px-3 text-xs text-slate-600 dark:text-slate-400 whitespace-nowrap">
                                {detectBookScriptSummary(
                                  book.rawText,
                                  book.primaryLanguage
                                )}
                              </td>
                              <td className="py-2.5 px-3 text-xs uppercase text-slate-500 dark:text-slate-400 whitespace-nowrap">
                                {book.sourceType}
                              </td>
                              <td className="py-2.5 px-3 text-xs text-right font-mono-tabular text-slate-600 dark:text-slate-300">
                                {book.pages.length}
                              </td>
                              <td className="py-2.5 px-3 text-xs text-right font-mono-tabular text-[#14171A] dark:text-[#E5F463] font-semibold">
                                {progressPct}%
                              </td>
                              <td className="py-2.5 px-4 text-right whitespace-nowrap">
                                <div className="inline-flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => onOpenBook(book)}
                                    className="min-h-[34px] px-3.5 rounded-full text-xs font-semibold bg-[#E5F463] hover:bg-[#D9EC45] text-[#14171A] transition-colors"
                                  >
                                    Listen
                                  </button>
                                  {confirmDeleteId === book.id ? (
                                    <>
                                      <button
                                        type="button"
                                        onClick={async () => {
                                          await onDeleteBook(book.id);
                                          setConfirmDeleteId(null);
                                        }}
                                        className="min-h-[32px] px-2.5 rounded-full bg-red-600 text-white text-xs font-medium"
                                      >
                                        Confirm
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => setConfirmDeleteId(null)}
                                        className="min-h-[32px] px-2.5 rounded-full text-xs text-slate-500 hover:bg-[#EFEBE0] dark:hover:bg-slate-800"
                                      >
                                        Cancel
                                      </button>
                                    </>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() => setConfirmDeleteId(book.id)}
                                      aria-label={`Delete ${book.title}`}
                                      className="min-h-[34px] min-w-[34px] inline-flex items-center justify-center rounded-full text-slate-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-[#EFEBE0] dark:hover:bg-slate-800"
                                    >
                                      <Trash2 className="w-4 h-4" />
                                    </button>
                                  )}
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : (
                /* Document Grid View */
                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                  {filteredBooks.map((book) => {
                    const hasRtlTitle = /[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/.test(
                      book.title
                    );
                    const progressPct = Math.round(
                      book.lastRead?.progressPct || 0
                    );
                    const cleanSnippet = cleanPdfExtractedText(book.rawText || "")
                      .slice(0, 120)
                      .replace(/\s+/g, " ")
                      .trim();
                    const isScanningPending = book.pages.some(
                      (p) =>
                        p.ocrStatus === "pending" || p.ocrStatus === "processing"
                    );
                    const snippet =
                      cleanSnippet ||
                      (isScanningPending
                        ? "Scanning clean pages with OCR..."
                        : "");

                    return (
                      <article
                        key={book.id}
                        className="group relative flex flex-col justify-between rounded-2xl border border-[#E5E0D5] dark:border-slate-800 bg-white/95 dark:bg-[#151A20] hover:border-[#14171A]/35 dark:hover:border-[#E5F463]/45 transition-colors overflow-hidden"
                      >
                        <button
                          type="button"
                          onClick={() => onOpenBook(book)}
                          className="text-left p-4 flex-1 flex items-start gap-3.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600"
                        >
                          {/* Authentic Page Sheet Thumbnail */}
                          <div className="w-18 h-24 shrink-0 rounded-xl overflow-hidden border border-[#E5E0D5] dark:border-slate-700 bg-gradient-to-br from-[#F4EFE4] to-[#DCE8E2] dark:from-[#172121] dark:to-[#0F1418] flex items-center justify-center relative">
                            {book.coverDataUrl ? (
                              <img
                                src={book.coverDataUrl}
                                alt=""
                                referrerPolicy="no-referrer"
                                className="w-full h-full object-cover object-top"
                              />
                            ) : (
                              <div className="flex flex-col items-center justify-center gap-1 px-1">
                                <span
                                  className={`text-sm font-semibold text-teal-800 dark:text-[#E5F463] ${
                                    hasRtlTitle
                                      ? "font-arabic-naskh"
                                      : "font-prose-en"
                                  }`}
                                >
                                  {book.primaryLanguage === "ur"
                                    ? "اردو"
                                    : book.primaryLanguage === "ar"
                                      ? "عربي"
                                      : "Aa"}
                                </span>
                                <span className="w-5 h-0.5 rounded-full bg-amber-500/80" />
                              </div>
                            )}
                          </div>

                          <div className="min-w-0 flex-1 space-y-1.5">
                            <h3
                              dir="auto"
                              className={`font-semibold text-base text-[#14171A] dark:text-slate-100 line-clamp-2 ${
                                hasRtlTitle ? "font-arabic-naskh" : ""
                              }`}
                            >
                              {book.title}
                            </h3>

                            <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
                              <span>
                                {detectBookScriptSummary(
                                  book.rawText,
                                  book.primaryLanguage
                                )}
                              </span>
                              <span aria-hidden="true">·</span>
                              <span className="uppercase">{book.sourceType}</span>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono-tabular">
                                {book.pages.length}{" "}
                                {book.pages.length === 1 ? "page" : "pages"}
                              </span>
                              {progressPct > 0 && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span className="font-mono-tabular text-teal-700 dark:text-[#E5F463] font-medium">
                                    {progressPct}% · p.{(book.lastRead?.pageIndex || 0) + 1}
                                  </span>
                                </>
                              )}
                              {book.lastRead?.updatedAt && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span>
                                    {new Date(book.lastRead.updatedAt).toLocaleDateString()}
                                  </span>
                                </>
                              )}
                            </div>

                            {snippet && (
                              <p
                                dir="auto"
                                className="text-xs text-slate-600 dark:text-slate-400 line-clamp-2 pt-0.5 leading-relaxed"
                              >
                                {snippet}
                              </p>
                            )}
                          </div>
                        </button>

                        <div className="px-4 pb-3 pt-2 flex items-center justify-between gap-2 border-t border-[#EFECE3] dark:border-slate-800/80">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <button
                              type="button"
                              onClick={() => onOpenBook(book)}
                              className="min-h-[36px] px-3.5 py-1.5 rounded-full text-xs font-semibold bg-[#F4F1E8] hover:bg-[#E5F463] text-[#14171A] dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-[#E5F463] dark:hover:text-[#14171A] transition-colors whitespace-nowrap"
                            >
                              {progressPct > 0 ? "Continue" : "Open Book"}
                            </button>
                          </div>

                          {confirmDeleteId === book.id ? (
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                onClick={async () => {
                                  await onDeleteBook(book.id);
                                  setConfirmDeleteId(null);
                                }}
                                className="min-h-[34px] px-2.5 rounded-full bg-red-600 text-white text-xs font-medium"
                              >
                                Confirm
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(null)}
                                className="min-h-[34px] px-2.5 rounded-full text-xs text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(book.id)}
                              aria-label={`Delete ${book.title}`}
                              className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-full text-slate-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-[#F4F1E8] dark:hover:bg-slate-800 transition-colors"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </div>

                        <div className="h-1 w-full bg-[#EFECE3] dark:bg-slate-800">
                          <div
                            className="h-full bg-[#14171A] dark:bg-[#E5F463] transition-all"
                            style={{ width: `${progressPct}%` }}
                          />
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </section>

            {/* International Standards & Author Attribution Footer */}
            <footer className="pt-4 border-t border-slate-200/80 dark:border-slate-800/80 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-slate-500 dark:text-slate-400">
              <div className="flex items-center gap-2 flex-wrap">
                <BrandMark size={18} className="rounded-sm" />
                <span className="font-semibold text-slate-700 dark:text-slate-300">
                  KitabSuno
                </span>
                <span aria-hidden="true">·</span>
                <span>Created by Ali Hamza</span>
                <span aria-hidden="true">·</span>
                <span>WCAG 2.2 AA &amp; Local-First Privacy</span>
              </div>
              <div className="flex flex-wrap items-center gap-4">
                <button
                  type="button"
                  onClick={() => setComplianceTab("privacy")}
                  className="hover:text-slate-900 dark:hover:text-white underline-offset-4 hover:underline"
                >
                  Privacy &amp; Data Rights
                </button>
                <button
                  type="button"
                  onClick={() => setComplianceTab("accessibility")}
                  className="hover:text-slate-900 dark:hover:text-white underline-offset-4 hover:underline"
                >
                  Accessibility &amp; Shortcuts
                </button>
                <button
                  type="button"
                  onClick={() => setComplianceTab("licenses")}
                  className="hover:text-slate-900 dark:hover:text-white underline-offset-4 hover:underline"
                >
                  Open-Source Licenses
                </button>
              </div>
            </footer>
          </div>
        </main>

      {/* Paste / Write Text Modal */}
      {showPasteModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Paste or write text"
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-xs pt-[max(0.75rem,env(safe-area-inset-top,0px))] p-0 sm:p-4"
        >
          <form
            onSubmit={handlePasteSubmit}
            className="w-full sm:max-w-xl bg-white dark:bg-[#141922] rounded-t-2xl sm:rounded-xl border border-slate-200 dark:border-slate-800 p-5 sm:p-6 pb-[calc(1.25rem+env(safe-area-inset-bottom,0px))] sm:pb-6 space-y-4 max-h-[calc(100dvh-env(safe-area-inset-top,0px)-env(safe-area-inset-bottom,0px)-1.5rem)] flex flex-col"
          >
            <div className="w-10 h-1.5 bg-slate-300 dark:bg-slate-700 rounded-full mx-auto sm:hidden" />
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-semibold">Add Text to Library</h2>
              <button
                type="button"
                onClick={() => setShowPasteModal(false)}
                aria-label="Close modal"
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3 overflow-y-auto">
              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Title
                </label>
                <input
                  type="text"
                  dir="auto"
                  value={pasteTitle}
                  onChange={(e) => setPasteTitle(e.target.value)}
                  placeholder="Book or article title"
                  className="w-full min-h-[42px] px-3.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0D1117] text-sm focus:outline-none focus:ring-2 focus:ring-teal-600/40"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Text (Urdu, Arabic, English, or mixed)
                </label>
                <textarea
                  dir="auto"
                  required
                  rows={8}
                  value={pasteBody}
                  onChange={(e) => setPasteBody(e.target.value)}
                  placeholder="Paste Urdu, Arabic, or English text here..."
                  className="w-full p-3.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0D1117] text-sm leading-relaxed focus:outline-none focus:ring-2 focus:ring-teal-600/40"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowPasteModal(false)}
                className="min-h-[42px] px-4 rounded-lg text-sm font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="min-h-[42px] px-5 rounded-lg bg-teal-700 hover:bg-teal-800 dark:bg-teal-500 dark:text-slate-950 text-white text-sm font-semibold"
              >
                Save & Read
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Voice Diagnostic Fullscreen Modal */}
      {showDiagnosticModal && (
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
            onBack={() => setShowDiagnosticModal(false)}
            onOpenDeviceSetup={() => {
              setShowDiagnosticModal(false);
              onOpenDeviceSetup("voices");
            }}
          />
        </div>
      )}

      {/* Pronunciation Dictionary & Local Fixes Modal */}
      <SelfLearningPanel
        isOpen={showLearningModal}
        onClose={() => setShowLearningModal(false)}
        onRulesChanged={() => {}}
      />

      {/* iOS Add to Home Screen Guide */}
      {showIOSInstallModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Install KitabSuno on iOS"
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-xs pt-[max(0.75rem,env(safe-area-inset-top,0px))] sm:p-4"
          onClick={() => setShowIOSInstallModal(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-md bg-white dark:bg-[#141922] rounded-t-2xl sm:rounded-xl border border-slate-200 dark:border-slate-800 p-5 sm:p-6 pb-[calc(1.25rem+env(safe-area-inset-bottom,0px))] sm:pb-6 space-y-4"
          >
            <div className="w-10 h-1.5 bg-slate-300 dark:bg-slate-700 rounded-full mx-auto sm:hidden" />
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold">
                Install KitabSuno on iPhone / iPad
              </h2>
              <button
                type="button"
                onClick={() => setShowIOSInstallModal(false)}
                aria-label="Close guide"
                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <ol className="space-y-2.5 text-sm text-slate-600 dark:text-slate-300">
              <li className="flex items-center gap-2.5">
                <span className="w-6 h-6 rounded-md bg-teal-50 dark:bg-teal-950/50 text-teal-700 dark:text-teal-400 font-semibold text-xs flex items-center justify-center shrink-0">
                  1
                </span>
                <span className="flex items-center gap-1.5 flex-wrap">
                  Tap the <Share className="w-4 h-4 inline text-teal-700 dark:text-teal-400" />{" "}
                  <strong>Share</strong> button in Safari.
                </span>
              </li>
              <li className="flex items-center gap-2.5">
                <span className="w-6 h-6 rounded-md bg-teal-50 dark:bg-teal-950/50 text-teal-700 dark:text-teal-400 font-semibold text-xs flex items-center justify-center shrink-0">
                  2
                </span>
                <span>
                  Choose <strong>Add to Home Screen</strong> to install the full-screen
                  mobile app.
                </span>
              </li>
            </ol>
          </div>
        </div>
      )}
      {/* Floating Dark Pill Dock on Mobile/Tablet (Bookworm-inspired) */}
      <nav
        aria-label="Quick workspace dock"
        className="lg:hidden fixed bottom-[max(0.75rem,calc(env(safe-area-inset-bottom,0px)+0.5rem))] left-1/2 -translate-x-1/2 z-30 max-w-[calc(100vw-1.5rem)] flex items-center gap-1.5 px-2.5 py-1.5 rounded-full bg-[#22211E]/95 dark:bg-[#1A2026]/95 backdrop-blur-md text-white shadow-[0_12px_32px_rgba(20,23,26,0.28)] border border-white/10"
      >
        <button
          type="button"
          onClick={() => {
            setFilterLang("all");
            window.scrollTo({ top: 0, behavior: "smooth" });
          }}
          aria-label="Library"
          className={`min-h-[42px] px-3.5 rounded-full flex items-center gap-1.5 text-xs font-semibold transition-colors ${
            filterLang !== "bookmarks"
              ? "bg-[#E5F463] text-[#14171A]"
              : "text-white/80 hover:text-white"
          }`}
        >
          <BookOpen className="w-4 h-4" />
          <span>Library</span>
        </button>

        <button
          type="button"
          onClick={focusLibrarySearch}
          aria-label="Search books"
          className="min-h-[42px] min-w-[42px] rounded-full flex items-center justify-center text-white/80 hover:text-white hover:bg-white/10 transition-colors"
        >
          <Search className="w-4 h-4" />
        </button>

        <button
          type="button"
          onClick={() => setFilterLang("bookmarks")}
          aria-label="Bookmarks"
          className={`min-h-[42px] px-3.5 rounded-full flex items-center gap-1.5 text-xs font-semibold transition-colors ${
            filterLang === "bookmarks"
              ? "bg-[#E5F463] text-[#14171A]"
              : "text-white/80 hover:text-white"
          }`}
        >
          <Bookmark className="w-4 h-4" />
          {countsByTab.bookmarks > 0 && (
            <span className="font-mono-tabular">{countsByTab.bookmarks}</span>
          )}
        </button>

        <button
          type="button"
          onClick={() => setShowTimerModal(true)}
          aria-label="Reading timer"
          className="min-h-[42px] px-3 rounded-full flex items-center gap-1.5 text-xs font-semibold text-white/85 hover:text-white hover:bg-white/10 transition-colors"
        >
          <Timer className="w-4 h-4 text-[#E5F463]" />
          <span className="font-mono-tabular">
            {formatMinutesLabel(readingStats.todaySeconds)}
          </span>
        </button>
      </nav>

      {/* Reading Timer & Daily Goal Modal */}
      {showTimerModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Reading timer and daily goal"
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-xs pt-[max(0.75rem,env(safe-area-inset-top,0px))] sm:p-4"
          onClick={() => setShowTimerModal(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-md bg-[#FCFBF7] dark:bg-[#151A20] rounded-t-3xl sm:rounded-2xl border border-[#E5E0D5] dark:border-slate-800 p-5 sm:p-6 pb-[calc(1.25rem+env(safe-area-inset-bottom,0px))] sm:pb-6 max-h-[calc(100dvh-env(safe-area-inset-top,0px)-env(safe-area-inset-bottom,0px)-1.5rem)] overflow-y-auto space-y-5"
          >
            <div className="w-10 h-1.5 bg-[#D9D2C4] dark:bg-slate-700 rounded-full mx-auto sm:hidden" />

            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <div className="w-10 h-10 rounded-full bg-[#E5F463] text-[#14171A] flex items-center justify-center shrink-0">
                  <Timer className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-base font-bold text-[#14171A] dark:text-white">
                    Reading Timer &amp; Daily Goal
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Tracks active reading &amp; listening time automatically.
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

            {/* Today's Progress & Streak */}
            <div className="rounded-2xl border border-[#E5E0D5] dark:border-slate-800 bg-white dark:bg-[#10151D] p-4 space-y-3">
              <div className="flex items-end justify-between gap-2">
                <div>
                  <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
                    Today&apos;s Reading
                  </div>
                  <div className="text-2xl font-bold font-mono-tabular text-[#14171A] dark:text-white">
                    {formatMinutesLabel(readingStats.todaySeconds)}{" "}
                    <span className="text-sm font-normal text-slate-500 dark:text-slate-400">
                      / {readingStats.dailyGoalMinutes}m goal
                    </span>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#F3EFE5] dark:bg-slate-800 text-xs font-semibold text-[#14171A] dark:text-[#E5F463]">
                  <Flame className="w-3.5 h-3.5 text-amber-600 dark:text-[#E5F463]" />
                  <span>{readingStats.streakDays}d streak</span>
                </div>
              </div>

              <div className="h-2.5 w-full rounded-full bg-[#EFEBE0] dark:bg-slate-800 overflow-hidden">
                <div
                  className="h-full rounded-full bg-[#14171A] dark:bg-[#E5F463] transition-all"
                  style={{
                    width: `${Math.min(
                      100,
                      Math.round(
                        (readingStats.todaySeconds /
                          Math.max(1, readingStats.dailyGoalMinutes * 60)) *
                          100
                      )
                    )}%`,
                  }}
                />
              </div>

              <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                <span>
                  Lifetime total: {formatMinutesLabel(readingStats.totalSeconds)}
                </span>
                <span className="font-mono-tabular font-medium">
                  {Math.min(
                    100,
                    Math.round(
                      (readingStats.todaySeconds /
                        Math.max(1, readingStats.dailyGoalMinutes * 60)) *
                        100
                    )
                  )}
                  % of daily goal
                </span>
              </div>
            </div>

            {/* Daily Goal Presets */}
            <div className="space-y-2">
              <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                Daily Reading Goal
              </div>
              <div className="grid grid-cols-5 gap-2">
                {[15, 30, 45, 60, 90].map((mins) => {
                  const active = readingStats.dailyGoalMinutes === mins;
                  return (
                    <button
                      key={mins}
                      type="button"
                      onClick={() =>
                        setReadingStats(setDailyReadingGoal(mins))
                      }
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
            </div>

            {(resumeBook || books[0]) && (
              <div className="pt-2 border-t border-[#ECE7DC] dark:border-slate-800 flex items-center justify-between gap-3">
                <span className="text-xs text-slate-500 dark:text-slate-400 truncate">
                  Countdown sleep/focus timer available inside Reader.
                </span>
                <button
                  type="button"
                  onClick={() => {
                    const target = resumeBook || books[0];
                    setShowTimerModal(false);
                    if (target) onOpenBook(target);
                  }}
                  className="min-h-[40px] px-4 rounded-full bg-[#14171A] hover:bg-[#262B30] dark:bg-[#E5F463] dark:text-[#14171A] text-white text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
                >
                  <Play className="w-3.5 h-3.5 fill-current" />
                  <span>Start Reading</span>
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Offline Privacy & OSS Licenses Modal */}
      <ComplianceCenterModal
        isOpen={Boolean(complianceTab)}
        initialTab={complianceTab || "privacy"}
        settings={settings}
        onUpdateSettings={(next) =>
          onUpdateSettings({ ...settings, ...next })
        }
        onAllDataErased={onEraseAllData}
        onClose={() => setComplianceTab(null)}
      />
    </div>
  );
};
