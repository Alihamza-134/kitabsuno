import React, { useState } from "react";
import {
  ArrowLeft,
  Check,
  ExternalLink,
  Plus,
  RefreshCw,
  Trash2,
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
  learnWordPronunciationRule,
  loadAdaptiveProfile,
  removeWordRule,
} from "../lib/adaptiveLearning";
import { triggerHaptic } from "../lib/rtl";
import { t } from "../i18n";

function previewSampleText(code: MonolingualCode | "other"): string {
  if (code === "ur") return "کتاب سنو آپ کی کتابیں آف لائن پڑھتا ہے۔";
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

  const [wordRules, setWordRules] = useState(() => loadAdaptiveProfile().wordRules);
  const [originalWord, setOriginalWord] = useState("");
  const [spokenAs, setSpokenAs] = useState("");
  const [forcedScript, setForcedScript] = useState<MonolingualCode>("ur");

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
    setWordRules(next.wordRules);
    setOriginalWord("");
    setSpokenAs("");
    void syncPronunciationDictionaryToFolder();
    showToast(t(uiLang, "wordPronunciationSaved"), "success");
  };

  const handleDeleteRule = (id: string) => {
    triggerHaptic("light");
    const next = removeWordRule(id);
    setWordRules(next.wordRules);
    void syncPronunciationDictionaryToFolder();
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
    <div className="min-h-dvh pb-36 pt-safe">
      <header className="sticky top-0 z-20 ks-chrome border-b border-[var(--ks-border)] px-3 py-2 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1 min-w-0">
          <button
            type="button"
            onClick={() => popSubScreen()}
            aria-label={t(uiLang, "back")}
            className="touch-target flex items-center justify-center rounded-xl text-[var(--ks-text)]"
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

          {!voiceStatus.hasUrduVoice && (
            <div className="ks-card p-3.5 border-amber-500/40 bg-amber-500/10 space-y-2">
              <div className="text-xs font-bold">
                {t(uiLang, "urduVoiceMissingTitle")}
              </div>
              <p className="text-xs text-[var(--ks-text-secondary)] whitespace-pre-line">
                {t(uiLang, "urduVoiceMissingSteps")}
              </p>
            </div>
          )}

          {voiceStatus.voices.length === 0 ? (
            <div className="ks-card p-6 text-center text-sm text-[var(--ks-text-muted)]">
              {t(uiLang, "noVoicesDetected")}
            </div>
          ) : (
            <div className="space-y-2">
              {voiceStatus.voices.slice(0, 30).map((voice) => {
                const langKey = voice.languageCode;
                const isSelected =
                  langKey !== "other" &&
                  settings.preferredVoices[langKey] === voice.name;

                return (
                  <div
                    key={`${voice.name}-${voice.lang}`}
                    className="ks-card p-3 flex items-center justify-between gap-3"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        if (langKey === "other") return;
                        triggerHaptic("selection");
                        updateSettings({
                          preferredVoices: {
                            ...settings.preferredVoices,
                            [langKey]: voice.name,
                          },
                        });
                      }}
                      className="flex-1 min-w-0 text-start flex items-center gap-2.5"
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
                          {voice.isLocal ? " · Offline" : ""}
                        </div>
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => handlePreviewVoice(voice)}
                      className="min-h-[44px] px-3 rounded-xl border border-[var(--ks-border)] text-xs font-semibold flex items-center gap-1.5 shrink-0"
                    >
                      <Volume2 className="w-4 h-4 text-[var(--ks-accent)]" />
                      <span>{t(uiLang, "previewVoice")}</span>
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
              <div className="flex gap-1.5">
                {(
                  [
                    ["ur", "langUrdu"],
                    ["ar", "langArabic"],
                    ["en", "langEnglish"],
                  ] as const
                ).map(([code, key]) => (
                  <button
                    key={code}
                    type="button"
                    onClick={() => setForcedScript(code)}
                    className={`min-h-[42px] px-3 rounded-xl border text-xs font-semibold ${
                      forcedScript === code
                        ? "bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] border-[var(--ks-accent)]"
                        : "border-[var(--ks-border)]"
                    }`}
                  >
                    {t(uiLang, key)}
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
      </div>
    </div>
  );
};
