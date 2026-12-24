import React, { useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Bookmark,
  Download,
  Highlighter,
  StickyNote,
  Trash2,
} from "lucide-react";
import { getHighlightSwatchColor, useAppStore } from "../store/useAppStore";
import { saveBlobAsFile } from "../lib/storage";
import { formatShortDate, triggerHaptic } from "../lib/rtl";
import { t } from "../i18n";

interface AnnotationsScreenProps {
  bookId?: string;
}

type AnnTab = "bookmarks" | "notes" | "highlights";

export const AnnotationsScreen: React.FC<AnnotationsScreenProps> = ({
  bookId,
}) => {
  const books = useAppStore((s) => s.books);
  const uiLang = useAppStore((s) => s.settings.uiLanguage);
  const popSubScreen = useAppStore((s) => s.popSubScreen);
  const openBookInReader = useAppStore((s) => s.openBookInReader);
  const togglePageBookmark = useAppStore((s) => s.togglePageBookmark);
  const deleteNote = useAppStore((s) => s.deleteNote);
  const deleteHighlight = useAppStore((s) => s.deleteHighlight);
  const showToast = useAppStore((s) => s.showToast);

  const [tab, setTab] = useState<AnnTab>("bookmarks");
  const [swipedKey, setSwipedKey] = useState<string | null>(null);
  const touchStartX = useRef<number | null>(null);

  const scopedBooks = useMemo(
    () => (bookId ? books.filter((b) => b.id === bookId) : books),
    [books, bookId]
  );

  const handleExportTxt = async () => {
    const lines: string[] = [
      `KitabSuno Notes & Highlights Export`,
      `Exported: ${new Date().toISOString().slice(0, 10)}`,
      "----------------------------------------",
      "",
    ];
    let hasItems = false;

    for (const book of scopedBooks) {
      const bms = [...(book.bookmarks || [])].sort((a, b) => a - b);
      const notes = [...(book.notes || [])].sort(
        (a, b) => a.pageNumber - b.pageNumber
      );
      const hls = [...(book.highlights || [])].sort(
        (a, b) => a.pageNumber - b.pageNumber
      );
      if (bms.length === 0 && notes.length === 0 && hls.length === 0) continue;
      hasItems = true;

      lines.push(`=== ${book.title} ===`);
      if (book.author?.trim()) {
        lines.push(`Author: ${book.author.trim()}`);
      }
      lines.push("");

      if (bms.length > 0) {
        lines.push("Bookmarks:");
        for (const pNum of bms) {
          const item = book.bookmarkItems?.find((bi) => bi.pageNumber === pNum);
          const pageObj = book.pages.find((p) => p.pageNumber === pNum);
          const ch = pageObj?.chapterTitle ? ` · ${pageObj.chapterTitle}` : "";
          const snippet = (item?.excerpt || pageObj?.text || "")
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, 90);
          lines.push(
            `  - Page ${pNum}${ch}${snippet ? `: ${snippet}` : ""}`
          );
        }
        lines.push("");
      }

      if (notes.length > 0) {
        lines.push("Notes:");
        for (const n of notes) {
          const ch = book.pages.find((p) => p.pageNumber === n.pageNumber)
            ?.chapterTitle;
          lines.push(
            `  - [p. ${n.pageNumber}${ch ? ` · ${ch}` : ""}] ${n.text.trim()}${
              n.excerpt ? ` — "${n.excerpt.trim()}"` : ""
            }`
          );
        }
        lines.push("");
      }

      if (hls.length > 0) {
        lines.push("Highlights:");
        for (const h of hls) {
          const ch = book.pages.find((p) => p.pageNumber === h.pageNumber)
            ?.chapterTitle;
          lines.push(
            `  - [${h.color} · p. ${h.pageNumber}${ch ? ` · ${ch}` : ""}] ${h.text.trim()}`
          );
        }
        lines.push("");
      }
    }

    const content = hasItems
      ? `${lines.join("\n").replace(/\n{3,}/g, "\n\n").trim()}\n`
      : "KitabSuno Notes Export (Empty)\n";
    const blob = new Blob(["\uFEFF", content], {
      type: "text/plain;charset=utf-8",
    });
    const filename =
      scopedBooks.length === 1 && bookId
        ? `${
            scopedBooks[0].title
              .replace(/[\\/:*?"<>|]+/g, "")
              .trim()
              .slice(0, 48) || "kitabsuno"
          }-notes.txt`
        : "kitabsuno-notes.txt";
    await saveBlobAsFile(filename, blob);
    showToast(t(uiLang, "bookTextExported"), "success");
  };

  const onItemTouchStart = (e: React.TouchEvent) => {
    touchStartX.current = e.touches[0]?.clientX ?? null;
  };

  const onItemTouchEnd = (key: string, e: React.TouchEvent) => {
    if (touchStartX.current === null) return;
    const dx = (e.changedTouches[0]?.clientX ?? 0) - touchStartX.current;
    touchStartX.current = null;
    if (Math.abs(dx) > 55) {
      setSwipedKey((curr) => (curr === key ? null : key));
    }
  };

  const hasAnyInTab = scopedBooks.some((b) => {
    if (tab === "bookmarks") return (b.bookmarks?.length || 0) > 0;
    if (tab === "notes") return (b.notes?.length || 0) > 0;
    return (b.highlights?.length || 0) > 0;
  });

  return (
    <div className="min-h-dvh pb-36">
      <header className="sticky top-0 z-20 ks-chrome border-b border-[var(--ks-border)] pt-safe px-3 py-2 space-y-2">
        <div className="max-w-3xl mx-auto flex items-center justify-between gap-2">
          <div className="flex items-center gap-1 min-w-0">
            <button
              type="button"
              onClick={() => popSubScreen()}
              aria-label={t(uiLang, "back")}
              className="touch-target flex items-center justify-center rounded-xl text-[var(--ks-text)] hover:bg-[var(--ks-bg-subtle)]"
            >
              <ArrowLeft className="w-5 h-5 rtl-flip" />
            </button>
            <h1 className="text-base font-bold truncate">
              {t(uiLang, "annotationsTitle")}
            </h1>
          </div>

          <button
            type="button"
            onClick={() => void handleExportTxt()}
            className="min-h-[44px] px-3 rounded-xl border border-[var(--ks-border)] text-xs font-semibold flex items-center gap-1.5"
          >
            <Download className="w-4 h-4 text-[var(--ks-accent)]" />
            <span>{t(uiLang, "exportNotesTxt")}</span>
          </button>
        </div>

        <div className="max-w-3xl mx-auto grid grid-cols-3 gap-1.5">
          {(
            [
              ["bookmarks", "tabBookmarks", Bookmark],
              ["notes", "tabNotes", StickyNote],
              ["highlights", "tabHighlights", Highlighter],
            ] as const
          ).map(([key, labelKey, Icon]) => {
            const active = tab === key;
            return (
              <button
                key={key}
                type="button"
                onClick={() => {
                  triggerHaptic("selection");
                  setTab(key);
                }}
                className={`min-h-[46px] rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 border transition-colors ${
                  active
                    ? "bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] border-[var(--ks-accent)]"
                    : "border-[var(--ks-border)] text-[var(--ks-text-secondary)]"
                }`}
              >
                <Icon className="w-4 h-4" />
                <span>{t(uiLang, labelKey)}</span>
              </button>
            );
          })}
        </div>
      </header>

      <div className="max-w-3xl mx-auto px-4 pt-4 space-y-5">
        {!hasAnyInTab ? (
          <div className="ks-card p-8 text-center text-sm text-[var(--ks-text-muted)]">
            {t(uiLang, "emptyAnnotations")}
          </div>
        ) : (
          scopedBooks.map((book) => {
            const bms = book.bookmarks || [];
            const notes = book.notes || [];
            const hls = book.highlights || [];
            const count =
              tab === "bookmarks"
                ? bms.length
                : tab === "notes"
                  ? notes.length
                  : hls.length;
            if (count === 0) return null;

            return (
              <section key={book.id} className="space-y-2">
                <h2 className="text-xs font-semibold text-[var(--ks-text-muted)] px-1 truncate">
                  {book.title}
                </h2>

                {tab === "bookmarks" &&
                  bms.map((pageNum) => {
                    const item = book.bookmarkItems?.find(
                      (bi) => bi.pageNumber === pageNum
                    );
                    const key = `bm-${book.id}-${pageNum}`;
                    const pageText =
                      item?.excerpt ||
                      book.pages
                        .find((p) => p.pageNumber === pageNum)
                        ?.text?.slice(0, 120) ||
                      "";

                    return (
                      <div
                        key={key}
                        onTouchStart={onItemTouchStart}
                        onTouchEnd={(e) => onItemTouchEnd(key, e)}
                        className="ks-card p-3.5 flex items-center justify-between gap-3"
                      >
                        <button
                          type="button"
                          onClick={() => openBookInReader(book.id, pageNum)}
                          className="flex-1 min-w-0 text-start space-y-1"
                        >
                          <div className="text-xs font-semibold text-[var(--ks-accent)] font-mono-tabular">
                            {t(uiLang, "pageShort", { page: pageNum })}
                            {item?.createdAt
                              ? ` · ${formatShortDate(item.createdAt, uiLang)}`
                              : ""}
                          </div>
                          {pageText && (
                            <p
                              dir="auto"
                              className="text-sm text-[var(--ks-text-secondary)] line-clamp-2"
                            >
                              {pageText}
                            </p>
                          )}
                        </button>

                        <button
                          type="button"
                          onClick={() =>
                            void togglePageBookmark(book.id, pageNum)
                          }
                          aria-label={t(uiLang, "delete")}
                          className={`touch-target flex items-center justify-center rounded-xl transition-colors ${
                            swipedKey === key
                              ? "bg-[var(--ks-danger)] text-white"
                              : "text-[var(--ks-text-muted)] hover:text-[var(--ks-danger)]"
                          }`}
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    );
                  })}

                {tab === "notes" &&
                  notes.map((n) => {
                    const key = `note-${n.id}`;
                    return (
                      <div
                        key={key}
                        onTouchStart={onItemTouchStart}
                        onTouchEnd={(e) => onItemTouchEnd(key, e)}
                        className="ks-card p-3.5 flex items-center justify-between gap-3"
                      >
                        <button
                          type="button"
                          onClick={() =>
                            openBookInReader(book.id, n.pageNumber)
                          }
                          className="flex-1 min-w-0 text-start space-y-1"
                        >
                          <div className="text-xs font-semibold text-[var(--ks-accent)] font-mono-tabular">
                            {t(uiLang, "pageShort", { page: n.pageNumber })} ·{" "}
                            {formatShortDate(n.createdAt, uiLang)}
                          </div>
                          <p dir="auto" className="text-sm font-medium">
                            {n.text}
                          </p>
                          {n.excerpt && (
                            <p
                              dir="auto"
                              className="text-xs text-[var(--ks-text-muted)] line-clamp-1"
                            >
                              “{n.excerpt}”
                            </p>
                          )}
                        </button>

                        <button
                          type="button"
                          onClick={() => void deleteNote(book.id, n.id)}
                          aria-label={t(uiLang, "delete")}
                          className={`touch-target flex items-center justify-center rounded-xl transition-colors ${
                            swipedKey === key
                              ? "bg-[var(--ks-danger)] text-white"
                              : "text-[var(--ks-text-muted)] hover:text-[var(--ks-danger)]"
                          }`}
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    );
                  })}

                {tab === "highlights" &&
                  hls.map((h) => {
                    const key = `hl-${h.id}`;
                    return (
                      <div
                        key={key}
                        onTouchStart={onItemTouchStart}
                        onTouchEnd={(e) => onItemTouchEnd(key, e)}
                        className="ks-card p-3.5 flex items-center justify-between gap-3"
                      >
                        <button
                          type="button"
                          onClick={() =>
                            openBookInReader(book.id, h.pageNumber)
                          }
                          className="flex-1 min-w-0 text-start space-y-1.5"
                        >
                          <div className="text-xs font-semibold text-[var(--ks-text-muted)] font-mono-tabular">
                            {t(uiLang, "pageShort", { page: h.pageNumber })} ·{" "}
                            {formatShortDate(h.createdAt, uiLang)}
                          </div>
                          <p
                            dir="auto"
                            className={`text-sm rounded-lg px-2 py-1 line-clamp-3 ${getHighlightSwatchColor(
                              h.color
                            )}`}
                          >
                            {h.text}
                          </p>
                        </button>

                        <button
                          type="button"
                          onClick={() => void deleteHighlight(book.id, h.id)}
                          aria-label={t(uiLang, "delete")}
                          className={`touch-target flex items-center justify-center rounded-xl transition-colors ${
                            swipedKey === key
                              ? "bg-[var(--ks-danger)] text-white"
                              : "text-[var(--ks-text-muted)] hover:text-[var(--ks-danger)]"
                          }`}
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    );
                  })}
              </section>
            );
          })
        )}
      </div>
    </div>
  );
};
