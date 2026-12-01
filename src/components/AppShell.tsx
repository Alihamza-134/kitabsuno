import React from "react";
import {
  AlertTriangle,
  BookOpen,
  FolderOpen,
  Headphones,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  Settings,
  X,
} from "lucide-react";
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
  const migrationState = useAppStore((s) => s.migrationState);
  const deleteProgress = useAppStore((s) => s.deleteProgress);
  const folderIssue = useAppStore((s) => s.folderIssue);
  const failedCleanups = useAppStore((s) => s.failedCleanups);
  const undoDeleteToast = useAppStore((s) => s.undoDeleteToast);
  const toast = useAppStore((s) => s.toast);
  const dismissToast = useAppStore((s) => s.dismissToast);
  const relinkLibraryFolder = useAppStore((s) => s.relinkLibraryFolder);
  const undoPendingDelete = useAppStore((s) => s.undoPendingDelete);
  const retryFailedCleanup = useAppStore((s) => s.retryFailedCleanup);
  const dismissFailedCleanup = useAppStore((s) => s.dismissFailedCleanup);
  const isPlaying = useAppStore((s) => s.playback.ttsState.isPlaying);

  const { isTabletOrDesktop } = useResponsiveLayout();
  const isFullscreenSub =
    hideBottomChrome ||
    subScreen?.type === "reader" ||
    subScreen?.type === "importPreview";

  const activeProgressBanner = migrationState?.active
    ? {
        stage: migrationState.detail,
        detail:
          migrationState.total > 0
            ? `${migrationState.current} / ${migrationState.total}`
            : "",
      }
    : deleteProgress?.active
      ? {
          stage: t(uiLang, "deleteConfirmBtn"),
          detail: `${deleteProgress.current} / ${deleteProgress.total}`,
        }
      : extractionProgress;

  return (
    <div className="min-h-dvh ks-surface flex flex-col">
      <a href="#main-content" className="skip-to-content">
        {t(uiLang, "tabLibrary")}
      </a>

      {/* Top Recovery / Partial Delete Failure Banners */}
      {(folderIssue || failedCleanups.length > 0) && !isFullscreenSub && (
        <div className="px-3 pt-2 max-w-2xl w-full mx-auto space-y-2 z-30">
          {folderIssue && (
            <div
              role="alert"
              className="rounded-2xl border border-[var(--ks-warning)]/45 bg-[var(--ks-warning-soft)] p-3.5 flex items-start gap-3"
            >
              <AlertTriangle className="w-5 h-5 text-[var(--ks-warning)] shrink-0 mt-0.5" />
              <div className="min-w-0 flex-1 space-y-2">
                <div className="text-xs font-bold text-[var(--ks-warning)]">
                  {t(uiLang, "folderPermissionLostTitle")}
                </div>
                <p className="text-xs text-[var(--ks-text)] leading-relaxed">
                  {folderIssue.reason === "not_found"
                    ? t(uiLang, "folderNotFoundDesc")
                    : t(uiLang, "folderPermissionLostDesc")}
                </p>
                <button
                  type="button"
                  onClick={() => {
                    triggerHaptic("medium");
                    void relinkLibraryFolder();
                  }}
                  className="min-h-[44px] px-3.5 rounded-xl bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] text-xs font-semibold inline-flex items-center gap-1.5"
                >
                  <FolderOpen className="w-4 h-4" />
                  <span>{t(uiLang, "folderRelinkBtn")}</span>
                </button>
              </div>
            </div>
          )}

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

      {/* 8-Second Delete Undo Snackbar */}
      {undoDeleteToast && (
        <div
          role="status"
          aria-live="polite"
          className={`fixed inset-x-3 z-50 max-w-md mx-auto rounded-2xl bg-[var(--ks-bg-elevated)] border border-[var(--ks-border-strong)] shadow-[var(--ks-shadow-float)] px-4 py-2.5 flex items-center justify-between gap-3 ks-fade-enter ${
            isFullscreenSub ? "bottom-4" : "bottom-[84px]"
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
