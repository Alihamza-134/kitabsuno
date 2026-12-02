import React, { useMemo, useRef, useState } from "react";
import {
  ArrowUpDown,
  BookOpen,
  Check,
  CheckCircle2,
  LayoutGrid,
  Link2,
  List,
  Loader2,
  Play,
  Plus,
  Search,
  Trash2,
  X,
} from "lucide-react";
import type { Book } from "../types/book";
import { useAppStore } from "../store/useAppStore";
import { BookCoverThumb } from "../components/BookCoverThumb";
import { ProgressRing } from "../components/ProgressRing";
import { BottomSheet } from "../components/BottomSheet";
import { BrandMark } from "../components/BrandMark";
import { t } from "../i18n";
import { triggerHaptic } from "../lib/rtl";

type FilterKey = "all" | "reading" | "finished" | "ur" | "en" | "scanned";
type SortKey = "recent" | "title" | "progress" | "newest";

function isBookScanned(book: Book): boolean {
  return book.sourceType === "image" || book.pages.some((p) => p.isScanned);
}

function getLangText(book: Book, uiLang: "ur" | "en"): string {
  switch (book.primaryLanguage) {
    case "ur":
      return t(uiLang, "langUrdu");
    case "ar":
      return t(uiLang, "langArabic");
    case "en":
      return t(uiLang, "langEnglish");
    default:
      return t(uiLang, "langMixed");
  }
}

export const LibraryScreen: React.FC = () => {
  const books = useAppStore((s) => s.books);
  const uiLang = useAppStore((s) => s.settings.uiLanguage);
  const folderScanState = useAppStore((s) => s.folderScanState);
  const openBookInReader = useAppStore((s) => s.openBookInReader);
  const pushSubScreen = useAppStore((s) => s.pushSubScreen);
  const setAddSheetOpen = useAppStore((s) => s.setAddSheetOpen);
  const requestDeleteBooks = useAppStore((s) => s.requestDeleteBooks);
  const toggleBookFinished = useAppStore((s) => s.toggleBookFinished);
  const relinkBookFile = useAppStore((s) => s.relinkBookFile);
  const relinkAllMissingBooks = useAppStore((s) => s.relinkAllMissingBooks);
  const cancelActiveFolderScan = useAppStore((s) => s.cancelActiveFolderScan);

  const missingLinkedCount = useMemo(
    () => books.filter((b) => b.sourceUriAccess === "missing").length,
    [books]
  );

  const [filter, setFilter] = useState<FilterKey>("all");
  const [sortBy, setSortBy] = useState<SortKey>("recent");
  const [viewMode, setViewMode] = useState<"grid" | "list">("grid");
  const [sortSheetOpen, setSortSheetOpen] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [swipedBookId, setSwipedBookId] = useState<string | null>(null);

  const longPressTimerRef = useRef<number | null>(null);
  const listTouchStartXRef = useRef<number | null>(null);
  const selectionMode = selectedIds.length > 0;

  const continueBook = useMemo(() => {
    if (books.length === 0) return null;
    const inProgress = books.find(
      (b) => !b.isFinished && (b.lastRead?.progressPct || 0) > 0
    );
    return inProgress || books[0];
  }, [books]);

  const filteredBooks = useMemo(() => {
    const list = books.filter((b) => {
      if (filter === "reading") return !b.isFinished;
      if (filter === "finished") return Boolean(b.isFinished);
      if (filter === "ur") {
        return (
          b.primaryLanguage === "ur" ||
          b.primaryLanguage === "ar" ||
          b.primaryLanguage === "mixed"
        );
      }
      if (filter === "en") {
        return b.primaryLanguage === "en" || b.primaryLanguage === "mixed";
      }
      if (filter === "scanned") return isBookScanned(b);
      return true;
    });

    return [...list].sort((a, b) => {
      if (sortBy === "title") return a.title.localeCompare(b.title);
      if (sortBy === "progress") {
        return (b.lastRead?.progressPct || 0) - (a.lastRead?.progressPct || 0);
      }
      if (sortBy === "newest") return b.createdAt - a.createdAt;
      return (b.lastRead?.updatedAt || b.updatedAt) - (a.lastRead?.updatedAt || a.updatedAt);
    });
  }, [books, filter, sortBy]);

  const toggleSelect = (bookId: string) => {
    triggerHaptic("selection");
    setSelectedIds((prev) =>
      prev.includes(bookId)
        ? prev.filter((id) => id !== bookId)
        : [...prev, bookId]
    );
  };

  const handleCardPointerDown = (bookId: string) => {
    if (longPressTimerRef.current) window.clearTimeout(longPressTimerRef.current);
    longPressTimerRef.current = window.setTimeout(() => {
      triggerHaptic("medium");
      setSelectedIds((prev) => (prev.includes(bookId) ? prev : [...prev, bookId]));
    }, 450);
  };

  const clearLongPress = () => {
    if (longPressTimerRef.current) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

  const filterChips: Array<{ id: FilterKey; label: string }> = [
    { id: "all", label: t(uiLang, "filterAll") },
    { id: "reading", label: t(uiLang, "filterReading") },
    { id: "finished", label: t(uiLang, "filterFinished") },
    { id: "ur", label: t(uiLang, "filterUrdu") },
    { id: "en", label: t(uiLang, "filterEnglish") },
    { id: "scanned", label: t(uiLang, "filterScanned") },
  ];

  return (
    <div className="pb-36">
      {/* Sticky Top App Bar */}
      <header className="sticky top-0 z-30 ks-chrome border-b border-[var(--ks-border)] pt-safe">
        {selectionMode ? (
          <div className="px-4 h-14 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setSelectedIds([])}
                aria-label={t(uiLang, "cancelSelection")}
                className="touch-target flex items-center justify-center rounded-xl"
              >
                <X className="w-5 h-5" />
              </button>
              <span className="text-base font-bold">
                {t(uiLang, "selectedCount", { count: selectedIds.length })}
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  triggerHaptic("medium");
                  void Promise.all(
                    selectedIds.map((id) => toggleBookFinished(id, true))
                  ).then(() => setSelectedIds([]));
                }}
                className="min-h-[44px] px-3 rounded-xl bg-[var(--ks-accent-soft)] text-[var(--ks-accent)] text-xs font-semibold flex items-center gap-1.5"
              >
                <CheckCircle2 className="w-4 h-4" />
                <span>{t(uiLang, "markFinished")}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  triggerHaptic("medium");
                  void requestDeleteBooks(selectedIds).then(() =>
                    setSelectedIds([])
                  );
                }}
                aria-label={t(uiLang, "deleteSelected")}
                className="min-h-[44px] px-3 rounded-xl bg-[var(--ks-danger-soft)] text-[var(--ks-danger)] text-xs font-semibold flex items-center gap-1.5"
              >
                <Trash2 className="w-4 h-4" />
                <span>{t(uiLang, "deleteSelected")}</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="px-4 h-14 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <BrandMark size={30} className="rounded-lg" />
              <div className="min-w-0">
                <h1 className="text-lg font-bold tracking-tight truncate">
                  {t(uiLang, "appTitle")}
                </h1>
              </div>
            </div>

            <div className="flex items-center gap-0.5 shrink-0">
              <button
                type="button"
                onClick={() => {
                  triggerHaptic("selection");
                  pushSubScreen({ type: "search" });
                }}
                aria-label={t(uiLang, "searchTitle")}
                className="touch-target flex items-center justify-center rounded-xl hover:bg-[var(--ks-bg-subtle)] transition-colors"
              >
                <Search className="w-5 h-5" />
              </button>

              <button
                type="button"
                onClick={() => {
                  triggerHaptic("selection");
                  setViewMode((v) => (v === "grid" ? "list" : "grid"));
                }}
                aria-label={
                  viewMode === "grid"
                    ? t(uiLang, "viewList")
                    : t(uiLang, "viewGrid")
                }
                className="touch-target flex items-center justify-center rounded-xl hover:bg-[var(--ks-bg-subtle)] transition-colors"
              >
                {viewMode === "grid" ? (
                  <List className="w-5 h-5" />
                ) : (
                  <LayoutGrid className="w-5 h-5" />
                )}
              </button>

              <button
                type="button"
                onClick={() => {
                  triggerHaptic("selection");
                  setSortSheetOpen(true);
                }}
                aria-label={t(uiLang, "sortBy")}
                className="touch-target flex items-center justify-center rounded-xl hover:bg-[var(--ks-bg-subtle)] transition-colors"
              >
                <ArrowUpDown className="w-5 h-5" />
              </button>
            </div>
          </div>
        )}
      </header>

      <div className="px-4 pt-4 space-y-5 max-w-4xl mx-auto">
        {folderScanState?.active && (
          <div className="rounded-2xl border border-[var(--ks-accent)]/35 bg-[var(--ks-accent-soft)] p-3.5 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <Loader2 className="w-4 h-4 animate-spin text-[var(--ks-accent)] shrink-0" />
              <div className="min-w-0">
                <div className="text-xs font-bold truncate">
                  {t(uiLang, "folderScanningTitle", {
                    folder: folderScanState.folderName,
                  })}
                </div>
                <div className="text-[11px] text-[var(--ks-text-secondary)] font-mono-tabular truncate">
                  {t(uiLang, "folderScanningStats", {
                    dirs: folderScanState.scannedDirs,
                    found: folderScanState.foundCount,
                    imported: folderScanState.importedCount,
                  })}
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void cancelActiveFolderScan()}
              className="min-h-[38px] px-3 rounded-xl border border-[var(--ks-border-strong)] bg-[var(--ks-bg-elevated)] text-xs font-semibold shrink-0"
            >
              {t(uiLang, "cancel")}
            </button>
          </div>
        )}

        {missingLinkedCount > 0 && (
          <div className="rounded-2xl border border-[var(--ks-warning)]/40 bg-[var(--ks-warning-soft)] p-3.5 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <Link2 className="w-4 h-4 text-[var(--ks-warning)] shrink-0" />
              <span className="text-xs font-semibold text-[var(--ks-text)]">
                {t(uiLang, "relinkMissingBanner", { count: missingLinkedCount })}
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                triggerHaptic("medium");
                void relinkAllMissingBooks();
              }}
              className="min-h-[40px] px-3 rounded-xl bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] text-xs font-semibold shrink-0"
            >
              {t(uiLang, "relinkAllBtn")}
            </button>
          </div>
        )}
        {books.length === 0 ? (
          <div className="ks-card p-7 text-center space-y-4 mt-4">
            <div className="w-20 h-20 rounded-3xl bg-[var(--ks-accent-soft)] text-[var(--ks-accent)] flex items-center justify-center mx-auto">
              <BookOpen className="w-10 h-10" />
            </div>
            <div className="space-y-1.5">
              <h2 className="text-lg font-bold">
                {t(uiLang, "emptyLibraryTitle")}
              </h2>
              <p className="text-sm text-[var(--ks-text-secondary)] leading-relaxed max-w-xs mx-auto">
                {t(uiLang, "emptyLibraryDesc")}
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                triggerHaptic("medium");
                setAddSheetOpen(true);
              }}
              className="min-h-[48px] px-5 rounded-xl bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] text-sm font-semibold inline-flex items-center gap-2"
            >
              <Plus className="w-4 h-4" />
              <span>{t(uiLang, "addFirstBook")}</span>
            </button>
          </div>
        ) : (
          <>
            {/* Filter Segment Strip */}
            <div
              role="tablist"
              aria-label="Filter library"
              className="flex items-center gap-2 overflow-x-auto pb-1 no-scrollbar"
            >
              {filterChips.map((chip) => {
                const active = filter === chip.id;
                return (
                  <button
                    key={chip.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => {
                      triggerHaptic("selection");
                      setFilter(chip.id);
                    }}
                    className={`min-h-[44px] px-3.5 rounded-xl text-xs font-semibold whitespace-nowrap border transition-colors ${
                      active
                        ? "bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] border-transparent"
                        : "bg-[var(--ks-bg-elevated)] text-[var(--ks-text-secondary)] border-[var(--ks-border)]"
                    }`}
                  >
                    {chip.label}
                  </button>
                );
              })}
            </div>

            {/* Featured Continue Reading Card */}
            {continueBook && filter === "all" && (
              <section aria-labelledby="continue-heading" className="space-y-2.5">
                <h2
                  id="continue-heading"
                  className="text-xs font-semibold uppercase tracking-wider text-[var(--ks-text-muted)]"
                >
                  {t(uiLang, "continueReading")}
                </h2>
                <div className="ks-card p-4 flex items-center gap-3.5">
                  <button
                    type="button"
                    onClick={() => openBookInReader(continueBook.id)}
                    className="flex-1 min-w-0 flex items-center gap-3.5 text-start"
                  >
                    <BookCoverThumb
                      book={continueBook}
                      className="w-16 h-24 rounded-xl"
                    />
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <h3 className="text-base font-bold leading-snug line-clamp-2">
                        {continueBook.title}
                      </h3>
                      {continueBook.author && (
                        <p className="text-xs text-[var(--ks-text-secondary)] truncate">
                          {continueBook.author}
                        </p>
                      )}
                      <p className="text-xs text-[var(--ks-text-muted)]">
                        {getLangText(continueBook, uiLang)} ·{" "}
                        {continueBook.sourceType.toUpperCase()} ·{" "}
                        {t(uiLang, "pagesLabel", {
                          count: continueBook.pages.length,
                        })}
                      </p>
                      <div className="flex items-center gap-2 pt-0.5">
                        <div className="flex-1 h-1.5 rounded-full bg-[var(--ks-bg-subtle)] overflow-hidden">
                          <div
                            className="h-full bg-[var(--ks-accent)] rounded-full"
                            style={{
                              width: `${Math.max(
                                3,
                                continueBook.lastRead?.progressPct || 0
                              )}%`,
                            }}
                          />
                        </div>
                        <span className="text-[11px] font-mono-tabular text-[var(--ks-text-secondary)]">
                          {continueBook.lastRead?.progressPct || 0}%
                        </span>
                      </div>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      triggerHaptic("medium");
                      openBookInReader(continueBook.id);
                    }}
                    aria-label={`${t(uiLang, "resume")} ${continueBook.title}`}
                    className="min-h-[48px] px-4 rounded-xl bg-[var(--ks-accent)] hover:bg-[var(--ks-accent-hover)] text-[var(--ks-accent-fg)] text-xs font-semibold flex items-center gap-1.5 shrink-0"
                  >
                    <Play className="w-4 h-4 fill-current rtl-flip" />
                    <span>{t(uiLang, "resume")}</span>
                  </button>
                </div>
              </section>
            )}

            {/* All Books Section */}
            <section aria-labelledby="all-books-heading" className="space-y-3">
              <div className="flex items-center justify-between">
                <h2
                  id="all-books-heading"
                  className="text-xs font-semibold uppercase tracking-wider text-[var(--ks-text-muted)]"
                >
                  {t(uiLang, "allBooks")}
                </h2>
                <span className="text-xs text-[var(--ks-text-muted)]">
                  {t(uiLang, "booksCount", { count: filteredBooks.length })}
                </span>
              </div>

              {filteredBooks.length === 0 ? (
                <div className="ks-card p-6 text-center space-y-3">
                  <p className="text-sm text-[var(--ks-text-secondary)]">
                    {t(uiLang, "noFilterMatch")}
                  </p>
                  <button
                    type="button"
                    onClick={() => setFilter("all")}
                    className="min-h-[44px] px-4 rounded-xl border border-[var(--ks-border-strong)] text-xs font-semibold"
                  >
                    {t(uiLang, "clearFilter")}
                  </button>
                </div>
              ) : viewMode === "grid" ? (
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                  {filteredBooks.map((book) => {
                    const isSelected = selectedIds.includes(book.id);
                    const isMissingLink = book.sourceUriAccess === "missing";
                    const pct = book.isFinished
                      ? 100
                      : book.lastRead?.progressPct || 0;
                    return (
                      <div
                        key={book.id}
                        className={`ks-card p-3 flex flex-col gap-2 relative ${
                          isSelected
                            ? "ring-2 ring-[var(--ks-accent)]"
                            : ""
                        }`}
                      >
                        <button
                          type="button"
                          onPointerDown={() => handleCardPointerDown(book.id)}
                          onPointerUp={clearLongPress}
                          onPointerLeave={clearLongPress}
                          onPointerCancel={clearLongPress}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            toggleSelect(book.id);
                          }}
                          onClick={() => {
                            if (selectionMode) {
                              toggleSelect(book.id);
                            } else {
                              triggerHaptic("light");
                              openBookInReader(book.id);
                            }
                          }}
                          className="flex flex-col gap-2.5 text-start transition-transform active:scale-[0.98]"
                        >
                          {isSelected && (
                            <span className="absolute top-2 end-2 z-10 w-6 h-6 rounded-full bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] flex items-center justify-center">
                              <Check className="w-3.5 h-3.5" />
                            </span>
                          )}

                          <div className="flex items-start justify-between gap-2">
                            <BookCoverThumb
                              book={book}
                              className="w-20 h-28 rounded-xl"
                            />
                            <ProgressRing pct={pct} size={36} />
                          </div>

                          <div className="space-y-1 min-w-0">
                            <div className="text-sm font-bold leading-snug line-clamp-2">
                              {book.title}
                            </div>
                            <div className="text-[11px] text-[var(--ks-text-muted)] truncate">
                              {getLangText(book, uiLang)} ·{" "}
                              {book.sourceType.toUpperCase()}
                              {isBookScanned(book)
                                ? ` · ${t(uiLang, "scannedLabel")}`
                                : ""}
                            </div>
                          </div>
                        </button>

                        {isMissingLink && (
                          <button
                            type="button"
                            onClick={() => {
                              triggerHaptic("selection");
                              void relinkBookFile(book.id);
                            }}
                            className="min-h-[34px] px-2 py-1 rounded-lg bg-[var(--ks-warning-soft)] text-[var(--ks-warning)] text-[11px] font-semibold flex items-center gap-1 text-start"
                          >
                            <Link2 className="w-3 h-3 shrink-0" />
                            <span className="truncate">
                              {t(uiLang, "linkedFileMissingBadge")}
                            </span>
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="space-y-2.5">
                  {filteredBooks.map((book) => {
                    const isSelected = selectedIds.includes(book.id);
                    const isSwiped = swipedBookId === book.id;
                    const pct = book.isFinished
                      ? 100
                      : book.lastRead?.progressPct || 0;
                    return (
                      <div
                        key={book.id}
                        className="relative overflow-hidden rounded-[18px]"
                      >
                        <div
                          onTouchStart={(e) => {
                            listTouchStartXRef.current =
                              e.touches[0]?.clientX ?? null;
                          }}
                          onTouchEnd={(e) => {
                            const startX = listTouchStartXRef.current;
                            const endX = e.changedTouches[0]?.clientX;
                            listTouchStartXRef.current = null;
                            if (startX === null || endX === undefined) return;
                            const dx = endX - startX;
                            if (Math.abs(dx) > 56) {
                              setSwipedBookId((curr) =>
                                curr === book.id ? null : book.id
                              );
                            }
                          }}
                          className={`ks-card p-3 flex items-center gap-3 transition-transform ${
                            isSelected ? "ring-2 ring-[var(--ks-accent)]" : ""
                          }`}
                        >
                          <button
                            type="button"
                            onPointerDown={() => handleCardPointerDown(book.id)}
                            onPointerUp={clearLongPress}
                            onPointerLeave={clearLongPress}
                            onClick={() => {
                              if (selectionMode) toggleSelect(book.id);
                              else openBookInReader(book.id);
                            }}
                            className="flex-1 min-w-0 flex items-center gap-3 text-start"
                          >
                            <BookCoverThumb
                              book={book}
                              className="w-12 h-16 rounded-lg"
                            />
                            <div className="min-w-0 flex-1 space-y-1">
                              <div className="text-sm font-bold truncate">
                                {book.title}
                              </div>
                              <div className="text-xs text-[var(--ks-text-muted)] truncate">
                                {getLangText(book, uiLang)} ·{" "}
                                {book.sourceType.toUpperCase()} ·{" "}
                                {t(uiLang, "pagesLabel", {
                                  count: book.pages.length,
                                })}
                              </div>
                            </div>
                            <ProgressRing pct={pct} size={36} />
                          </button>

                          {book.sourceUriAccess === "missing" && (
                            <button
                              type="button"
                              onClick={() => {
                                triggerHaptic("selection");
                                void relinkBookFile(book.id);
                              }}
                              aria-label={t(uiLang, "tapToRelink")}
                              className="min-h-[38px] px-2.5 rounded-xl bg-[var(--ks-warning-soft)] text-[var(--ks-warning)] text-[11px] font-semibold flex items-center gap-1 shrink-0"
                            >
                              <Link2 className="w-3.5 h-3.5" />
                              <span className="hidden sm:inline">
                                {t(uiLang, "tapToRelink")}
                              </span>
                            </button>
                          )}

                          {isSwiped && (
                            <div className="flex items-center gap-1 shrink-0">
                              <button
                                type="button"
                                onClick={() => {
                                  setSwipedBookId(null);
                                  void toggleBookFinished(book.id);
                                }}
                                aria-label={t(uiLang, "markFinished")}
                                className="touch-target flex items-center justify-center rounded-xl bg-[var(--ks-accent-soft)] text-[var(--ks-accent)]"
                              >
                                <CheckCircle2 className="w-5 h-5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setSwipedBookId(null);
                                  void requestDeleteBooks([book.id]);
                                }}
                                aria-label={t(uiLang, "delete")}
                                className="touch-target flex items-center justify-center rounded-xl bg-[var(--ks-danger-soft)] text-[var(--ks-danger)]"
                              >
                                <Trash2 className="w-5 h-5" />
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </>
        )}
      </div>

      {/* Sort Bottom Sheet */}
      <BottomSheet
        isOpen={sortSheetOpen}
        onClose={() => setSortSheetOpen(false)}
        title={t(uiLang, "sortBy")}
        closeLabel={t(uiLang, "close")}
      >
        <div className="space-y-1.5">
          {(
            [
              { id: "recent", label: t(uiLang, "sortRecent") },
              { id: "title", label: t(uiLang, "sortTitle") },
              { id: "progress", label: t(uiLang, "sortProgress") },
              { id: "newest", label: t(uiLang, "sortNewest") },
            ] as const
          ).map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => {
                triggerHaptic("selection");
                setSortBy(opt.id);
                setSortSheetOpen(false);
              }}
              className={`w-full min-h-[50px] px-4 rounded-xl flex items-center justify-between text-sm font-medium ${
                sortBy === opt.id
                  ? "bg-[var(--ks-accent-soft)] text-[var(--ks-accent)] font-semibold"
                  : "hover:bg-[var(--ks-bg-subtle)]"
              }`}
            >
              <span>{opt.label}</span>
              {sortBy === opt.id && <Check className="w-4 h-4" />}
            </button>
          ))}
        </div>
      </BottomSheet>
    </div>
  );
};
