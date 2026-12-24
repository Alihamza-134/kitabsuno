import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUpDown,
  BarChart3,
  BookOpen,
  Check,
  CheckCircle2,
  LayoutGrid,
  Link2,
  List,
  MoreHorizontal,
  Play,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import type { Book } from "../types/book";
import { useAppStore } from "../store/useAppStore";
import { useResponsiveLayout } from "../hooks/useResponsiveLayout";
import { BookCoverThumb } from "../components/BookCoverThumb";
import { ProgressRing } from "../components/ProgressRing";
import { BottomSheet } from "../components/BottomSheet";
import { BrandMark } from "../components/BrandMark";
import { t } from "../i18n";
import { triggerHaptic } from "../lib/rtl";
import { useRegisterBackDismiss } from "../lib/backNavigation";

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

function formatPagesLabel(uiLang: "ur" | "en", count: number): string {
  return t(uiLang, count === 1 ? "pageLabelSingular" : "pagesLabel", { count });
}

function formatBooksCount(uiLang: "ur" | "en", count: number): string {
  return t(uiLang, count === 1 ? "bookCountSingular" : "booksCount", { count });
}

export const LibraryScreen: React.FC = () => {
  const books = useAppStore((s) => s.books);
  const uiLang = useAppStore((s) => s.settings.uiLanguage);
  const openBookInReader = useAppStore((s) => s.openBookInReader);
  const pushSubScreen = useAppStore((s) => s.pushSubScreen);
  const setAddSheetOpen = useAppStore((s) => s.setAddSheetOpen);
  const requestDeleteBooks = useAppStore((s) => s.requestDeleteBooks);
  const toggleBookFinished = useAppStore((s) => s.toggleBookFinished);
  const relinkBookFile = useAppStore((s) => s.relinkBookFile);
  const retryBookPreview = useAppStore((s) => s.retryBookPreview);

  const [filter, setFilter] = useState<FilterKey>("all");
  const [sortBy, setSortBy] = useState<SortKey>("recent");
  const [viewMode, setViewMode] = useState<"grid" | "list">("grid");
  const [sortSheetOpen, setSortSheetOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [swipedBookId, setSwipedBookId] = useState<string | null>(null);
  const { isTabletOrDesktop } = useResponsiveLayout();

  const longPressTimerRef = useRef<number | null>(null);
  const listTouchStartXRef = useRef<number | null>(null);
  const selectionMode = selectedIds.length > 0;

  useEffect(() => {
    setSelectedIds((prev) => {
      if (prev.length === 0) return prev;
      const existing = new Set(books.map((b) => b.id));
      const next = prev.filter((id) => existing.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [books]);

  useRegisterBackDismiss(selectionMode, () => setSelectedIds([]));
  useRegisterBackDismiss(Boolean(swipedBookId), () => setSwipedBookId(null));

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
    { id: "en", label: t(uiLang, "filterEnglish") },
    { id: "scanned", label: t(uiLang, "filterScanned") },
  ];

  return (
    <div className={isTabletOrDesktop ? "pb-24" : "pb-36"}>
      {/* Sticky Top App Bar */}
      <header className="sticky top-0 z-30 ks-chrome border-b border-[var(--ks-border)] pt-safe">
        {selectionMode ? (
          <div className="px-4 sm:px-6 max-w-6xl mx-auto h-14 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <button
                type="button"
                onClick={() => setSelectedIds([])}
                aria-label={t(uiLang, "cancelSelection")}
                className="touch-target flex items-center justify-center rounded-xl shrink-0"
              >
                <X className="w-5 h-5" />
              </button>
              <span className="text-base font-bold truncate">
                {t(uiLang, "selectedCount", { count: selectedIds.length })}
              </span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => {
                  triggerHaptic("medium");
                  void Promise.all(
                    selectedIds.map((id) => toggleBookFinished(id, true))
                  ).then(() => setSelectedIds([]));
                }}
                className="min-h-[44px] px-3 rounded-xl bg-[var(--ks-accent-soft)] text-[var(--ks-accent)] text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap"
              >
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>{t(uiLang, "markFinished")}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  triggerHaptic("medium");
                  void requestDeleteBooks(selectedIds);
                }}
                aria-label={t(uiLang, "deleteSelected")}
                className="min-h-[44px] px-3 rounded-xl bg-[var(--ks-danger-soft)] text-[var(--ks-danger)] text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap"
              >
                <Trash2 className="w-4 h-4 shrink-0" />
                <span>{t(uiLang, "deleteSelected")}</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="px-4 sm:px-6 max-w-6xl mx-auto h-14 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              {!isTabletOrDesktop && (
                <BrandMark size={30} className="rounded-lg shrink-0" />
              )}
              <div className="min-w-0">
                <h1 className="text-lg font-bold tracking-tight truncate">
                  {isTabletOrDesktop
                    ? t(uiLang, "tabLibrary")
                    : t(uiLang, "appTitle")}
                </h1>
              </div>
            </div>

            <div className="flex items-center gap-1 shrink-0">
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
                  setMoreMenuOpen(true);
                }}
                aria-label={t(uiLang, "moreMenu")}
                className="min-h-[48px] px-3 rounded-xl hover:bg-[var(--ks-bg-subtle)] transition-colors flex items-center gap-1.5 text-xs font-semibold text-[var(--ks-text)]"
              >
                <MoreHorizontal className="w-5 h-5" />
                <span>{t(uiLang, "moreMenu")}</span>
              </button>
            </div>
          </div>
        )}
      </header>

      <div className="px-4 sm:px-6 pt-4 sm:pt-5 space-y-6 max-w-6xl mx-auto">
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
            {/* Filter Segment Strip (hidden until 2+ books make filtering useful) */}
            {books.length >= 2 && (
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
                      className={`min-h-[48px] px-3.5 rounded-xl text-xs font-semibold whitespace-nowrap shrink-0 border transition-colors ${
                        active
                          ? "bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] border-transparent"
                          : "bg-[var(--ks-bg-elevated)] text-[var(--ks-text-secondary)] border-[var(--ks-border)] hover:bg-[var(--ks-bg-subtle)]"
                      }`}
                    >
                      {chip.label}
                    </button>
                  );
                })}
              </div>
            )}

            {/* Featured Continue Reading Card (only when library has 2+ books to prevent duplicate card) */}
            {continueBook && filter === "all" && books.length >= 2 && (
              <section aria-labelledby="continue-heading" className="space-y-2.5">
                <h2
                  id="continue-heading"
                  className="text-xs font-semibold text-[var(--ks-text-muted)]"
                >
                  {t(uiLang, "continueReading")}
                </h2>
                <div className="ks-card p-4 flex flex-col sm:flex-row sm:items-center gap-4">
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
                      <h3
                        dir="auto"
                        className="text-base font-bold leading-snug line-clamp-2"
                      >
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
                        {formatPagesLabel(uiLang, continueBook.pages.length)}
                      </p>
                      <div className="flex items-center gap-2 pt-0.5">
                        <div className="flex-1 h-1.5 rounded-full bg-[var(--ks-bg-subtle)] overflow-hidden">
                          <div
                            className="h-full bg-[var(--ks-accent)] rounded-full transition-[width] duration-200"
                            style={{
                              width: `${
                                continueBook.isFinished
                                  ? 100
                                  : Math.max(
                                      0,
                                      Math.min(
                                        100,
                                        continueBook.lastRead?.progressPct || 0
                                      )
                                    )
                              }%`,
                            }}
                          />
                        </div>
                        <span className="text-[11px] font-mono-tabular text-[var(--ks-text-secondary)] shrink-0">
                          {continueBook.isFinished
                            ? 100
                            : continueBook.lastRead?.progressPct || 0}
                          %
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
                    className="w-full sm:w-auto min-h-[44px] px-5 rounded-xl bg-[var(--ks-accent)] hover:bg-[var(--ks-accent-hover)] text-[var(--ks-accent-fg)] text-xs font-semibold flex items-center justify-center gap-1.5 shrink-0 whitespace-nowrap transition-colors"
                  >
                    <Play className="w-4 h-4 fill-current rtl-flip shrink-0" />
                    <span>{t(uiLang, "resume")}</span>
                  </button>
                </div>
              </section>
            )}

            {/* All Books Section */}
            <section aria-labelledby="all-books-heading" className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2
                  id="all-books-heading"
                  className="text-xs font-semibold text-[var(--ks-text-muted)]"
                >
                  {t(uiLang, "allBooks")}
                </h2>
                <span className="text-xs font-mono-tabular text-[var(--ks-text-muted)]">
                  {formatBooksCount(uiLang, filteredBooks.length)}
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
                <div className="grid grid-cols-1 min-[360px]:grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-3.5">
                  {filteredBooks.map((book) => {
                    const isSelected = selectedIds.includes(book.id);
                    const isMissingLink = book.sourceUriAccess === "missing";
                    const pct = book.isFinished
                      ? 100
                      : book.lastRead?.progressPct || 0;
                    return (
                      <div
                        key={book.id}
                        className={`ks-card p-3.5 flex flex-col gap-2.5 min-w-0 relative ${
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
                          className="w-full flex flex-col gap-3 text-start transition-transform active:scale-[0.98] min-w-0 flex-1"
                        >
                          <div className="flex items-start justify-between gap-2 w-full min-w-0">
                            <BookCoverThumb
                              book={book}
                              className="w-20 h-28 rounded-xl"
                            />
                            {isSelected ? (
                              <span className="w-7 h-7 rounded-full bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] flex items-center justify-center shrink-0">
                                <Check className="w-4 h-4" />
                              </span>
                            ) : (
                              <ProgressRing pct={pct} size={36} />
                            )}
                          </div>

                          <div className="space-y-1 min-w-0 w-full">
                            <div
                              dir="auto"
                              className="text-sm font-bold leading-snug line-clamp-2"
                            >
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
                        {!isMissingLink && book.previewStatus === "error" && (
                          <button
                            type="button"
                            onClick={async () => {
                              triggerHaptic("selection");
                              const ok = await retryBookPreview(book.id);
                              if (!ok && book.sourceType === "pdf") {
                                await relinkBookFile(book.id);
                              }
                            }}
                            className="min-h-[34px] px-2 py-1 rounded-lg bg-[var(--ks-danger-soft)] text-[var(--ks-danger)] text-[11px] font-semibold flex items-center gap-1 text-start"
                          >
                            <RefreshCw className="w-3 h-3 shrink-0" />
                            <span className="truncate">
                              {t(uiLang, "retryPreviewBtn")}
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
                              <div dir="auto" className="text-sm font-bold truncate">
                                {book.title}
                              </div>
                              <div className="text-xs text-[var(--ks-text-muted)] truncate">
                                {getLangText(book, uiLang)} ·{" "}
                                {book.sourceType.toUpperCase()} ·{" "}
                                {formatPagesLabel(uiLang, book.pages.length)}
                              </div>
                            </div>
                            <ProgressRing pct={pct} size={36} />
                          </button>

                          {book.sourceUriAccess === "missing" ? (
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
                          ) : book.previewStatus === "error" ? (
                            <button
                              type="button"
                              onClick={async () => {
                                triggerHaptic("selection");
                                const ok = await retryBookPreview(book.id);
                                if (!ok && book.sourceType === "pdf") {
                                  await relinkBookFile(book.id);
                                }
                              }}
                              aria-label={t(uiLang, "retryPreviewBtn")}
                              className="min-h-[38px] px-2.5 rounded-xl bg-[var(--ks-danger-soft)] text-[var(--ks-danger)] text-[11px] font-semibold flex items-center gap-1 shrink-0"
                            >
                              <RefreshCw className="w-3.5 h-3.5" />
                              <span className="hidden sm:inline">
                                {t(uiLang, "retryPreviewBtn")}
                              </span>
                            </button>
                          ) : null}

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

      {/* More Menu Bottom Sheet (Stats, View, Sort) */}
      <BottomSheet
        isOpen={moreMenuOpen}
        onClose={() => setMoreMenuOpen(false)}
        title={t(uiLang, "moreMenu")}
        closeLabel={t(uiLang, "close")}
      >
        <div className="space-y-1.5">
          <button
            type="button"
            onClick={() => {
              triggerHaptic("selection");
              setMoreMenuOpen(false);
              pushSubScreen({ type: "stats" });
            }}
            className="w-full min-h-[52px] px-4 rounded-xl flex items-center gap-3 text-sm font-medium hover:bg-[var(--ks-bg-subtle)]"
          >
            <BarChart3 className="w-5 h-5 text-[var(--ks-accent)] shrink-0" />
            <span>{t(uiLang, "statsTitle")}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              triggerHaptic("selection");
              setViewMode((v) => (v === "grid" ? "list" : "grid"));
              setMoreMenuOpen(false);
            }}
            className="w-full min-h-[52px] px-4 rounded-xl flex items-center gap-3 text-sm font-medium hover:bg-[var(--ks-bg-subtle)]"
          >
            {viewMode === "grid" ? (
              <List className="w-5 h-5 text-[var(--ks-accent)] shrink-0" />
            ) : (
              <LayoutGrid className="w-5 h-5 text-[var(--ks-accent)] shrink-0" />
            )}
            <span>
              {viewMode === "grid"
                ? t(uiLang, "viewList")
                : t(uiLang, "viewGrid")}
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              triggerHaptic("selection");
              setMoreMenuOpen(false);
              setSortSheetOpen(true);
            }}
            className="w-full min-h-[52px] px-4 rounded-xl flex items-center justify-between gap-3 text-sm font-medium hover:bg-[var(--ks-bg-subtle)]"
          >
            <span className="flex items-center gap-3">
              <ArrowUpDown className="w-5 h-5 text-[var(--ks-accent)] shrink-0" />
              <span>{t(uiLang, "sortBy")}</span>
            </span>
            <span className="text-xs font-semibold text-[var(--ks-text-muted)]">
              {sortBy === "recent"
                ? t(uiLang, "sortRecent")
                : sortBy === "title"
                  ? t(uiLang, "sortTitle")
                  : sortBy === "progress"
                    ? t(uiLang, "sortProgress")
                    : t(uiLang, "sortNewest")}
            </span>
          </button>
        </div>
      </BottomSheet>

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
