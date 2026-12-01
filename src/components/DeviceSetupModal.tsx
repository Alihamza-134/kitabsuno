import React, { useEffect, useState } from "react";
import {
  AlertTriangle,
  Bell,
  Camera,
  CheckCircle2,
  ExternalLink,
  HardDrive,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Volume2,
  X,
} from "lucide-react";
import type {
  MonolingualCode,
  ReaderSettings,
  UnifiedVoiceOption,
} from "../types/book";
import {
  inspectDeviceReadiness,
  markDeviceSetupDone,
  requestAllRecommendedPermissions,
  requestCameraPermissionForApp,
  requestNotificationPermissionForApp,
  requestPersistentStorage,
  type DeviceReadinessReport,
} from "../lib/deviceReadiness";
import {
  hasNativeAndroidTts,
  openDeviceTtsSettings,
} from "../lib/ttsEngine";

interface DeviceSetupModalProps {
  isOpen: boolean;
  settings: ReaderSettings;
  onUpdateSettings: (next: Partial<ReaderSettings>) => void;
  onClose: () => void;
}

const TEST_PHRASES: Record<MonolingualCode, string> = {
  ur: "سلام، کتاب سنو اب آپ کی اپنی اردو آواز میں آف لائن پڑھنے کے لیے تیار ہے۔",
  ar: "مرحبا، كتاب سنو جاهز الآن للقراءة باللغة العربية دون إنترنت.",
  en: "Hello, KitabSuno is ready for 100 percent offline book reading.",
};

export const DeviceSetupModal: React.FC<DeviceSetupModalProps> = ({
  isOpen,
  settings,
  onUpdateSettings,
  onClose,
}) => {
  const [report, setReport] = useState<DeviceReadinessReport | null>(null);
  const [isChecking, setIsChecking] = useState(false);
  const [isApplyingAll, setIsApplyingAll] = useState(false);
  const [testingLang, setTestingLang] = useState<MonolingualCode | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const runCheck = async () => {
    setIsChecking(true);
    try {
      const next = await inspectDeviceReadiness(true);
      setReport(next);
    } finally {
      setIsChecking(false);
    }
  };

  useEffect(() => {
    if (!isOpen) return;
    void runCheck();

    const onResume = () => {
      void runCheck();
    };
    window.addEventListener("kitabsunoResume", onResume);
    return () => {
      window.removeEventListener("kitabsunoResume", onResume);
    };
  }, [isOpen]);

  if (!isOpen) return null;

  const handleAllowAll = async () => {
    setIsApplyingAll(true);
    setStatusMessage(null);
    try {
      const next = await requestAllRecommendedPermissions();
      setReport(next);
      setStatusMessage(
        "Offline book storage, notifications, and camera scanner checked."
      );
    } finally {
      setIsApplyingAll(false);
    }
  };

  const handleStorageOnly = async () => {
    const granted = await requestPersistentStorage();
    setStatusMessage(
      granted
        ? "Protected offline storage enabled — Android/browser will preserve your PDFs and OCR cache."
        : "Standard offline storage active."
    );
    await runCheck();
  };

  const handleCameraOnly = async () => {
    const state = await requestCameraPermissionForApp();
    setStatusMessage(
      state === "granted"
        ? "Camera permission granted for scanning physical book pages."
        : "Camera access denied. Enable Camera in Android App Settings to scan pages."
    );
    await runCheck();
  };

  const handleNotificationsOnly = async () => {
    const state = await requestNotificationPermissionForApp();
    setStatusMessage(
      state === "granted"
        ? "Media playback controls & notifications enabled."
        : "Notifications declined."
    );
    await runCheck();
  };

  const speakTestPhrase = (
    lang: MonolingualCode,
    voice?: UnifiedVoiceOption | null
  ) => {
    setTestingLang(lang);
    const phrase = TEST_PHRASES[lang];
    const bcp47 = lang === "ur" ? "ur-PK" : lang === "ar" ? "ar-SA" : "en-US";

    const nativeBridge = (
      window as unknown as {
        KitabSunoNativeTts?: {
          speak?: (
            id: string,
            text: string,
            lang: string,
            voiceName: string,
            rate: number,
            pitch: number,
            volume: number,
            queueMode: number
          ) => boolean;
          stop?: () => void;
        };
      }
    ).KitabSunoNativeTts;

    if (hasNativeAndroidTts() && nativeBridge?.speak) {
      nativeBridge.stop?.();
      nativeBridge.speak(
        `setup_test_${Date.now()}`,
        phrase,
        voice?.lang || bcp47,
        voice?.name || "",
        settings.playbackRate,
        settings.pitch,
        settings.volume,
        0
      );
      window.setTimeout(() => setTestingLang(null), 2600);
      return;
    }

    if ("speechSynthesis" in window) {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(phrase);
      u.lang = voice?.lang || bcp47;
      u.rate = settings.playbackRate;
      u.pitch = settings.pitch;
      u.volume = settings.volume;
      const browserMatch = report?.voiceStatus.browserVoices.find(
        (bv) => bv.name === voice?.name
      );
      if (browserMatch) u.voice = browserMatch;
      u.onend = () => setTestingLang(null);
      u.onerror = () => setTestingLang(null);
      window.speechSynthesis.speak(u);
    } else {
      setTestingLang(null);
    }
  };

  const handleDone = () => {
    markDeviceSetupDone(true);
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-3 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="device-setup-title"
    >
      <div className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#141922] shadow-2xl flex flex-col">
        <div className="sticky top-0 z-10 flex items-center justify-between gap-3 px-5 py-4 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-[#141922]/95 backdrop-blur-xs">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-teal-50 dark:bg-teal-900/30 border border-teal-200 dark:border-teal-800 flex items-center justify-center text-[#0F766E] dark:text-teal-300 shrink-0">
              <Smartphone className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2
                id="device-setup-title"
                className="text-base font-semibold text-slate-900 dark:text-slate-100 truncate"
              >
                Offline Device Setup & Voices
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                100% on-device ·{" "}
                {report?.isAndroid ? "Android Device" : "Web Browser"}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close setup"
            className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 space-y-5">
          {/* Quick Grant Card */}
          <div className="rounded-xl border border-teal-200/80 dark:border-teal-900/50 bg-teal-50/60 dark:bg-teal-950/20 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="space-y-1">
              <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Enable Recommended Device Permissions
              </p>
              <p className="text-xs text-slate-600 dark:text-slate-400">
                Allows persistent offline PDF/OCR storage, book scanner camera, and background playback notifications.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void handleAllowAll()}
              disabled={isApplyingAll}
              className="shrink-0 min-h-[42px] px-4 rounded-xl bg-[#0F766E] hover:bg-[#0D625B] text-white text-xs font-semibold flex items-center justify-center gap-2 transition-colors disabled:opacity-60"
            >
              <ShieldCheck className="w-4 h-4" />
              <span>
                {isApplyingAll ? "Checking..." : "Allow Recommended"}
              </span>
            </button>
          </div>

          {statusMessage && (
            <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 px-3.5 py-2.5 text-xs text-slate-700 dark:text-slate-200">
              {statusMessage}
            </div>
          )}

          {/* Permissions Grid */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Device Permissions
              </h3>
              <button
                type="button"
                onClick={() => void runCheck()}
                disabled={isChecking}
                className="text-xs text-[#0F766E] dark:text-teal-300 font-medium flex items-center gap-1 hover:underline"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${isChecking ? "animate-spin" : ""}`}
                />
                <span>Refresh</span>
              </button>
            </div>

            {/* Persistent Storage */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3.5 flex items-center justify-between gap-3">
              <div className="flex items-start gap-3 min-w-0">
                <HardDrive className="w-4 h-4 text-slate-500 mt-0.5 shrink-0" />
                <div>
                  <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                    Protected Offline Book & OCR Storage
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {report?.storagePersisted
                      ? "Protected — indexed PDFs and OCR cache stay saved offline."
                      : "Enable persistent storage so your library cache is preserved."}
                  </p>
                </div>
              </div>
              {report?.storagePersisted ? (
                <span className="shrink-0 text-xs font-medium text-emerald-700 dark:text-emerald-300 flex items-center gap-1">
                  <CheckCircle2 className="w-4 h-4" />
                  Ready
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleStorageOnly()}
                  className="shrink-0 min-h-[36px] px-3 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  Protect Storage
                </button>
              )}
            </div>

            {/* Camera */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3.5 flex items-center justify-between gap-3">
              <div className="flex items-start gap-3 min-w-0">
                <Camera className="w-4 h-4 text-slate-500 mt-0.5 shrink-0" />
                <div>
                  <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                    Camera Page Scanner
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Capture, crop, and OCR physical Urdu/Arabic/English book pages completely offline.
                  </p>
                </div>
              </div>
              {report?.cameraStatus === "granted" ? (
                <span className="shrink-0 text-xs font-medium text-emerald-700 dark:text-emerald-300 flex items-center gap-1">
                  <CheckCircle2 className="w-4 h-4" />
                  Allowed
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleCameraOnly()}
                  className="shrink-0 min-h-[36px] px-3 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  Allow Camera
                </button>
              )}
            </div>

            {/* Notifications */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-3.5 flex items-center justify-between gap-3">
              <div className="flex items-start gap-3 min-w-0">
                <Bell className="w-4 h-4 text-slate-500 mt-0.5 shrink-0" />
                <div>
                  <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                    Media Controls & Notifications
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Lock-screen Play/Pause notification while listening with screen off.
                  </p>
                </div>
              </div>
              {report?.notificationStatus === "granted" ? (
                <span className="shrink-0 text-xs font-medium text-emerald-700 dark:text-emerald-300 flex items-center gap-1">
                  <CheckCircle2 className="w-4 h-4" />
                  Allowed
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleNotificationsOnly()}
                  className="shrink-0 min-h-[36px] px-3 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  Enable Alerts
                </button>
              )}
            </div>
          </div>

          {/* Installed Offline Voices */}
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Installed On-Device TTS Voices (Free & Offline)
              </h3>
              <button
                type="button"
                onClick={() => openDeviceTtsSettings()}
                className="text-xs font-medium text-[#0F766E] dark:text-teal-300 flex items-center gap-1 hover:underline"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>Android TTS Settings</span>
              </button>
            </div>

            <div className="space-y-2.5">
              {(report?.languageReadiness || []).map((lang) => {
                const pool =
                  lang.code === "ur"
                    ? report?.voiceStatus.urVoices || []
                    : lang.code === "ar"
                      ? report?.voiceStatus.arVoices || []
                      : report?.voiceStatus.enVoices || [];
                const selectedVoiceName = settings.preferredVoices[lang.code];
                const activeVoice =
                  pool.find((v) => v.name === selectedVoiceName) || pool[0];

                return (
                  <div
                    key={lang.code}
                    className="rounded-xl border border-slate-200 dark:border-slate-800 p-3.5 space-y-2.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        {lang.installed ? (
                          <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                        ) : (
                          <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                        )}
                        <span className="text-sm font-medium text-slate-900 dark:text-slate-100">
                          {lang.label}
                        </span>
                        <span className="text-[11px] text-slate-500 dark:text-slate-400">
                          {lang.installed
                            ? `${lang.voiceCount || 1} offline voice(s)`
                            : "Not installed yet"}
                        </span>
                      </div>

                      <div className="flex items-center gap-2">
                        {!lang.installed && lang.code === "ur" && (
                          <button
                            type="button"
                            onClick={() => openDeviceTtsSettings()}
                            className="min-h-[34px] px-3 rounded-lg bg-amber-100 dark:bg-amber-900/40 text-amber-900 dark:text-amber-200 text-xs font-medium"
                          >
                            Install Urdu Voice
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            speakTestPhrase(lang.code, activeVoice)
                          }
                          disabled={!lang.installed}
                          className="min-h-[34px] px-3 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 flex items-center gap-1.5 disabled:opacity-40"
                        >
                          <Volume2 className="w-3.5 h-3.5" />
                          <span>
                            {testingLang === lang.code ? "Speaking..." : "Test"}
                          </span>
                        </button>
                      </div>
                    </div>

                    {pool.length > 0 && (
                      <select
                        value={selectedVoiceName || pool[0]?.name || ""}
                        onChange={(e) =>
                          onUpdateSettings({
                            preferredVoices: {
                              ...settings.preferredVoices,
                              [lang.code]: e.target.value,
                            },
                          })
                        }
                        aria-label={`${lang.label} preferred voice`}
                        className="w-full min-h-[36px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-xs text-slate-800 dark:text-slate-200"
                      >
                        {pool.map((v) => (
                          <option key={v.name} value={v.name}>
                            {v.name} ({v.lang})
                            {v.isLocal ? " · Offline" : ""}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        <div className="sticky bottom-0 px-5 py-3.5 border-t border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-[#141922]/95 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={handleDone}
            className="min-h-[42px] px-5 rounded-xl bg-[#0F766E] hover:bg-[#0D625B] text-white text-xs font-semibold"
          >
            Done & Continue Reading
          </button>
        </div>
      </div>
    </div>
  );
};
