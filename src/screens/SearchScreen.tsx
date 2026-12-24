import React, { useMemo, useState } from "react";
import { ArrowLeft, BookOpen, Play, Search, X } from "lucide-react";
import { useAppStore } from "../store/useAppStore";
import { parseDocumentText } from "../lib/textProcessor";
import { triggerHaptic } from "../lib/rtl";
import { t } from "../i18n";

interface SearchScreenProps {
  bookId?: string;
  initialQuery?: string;
}

interface SearchHit {
  key: string;
  bookId: string;
  bookTitle: string;
  pageNumber: number;
  sentenceIndex: number;
  snippet: string;
  isTitleHit?: boolean;
}

function renderHighlighted(text: string, query: string) {
  const q = query.trim();
  if (!q) return text;
  const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const parts = text.split(new RegExp(`(${escaped})`, "gi"));
  return parts.map((part, idx) =>
    part.toLowerCase() === q.toLowerCase() ? (
      <mark
        key={idx}
        className="rounded px-0.5 bg-amber-300/80 dark:bg-amber-400/40 text-[var(--ks-text)]"
      >
        {part}
      </mark>
    ) : (
      <React.Fragment key={idx}>{part}</React.Fragment>
    )
  );
}

export const SearchScreen: React.FC<SearchScreenProps> = ({
  bookId,
  initialQuery = "",
}) => {
  const books = useAppStore((s) => s.books);
  const uiLang = useAppStore((s) => s.settings.uiLanguage);
  const popSubScreen = useAppStore((s) => s.popSubScreen);
  const openBookInReader = useAppStore((s) => s.openBookInReader);
  const playSentenceAt = useAppStore((s) => s.playSentenceAt);

  const [scope, setScope] = useState<"all" | "book">(bookId ? "book" : "all");
  const [query, setQuery] = useState(initialQuery);

  const currentBook = books.find((b) => b.id === bookId) || null;

  const hits = useMemo<SearchHit[]>(() => {
    const q = query.trim().toLowerCase();
    if (q.length < 1) return [];
    const targetBooks =
      scope === "book" && currentBook ? [currentBook] : books;
    const out: SearchHit[] = [];

    for (const book of targetBooks) {
      if (
        scope === "all" &&
        (book.title.toLowerCase().includes(q) ||
          (book.author || "").toLowerCase().includes(q))
      ) {
        out.push({
          key: `title-${book.id}`,
          bookId: book.id,
          bookTitle: book.title,
          pageNumber: (book.lastRead?.pageIndex ?? 0) + 1,
          sentenceIndex: book.lastRead?.sentenceIndex ?? 0,
          snippet: book.author ? `${book.title} · ${book.author}` : book.title,
          isTitleHit: true,
        });
      }

      for (const page of book.pages) {
        if (!page.text) continue;
        if (!page.text.toLowerCase().includes(q)) continue;
        const parsed = parseDocumentText(page.text, book.primaryLanguage);
        let foundInPage = 0;
        for (const sent of parsed.sentences) {
          if (sent.text.toLowerCase().includes(q)) {
            out.push({
              key: `${book.id}-p${page.pageNumber}-s${sent.sentenceIndex}`,
              bookId: book.id,
              bookTitle: book.title,
              pageNumber: page.pageNumber,
              sentenceIndex: sent.sentenceIndex,
              snippet: sent.text,
            });
            foundInPage++;
            if (foundInPage >= 5 || out.length >= 60) break;
          }
        }
        if (out.length >= 60) break;
      }
      if (out.length >= 60) break;
    }

    return out;
  }, [books, currentBook, query, scope]);

  return (
    <div className="min-h-dvh pb-36">
      <header className="sticky top-0 z-20 ks-chrome border-b border-[var(--ks-border)] pt-safe px-3 py-2 space-y-2.5">
        <div className="max-w-3xl mx-auto flex items-center gap-2">
          <button
            type="button"
            onClick={() => popSubScreen()}
            aria-label={t(uiLang, "back")}
            className="touch-target flex items-center justify-center rounded-xl text-[var(--ks-text)] hover:bg-[var(--ks-bg-subtle)]"
          >
            <ArrowLeft className="w-5 h-5 rtl-flip" />
          </button>

          <div className="flex-1 relative flex items-center">
            <Search className="w-4 h-4 text-[var(--ks-text-muted)] absolute start-3.5 pointer-events-none" />
            <input
              type="text"
              inputMode="search"
              enterKeyHint="search"
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t(uiLang, "searchPlaceholder")}
              className="w-full min-h-[48px] ps-10 pe-11 rounded-2xl border border-[var(--ks-border)] bg-[var(--ks-bg)] text-sm text-[var(--ks-text)]"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery("")}
                aria-label={t(uiLang, "close")}
                className="min-w-[40px] min-h-[40px] absolute end-1 flex items-center justify-center text-[var(--ks-text-muted)]"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>

        {currentBook && (
          <div className="max-w-3xl mx-auto flex gap-2">
            <button
              type="button"
              onClick={() => setScope("book")}
              className={`min-h-[42px] px-4 rounded-xl text-xs font-semibold border transition-colors ${
                scope === "book"
                  ? "bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] border-[var(--ks-accent)]"
                  : "border-[var(--ks-border)] text-[var(--ks-text-secondary)]"
              }`}
            >
              {t(uiLang, "searchInCurrentBook")}
            </button>
            <button
              type="button"
              onClick={() => setScope("all")}
              className={`min-h-[42px] px-4 rounded-xl text-xs font-semibold border transition-colors ${
                scope === "all"
                  ? "bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] border-[var(--ks-accent)]"
                  : "border-[var(--ks-border)] text-[var(--ks-text-secondary)]"
              }`}
            >
              {t(uiLang, "searchAllLibrary")}
            </button>
          </div>
        )}
      </header>

      <div className="max-w-3xl mx-auto px-4 pt-4 space-y-2.5">
        {query.trim().length === 0 ? (
          <div className="space-y-4">
            <div className="ks-card p-4 text-sm text-[var(--ks-text-secondary)]">
              {t(uiLang, "searchStartHint")}
            </div>

            {books.length > 0 && (
              <div className="space-y-2">
                <h2 className="text-xs font-bold uppercase tracking-wide text-[var(--ks-text-muted)] px-1">
                  {t(uiLang, "searchQuickBooks")}
                </h2>
                <div className="space-y-2">
                  {(scope === "book" && currentBook
                    ? [currentBook]
                    : books.slice(0, 6)
                  ).map((book) => (
                    <button
                      key={book.id}
                      type="button"
                      onClick={() => {
                        triggerHaptic("selection");
                        openBookInReader(
                          book.id,
                          (book.lastRead?.pageIndex ?? 0) + 1
                        );
                      }}
                      className="w-full ks-card p-3.5 text-start flex items-center justify-between gap-3 hover:bg-[var(--ks-bg-subtle)] transition-colors"
                    >
                      <div className="min-w-0">
                        <div
                          dir="auto"
                          className="text-sm font-semibold text-[var(--ks-text)] truncate"
                        >
                          {book.title}
                        </div>
                        <div className="text-xs text-[var(--ks-text-muted)] truncate">
                          {book.author ? `${book.author} · ` : ""}
                          {t(
                            uiLang,
                            book.pages.length === 1
                              ? "pageLabelSingular"
                              : "pagesLabel",
                            { count: book.pages.length }
                          )}
                        </div>
                      </div>
                      <BookOpen className="w-4 h-4 text-[var(--ks-accent)] shrink-0" />
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        ) : hits.length === 0 ? (
          <div className="ks-card p-8 text-center text-sm text-[var(--ks-text-muted)]">
            {t(uiLang, "searchNoResults")}
          </div>
        ) : (
          hits.map((hit) => (
            <div key={hit.key} className="ks-card p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2 text-xs text-[var(--ks-text-muted)]">
                <span className="font-semibold text-[var(--ks-text)] truncate">
                  {hit.bookTitle}
                </span>
                <span className="font-mono-tabular shrink-0">
                  {t(uiLang, "pageShort", { page: hit.pageNumber })}
                </span>
              </div>

              <p dir="auto" className="text-sm leading-relaxed line-clamp-3">
                {renderHighlighted(hit.snippet, query)}
              </p>

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    triggerHaptic("selection");
                    openBookInReader(hit.bookId, hit.pageNumber);
                  }}
                  className="min-h-[44px] px-3.5 rounded-xl border border-[var(--ks-border)] text-xs font-semibold flex items-center gap-1.5"
                >
                  <BookOpen className="w-3.5 h-3.5" />
                  {t(uiLang, "searchJumpRead")}
                </button>

                <button
                  type="button"
                  onClick={() => {
                    triggerHaptic("medium");
                    openBookInReader(hit.bookId, hit.pageNumber);
                    playSentenceAt(
                      hit.bookId,
                      hit.pageNumber,
                      hit.sentenceIndex,
                      0
                    );
                  }}
                  className="min-h-[44px] px-3.5 rounded-xl bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] text-xs font-semibold flex items-center gap-1.5"
                >
                  <Play className="w-3.5 h-3.5 fill-current" />
                  {t(uiLang, "searchJumpPlay")}
                </button>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
};
