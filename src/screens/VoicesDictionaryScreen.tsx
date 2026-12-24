import React, { useRef, useState } from "react";
import {
  ArrowLeft,
  Check,
  Download,
  ExternalLink,
  Plus,
  RefreshCw,
  Trash2,
  Upload,
  Volume2,
} from "lucide-react";
import type { MonolingualCode, UnifiedVoiceOption } from "../types/book";
import { useAppStore } from "../store/useAppStore";
import { useDeviceVoices } from "../hooks/useDeviceVoices";
import {
  getBcp47ForLanguage,
  hasNativeAndroidTts,
  openDeviceTtsSettings,
} from "../lib/ttsEngine";
import {
  addManualOcrCorrection,
  exportAdaptiveDictionaryJson,
  exportTrainingPairsBundleJson,
  importAdaptiveDictionaryJson,
  learnWordPronunciationRule,
  loadAdaptiveProfile,
  loadTrainingPairs,
  removeOcrCorrection,
  removeWordRule,
  setAutoApplyRepeatedFixes,
} from "../lib/adaptiveLearning";
import { saveBlobAsFile } from "../lib/storage";
import { triggerHaptic } from "../lib/rtl";
import { t } from "../i18n";

function previewSampleText(code: MonolingualCode | "other"): string {
  if (code === "ur") return "Urdu voice audio is coming soon in KitabSuno.";
  if (code === "ar") return "كتاب سنو يقرأ كتبك بصوت واضح.";
  return "KitabSuno reads your books aloud offline.";
}

function speakSampleDirect(
  text: string,
  langTag: string,
  voiceName: string,
  rate: number,
  pitch: number
) {
  const bridge = (
    window as unknown as {
      KitabSunoNativeTts?: {
        speak?: (
          id: string,
          t: string,
          lang: string,
          voice: string,
          r: number,
          p: number,
          v: number,
          mode: number
        ) => boolean;
      };
    }
  ).KitabSunoNativeTts;

  if (hasNativeAndroidTts() && bridge?.speak) {
    bridge.speak(
      `preview_${Date.now()}`,
      text,
      langTag,
      voiceName,
      rate,
      pitch,
      1.0,
      0
    );
    return;
  }

  if (typeof window !== "undefined" && "speechSynthesis" in window) {
    window.speechSynthesis.cancel();
    const utt = new SpeechSynthesisUtterance(text);
    const match = window.speechSynthesis
      .getVoices()
      .find((v) => v.name === voiceName);
    if (match) {
      utt.voice = match;
      utt.lang = match.lang;
    } else {
      utt.lang = langTag;
    }
    utt.rate = rate;
    utt.pitch = pitch;
    window.speechSynthesis.speak(utt);
  }
}

export const VoicesDictionaryScreen: React.FC = () => {
  const uiLang = useAppStore((s) => s.settings.uiLanguage);
  const settings = useAppStore((s) => s.settings);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const popSubScreen = useAppStore((s) => s.popSubScreen);
  const showToast = useAppStore((s) => s.showToast);
  const syncPronunciationDictionaryToFolder = useAppStore(
    (s) => s.syncPronunciationDictionaryToFolder
  );

  const { voiceStatus, checkingVoices, recheckVoices } = useDeviceVoices();

  const [adaptiveProfile, setAdaptiveProfile] = useState(() =>
    loadAdaptiveProfile()
  );
  const [trainingPairCount] = useState(() => loadTrainingPairs().length);
  const wordRules = adaptiveProfile.wordRules;
  const ocrCorrections = adaptiveProfile.ocrCorrections;

  const [originalWord, setOriginalWord] = useState("");
  const [spokenAs, setSpokenAs] = useState("");
  const [forcedScript, setForcedScript] = useState<MonolingualCode>("en");
  const [ocrWrong, setOcrWrong] = useState("");
  const [ocrCorrect, setOcrCorrect] = useState("");
  const dictImportRef = useRef<HTMLInputElement | null>(null);

  const handlePreviewVoice = (voice: UnifiedVoiceOption) => {
    triggerHaptic("light");
    const sample = previewSampleText(voice.languageCode);
    speakSampleDirect(
      sample,
      voice.lang || getBcp47ForLanguage(voice.languageCode === "other" ? "en" : voice.languageCode),
      voice.name,
      settings.playbackRate,
      settings.pitch
    );
  };

  const handleAddRule = (e: React.FormEvent) => {
    e.preventDefault();
    if (!originalWord.trim() || !spokenAs.trim()) return;
    triggerHaptic("medium");
    const next = learnWordPronunciationRule({
      word: originalWord.trim(),
      spokenAs: spokenAs.trim(),
      forcedScript,
    });
    setAdaptiveProfile(next);
    setOriginalWord("");
    setSpokenAs("");
    void syncPronunciationDictionaryToFolder();
    showToast(t(uiLang, "wordPronunciationSaved"), "success");
  };

  const handleDeleteRule = (id: string) => {
    triggerHaptic("light");
    const next = removeWordRule(id);
    setAdaptiveProfile(next);
    void syncPronunciationDictionaryToFolder();
  };

  const handleAddOcrFix = (e: React.FormEvent) => {
    e.preventDefault();
    if (!ocrWrong.trim() || !ocrCorrect.trim()) return;
    triggerHaptic("medium");
    const next = addManualOcrCorrection(ocrWrong.trim(), ocrCorrect.trim());
    setAdaptiveProfile(next);
    setOcrWrong("");
    setOcrCorrect("");
    void syncPronunciationDictionaryToFolder();
  };

  const handleDeleteOcrFix = (id: string) => {
    triggerHaptic("light");
    const next = removeOcrCorrection(id);
    setAdaptiveProfile(next);
    void syncPronunciationDictionaryToFolder();
  };

  const handleExportDictionary = async () => {
    const json = exportAdaptiveDictionaryJson();
    await saveBlobAsFile(
      "kitabsuno-dictionary.json",
      new Blob([json], { type: "application/json;charset=utf-8" })
    );
  };

  const handleExportTrainingPairs = async () => {
    const json = exportTrainingPairsBundleJson();
    await saveBlobAsFile(
      "kitabsuno-training-pairs.json",
      new Blob([json], { type: "application/json;charset=utf-8" })
    );
  };

  const handleImportDictionary = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      const res = importAdaptiveDictionaryJson(text);
      setAdaptiveProfile(loadAdaptiveProfile());
      void syncPronunciationDictionaryToFolder();
      showToast(
        t(uiLang, "dictImportedToast", {
          corrections: res.importedCorrections,
          rules: res.importedWordRules,
        }),
        "success"
      );
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Invalid dictionary JSON",
        "error"
      );
    }
  };

  const handleTestRule = (text: string, script: MonolingualCode = "ur") => {
    triggerHaptic("selection");
    const preferred = settings.preferredVoices[script] || "";
    speakSampleDirect(
      text,
      getBcp47ForLanguage(script),
      preferred,
      settings.playbackRate,
      settings.pitch
    );
  };

  return (
    <div className="min-h-dvh pb-36">
      <header className="sticky top-0 z-20 ks-chrome border-b border-[var(--ks-border)] pt-safe px-3 py-2 flex items-center justify-between gap-2">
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
            {t(uiLang, "voicesTitle")}
          </h1>
        </div>

        <button
          type="button"
          onClick={() => void recheckVoices()}
          disabled={checkingVoices}
          aria-label={t(uiLang, "recheckVoices")}
          className="touch-target flex items-center justify-center rounded-xl text-[var(--ks-text)]"
        >
          <RefreshCw
            className={`w-5 h-5 ${checkingVoices ? "animate-spin" : ""}`}
          />
        </button>
      </header>

      <div className="max-w-3xl mx-auto px-4 pt-4 space-y-6">
        {/* Installed Device Voices */}
        <section className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-bold">{t(uiLang, "installedVoices")}</h2>
            {voiceStatus.isAndroid && (
              <button
                type="button"
                onClick={() => {
                  triggerHaptic("light");
                  openDeviceTtsSettings();
                }}
                className="min-h-[44px] px-3 rounded-xl bg-[var(--ks-accent-soft)] text-[var(--ks-accent)] text-xs font-semibold flex items-center gap-1.5"
              >
                <span>{t(uiLang, "installMoreVoices")}</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {/* Installed Language Voice Status */}
          <div className="ks-card p-3.5 space-y-2.5 border-[var(--ks-border-strong)]">
            <div className="flex flex-wrap items-center gap-2 text-xs font-semibold">
              {(
                [
                  {
                    label: t(uiLang, "langEnglish"),
                    ready: voiceStatus.hasEnglishVoice,
                  },
                  {
                    label: t(uiLang, "langArabic"),
                    ready: voiceStatus.hasArabicVoice,
                  },
                ] as const
              ).map(({ label, ready }) => (
                <span
                  key={label}
                  className={`px-2.5 py-1 rounded-lg border ${
                    ready
                      ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                      : "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300"
                  }`}
                >
                  {label}: {ready ? t(uiLang, "voiceReady") : t(uiLang, "voiceMissing")}
                </span>
              ))}
              <span className="px-2.5 py-1 rounded-lg border border-[var(--ks-border)] bg-[var(--ks-bg-subtle)] text-[var(--ks-text-muted)]">
                {t(uiLang, "langUrdu")}: {t(uiLang, "comingSoon")}
              </span>
            </div>

            {(!voiceStatus.hasEnglishVoice || !voiceStatus.hasArabicVoice) && (
              <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 space-y-1.5">
                <div className="text-xs font-bold">
                  {t(uiLang, "voiceInstallGuideTitle")}
                </div>
                <p className="text-xs text-[var(--ks-text-secondary)] whitespace-pre-line leading-relaxed">
                  {t(uiLang, "voiceInstallGuideBody")}
                </p>
                {voiceStatus.isAndroid && (
                  <button
                    type="button"
                    onClick={() => {
                      triggerHaptic("light");
                      openDeviceTtsSettings();
                    }}
                    className="mt-1 min-h-[40px] px-3 rounded-xl bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] text-xs font-semibold inline-flex items-center gap-1.5"
                  >
                    <span>{t(uiLang, "voiceOpenSettingsBtn")}</span>
                    <ExternalLink className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            )}
          </div>

          {voiceStatus.voices.length === 0 ? (
            <div className="ks-card p-6 text-center text-sm text-[var(--ks-text-muted)]">
              {t(uiLang, "noVoicesDetected")}
            </div>
          ) : (
            <div className="space-y-2">
              {voiceStatus.voices.slice(0, 30).map((voice) => {
                const langKey = voice.languageCode;
                const isUrduVoice = langKey === "ur";
                const isSelected =
                  !isUrduVoice &&
                  langKey !== "other" &&
                  settings.preferredVoices[langKey] === voice.name;

                return (
                  <div
                    key={`${voice.name}-${voice.lang}`}
                    className={`ks-card p-3 flex items-center justify-between gap-3 ${
                      isUrduVoice ? "opacity-65" : ""
                    }`}
                  >
                    <button
                      type="button"
                      disabled={isUrduVoice}
                      aria-disabled={isUrduVoice ? "true" : undefined}
                      onClick={() => {
                        if (isUrduVoice || langKey === "other") return;
                        triggerHaptic("selection");
                        updateSettings({
                          preferredVoices: {
                            ...settings.preferredVoices,
                            [langKey]: voice.name,
                          },
                        });
                      }}
                      className="flex-1 min-w-0 text-start flex items-center gap-2.5 disabled:cursor-not-allowed"
                    >
                      <span
                        className={`w-6 h-6 rounded-lg border flex items-center justify-center shrink-0 ${
                          isSelected
                            ? "bg-[var(--ks-accent)] border-[var(--ks-accent)] text-[var(--ks-accent-fg)]"
                            : "border-[var(--ks-border-strong)]"
                        }`}
                      >
                        {isSelected && <Check className="w-3.5 h-3.5" />}
                      </span>
                      <div className="min-w-0">
                        <div className="text-sm font-medium truncate">
                          {voice.name}
                        </div>
                        <div className="text-xs text-[var(--ks-text-muted)]">
                          {voice.lang}
                          {isUrduVoice
                            ? ` · ${t(uiLang, "comingSoon")}`
                            : voice.isLocal
                              ? " · Offline"
                              : ""}
                          {!isUrduVoice &&
                          typeof voice.quality === "number" &&
                          voice.quality >= 400
                            ? " · HD"
                            : ""}
                        </div>
                      </div>
                    </button>

                    <button
                      type="button"
                      disabled={isUrduVoice}
                      aria-disabled={isUrduVoice ? "true" : undefined}
                      onClick={() => {
                        if (isUrduVoice) return;
                        handlePreviewVoice(voice);
                      }}
                      className="min-h-[44px] px-3 rounded-xl border border-[var(--ks-border)] text-xs font-semibold flex items-center gap-1.5 shrink-0 disabled:opacity-60 disabled:cursor-not-allowed"
                    >
                      <Volume2 className="w-4 h-4 text-[var(--ks-accent)]" />
                      <span>
                        {isUrduVoice
                          ? t(uiLang, "comingSoon")
                          : t(uiLang, "previewVoice")}
                      </span>
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Pronunciation Dictionary */}
        <section className="space-y-3">
          <h2 className="text-sm font-bold">{t(uiLang, "pronunciationDict")}</h2>

          <form onSubmit={handleAddRule} className="ks-card p-4 space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="text-xs font-semibold block mb-1">
                  {t(uiLang, "dictOriginalWord")}
                </label>
                <input
                  type="text"
                  dir="auto"
                  value={originalWord}
                  onChange={(e) => setOriginalWord(e.target.value)}
                  className="w-full min-h-[46px] px-3 rounded-xl border border-[var(--ks-border)] bg-[var(--ks-bg)] text-sm"
                />
              </div>

              <div>
                <label className="text-xs font-semibold block mb-1">
                  {t(uiLang, "dictSpokenAs")}
                </label>
                <input
                  type="text"
                  dir="auto"
                  value={spokenAs}
                  onChange={(e) => setSpokenAs(e.target.value)}
                  className="w-full min-h-[46px] px-3 rounded-xl border border-[var(--ks-border)] bg-[var(--ks-bg)] text-sm"
                />
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex flex-wrap gap-1.5">
                {(
                  [
                    { code: "en", key: "langEnglish", disabled: false },
                    { code: "ar", key: "langArabic", disabled: false },
                    { code: "ur", key: "langUrdu", disabled: true },
                  ] as const
                ).map(({ code, key, disabled }) => (
                  <button
                    key={code}
                    type="button"
                    disabled={disabled}
                    aria-disabled={disabled ? "true" : undefined}
                    onClick={() => {
                      if (disabled) return;
                      setForcedScript(code);
                    }}
                    className={`min-h-[42px] px-3 rounded-xl border text-xs font-semibold ${
                      disabled
                        ? "border-[var(--ks-border)] bg-[var(--ks-bg-subtle)] text-[var(--ks-text-muted)] opacity-65 cursor-not-allowed"
                        : forcedScript === code
                          ? "bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] border-[var(--ks-accent)]"
                          : "border-[var(--ks-border)]"
                    }`}
                  >
                    {t(uiLang, key)}
                    {disabled ? ` · ${t(uiLang, "comingSoon")}` : ""}
                  </button>
                ))}
              </div>

              <div className="flex gap-2">
                {spokenAs.trim() && (
                  <button
                    type="button"
                    onClick={() => handleTestRule(spokenAs.trim(), forcedScript)}
                    className="min-h-[44px] px-3.5 rounded-xl border border-[var(--ks-border)] text-xs font-semibold flex items-center gap-1.5"
                  >
                    <Volume2 className="w-4 h-4" />
                    {t(uiLang, "dictTestBtn")}
                  </button>
                )}

                <button
                  type="submit"
                  disabled={!originalWord.trim() || !spokenAs.trim()}
                  className="min-h-[44px] px-4 rounded-xl bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] text-xs font-semibold flex items-center gap-1.5 disabled:opacity-45"
                >
                  <Plus className="w-4 h-4" />
                  {t(uiLang, "dictAddBtn")}
                </button>
              </div>
            </div>
          </form>

          {wordRules.length === 0 ? (
            <div className="ks-card p-6 text-center text-xs text-[var(--ks-text-muted)]">
              {t(uiLang, "dictEmpty")}
            </div>
          ) : (
            <div className="space-y-2">
              {wordRules.map((rule) => (
                <div
                  key={rule.id}
                  className="ks-card p-3 flex items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-semibold truncate">
                      {rule.word} → {rule.spokenAs || rule.word}
                    </div>
                    <div className="text-xs text-[var(--ks-text-muted)]">
                      {(rule.forcedScript || "ur").toUpperCase()}
                    </div>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() =>
                        handleTestRule(
                          rule.spokenAs || rule.word,
                          rule.forcedScript || "ur"
                        )
                      }
                      aria-label={t(uiLang, "dictTestBtn")}
                      className="touch-target flex items-center justify-center rounded-xl text-[var(--ks-accent)]"
                    >
                      <Volume2 className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteRule(rule.id)}
                      aria-label={t(uiLang, "delete")}
                      className="touch-target flex items-center justify-center rounded-xl text-[var(--ks-text-muted)] hover:text-[var(--ks-danger)]"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Learned OCR Corrections & Offline PC Training Pairs (Add-on E) */}
        <section className="space-y-3">
          <h2 className="text-sm font-bold">{t(uiLang, "learnedOcrRulesTitle")}</h2>

          <div className="ks-card p-4 space-y-3">
            <label className="min-h-[48px] flex items-start justify-between gap-3 cursor-pointer">
              <div className="min-w-0">
                <div className="text-sm font-medium">
                  {t(uiLang, "autoApplyFixesLabel")}
                </div>
                <div className="text-xs text-[var(--ks-text-muted)] leading-snug mt-0.5">
                  {t(uiLang, "autoApplyFixesHint")}
                </div>
              </div>
              <input
                type="checkbox"
                checked={adaptiveProfile.autoApplyRepeatedFixes}
                onChange={(e) => {
                  const next = setAutoApplyRepeatedFixes(e.target.checked);
                  setAdaptiveProfile(next);
                }}
                className="w-5 h-5 mt-1 shrink-0 accent-[var(--ks-accent)]"
              />
            </label>

            <form
              onSubmit={handleAddOcrFix}
              className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-2 border-t border-[var(--ks-border)]"
            >
              <input
                type="text"
                dir="auto"
                value={ocrWrong}
                onChange={(e) => setOcrWrong(e.target.value)}
                placeholder={t(uiLang, "ocrFixWrongPlaceholder")}
                className="min-h-[44px] px-3 rounded-xl border border-[var(--ks-border)] bg-[var(--ks-bg)] text-sm"
              />
              <input
                type="text"
                dir="auto"
                value={ocrCorrect}
                onChange={(e) => setOcrCorrect(e.target.value)}
                placeholder={t(uiLang, "ocrFixCorrectPlaceholder")}
                className="min-h-[44px] px-3 rounded-xl border border-[var(--ks-border)] bg-[var(--ks-bg)] text-sm"
              />
              <button
                type="submit"
                disabled={!ocrWrong.trim() || !ocrCorrect.trim()}
                className="min-h-[44px] px-4 rounded-xl bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] text-xs font-semibold flex items-center justify-center gap-1.5 disabled:opacity-45"
              >
                <Plus className="w-4 h-4" />
                <span>{t(uiLang, "dictAddBtn")}</span>
              </button>
            </form>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-2 border-t border-[var(--ks-border)]">
              <button
                type="button"
                onClick={() => void handleExportDictionary()}
                className="min-h-[44px] px-3 rounded-xl border border-[var(--ks-border-strong)] text-xs font-semibold flex items-center justify-center gap-1.5"
              >
                <Download className="w-4 h-4 text-[var(--ks-accent)]" />
                <span>{t(uiLang, "exportDictBtn")}</span>
              </button>

              <button
                type="button"
                onClick={() => dictImportRef.current?.click()}
                className="min-h-[44px] px-3 rounded-xl border border-[var(--ks-border-strong)] text-xs font-semibold flex items-center justify-center gap-1.5"
              >
                <Upload className="w-4 h-4 text-[var(--ks-accent)]" />
                <span>{t(uiLang, "importDictBtn")}</span>
              </button>

              <button
                type="button"
                onClick={() => void handleExportTrainingPairs()}
                className="min-h-[44px] px-3 rounded-xl border border-[var(--ks-border-strong)] text-xs font-semibold flex items-center justify-center gap-1.5"
              >
                <Download className="w-4 h-4 text-[var(--ks-accent)]" />
                <span>
                  {t(uiLang, "exportTrainingPairsBtn")} ({trainingPairCount})
                </span>
              </button>
            </div>
            <input
              ref={dictImportRef}
              type="file"
              accept=".json,application/json"
              className="hidden"
              onChange={(e) => void handleImportDictionary(e)}
            />
            <p className="text-[11px] text-[var(--ks-text-muted)] leading-snug">
              {t(uiLang, "noOnDeviceTrainingNote")}
            </p>
          </div>

          {ocrCorrections.length === 0 ? (
            <div className="ks-card p-5 text-center text-xs text-[var(--ks-text-muted)]">
              {t(uiLang, "learnedOcrRulesEmpty")}
            </div>
          ) : (
            <div className="space-y-2">
              {ocrCorrections.slice(0, 40).map((fix) => (
                <div
                  key={fix.id}
                  className="ks-card p-3 flex items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-semibold truncate">
                      {fix.wrong} → {fix.correct}
                    </div>
                    <div className="text-xs text-[var(--ks-text-muted)]">
                      {fix.source} · {fix.hits}x{fix.bookId ? " · book" : " · global"}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleDeleteOcrFix(fix.id)}
                    aria-label={t(uiLang, "delete")}
                    className="touch-target flex items-center justify-center rounded-xl text-[var(--ks-text-muted)] hover:text-[var(--ks-danger)] shrink-0"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
