import React, { useRef, useState } from "react";
import {
  BookOpenCheck,
  CheckCircle2,
  ExternalLink,
  FolderCheck,
  FolderOpen,
  Languages,
  Loader2,
  RefreshCw,
  RotateCcw,
  Volume2,
  XCircle,
} from "lucide-react";
import { useAppStore } from "../store/useAppStore";
import { useDeviceVoices } from "../hooks/useDeviceVoices";
import { openDeviceTtsSettings } from "../lib/ttsEngine";
import { BrandMark } from "../components/BrandMark";
import { t } from "../i18n";
import { triggerHaptic } from "../lib/rtl";

export const SplashOnboarding: React.FC = () => {
  const uiLang = useAppStore((s) => s.settings.uiLanguage);
  const folderConfig = useAppStore((s) => s.folderConfig);
  const migrationState = useAppStore((s) => s.migrationState);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const completeOnboarding = useAppStore((s) => s.completeOnboarding);
  const chooseLibraryFolder = useAppStore((s) => s.chooseLibraryFolder);
  const { voiceStatus, checkingVoices, recheckVoices } = useDeviceVoices();

  const [step, setStep] = useState(0);
  const [pickingFolder, setPickingFolder] = useState(false);
  const touchStartXRef = useRef<number | null>(null);

  const isRtl = uiLang === "ur";

  const goNext = () => {
    triggerHaptic("selection");
    if (step < 3) {
      setStep((s) => s + 1);
    } else {
      completeOnboarding();
    }
  };

  const handlePickFolder = async (mode: "fresh" | "restore") => {
    if (pickingFolder || migrationState?.active) return;
    triggerHaptic("medium");
    setPickingFolder(true);
    try {
      const ok = await chooseLibraryFolder(mode);
      if (ok) {
        completeOnboarding();
      }
    } finally {
      setPickingFolder(false);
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
    if (swipedForward && step < 3) setStep((s) => s + 1);
    else if (!swipedForward && step > 0) setStep((s) => s - 1);
  };

  const busy = pickingFolder || Boolean(migrationState?.active);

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
              onClick={() => updateSettings({ uiLanguage: "ur" })}
              className={`min-h-[38px] px-3 rounded-lg text-xs font-semibold ${
                uiLang === "ur"
                  ? "bg-[var(--ks-accent)] text-[var(--ks-accent-fg)]"
                  : "text-[var(--ks-text-secondary)]"
              }`}
            >
              اردو
            </button>
            <button
              type="button"
              onClick={() => updateSettings({ uiLanguage: "en" })}
              className={`min-h-[38px] px-3 rounded-lg text-xs font-semibold ${
                uiLang === "en"
                  ? "bg-[var(--ks-accent)] text-[var(--ks-accent-fg)]"
                  : "text-[var(--ks-text-secondary)]"
              }`}
            >
              EN
            </button>
          </div>

          <button
            type="button"
            disabled={busy}
            onClick={() => {
              triggerHaptic("light");
              if (step < 3 && !folderConfig) {
                setStep(3);
              } else {
                completeOnboarding();
              }
            }}
            className="min-h-[48px] px-3 text-sm font-medium text-[var(--ks-text-muted)] hover:text-[var(--ks-text)] disabled:opacity-45"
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
                dir="rtl"
                className="font-urdu-nastaliq text-lg text-center text-[var(--ks-text)]"
              >
                <span className="px-2 py-0.5 rounded-lg bg-[var(--ks-highlight-sentence)]">
                  کتابوں سے دوستی انسان کے ذہن کو روشن کرتی ہے
                </span>
              </p>
              <p dir="rtl" className="font-arabic-naskh text-base text-center text-[var(--ks-text-secondary)]">
                القراءة نافذةٌ واسعةٌ إلى المعرفة والحكمة
              </p>
              <p dir="ltr" className="font-prose-en text-sm text-center text-[var(--ks-text-muted)]">
                Clear synchronized voice across Urdu, Arabic &amp; English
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
              {[
                {
                  label: `${t(uiLang, "langUrdu")} (ur-PK)`,
                  ok: voiceStatus.hasUrduVoice,
                  count: voiceStatus.urVoices.length,
                },
                {
                  label: `${t(uiLang, "langArabic")} (ar-SA)`,
                  ok: voiceStatus.hasArabicVoice,
                  count: voiceStatus.arVoices.length,
                },
                {
                  label: `${t(uiLang, "langEnglish")} (en-US)`,
                  ok: voiceStatus.hasEnglishVoice,
                  count: voiceStatus.enVoices.length,
                },
              ].map((row) => (
                <div
                  key={row.label}
                  className="px-4 py-3 flex items-center justify-between gap-2"
                >
                  <span className="text-sm font-medium">{row.label}</span>
                  <span
                    className={`inline-flex items-center gap-1.5 text-xs font-semibold ${
                      row.ok
                        ? "text-[var(--ks-success)]"
                        : "text-[var(--ks-warning)]"
                    }`}
                  >
                    {row.ok ? (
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
            </div>

            {!voiceStatus.hasUrduVoice && (
              <div className="rounded-2xl border border-[var(--ks-warning)]/35 bg-[var(--ks-warning-soft)] p-4 space-y-3">
                <div className="text-sm font-bold text-[var(--ks-warning)]">
                  {t(uiLang, "urduVoiceMissingTitle")}
                </div>
                <p className="text-xs leading-relaxed whitespace-pre-line text-[var(--ks-text)]">
                  {t(uiLang, "urduVoiceMissingSteps")}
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

        {step === 3 && (
          <div className="space-y-5 ks-fade-enter">
            <div className="text-center space-y-2.5">
              <div className="w-16 h-16 rounded-2xl bg-[var(--ks-accent-soft)] text-[var(--ks-accent)] flex items-center justify-center mx-auto">
                {folderConfig ? (
                  <FolderCheck className="w-8 h-8" />
                ) : (
                  <FolderOpen className="w-8 h-8" />
                )}
              </div>
              <h1 className="text-xl font-bold leading-snug">
                {t(uiLang, "setupFolderTitle")}
              </h1>
              <p className="text-sm text-[var(--ks-text-secondary)] leading-relaxed">
                {t(uiLang, "setupFolderDesc")}
              </p>
              <div className="inline-block rounded-xl bg-[var(--ks-bg-elevated)] border border-[var(--ks-border)] px-3 py-1.5 text-xs font-medium text-[var(--ks-accent)]">
                {t(uiLang, "setupFolderRecommended")}
              </div>
            </div>

            {migrationState?.active ? (
              <div className="ks-card p-4 space-y-3">
                <div className="flex items-center gap-2.5 text-sm font-semibold">
                  <Loader2 className="w-4 h-4 animate-spin text-[var(--ks-accent)] shrink-0" />
                  <span className="truncate">{migrationState.detail}</span>
                </div>
                {migrationState.total > 0 && (
                  <div className="space-y-1">
                    <div className="h-2 rounded-full bg-[var(--ks-bg-subtle)] overflow-hidden">
                      <div
                        className="h-full bg-[var(--ks-accent)] transition-all duration-200"
                        style={{
                          width: `${Math.min(
                            100,
                            Math.round(
                              (migrationState.current / migrationState.total) * 100
                            )
                          )}%`,
                        }}
                      />
                    </div>
                    <p className="text-[11px] font-mono-tabular text-[var(--ks-text-muted)] text-end">
                      {migrationState.current} / {migrationState.total}
                    </p>
                  </div>
                )}
              </div>
            ) : (
              <div className="space-y-3">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handlePickFolder("restore")}
                  className="w-full min-h-[64px] px-4 py-3 rounded-2xl bg-[var(--ks-accent)] hover:bg-[var(--ks-accent-hover)] text-[var(--ks-accent-fg)] flex items-center gap-3.5 text-start shadow-sm active:scale-[0.99] transition-transform disabled:opacity-50"
                >
                  <RotateCcw className="w-5 h-5 shrink-0" />
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-bold">
                      {t(uiLang, "setupFolderRestoreBtn")}
                    </div>
                    <div className="text-xs opacity-90 leading-snug">
                      {t(uiLang, "setupFolderRestoreHint")}
                    </div>
                  </div>
                </button>

                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handlePickFolder("fresh")}
                  className="w-full min-h-[64px] px-4 py-3 rounded-2xl ks-card border border-[var(--ks-border-strong)] hover:bg-[var(--ks-bg-subtle)] flex items-center gap-3.5 text-start active:scale-[0.99] transition-transform disabled:opacity-50"
                >
                  <FolderOpen className="w-5 h-5 text-[var(--ks-accent)] shrink-0" />
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-bold">
                      {t(uiLang, "setupFolderStartFreshBtn")}
                    </div>
                    <div className="text-xs text-[var(--ks-text-secondary)] leading-snug">
                      {t(uiLang, "setupFolderStartFreshHint")}
                    </div>
                  </div>
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Bottom Step Indicators & Primary Button */}
      <div className="pb-6 space-y-4">
        <div className="flex items-center justify-center gap-2">
          {[0, 1, 2, 3].map((idx) => (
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

        {step < 3 && (
          <button
            type="button"
            onClick={goNext}
            className="w-full min-h-[52px] rounded-2xl bg-[var(--ks-accent)] hover:bg-[var(--ks-accent-hover)] text-[var(--ks-accent-fg)] text-base font-semibold shadow-sm active:scale-[0.99] transition-transform"
          >
            {t(uiLang, "onboardingNext")}
          </button>
        )}
      </div>
    </div>
  );
};

/**
 * Shown to existing users upgrading into this version (or when onboarding was
 * previously completed without configuring a shared library folder).
 */
export const FolderSetupModal: React.FC = () => {
  const uiLang = useAppStore((s) => s.settings.uiLanguage);
  const needsFolderSetup = useAppStore((s) => s.needsFolderSetup);
  const books = useAppStore((s) => s.books);
  const migrationState = useAppStore((s) => s.migrationState);
  const chooseLibraryFolder = useAppStore((s) => s.chooseLibraryFolder);
  const [busy, setBusy] = useState(false);

  if (!needsFolderSetup) return null;

  const hasExistingBooks = books.some((b) => !b.isSample);

  const handleChoose = async (mode: "fresh" | "restore") => {
    if (busy || migrationState?.active) return;
    triggerHaptic("medium");
    setBusy(true);
    try {
      await chooseLibraryFolder(mode);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/65 backdrop-blur-xs p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="folder-setup-modal-title"
    >
      <div className="w-full max-w-md rounded-3xl bg-[var(--ks-bg-elevated)] border border-[var(--ks-border-strong)] shadow-2xl p-5 space-y-4">
        <div className="flex items-start gap-3">
          <div className="w-12 h-12 rounded-2xl bg-[var(--ks-accent-soft)] text-[var(--ks-accent)] flex items-center justify-center shrink-0">
            <FolderOpen className="w-6 h-6" />
          </div>
          <div className="min-w-0 space-y-1">
            <h2
              id="folder-setup-modal-title"
              className="text-base font-bold leading-snug"
            >
              {t(uiLang, "setupFolderTitle")}
            </h2>
            <p className="text-xs text-[var(--ks-text-secondary)] leading-relaxed">
              {hasExistingBooks
                ? t(uiLang, "setupFolderMigrating")
                : t(uiLang, "setupFolderDesc")}
            </p>
            <div className="text-[11px] font-semibold text-[var(--ks-accent)]">
              {t(uiLang, "setupFolderRecommended")}
            </div>
          </div>
        </div>

        {migrationState?.active ? (
          <div className="rounded-2xl border border-[var(--ks-border)] bg-[var(--ks-bg-subtle)] p-4 space-y-2.5">
            <div className="flex items-center gap-2 text-xs font-semibold">
              <Loader2 className="w-4 h-4 animate-spin text-[var(--ks-accent)] shrink-0" />
              <span className="truncate">{migrationState.detail}</span>
            </div>
            {migrationState.total > 0 && (
              <>
                <div className="h-2 rounded-full bg-[var(--ks-bg-elevated)] overflow-hidden">
                  <div
                    className="h-full bg-[var(--ks-accent)] transition-all duration-200"
                    style={{
                      width: `${Math.min(
                        100,
                        Math.round(
                          (migrationState.current / migrationState.total) * 100
                        )
                      )}%`,
                    }}
                  />
                </div>
                <div className="text-[11px] font-mono-tabular text-[var(--ks-text-muted)] text-end">
                  {migrationState.current} / {migrationState.total}
                </div>
              </>
            )}
          </div>
        ) : (
          <div className="space-y-2.5">
            {!hasExistingBooks && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleChoose("restore")}
                className="w-full min-h-[56px] px-4 py-2.5 rounded-2xl bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] flex items-center gap-3 text-start disabled:opacity-50"
              >
                <RotateCcw className="w-5 h-5 shrink-0" />
                <div className="min-w-0">
                  <div className="text-sm font-bold">
                    {t(uiLang, "setupFolderRestoreBtn")}
                  </div>
                  <div className="text-[11px] opacity-90">
                    {t(uiLang, "setupFolderRestoreHint")}
                  </div>
                </div>
              </button>
            )}

            <button
              type="button"
              disabled={busy}
              onClick={() => void handleChoose("fresh")}
              className={`w-full min-h-[56px] px-4 py-2.5 rounded-2xl flex items-center gap-3 text-start disabled:opacity-50 ${
                hasExistingBooks
                  ? "bg-[var(--ks-accent)] text-[var(--ks-accent-fg)]"
                  : "border border-[var(--ks-border-strong)] bg-[var(--ks-bg)]"
              }`}
            >
              <FolderOpen
                className={`w-5 h-5 shrink-0 ${
                  hasExistingBooks ? "" : "text-[var(--ks-accent)]"
                }`}
              />
              <div className="min-w-0">
                <div className="text-sm font-bold">
                  {t(uiLang, "setupFolderStartFreshBtn")}
                </div>
                <div
                  className={`text-[11px] ${
                    hasExistingBooks
                      ? "opacity-90"
                      : "text-[var(--ks-text-secondary)]"
                  }`}
                >
                  {t(uiLang, "setupFolderStartFreshHint")}
                </div>
              </div>
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
