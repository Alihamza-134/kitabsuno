import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Bell,
  Camera,
  CheckCircle2,
  Download,
  ExternalLink,
  HardDrive,
  KeyRound,
  Languages,
  RefreshCw,
  Smartphone,
  Sparkles,
  Sun,
  Volume2,
  X,
  AlertTriangle,
} from "lucide-react";
import type { Book, MonolingualCode, ReaderSettings } from "../types/book";
import {
  getCameraBlockedSteps,
  getDeviceReadinessSnapshot,
  getPlatformDisplayName,
  markDeviceSetupCompleted,
  markDeviceSetupSnoozed,
  requestCameraPermission,
  requestNotificationPermission,
  requestOfflineStoragePermission,
  unlockDeviceAudio,
  type DeviceReadinessSnapshot,
} from "../lib/deviceReadiness";
import { useOnlineStatus, usePWAInstall } from "../lib/usePwa";
import { getBcp47ForLanguage, previewAiVoice } from "../lib/ttsEngine";
import { BrandMark } from "./BrandMark";

interface DeviceSetupModalProps {
  isOpen: boolean;
  initialFocus?: "permissions" | "voices";
  justInstalled?: boolean;
  books: Book[];
  settings: ReaderSettings;
  onUpdateSettings: (next: ReaderSettings) => void;
  onClose: () => void;
  onOpenVoiceDiagnostic?: () => void;
}

export const DeviceSetupModal: React.FC<DeviceSetupModalProps> = ({
  isOpen,
  initialFocus = "permissions",
  justInstalled = false,
  books,
  settings,
  onUpdateSettings,
  onClose,
  onOpenVoiceDiagnostic,
}) => {
  const [snapshot, setSnapshot] = useState<DeviceReadinessSnapshot | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [expandedStepsLang, setExpandedStepsLang] =
    useState<MonolingualCode | null>(null);
  const [playingSampleLang, setPlayingSampleLang] =
    useState<MonolingualCode | null>(null);

  const voicesSectionRef = useRef<HTMLElement | null>(null);
  const previewHandleRef = useRef<{ stop: () => void } | null>(null);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const isOnline = useOnlineStatus();
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();

  const refreshSnapshot = useCallback(async () => {
    const next = await getDeviceReadinessSnapshot(books);
    setSnapshot(next);
    // Only auto-expand download steps when OS voice list is actually exposed and missing
    const firstMissing = next.osVoiceListHidden
      ? null
      : next.neededMissingCodes[0] || next.missingLanguageCodes[0] || null;
    setExpandedStepsLang((curr) => curr ?? firstMissing);
  }, [books]);

  useEffect(() => {
    if (!isOpen) return;
    void refreshSnapshot();

    const handleVoicesChanged = () => {
      void refreshSnapshot();
    };
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.addEventListener(
        "voiceschanged",
        handleVoicesChanged
      );
    }
    return () => {
      if (typeof window !== "undefined" && "speechSynthesis" in window) {
        window.speechSynthesis.removeEventListener(
          "voiceschanged",
          handleVoicesChanged
        );
        try {
          window.speechSynthesis.cancel();
        } catch {
          // Ignore
        }
      }
      previewHandleRef.current?.stop();
      previewHandleRef.current = null;
      setPlayingSampleLang(null);
    };
  }, [isOpen, refreshSnapshot]);

  useEffect(() => {
    if (!isOpen || initialFocus !== "voices") return;
    const id = window.setTimeout(() => {
      voicesSectionRef.current?.scrollIntoView({
        behavior: "smooth",
        block: "start",
      });
    }, 120);
    return () => window.clearTimeout(id);
  }, [isOpen, initialFocus]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        markDeviceSetupSnoozed();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handleRequestStorage = async () => {
    setBusyAction("storage");
    setStatusMessage(null);
    const granted = await requestOfflineStoragePermission();
    await refreshSnapshot();
    setBusyAction(null);
    if (granted) {
      setStatusMessage(
        "Protected offline storage enabled — your books and cached audio will not be auto-cleared."
      );
    } else if (granted === false) {
      setStatusMessage(
        "Browser kept storage in standard mode. Install the app to your Home Screen to grant persistent offline storage."
      );
    }
  };

  const handleRequestCamera = async () => {
    setBusyAction("camera");
    setStatusMessage(null);
    const result = await requestCameraPermission();
    await refreshSnapshot();
    setBusyAction(null);
    if (result === "granted") {
      setStatusMessage(
        "Camera permission granted — Scan Book Page is ready to use."
      );
    } else if (result === "denied") {
      setStatusMessage(
        "Camera access was blocked. Follow the browser steps below to turn Camera back on."
      );
    }
  };

  const handleRequestNotifications = async () => {
    setBusyAction("notifications");
    setStatusMessage(null);
    const res = await requestNotificationPermission();
    if (res === "granted") {
      onUpdateSettings({ ...settingsRef.current, notifyOcrComplete: true });
      setStatusMessage(
        "Notifications enabled — KitabSuno can alert you when multi-page OCR finishes."
      );
    } else if (res === "denied") {
      setStatusMessage(
        "Notifications are blocked in browser settings. You can still see live progress inside the app."
      );
    }
    await refreshSnapshot();
    setBusyAction(null);
  };

  const handleUnlockAudio = async () => {
    setBusyAction("audio");
    await unlockDeviceAudio();
    await refreshSnapshot();
    setBusyAction(null);
    setStatusMessage("Audio output unlocked and ready for read-aloud playback.");
  };

  const handleAllowAllRecommended = async () => {
    setBusyAction("all");
    setStatusMessage(null);
    await unlockDeviceAudio();
    await requestOfflineStoragePermission();
    const camRes = await requestCameraPermission();
    const notifRes = await requestNotificationPermission();
    if (notifRes === "granted") {
      onUpdateSettings({ ...settingsRef.current, notifyOcrComplete: true });
    }
    await refreshSnapshot();
    setBusyAction(null);
    if (camRes === "denied") {
      setStatusMessage(
        "Setup updated. Camera access was denied by browser — follow the instructions under Camera to enable it."
      );
    } else {
      setStatusMessage(
        "Recommended permissions and audio readiness have been configured."
      );
    }
  };

  const handlePlayBuiltInSample = async (
    lang: MonolingualCode,
    sampleText: string
  ) => {
    previewHandleRef.current?.stop();
    previewHandleRef.current = null;
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore
      }
    }
    if (playingSampleLang === lang) {
      setPlayingSampleLang(null);
      return;
    }
    setPlayingSampleLang(lang);
    setStatusMessage(null);
    try {
      const voiceId = settings.preferredAiVoices?.[lang] || settings.studioVoice;
      const handle = await previewAiVoice(
        voiceId,
        settings.cloudTtsProvider || "auto",
        sampleText
      );
      previewHandleRef.current = handle;
    } catch (err) {
      setStatusMessage(
        err instanceof Error
          ? err.message
          : "Could not play built-in App Voice sample."
      );
    } finally {
      setPlayingSampleLang((curr) => (curr === lang ? null : curr));
    }
  };

  const handlePlaySample = (lang: MonolingualCode, sampleText: string) => {
    previewHandleRef.current?.stop();
    previewHandleRef.current = null;
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
    const synth = window.speechSynthesis;
    if (playingSampleLang === lang) {
      synth.cancel();
      setPlayingSampleLang(null);
      return;
    }
    synth.cancel();
    const voices = synth.getVoices();
    const match =
      voices.find(
        (v) =>
          v.lang.toLowerCase().startsWith(lang) &&
          v.name.toLowerCase().includes("google")
      ) || voices.find((v) => v.lang.toLowerCase().startsWith(lang));

    const utter = new SpeechSynthesisUtterance(sampleText);
    if (match) {
      utter.voice = match;
      utter.lang = match.lang;
    } else {
      utter.lang = getBcp47ForLanguage(lang);
    }
    utter.onend = () => setPlayingSampleLang(null);
    utter.onerror = () => setPlayingSampleLang(null);
    setPlayingSampleLang(lang);
    synth.speak(utter);
  };

  const handleRemindLater = () => {
    markDeviceSetupSnoozed();
    onClose();
  };

  const handleFinishSetup = () => {
    markDeviceSetupCompleted();
    onClose();
  };

  const platformName = snapshot
    ? getPlatformDisplayName(snapshot.platform)
    : "Device";

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="device-setup-title"
      onClick={handleRemindLater}
      className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-xs flex items-center justify-center pt-[max(0.75rem,env(safe-area-inset-top,0px))] pb-[max(0.75rem,env(safe-area-inset-bottom,0px))] px-3 sm:p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl max-h-[calc(100dvh-env(safe-area-inset-top,0px)-env(safe-area-inset-bottom,0px)-1.5rem)] flex flex-col rounded-2xl bg-white dark:bg-[#141922] border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden text-slate-900 dark:text-slate-100"
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-start justify-between gap-3 shrink-0">
          <div className="flex items-start gap-3 min-w-0">
            <BrandMark size={40} className="rounded-xl shadow-xs mt-0.5" />
            <div className="min-w-0">
              <h2
                id="device-setup-title"
                className="text-base sm:text-lg font-semibold leading-snug"
              >
                {justInstalled || snapshot?.isStandalone
                  ? "App Setup & Required Permissions"
                  : "Device Setup, Permissions & Language Voices"}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                {platformName}
                {snapshot?.isStandalone ? " · Installed App" : " · Browser"}
                {snapshot && snapshot.attentionCount > 0
                  ? ` · ${snapshot.attentionCount} recommended ${
                      snapshot.attentionCount === 1 ? "item" : "items"
                    } need attention`
                  : " · Ready for offline & voice reading"}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={handleRemindLater}
            aria-label="Close setup assistant"
            className="min-h-[40px] min-w-[40px] rounded-xl flex items-center justify-center text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-6 text-sm">
          {statusMessage && (
            <div
              role="status"
              className="p-3 rounded-xl border border-teal-200 dark:border-teal-900/60 bg-teal-50/70 dark:bg-teal-950/30 text-xs text-teal-900 dark:text-teal-200"
            >
              {statusMessage}
            </div>
          )}

          {/* Quick One-Tap Enable All */}
          <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-[#0D1117] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="space-y-0.5">
              <div className="text-sm font-semibold">
                Allow Required App Permissions
              </div>
              <p className="text-xs text-slate-600 dark:text-slate-400">
                Enable protected offline book storage, book-scanner camera
                access, audio output, and OCR completion alerts in one step.
              </p>
            </div>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={handleAllowAllRecommended}
              className="min-h-[42px] px-4 py-2 rounded-xl bg-teal-700 hover:bg-teal-800 dark:bg-teal-500 dark:hover:bg-teal-400 text-white dark:text-slate-950 text-xs font-semibold whitespace-nowrap shrink-0 transition-colors disabled:opacity-60"
            >
              {busyAction === "all"
                ? "Enabling..."
                : "Allow All Recommended"}
            </button>
          </section>

          {/* Gemini Free API Setup Status & Path Guide */}
          <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-[#FAF8F2] dark:bg-[#0D1117] p-4 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div className="flex items-start gap-2.5 min-w-0">
                <KeyRound className="w-4 h-4 text-teal-700 dark:text-[#E5F463] shrink-0 mt-0.5" />
                <div className="space-y-0.5 min-w-0">
                  <div className="text-sm font-semibold flex flex-wrap items-center gap-2">
                    <span>Gemini Free AI Setup (OCR &amp; Voices)</span>
                    {snapshot?.geminiConfigured === true ? (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-teal-100 dark:bg-teal-950/60 text-teal-800 dark:text-teal-300 text-[11px] font-semibold">
                        <CheckCircle2 className="w-3 h-3" />
                        Connected
                      </span>
                    ) : snapshot?.geminiConfigured === false ? (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 text-[11px] font-semibold">
                        <AlertTriangle className="w-3 h-3" />
                        Key Not Set
                      </span>
                    ) : (
                      <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300 text-[11px] font-medium">
                        {isOnline ? "Checking..." : "Offline Mode"}
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-600 dark:text-slate-400">
                    {snapshot?.geminiConfigured
                      ? "Your free Gemini server key is active via /api/* for scanned Urdu/Arabic OCR and Studio voices."
                      : "Digital PDFs, Word files, and offline device voices work without a key. Add a free Gemini API key on the server to unlock scanned page OCR."}
                  </p>
                </div>
              </div>

              <button
                type="button"
                disabled={busyAction !== null}
                onClick={async () => {
                  setBusyAction("gemini");
                  await refreshSnapshot();
                  setBusyAction(null);
                }}
                className="min-h-[36px] px-3 rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-white dark:hover:bg-slate-800 text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${busyAction === "gemini" ? "animate-spin" : ""}`}
                />
                <span>Re-check</span>
              </button>
            </div>

            <div className="rounded-lg border border-slate-200/90 dark:border-slate-800 bg-white dark:bg-[#141922] p-3 space-y-2 text-xs text-slate-700 dark:text-slate-300">
              <div className="font-semibold text-slate-900 dark:text-white">
                Where to get your Free Gemini API &amp; configure it:
              </div>
              <ol className="space-y-1.5 list-decimal pl-4 leading-relaxed">
                <li>
                  Open Google AI Studio{" "}
                  <span className="font-mono-tabular text-[11px] text-teal-800 dark:text-[#E5F463]">
                    (aistudio.google.com/apikey)
                  </span>{" "}
                  with your Google account, then choose{" "}
                  <strong>Get API key &rarr; Create API key</strong> (free tier included).
                </li>
                <li>
                  Add it securely as{" "}
                  <code className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-mono-tabular text-[11px]">
                    GEMINI_API_KEY
                  </code>{" "}
                  in <strong>AI Studio Settings &rarr; Secrets</strong> (or in{" "}
                  <code className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-mono-tabular text-[11px]">
                    .env
                  </code>{" "}
                  for self-hosted servers). Keys stay strictly on{" "}
                  <code className="font-mono-tabular text-[11px]">/api/*</code> and are never exposed in browser storage.
                </li>
              </ol>
              <div className="pt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                <span className="inline-flex items-center gap-1">
                  <ExternalLink className="w-3 h-3" />
                  Path: Google AI Studio &rarr; Get API key &rarr; Settings &gt; Secrets
                </span>
              </div>
            </div>
          </section>

          {/* Install Prompt if still in browser */}
          {!isInstalled && (isInstallable || isIOS) && (
            <section className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-0.5">
                <div className="text-sm font-semibold flex items-center gap-2">
                  <Download className="w-4 h-4 text-teal-700 dark:text-teal-400" />
                  <span>Install KitabSuno on Your Device</span>
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-400">
                  {isIOS
                    ? "In Safari, tap Share -> 'Add to Home Screen' so books and voices work like a native app."
                    : "Install KitabSuno as a standalone offline app with dedicated storage."}
                </p>
              </div>
              {isInstallable && (
                <button
                  type="button"
                  onClick={() => {
                    void install();
                  }}
                  className="min-h-[40px] px-3.5 py-2 rounded-xl border border-teal-700 text-teal-800 dark:border-teal-400 dark:text-teal-300 text-xs font-semibold whitespace-nowrap shrink-0 hover:bg-teal-50 dark:hover:bg-teal-950/40"
                >
                  Install App
                </button>
              )}
            </section>
          )}

          {/* Section 1: Permissions & Device Settings */}
          <section className="space-y-2.5">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
              Device Permissions &amp; Settings
            </h3>

            {/* Offline Protected Storage */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-3 min-w-0">
                <HardDrive className="w-4 h-4 text-teal-700 dark:text-teal-400 shrink-0 mt-0.5" />
                <div className="space-y-0.5">
                  <div className="text-sm font-medium flex items-center gap-2">
                    <span>Protected Offline Storage</span>
                    {snapshot?.storagePersisted && (
                      <CheckCircle2 className="w-3.5 h-3.5 text-teal-700 dark:text-teal-400" />
                    )}
                  </div>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {snapshot?.storagePersisted
                      ? "Active — Android/browser will keep saved books, OCR pages, and audio cache."
                      : "Prevents your phone from deleting saved PDFs and offline voice cache when storage is low."}
                  </p>
                </div>
              </div>
              {snapshot?.storageSupported && !snapshot?.storagePersisted ? (
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={handleRequestStorage}
                  className="min-h-[38px] px-3.5 rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold whitespace-nowrap shrink-0"
                >
                  {busyAction === "storage" ? "Checking..." : "Allow Storage"}
                </button>
              ) : (
                <span className="text-xs font-semibold text-teal-700 dark:text-teal-400 shrink-0">
                  {snapshot?.storagePersisted ? "Enabled" : "Automatic"}
                </span>
              )}
            </div>

            {/* Camera Access */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3.5 space-y-2.5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-start gap-3 min-w-0">
                  <Camera className="w-4 h-4 text-teal-700 dark:text-teal-400 shrink-0 mt-0.5" />
                  <div className="space-y-0.5">
                    <div className="text-sm font-medium flex items-center gap-2">
                      <span>Camera Permission (Book Scanner)</span>
                      {snapshot?.cameraPermission === "granted" && (
                        <CheckCircle2 className="w-3.5 h-3.5 text-teal-700 dark:text-teal-400" />
                      )}
                      {snapshot?.cameraPermission === "denied" && (
                        <AlertTriangle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                      )}
                    </div>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      {snapshot?.cameraPermission === "granted"
                        ? "Allowed — capture book pages directly from your mobile camera."
                        : snapshot?.cameraPermission === "denied"
                          ? "Blocked in browser/OS settings. Allow camera to use Scan Book Page."
                          : "Needed to photograph printed Urdu, Arabic, or English pages."}
                    </p>
                  </div>
                </div>

                {snapshot?.cameraPermission === "granted" ? (
                  <span className="text-xs font-semibold text-teal-700 dark:text-teal-400 shrink-0">
                    Allowed
                  </span>
                ) : snapshot?.cameraPermission === "unsupported" ? (
                  <span className="text-xs text-slate-500 shrink-0">
                    File Upload Mode
                  </span>
                ) : (
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={handleRequestCamera}
                    className="min-h-[38px] px-3.5 rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold whitespace-nowrap shrink-0"
                  >
                    {busyAction === "camera"
                      ? "Requesting..."
                      : snapshot?.cameraPermission === "denied"
                        ? "Check Camera Again"
                        : "Allow Camera"}
                  </button>
                )}
              </div>

              {snapshot?.cameraPermission === "denied" && (
                <div className="rounded-lg bg-amber-50/80 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/60 p-3 text-xs text-amber-950 dark:text-amber-200 space-y-1">
                  <div className="font-semibold">
                    How to turn on Camera permission ({platformName}):
                  </div>
                  {getCameraBlockedSteps(snapshot.platform).map((step, i) => (
                    <p key={i}>
                      {i + 1}. {step}
                    </p>
                  ))}
                </div>
              )}
            </div>

            {/* Audio Output Unlock */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-3 min-w-0">
                <Volume2 className="w-4 h-4 text-teal-700 dark:text-teal-400 shrink-0 mt-0.5" />
                <div className="space-y-0.5">
                  <div className="text-sm font-medium flex items-center gap-2">
                    <span>Mobile Audio Playback Unlock</span>
                    {snapshot?.audioUnlocked && (
                      <CheckCircle2 className="w-3.5 h-3.5 text-teal-700 dark:text-teal-400" />
                    )}
                  </div>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Activates Web Audio &amp; device speech output cleanly on
                    Android and iOS.
                  </p>
                </div>
              </div>
              {snapshot?.audioUnlocked ? (
                <span className="text-xs font-semibold text-teal-700 dark:text-teal-400 shrink-0">
                  Ready
                </span>
              ) : (
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={handleUnlockAudio}
                  className="min-h-[38px] px-3.5 rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold whitespace-nowrap shrink-0"
                >
                  Activate Audio
                </button>
              )}
            </div>

            {/* Keep Screen Awake */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3.5 flex items-center justify-between gap-3">
              <div className="flex items-start gap-3 min-w-0">
                <Sun className="w-4 h-4 text-teal-700 dark:text-teal-400 shrink-0 mt-0.5" />
                <div className="space-y-0.5">
                  <div className="text-sm font-medium">
                    Keep Screen Awake During Read-Aloud
                  </div>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Prevents your mobile screen from sleeping and pausing audio
                    mid-page.
                  </p>
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={settings.keepScreenAwake !== false}
                onClick={() =>
                  onUpdateSettings({
                    ...settings,
                    keepScreenAwake: settings.keepScreenAwake === false,
                  })
                }
                className={`min-h-[36px] px-3.5 rounded-lg text-xs font-semibold transition-colors shrink-0 ${
                  settings.keepScreenAwake !== false
                    ? "bg-teal-700 text-white dark:bg-teal-500 dark:text-slate-950"
                    : "border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300"
                }`}
              >
                {settings.keepScreenAwake !== false ? "On" : "Off"}
              </button>
            </div>

            {/* Background OCR Notifications */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-3 min-w-0">
                <Bell className="w-4 h-4 text-teal-700 dark:text-teal-400 shrink-0 mt-0.5" />
                <div className="space-y-0.5">
                  <div className="text-sm font-medium flex items-center gap-2">
                    <span>OCR Completion Notifications</span>
                    {snapshot?.notificationPermission === "granted" &&
                      settings.notifyOcrComplete && (
                        <CheckCircle2 className="w-3.5 h-3.5 text-teal-700 dark:text-teal-400" />
                      )}
                  </div>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Optional alert when long scanned PDFs finish background OCR.
                  </p>
                </div>
              </div>
              {snapshot?.notificationPermission === "unsupported" ? (
                <span className="text-xs text-slate-500 shrink-0">
                  Unavailable
                </span>
              ) : snapshot?.notificationPermission === "granted" ? (
                <button
                  type="button"
                  role="switch"
                  aria-checked={Boolean(settings.notifyOcrComplete)}
                  onClick={() =>
                    onUpdateSettings({
                      ...settings,
                      notifyOcrComplete: !settings.notifyOcrComplete,
                    })
                  }
                  className={`min-h-[36px] px-3.5 rounded-lg text-xs font-semibold transition-colors shrink-0 ${
                    settings.notifyOcrComplete
                      ? "bg-teal-700 text-white dark:bg-teal-500 dark:text-slate-950"
                      : "border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300"
                  }`}
                >
                  {settings.notifyOcrComplete ? "On" : "Off"}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={
                    busyAction !== null ||
                    snapshot?.notificationPermission === "denied"
                  }
                  onClick={handleRequestNotifications}
                  className="min-h-[38px] px-3.5 rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold whitespace-nowrap shrink-0 disabled:opacity-50"
                >
                  {snapshot?.notificationPermission === "denied"
                    ? "Blocked in Browser"
                    : "Allow Alerts"}
                </button>
              )}
            </div>
          </section>

          {/* Section 2: Voices (Built-in App Voice + Optional Device OS Voices) */}
          <section ref={voicesSectionRef} className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Languages className="w-4 h-4 text-teal-700 dark:text-teal-400" />
                <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  Built-in App Voice &amp; Device OS Voices
                </h3>
              </div>
              <button
                type="button"
                onClick={() => {
                  void refreshSnapshot();
                }}
                className="min-h-[34px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium flex items-center gap-1.5 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Re-check Voices</span>
              </button>
            </div>

            <div className="rounded-xl border border-teal-200/90 dark:border-teal-900/70 bg-teal-50/70 dark:bg-teal-950/25 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-0.5">
                <div className="text-xs sm:text-sm font-semibold text-teal-950 dark:text-teal-200 flex items-center gap-1.5">
                  <Sparkles className="w-4 h-4 text-teal-700 dark:text-teal-400 shrink-0" />
                  <span>KitabSuno Built-in Voice Included (Urdu, Arabic &amp; English)</span>
                </div>
                <p className="text-xs text-teal-900/80 dark:text-teal-300/90">
                  {settings.voiceMode === "studio"
                    ? "Active right now — no Android/iOS OS voice download needed when online. You can also save any page for offline playback inside the Reader."
                    : "Switch to App Voice (Built-in) so Urdu, Arabic, and English play immediately without relying on phone TTS settings."}
                </p>
              </div>
              {settings.voiceMode !== "studio" && (
                <button
                  type="button"
                  onClick={() => {
                    onUpdateSettings({ ...settings, voiceMode: "studio" });
                    setStatusMessage(
                      "App Voice (Built-in) enabled for Urdu, Arabic, and English."
                    );
                  }}
                  className="min-h-[36px] px-3 rounded-lg bg-teal-700 hover:bg-teal-800 dark:bg-teal-500 dark:text-slate-950 text-white text-xs font-semibold whitespace-nowrap shrink-0"
                >
                  Use App Voice
                </button>
              )}
            </div>

            <div className="space-y-2.5">
              {snapshot?.languages.map((lang) => {
                const isExpanded = expandedStepsLang === lang.code;
                const isHiddenOnMobile = Boolean(snapshot.osVoiceListHidden);
                return (
                  <div
                    key={lang.code}
                    className={`rounded-xl border p-3.5 space-y-2.5 ${
                      lang.isInstalled || isHiddenOnMobile
                        ? "border-slate-200 dark:border-slate-800 bg-white dark:bg-[#141922]"
                        : "border-amber-300/90 dark:border-amber-800/70 bg-amber-50/40 dark:bg-amber-950/15"
                    }`}
                  >
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                      <div className="space-y-0.5 min-w-0">
                        <div className="flex flex-wrap items-center gap-2 text-sm font-semibold">
                          <span>
                            {lang.label} ({lang.nativeLabel})
                          </span>
                          {lang.neededByBooksCount > 0 && (
                            <span className="text-xs font-normal text-teal-700 dark:text-teal-400">
                              · Used in {lang.neededByBooksCount}{" "}
                              {lang.neededByBooksCount === 1 ? "book" : "books"}
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-slate-600 dark:text-slate-400">
                          {lang.isInstalled
                            ? `Installed on device: ${lang.recommendedVoiceName} (${lang.installedCount} ${
                                lang.installedCount === 1 ? "voice" : "voices"
                              })`
                            : isHiddenOnMobile
                              ? `Built-in App Voice ready. Mobile browser hides OS voice list — tap Test App Voice or Test OS Fallback.`
                              : `No offline ${lang.label} OS voice detected. Built-in App Voice works online, or download OS voice for offline fallback.`}
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        {isOnline && !settings.strictLocalPrivacy && (
                          <button
                            type="button"
                            onClick={() =>
                              void handlePlayBuiltInSample(
                                lang.code,
                                lang.sampleText
                              )
                            }
                            className="min-h-[36px] px-3 rounded-lg bg-teal-700 hover:bg-teal-800 dark:bg-teal-500 dark:text-slate-950 text-white text-xs font-semibold flex items-center gap-1.5"
                          >
                            <Volume2 className="w-3.5 h-3.5" />
                            <span>
                              {playingSampleLang === lang.code
                                ? "Stop"
                                : "Test App Voice"}
                            </span>
                          </button>
                        )}
                        {lang.isInstalled || isHiddenOnMobile ? (
                          <button
                            type="button"
                            onClick={() =>
                              handlePlaySample(lang.code, lang.sampleText)
                            }
                            className="min-h-[36px] px-3 rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold flex items-center gap-1.5"
                          >
                            <Volume2 className="w-3.5 h-3.5" />
                            <span>Test OS</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedStepsLang(isExpanded ? null : lang.code)
                            }
                            className="min-h-[36px] px-3 rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-950 text-xs font-semibold flex items-center gap-1.5"
                          >
                            <Download className="w-3.5 h-3.5" />
                            <span>
                              {isExpanded
                                ? "Hide Steps"
                                : `OS Steps`}
                            </span>
                          </button>
                        )}
                      </div>
                    </div>

                    {(!lang.isInstalled && isExpanded) && (
                      <div className="pt-2.5 border-t border-amber-200/80 dark:border-amber-900/50 space-y-2 text-xs text-slate-700 dark:text-slate-300">
                        <div className="font-semibold">
                          How to download {lang.label} voice on {platformName}:
                        </div>
                        <ol className="space-y-1 list-decimal pl-4">
                          {lang.downloadSteps.map((step, idx) => (
                            <li key={idx}>{step}</li>
                          ))}
                        </ol>
                        {isOnline &&
                          !settings.strictLocalPrivacy &&
                          settings.voiceMode !== "studio" && (
                            <div className="pt-1 flex flex-wrap items-center gap-2">
                              <button
                                type="button"
                                onClick={() => {
                                  onUpdateSettings({
                                    ...settings,
                                    voiceMode: "studio",
                                  });
                                  setStatusMessage(
                                    "App Voice (Built-in) enabled — Urdu, Arabic, and English will speak naturally when online."
                                  );
                                }}
                                className="min-h-[34px] px-3 rounded-lg border border-teal-600 text-teal-800 dark:text-teal-300 text-xs font-semibold inline-flex items-center gap-1.5 hover:bg-teal-50 dark:hover:bg-teal-950/40"
                              >
                                <Sparkles className="w-3.5 h-3.5" />
                                <span>
                                  Use App Voice (Built-in) Meanwhile
                                </span>
                              </button>
                            </div>
                          )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {onOpenVoiceDiagnostic && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenVoiceDiagnostic();
                }}
                className="text-xs font-semibold text-teal-700 dark:text-teal-400 hover:underline"
              >
                Open Full System Voice Diagnostic &amp; Selector -&gt;
              </button>
            )}
          </section>
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0D1117] flex flex-wrap items-center justify-between gap-2 shrink-0">
          <button
            type="button"
            onClick={handleRemindLater}
            className="min-h-[40px] px-3.5 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            Remind Me Later
          </button>
          <button
            type="button"
            onClick={handleFinishSetup}
            className="min-h-[40px] px-4 rounded-xl bg-teal-700 hover:bg-teal-800 dark:bg-teal-500 dark:hover:bg-teal-400 text-white dark:text-slate-950 text-xs font-semibold"
          >
            Done &amp; Continue Reading
          </button>
        </div>
      </div>
    </div>
  );
};
