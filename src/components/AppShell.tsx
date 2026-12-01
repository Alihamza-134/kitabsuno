import React from "react";
import { BookOpen, Headphones, Loader2, Plus, Settings, X } from "lucide-react";
import { useAppStore } from "../store/useAppStore";
import { useResponsiveLayout } from "../hooks/useResponsiveLayout";
import { MiniPlayer } from "./MiniPlayer";
import { AddBookSheet } from "./AddBookSheet";
import { t } from "../i18n";
import { triggerHaptic } from "../lib/rtl";

interface AppShellProps {
  libraryView: React.ReactNode;
  mainContent: React.ReactNode;
  hideBottomChrome?: boolean;
}

export const AppShell: React.FC<AppShellProps> = ({
  libraryView,
  mainContent,
  hideBottomChrome = false,
}) => {
  const activeTab = useAppStore((s) => s.activeTab);
  const subScreen = useAppStore((s) => s.subScreen);
  const uiLang = useAppStore((s) => s.settings.uiLanguage);
  const setActiveTab = useAppStore((s) => s.setActiveTab);
  const setAddSheetOpen = useAppStore((s) => s.setAddSheetOpen);
  const extractionProgress = useAppStore((s) => s.extractionProgress);
  const toast = useAppStore((s) => s.toast);
  const dismissToast = useAppStore((s) => s.dismissToast);
  const isPlaying = useAppStore((s) => s.playback.ttsState.isPlaying);

  const { isTabletOrDesktop } = useResponsiveLayout();
  const isFullscreenSub =
    hideBottomChrome ||
    subScreen?.type === "reader" ||
    subScreen?.type === "importPreview";

  return (
    <div className="min-h-dvh ks-surface flex flex-col">
      <a href="#main-content" className="skip-to-content">
        {t(uiLang, "tabLibrary")}
      </a>

      {/* Extraction progress banner */}
      {extractionProgress && (
        <div
          role="status"
          aria-live="polite"
          className="fixed top-3 inset-x-3 z-50 max-w-md mx-auto rounded-2xl ks-chrome border border-[var(--ks-border)] shadow-[var(--ks-shadow-float)] p-3.5 flex items-center gap-3"
        >
          <Loader2 className="w-5 h-5 animate-spin text-[var(--ks-accent)] shrink-0" />
          <div className="min-w-0 flex-1">
            <div className="text-xs font-semibold truncate">
              {extractionProgress.stage}
            </div>
            <div className="text-[11px] text-[var(--ks-text-muted)] truncate">
              {extractionProgress.detail}
            </div>
          </div>
        </div>
      )}

      {/* Non-blocking toast */}
      {toast && !extractionProgress && (
        <div
          role="status"
          aria-live="polite"
          className="fixed top-3 inset-x-3 z-50 max-w-md mx-auto rounded-2xl bg-[var(--ks-bg-elevated)] border border-[var(--ks-border-strong)] shadow-[var(--ks-shadow-float)] px-3.5 py-2.5 flex items-center justify-between gap-2 ks-fade-enter"
        >
          <span
            className={`text-xs font-medium ${
              toast.tone === "error"
                ? "text-[var(--ks-danger)]"
                : toast.tone === "success"
                  ? "text-[var(--ks-success)]"
                  : "text-[var(--ks-text)]"
            }`}
          >
            {toast.message}
          </span>
          <button
            type="button"
            onClick={dismissToast}
            aria-label={t(uiLang, "close")}
            className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg text-[var(--ks-text-muted)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Main Content Area (2-pane on tablet/desktop when showing Reader or Library+Detail) */}
      <main
        id="main-content"
        className={`flex-1 min-h-0 ${
          isTabletOrDesktop && !isFullscreenSub
            ? "grid grid-cols-[360px_1fr] max-w-7xl w-full mx-auto"
            : isTabletOrDesktop && subScreen?.type === "reader"
              ? "grid grid-cols-[340px_1fr] w-full"
              : "w-full"
        }`}
      >
        {isTabletOrDesktop &&
        (subScreen?.type === "reader" || !isFullscreenSub) ? (
          <>
            <aside className="border-e border-[var(--ks-border)] h-dvh sticky top-0 overflow-y-auto desk-scroll">
              {libraryView}
            </aside>
            <section className="min-w-0 min-h-dvh">{mainContent}</section>
          </>
        ) : (
          <section className="w-full min-w-0">{mainContent}</section>
        )}
      </main>

      {/* Bottom Floating Mini-Player + 4-Tab Bar (Mobile & Tablet Base Chrome) */}
      {!isFullscreenSub && (
        <div className="fixed bottom-0 inset-x-0 z-40 pointer-events-none">
          <div className="max-w-xl mx-auto pointer-events-auto">
            <MiniPlayer />
            <nav
              aria-label="Primary Navigation"
              className="ks-chrome border-t border-[var(--ks-border)] pb-safe"
            >
              <div className="grid grid-cols-4 items-center h-16 px-1">
                <button
                  type="button"
                  onClick={() => {
                    triggerHaptic("selection");
                    setActiveTab("library");
                  }}
                  aria-current={
                    activeTab === "library" && !subScreen ? "page" : undefined
                  }
                  className={`min-h-[48px] flex flex-col items-center justify-center gap-0.5 rounded-xl transition-colors ${
                    activeTab === "library" && !subScreen
                      ? "text-[var(--ks-accent)] font-semibold"
                      : "text-[var(--ks-text-muted)]"
                  }`}
                >
                  <BookOpen className="w-5 h-5" />
                  <span className="text-[11px] leading-tight">
                    {t(uiLang, "tabLibrary")}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    triggerHaptic("medium");
                    setAddSheetOpen(true);
                  }}
                  aria-label={t(uiLang, "addBookTitle")}
                  className="min-h-[48px] flex flex-col items-center justify-center gap-0.5 text-[var(--ks-text)]"
                >
                  <span className="w-10 h-7 rounded-2xl bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] flex items-center justify-center shadow-xs">
                    <Plus className="w-5 h-5" />
                  </span>
                  <span className="text-[11px] font-medium leading-tight">
                    {t(uiLang, "tabAdd")}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    triggerHaptic("selection");
                    setActiveTab("nowPlaying");
                  }}
                  aria-current={
                    activeTab === "nowPlaying" && !subScreen
                      ? "page"
                      : undefined
                  }
                  className={`min-h-[48px] flex flex-col items-center justify-center gap-0.5 rounded-xl transition-colors ${
                    activeTab === "nowPlaying" && !subScreen
                      ? "text-[var(--ks-accent)] font-semibold"
                      : "text-[var(--ks-text-muted)]"
                  }`}
                >
                  <Headphones
                    className={`w-5 h-5 ${isPlaying ? "text-[var(--ks-accent)]" : ""}`}
                  />
                  <span className="text-[11px] leading-tight">
                    {t(uiLang, "tabContinue")}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    triggerHaptic("selection");
                    setActiveTab("settings");
                  }}
                  aria-current={
                    activeTab === "settings" && !subScreen ? "page" : undefined
                  }
                  className={`min-h-[48px] flex flex-col items-center justify-center gap-0.5 rounded-xl transition-colors ${
                    activeTab === "settings" && !subScreen
                      ? "text-[var(--ks-accent)] font-semibold"
                      : "text-[var(--ks-text-muted)]"
                  }`}
                >
                  <Settings className="w-5 h-5" />
                  <span className="text-[11px] leading-tight">
                    {t(uiLang, "tabSettings")}
                  </span>
                </button>
              </div>
            </nav>
          </div>
        </div>
      )}

      <AddBookSheet />
    </div>
  );
};
