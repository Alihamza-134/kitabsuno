import React, { useEffect, useState } from "react";
import {
  ArrowLeft,
  Brain,
  Check,
  Database,
  Plus,
  RotateCcw,
  Trash2,
} from "lucide-react";
import type { MonolingualCode } from "../types/book";
import {
  addManualOcrCorrection,
  learnWordPronunciationRule,
  loadAdaptiveProfile,
  removeOcrCorrection,
  removeWordRule,
  resetAdaptiveLearning,
  setAdaptiveLearningEnabled,
  type AdaptiveLearningProfile,
} from "../lib/adaptiveLearning";
import {
  clearOfflineAudioCache,
  getOfflineAudioCacheCount,
} from "../lib/storage";

interface SelfLearningPanelProps {
  prefilledWord?: string;
  onBack?: () => void;
  onRulesChanged?: () => void;
}

export const SelfLearningPanel: React.FC<SelfLearningPanelProps> = ({
  prefilledWord = "",
  onBack,
  onRulesChanged,
}) => {
  const [profile, setProfile] = useState<AdaptiveLearningProfile>(() =>
    loadAdaptiveProfile()
  );
  const [audioCacheCount, setAudioCacheCount] = useState<number>(0);

  const [wordInput, setWordInput] = useState(prefilledWord);
  const [forcedScript, setForcedScript] = useState<"" | MonolingualCode>("");
  const [spokenAsInput, setSpokenAsInput] = useState("");
  const [wrongOcrInput, setWrongOcrInput] = useState("");
  const [correctOcrInput, setCorrectOcrInput] = useState("");
  const [feedbackMsg, setFeedbackMsg] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);

  useEffect(() => {
    if (prefilledWord) {
      setWordInput(prefilledWord);
    }
  }, [prefilledWord]);

  useEffect(() => {
    void getOfflineAudioCacheCount().then(setAudioCacheCount);
  }, []);

  const refreshProfile = (next?: AdaptiveLearningProfile) => {
    setProfile(next || loadAdaptiveProfile());
    onRulesChanged?.();
  };

  const handleToggleEnabled = () => {
    const next = setAdaptiveLearningEnabled(!profile.enabled);
    refreshProfile(next);
  };

  const handleAddWordRule = (e: React.FormEvent) => {
    e.preventDefault();
    if (!wordInput.trim() || (!forcedScript && !spokenAsInput.trim())) return;
    const next = learnWordPronunciationRule({
      word: wordInput.trim(),
      forcedScript: forcedScript || undefined,
      spokenAs: spokenAsInput.trim() || undefined,
    });
    refreshProfile(next);
    setWordInput("");
    setForcedScript("");
    setSpokenAsInput("");
    setFeedbackMsg("Saved pronunciation rule for future reading.");
  };

  const handleAddOcrRule = (e: React.FormEvent) => {
    e.preventDefault();
    if (!wrongOcrInput.trim() || !correctOcrInput.trim()) return;
    const next = addManualOcrCorrection(
      wrongOcrInput.trim(),
      correctOcrInput.trim()
    );
    refreshProfile(next);
    setWrongOcrInput("");
    setCorrectOcrInput("");
    setFeedbackMsg("Saved auto-fix rule for future OCR scans.");
  };

  const handleClearAudioCache = async () => {
    await clearOfflineAudioCache();
    setAudioCacheCount(0);
    setFeedbackMsg("Cleared offline audio cache.");
  };

  const handleReset = () => {
    const fresh = resetAdaptiveLearning();
    refreshProfile(fresh);
    setConfirmReset(false);
    setFeedbackMsg("Reset learned rules and timing back to defaults.");
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-200 dark:border-slate-800">
        <div className="flex items-center gap-2 min-w-0">
          {onBack && (
            <button
              type="button"
              onClick={onBack}
              aria-label="Back"
              className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
          )}
          <div className="flex items-center gap-2 min-w-0">
            <Brain className="w-4 h-4 text-teal-700 dark:text-teal-400 shrink-0" />
            <h2 className="text-base font-semibold truncate">
              Self-Learning Intelligence
            </h2>
          </div>
        </div>

        <button
          type="button"
          onClick={handleToggleEnabled}
          aria-pressed={profile.enabled}
          className={`min-h-[34px] px-3 rounded-lg text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap transition-colors ${
            profile.enabled
              ? "bg-teal-700 text-white dark:bg-teal-500 dark:text-slate-950"
              : "border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300"
          }`}
        >
          {profile.enabled && <Check className="w-3.5 h-3.5" />}
          <span>{profile.enabled ? "Active" : "Paused"}</span>
        </button>
      </div>

      <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
        KitabSuno learns on this device from your OCR text edits, word
        pronunciation rules, and speech timing so future pages read cleaner and
        stay in sync automatically.
      </p>

      {/* Learned Metrics */}
      <div className="grid grid-cols-2 gap-2">
        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0D1117] p-2.5">
          <div className="text-[11px] text-slate-500 dark:text-slate-400">
            Edits Learned
          </div>
          <div className="text-base font-semibold font-mono-tabular text-slate-900 dark:text-white">
            {profile.stats.editsLearned}
          </div>
        </div>
        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0D1117] p-2.5">
          <div className="text-[11px] text-slate-500 dark:text-slate-400">
            Auto-Fixes Applied
          </div>
          <div className="text-base font-semibold font-mono-tabular text-teal-700 dark:text-teal-400">
            {profile.stats.autoFixesApplied}
          </div>
        </div>
        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0D1117] p-2.5">
          <div className="text-[11px] text-slate-500 dark:text-slate-400">
            Words Taught
          </div>
          <div className="text-base font-semibold font-mono-tabular text-slate-900 dark:text-white">
            {profile.wordRules.length}
          </div>
        </div>
        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0D1117] p-2.5">
          <div className="text-[11px] text-slate-500 dark:text-slate-400">
            Offline Recoveries
          </div>
          <div className="text-base font-semibold font-mono-tabular text-slate-900 dark:text-white">
            {profile.stats.offlineRecoveries}
          </div>
        </div>
      </div>

      {/* Speech Timing Calibration */}
      <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-3 space-y-2">
        <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
          Learned Highlight Speed Calibration
        </div>
        <div className="grid grid-cols-3 gap-2 text-xs">
          {(
            [
              { code: "ur", label: "Urdu" },
              { code: "ar", label: "Arabic" },
              { code: "en", label: "English" },
            ] as const
          ).map((item) => (
            <div
              key={item.code}
              className="rounded-md bg-slate-50 dark:bg-[#0D1117] px-2.5 py-1.5 flex items-center justify-between"
            >
              <span className="text-slate-500 dark:text-slate-400">
                {item.label}
              </span>
              <span className="font-mono-tabular font-semibold text-slate-900 dark:text-white">
                {(profile.timingFactors[item.code] || 1).toFixed(2)}x
              </span>
            </div>
          ))}
        </div>
      </div>

      {feedbackMsg && (
        <div className="rounded-lg border border-teal-300/70 dark:border-teal-800/70 bg-teal-50/80 dark:bg-teal-950/40 px-3 py-2 text-xs text-teal-900 dark:text-teal-200 flex items-center justify-between gap-2">
          <span>{feedbackMsg}</span>
          <button
            type="button"
            onClick={() => setFeedbackMsg(null)}
            className="text-[11px] underline shrink-0"
          >
            Hide
          </button>
        </div>
      )}

      {/* Teach Word Pronunciation / Language Tag */}
      <form
        onSubmit={handleAddWordRule}
        className="rounded-lg border border-slate-200 dark:border-slate-800 p-3 space-y-2.5"
      >
        <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
          Teach Word Pronunciation (Talaffuz)
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <input
            type="text"
            dir="auto"
            value={wordInput}
            onChange={(e) => setWordInput(e.target.value)}
            placeholder="Word as written..."
            className="min-h-[38px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0D1117] text-xs"
          />
          <select
            value={forcedScript}
            onChange={(e) =>
              setForcedScript(e.target.value as "" | MonolingualCode)
            }
            className="min-h-[38px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0D1117] text-xs"
          >
            <option value="">Language: Auto-detect</option>
            <option value="ar">Force Arabic (ar-SA)</option>
            <option value="ur">Force Urdu (ur-PK)</option>
            <option value="en">Force English (en-US)</option>
          </select>
        </div>
        <div className="flex gap-2">
          <input
            type="text"
            dir="auto"
            value={spokenAsInput}
            onChange={(e) => setSpokenAsInput(e.target.value)}
            placeholder="Optional: speak as (e.g. with harakat or spelling)"
            className="flex-1 min-h-[38px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0D1117] text-xs"
          />
          <button
            type="submit"
            disabled={
              !wordInput.trim() || (!forcedScript && !spokenAsInput.trim())
            }
            className="min-h-[38px] px-3 rounded-lg bg-teal-700 hover:bg-teal-800 dark:bg-teal-500 dark:text-slate-950 text-white text-xs font-semibold flex items-center gap-1 disabled:opacity-40 shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Save</span>
          </button>
        </div>
      </form>

      {/* Manual OCR Fix Rule */}
      <form
        onSubmit={handleAddOcrRule}
        className="rounded-lg border border-slate-200 dark:border-slate-800 p-3 space-y-2.5"
      >
        <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
          Add Auto-Fix Rule for Future Scans
        </div>
        <div className="flex flex-col sm:flex-row gap-2">
          <input
            type="text"
            dir="auto"
            value={wrongOcrInput}
            onChange={(e) => setWrongOcrInput(e.target.value)}
            placeholder="Mistaken word..."
            className="flex-1 min-h-[38px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0D1117] text-xs"
          />
          <input
            type="text"
            dir="auto"
            value={correctOcrInput}
            onChange={(e) => setCorrectOcrInput(e.target.value)}
            placeholder="Correct word..."
            className="flex-1 min-h-[38px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0D1117] text-xs"
          />
          <button
            type="submit"
            disabled={!wrongOcrInput.trim() || !correctOcrInput.trim()}
            className="min-h-[38px] px-3 rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-950 text-xs font-semibold shrink-0 disabled:opacity-40"
          >
            Add Fix
          </button>
        </div>
      </form>

      {/* Active Word Pronunciation Rules */}
      {profile.wordRules.length > 0 && (
        <div className="space-y-1.5">
          <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">
            Taught Words ({profile.wordRules.length})
          </div>
          <div className="max-h-36 overflow-y-auto desk-scroll space-y-1">
            {profile.wordRules.map((rule) => (
              <div
                key={rule.id}
                className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0D1117] text-xs"
              >
                <div className="min-w-0 truncate">
                  <span dir="auto" className="font-semibold">
                    {rule.word}
                  </span>
                  {rule.forcedScript && (
                    <span className="ml-1.5 text-[11px] uppercase text-teal-700 dark:text-teal-400 font-mono-tabular">
                      {rule.forcedScript}
                    </span>
                  )}
                  {rule.spokenAs && (
                    <span
                      dir="auto"
                      className="ml-1.5 text-[11px] text-slate-500 dark:text-slate-400"
                    >
                      → {rule.spokenAs}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => refreshProfile(removeWordRule(rule.id))}
                  aria-label={`Remove rule for ${rule.word}`}
                  className="min-h-[30px] min-w-[30px] flex items-center justify-center rounded-md text-slate-400 hover:text-red-600 dark:hover:text-red-400"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Learned OCR Corrections */}
      {profile.ocrCorrections.length > 0 && (
        <div className="space-y-1.5">
          <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">
            Learned OCR Auto-Fixes ({profile.ocrCorrections.length})
          </div>
          <div className="max-h-36 overflow-y-auto desk-scroll space-y-1">
            {profile.ocrCorrections.map((rule) => (
              <div
                key={rule.id}
                className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0D1117] text-xs"
              >
                <div className="min-w-0 truncate" dir="auto">
                  <span className="line-through text-slate-400">
                    {rule.wrong}
                  </span>
                  <span className="mx-1.5 text-slate-400">→</span>
                  <span className="font-semibold text-slate-900 dark:text-white">
                    {rule.correct}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => refreshProfile(removeOcrCorrection(rule.id))}
                  aria-label={`Remove OCR correction ${rule.wrong}`}
                  className="min-h-[30px] min-w-[30px] flex items-center justify-center rounded-md text-slate-400 hover:text-red-600 dark:hover:text-red-400"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Offline Audio Cache & Reset */}
      <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2">
        <div className="flex items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-1.5 text-slate-600 dark:text-slate-400">
            <Database className="w-3.5 h-3.5 text-teal-700 dark:text-teal-400" />
            <span>
              Offline Voice Cache:{" "}
              <strong className="font-mono-tabular text-slate-900 dark:text-white">
                {audioCacheCount}
              </strong>{" "}
              clips
            </span>
          </div>
          {audioCacheCount > 0 && (
            <button
              type="button"
              onClick={handleClearAudioCache}
              className="text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-red-600 dark:hover:text-red-400"
            >
              Clear Cache
            </button>
          )}
        </div>

        <div className="flex items-center justify-between gap-2">
          {confirmReset ? (
            <div className="flex items-center gap-2 w-full">
              <button
                type="button"
                onClick={handleReset}
                className="flex-1 min-h-[36px] rounded-lg bg-red-600 text-white text-xs font-semibold"
              >
                Confirm Reset
              </button>
              <button
                type="button"
                onClick={() => setConfirmReset(false)}
                className="min-h-[36px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 text-xs"
              >
                Cancel
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmReset(true)}
              className="w-full min-h-[36px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-slate-600 dark:text-slate-300 flex items-center justify-center gap-1.5"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Reset Learned Rules</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
