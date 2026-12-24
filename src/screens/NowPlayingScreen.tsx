import React, { useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Clock,
  ExternalLink,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  Volume2,
} from "lucide-react";
import { useAppStore, type SleepTimerMode } from "../store/useAppStore";
import { BookCoverThumb } from "../components/BookCoverThumb";
import { BottomSheet } from "../components/BottomSheet";
import { openDeviceTtsSettings } from "../lib/ttsEngine";
import { t } from "../i18n";
import { triggerHaptic } from "../lib/rtl";

const SPEEDS = [0.75, 1.0, 1.25, 1.5, 2.0];

export const NowPlayingScreen: React.FC = () => {
  const books = useAppStore((s) => s.books);
  const playback = useAppStore((s) => s.playback);
  const settings = useAppStore((s) => s.settings);
  const uiLang = settings.uiLanguage;

  const setActiveTab = useAppStore((s) => s.setActiveTab);
  const pushSubScreen = useAppStore((s) => s.pushSubScreen);
  const openBookInReader = useAppStore((s) => s.openBookInReader);
  const togglePlayPause = useAppStore((s) => s.togglePlayPause);
  const nextSentence = useAppStore((s) => s.nextSentence);
  const prevSentence = useAppStore((s) => s.prevSentence);
  const goToReaderPage = useAppStore((s) => s.goToReaderPage);
  const playSentenceAt = useAppStore((s) => s.playSentenceAt);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const setSleepTimer = useAppStore((s) => s.setSleepTimer);
  const showToast = useAppStore((s) => s.showToast);

  const [sleepSheetOpen, setSleepSheetOpen] = useState(false);

  const activeBook =
    books.find((b) => b.id === playback.activeBookId) ||
    books.find((b) => (b.lastRead?.progressPct || 0) > 0) ||
    books[0] ||
    null;

  if (!activeBook) {
    return (
      <div className="min-h-dvh flex flex-col pb-32">
        <header className="sticky top-0 z-20 ks-chrome border-b border-[var(--ks-border)] pt-safe">
          <div className="max-w-lg mx-auto px-3 h-14 flex items-center gap-1">
            <button
              type="button"
              onClick={() => {
                triggerHaptic("selection");
                setActiveTab("library");
              }}
              aria-label={t(uiLang, "back")}
              className="touch-target flex items-center justify-center rounded-xl text-[var(--ks-text)] hover:bg-[var(--ks-bg-subtle)] transition-colors shrink-0"
            >
              <ArrowLeft className="w-5 h-5 rtl-flip" />
            </button>
            <h1 className="text-base sm:text-lg font-bold tracking-tight truncate">
              {t(uiLang, "tabContinue")}
            </h1>
          </div>
        </header>
        <div className="flex-1 flex flex-col items-center justify-center px-6 text-center">
          <BookOpen className="w-12 h-12 text-[var(--ks-text-muted)] mb-3" />
          <h2 className="text-lg font-bold">{t(uiLang, "nowPlayingEmpty")}</h2>
          <p className="text-sm text-[var(--ks-text-muted)] mt-1 max-w-xs">
            {t(uiLang, "nowPlayingEmptyDesc")}
          </p>
          <button
            type="button"
            onClick={() => setActiveTab("library")}
            className="mt-5 min-h-[48px] px-5 rounded-2xl bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] text-sm font-semibold"
          >
            {t(uiLang, "nowPlayingBrowse")}
          </button>
        </div>
      </div>
    );
  }

  const pageNum =
    playback.activeBookId === activeBook.id
      ? playback.pageNumber
      : (activeBook.lastRead?.pageIndex ?? 0) + 1;
  const pageObj =
    activeBook.pages.find((p) => p.pageNumber === pageNum) || activeBook.pages[0];
  const sentences =
    playback.activeBookId === activeBook.id ? playback.sentences : [];
  const activeIdx = Math.min(
    Math.max(0, playback.ttsState.activeSentenceIdx),
    Math.max(0, sentences.length - 1)
  );
  const isPlaying =
    playback.activeBookId === activeBook.id && playback.ttsState.isPlaying;

  const prevLine = activeIdx > 0 ? sentences[activeIdx - 1] : null;
  const currLine = sentences[activeIdx] || null;
  const nextLine =
    activeIdx + 1 < sentences.length ? sentences[activeIdx + 1] : null;

  const isUrduOrArabic =
    (currLine?.language || activeBook.primaryLanguage) === "ur" ||
    (currLine?.language || activeBook.primaryLanguage) === "ar" ||
    activeBook.primaryLanguage === "mixed";

  const cycleSpeed = () => {
    triggerHaptic("selection");
    const next =
      SPEEDS.find((s) => s > settings.playbackRate + 0.05) ?? SPEEDS[0];
    updateSettings({ playbackRate: next });
  };

  const sleepOptions: Array<{ mode: SleepTimerMode; label: string }> = [
    { mode: "off", label: t(uiLang, "sleepOff") },
    { mode: "15", label: t(uiLang, "sleepMin", { min: 15 }) },
    { mode: "30", label: t(uiLang, "sleepMin", { min: 30 }) },
    { mode: "60", label: t(uiLang, "sleepMin", { min: 60 }) },
    { mode: "endPage", label: t(uiLang, "sleepEndPage") },
    { mode: "endChapter", label: t(uiLang, "sleepEndChapter") },
  ];

  return (
    <div className="min-h-dvh pb-44 min-[900px]:pb-24">
      <header className="sticky top-0 z-20 ks-chrome border-b border-[var(--ks-border)] pt-safe">
        <div className="max-w-lg mx-auto px-3 h-14 flex items-center justify-between gap-2">
          <div className="flex items-center gap-1 min-w-0">
            <button
              type="button"
              onClick={() => {
                triggerHaptic("selection");
                setActiveTab("library");
              }}
              aria-label={t(uiLang, "back")}
              className="touch-target flex items-center justify-center rounded-xl text-[var(--ks-text)] hover:bg-[var(--ks-bg-subtle)] transition-colors shrink-0"
            >
              <ArrowLeft className="w-5 h-5 rtl-flip" />
            </button>
            <h1 className="text-base sm:text-lg font-bold tracking-tight truncate">
              {t(uiLang, "tabContinue")}
            </h1>
          </div>
          <button
            type="button"
            onClick={() => openBookInReader(activeBook.id, pageNum)}
            className="min-h-[40px] px-3 rounded-xl border border-[var(--ks-border)] text-xs font-semibold flex items-center gap-1.5 text-[var(--ks-accent)] shrink-0"
          >
            <BookOpen className="w-4 h-4" />
            {t(uiLang, "playerGoToReader")}
          </button>
        </div>
      </header>

      <div className="max-w-lg mx-auto px-4 pt-4 space-y-6">

        {/* Cover + Book Header */}
        <div className="flex flex-col items-center text-center gap-3">
          <BookCoverThumb
            book={activeBook}
            className="w-36 h-48 shadow-[var(--ks-shadow-float)]"
          />
          <div className="space-y-0.5 max-w-sm">
            <h2 dir="auto" className="text-lg font-bold leading-snug line-clamp-2">
              {activeBook.title}
            </h2>
            <p className="text-xs text-[var(--ks-text-muted)]">
              {pageObj?.chapterTitle ? `${pageObj.chapterTitle} · ` : ""}
              {t(uiLang, "readerPageOf", {
                current: pageNum,
                total: activeBook.pages.length,
              })}
            </p>
          </div>
        </div>

        {/* 3-line Karaoke Sentence Stage */}
        <div className="ks-card p-5 space-y-3 min-h-[176px] flex flex-col justify-center text-center">
          {currLine ? (
            <>
              <p
                dir={prevLine?.dir || "auto"}
                className="text-xs text-[var(--ks-text-muted)] opacity-60 line-clamp-1"
              >
                {prevLine?.text || "\u00A0"}
              </p>
              <p
                dir={currLine.dir}
                className={`font-semibold rounded-xl px-4 py-3 ${
                  isUrduOrArabic
                    ? settings.urduFont === "nastaliq"
                      ? "font-urdu-nastaliq text-lg"
                      : "font-arabic-naskh text-lg"
                    : "font-prose-en text-base"
                }`}
                style={{
                  backgroundColor: "var(--ks-highlight-sentence)",
                }}
              >
                {currLine.text}
              </p>
              <p
                dir={nextLine?.dir || "auto"}
                className="text-xs text-[var(--ks-text-muted)] opacity-60 line-clamp-1"
              >
                {nextLine?.text || "\u00A0"}
              </p>
            </>
          ) : (
            <p className="text-sm text-[var(--ks-text-muted)] line-clamp-3">
              {(pageObj?.text || activeBook.rawText || "").trim() ||
                t(uiLang, "readerNoPageText")}
            </p>
          )}
        </div>

        {/* Scrubber */}
        {sentences.length > 0 && (
          <div className="space-y-1">
            <input
              type="range"
              min={0}
              max={Math.max(0, sentences.length - 1)}
              value={activeIdx}
              onChange={(e) =>
                playSentenceAt(
                  activeBook.id,
                  pageNum,
                  Number(e.target.value),
                  0
                )
              }
              aria-label={t(uiLang, "playerTimeline")}
              className="w-full accent-[var(--ks-accent)]"
            />
            <div className="flex items-center justify-between text-[11px] font-mono-tabular text-[var(--ks-text-muted)]">
              <span>{activeIdx + 1}</span>
              <span>{sentences.length}</span>
            </div>
          </div>
        )}

        {/* TTS Voice Error / Install Voice Banner */}
        {playback.activeBookId === activeBook.id && playback.ttsState.fallbackNotice && (
          <div
            role="alert"
            className="rounded-2xl border border-[var(--ks-warning)]/40 bg-[var(--ks-warning-soft)] p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
          >
            <div className="flex items-start gap-2.5 min-w-0">
              <AlertTriangle className="w-4 h-4 text-[var(--ks-warning)] shrink-0 mt-0.5" />
              <p className="text-xs leading-relaxed text-[var(--ks-text)]">
                {playback.ttsState.fallbackNotice}
              </p>
            </div>
            {playback.ttsState.errorRequiresVoiceInstall && (
              <button
                type="button"
                onClick={() => {
                  triggerHaptic("selection");
                  const opened = openDeviceTtsSettings();
                  if (!opened) {
                    showToast(t(uiLang, "voiceInstallWebHint"), "info");
                  }
                }}
                className="min-h-[42px] px-3.5 rounded-xl bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <span>{t(uiLang, "installVoiceBtn")}</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        )}

        {/* Primary Transport Controls */}
        <div className="flex items-center justify-center gap-3">
          <button
            type="button"
            disabled={pageNum <= 1}
            onClick={() => {
              triggerHaptic("light");
              goToReaderPage(activeBook.id, pageNum - 1, {
                autoPlay: isPlaying,
              });
            }}
            aria-label={t(uiLang, "playerPrevPage")}
            className="touch-target flex items-center justify-center rounded-2xl border border-[var(--ks-border)] text-[var(--ks-text)] disabled:opacity-35"
          >
            <ChevronLeft className="w-5 h-5 rtl-flip" />
          </button>

          <button
            type="button"
            onClick={() => {
              triggerHaptic("light");
              prevSentence();
            }}
            aria-label={t(uiLang, "playerPrevSentence")}
            className="touch-target flex items-center justify-center rounded-2xl border border-[var(--ks-border)] text-[var(--ks-text)]"
          >
            <SkipBack className="w-5 h-5 rtl-flip" />
          </button>

          <button
            type="button"
            onClick={() => {
              triggerHaptic("medium");
              if (playback.activeBookId !== activeBook.id) {
                goToReaderPage(activeBook.id, pageNum, {
                  autoPlay: true,
                  sentenceIndex: activeBook.lastRead?.sentenceIndex ?? 0,
                });
              } else {
                togglePlayPause();
              }
            }}
            aria-label={
              isPlaying ? t(uiLang, "playerPause") : t(uiLang, "playerPlay")
            }
            className="w-16 h-16 rounded-2xl bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] flex items-center justify-center shadow-[var(--ks-shadow-float)] active:scale-95 transition-transform"
          >
            {isPlaying ? (
              <Pause className="w-7 h-7 fill-current" />
            ) : (
              <Play className="w-7 h-7 fill-current ms-0.5" />
            )}
          </button>

          <button
            type="button"
            onClick={() => {
              triggerHaptic("light");
              nextSentence();
            }}
            aria-label={t(uiLang, "playerNextSentence")}
            className="touch-target flex items-center justify-center rounded-2xl border border-[var(--ks-border)] text-[var(--ks-text)]"
          >
            <SkipForward className="w-5 h-5 rtl-flip" />
          </button>

          <button
            type="button"
            disabled={pageNum >= activeBook.pages.length}
            onClick={() => {
              triggerHaptic("light");
              goToReaderPage(activeBook.id, pageNum + 1, {
                autoPlay: isPlaying,
              });
            }}
            aria-label={t(uiLang, "playerNextPage")}
            className="touch-target flex items-center justify-center rounded-2xl border border-[var(--ks-border)] text-[var(--ks-text)] disabled:opacity-35"
          >
            <ChevronRight className="w-5 h-5 rtl-flip" />
          </button>
        </div>

        {/* Speed + Sleep Timer Buttons */}
        <div className="grid grid-cols-2 gap-3">
          <button
            type="button"
            onClick={cycleSpeed}
            className="min-h-[48px] rounded-2xl border border-[var(--ks-border)] bg-[var(--ks-bg-elevated)] px-4 flex items-center justify-between text-sm font-medium"
          >
            <span className="text-[var(--ks-text-muted)]">
              {t(uiLang, "playerSpeed")}
            </span>
            <span className="font-mono-tabular font-bold text-[var(--ks-accent)]">
              {settings.playbackRate.toFixed(2)}x
            </span>
          </button>

          <button
            type="button"
            onClick={() => setSleepSheetOpen(true)}
            className="min-h-[48px] rounded-2xl border border-[var(--ks-border)] bg-[var(--ks-bg-elevated)] px-4 flex items-center justify-between text-sm font-medium"
          >
            <span className="flex items-center gap-1.5 text-[var(--ks-text-muted)]">
              <Clock className="w-4 h-4" />
              {t(uiLang, "playerSleepTimer")}
            </span>
            <span className="font-semibold text-[var(--ks-accent)]">
              {playback.sleepTimerMode === "off"
                ? t(uiLang, "sleepOff")
                : playback.sleepTimerMode}
            </span>
          </button>
        </div>

        {/* Active Voice Selector */}
        <button
          type="button"
          onClick={() => {
            triggerHaptic("selection");
            pushSubScreen({ type: "voices" });
          }}
          className="w-full min-h-[52px] rounded-2xl border border-[var(--ks-border)] bg-[var(--ks-bg-elevated)] px-4 flex items-center justify-between gap-3 text-sm font-medium hover:bg-[var(--ks-bg-subtle)] transition-colors"
        >
          <span className="flex items-center gap-2 min-w-0 text-[var(--ks-text-muted)]">
            <Volume2 className="w-4 h-4 text-[var(--ks-accent)] shrink-0" />
            <span className="shrink-0">{t(uiLang, "activeVoiceLabel")}</span>
            <span className="text-[var(--ks-text)] font-semibold truncate">
              {activeBook.primaryLanguage === "ur"
                ? `${t(uiLang, "langUrdu")} · ${t(uiLang, "comingSoon")}`
                : settings.preferredVoices?.[
                    activeBook.primaryLanguage === "ar" ? "ar" : "en"
                  ] || t(uiLang, "voiceAutoDevice")}
            </span>
          </span>
          <span className="text-xs font-semibold text-[var(--ks-accent)] shrink-0">
            {t(uiLang, "changeVoiceBtn")}
          </span>
        </button>
      </div>

      <BottomSheet
        isOpen={sleepSheetOpen}
        onClose={() => setSleepSheetOpen(false)}
        title={t(uiLang, "playerSleepTimer")}
        closeLabel={t(uiLang, "close")}
      >
        <div className="grid grid-cols-2 gap-2">
          {sleepOptions.map((opt) => {
            const active = playback.sleepTimerMode === opt.mode;
            return (
              <button
                key={opt.mode}
                type="button"
                onClick={() => {
                  triggerHaptic("selection");
                  setSleepTimer(opt.mode);
                  setSleepSheetOpen(false);
                }}
                className={`min-h-[48px] rounded-xl border text-sm font-medium ${
                  active
                    ? "bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] border-[var(--ks-accent)]"
                    : "border-[var(--ks-border)]"
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </BottomSheet>
    </div>
  );
};
