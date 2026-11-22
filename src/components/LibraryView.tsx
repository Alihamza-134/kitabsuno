import React, { useRef, useState } from "react";
import {
  BookOpen,
  Camera,
  FileText,
  Moon,
  Plus,
  Search,
  Stethoscope,
  Sun,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import type { Book, LanguageCode, ReaderSettings } from "../types/book";
import type { ExtractionProgress } from "../lib/documentExtractor";
import { formatLanguageLabel } from "../lib/textProcessor";
import { VoiceDiagnosticView } from "./VoiceDiagnosticView";

interface LibraryViewProps {
  books: Book[];
  settings: ReaderSettings;
  onUpdateSettings: (next: ReaderSettings) => void;
  theme: "light" | "dark";
  onToggleTheme: () => void;
  onOpenBook: (book: Book) => void;
  onUploadFile: (file: File) => Promise<void>;
  onCreateTextBook: (title: string, text: string) => Promise<void>;
  onDeleteBook: (bookId: string) => Promise<void>;
  extractionProgress: ExtractionProgress | null;
  uploadError: string | null;
  onClearError: () => void;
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
  extractionProgress,
  uploadError,
  onClearError,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);

  const [filterLang, setFilterLang] = useState<"all" | LanguageCode>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [isDragging, setIsDragging] = useState(false);
  const [showPasteModal, setShowPasteModal] = useState(false);
  const [showDiagnosticModal, setShowDiagnosticModal] = useState(false);
  const [pasteTitle, setPasteTitle] = useState("");
  const [pasteBody, setPasteBody] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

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

  const filteredBooks = books.filter((b) => {
    if (filterLang !== "all" && b.primaryLanguage !== filterLang) return false;
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      return (
        b.title.toLowerCase().includes(q) ||
        b.rawText.toLowerCase().includes(q)
      );
    }
    return true;
  });

  return (
    <div className="min-h-screen flex flex-col bg-[#FAF9F6] dark:bg-[#0C0F12] text-zinc-900 dark:text-slate-100">
      {/* Compact 3-Zone Top Bar */}
      <header className="sticky top-0 z-30 h-14 border-b border-zinc-200/80 dark:border-slate-800/80 bg-[#FAF9F6]/90 dark:bg-[#0C0F12]/90 backdrop-blur-md">
        <div className="max-w-6xl mx-auto h-full px-4 sm:px-6 flex items-center justify-between gap-4">
          <div className="flex items-baseline gap-2.5 whitespace-nowrap shrink-0">
            <span className="text-lg font-bold tracking-tight">KitabSuno</span>
            <span
              dir="rtl"
              className="font-arabic-naskh text-sm text-teal-700 dark:text-teal-400 font-medium"
            >
              کتاب سنو
            </span>
          </div>

          <nav
            aria-label="Language filter"
            className="hidden md:flex items-center gap-6 text-sm font-medium text-zinc-600 dark:text-slate-400"
          >
            {(
              [
                { id: "all", label: "All Books" },
                { id: "ur", label: "Urdu" },
                { id: "ar", label: "Arabic" },
                { id: "en", label: "English" },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setFilterLang(item.id)}
                className={`py-1 whitespace-nowrap shrink-0 transition-colors border-b-2 ${
                  filterLang === item.id
                    ? "text-zinc-900 dark:text-white border-teal-700 dark:border-teal-400"
                    : "border-transparent hover:text-zinc-900 dark:hover:text-white"
                }`}
              >
                {item.label}
              </button>
            ))}
          </nav>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setShowDiagnosticModal(true)}
              aria-label="Voice Diagnostic"
              title="Voice Diagnostic"
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-zinc-600 dark:text-slate-300 hover:bg-zinc-200/60 dark:hover:bg-slate-800/70 transition-colors"
            >
              <Stethoscope className="w-5 h-5" />
            </button>

            <button
              type="button"
              onClick={onToggleTheme}
              aria-label={
                theme === "dark" ? "Switch to light mode" : "Switch to dark mode"
              }
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-zinc-600 dark:text-slate-300 hover:bg-zinc-200/60 dark:hover:bg-slate-800/70 transition-colors"
            >
              {theme === "dark" ? <Sun className="w-5 h-5" /> : <Moon className="w-5 h-5" />}
            </button>

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={Boolean(extractionProgress)}
              className="min-h-[44px] px-4 py-2 rounded-xl bg-teal-700 hover:bg-teal-800 dark:bg-teal-500 dark:hover:bg-teal-400 text-white dark:text-zinc-950 text-sm font-semibold flex items-center gap-2 whitespace-nowrap shrink-0 transition-colors disabled:opacity-60"
            >
              <Plus className="w-4 h-4" />
              <span>Upload</span>
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-6 sm:py-8 space-y-8">
        {/* Upload & Quick Import Area */}
        <section
          aria-label="Add document"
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
          className={`rounded-2xl border transition-colors p-5 sm:p-7 ${
            isDragging
              ? "border-teal-600 bg-teal-50/70 dark:bg-teal-950/30"
              : "border-zinc-200/90 dark:border-slate-800 bg-gradient-to-br from-[#F4F1EA] to-[#ECE7DD]/70 dark:from-[#151A20] dark:to-[#11151B]"
          }`}
        >
          <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-6">
            <div className="space-y-2 max-w-2xl">
              <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-balance">
                Read and listen to Urdu, Arabic, and English books
              </h1>
              <p className="text-sm sm:text-base text-zinc-600 dark:text-slate-300 leading-relaxed">
                Upload PDF, DOCX, TXT, or a scanned photo. Nastaliq Urdu and
                Arabic pages are extracted cleanly with line-by-line reading
                order and synchronized word highlighting.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3 shrink-0">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={Boolean(extractionProgress)}
                className="min-h-[44px] px-4 py-2.5 rounded-xl bg-zinc-900 hover:bg-zinc-800 dark:bg-slate-100 dark:hover:bg-white text-white dark:text-zinc-950 text-sm font-medium flex items-center gap-2 whitespace-nowrap transition-colors disabled:opacity-50"
              >
                <Upload className="w-4 h-4" />
                <span>PDF / Word / Photo</span>
              </button>

              <button
                type="button"
                onClick={() => cameraInputRef.current?.click()}
                disabled={Boolean(extractionProgress)}
                className="min-h-[44px] px-4 py-2.5 rounded-xl border border-zinc-300 dark:border-slate-700 bg-white dark:bg-[#1B222A] hover:bg-zinc-50 dark:hover:bg-slate-800 text-sm font-medium flex items-center gap-2 whitespace-nowrap transition-colors disabled:opacity-50"
              >
                <Camera className="w-4 h-4" />
                <span>Scan Page</span>
              </button>

              <button
                type="button"
                onClick={() => setShowPasteModal(true)}
                disabled={Boolean(extractionProgress)}
                className="min-h-[44px] px-4 py-2.5 rounded-xl border border-zinc-300 dark:border-slate-700 bg-white dark:bg-[#1B222A] hover:bg-zinc-50 dark:hover:bg-slate-800 text-sm font-medium flex items-center gap-2 whitespace-nowrap transition-colors disabled:opacity-50"
              >
                <FileText className="w-4 h-4" />
                <span>Paste Text</span>
              </button>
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

          {/* Extraction / OCR Progress */}
          {extractionProgress && (
            <div className="mt-5 pt-5 border-t border-zinc-200 dark:border-slate-800 space-y-2">
              <div className="flex items-center justify-between text-xs sm:text-sm font-medium">
                <span>{extractionProgress.stage}</span>
                <span className="font-mono-tabular text-zinc-600 dark:text-slate-400">
                  {extractionProgress.currentPage}/{extractionProgress.totalPages}
                </span>
              </div>
              <div className="h-2 w-full rounded-full bg-zinc-200 dark:bg-slate-800 overflow-hidden">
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
              <p className="text-xs text-zinc-600 dark:text-slate-400">
                {extractionProgress.detail}
              </p>
            </div>
          )}

          {/* Error Notice */}
          {uploadError && (
            <div
              role="alert"
              className="mt-5 p-3.5 rounded-xl border border-red-300 dark:border-red-900/70 bg-red-50 dark:bg-red-950/40 text-red-800 dark:text-red-200 text-sm flex items-start justify-between gap-3"
            >
              <span>{uploadError}</span>
              <button
                type="button"
                onClick={onClearError}
                aria-label="Dismiss error"
                className="min-h-[32px] min-w-[32px] flex items-center justify-center rounded-lg hover:bg-red-200/50 dark:hover:bg-red-900/40"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}
        </section>

        {/* Library Controls & Filter Bar */}
        <section className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-lg font-semibold tracking-tight">
                Your Library
              </h2>
              <span className="text-xs text-zinc-500 dark:text-slate-400 font-mono-tabular">
                {filteredBooks.length} {filteredBooks.length === 1 ? "book" : "books"}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {/* Mobile Language Filter */}
              <div className="flex md:hidden items-center gap-1 p-1 rounded-xl bg-zinc-200/70 dark:bg-slate-800/80">
                {(
                  [
                    { id: "all", label: "All" },
                    { id: "ur", label: "Urdu" },
                    { id: "ar", label: "Arabic" },
                    { id: "en", label: "English" },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setFilterLang(item.id)}
                    className={`min-h-[40px] px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition-colors ${
                      filterLang === item.id
                        ? "bg-white dark:bg-slate-900 text-zinc-900 dark:text-white shadow-xs"
                        : "text-zinc-600 dark:text-slate-400"
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>

              {/* Search */}
              <div className="relative flex-1 sm:flex-initial sm:w-64">
                <Search className="w-4 h-4 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search library..."
                  className="w-full min-h-[44px] pl-9 pr-3 rounded-xl border border-zinc-200 dark:border-slate-800 bg-white dark:bg-[#151A20] text-sm placeholder:text-zinc-400 focus:outline-none focus:ring-2 focus:ring-teal-600/40"
                />
              </div>
            </div>
          </div>

          {filteredBooks.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-zinc-300 dark:border-slate-800 py-14 px-6 text-center space-y-2">
              <BookOpen className="w-8 h-8 mx-auto text-zinc-400 dark:text-slate-500" />
              <p className="text-sm font-medium text-zinc-700 dark:text-slate-300">
                No matching books found
              </p>
              <p className="text-xs text-zinc-500 dark:text-slate-400">
                Upload a PDF, DOCX, photo, or clear your filter to view saved
                books.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {filteredBooks.map((book) => {
                const isRtlTitle =
                  book.primaryLanguage === "ur" ||
                  book.primaryLanguage === "ar";
                const progressPct = Math.round(book.lastRead?.progressPct || 0);
                const snippet = book.rawText.slice(0, 120).replace(/\s+/g, " ");

                return (
                  <article
                    key={book.id}
                    className="group relative flex flex-col justify-between rounded-2xl border border-zinc-200/90 dark:border-slate-800 bg-white dark:bg-[#151A20] hover:border-teal-600/50 dark:hover:border-teal-400/50 hover:shadow-[0_6px_22px_rgba(0,0,0,0.06)] dark:hover:shadow-[0_6px_24px_rgba(0,0,0,0.35)] transition-all overflow-hidden"
                  >
                    <button
                      type="button"
                      onClick={() => onOpenBook(book)}
                      className="text-left p-4 sm:p-5 flex-1 flex items-start gap-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600"
                    >
                      {/* Authentic Page Thumbnail or Typographic Spine */}
                      <div className="w-16 h-22 shrink-0 rounded-xl overflow-hidden border border-zinc-200 dark:border-slate-700 bg-[#F3F1EC] dark:bg-[#0C0F12] flex items-center justify-center">
                        {book.coverDataUrl ? (
                          <img
                            src={book.coverDataUrl}
                            alt=""
                            referrerPolicy="no-referrer"
                            className="w-full h-full object-cover object-top"
                          />
                        ) : (
                          <span
                            className={`text-sm font-semibold text-zinc-500 dark:text-slate-400 ${
                              isRtlTitle ? "font-arabic-naskh" : "font-prose-en"
                            }`}
                          >
                            {book.primaryLanguage === "ur"
                              ? "اردو"
                              : book.primaryLanguage === "ar"
                                ? "عربي"
                                : "Aa"}
                          </span>
                        )}
                      </div>

                      <div className="min-w-0 flex-1 space-y-1.5">
                        <h3
                          dir="auto"
                          className={`font-semibold text-base text-zinc-900 dark:text-slate-100 line-clamp-2 ${
                            isRtlTitle ? "font-arabic-naskh text-right" : ""
                          }`}
                        >
                          {book.title}
                        </h3>

                        <div className="flex flex-wrap items-center gap-1.5 text-xs text-zinc-500 dark:text-slate-400">
                          <span>{formatLanguageLabel(book.primaryLanguage)}</span>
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
                              <span className="font-mono-tabular text-teal-700 dark:text-teal-400 font-medium">
                                {progressPct}% read
                              </span>
                            </>
                          )}
                        </div>

                        <p
                          dir="auto"
                          className="text-xs text-zinc-600 dark:text-slate-400 line-clamp-2 pt-0.5 leading-relaxed"
                        >
                          {snippet}
                        </p>
                      </div>
                    </button>

                    <div className="px-5 pb-4 pt-2 flex items-center justify-between gap-2 border-t border-zinc-100 dark:border-slate-800/70">
                      <button
                        type="button"
                        onClick={() => onOpenBook(book)}
                        className="min-h-[40px] px-3 py-1.5 rounded-lg text-xs font-semibold text-teal-700 dark:text-teal-400 hover:bg-teal-50 dark:hover:bg-teal-950/40 transition-colors"
                      >
                        {progressPct > 0 ? "Continue Reading" : "Open Book"}
                      </button>

                      {confirmDeleteId === book.id ? (
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={async () => {
                              await onDeleteBook(book.id);
                              setConfirmDeleteId(null);
                            }}
                            className="min-h-[36px] px-2.5 rounded-lg bg-red-600 text-white text-xs font-medium"
                          >
                            Confirm
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="min-h-[36px] px-2.5 rounded-lg text-xs text-zinc-500 hover:bg-zinc-100 dark:hover:bg-slate-800"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(book.id)}
                          aria-label={`Delete ${book.title}`}
                          className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-zinc-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-zinc-100 dark:hover:bg-slate-800 transition-colors"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>

                    {/* Hairline reading progress indicator */}
                    <div className="h-1 w-full bg-zinc-100 dark:bg-slate-800">
                      <div
                        className="h-full bg-teal-600 dark:bg-teal-400 transition-all"
                        style={{ width: `${progressPct}%` }}
                      />
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      </main>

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
            className="w-full sm:max-w-xl bg-white dark:bg-[#151A20] rounded-t-3xl sm:rounded-2xl border border-zinc-200 dark:border-slate-800 p-5 sm:p-6 space-y-4 max-h-[90vh] flex flex-col"
          >
            <div className="w-10 h-1.5 bg-zinc-300 dark:bg-slate-700 rounded-full mx-auto sm:hidden" />
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-semibold">Add Text to Library</h2>
              <button
                type="button"
                onClick={() => setShowPasteModal(false)}
                aria-label="Close modal"
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl hover:bg-zinc-100 dark:hover:bg-slate-800"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3 overflow-y-auto">
              <div>
                <label className="block text-xs font-medium text-zinc-600 dark:text-slate-400 mb-1">
                  Title
                </label>
                <input
                  type="text"
                  dir="auto"
                  value={pasteTitle}
                  onChange={(e) => setPasteTitle(e.target.value)}
                  placeholder="Book or article title"
                  className="w-full min-h-[44px] px-3.5 rounded-xl border border-zinc-200 dark:border-slate-700 bg-zinc-50 dark:bg-[#0C0F12] text-sm focus:outline-none focus:ring-2 focus:ring-teal-600/40"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-zinc-600 dark:text-slate-400 mb-1">
                  Text (Urdu, Arabic, English, or mixed)
                </label>
                <textarea
                  dir="auto"
                  required
                  rows={8}
                  value={pasteBody}
                  onChange={(e) => setPasteBody(e.target.value)}
                  placeholder="Paste Urdu, Arabic, or English text here..."
                  className="w-full p-3.5 rounded-xl border border-zinc-200 dark:border-slate-700 bg-zinc-50 dark:bg-[#0C0F12] text-sm leading-relaxed focus:outline-none focus:ring-2 focus:ring-teal-600/40"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowPasteModal(false)}
                className="min-h-[44px] px-4 rounded-xl text-sm font-medium text-zinc-600 dark:text-slate-300 hover:bg-zinc-100 dark:hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="min-h-[44px] px-5 rounded-xl bg-teal-700 hover:bg-teal-800 dark:bg-teal-500 dark:text-zinc-950 text-white text-sm font-semibold"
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
            className="w-full sm:max-w-lg bg-white dark:bg-[#151A20] rounded-t-3xl sm:rounded-2xl border border-zinc-200 dark:border-slate-800 p-5 sm:p-6 max-h-[88vh] overflow-y-auto"
          >
            <div className="w-10 h-1.5 bg-zinc-300 dark:bg-slate-700 rounded-full mx-auto mb-3 sm:hidden" />
            <VoiceDiagnosticView
              settings={settings}
              onUpdateSettings={onUpdateSettings}
              onBack={() => setShowDiagnosticModal(false)}
            />
          </div>
        </div>
      )}
    </div>
  );
};
