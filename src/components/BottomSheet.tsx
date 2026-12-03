import React, { useEffect } from "react";
import { X } from "lucide-react";
import { useRegisterBackDismiss } from "../lib/backNavigation";

interface BottomSheetProps {
  isOpen: boolean;
  onClose: () => void;
  title?: string;
  closeLabel?: string;
  children: React.ReactNode;
  maxHeightClass?: string;
}

export const BottomSheet: React.FC<BottomSheetProps> = ({
  isOpen,
  onClose,
  title,
  closeLabel = "Close",
  children,
  maxHeightClass = "max-h-[86dvh]",
}) => {
  useRegisterBackDismiss(isOpen, onClose);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-4 bg-black/50 backdrop-blur-[2px] ks-fade-enter"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={title || closeLabel}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className={`w-full sm:max-w-lg ${maxHeightClass} flex flex-col rounded-t-[22px] sm:rounded-[22px] border border-[var(--ks-border)] bg-[var(--ks-bg-elevated)] text-[var(--ks-text)] shadow-[var(--ks-shadow-float)] ks-sheet-enter overflow-hidden`}
      >
        <div className="pt-2.5 pb-1 flex justify-center shrink-0">
          <span
            aria-hidden="true"
            className="w-10 h-1.5 rounded-full bg-[var(--ks-border-strong)]"
          />
        </div>

        {title && (
          <div className="px-4 pb-2.5 border-b border-[var(--ks-border)] flex items-center justify-between gap-2 shrink-0">
            <h2 className="text-base font-semibold truncate">{title}</h2>
            <button
              type="button"
              onClick={onClose}
              aria-label={closeLabel}
              className="touch-target flex items-center justify-center rounded-xl text-[var(--ks-text-muted)] hover:bg-[var(--ks-bg-subtle)] transition-colors"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        )}

        <div className="overflow-y-auto overscroll-contain px-4 pb-safe pt-3 flex-1">
          <div className="pb-5">{children}</div>
        </div>
      </div>
    </div>
  );
};
