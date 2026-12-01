/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
import { useEffect } from "react";
import { useAppStore } from "./store/useAppStore";
import { useThemeSync } from "./hooks/useThemeSync";
import { AppShell } from "./components/AppShell";
import { BrandMark } from "./components/BrandMark";
import { ImageCropModal } from "./components/ImageCropModal";
import { PdfPasswordModal } from "./components/PdfPasswordModal";
import { PublicLegalPage } from "./components/PublicLegalPage";
import { SplashOnboarding } from "./screens/SplashOnboarding";
import { LibraryScreen } from "./screens/LibraryScreen";
import { ImportPreviewScreen } from "./screens/ImportPreviewScreen";
import { ReaderScreen } from "./screens/ReaderScreen";
import { NowPlayingScreen } from "./screens/NowPlayingScreen";
import { SearchScreen } from "./screens/SearchScreen";
import { AnnotationsScreen } from "./screens/AnnotationsScreen";
import { VoicesDictionaryScreen } from "./screens/VoicesDictionaryScreen";
import { OcrManagerScreen } from "./screens/OcrManagerScreen";
import { SettingsScreen } from "./screens/SettingsScreen";
import { t } from "./i18n";

interface IncomingAndroidFilePayload {
  name: string;
  mimeType?: string;
  base64: string;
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
  const isPlaying = useAppStore((s) => s.playback.ttsState.isPlaying);

  const initApp = useAppStore((s) => s.initApp);
  const setLegalRoute = useAppStore((s) => s.setLegalRoute);
  const handleIncomingFile = useAppStore((s) => s.handleIncomingFile);
  const confirmCroppedImage = useAppStore((s) => s.confirmCroppedImage);
  const cancelCropPrompt = useAppStore((s) => s.cancelCropPrompt);
  const cancelPasswordPrompt = useAppStore((s) => s.cancelPasswordPrompt);
  const showToast = useAppStore((s) => s.showToast);

  useEffect(() => {
    void initApp();
  }, [initApp]);

  // Sync browser back/forward navigation on legal routes
  useEffect(() => {
    const onPopState = () => {
      const path = window.location.pathname.replace(/\/+$/, "");
      if (path === "/privacy" || path === "/privacy-policy") {
        setLegalRoute("privacy");
      } else if (path === "/terms") {
        setLegalRoute("terms");
      } else {
        setLegalRoute(null);
      }
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [setLegalRoute]);

  // Android "Open with / Share to KitabSuno" bridge
  useEffect(() => {
    if (isLoadingLibrary || typeof window === "undefined") return;

    const handleIncoming = (payload: IncomingAndroidFilePayload) => {
      if (!payload || !payload.base64) return;
      try {
        const file = decodeBase64ToFile(payload);
        void handleIncomingFile(file);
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
  }, [isLoadingLibrary, handleIncomingFile, showToast]);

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
        case "importPreview":
          return <ImportPreviewScreen />;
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

  return (
    <>
      <AppShell
        libraryView={<LibraryScreen />}
        mainContent={renderMainContent()}
      />

      <ImageCropModal
        isOpen={Boolean(cropPrompt)}
        imageDataUrl={cropPrompt?.imageDataUrl || ""}
        title={cropPrompt?.title || "Scanned Page"}
        uiLanguage={settings.uiLanguage}
        onConfirm={(croppedUrl) => void confirmCroppedImage(croppedUrl)}
        onCancel={cancelCropPrompt}
      />

      <PdfPasswordModal
        isOpen={Boolean(passwordPrompt)}
        fileName={passwordPrompt?.file.name || ""}
        incorrectPassword={Boolean(passwordPrompt?.incorrectPassword)}
        uiLanguage={settings.uiLanguage}
        onUnlock={(password) => {
          if (passwordPrompt) {
            void handleIncomingFile(passwordPrompt.file, password);
          }
        }}
        onCancel={cancelPasswordPrompt}
      />
    </>
  );
}
