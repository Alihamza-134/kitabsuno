import React, { useEffect, useState } from "react";
import {
  BookMarked,
  HardDrive,
  Plus,
  Sparkles,
  Trash2,
  Wand2,
  X,
} from "lucide-react";
import type { LanguageCode, MonolingualCode } from "../types/book";
import {
  addManualOcrCorrection,
  learnWordPronunciationRule,
  loadAdaptiveProfile,
  removeOcrCorrection,
  removeWordRule,
  resetAdaptiveLearning,
  type AdaptiveLearningProfile,
} from "../lib/adaptiveLearning";
import {
  clearOcrCacheForAllBooks,
  getStorageUsageEstimate,
  type StorageUsageSummary,
} from "../lib/storage";

interface SelfLearningPanelProps {
  isOpen: boolean;
  initialWrittenWord?: string;
  initialWrongOcrWord?: string;
  initialLanguage?: LanguageCode;
  onClose: () => void;
  onRulesChanged: () => void;
  onApplyOcrFixToCurrentBook?: (wrongText: string, rightText: string) => void;
}

export const SelfLearningPanel: React.FC<SelfLearningPanelProps> = ({
  isOpen,
  initialWrittenWord = "",
  initialWrongOcrWord = "",
  initialLanguage = "ur",
  onClose,
  onRulesChanged,
  onApplyOcrFixToCurrentBook,
}) => {
  const [profile, setProfile] = useState<AdaptiveLearningProfile>(() =>
    loadAdaptiveProfile()
  );
  const [storageSummary, setStorageSummary] =
    useState<StorageUsageSummary | null>(null);
  const [clearingOcr, setClearingOcr] = useState(false);

  const [writtenWord, setWrittenWord] = useState(initialWrittenWord);
  const [spokenAs, setSpokenAs] = useState("");
  const [forcedScript, setForcedScript] = useState<MonolingualCode | "auto">(
    initialLanguage === "ar"
      ? "ar"
      : initialLanguage === "en"
        ? "en"
        : "ur"
  );

  const [ocrWrong, setOcrWrong] = useState(initialWrongOcrWord);
  const [ocrRight, setOcrRight] = useState("");

  useEffect(() => {
    if (!isOpen) return;
    setProfile(loadAdaptiveProfile());
    setWrittenWord(initialWrittenWord);
    setOcrWrong(initialWrongOcrWord);
    void getStorageUsageEstimate().then(setStorageSummary);
  }, [isOpen, initialWrittenWord, initialWrongOcrWord]);

  if (!isOpen) return null;

  const refreshState = () => {
    setProfile(loadAdaptiveProfile());
    onRulesChanged();
  };

  const handleSaveWordRule = (e: React.FormEvent) => {
    e.preventDefault();
    if (!writtenWord.trim()) return;
    learnWordPronunciationRule({
      word: writtenWord.trim(),
      spokenAs: spokenAs.trim() || undefined,
      forcedScript: forcedScript === "auto" ? undefined : forcedScript,
    });
    setWrittenWord("");
    setSpokenAs("");
    refreshState();
  };

  const handleSaveOcrCorrection = (e: React.FormEvent) => {
    e.preventDefault();
    if (!ocrWrong.trim() || !ocrRight.trim()) return;
    const wrong = ocrWrong.trim();
    const right = ocrRight.trim();
    addManualOcrCorrection(wrong, right);
    onApplyOcrFixToCurrentBook?.(wrong, right);
    setOcrWrong("");
    setOcrRight("");
    refreshState();
  };

  const handleClearOcrCache = async () => {
    setClearingOcr(true);
    try {
      await clearOcrCacheForAllBooks();
      const updated = await getStorageUsageEstimate();
      setStorageSummary(updated);
      onRulesChanged();
    } finally {
      setClearingOcr(false);
    }
  };

  const formatBytes = (bytes: number) => {
    if (!bytes) return "0 MB";
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-3 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="self-learning-title"
    >
      <div className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#141922] shadow-2xl flex flex-col">
        <div className="sticky top-0 z-10 px-5 py-4 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-[#141922]/95 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-teal-50 dark:bg-teal-900/30 border border-teal-200 dark:border-teal-800 flex items-center justify-center text-[#0F766E] dark:text-teal-300">
              <BookMarked className="w-4 h-4" />
            </div>
            <div>
              <h2
                id="self-learning-title"
                className="text-sm font-semibold text-slate-900 dark:text-slate-100"
              >
                Pronunciation Dictionary & Local Fixes
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Saved locally on your device · Applied automatically during speech & OCR
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close dictionary"
            className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-5">
          {/* Pronunciation Dictionary */}
          <section className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-[#0F766E]" />
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-700 dark:text-slate-200">
                Pronunciation Dictionary ({profile.wordRules.length})
              </h3>
            </div>

            <form
              onSubmit={handleSaveWordRule}
              className="grid grid-cols-1 sm:grid-cols-12 gap-2"
            >
              <input
                type="text"
                dir="auto"
                value={writtenWord}
                onChange={(e) => setWrittenWord(e.target.value)}
                placeholder="Written word (e.g. صلوٰۃ or Dr.)"
                className="sm:col-span-4 min-h-[38px] px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
              />
              <input
                type="text"
                dir="auto"
                value={spokenAs}
                onChange={(e) => setSpokenAs(e.target.value)}
                placeholder="Pronounce as (e.g. صلات or Doctor)"
                className="sm:col-span-4 min-h-[38px] px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
              />
              <select
                value={forcedScript}
                onChange={(e) =>
                  setForcedScript(e.target.value as MonolingualCode | "auto")
                }
                aria-label="Voice language for word"
                className="sm:col-span-2 min-h-[38px] px-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
              >
                <option value="ur">Urdu</option>
                <option value="ar">Arabic</option>
                <option value="en">English</option>
                <option value="auto">Auto</option>
              </select>
              <button
                type="submit"
                className="sm:col-span-2 min-h-[38px] px-3 rounded-lg bg-[#0F766E] hover:bg-[#0D625B] text-white text-xs font-semibold flex items-center justify-center gap-1"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add</span>
              </button>
            </form>

            {profile.wordRules.length > 0 && (
              <div className="space-y-1.5 max-h-40 overflow-y-auto">
                {profile.wordRules.map((rule) => (
                  <div
                    key={rule.id}
                    className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-slate-50 dark:bg-slate-900/60 text-xs"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span dir="auto" className="font-semibold truncate">
                        {rule.word}
                      </span>
                      <span className="text-slate-400">→</span>
                      <span
                        dir="auto"
                        className="text-[#0F766E] dark:text-teal-300 truncate"
                      >
                        {rule.spokenAs || "Keep text"}
                      </span>
                      {rule.forcedScript && (
                        <span className="px-1.5 py-0.5 rounded bg-slate-200 dark:bg-slate-800 text-[10px] uppercase">
                          {rule.forcedScript}
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        removeWordRule(rule.id);
                        refreshState();
                      }}
                      aria-label={`Remove ${rule.word}`}
                      className="text-slate-400 hover:text-red-600 p-1"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* OCR Auto-Fixes */}
          <section className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
            <div className="flex items-center gap-2">
              <Wand2 className="w-4 h-4 text-[#0F766E]" />
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-700 dark:text-slate-200">
                OCR Word Auto-Corrections ({profile.ocrCorrections.length})
              </h3>
            </div>

            <form
              onSubmit={handleSaveOcrCorrection}
              className="grid grid-cols-1 sm:grid-cols-12 gap-2"
            >
              <input
                type="text"
                dir="auto"
                value={ocrWrong}
                onChange={(e) => setOcrWrong(e.target.value)}
                placeholder="Misread OCR text..."
                className="sm:col-span-5 min-h-[38px] px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
              />
              <input
                type="text"
                dir="auto"
                value={ocrRight}
                onChange={(e) => setOcrRight(e.target.value)}
                placeholder="Corrected word..."
                className="sm:col-span-5 min-h-[38px] px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
              />
              <button
                type="submit"
                className="sm:col-span-2 min-h-[38px] px-3 rounded-lg bg-[#0F766E] hover:bg-[#0D625B] text-white text-xs font-semibold flex items-center justify-center gap-1"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Fix</span>
              </button>
            </form>

            {profile.ocrCorrections.length > 0 && (
              <div className="space-y-1.5 max-h-36 overflow-y-auto">
                {profile.ocrCorrections.map((c) => (
                  <div
                    key={c.id}
                    className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-slate-50 dark:bg-slate-900/60 text-xs"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span dir="auto" className="line-through text-slate-400 truncate">
                        {c.wrong}
                      </span>
                      <span className="text-slate-400">→</span>
                      <span
                        dir="auto"
                        className="font-medium text-emerald-700 dark:text-emerald-300 truncate"
                      >
                        {c.correct}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        removeOcrCorrection(c.id);
                        refreshState();
                      }}
                      aria-label={`Remove ${c.wrong}`}
                      className="text-slate-400 hover:text-red-600 p-1"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Local Storage & OCR Cache Management */}
          <section className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <HardDrive className="w-4 h-4 text-slate-500 mt-0.5 shrink-0" />
              <div className="text-xs">
                <p className="font-semibold text-slate-900 dark:text-slate-100">
                  Local Storage & OCR Cache
                </p>
                <p className="text-slate-500 dark:text-slate-400 mt-0.5">
                  {storageSummary
                    ? `${storageSummary.bookCount} book(s) · ${storageSummary.ocrCachedPages} OCR pages cached · ${formatBytes(storageSummary.usedBytes)} used`
                    : "Calculating local storage..."}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={clearingOcr}
                onClick={() => void handleClearOcrCache()}
                className="min-h-[36px] px-3 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
              >
                {clearingOcr ? "Clearing..." : "Clear OCR Cache"}
              </button>
              <button
                type="button"
                onClick={() => {
                  resetAdaptiveLearning();
                  refreshState();
                }}
                className="min-h-[36px] px-3 rounded-lg border border-red-200 dark:border-red-900/50 text-xs font-medium text-red-700 dark:text-red-300"
              >
                Reset Rules
              </button>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
};
