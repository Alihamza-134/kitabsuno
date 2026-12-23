/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
import { useEffect } from "react";
import { AlertTriangle, CheckCircle2, FolderCheck, Trash2 } from "lucide-react";
import { useAppStore } from "./store/useAppStore";
import { useThemeSync } from "./hooks/useThemeSync";
import { AppShell } from "./components/AppShell";
import { BrandMark } from "./components/BrandMark";
import { ImageCropModal } from "./components/ImageCropModal";
import { PdfPasswordModal } from "./components/PdfPasswordModal";
import { PublicLegalPage } from "./components/PublicLegalPage";
import { SplashOnboarding } from "./screens/SplashOnboarding";
import { LibraryScreen } from "./screens/LibraryScreen";
import { ReaderScreen } from "./screens/ReaderScreen";
import { NowPlayingScreen } from "./screens/NowPlayingScreen";
import { SearchScreen } from "./screens/SearchScreen";
import { AnnotationsScreen } from "./screens/AnnotationsScreen";
import { VoicesDictionaryScreen } from "./screens/VoicesDictionaryScreen";
import { OcrManagerScreen } from "./screens/OcrManagerScreen";
import { ReadingStatisticsScreen } from "./screens/ReadingStatisticsScreen";
import { SettingsScreen } from "./screens/SettingsScreen";
import { t } from "./i18n";
import { formatBytes, triggerHaptic } from "./lib/rtl";
import { Capacitor } from "@capacitor/core";
import { App as CapacitorApp } from "@capacitor/app";
import {
  buildAppRouteHash,
  executeBackNavigation,
  minimizeApplication,
} from "./lib/backNavigation";
import { refreshRuntimeAppInfo } from "./lib/appVersion";

interface IncomingAndroidFilePayload {
  name: string;
  mimeType?: string;
  base64?: string;
  contentUri?: string;
  size?: number;
  scheme?: string;
  persisted?: boolean;
  lastModified?: number;
}

declare global {
  interface Window {
    __kitabsunoPendingIncomingFiles?: IncomingAndroidFilePayload[];
    __kitabsunoOpenIncomingFile?: (payload: IncomingAndroidFilePayload) => void;
  }
}

function decodeBase64ToFile(payload: IncomingAndroidFilePayload): File {
  const cleanB64 = (payload.base64 || "").replace(/\s+/g, "");
  const binStr = atob(cleanB64);
  const bytes = new Uint8Array(binStr.length);
  for (let i = 0; i < binStr.length; i++) {
    bytes[i] = binStr.charCodeAt(i);
  }
  return new File([bytes], payload.name || "SharedDocument", {
    type: payload.mimeType || "application/octet-stream",
  });
}

export default function App() {
  useThemeSync();

  const isLoadingLibrary = useAppStore((s) => s.isLoadingLibrary);
  const settings = useAppStore((s) => s.settings);
  const activeTab = useAppStore((s) => s.activeTab);
  const subScreen = useAppStore((s) => s.subScreen);
  const legalRoute = useAppStore((s) => s.legalRoute);
  const cropPrompt = useAppStore((s) => s.cropPrompt);
  const passwordPrompt = useAppStore((s) => s.passwordPrompt);
  const restoreSummary = useAppStore((s) => s.restoreSummary);
  const duplicatePrompt = useAppStore((s) => s.duplicatePrompt);
  const deletePrompt = useAppStore((s) => s.deletePrompt);
  const isPlaying = useAppStore((s) => s.playback.ttsState.isPlaying);

  const initApp = useAppStore((s) => s.initApp);
  const setLegalRoute = useAppStore((s) => s.setLegalRoute);
  const handleIncomingFile = useAppStore((s) => s.handleIncomingFile);
  const handleIncomingContentUri = useAppStore(
    (s) => s.handleIncomingContentUri
  );
  const confirmCroppedImage = useAppStore((s) => s.confirmCroppedImage);
  const cancelCropPrompt = useAppStore((s) => s.cancelCropPrompt);
  const cancelPasswordPrompt = useAppStore((s) => s.cancelPasswordPrompt);
  const dismissRestoreSummary = useAppStore((s) => s.dismissRestoreSummary);
  const resolveDuplicateImport = useAppStore((s) => s.resolveDuplicateImport);
  const cancelDuplicatePrompt = useAppStore((s) => s.cancelDuplicatePrompt);
  const confirmDeleteBooks = useAppStore((s) => s.confirmDeleteBooks);
  const cancelDeletePrompt = useAppStore((s) => s.cancelDeletePrompt);
  const showToast = useAppStore((s) => s.showToast);

  useEffect(() => {
    void initApp();
    void refreshRuntimeAppInfo();
  }, [initApp]);

  // Keep URL hash aligned with active tab / sub-screen (preserving legal path routes)
  useEffect(() => {
    if (typeof window === "undefined" || legalRoute) return;
    const nextHash = buildAppRouteHash(activeTab, subScreen);
    if (window.location.hash !== nextHash) {
      try {
        window.history.replaceState(
          null,
          "",
          `${window.location.pathname}${window.location.search}${nextHash}`
        );
      } catch {
        window.location.hash = nextHash;
      }
    }
  }, [activeTab, subScreen, legalRoute]);

  // Sync Capacitor Android hardware back button & browser popstate
  useEffect(() => {
    const runBack = () => {
      const s = useAppStore.getState();
      executeBackNavigation(
        {
          hasCropPrompt: Boolean(s.cropPrompt),
          hasPasswordPrompt: Boolean(s.passwordPrompt),
          hasDuplicatePrompt: Boolean(s.duplicatePrompt),
          hasDeletePrompt: Boolean(s.deletePrompt),
          hasRestoreSummary: Boolean(s.restoreSummary),
          addSheetOpen: s.addSheetOpen,
          hasLegalRoute: Boolean(s.legalRoute),
          hasSubScreen: Boolean(s.subScreen),
          activeTab: s.activeTab,
        },
        {
          cancelCropPrompt: s.cancelCropPrompt,
          cancelPasswordPrompt: s.cancelPasswordPrompt,
          cancelDuplicatePrompt: s.cancelDuplicatePrompt,
          cancelDeletePrompt: s.cancelDeletePrompt,
          dismissRestoreSummary: s.dismissRestoreSummary,
          closeAddSheet: () => s.setAddSheetOpen(false),
          closeLegalRoute: () => s.setLegalRoute(null),
          popSubScreen: s.popSubScreen,
          goToLibraryTab: () => s.setActiveTab("library"),
          showExitPromptToast: () =>
            s.showToast(t(s.settings.uiLanguage, "pressBackAgainToExit"), "info"),
          minimizeApp: minimizeApplication,
        }
      );
    };

    const onPopState = () => {
      const path = window.location.pathname.replace(/\/+$/, "");
      if (path === "/privacy" || path === "/privacy-policy") {
        setLegalRoute("privacy");
        return;
      }
      if (path === "/terms") {
        setLegalRoute("terms");
        return;
      }
      if (useAppStore.getState().legalRoute) {
        setLegalRoute(null);
      }
    };
    window.addEventListener("popstate", onPopState);

    let listenerHandle: { remove: () => Promise<void> } | null = null;
    if (Capacitor.isNativePlatform()) {
      void CapacitorApp.addListener("backButton", () => {
        runBack();
      })
        .then((handle) => {
          listenerHandle = handle;
        })
        .catch(() => {});
    }

    return () => {
      window.removeEventListener("popstate", onPopState);
      if (listenerHandle) {
        void listenerHandle.remove().catch(() => {});
      }
    };
  }, [setLegalRoute]);

  // Android "Open with / Share to KitabSuno" bridge
  useEffect(() => {
    if (isLoadingLibrary || typeof window === "undefined") return;

    const handleIncoming = (payload: IncomingAndroidFilePayload) => {
      if (!payload) return;
      try {
        if (payload.contentUri) {
          void handleIncomingContentUri({
            name: payload.name || "SharedDocument",
            mimeType: payload.mimeType,
            contentUri: payload.contentUri,
            size: payload.size,
            scheme: payload.scheme,
            persisted: payload.persisted,
            lastModified: payload.lastModified,
          });
          return;
        }
        if (payload.base64) {
          const file = decodeBase64ToFile(payload);
          void handleIncomingFile(file);
        }
      } catch (err) {
        showToast(
          err instanceof Error
            ? err.message
            : "Could not import shared file.",
          "error"
        );
      }
    };

    window.__kitabsunoOpenIncomingFile = handleIncoming;
    const queued = window.__kitabsunoPendingIncomingFiles;
    if (Array.isArray(queued) && queued.length > 0) {
      const copy = [...queued];
      window.__kitabsunoPendingIncomingFiles = [];
      for (const item of copy) {
        handleIncoming(item);
      }
    }

    return () => {
      if (window.__kitabsunoOpenIncomingFile === handleIncoming) {
        delete window.__kitabsunoOpenIncomingFile;
      }
    };
  }, [isLoadingLibrary, handleIncomingFile, handleIncomingContentUri, showToast]);

  // Screen WakeLock while reading/listening when Keep Screen Awake is enabled
  useEffect(() => {
    if (!settings.keepScreenAwake || !isPlaying) return;
    if (typeof navigator === "undefined" || !("wakeLock" in navigator)) return;

    let sentinel: { release: () => Promise<void> } | null = null;
    let cancelled = false;

    const wakeLockApi = (
      navigator as unknown as {
        wakeLock?: {
          request: (type: "screen") => Promise<{ release: () => Promise<void> }>;
        };
      }
    ).wakeLock;

    if (wakeLockApi) {
      wakeLockApi
        .request("screen")
        .then((s) => {
          if (cancelled) {
            void s.release().catch(() => {});
          } else {
            sentinel = s;
          }
        })
        .catch(() => {});
    }

    return () => {
      cancelled = true;
      if (sentinel) {
        void sentinel.release().catch(() => {});
      }
    };
  }, [settings.keepScreenAwake, isPlaying]);

  if (legalRoute) {
    return (
      <PublicLegalPage
        mode={legalRoute}
        onBack={() => setLegalRoute(null)}
        onSwitchMode={(next) => setLegalRoute(next)}
      />
    );
  }

  if (isLoadingLibrary) {
    return (
      <div className="min-h-dvh ks-surface flex flex-col items-center justify-center gap-3 px-4">
        <BrandMark size={52} className="shadow-sm rounded-2xl" />
        <div className="text-lg font-bold tracking-tight">
          {t(settings.uiLanguage, "appTitle")}
        </div>
        <div className="text-xs text-[var(--ks-text-muted)]">
          {t(settings.uiLanguage, "appSubtitle")}
        </div>
      </div>
    );
  }

  if (!settings.onboardingCompleted) {
    return <SplashOnboarding />;
  }

  const renderMainContent = () => {
    if (subScreen) {
      switch (subScreen.type) {
        case "reader":
          return <ReaderScreen bookId={subScreen.bookId} />;
        case "search":
          return (
            <SearchScreen
              bookId={subScreen.bookId}
              initialQuery={subScreen.initialQuery}
            />
          );
        case "annotations":
          return <AnnotationsScreen bookId={subScreen.bookId} />;
        case "voices":
          return <VoicesDictionaryScreen />;
        case "ocrManager":
          return <OcrManagerScreen bookId={subScreen.bookId} />;
        case "stats":
          return <ReadingStatisticsScreen />;
      }
    }

    switch (activeTab) {
      case "nowPlaying":
        return <NowPlayingScreen />;
      case "settings":
        return <SettingsScreen />;
      case "library":
      default:
        return <LibraryScreen />;
    }
  };

  const uiLang = settings.uiLanguage;

  return (
    <>
      <AppShell mainContent={renderMainContent()} />

      <ImageCropModal
        isOpen={Boolean(cropPrompt)}
        imageDataUrl={cropPrompt?.imageDataUrl || ""}
        title={cropPrompt?.title || "Scanned Page"}
        uiLanguage={uiLang}
        onConfirm={(croppedUrl) => void confirmCroppedImage(croppedUrl)}
        onCancel={cancelCropPrompt}
      />

      <PdfPasswordModal
        isOpen={Boolean(passwordPrompt)}
        fileName={
          passwordPrompt?.file?.name || passwordPrompt?.contentUri?.name || ""
        }
        incorrectPassword={Boolean(passwordPrompt?.incorrectPassword)}
        uiLanguage={uiLang}
        onUnlock={(password) => {
          if (passwordPrompt?.file) {
            void handleIncomingFile(passwordPrompt.file, password);
          } else if (passwordPrompt?.contentUri) {
            void handleIncomingContentUri(passwordPrompt.contentUri, password);
          }
        }}
        onCancel={cancelPasswordPrompt}
      />

      {/* Restore Summary Modal */}
      {restoreSummary && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="restore-summary-title"
        >
          <div className="w-full max-w-md rounded-3xl bg-[var(--ks-bg-elevated)] border border-[var(--ks-border-strong)] shadow-2xl p-5 space-y-4">
            <div className="flex items-center gap-3">
              <div className="w-11 h-11 rounded-2xl bg-[var(--ks-success)]/15 text-[var(--ks-success)] flex items-center justify-center shrink-0">
                <FolderCheck className="w-6 h-6" />
              </div>
              <div>
                <h2 id="restore-summary-title" className="text-base font-bold">
                  {t(uiLang, "restoreSummaryTitle")}
                </h2>
                <p className="text-xs font-semibold text-[var(--ks-accent)]">
                  {t(uiLang, "restoreSummaryStats", {
                    books: restoreSummary.books,
                    ocrPages: restoreSummary.ocrPages,
                  })}
                </p>
              </div>
            </div>

            {restoreSummary.rebuiltFromScan && (
              <div className="rounded-xl border border-[var(--ks-border)] bg-[var(--ks-bg-subtle)] p-3 text-xs text-[var(--ks-text-secondary)]">
                {t(uiLang, "restoreSummaryRebuiltFromScan")}
              </div>
            )}

            {restoreSummary.skippedItems.length > 0 && (
              <div className="rounded-xl border border-[var(--ks-warning)]/40 bg-[var(--ks-warning-soft)] p-3 space-y-1">
                <div className="text-xs font-bold text-[var(--ks-warning)]">
                  {t(uiLang, "restoreSummarySkipped", {
                    count: restoreSummary.skippedItems.length,
                  })}
                </div>
                <ul className="text-[11px] text-[var(--ks-text)] space-y-0.5 max-h-28 overflow-y-auto">
                  {restoreSummary.skippedItems.map((item, idx) => (
                    <li key={idx} className="truncate">
                      • {item}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <button
              type="button"
              onClick={dismissRestoreSummary}
              className="w-full min-h-[48px] rounded-2xl bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] text-sm font-semibold flex items-center justify-center gap-2"
            >
              <CheckCircle2 className="w-4 h-4" />
              <span>{t(uiLang, "restoreSummaryDoneBtn")}</span>
            </button>
          </div>
        </div>
      )}

      {/* Duplicate Book Import Prompt */}
      {duplicatePrompt && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="dup-book-title"
        >
          <div className="w-full max-w-md rounded-3xl bg-[var(--ks-bg-elevated)] border border-[var(--ks-border-strong)] shadow-2xl p-5 space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-2xl bg-[var(--ks-warning-soft)] text-[var(--ks-warning)] flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div className="space-y-1 min-w-0">
                <h2 id="dup-book-title" className="text-base font-bold">
                  {t(uiLang, "duplicateBookTitle")}
                </h2>
                <p className="text-xs text-[var(--ks-text-secondary)] leading-relaxed">
                  {t(uiLang, "duplicateBookDesc", {
                    title: duplicatePrompt.existingBook.title,
                  })}
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <button
                type="button"
                onClick={cancelDuplicatePrompt}
                className="min-h-[48px] px-3 rounded-xl border border-[var(--ks-border)] text-xs font-semibold"
              >
                {t(uiLang, "cancel")}
              </button>
              <button
                type="button"
                onClick={() => void resolveDuplicateImport("importAnyway")}
                className="min-h-[48px] px-3 rounded-xl border border-[var(--ks-border-strong)] text-xs font-semibold"
              >
                {t(uiLang, "duplicateImportAnyway")}
              </button>
              <button
                type="button"
                onClick={() => void resolveDuplicateImport("open")}
                className="min-h-[48px] px-3 rounded-xl bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] text-xs font-semibold"
              >
                {t(uiLang, "duplicateOpenExisting")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Safe Remove Confirmation Modal (never touches original files) */}
      {deletePrompt && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-book-modal-title"
        >
          <div className="w-full max-w-md rounded-3xl bg-[var(--ks-bg-elevated)] border border-[var(--ks-border-strong)] shadow-2xl p-5 space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-11 h-11 rounded-2xl bg-[var(--ks-danger-soft)] text-[var(--ks-danger)] flex items-center justify-center shrink-0">
                <Trash2 className="w-5 h-5" />
              </div>
              <div className="min-w-0 space-y-1">
                <h2
                  id="delete-book-modal-title"
                  className="text-base font-bold leading-snug"
                >
                  {deletePrompt.books.length === 1
                    ? t(uiLang, "deleteAppOnlySafeTitle", {
                        title: deletePrompt.books[0].title,
                      })
                    : t(uiLang, "deleteAppOnlyMultiTitle", {
                        count: deletePrompt.books.length,
                      })}
                </h2>
                <p className="text-xs text-[var(--ks-text-secondary)] leading-relaxed">
                  {t(uiLang, "deleteAppOnlyDefaultDesc")}
                </p>
                <p className="text-[11px] font-mono-tabular text-[var(--ks-text-muted)]">
                  {t(uiLang, "deleteTotalSize", {
                    size: formatBytes(deletePrompt.totalBytes),
                  })}
                </p>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2 pt-1">
              <button
                type="button"
                onClick={cancelDeletePrompt}
                className="min-h-[48px] rounded-2xl border border-[var(--ks-border-strong)] text-sm font-semibold"
              >
                {t(uiLang, "cancel")}
              </button>
              <button
                type="button"
                onClick={() => {
                  triggerHaptic("medium");
                  void confirmDeleteBooks("appOnly");
                }}
                className="min-h-[48px] rounded-2xl text-sm font-semibold bg-[var(--ks-accent)] text-[var(--ks-accent-fg)]"
              >
                {t(uiLang, "deleteConfirmBtn")}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
