import React, { useEffect, useState } from "react";
import { Check, Loader2, X, ZoomIn, ZoomOut } from "lucide-react";
import type { OcrDiagnostics, UiLanguage } from "../types/book";
import { getPersistedPageImageDataUrl } from "../lib/pageImageCache";
import { useRegisterBackDismiss } from "../lib/backNavigation";
import { t } from "../i18n";

interface OcrReviewModalProps {
  isOpen: boolean;
  bookId: string;
  bookTitle: string;
  pageNumber: number;
  initialText: string;
  initialImageDataUrl?: string | null;
  diagnostics?: OcrDiagnostics;
  isRtlScript?: boolean;
  uiLanguage: UiLanguage;
  onSave: (reviewedText: string) => Promise<void> | void;
  onClose: () => void;
}

export const OcrReviewModal: React.FC<OcrReviewModalProps> = ({
  isOpen,
  bookId,
  bookTitle,
  pageNumber,
  initialText,
  initialImageDataUrl,
  diagnostics,
  isRtlScript = false,
  uiLanguage,
  onSave,
  onClose,
}) => {
  const [draft, setDraft] = useState(initialText);
  const [imageUrl, setImageUrl] = useState<string | null>(
    initialImageDataUrl || null
  );
  const [loadingImage, setLoadingImage] = useState(false);
  const [saving, setSaving] = useState(false);
  const [zoomed, setZoomed] = useState(false);

  useRegisterBackDismiss(isOpen, onClose);

  useEffect(() => {
    if (!isOpen) return;
    setDraft(initialText);
    setZoomed(false);
    if (initialImageDataUrl) {
      setImageUrl(initialImageDataUrl);
      setLoadingImage(false);
      return;
    }
    let cancelled = false;
    setLoadingImage(true);
    void getPersistedPageImageDataUrl(bookId, pageNumber)
      .then((url) => {
        if (!cancelled) {
          setImageUrl(url || null);
        }
      })
      .catch(() => {
        if (!cancelled) setImageUrl(null);
      })
      .finally(() => {
        if (!cancelled) setLoadingImage(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, bookId, pageNumber, initialText, initialImageDataUrl]);

  if (!isOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="ocr-review-modal-title"
      className="fixed inset-0 z-50 ks-surface flex flex-col pt-safe pb-safe"
    >
      {/* Header */}
      <header className="ks-chrome border-b border-[var(--ks-border)] px-3 sm:px-5 h-14 flex items-center justify-between gap-2 shrink-0">
        <div className="min-w-0">
          <h2
            id="ocr-review-modal-title"
            className="text-sm sm:text-base font-bold truncate"
          >
            {t(uiLanguage, "ocrReviewTitle")}
          </h2>
          <p className="text-[11px] text-[var(--ks-text-muted)] truncate">
            {bookTitle} · {t(uiLanguage, "readerScrubPage", { page: pageNumber })}
          </p>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            disabled={saving}
            onClick={async () => {
              setSaving(true);
              try {
                await onSave(draft);
              } finally {
                setSaving(false);
              }
            }}
            className="min-h-[44px] px-3.5 rounded-xl bg-[var(--ks-accent)] hover:bg-[var(--ks-accent-hover)] text-[var(--ks-accent-fg)] text-xs font-semibold flex items-center gap-1.5 disabled:opacity-60"
          >
            {saving ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Check className="w-4 h-4" />
            )}
            <span>{t(uiLanguage, "save")}</span>
          </button>

          <button
            type="button"
            onClick={onClose}
            aria-label={t(uiLanguage, "close")}
            className="touch-target flex items-center justify-center rounded-xl hover:bg-[var(--ks-bg-subtle)] text-[var(--ks-text)]"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
      </header>

      {/* Honest OCR diagnostics / Nastaliq accuracy hint */}
      <div className="px-3 sm:px-5 py-2.5 border-b border-[var(--ks-border)] bg-[var(--ks-bg-subtle)]/70 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--ks-text-secondary)] shrink-0">
        <span>{t(uiLanguage, "ocrReviewAccuracyNote")}</span>
        {diagnostics && (
          <span className="font-mono-tabular text-[var(--ks-text-muted)]">
            {diagnostics.chosenEngine} · {t(uiLanguage, "ocrDebugScore")}{" "}
            {diagnostics.qualityScore} ·{" "}
            {Math.round(
              diagnostics.meanConfidence <= 1
                ? diagnostics.meanConfidence * 100
                : diagnostics.meanConfidence
            )}
            %
          </span>
        )}
      </div>

      {/* Side-by-Side (tablet/desktop) or Stacked (phone) Review Pane */}
      <div className="flex-1 min-h-0 grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x divide-[var(--ks-border)]">
        {/* Original Photo Pane */}
        <div className="min-h-0 flex flex-col bg-[var(--ks-bg)]">
          <div className="px-3 sm:px-4 h-10 border-b border-[var(--ks-border)] flex items-center justify-between gap-2 shrink-0">
            <span className="text-xs font-semibold text-[var(--ks-text-muted)]">
              {t(uiLanguage, "ocrReviewOriginalPhoto")}
            </span>
            {imageUrl && (
              <button
                type="button"
                onClick={() => setZoomed((z) => !z)}
                className="min-h-[34px] px-2.5 rounded-lg text-[11px] font-semibold text-[var(--ks-accent)] flex items-center gap-1 hover:bg-[var(--ks-bg-subtle)]"
              >
                {zoomed ? (
                  <ZoomOut className="w-3.5 h-3.5" />
                ) : (
                  <ZoomIn className="w-3.5 h-3.5" />
                )}
                <span>{zoomed ? "100%" : "180%"}</span>
              </button>
            )}
          </div>
          <div className="flex-1 min-h-0 overflow-auto p-3 flex items-start justify-center">
            {loadingImage ? (
              <div className="py-12 flex items-center gap-2 text-xs text-[var(--ks-text-muted)]">
                <Loader2 className="w-4 h-4 animate-spin text-[var(--ks-accent)]" />
                <span>{t(uiLanguage, "toolsProcessing")}</span>
              </div>
            ) : imageUrl ? (
              <img
                src={imageUrl}
                alt={`${bookTitle} page ${pageNumber}`}
                className={`rounded-xl border border-[var(--ks-border)] shadow-xs transition-all ${
                  zoomed
                    ? "max-w-none w-[180%] h-auto"
                    : "max-w-full h-auto object-contain"
                }`}
              />
            ) : (
              <div className="py-12 px-4 text-center text-xs text-[var(--ks-text-muted)]">
                {t(uiLanguage, "ocrReviewNoImage")}
              </div>
            )}
          </div>
        </div>

        {/* Editable Extracted Text Pane */}
        <div className="min-h-0 flex flex-col bg-[var(--ks-bg-elevated)]">
          <div className="px-3 sm:px-4 h-10 border-b border-[var(--ks-border)] flex items-center justify-between shrink-0">
            <span className="text-xs font-semibold text-[var(--ks-text-muted)]">
              {t(uiLanguage, "ocrReviewExtractedText")}
            </span>
            <span className="text-[11px] font-mono-tabular text-[var(--ks-text-muted)]">
              {draft.trim().length} chars
            </span>
          </div>
          <textarea
            dir={isRtlScript ? "rtl" : "auto"}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            aria-label={t(uiLanguage, "ocrReviewExtractedText")}
            className={`flex-1 min-h-[200px] w-full resize-none bg-transparent p-4 text-[var(--ks-text)] focus:outline-none ${
              isRtlScript
                ? "font-urdu-nastaliq text-base leading-[2.8]"
                : "font-prose-en text-sm leading-relaxed"
            }`}
          />
          <div className="p-3 border-t border-[var(--ks-border)] shrink-0">
            <button
              type="button"
              disabled={saving}
              onClick={async () => {
                setSaving(true);
                try {
                  await onSave(draft);
                } finally {
                  setSaving(false);
                }
              }}
              className="w-full min-h-[48px] rounded-xl bg-[var(--ks-accent)] hover:bg-[var(--ks-accent-hover)] text-[var(--ks-accent-fg)] font-semibold text-sm flex items-center justify-center gap-2 disabled:opacity-60"
            >
              {saving ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Check className="w-4 h-4" />
              )}
              <span>{t(uiLanguage, "ocrReviewSaveBtn")}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
