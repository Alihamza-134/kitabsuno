import React, { useRef, useState } from "react";
import {
  BookOpenCheck,
  CheckCircle2,
  ExternalLink,
  Languages,
  Play,
  RefreshCw,
  Volume2,
  XCircle,
} from "lucide-react";
import { useAppStore } from "../store/useAppStore";
import { useDeviceVoices } from "../hooks/useDeviceVoices";
import { hasNativeAndroidTts, openDeviceTtsSettings } from "../lib/ttsEngine";
import { BrandMark } from "../components/BrandMark";
import { t } from "../i18n";
import { triggerHaptic } from "../lib/rtl";

export const SplashOnboarding: React.FC = () => {
  const uiLang = useAppStore((s) => s.settings.uiLanguage);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const completeOnboarding = useAppStore((s) => s.completeOnboarding);
  const { voiceStatus, checkingVoices, recheckVoices } = useDeviceVoices();

  const [step, setStep] = useState(0);
  const [testingVoice, setTestingVoice] = useState(false);
  const [voiceTestMessage, setVoiceTestMessage] = useState<{
    tone: "ok" | "error";
    text: string;
  } | null>(null);
  const touchStartXRef = useRef<number | null>(null);

  const isRtl = uiLang === "ur";

  const handleTestEnglishVoice = () => {
    triggerHaptic("selection");
    setVoiceTestMessage(null);
    const sample = t(uiLang, "testVoiceSample");
    const bridge = (
      window as unknown as {
        KitabSunoNativeTts?: {
          speak?: (
            id: string,
            text: string,
            lang: string,
            voice: string,
            rate: number,
            pitch: number,
            volume: number,
            mode: number
          ) => boolean;
        };
      }
    ).KitabSunoNativeTts;

    if (hasNativeAndroidTts() && bridge?.speak) {
      setTestingVoice(true);
      try {
        const started = bridge.speak(
          `onboarding_test_${Date.now()}`,
          sample,
          "en-US",
          "",
          1.0,
          1.0,
          1.0,
          0
        );
        if (started) {
          setVoiceTestMessage({ tone: "ok", text: t(uiLang, "testVoiceOk") });
        } else {
          setVoiceTestMessage({
            tone: "error",
            text: t(uiLang, "testVoiceFailed"),
          });
        }
      } catch {
        setVoiceTestMessage({
          tone: "error",
          text: t(uiLang, "testVoiceFailed"),
        });
      } finally {
        window.setTimeout(() => setTestingVoice(false), 1200);
      }
      return;
    }

    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      const voices = window.speechSynthesis.getVoices();
      const enVoice = voices.find((v) =>
        (v.lang || "").toLowerCase().startsWith("en")
      );
      if (!enVoice && voices.length === 0) {
        setVoiceTestMessage({
          tone: "error",
          text: t(uiLang, "testVoiceFailed"),
        });
        return;
      }
      setTestingVoice(true);
      try {
        window.speechSynthesis.cancel();
        const utt = new SpeechSynthesisUtterance(sample);
        utt.lang = enVoice?.lang || "en-US";
        if (enVoice) utt.voice = enVoice;
        utt.onend = () => {
          setTestingVoice(false);
          setVoiceTestMessage({ tone: "ok", text: t(uiLang, "testVoiceOk") });
        };
        utt.onerror = () => {
          setTestingVoice(false);
          setVoiceTestMessage({
            tone: "error",
            text: t(uiLang, "testVoiceFailed"),
          });
        };
        window.speechSynthesis.speak(utt);
      } catch {
        setTestingVoice(false);
        setVoiceTestMessage({
          tone: "error",
          text: t(uiLang, "testVoiceFailed"),
        });
      }
      return;
    }

    setVoiceTestMessage({
      tone: "error",
      text: t(uiLang, "testVoiceFailed"),
    });
  };

  const goNext = () => {
    triggerHaptic("selection");
    if (step < 2) {
      setStep((s) => s + 1);
    } else {
      completeOnboarding();
    }
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    const startX = touchStartXRef.current;
    const endX = e.changedTouches[0]?.clientX;
    touchStartXRef.current = null;
    if (startX === null || endX === undefined) return;
    const dx = endX - startX;
    if (Math.abs(dx) < 48) return;
    const swipedForward = isRtl ? dx > 0 : dx < 0;
    if (swipedForward && step < 2) setStep((s) => s + 1);
    else if (!swipedForward && step > 0) setStep((s) => s - 1);
  };

  return (
    <div
      onTouchStart={(e) => {
        touchStartXRef.current = e.touches[0]?.clientX ?? null;
      }}
      onTouchEnd={handleTouchEnd}
      className="min-h-dvh ks-surface flex flex-col justify-between px-5 pt-safe pb-safe max-w-lg mx-auto"
    >
      {/* Top Row: Brand + Language Quick Toggle + Skip */}
      <div className="pt-4 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <BrandMark size={34} className="rounded-xl" />
          <span className="text-base font-bold">{t(uiLang, "appTitle")}</span>
        </div>

        <div className="flex items-center gap-2">
          <div
            role="group"
            aria-label={t(uiLang, "uiLanguageLabel")}
            className="inline-flex rounded-xl border border-[var(--ks-border)] bg-[var(--ks-bg-elevated)] p-0.5"
          >
            <button
              type="button"
              onClick={() => updateSettings({ uiLanguage: "en" })}
              className={`min-h-[38px] px-3 rounded-lg text-xs font-semibold transition-colors ${
                uiLang === "en"
                  ? "bg-[var(--ks-accent)] text-[var(--ks-accent-fg)]"
                  : "text-[var(--ks-text-secondary)] hover:text-[var(--ks-text)]"
              }`}
            >
              EN
            </button>
            <button
              type="button"
              onClick={() => updateSettings({ uiLanguage: "ur" })}
              className={`min-h-[38px] px-3 rounded-lg text-xs font-semibold transition-colors ${
                uiLang === "ur"
                  ? "bg-[var(--ks-accent)] text-[var(--ks-accent-fg)]"
                  : "text-[var(--ks-text-secondary)] hover:text-[var(--ks-text)]"
              }`}
            >
              اردو
            </button>
          </div>

          <button
            type="button"
            onClick={() => {
              triggerHaptic("light");
              completeOnboarding();
            }}
            className="min-h-[48px] px-3 text-sm font-medium text-[var(--ks-text-muted)] hover:text-[var(--ks-text)]"
          >
            {t(uiLang, "onboardingSkip")}
          </button>
        </div>
      </div>

      {/* Main Slide Content */}
      <div className="py-6 flex-1 flex flex-col justify-center">
        {step === 0 && (
          <div className="space-y-6 ks-fade-enter">
            <div className="w-20 h-20 rounded-3xl bg-[var(--ks-accent-soft)] text-[var(--ks-accent)] flex items-center justify-center mx-auto">
              <BookOpenCheck className="w-10 h-10" />
            </div>
            <div className="text-center space-y-3">
              <h1 className="text-2xl font-bold leading-snug">
                {t(uiLang, "onboardingStep1Title")}
              </h1>
              <p className="text-base text-[var(--ks-text-secondary)] leading-relaxed">
                {t(uiLang, "onboardingStep1Desc")}
              </p>
            </div>
            <div className="ks-card p-4 grid grid-cols-3 gap-2 text-center">
              <div>
                <div className="text-sm font-bold text-[var(--ks-accent)]">100%</div>
                <div className="text-xs text-[var(--ks-text-muted)]">Offline</div>
              </div>
              <div>
                <div className="text-sm font-bold text-[var(--ks-accent)]">PDF · EPUB</div>
                <div className="text-xs text-[var(--ks-text-muted)]">DOCX · TXT</div>
              </div>
              <div>
                <div className="text-sm font-bold text-[var(--ks-accent)]">0</div>
                <div className="text-xs text-[var(--ks-text-muted)]">Servers</div>
              </div>
            </div>
          </div>
        )}

        {step === 1 && (
          <div className="space-y-6 ks-fade-enter">
            <div className="w-20 h-20 rounded-3xl bg-[var(--ks-accent-soft)] text-[var(--ks-accent)] flex items-center justify-center mx-auto">
              <Languages className="w-10 h-10" />
            </div>
            <div className="text-center space-y-3">
              <h1 className="text-2xl font-bold leading-snug">
                {t(uiLang, "onboardingStep2Title")}
              </h1>
              <p className="text-base text-[var(--ks-text-secondary)] leading-relaxed">
                {t(uiLang, "onboardingStep2Desc")}
              </p>
            </div>
            <div className="ks-card p-5 space-y-3">
              <p
                dir="ltr"
                className="font-prose-en text-lg text-center text-[var(--ks-text)] leading-relaxed"
              >
                <span className="px-2 py-0.5 rounded-lg bg-[var(--ks-highlight-sentence)]">
                  A good book opens quiet rooms inside a busy day.
                </span>
              </p>
              <p dir="ltr" className="text-xs text-center text-[var(--ks-text-muted)]">
                {t(uiLang, "upcomingLangNotice")}
              </p>
            </div>
          </div>
        )}

        {step === 2 && (
          <div className="space-y-5 ks-fade-enter">
            <div className="text-center space-y-2">
              <div className="w-16 h-16 rounded-2xl bg-[var(--ks-accent-soft)] text-[var(--ks-accent)] flex items-center justify-center mx-auto">
                <Volume2 className="w-8 h-8" />
              </div>
              <h1 className="text-xl font-bold">
                {t(uiLang, "onboardingStep3Title")}
              </h1>
              <p className="text-sm text-[var(--ks-text-secondary)]">
                {t(uiLang, "onboardingStep3Desc")}
              </p>
            </div>

            <div className="ks-card divide-y divide-[var(--ks-border)]">
              {(
                [
                  {
                    label: `${t(uiLang, "langEnglish")} (en-US)`,
                    ready: voiceStatus.hasEnglishVoice,
                  },
                  {
                    label: `${t(uiLang, "langArabic")} (ar-SA)`,
                    ready: voiceStatus.hasArabicVoice,
                  },
                ] as const
              ).map(({ label, ready }) => (
                <div
                  key={label}
                  className="px-4 py-3 flex items-center justify-between gap-2"
                >
                  <span className="text-sm font-medium">{label}</span>
                  <span
                    className={`inline-flex items-center gap-1.5 text-xs font-semibold ${
                      ready
                        ? "text-[var(--ks-success)]"
                        : "text-[var(--ks-warning)]"
                    }`}
                  >
                    {ready ? (
                      <>
                        <CheckCircle2 className="w-4 h-4" />
                        <span>{t(uiLang, "voiceReady")}</span>
                      </>
                    ) : (
                      <>
                        <XCircle className="w-4 h-4" />
                        <span>{t(uiLang, "voiceMissing")}</span>
                      </>
                    )}
                  </span>
                </div>
              ))}
              <div className="px-4 py-3 flex items-center justify-between gap-2 text-[var(--ks-text-muted)]">
                <span className="text-sm font-medium">
                  {t(uiLang, "langUrdu")}
                </span>
                <span className="text-xs font-semibold">
                  {t(uiLang, "comingSoon")}
                </span>
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={testingVoice}
                  onClick={handleTestEnglishVoice}
                  className="flex-1 min-h-[48px] px-4 rounded-xl bg-[var(--ks-accent)] hover:bg-[var(--ks-accent-hover)] text-[var(--ks-accent-fg)] text-sm font-semibold flex items-center justify-center gap-2 disabled:opacity-70"
                >
                  <Play className="w-4 h-4 fill-current shrink-0" />
                  <span>
                    {testingVoice
                      ? t(uiLang, "testVoicePlaying")
                      : t(uiLang, "testVoiceBtn")}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => void recheckVoices()}
                  className="min-h-[48px] px-4 rounded-xl border border-[var(--ks-border-strong)] bg-[var(--ks-bg-elevated)] text-xs font-semibold flex items-center gap-1.5"
                >
                  <RefreshCw
                    className={`w-4 h-4 ${checkingVoices ? "animate-spin" : ""}`}
                  />
                  <span>{t(uiLang, "recheckVoices")}</span>
                </button>
              </div>
              {voiceTestMessage && (
                <p
                  role="status"
                  className={`text-xs font-medium px-3 py-2 rounded-xl ${
                    voiceTestMessage.tone === "ok"
                      ? "bg-[var(--ks-accent-soft)] text-[var(--ks-accent)]"
                      : "bg-[var(--ks-warning-soft)] text-[var(--ks-warning)]"
                  }`}
                >
                  {voiceTestMessage.text}
                </p>
              )}
            </div>

            {(!voiceStatus.hasEnglishVoice || !voiceStatus.hasArabicVoice) && (
              <div className="rounded-2xl border border-[var(--ks-warning)]/35 bg-[var(--ks-warning-soft)] p-4 space-y-3">
                <div className="text-sm font-bold text-[var(--ks-warning)]">
                  {t(uiLang, "voiceInstallGuideTitle")}
                </div>
                <p className="text-xs leading-relaxed whitespace-pre-line text-[var(--ks-text)]">
                  {t(uiLang, "voiceInstallGuideBody")}
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      triggerHaptic("selection");
                      openDeviceTtsSettings();
                    }}
                    className="min-h-[48px] px-4 rounded-xl bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] text-xs font-semibold flex items-center gap-2"
                  >
                    <ExternalLink className="w-4 h-4" />
                    <span>{t(uiLang, "openVoiceSettings")}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void recheckVoices()}
                    className="min-h-[48px] px-4 rounded-xl border border-[var(--ks-border-strong)] bg-[var(--ks-bg-elevated)] text-xs font-semibold flex items-center gap-1.5"
                  >
                    <RefreshCw
                      className={`w-4 h-4 ${checkingVoices ? "animate-spin" : ""}`}
                    />
                    <span>{t(uiLang, "recheckVoices")}</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Bottom Step Indicators & Primary Button */}
      <div className="pb-6 space-y-4">
        <div className="flex items-center justify-center gap-2">
          {[0, 1, 2].map((idx) => (
            <button
              key={idx}
              type="button"
              aria-label={`Step ${idx + 1}`}
              onClick={() => setStep(idx)}
              className={`h-2 rounded-full transition-all ${
                step === idx
                  ? "w-7 bg-[var(--ks-accent)]"
                  : "w-2 bg-[var(--ks-border-strong)]"
              }`}
            />
          ))}
        </div>

        <button
          type="button"
          onClick={goNext}
          className="w-full min-h-[52px] rounded-2xl bg-[var(--ks-accent)] hover:bg-[var(--ks-accent-hover)] text-[var(--ks-accent-fg)] text-base font-semibold shadow-sm active:scale-[0.99] transition-transform"
        >
          {step < 2 ? t(uiLang, "onboardingNext") : t(uiLang, "onboardingDone")}
        </button>
      </div>
    </div>
  );
};

