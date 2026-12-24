import React, { useEffect } from "react";
import {
  AlertTriangle,
  BarChart3,
  BookOpen,
  Headphones,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  Settings,
  Wrench,
  X,
} from "lucide-react";
import { useAppStore } from "../store/useAppStore";
import { useResponsiveLayout } from "../hooks/useResponsiveLayout";
import { BrandMark } from "./BrandMark";
import { MiniPlayer } from "./MiniPlayer";
import { AddBookSheet } from "./AddBookSheet";
import { t } from "../i18n";
import { triggerHaptic } from "../lib/rtl";

interface AppShellProps {
  mainContent: React.ReactNode;
  hideBottomChrome?: boolean;
}

export const AppShell: React.FC<AppShellProps> = ({
  mainContent,
  hideBottomChrome = false,
}) => {
  const activeTab = useAppStore((s) => s.activeTab);
  const subScreen = useAppStore((s) => s.subScreen);
  const uiLang = useAppStore((s) => s.settings.uiLanguage);
  const setActiveTab = useAppStore((s) => s.setActiveTab);
  const pushSubScreen = useAppStore((s) => s.pushSubScreen);
  const setAddSheetOpen = useAppStore((s) => s.setAddSheetOpen);
  const extractionProgress = useAppStore((s) => s.extractionProgress);
  const deleteProgress = useAppStore((s) => s.deleteProgress);
  const failedCleanups = useAppStore((s) => s.failedCleanups);
  const undoDeleteToast = useAppStore((s) => s.undoDeleteToast);
  const toast = useAppStore((s) => s.toast);
  const dismissToast = useAppStore((s) => s.dismissToast);
  const undoPendingDelete = useAppStore((s) => s.undoPendingDelete);
  const retryFailedCleanup = useAppStore((s) => s.retryFailedCleanup);
  const dismissFailedCleanup = useAppStore((s) => s.dismissFailedCleanup);
  const isPlaying = useAppStore((s) => s.playback.ttsState.isPlaying);
  const hasActiveSession = useAppStore((s) => s.playback.hasActiveSession);

  const { isTabletOrDesktop } = useResponsiveLayout();
  const isFullscreenSub =
    hideBottomChrome || subScreen?.type === "reader";

  // Reset scroll position cleanly when switching top-level tabs or sub-screens
  const viewKey = subScreen
    ? `sub:${subScreen.type}:${"bookId" in subScreen ? subScreen.bookId || "" : ""}`
    : `tab:${activeTab}`;
  useEffect(() => {
    if (typeof window !== "undefined") {
      window.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
    }
  }, [viewKey]);

  const activeProgressBanner = deleteProgress?.active
    ? {
        stage: t(uiLang, "deleteConfirmBtn"),
        detail: `${deleteProgress.current} / ${deleteProgress.total}`,
      }
    : extractionProgress;

  const isLibraryActive = activeTab === "library" && !subScreen;
  const isToolsActive = activeTab === "tools" && !subScreen;
  const isPlayingActive = activeTab === "nowPlaying" && !subScreen;
  const isStatsActive = subScreen?.type === "stats";
  const isSettingsActive = activeTab === "settings" && !subScreen;

  const goToStats = () => {
    triggerHaptic("selection");
    if (subScreen?.type === "stats") return;
    if (subScreen) {
      setActiveTab("library");
      pushSubScreen({ type: "stats" });
    } else {
      pushSubScreen({ type: "stats" });
    }
  };

  return (
    <div className="min-h-dvh ks-surface flex flex-col">
      <a href="#main-content" className="skip-to-content">
        {t(uiLang, "tabLibrary")}
      </a>

      {/* Extraction / Migration / Bulk Delete Progress Banner */}
      {activeProgressBanner && (
        <div
          role="status"
          aria-live="polite"
          className="fixed top-3 inset-x-3 z-50 max-w-md mx-auto rounded-2xl ks-chrome border border-[var(--ks-border)] shadow-[var(--ks-shadow-float)] p-3.5 flex items-center gap-3"
        >
          <Loader2 className="w-5 h-5 animate-spin text-[var(--ks-accent)] shrink-0" />
          <div className="min-w-0 flex-1">
            <div className="text-xs font-semibold truncate">
              {activeProgressBanner.stage}
            </div>
            {activeProgressBanner.detail && (
              <div className="text-[11px] text-[var(--ks-text-muted)] truncate">
                {activeProgressBanner.detail}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Non-blocking toast */}
      {toast && !activeProgressBanner && (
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
            className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg text-[var(--ks-text-muted)] hover:bg-[var(--ks-bg-subtle)] transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Primary Workspace Layout: Single main screen on all viewports + slim nav rail on tablet/desktop */}
      <div
        className={`flex-1 min-h-0 flex ${
          isTabletOrDesktop && !isFullscreenSub ? "flex-row" : "flex-col"
        }`}
      >
        {isTabletOrDesktop && !isFullscreenSub && (
          <aside
            aria-label="Sidebar Navigation"
            className="w-[228px] shrink-0 border-e border-[var(--ks-border)] bg-[var(--ks-bg-elevated)]/65 h-dvh sticky top-0 flex flex-col px-3 py-4 gap-5"
          >
            {/* Brand Zone */}
            <button
              type="button"
              onClick={() => {
                triggerHaptic("selection");
                setActiveTab("library");
              }}
              className="flex items-center gap-2.5 px-2 py-1 text-start rounded-xl hover:bg-[var(--ks-bg-subtle)] transition-colors"
            >
              <BrandMark size={30} className="rounded-lg shrink-0" />
              <span className="text-base font-bold tracking-tight whitespace-nowrap truncate">
                {t(uiLang, "appTitle")}
              </span>
            </button>

            {/* Primary Add Book Action */}
            <button
              type="button"
              onClick={() => {
                triggerHaptic("medium");
                setAddSheetOpen(true);
              }}
              className="w-full min-h-[44px] px-4 rounded-xl bg-[var(--ks-accent)] hover:bg-[var(--ks-accent-hover)] text-[var(--ks-accent-fg)] text-sm font-semibold inline-flex items-center justify-center gap-2 shadow-xs whitespace-nowrap shrink-0 transition-colors active:scale-[0.98]"
            >
              <Plus className="w-4 h-4 shrink-0" />
              <span>{t(uiLang, "tabAdd")}</span>
            </button>

            {/* Navigation Links */}
            <nav aria-label="Primary Navigation" className="flex flex-col gap-1 flex-1">
              <button
                type="button"
                onClick={() => {
                  triggerHaptic("selection");
                  setActiveTab("library");
                }}
                aria-current={isLibraryActive ? "page" : undefined}
                className={`w-full min-h-[44px] px-3 rounded-xl flex items-center gap-3 text-sm whitespace-nowrap shrink-0 transition-colors ${
                  isLibraryActive
                    ? "bg-[var(--ks-accent-soft)] text-[var(--ks-accent)] font-semibold"
                    : "text-[var(--ks-text-secondary)] hover:bg-[var(--ks-bg-subtle)] hover:text-[var(--ks-text)] font-medium"
                }`}
              >
                <BookOpen className="w-[18px] h-[18px] shrink-0" />
                <span className="truncate">{t(uiLang, "tabLibrary")}</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  triggerHaptic("selection");
                  setActiveTab("tools");
                }}
                aria-current={isToolsActive ? "page" : undefined}
                className={`w-full min-h-[48px] px-3 rounded-xl flex items-center gap-3 text-sm whitespace-nowrap shrink-0 transition-colors ${
                  isToolsActive
                    ? "bg-[var(--ks-accent-soft)] text-[var(--ks-accent)] font-semibold"
                    : "text-[var(--ks-text-secondary)] hover:bg-[var(--ks-bg-subtle)] hover:text-[var(--ks-text)] font-medium"
                }`}
              >
                <Wrench className="w-[18px] h-[18px] shrink-0" />
                <span className="truncate">{t(uiLang, "tabTools")}</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  triggerHaptic("selection");
                  setActiveTab("nowPlaying");
                }}
                aria-current={isPlayingActive ? "page" : undefined}
                className={`w-full min-h-[44px] px-3 rounded-xl flex items-center gap-3 text-sm whitespace-nowrap shrink-0 transition-colors ${
                  isPlayingActive
                    ? "bg-[var(--ks-accent-soft)] text-[var(--ks-accent)] font-semibold"
                    : "text-[var(--ks-text-secondary)] hover:bg-[var(--ks-bg-subtle)] hover:text-[var(--ks-text)] font-medium"
                }`}
              >
                <Headphones
                  className={`w-[18px] h-[18px] shrink-0 ${
                    isPlaying ? "text-[var(--ks-accent)]" : ""
                  }`}
                />
                <span className="truncate">{t(uiLang, "tabContinue")}</span>
              </button>

              <button
                type="button"
                onClick={goToStats}
                aria-current={isStatsActive ? "page" : undefined}
                className={`w-full min-h-[44px] px-3 rounded-xl flex items-center gap-3 text-sm whitespace-nowrap shrink-0 transition-colors ${
                  isStatsActive
                    ? "bg-[var(--ks-accent-soft)] text-[var(--ks-accent)] font-semibold"
                    : "text-[var(--ks-text-secondary)] hover:bg-[var(--ks-bg-subtle)] hover:text-[var(--ks-text)] font-medium"
                }`}
              >
                <BarChart3 className="w-[18px] h-[18px] shrink-0" />
                <span className="truncate">{t(uiLang, "statsTitle")}</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  triggerHaptic("selection");
                  setActiveTab("settings");
                }}
                aria-current={isSettingsActive ? "page" : undefined}
                className={`w-full min-h-[44px] px-3 rounded-xl flex items-center gap-3 text-sm whitespace-nowrap shrink-0 transition-colors ${
                  isSettingsActive
                    ? "bg-[var(--ks-accent-soft)] text-[var(--ks-accent)] font-semibold"
                    : "text-[var(--ks-text-secondary)] hover:bg-[var(--ks-bg-subtle)] hover:text-[var(--ks-text)] font-medium"
                }`}
              >
                <Settings className="w-[18px] h-[18px] shrink-0" />
                <span className="truncate">{t(uiLang, "tabSettings")}</span>
              </button>
            </nav>
          </aside>
        )}

        <main id="main-content" className="flex-1 min-w-0 min-h-0 flex flex-col">
          {/* Partial Delete Failure Banners */}
          {failedCleanups.length > 0 && !isFullscreenSub && (
            <div className="px-4 pt-3 max-w-3xl w-full mx-auto space-y-2 z-30">
              {failedCleanups.map((item) => (
                <div
                  key={item.bookId}
                  role="alert"
                  className="rounded-2xl border border-[var(--ks-danger)]/45 bg-[var(--ks-danger-soft)] p-3.5 flex items-start gap-3"
                >
                  <AlertTriangle className="w-5 h-5 text-[var(--ks-danger)] shrink-0 mt-0.5" />
                  <div className="min-w-0 flex-1 space-y-2">
                    <div className="text-xs font-bold text-[var(--ks-danger)]">
                      {t(uiLang, "deletePartialFailureTitle", {
                        title: item.title,
                      })}
                    </div>
                    <p className="text-xs text-[var(--ks-text)] leading-relaxed">
                      {t(uiLang, "deletePartialFailureSteps", {
                        steps: item.failedSteps.join(", "),
                      })}
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          triggerHaptic("medium");
                          void retryFailedCleanup(item.bookId);
                        }}
                        className="min-h-[44px] px-3.5 rounded-xl bg-[var(--ks-danger)] text-white text-xs font-semibold inline-flex items-center gap-1.5"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        <span>{t(uiLang, "retryCleanup")}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => dismissFailedCleanup(item.bookId)}
                        className="min-h-[44px] px-3.5 rounded-xl border border-[var(--ks-border-strong)] bg-[var(--ks-bg-elevated)] text-xs font-semibold"
                      >
                        {t(uiLang, "dismiss")}
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="flex-1 min-w-0">{mainContent}</div>
        </main>
      </div>

      {/* 8-Second Delete Undo Snackbar */}
      {undoDeleteToast && (
        <div
          role="status"
          aria-live="polite"
          className={`fixed z-50 max-w-md rounded-2xl bg-[var(--ks-bg-elevated)] border border-[var(--ks-border-strong)] shadow-[var(--ks-shadow-float)] px-4 py-2.5 flex items-center justify-between gap-3 ks-fade-enter ${
            isTabletOrDesktop
              ? hasActiveSession && !isFullscreenSub
                ? "bottom-24 end-5 inset-x-auto w-[min(420px,calc(100vw-2rem))]"
                : "bottom-5 end-5 inset-x-auto w-[min(420px,calc(100vw-2rem))]"
              : isFullscreenSub
                ? "bottom-4 inset-x-3 mx-auto"
                : "bottom-[84px] inset-x-3 mx-auto"
          }`}
        >
          <span className="text-xs font-semibold truncate">
            {undoDeleteToast.count === 1
              ? `${t(uiLang, "deleteUndoToastSingle")} — ${undoDeleteToast.titles[0] || ""}`
              : t(uiLang, "deleteUndoToastMulti", {
                  count: undoDeleteToast.count,
                })}
          </span>
          <button
            type="button"
            onClick={() => {
              triggerHaptic("medium");
              void undoPendingDelete(undoDeleteToast.batchId);
            }}
            className="min-h-[44px] px-3.5 rounded-xl bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] text-xs font-bold inline-flex items-center gap-1.5 shrink-0"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>{t(uiLang, "undo")}</span>
          </button>
        </div>
      )}

      {/* Desktop Docked Mini-Player (only when session is active) */}
      {!isFullscreenSub && isTabletOrDesktop && hasActiveSession && (
        <div className="fixed bottom-4 end-4 z-40 w-[min(400px,calc(100vw-260px))] pointer-events-none">
          <div className="pointer-events-auto">
            <MiniPlayer />
          </div>
        </div>
      )}

      {/* Mobile Bottom Floating Mini-Player + 4-Tab Bar */}
      {!isFullscreenSub && !isTabletOrDesktop && (
        <div className="fixed bottom-0 inset-x-0 z-40 pointer-events-none">
          <div className="w-full pointer-events-auto">
            <MiniPlayer />
            <nav
              aria-label="Primary Navigation"
              className="ks-chrome border-t border-[var(--ks-border)] pb-safe"
            >
              <div className="grid grid-cols-5 items-center h-16 px-1">
                <button
                  type="button"
                  onClick={() => {
                    triggerHaptic("selection");
                    setActiveTab("library");
                  }}
                  aria-current={isLibraryActive ? "page" : undefined}
                  className={`min-h-[48px] flex flex-col items-center justify-center gap-0.5 rounded-xl transition-colors ${
                    isLibraryActive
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
                    triggerHaptic("selection");
                    setActiveTab("tools");
                  }}
                  aria-current={isToolsActive ? "page" : undefined}
                  className={`min-h-[48px] flex flex-col items-center justify-center gap-0.5 rounded-xl transition-colors ${
                    isToolsActive
                      ? "text-[var(--ks-accent)] font-semibold"
                      : "text-[var(--ks-text-muted)]"
                  }`}
                >
                  <Wrench className="w-5 h-5" />
                  <span className="text-[11px] leading-tight">
                    {t(uiLang, "tabTools")}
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
                  aria-current={isPlayingActive ? "page" : undefined}
                  className={`min-h-[48px] flex flex-col items-center justify-center gap-0.5 rounded-xl transition-colors ${
                    isPlayingActive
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
                  aria-current={isSettingsActive ? "page" : undefined}
                  className={`min-h-[48px] flex flex-col items-center justify-center gap-0.5 rounded-xl transition-colors ${
                    isSettingsActive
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
