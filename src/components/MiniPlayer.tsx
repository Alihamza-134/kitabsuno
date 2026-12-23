import React, { useRef } from "react";
import { Pause, Play, SkipForward } from "lucide-react";
import { useAppStore } from "../store/useAppStore";
import { BookCoverThumb } from "./BookCoverThumb";
import { t } from "../i18n";
import { triggerHaptic } from "../lib/rtl";

export const MiniPlayer: React.FC = () => {
  const playback = useAppStore((s) => s.playback);
  const books = useAppStore((s) => s.books);
  const uiLang = useAppStore((s) => s.settings.uiLanguage);
  const activeTab = useAppStore((s) => s.activeTab);
  const subScreen = useAppStore((s) => s.subScreen);
  const togglePlayPause = useAppStore((s) => s.togglePlayPause);
  const nextSentence = useAppStore((s) => s.nextSentence);
  const setActiveTab = useAppStore((s) => s.setActiveTab);

  const touchStartYRef = useRef<number | null>(null);

  if (
    !playback.hasActiveSession ||
    !playback.activeBookId ||
    (activeTab === "nowPlaying" && !subScreen)
  ) {
    return null;
  }

  const book = books.find((b) => b.id === playback.activeBookId);
  if (!book) return null;

  const isPlaying = playback.ttsState.isPlaying;
  const activeSentence =
    playback.sentences[playback.ttsState.activeSentenceIdx]?.text || "";

  return (
    <div
      onTouchStart={(e) => {
        touchStartYRef.current = e.touches[0]?.clientY ?? null;
      }}
      onTouchEnd={(e) => {
        const startY = touchStartYRef.current;
        const endY = e.changedTouches[0]?.clientY;
        touchStartYRef.current = null;
        if (startY !== null && endY !== undefined && startY - endY > 36) {
          triggerHaptic("light");
          setActiveTab("nowPlaying");
        }
      }}
      className="mx-3 mb-2 min-[900px]:mx-0 min-[900px]:mb-0 rounded-[18px] ks-chrome border border-[var(--ks-border)] shadow-[var(--ks-shadow-float)] px-2.5 py-1.5 flex items-center gap-2.5 ks-sheet-enter"
    >
      <button
        type="button"
        onClick={() => {
          triggerHaptic("light");
          setActiveTab("nowPlaying");
        }}
        aria-label={t(uiLang, "tabContinue")}
        className="flex-1 min-w-0 min-h-[48px] flex items-center gap-2.5 text-start"
      >
        <BookCoverThumb book={book} className="w-10 h-12 rounded-lg" />
        <div className="min-w-0 flex-1">
          <div
            dir="auto"
            className="text-sm font-semibold truncate text-[var(--ks-text)]"
          >
            {book.title}
          </div>
          <div
            dir="auto"
            className="text-xs text-[var(--ks-text-muted)] truncate"
          >
            {activeSentence ||
              t(uiLang, "readerPageOf", {
                current: playback.pageNumber,
                total: book.pages.length,
              })}
          </div>
        </div>
      </button>

      <div className="flex items-center gap-0.5 shrink-0">
        <button
          type="button"
          onClick={() => {
            triggerHaptic("medium");
            togglePlayPause();
          }}
          aria-label={
            isPlaying ? t(uiLang, "playerPause") : t(uiLang, "playerPlay")
          }
          className="touch-target flex items-center justify-center rounded-xl bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] shadow-xs active:scale-95 transition-transform"
        >
          {isPlaying ? (
            <Pause className="w-5 h-5 fill-current" />
          ) : (
            <Play className="w-5 h-5 fill-current rtl-flip" />
          )}
        </button>

        <button
          type="button"
          onClick={() => {
            triggerHaptic("selection");
            nextSentence();
          }}
          aria-label={t(uiLang, "playerNextSentence")}
          className="touch-target flex items-center justify-center rounded-xl text-[var(--ks-text)] hover:bg-[var(--ks-bg-subtle)] transition-colors"
        >
          <SkipForward className="w-5 h-5 rtl-flip" />
        </button>
      </div>
    </div>
  );
};
