import React, { useMemo, useRef, useState } from "react";
import {
  ArrowUpRight,
  BookOpen,
  Bookmark,
  Brain,
  Camera,
  Download,
  FileText,
  FolderOpen,
  LayoutGrid,
  List,
  Moon,
  Play,
  Plus,
  Search,
  Share,
  ShieldCheck,
  Smartphone,
  Stethoscope,
  Sun,
  Trash2,
  Upload,
  WifiOff,
  X,
} from "lucide-react";
import type { Book, LanguageCode, PageBookmark, ReaderSettings } from "../types/book";
import type { ExtractionProgress } from "../lib/documentExtractor";
import { formatLanguageLabel } from "../lib/textProcessor";
import { useOnlineStatus, usePWAInstall } from "../lib/usePwa";
import { VoiceDiagnosticView } from "./VoiceDiagnosticView";
import { SelfLearningPanel } from "./SelfLearningPanel";
import {
  ComplianceCenterModal,
  type ComplianceTab,
} from "./ComplianceCenterModal";
import { BrandMark } from "./BrandMark";

interface LibraryViewProps {
  books: Book[];
  settings: ReaderSettings;
  onUpdateSettings: (next: ReaderSettings) => void;
  theme: "light" | "dark";
  onToggleTheme: () => void;
  onOpenBook: (book: Book, pageNumber?: number) => void;
  onUploadFile: (file: File) => Promise<void>;
  onCreateTextBook: (title: string, text: string) => Promise<void>;
  onDeleteBook: (bookId: string) => Promise<void>;
  onUpdateBook?: (updatedBook: Book) => Promise<void>;
  onEraseAllData: () => Promise<void>;
  onOpenDeviceSetup: (focus?: "permissions" | "voices") => void;
  setupAttentionCount?: number;
  extractionProgress: ExtractionProgress | null;
  uploadError: string | null;
  onClearError: () => void;
}

type LibraryFilterTab = "all" | LanguageCode | "bookmarks";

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
  onEraseAllData,
  onOpenDeviceSetup,
  setupAttentionCount = 0,
  extractionProgress,
  uploadError,
  onClearError,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);

  const [filterLang, setFilterLang] = useState<LibraryFilterTab>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [viewMode, setViewMode] = useState<"grid" | "list">("grid");
  const [isDragging, setIsDragging] = useState(false);
  const [showPasteModal, setShowPasteModal] = useState(false);
  const [showDiagnosticModal, setShowDiagnosticModal] = useState(false);
  const [showLearningModal, setShowLearningModal] = useState(false);
  const [complianceTab, setComplianceTab] = useState<ComplianceTab | null>(
    null
  );
  const [showIOSInstallModal, setShowIOSInstallModal] = useState(false);
  const [pasteTitle, setPasteTitle] = useState("");
  const [pasteBody, setPasteBody] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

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

  const countsByLang = useMemo(() => {
    return {
      all: books.length,
      ur: books.filter((b) => b.primaryLanguage === "ur").length,
      ar: books.filter((b) => b.primaryLanguage === "ar").length,
      en: books.filter((b) => b.primaryLanguage === "en").length,
      bookmarks: allBookmarks.length,
    };
  }, [books, allBookmarks.length]);

  const filteredBooks = useMemo(() => {
    return books.filter((b) => {
      if (
        filterLang !== "all" &&
        filterLang !== "bookmarks" &&
        b.primaryLanguage !== filterLang
      ) {
        return false;
      }
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        return (
          b.title.toLowerCase().includes(q) ||
          b.rawText.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [books, filterLang, searchQuery]);

  const resumeBook = useMemo(() => {
    const withProgress = books.filter(
      (b) => (b.lastRead?.progressPct || 0) > 0 && (b.lastRead?.progressPct || 0) < 100
    );
    if (withProgress.length === 0) return null;
    return [...withProgress].sort(
      (a, b) => (b.lastRead?.updatedAt || 0) - (a.lastRead?.updatedAt || 0)
    )[0];
  }, [books]);

  return (
    <div className="min-h-screen flex flex-col app-ambient-canvas text-[#14171A] dark:text-slate-100">
      {/* 3-Zone Top Bar */}
      <header className="sticky top-0 z-30 h-14 border-b border-[#E5E0D5]/90 dark:border-slate-800 bg-[#FAF8F2]/90 dark:bg-[#13171C]/90 backdrop-blur-md">
        <div className="h-full px-4 sm:px-6 flex items-center justify-between gap-8">
          <div className="flex items-center gap-2.5 whitespace-nowrap shrink-0">
            <BrandMark size={30} className="shadow-xs rounded-lg" />
            <span className="text-lg font-bold tracking-tight text-[#14171A] dark:text-white">
              KitabSuno
            </span>
          </div>

          <nav
            aria-label="Document categories"
            className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600 dark:text-slate-400"
          >
            {(
              [
                { id: "all", label: "All Books" },
                { id: "ur", label: "Urdu" },
                { id: "ar", label: "Arabic" },
                { id: "en", label: "English" },
                {
                  id: "bookmarks",
                  label:
                    countsByLang.bookmarks > 0
                      ? `Bookmarks (${countsByLang.bookmarks})`
                      : "Bookmarks",
                },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setFilterLang(item.id)}
                className={`py-1.5 whitespace-nowrap shrink-0 transition-colors border-b-2 ${
                  filterLang === item.id
                    ? "text-[#14171A] dark:text-[#E5F463] border-[#14171A] dark:border-[#E5F463] font-semibold"
                    : "border-transparent hover:text-[#14171A] dark:hover:text-white"
                }`}
              >
                {item.label}
              </button>
            ))}
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            {canShowInstall && (
              <button
                type="button"
                onClick={handleInstallClick}
                className="lg:hidden min-h-[38px] px-3.5 py-1.5 rounded-full border border-[#DDD7C8] dark:border-slate-700 bg-white/90 dark:bg-[#1B2128] text-[#14171A] dark:text-slate-100 text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
              >
                <Download className="w-3.5 h-3.5 text-teal-700 dark:text-[#E5F463]" />
                <span>Install App</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={Boolean(extractionProgress)}
              className="min-h-[38px] px-4 py-2 rounded-full bg-[#14171A] hover:bg-[#262B30] dark:bg-[#E5F463] dark:hover:bg-[#EEF98A] text-white dark:text-[#14171A] text-xs sm:text-sm font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors disabled:opacity-60"
            >
              <Plus className="w-4 h-4" />
              <span>Add Book</span>
            </button>
          </div>
        </div>
      </header>

      {!isOnline && (
        <div
          role="status"
          className="bg-[#14171A] text-slate-100 dark:bg-slate-900 border-b border-slate-800 px-4 sm:px-6 py-2 text-xs flex items-center justify-center gap-2 text-center"
        >
          <WifiOff className="w-3.5 h-3.5 text-[#E5F463] shrink-0" />
          <span>
            Offline Mode active — your saved books, digital PDFs, cached voices,
            and local device voices continue working offline.
          </span>
        </div>
      )}

      <div className="flex-1 flex min-h-0">
        {/* Left Workspace Rail */}
        <aside className="hidden lg:flex w-60 shrink-0 flex-col justify-between border-r border-[#E5E0D5] dark:border-slate-800 bg-[#FAF7F0]/85 dark:bg-[#13171C] p-4">
          <div className="space-y-6">
            <div className="space-y-1.5">
              <div className="px-2.5 text-xs font-semibold text-slate-500 dark:text-slate-400">
                Quick Actions
              </div>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={Boolean(extractionProgress)}
                className="w-full min-h-[40px] px-2.5 py-2 rounded-lg text-sm font-medium text-slate-800 dark:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800 flex items-center gap-2.5 transition-colors disabled:opacity-50"
              >
                <FolderOpen className="w-4 h-4 text-teal-700 dark:text-teal-400 shrink-0" />
                <span className="truncate">Open PDF / DOCX</span>
              </button>
              <button
                type="button"
                onClick={() => cameraInputRef.current?.click()}
                disabled={Boolean(extractionProgress)}
                className="w-full min-h-[40px] px-2.5 py-2 rounded-lg text-sm font-medium text-slate-800 dark:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800 flex items-center gap-2.5 transition-colors disabled:opacity-50"
              >
                <Camera className="w-4 h-4 text-slate-600 dark:text-slate-400 shrink-0" />
                <span className="truncate">Scan Book Page</span>
              </button>
              <button
                type="button"
                onClick={() => setShowPasteModal(true)}
                disabled={Boolean(extractionProgress)}
                className="w-full min-h-[40px] px-2.5 py-2 rounded-lg text-sm font-medium text-slate-800 dark:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800 flex items-center gap-2.5 transition-colors disabled:opacity-50"
              >
                <FileText className="w-4 h-4 text-slate-600 dark:text-slate-400 shrink-0" />
                <span className="truncate">New Text Document</span>
              </button>
            </div>

            <div className="space-y-1">
              <div className="px-2.5 pb-1 text-xs font-semibold text-slate-500 dark:text-slate-400">
                Library Shelves
              </div>
              {(
                [
                  { id: "all", label: "All Documents", count: countsByLang.all },
                  { id: "ur", label: "Urdu Books", count: countsByLang.ur },
                  { id: "ar", label: "Arabic Books", count: countsByLang.ar },
                  { id: "en", label: "English Books", count: countsByLang.en },
                  { id: "bookmarks", label: "Bookmarks", count: countsByLang.bookmarks },
                ] as const
              ).map((shelf) => {
                const active = filterLang === shelf.id;
                return (
                  <button
                    key={shelf.id}
                    type="button"
                    onClick={() => setFilterLang(shelf.id)}
                    className={`w-full min-h-[38px] px-3 py-1.5 rounded-xl text-sm flex items-center justify-between transition-colors ${
                      active
                        ? "bg-[#E5F463] text-[#14171A] font-semibold"
                        : "text-slate-700 dark:text-slate-300 hover:bg-[#EFECE3] dark:hover:bg-slate-800/70"
                    }`}
                  >
                    <span className="truncate">{shelf.label}</span>
                    <span
                      className={`font-mono-tabular text-xs ${
                        active
                          ? "text-[#14171A]/80"
                          : "text-slate-500 dark:text-slate-400"
                      }`}
                    >
                      {shelf.count}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-1">
            {canShowInstall && (
              <button
                type="button"
                onClick={handleInstallClick}
                className="w-full min-h-[40px] px-2.5 py-2 rounded-lg text-sm font-semibold text-teal-800 dark:text-teal-300 bg-teal-50 dark:bg-teal-950/40 hover:bg-teal-100/80 dark:hover:bg-teal-950/70 flex items-center gap-2.5 transition-colors"
              >
                <Download className="w-4 h-4 shrink-0" />
                <span className="truncate">Install Mobile App</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowLearningModal(true)}
              className="w-full min-h-[40px] px-2.5 py-2 rounded-lg text-sm font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-800 flex items-center gap-2.5 transition-colors"
            >
              <Brain className="w-4 h-4 text-teal-700 dark:text-teal-400 shrink-0" />
              <span className="truncate">Self-Learning AI</span>
            </button>
            <button
              type="button"
              onClick={() => setShowDiagnosticModal(true)}
              className="w-full min-h-[40px] px-2.5 py-2 rounded-lg text-sm font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-800 flex items-center gap-2.5 transition-colors"
            >
              <Stethoscope className="w-4 h-4 text-teal-700 dark:text-teal-400 shrink-0" />
              <span className="truncate">Voice Diagnostic</span>
            </button>
            <button
              type="button"
              onClick={() => onOpenDeviceSetup("permissions")}
              className="w-full min-h-[40px] px-2.5 py-2 rounded-lg text-sm font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-800 flex items-center justify-between gap-2 transition-colors"
            >
              <span className="flex items-center gap-2.5 min-w-0">
                <Smartphone className="w-4 h-4 text-teal-700 dark:text-teal-400 shrink-0" />
                <span className="truncate">Setup &amp; Voices</span>
              </span>
              {setupAttentionCount > 0 && (
                <span className="font-mono-tabular text-xs font-semibold text-amber-700 dark:text-amber-400 shrink-0">
                  {setupAttentionCount}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setComplianceTab("privacy")}
              className="w-full min-h-[40px] px-2.5 py-2 rounded-lg text-sm font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-800 flex items-center gap-2.5 transition-colors"
            >
              <ShieldCheck className="w-4 h-4 text-teal-700 dark:text-teal-400 shrink-0" />
              <span className="truncate">Standards &amp; Privacy</span>
            </button>
            <button
              type="button"
              onClick={onToggleTheme}
              className="w-full min-h-[40px] px-2.5 py-2 rounded-lg text-sm font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-800 flex items-center gap-2.5 transition-colors"
            >
              {theme === "dark" ? (
                <Sun className="w-4 h-4 text-amber-400 shrink-0" />
              ) : (
                <Moon className="w-4 h-4 text-slate-600 shrink-0" />
              )}
              <span className="truncate">
                {theme === "dark" ? "Light Workspace" : "Dark Workspace"}
              </span>
            </button>
          </div>
        </aside>

        {/* Main Workspace Canvas */}
        <main id="main-content" className="flex-1 min-w-0 px-4 sm:px-6 lg:px-8 py-6">
          <div className="max-w-5xl mx-auto space-y-6">
            {/* Humanized Listen & Learn Import Card */}
            <section
              aria-label="Open or import document"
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
              className={`rounded-3xl border transition-colors p-5 sm:p-7 ${
                isDragging
                  ? "border-[#14171A] bg-[#E5F463]/20 dark:border-[#E5F463] dark:bg-[#19231E]"
                  : "border-[#E5E0D5] dark:border-slate-800 bg-white/90 dark:bg-[#151A20]"
              }`}
            >
              <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-6">
                <div className="space-y-4 max-w-2xl">
                  <div className="space-y-1.5">
                    <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-balance text-[#14171A] dark:text-white">
                      Listen &amp; Learn
                    </h1>
                    <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                      Open any PDF, Word file, or scanned page in Urdu
                      Nastaliq, Arabic, or English and listen along word by
                      word.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2.5">
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      disabled={Boolean(extractionProgress)}
                      className="min-h-[44px] px-5 py-2 rounded-full bg-[#14171A] hover:bg-[#262B30] dark:bg-[#E5F463] dark:hover:bg-[#EEF98A] text-white dark:text-[#14171A] text-xs sm:text-sm font-semibold flex items-center gap-2 whitespace-nowrap transition-colors disabled:opacity-50"
                    >
                      <Upload className="w-4 h-4" />
                      <span>Upload PDF / Word</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => cameraInputRef.current?.click()}
                      disabled={Boolean(extractionProgress)}
                      className="min-h-[44px] px-4 py-2 rounded-full border border-[#DED8CA] dark:border-slate-700 bg-[#F6F3EC] dark:bg-[#1C2229] hover:bg-[#ECE7DA] dark:hover:bg-slate-800 text-xs sm:text-sm font-medium flex items-center gap-2 whitespace-nowrap transition-colors disabled:opacity-50"
                    >
                      <Camera className="w-4 h-4" />
                      <span>Scan Page</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setShowPasteModal(true)}
                      disabled={Boolean(extractionProgress)}
                      className="min-h-[44px] px-4 py-2 rounded-full border border-[#DED8CA] dark:border-slate-700 bg-[#F6F3EC] dark:bg-[#1C2229] hover:bg-[#ECE7DA] dark:hover:bg-slate-800 text-xs sm:text-sm font-medium flex items-center gap-2 whitespace-nowrap transition-colors disabled:opacity-50"
                    >
                      <FileText className="w-4 h-4" />
                      <span>Paste Text</span>
                    </button>
                  </div>
                </div>

                <div className="hidden lg:block w-64 xl:w-72 aspect-[16/10] shrink-0 rounded-2xl overflow-hidden border border-[#E5E0D5] dark:border-slate-800 bg-gradient-to-br from-[#148073] to-[#0B2E2B] relative">
                  <div className="absolute inset-0 flex items-center justify-center">
                    <BrandMark size={44} className="opacity-30" />
                  </div>
                  <img
                    src="/src/assets/images/kitabsuno_brand_banner_1795338249939.jpg"
                    alt="KitabSuno editorial reading desk with open book and warm acoustic light"
                    referrerPolicy="no-referrer"
                    className="relative z-10 w-full h-full object-cover"
                    onError={(e) => {
                      e.currentTarget.style.display = "none";
                    }}
                  />
                </div>
              </div>

              <input
                ref={fileInputRef}
                type="file"
                accept=".pdf,.docx,.txt,image/*"
                className="hidden"
                onChange={(e) => {
                  handleFiles(e.target.files);
                  e.target.value = "";
                }}
              />
              <input
                ref={cameraInputRef}
                type="file"
                accept="image/*"
                capture="environment"
                className="hidden"
                onChange={(e) => {
                  handleFiles(e.target.files);
                  e.target.value = "";
                }}
              />

              {extractionProgress && (
                <div className="mt-5 pt-4 border-t border-slate-200 dark:border-slate-800 space-y-2">
                  <div className="flex items-center justify-between text-xs sm:text-sm font-medium">
                    <span>{extractionProgress.stage}</span>
                    <span className="font-mono-tabular text-slate-600 dark:text-slate-400">
                      {extractionProgress.currentPage}/{extractionProgress.totalPages}
                    </span>
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                    <div
                      className="h-full bg-teal-600 dark:bg-teal-400 transition-all duration-300"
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
                  role="alert"
                  className="mt-4 p-3 rounded-lg border border-red-300 dark:border-red-900/70 bg-red-50 dark:bg-red-950/40 text-red-800 dark:text-red-200 text-sm flex items-start justify-between gap-3"
                >
                  <span>{uploadError}</span>
                  <button
                    type="button"
                    onClick={onClearError}
                    aria-label="Dismiss error"
                    className="min-h-[32px] min-w-[32px] flex items-center justify-center rounded-md hover:bg-red-200/50 dark:hover:bg-red-900/40"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              )}
            </section>

            {setupAttentionCount > 0 && (
              <section
                aria-label="Device setup and language voices"
                className="rounded-xl border border-amber-300/80 dark:border-amber-800/70 bg-amber-50/60 dark:bg-amber-950/20 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="flex items-start sm:items-center gap-2.5 min-w-0">
                  <Smartphone className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5 sm:mt-0" />
                  <p className="text-xs sm:text-sm text-slate-800 dark:text-slate-200">
                    <strong>Device setup ({setupAttentionCount}):</strong>{" "}
                    Allow camera/offline storage permissions or download missing
                    Urdu/Arabic language voices for full offline use.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => onOpenDeviceSetup("permissions")}
                  className="min-h-[38px] px-3.5 rounded-lg bg-slate-900 hover:bg-slate-800 dark:bg-slate-100 dark:hover:bg-white text-white dark:text-slate-950 text-xs font-semibold whitespace-nowrap shrink-0 transition-colors"
                >
                  Allow &amp; Configure
                </button>
              </section>
            )}

            {/* Continue Listening Spotlight Card */}
            {resumeBook && (
              <section
                aria-label="Continue listening"
                className="rounded-3xl border border-[#B2BFF0] dark:border-[#2C3759] bg-[#C4D0FA]/85 dark:bg-[#1A223A] p-5 sm:p-6 space-y-4"
              >
                <div className="flex items-center justify-between gap-3">
                  <button
                    type="button"
                    onClick={() => onOpenBook(resumeBook)}
                    className="min-h-[36px] px-4 py-1.5 rounded-full bg-white/95 dark:bg-white/10 text-[#14171A] dark:text-white text-xs sm:text-sm font-semibold hover:bg-white transition-colors"
                  >
                    Continue listening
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
                    className="w-16 h-20 shrink-0 rounded-2xl overflow-hidden border border-white/60 dark:border-slate-700 bg-white dark:bg-[#0D1117] flex items-center justify-center shadow-xs"
                  >
                    {resumeBook.coverDataUrl ? (
                      <img
                        src={resumeBook.coverDataUrl}
                        alt=""
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover object-top"
                      />
                    ) : (
                      <BookOpen className="w-5 h-5 text-teal-700 dark:text-[#E5F463]" />
                    )}
                  </button>
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <button
                      type="button"
                      onClick={() => onOpenBook(resumeBook)}
                      dir="auto"
                      className="block text-left text-base sm:text-lg font-bold text-[#14171A] dark:text-white truncate w-full hover:underline underline-offset-4"
                    >
                      {resumeBook.title}
                    </button>
                    <div className="flex flex-wrap items-center gap-1.5 text-xs text-[#2B3345] dark:text-slate-300">
                      <span>{formatLanguageLabel(resumeBook.primaryLanguage)}</span>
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
                      <div className="h-2 flex-1 rounded-full bg-white/75 dark:bg-slate-800 overflow-hidden">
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
                        className="w-9 h-9 rounded-full bg-[#14171A] hover:bg-[#262B30] dark:bg-[#E5F463] text-white dark:text-[#14171A] flex items-center justify-center shrink-0 transition-transform active:scale-95"
                      >
                        <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
                      </button>
                    </div>
                  </div>
                </div>
              </section>
            )}

            {/* Saved Books / Bookmarks Section */}
            <section className="space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-baseline gap-2.5">
                    <h2 className="text-xl sm:text-2xl font-bold tracking-tight text-[#14171A] dark:text-white">
                      {filterLang === "bookmarks" ? "Bookmarks" : "Saved Books"}
                    </h2>
                    <span className="text-xs text-slate-500 dark:text-slate-400 font-mono-tabular">
                      {filterLang === "bookmarks"
                        ? `${filteredBookmarks.length} ${
                            filteredBookmarks.length === 1
                              ? "bookmark"
                              : "bookmarks"
                          }`
                        : `${filteredBooks.length} ${
                            filteredBooks.length === 1 ? "book" : "books"
                          }`}
                    </span>
                  </div>

                  {/* Mobile quick utilities */}
                  <div className="flex lg:hidden items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => onOpenDeviceSetup("permissions")}
                      aria-label="Device Setup and Voices"
                      className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-full border border-[#E2DDD0] dark:border-slate-800 bg-white/95 dark:bg-[#151A20] text-[#14171A] dark:text-[#E5F463]"
                    >
                      <Smartphone className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setComplianceTab("privacy")}
                      aria-label="Standards and Privacy"
                      className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-full border border-[#E2DDD0] dark:border-slate-800 bg-white/95 dark:bg-[#151A20] text-[#14171A] dark:text-slate-200"
                    >
                      <ShieldCheck className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowLearningModal(true)}
                      aria-label="Self-Learning AI"
                      className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-full border border-[#E2DDD0] dark:border-slate-800 bg-white/95 dark:bg-[#151A20] text-[#14171A] dark:text-slate-200"
                    >
                      <Brain className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowDiagnosticModal(true)}
                      aria-label="Voice Diagnostic"
                      className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-full border border-[#E2DDD0] dark:border-slate-800 bg-white/95 dark:bg-[#151A20] text-slate-700 dark:text-slate-300"
                    >
                      <Stethoscope className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={onToggleTheme}
                      aria-label={
                        theme === "dark"
                          ? "Switch to light mode"
                          : "Switch to dark mode"
                      }
                      className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-full border border-[#E2DDD0] dark:border-slate-800 bg-white/95 dark:bg-[#151A20] text-slate-700 dark:text-slate-300"
                    >
                      {theme === "dark" ? (
                        <Sun className="w-4 h-4" />
                      ) : (
                        <Moon className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {/* Mobile Language & Bookmarks Filter */}
                  <div className="flex md:hidden items-center gap-1.5 overflow-x-auto max-w-full pb-0.5">
                    {(
                      [
                        { id: "all", label: `All ${countsByLang.all}` },
                        { id: "ur", label: "Urdu" },
                        { id: "ar", label: "Arabic" },
                        { id: "en", label: "English" },
                        {
                          id: "bookmarks",
                          label: `Bookmarks ${countsByLang.bookmarks}`,
                        },
                      ] as const
                    ).map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => setFilterLang(item.id)}
                        className={`min-h-[36px] px-3.5 py-1.5 rounded-full text-xs font-medium whitespace-nowrap transition-colors ${
                          filterLang === item.id
                            ? "bg-[#E5F463] text-[#14171A] font-semibold"
                            : "bg-white/90 dark:bg-[#151A20] border border-[#E2DDD0] dark:border-slate-800 text-slate-700 dark:text-slate-300"
                        }`}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>

                  {/* Search */}
                  <div className="relative flex-1 sm:flex-initial sm:w-64">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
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
                                  {formatLanguageLabel(bm.book.primaryLanguage)}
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
                          <th className="py-3 px-3">Language</th>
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
                                {formatLanguageLabel(book.primaryLanguage)}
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
                    const isRtlTitle =
                      book.primaryLanguage === "ur" ||
                      book.primaryLanguage === "ar";
                    const progressPct = Math.round(
                      book.lastRead?.progressPct || 0
                    );
                    const snippet = book.rawText
                      .slice(0, 120)
                      .replace(/\s+/g, " ");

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
                                    isRtlTitle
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
                                isRtlTitle ? "font-arabic-naskh text-right" : ""
                              }`}
                            >
                              {book.title}
                            </h3>

                            <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
                              <span>
                                {formatLanguageLabel(book.primaryLanguage)}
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
                                    {progressPct}% read
                                  </span>
                                </>
                              )}
                            </div>

                            <p
                              dir="auto"
                              className="text-xs text-slate-600 dark:text-slate-400 line-clamp-2 pt-0.5 leading-relaxed"
                            >
                              {snippet}
                            </p>
                          </div>
                        </button>

                        <div className="px-4 pb-3 pt-2 flex items-center justify-between gap-2 border-t border-[#EFECE3] dark:border-slate-800/80">
                          <button
                            type="button"
                            onClick={() => onOpenBook(book)}
                            className="min-h-[36px] px-3.5 py-1.5 rounded-full text-xs font-semibold bg-[#F4F1E8] hover:bg-[#E5F463] text-[#14171A] dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-[#E5F463] dark:hover:text-[#14171A] transition-colors"
                          >
                            {progressPct > 0 ? "Continue" : "Open Book"}
                          </button>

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
                  onClick={() => setComplianceTab("legal")}
                  className="hover:text-slate-900 dark:hover:text-white underline-offset-4 hover:underline"
                >
                  Terms &amp; Standards
                </button>
              </div>
            </footer>
          </div>
        </main>
      </div>

      {/* Paste / Write Text Modal */}
      {showPasteModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Paste or write text"
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-xs p-0 sm:p-4"
        >
          <form
            onSubmit={handlePasteSubmit}
            className="w-full sm:max-w-xl bg-white dark:bg-[#141922] rounded-t-2xl sm:rounded-xl border border-slate-200 dark:border-slate-800 p-5 sm:p-6 space-y-4 max-h-[90vh] flex flex-col"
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

      {/* Voice Diagnostic Modal */}
      {showDiagnosticModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Voice Diagnostic"
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-xs"
          onClick={() => setShowDiagnosticModal(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-lg bg-white dark:bg-[#141922] rounded-t-2xl sm:rounded-xl border border-slate-200 dark:border-slate-800 p-5 sm:p-6 max-h-[88vh] overflow-y-auto"
          >
            <div className="w-10 h-1.5 bg-slate-300 dark:bg-slate-700 rounded-full mx-auto mb-3 sm:hidden" />
            <VoiceDiagnosticView
              settings={settings}
              onUpdateSettings={onUpdateSettings}
              onBack={() => setShowDiagnosticModal(false)}
            />
          </div>
        </div>
      )}

      {/* Self-Learning AI Modal */}
      {showLearningModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Self-Learning Intelligence"
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-xs"
          onClick={() => setShowLearningModal(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-lg bg-white dark:bg-[#141922] rounded-t-2xl sm:rounded-xl border border-slate-200 dark:border-slate-800 p-5 sm:p-6 max-h-[88vh] overflow-y-auto"
          >
            <div className="w-10 h-1.5 bg-slate-300 dark:bg-slate-700 rounded-full mx-auto mb-3 sm:hidden" />
            <SelfLearningPanel onBack={() => setShowLearningModal(false)} />
          </div>
        </div>
      )}

      {/* iOS Add to Home Screen Guide */}
      {showIOSInstallModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Install KitabSuno on iOS"
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-xs"
          onClick={() => setShowIOSInstallModal(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-md bg-white dark:bg-[#141922] rounded-t-2xl sm:rounded-xl border border-slate-200 dark:border-slate-800 p-5 sm:p-6 space-y-4"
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
      {/* International Standards & Privacy Compliance Center */}
      {complianceTab && (
        <ComplianceCenterModal
          initialTab={complianceTab}
          settings={settings}
          onUpdateSettings={onUpdateSettings}
          onEraseAllData={onEraseAllData}
          onClose={() => setComplianceTab(null)}
        />
      )}
    </div>
  );
};
