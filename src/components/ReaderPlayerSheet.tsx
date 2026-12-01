import React, { useEffect, useState } from "react";
import {
  ChevronUp,
  Clock,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  Volume2,
} from "lucide-react";
import type { Book, MonolingualCode } from "../types/book";
import { useAppStore, type SleepTimerMode } from "../store/useAppStore";
import { useDeviceVoices } from "../hooks/useDeviceVoices";
import { BottomSheet } from "./BottomSheet";
import { t } from "../i18n";
import { triggerHaptic } from "../lib/rtl";

interface ReaderPlayerSheetProps {
  book: Book;
  pageNumber: number;
  visible: boolean;
}

const SPEED_PRESETS = [0.75, 1.0, 1.25, 1.5, 2.0];

function formatCountdown(endsAt: number | null): string {
  if (!endsAt) return "";
  const rem = Math.max(0, Math.ceil((endsAt - Date.now()) / 1000));
  const m = Math.floor(rem / 60);
  const s = rem % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export const ReaderPlayerSheet: React.FC<ReaderPlayerSheetProps> = ({
  book,
  pageNumber,
  visible,
}) => {
  const uiLang = useAppStore((s) => s.settings.uiLanguage);
  const settings = useAppStore((s) => s.settings);
  const playback = useAppStore((s) => s.playback);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const togglePlayPause = useAppStore((s) => s.togglePlayPause);
  const nextSentence = useAppStore((s) => s.nextSentence);
  const prevSentence = useAppStore((s) => s.prevSentence);
  const goToReaderPage = useAppStore((s) => s.goToReaderPage);
  const playSentenceAt = useAppStore((s) => s.playSentenceAt);
  const setSleepTimer = useAppStore((s) => s.setSleepTimer);

  const { voiceStatus } = useDeviceVoices();
  const [expanded, setExpanded] = useState(false);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!playback.sleepTimerEndsAt) return;
    const id = window.setInterval(() => setTick((x) => x + 1), 1000);
    return () => window.clearInterval(id);
  }, [playback.sleepTimerEndsAt]);

  void tick;

  const totalSentences = playback.sentences.length;
  const activeIdx = Math.min(
    Math.max(0, playback.ttsState.activeSentenceIdx),
    Math.max(0, totalSentences - 1)
  );
  const isPlaying = playback.ttsState.isPlaying;
  const activeVoiceLang: MonolingualCode =
    playback.ttsState.activeVoiceLanguage ||
    (book.primaryLanguage === "ar" || book.primaryLanguage === "en"
      ? book.primaryLanguage
      : "ur");

  const sleepCountdown =
    playback.sleepTimerMode === "15" ||
    playback.sleepTimerMode === "30" ||
    playback.sleepTimerMode === "60"
      ? formatCountdown(playback.sleepTimerEndsAt)
      : "";

  const cycleQuickSpeed = () => {
    triggerHaptic("selection");
    const curr = settings.playbackRate;
    const next =
      SPEED_PRESETS.find((p) => p > curr + 0.05) ?? SPEED_PRESETS[0];
    updateSettings({ playbackRate: next });
  };

  if (!visible) return null;

  const voiceGroups: Array<{
    code: MonolingualCode;
    label: string;
    voices: typeof voiceStatus.urVoices;
  }> = [
    { code: "ur", label: t(uiLang, "langUrdu"), voices: voiceStatus.urVoices },
    { code: "ar", label: t(uiLang, "langArabic"), voices: voiceStatus.arVoices },
    { code: "en", label: t(uiLang, "langEnglish"), voices: voiceStatus.enVoices },
  ];

  const activeGroup =
    voiceGroups.find((g) => g.code === activeVoiceLang) || voiceGroups[0];

  const sleepOptions: Array<{ mode: SleepTimerMode; label: string }> = [
    { mode: "off", label: t(uiLang, "sleepOff") },
    { mode: "15", label: t(uiLang, "sleepMin", { min: 15 }) },
    { mode: "30", label: t(uiLang, "sleepMin", { min: 30 }) },
    { mode: "60", label: t(uiLang, "sleepMin", { min: 60 }) },
    { mode: "endPage", label: t(uiLang, "sleepEndPage") },
    { mode: "endChapter", label: t(uiLang, "sleepEndChapter") },
  ];

  return (
    <>
      {/* Screen 3.6 — Collapsed Docked Bar */}
      <div className="px-3 pb-safe">
        <div className="rounded-2xl ks-chrome border border-[var(--ks-border)] shadow-[var(--ks-shadow-float)] px-2 py-1 flex items-center justify-between gap-1">
          <button
            type="button"
            onClick={cycleQuickSpeed}
            aria-label={`${t(uiLang, "playerSpeed")} ${settings.playbackRate.toFixed(2)}x`}
            className="min-w-[52px] min-h-[48px] px-2.5 rounded-xl font-mono-tabular text-xs font-semibold text-[var(--ks-text)] hover:bg-[var(--ks-bg-subtle)] transition-colors"
          >
            {settings.playbackRate.toFixed(settings.playbackRate % 1 === 0 ? 1 : 2)}x
          </button>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => {
                triggerHaptic("light");
                prevSentence();
              }}
              aria-label={t(uiLang, "playerPrevSentence")}
              className="touch-target flex items-center justify-center rounded-xl text-[var(--ks-text)] hover:bg-[var(--ks-bg-subtle)] transition-colors"
            >
              <SkipBack className="w-5 h-5 rtl-flip" />
            </button>

            <button
              type="button"
              onClick={() => {
                triggerHaptic("medium");
                togglePlayPause();
              }}
              aria-label={
                isPlaying ? t(uiLang, "playerPause") : t(uiLang, "playerPlay")
              }
              className="min-w-[54px] min-h-[48px] rounded-2xl bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] flex items-center justify-center shadow-xs active:scale-95 transition-transform"
            >
              {isPlaying ? (
                <Pause className="w-5 h-5 fill-current" />
              ) : (
                <Play className="w-5 h-5 fill-current ms-0.5" />
              )}
            </button>

            <button
              type="button"
              onClick={() => {
                triggerHaptic("light");
                nextSentence();
              }}
              aria-label={t(uiLang, "playerNextSentence")}
              className="touch-target flex items-center justify-center rounded-xl text-[var(--ks-text)] hover:bg-[var(--ks-bg-subtle)] transition-colors"
            >
              <SkipForward className="w-5 h-5 rtl-flip" />
            </button>
          </div>

          <button
            type="button"
            onClick={() => {
              triggerHaptic("selection");
              setExpanded(true);
            }}
            aria-label={t(uiLang, "playerControlsTitle")}
            className="min-w-[52px] min-h-[48px] px-2 rounded-xl flex items-center justify-center gap-1 text-[var(--ks-text-secondary)] hover:bg-[var(--ks-bg-subtle)] transition-colors"
          >
            {sleepCountdown && (
              <span className="text-[11px] font-mono-tabular text-[var(--ks-accent)] font-semibold">
                {sleepCountdown}
              </span>
            )}
            <ChevronUp className="w-5 h-5" />
          </button>
        </div>
      </div>

      {/* Screen 3.6 — Expanded Player Controls Sheet */}
      <BottomSheet
        isOpen={expanded}
        onClose={() => setExpanded(false)}
        title={t(uiLang, "playerControlsTitle")}
        closeLabel={t(uiLang, "close")}
      >
        <div className="space-y-5">
          {/* Sentence progress timeline on current page */}
          {totalSentences > 0 && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs text-[var(--ks-text-muted)]">
                <span>{t(uiLang, "playerTimeline")}</span>
                <span className="font-mono-tabular">
                  {activeIdx + 1} / {totalSentences}
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={Math.max(0, totalSentences - 1)}
                value={activeIdx}
                onChange={(e) => {
                  const idx = Number(e.target.value);
                  playSentenceAt(book.id, pageNumber, idx, 0);
                }}
                aria-label={t(uiLang, "playerTimeline")}
                className="w-full accent-[var(--ks-accent)] h-2 cursor-pointer"
              />
            </div>
          )}

          {/* Page & Sentence transport controls */}
          <div className="grid grid-cols-5 gap-2 items-center">
            <button
              type="button"
              disabled={pageNumber <= 1}
              onClick={() => {
                triggerHaptic("light");
                goToReaderPage(book.id, pageNumber - 1, {
                  autoPlay: isPlaying,
                });
              }}
              aria-label={t(uiLang, "playerPrevPage")}
              className="min-h-[48px] rounded-xl border border-[var(--ks-border)] text-xs font-medium flex items-center justify-center disabled:opacity-40"
            >
              {t(uiLang, "pageShort", { page: Math.max(1, pageNumber - 1) })}
            </button>

            <button
              type="button"
              onClick={() => {
                triggerHaptic("light");
                prevSentence();
              }}
              aria-label={t(uiLang, "playerPrevSentence")}
              className="min-h-[48px] rounded-xl border border-[var(--ks-border)] flex items-center justify-center"
            >
              <SkipBack className="w-5 h-5 rtl-flip" />
            </button>

            <button
              type="button"
              onClick={() => {
                triggerHaptic("medium");
                togglePlayPause();
              }}
              aria-label={
                isPlaying ? t(uiLang, "playerPause") : t(uiLang, "playerPlay")
              }
              className="min-h-[52px] rounded-2xl bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] flex items-center justify-center shadow-xs"
            >
              {isPlaying ? (
                <Pause className="w-6 h-6 fill-current" />
              ) : (
                <Play className="w-6 h-6 fill-current ms-0.5" />
              )}
            </button>

            <button
              type="button"
              onClick={() => {
                triggerHaptic("light");
                nextSentence();
              }}
              aria-label={t(uiLang, "playerNextSentence")}
              className="min-h-[48px] rounded-xl border border-[var(--ks-border)] flex items-center justify-center"
            >
              <SkipForward className="w-5 h-5 rtl-flip" />
            </button>

            <button
              type="button"
              disabled={pageNumber >= book.pages.length}
              onClick={() => {
                triggerHaptic("light");
                goToReaderPage(book.id, pageNumber + 1, {
                  autoPlay: isPlaying,
                });
              }}
              aria-label={t(uiLang, "playerNextPage")}
              className="min-h-[48px] rounded-xl border border-[var(--ks-border)] text-xs font-medium flex items-center justify-center disabled:opacity-40"
            >
              {t(uiLang, "pageShort", {
                page: Math.min(book.pages.length, pageNumber + 1),
              })}
            </button>
          </div>

          {/* Speed Slider 0.5x - 3.0x */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold">{t(uiLang, "playerSpeed")}</span>
              <span className="font-mono-tabular font-semibold text-[var(--ks-accent)]">
                {settings.playbackRate.toFixed(2)}x
              </span>
            </div>
            <input
              type="range"
              min={0.5}
              max={3.0}
              step={0.05}
              value={settings.playbackRate}
              onChange={(e) =>
                updateSettings({ playbackRate: Number(e.target.value) })
              }
              aria-label={t(uiLang, "playerSpeed")}
              className="w-full accent-[var(--ks-accent)]"
            />
            <div className="grid grid-cols-5 gap-1.5">
              {SPEED_PRESETS.map((spd) => {
                const active = Math.abs(settings.playbackRate - spd) < 0.04;
                return (
                  <button
                    key={spd}
                    type="button"
                    onClick={() => {
                      triggerHaptic("selection");
                      updateSettings({ playbackRate: spd });
                    }}
                    className={`min-h-[42px] rounded-xl text-xs font-mono-tabular font-semibold border transition-colors ${
                      active
                        ? "bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] border-[var(--ks-accent)]"
                        : "border-[var(--ks-border)] text-[var(--ks-text-secondary)]"
                    }`}
                  >
                    {spd}x
                  </button>
                );
              })}
            </div>
          </div>

          {/* Pitch & Volume */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold">{t(uiLang, "playerPitch")}</span>
                <span className="font-mono-tabular text-[var(--ks-text-muted)]">
                  {settings.pitch.toFixed(2)}
                </span>
              </div>
              <input
                type="range"
                min={0.7}
                max={1.5}
                step={0.05}
                value={settings.pitch}
                onChange={(e) =>
                  updateSettings({ pitch: Number(e.target.value) })
                }
                aria-label={t(uiLang, "playerPitch")}
                className="w-full accent-[var(--ks-accent)]"
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold flex items-center gap-1.5">
                  <Volume2 className="w-4 h-4 text-[var(--ks-text-muted)]" />
                  {t(uiLang, "playerVolume")}
                </span>
                <span className="font-mono-tabular text-[var(--ks-text-muted)]">
                  {Math.round(settings.volume * 100)}%
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={settings.volume}
                onChange={(e) =>
                  updateSettings({ volume: Number(e.target.value) })
                }
                aria-label={t(uiLang, "playerVolume")}
                className="w-full accent-[var(--ks-accent)]"
              />
            </div>
          </div>

          {/* Voice Picker */}
          <div className="space-y-2">
            <label className="text-xs font-semibold block">
              {t(uiLang, "playerVoice")} · {activeGroup.label}
            </label>
            <select
              value={settings.preferredVoices[activeVoiceLang] || ""}
              onChange={(e) => {
                updateSettings({
                  preferredVoices: {
                    ...settings.preferredVoices,
                    [activeVoiceLang]: e.target.value || undefined,
                  },
                });
              }}
              aria-label={t(uiLang, "playerVoice")}
              className="w-full min-h-[48px] px-3 rounded-xl border border-[var(--ks-border)] bg-[var(--ks-bg)] text-sm text-[var(--ks-text)]"
            >
              <option value="">{t(uiLang, "voiceAutoDevice")}</option>
              {activeGroup.voices.map((v) => (
                <option key={v.name} value={v.name}>
                  {v.name} ({v.lang})
                </option>
              ))}
            </select>
          </div>

          {/* Sleep Timer */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold flex items-center gap-1.5">
                <Clock className="w-4 h-4 text-[var(--ks-text-muted)]" />
                {t(uiLang, "playerSleepTimer")}
              </span>
              {sleepCountdown && (
                <span className="font-mono-tabular text-[var(--ks-accent)] font-semibold">
                  {sleepCountdown}
                </span>
              )}
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              {sleepOptions.map((opt) => {
                const active = playback.sleepTimerMode === opt.mode;
                return (
                  <button
                    key={opt.mode}
                    type="button"
                    onClick={() => {
                      triggerHaptic("selection");
                      setSleepTimer(opt.mode);
                    }}
                    className={`min-h-[44px] px-2 rounded-xl text-xs font-medium border transition-colors ${
                      active
                        ? "bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] border-[var(--ks-accent)]"
                        : "border-[var(--ks-border)] text-[var(--ks-text-secondary)]"
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Auto-continue toggle */}
          <label className="min-h-[48px] flex items-center justify-between gap-3 pt-1 cursor-pointer">
            <span className="text-sm font-medium">
              {t(uiLang, "playerAutoContinue")}
            </span>
            <input
              type="checkbox"
              checked={settings.autoContinueNextPage}
              onChange={(e) =>
                updateSettings({ autoContinueNextPage: e.target.checked })
              }
              className="w-5 h-5 accent-[var(--ks-accent)]"
            />
          </label>
        </div>
      </BottomSheet>
    </>
  );
};
