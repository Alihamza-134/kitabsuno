import React, { useState } from "react";
import { AlertCircle, Eye, EyeOff, Lock, X } from "lucide-react";
import type { UiLanguage } from "../types/book";
import { t } from "../lib/i18n";
import { useRegisterBackDismiss } from "../lib/backNavigation";

interface PdfPasswordModalProps {
  isOpen: boolean;
  fileName: string;
  incorrectPassword: boolean;
  uiLanguage: UiLanguage;
  onUnlock: (password: string) => void;
  onCancel: () => void;
}

export const PdfPasswordModal: React.FC<PdfPasswordModalProps> = ({
  isOpen,
  fileName,
  incorrectPassword,
  uiLanguage,
  onUnlock,
  onCancel,
}) => {
  useRegisterBackDismiss(isOpen, onCancel);
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);

  if (!isOpen) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!password) return;
    onUnlock(password);
    setPassword("");
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="pdf-pass-title"
    >
      <div className="w-full max-w-md rounded-2xl bg-white dark:bg-[#141922] border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-lg bg-amber-50 dark:bg-amber-900/30 border border-amber-200 dark:border-amber-800 flex items-center justify-center text-amber-700 dark:text-amber-300">
              <Lock className="w-4 h-4" />
            </div>
            <div>
              <h2
                id="pdf-pass-title"
                className="text-sm font-semibold text-slate-900 dark:text-slate-100"
              >
                {t(uiLanguage, "passwordRequiredTitle")}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 truncate max-w-[240px]">
                {fileName}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onCancel}
            aria-label={t(uiLanguage, "cancel")}
            className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          {incorrectPassword && (
            <div
              role="alert"
              className="rounded-lg border border-red-200 dark:border-red-900/50 bg-red-50 dark:bg-red-950/30 px-3 py-2 text-xs text-red-700 dark:text-red-300 flex items-center gap-2"
            >
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>Incorrect password. Please check and try again.</span>
            </div>
          )}

          <div>
            <label
              htmlFor="pdf-password-input"
              className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
            >
              Enter PDF password to open locally
            </label>
            <div className="relative">
              <input
                id="pdf-password-input"
                type={showPassword ? "text" : "password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoFocus
                placeholder="PDF password..."
                className="w-full min-h-[42px] pl-3.5 pr-10 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm text-slate-900 dark:text-slate-100"
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? "Hide password" : "Show password"}
                className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
              >
                {showPassword ? (
                  <EyeOff className="w-4 h-4" />
                ) : (
                  <Eye className="w-4 h-4" />
                )}
              </button>
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onCancel}
              className="min-h-[40px] px-4 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300"
            >
              {t(uiLanguage, "cancel")}
            </button>
            <button
              type="submit"
              disabled={!password}
              className="min-h-[40px] px-4 rounded-lg bg-[#0F766E] hover:bg-[#0D625B] text-white text-xs font-semibold disabled:opacity-50"
            >
              {t(uiLanguage, "unlockPdf")}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
