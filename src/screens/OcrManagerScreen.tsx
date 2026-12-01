import React, { useMemo } from "react";
import {
  ArrowLeft,
  Pause,
  Play,
  ScanText,
  Square,
  Trash2,
} from "lucide-react";
import type { OcrLanguageOverride, OcrQualityMode } from "../types/book";
import { useAppStore } from "../store/useAppStore";
import { formatBytes, triggerHaptic } from "../lib/rtl";
import { t } from "../i18n";

interface OcrManagerScreenProps {
  bookId?: string;
}

export const OcrManagerScreen: React.FC<OcrManagerScreenProps> = ({
  bookId,
}) => {
  const books = useAppStore((s) => s.books);
  const ocrStatuses = useAppStore((s) => s.ocrStatuses);
  const settings = useAppStore((s) => s.settings);
  const uiLang = settings.uiLanguage;

  const popSubScreen = useAppStore((s) => s.popSubScreen);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const ocrAllPagesNow = useAppStore((s) => s.ocrAllPagesNow);
  const pauseOcr = useAppStore((s) => s.pauseOcr);
  const resumeOcr = useAppStore((s) => s.resumeOcr);
  const cancelOcr = useAppStore((s) => s.cancelOcr);
  const clearBookOcrCache = useAppStore((s) => s.clearBookOcrCache);
  const showToast = useAppStore((s) => s.showToast);

  const scannedBooks = useMemo(() => {
    const list = books.filter(
      (b) =>
        b.sourceType === "pdf" &&
        b.pages.some((p) => p.isScanned || p.ocrStatus !== "done")
    );
    if (bookId) {
      return [...list].sort((a, b) =>
        a.id === bookId ? -1 : b.id === bookId ? 1 : 0
      );
    }
    return list;
  }, [books, bookId]);

  const qualityOptions: Array<{
    val: OcrQualityMode;
    key: "ocrQualityFast" | "ocrQualityBalanced" | "ocrQualityAccurate";
  }> = [
    { val: "fast", key: "ocrQualityFast" },
    { val: "balanced", key: "ocrQualityBalanced" },
    { val: "accurate", key: "ocrQualityAccurate" },
  ];

  const langOptions: Array<{
    val: OcrLanguageOverride;
    key: "langAuto" | "langUrdu" | "langArabic" | "langEnglish" | "langMixed";
  }> = [
    { val: "auto", key: "langAuto" },
    { val: "ur", key: "langUrdu" },
    { val: "ar", key: "langArabic" },
    { val: "en", key: "langEnglish" },
    { val: "mixed", key: "langMixed" },
  ];

  return (
    <div className="min-h-dvh pb-36 pt-safe">
      <header className="sticky top-0 z-20 ks-chrome border-b border-[var(--ks-border)] px-3 py-2 flex items-center gap-1">
        <button
          type="button"
          onClick={() => popSubScreen()}
          aria-label={t(uiLang, "back")}
          className="touch-target flex items-center justify-center rounded-xl text-[var(--ks-text)]"
        >
          <ArrowLeft className="w-5 h-5 rtl-flip" />
        </button>
        <h1 className="text-base font-bold truncate">
          {t(uiLang, "ocrManagerTitle")}
        </h1>
      </header>

      <div className="max-w-3xl mx-auto px-4 pt-4 space-y-5">
        {/* Global OCR Quality & Language */}
        <section className="ks-card p-4 space-y-4">
          <div className="space-y-2">
            <label className="text-xs font-semibold block">
              {t(uiLang, "ocrQuality")}
            </label>
            <div className="grid grid-cols-3 gap-2">
              {qualityOptions.map((opt) => {
                const active = settings.ocrQuality === opt.val;
                return (
                  <button
                    key={opt.val}
                    type="button"
                    onClick={() => {
                      triggerHaptic("selection");
                      updateSettings({ ocrQuality: opt.val });
                    }}
                    className={`min-h-[46px] rounded-xl border text-xs font-semibold ${
                      active
                        ? "bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] border-[var(--ks-accent)]"
                        : "border-[var(--ks-border)]"
                    }`}
                  >
                    {t(uiLang, opt.key)}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-2">
            <label className="text-xs font-semibold block">
              {t(uiLang, "ocrLanguage")}
            </label>
            <div className="flex flex-wrap gap-2">
              {langOptions.map((opt) => {
                const active = settings.ocrLanguageOverride === opt.val;
                return (
                  <button
                    key={opt.val}
                    type="button"
                    onClick={() => {
                      triggerHaptic("selection");
                      updateSettings({ ocrLanguageOverride: opt.val });
                    }}
                    className={`min-h-[44px] px-3.5 rounded-xl border text-xs font-semibold ${
                      active
                        ? "bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] border-[var(--ks-accent)]"
                        : "border-[var(--ks-border)]"
                    }`}
                  >
                    {t(uiLang, opt.key)}
                  </button>
                );
              })}
            </div>
          </div>
        </section>

        {/* Per-Book OCR Queue & Cache */}
        {scannedBooks.length === 0 ? (
          <div className="ks-card p-8 text-center text-sm text-[var(--ks-text-muted)]">
            {t(uiLang, "ocrNoScannedBooks")}
          </div>
        ) : (
          <div className="space-y-3">
            {scannedBooks.map((book) => {
              const scannedPages = book.pages.filter((p) => p.isScanned);
              const donePages = scannedPages.filter(
                (p) => p.ocrStatus === "done"
              ).length;
              const total = scannedPages.length || book.pages.length;
              const pct = total > 0 ? Math.round((donePages / total) * 100) : 0;
              const status = ocrStatuses[book.id];
              const isRunning = Boolean(status?.isRunning);
              const isPaused = Boolean(status?.isPaused);

              const estimatedTextBytes = scannedPages.reduce(
                (acc, p) => acc + (p.text?.length || 0) * 2,
                0
              );

              return (
                <div key={book.id} className="ks-card p-4 space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h2 className="text-sm font-bold truncate">
                        {book.title}
                      </h2>
                      <p className="text-xs text-[var(--ks-text-muted)]">
                        {t(uiLang, "ocrProgressSummary", {
                          done: donePages,
                          total,
                        })}{" "}
                        · {t(uiLang, "ocrStorageUsed")}:{" "}
                        {formatBytes(estimatedTextBytes)}
                      </p>
                    </div>
                    <span className="text-xs font-mono-tabular font-bold text-[var(--ks-accent)]">
                      {pct}%
                    </span>
                  </div>

                  <div className="h-2 rounded-full bg-[var(--ks-bg-subtle)] overflow-hidden">
                    <div
                      className="h-full bg-[var(--ks-accent)] transition-all duration-300"
                      style={{ width: `${pct}%` }}
                    />
                  </div>

                  {status?.errorMessage && (
                    <div className="rounded-xl border border-[var(--ks-warning)]/40 bg-[var(--ks-warning-soft)] px-3 py-2 text-xs text-[var(--ks-warning)] font-medium">
                      {status.errorMessage}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    {donePages < total && (
                      <>
                        {isRunning && !isPaused ? (
                          <button
                            type="button"
                            onClick={() => pauseOcr(book.id)}
                            className="min-h-[44px] px-3.5 rounded-xl border border-[var(--ks-border)] text-xs font-semibold flex items-center gap-1.5"
                          >
                            <Pause className="w-3.5 h-3.5" />
                            {t(uiLang, "ocrPause")}
                          </button>
                        ) : isPaused ? (
                          <button
                            type="button"
                            onClick={() => resumeOcr(book.id)}
                            className="min-h-[44px] px-3.5 rounded-xl bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] text-xs font-semibold flex items-center gap-1.5"
                          >
                            <Play className="w-3.5 h-3.5 fill-current" />
                            {t(uiLang, "ocrResume")}
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              triggerHaptic("medium");
                              ocrAllPagesNow(book.id);
                            }}
                            className="min-h-[44px] px-3.5 rounded-xl bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] text-xs font-semibold flex items-center gap-1.5"
                          >
                            <ScanText className="w-3.5 h-3.5" />
                            {t(uiLang, "ocrAllPagesNow")}
                          </button>
                        )}

                        {isRunning && (
                          <button
                            type="button"
                            onClick={() => cancelOcr(book.id)}
                            className="min-h-[44px] px-3 rounded-xl border border-[var(--ks-border)] text-xs font-semibold flex items-center gap-1.5 text-[var(--ks-danger)]"
                          >
                            <Square className="w-3.5 h-3.5" />
                            {t(uiLang, "ocrCancel")}
                          </button>
                        )}
                      </>
                    )}

                    {donePages > 0 && (
                      <button
                        type="button"
                        onClick={async () => {
                          const cleared = await clearBookOcrCache(book.id);
                          showToast(
                            t(uiLang, "ocrCacheClearedCount", {
                              count: cleared,
                            }),
                            "info"
                          );
                        }}
                        className="min-h-[44px] px-3 rounded-xl border border-[var(--ks-border)] text-xs font-semibold flex items-center gap-1.5 text-[var(--ks-text-secondary)] ms-auto"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        {t(uiLang, "clearOcrCache")}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
