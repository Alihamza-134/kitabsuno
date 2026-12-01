import React, { useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  Loader2,
  ScanText,
} from "lucide-react";
import type { OcrLanguageOverride } from "../types/book";
import { useAppStore } from "../store/useAppStore";
import { BookCoverThumb } from "../components/BookCoverThumb";
import { t } from "../i18n";
import { formatBytes, triggerHaptic } from "../lib/rtl";

export const ImportPreviewScreen: React.FC = () => {
  const draft = useAppStore((s) => s.importPreviewDraft);
  const uiLang = useAppStore((s) => s.settings.uiLanguage);
  const updateDraft = useAppStore((s) => s.updateImportPreviewDraft);
  const runDraftPage1Ocr = useAppStore((s) => s.runDraftPage1Ocr);
  const commitDraftToLibrary = useAppStore((s) => s.commitDraftToLibrary);
  const cancelDraft = useAppStore((s) => s.cancelDraft);

  const [runningOcr, setRunningOcr] = useState(false);

  if (!draft) return null;

  const langChoices: Array<{ id: OcrLanguageOverride; label: string }> = [
    { id: "auto", label: t(uiLang, "langAuto") },
    { id: "ur", label: t(uiLang, "langUrdu") },
    { id: "ar", label: t(uiLang, "langArabic") },
    { id: "en", label: t(uiLang, "langEnglish") },
  ];

  const handleTryOcr = async () => {
    if (runningOcr) return;
    triggerHaptic("medium");
    setRunningOcr(true);
    try {
      await runDraftPage1Ocr();
    } finally {
      setRunningOcr(false);
    }
  };

  return (
    <div className="min-h-dvh ks-surface flex flex-col">
      {/* Top Bar */}
      <header className="sticky top-0 z-30 ks-chrome border-b border-[var(--ks-border)] pt-safe">
        <div className="px-4 h-14 flex items-center justify-between gap-2 max-w-2xl mx-auto">
          <button
            type="button"
            onClick={cancelDraft}
            aria-label={t(uiLang, "back")}
            className="touch-target flex items-center justify-center rounded-xl"
          >
            <ArrowLeft className="w-5 h-5 rtl-flip" />
          </button>
          <h1 className="text-base font-bold truncate">
            {t(uiLang, "previewTitle")}
          </h1>
          <div className="w-12" />
        </div>
      </header>

      {/* Body */}
      <div className="flex-1 overflow-y-auto px-4 pt-4 pb-28 space-y-4 max-w-2xl mx-auto w-full">
        {/* File Header Summary */}
        <div className="ks-card p-4 flex items-center gap-3.5">
          <BookCoverThumb
            book={{
              title: draft.title,
              sourceType: draft.sourceType,
              primaryLanguage: draft.detectedLanguage,
              coverDataUrl: draft.coverDataUrl,
            }}
            className="w-16 h-24 rounded-xl"
          />
          <div className="min-w-0 flex-1 space-y-1">
            <div className="text-xs text-[var(--ks-text-muted)] truncate">
              {draft.fileName}
            </div>
            <div className="text-sm font-bold">
              {t(uiLang, "previewFileDetails", {
                type: draft.sourceType.toUpperCase(),
                size: formatBytes(draft.fileSizeBytes),
                pages: draft.pageCount,
              })}
            </div>
            <div className="text-xs text-[var(--ks-accent)] font-medium">
              {draft.isScannedDoc
                ? t(uiLang, "previewTypeScanned")
                : t(uiLang, "previewTypeText")}
            </div>
          </div>
        </div>

        {/* Editable Title & Author */}
        <div className="ks-card p-4 space-y-3">
          <div>
            <label
              htmlFor="import-title"
              className="block text-xs font-semibold text-[var(--ks-text-secondary)] mb-1"
            >
              {t(uiLang, "previewBookTitle")}
            </label>
            <input
              id="import-title"
              type="text"
              dir="auto"
              value={draft.title}
              onChange={(e) => updateDraft({ title: e.target.value })}
              className="w-full min-h-[48px] px-3.5 rounded-xl border border-[var(--ks-border-strong)] bg-[var(--ks-bg)] text-sm font-medium"
            />
          </div>

          <div>
            <label
              htmlFor="import-author"
              className="block text-xs font-semibold text-[var(--ks-text-secondary)] mb-1"
            >
              {t(uiLang, "previewBookAuthor")}
            </label>
            <input
              id="import-author"
              type="text"
              dir="auto"
              value={draft.author}
              onChange={(e) => updateDraft({ author: e.target.value })}
              className="w-full min-h-[48px] px-3.5 rounded-xl border border-[var(--ks-border-strong)] bg-[var(--ks-bg)] text-sm"
            />
          </div>
        </div>

        {/* OCR Toggle + Language Override */}
        <div className="ks-card p-4 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-sm font-semibold">
                {t(uiLang, "previewAutoOcr")}
              </div>
              <div className="text-xs text-[var(--ks-text-muted)]">
                {t(uiLang, "previewAutoOcrHint")}
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={draft.autoRunOcr}
              onClick={() => {
                triggerHaptic("selection");
                updateDraft({ autoRunOcr: !draft.autoRunOcr });
              }}
              className={`w-12 h-7 rounded-full p-1 transition-colors shrink-0 ${
                draft.autoRunOcr
                  ? "bg-[var(--ks-accent)]"
                  : "bg-[var(--ks-border-strong)]"
              }`}
            >
              <span
                className={`block w-5 h-5 rounded-full bg-white shadow transition-transform ${
                  draft.autoRunOcr
                    ? "translate-x-5 rtl:-translate-x-5"
                    : "translate-x-0"
                }`}
              />
            </button>
          </div>

          <div className="space-y-1.5">
            <div className="text-xs font-semibold text-[var(--ks-text-secondary)]">
              {t(uiLang, "previewLangOverride")}
            </div>
            <div className="grid grid-cols-4 gap-1.5">
              {langChoices.map((choice) => {
                const active = draft.languageOverride === choice.id;
                return (
                  <button
                    key={choice.id}
                    type="button"
                    onClick={() => {
                      triggerHaptic("selection");
                      updateDraft({ languageOverride: choice.id });
                    }}
                    className={`min-h-[44px] px-2 rounded-xl text-xs font-semibold border transition-colors ${
                      active
                        ? "bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] border-transparent"
                        : "bg-[var(--ks-bg)] text-[var(--ks-text-secondary)] border-[var(--ks-border)]"
                    }`}
                  >
                    {choice.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Garbled Warning */}
        {draft.hasGarbledText && (
          <div className="rounded-2xl border border-[var(--ks-warning)]/40 bg-[var(--ks-warning-soft)] p-4 space-y-3">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="w-5 h-5 text-[var(--ks-warning)] shrink-0 mt-0.5" />
              <div className="space-y-1">
                <div className="text-sm font-bold text-[var(--ks-warning)]">
                  {t(uiLang, "previewGarbledTitle")}
                </div>
                <p className="text-xs leading-relaxed text-[var(--ks-text)]">
                  {t(uiLang, "previewGarbledDesc")}
                </p>
              </div>
            </div>
            <button
              type="button"
              disabled={runningOcr}
              onClick={() => void handleTryOcr()}
              className="min-h-[48px] px-4 rounded-xl bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] text-xs font-semibold flex items-center gap-2 disabled:opacity-60"
            >
              {runningOcr ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <ScanText className="w-4 h-4" />
              )}
              <span>
                {runningOcr
                  ? t(uiLang, "previewRunningOcr")
                  : t(uiLang, "previewTryOcr")}
              </span>
            </button>
          </div>
        )}

        {/* 5-Line Extracted Sample */}
        <div className="ks-card p-4 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-[var(--ks-text-secondary)]">
              {t(uiLang, "previewSampleTitle")}
            </span>
            {draft.sourceType === "pdf" && !draft.hasGarbledText && (
              <button
                type="button"
                disabled={runningOcr}
                onClick={() => void handleTryOcr()}
                className="min-h-[36px] px-2.5 rounded-lg text-xs font-semibold text-[var(--ks-accent)] hover:bg-[var(--ks-accent-soft)] flex items-center gap-1"
              >
                {runningOcr && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>{t(uiLang, "previewTryOcr")}</span>
              </button>
            )}
          </div>

          {draft.sampleLines.length > 0 ? (
            <div className="space-y-2 text-sm leading-relaxed" dir="auto">
              {draft.sampleLines.slice(0, 5).map((ln, idx) => (
                <p
                  key={idx}
                  className={
                    /[\u0600-\u06FF]/.test(ln)
                      ? "font-urdu-nastaliq text-base"
                      : "font-prose-en"
                  }
                >
                  {ln}
                </p>
              ))}
            </div>
          ) : (
            <p className="text-xs text-[var(--ks-text-muted)]">
              {t(uiLang, "readerNoPageText")}
            </p>
          )}
        </div>
      </div>

      {/* Sticky Bottom Actions */}
      <div className="fixed bottom-0 inset-x-0 z-30 ks-chrome border-t border-[var(--ks-border)] pb-safe">
        <div className="px-4 py-3 flex items-center gap-2.5 max-w-2xl mx-auto">
          <button
            type="button"
            onClick={cancelDraft}
            className="min-h-[48px] px-4 rounded-xl border border-[var(--ks-border-strong)] text-sm font-semibold"
          >
            {t(uiLang, "cancel")}
          </button>
          <button
            type="button"
            onClick={() => {
              triggerHaptic("medium");
              void commitDraftToLibrary();
            }}
            className="flex-1 min-h-[48px] px-5 rounded-xl bg-[var(--ks-accent)] hover:bg-[var(--ks-accent-hover)] text-[var(--ks-accent-fg)] text-sm font-semibold flex items-center justify-center gap-2"
          >
            <Check className="w-4 h-4" />
            <span>{t(uiLang, "previewAddBtn")}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
