import type { Book, MonolingualCode } from "../types/book";
import { inspectDeviceVoicesAsync } from "./ttsEngine";
import { parseJsonResponseSafely, resolveApiUrl } from "./apiClient";

export type DevicePlatform = "android" | "ios" | "windows" | "macos" | "linux";
export type PermissionStateValue = "granted" | "denied" | "prompt" | "unsupported";

export interface LanguageVoiceCheck {
  code: MonolingualCode;
  label: string;
  nativeLabel: string;
  isInstalled: boolean;
  installedCount: number;
  recommendedVoiceName: string | null;
  isLocalOfflineVoice: boolean;
  neededByBooksCount: number;
  downloadSteps: string[];
  sampleText: string;
}

export interface DeviceReadinessSnapshot {
  platform: DevicePlatform;
  isStandalone: boolean;
  storagePersisted: boolean | null;
  storageSupported: boolean;
  cameraPermission: PermissionStateValue;
  notificationPermission: NotificationPermission | "unsupported";
  wakeLockSupported: boolean;
  audioUnlocked: boolean;
  languages: LanguageVoiceCheck[];
  missingLanguageCodes: MonolingualCode[];
  neededMissingCodes: MonolingualCode[];
  osVoiceListHidden: boolean;
  geminiConfigured: boolean | null;
  attentionCount: number;
}

const SETUP_DONE_KEY = "kitabsuno_device_setup_done_v1";
const SETUP_SNOOZED_AT_KEY = "kitabsuno_device_setup_snoozed_v1";
const DISMISSED_LANG_SUGGESTIONS_KEY = "kitabsuno_dismissed_voice_hints_v1";

let sessionAudioUnlocked = false;

export function detectDevicePlatform(): DevicePlatform {
  if (typeof navigator === "undefined") return "linux";
  const ua = navigator.userAgent || "";
  if (/Android/i.test(ua)) return "android";
  if (/iPhone|iPad|iPod/i.test(ua)) return "ios";
  if (/Windows/i.test(ua)) return "windows";
  if (/Macintosh|Mac OS X/i.test(ua)) return "macos";
  return "linux";
}

export function isStandaloneInstalled(): boolean {
  if (typeof window === "undefined") return false;
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    (window.navigator as unknown as { standalone?: boolean }).standalone === true
  );
}

export function getPlatformDisplayName(platform: DevicePlatform): string {
  switch (platform) {
    case "android":
      return "Android";
    case "ios":
      return "iPhone / iPad (iOS)";
    case "windows":
      return "Windows";
    case "macos":
      return "macOS";
    case "linux":
      return "Desktop / Linux";
  }
}

export function getLanguageVoiceDownloadSteps(
  lang: MonolingualCode,
  platform: DevicePlatform
): string[] {
  const langTarget =
    lang === "ur"
      ? "Urdu (Pakistan) or Urdu (India)"
      : lang === "ar"
        ? "Arabic (Saudi Arabia / Egypt)"
        : "English (US / UK)";

  if (platform === "android") {
    return [
      "Open Android Settings -> Accessibility (or System) -> Text-to-speech output.",
      "Choose 'Speech Services by Google' and tap its Settings (gear) icon.",
      `Tap 'Install voice data', select ${langTarget}, download it, then tap Re-check Voices here.`,
    ];
  }
  if (platform === "ios") {
    return [
      "Open iPhone/iPad Settings -> Accessibility -> Spoken Content -> Voices.",
      `Tap ${lang === "ur" ? "Urdu" : lang === "ar" ? "Arabic" : "English"} and download an Enhanced or Standard offline voice.`,
      "Return to KitabSuno and tap Re-check Voices.",
    ];
  }
  if (platform === "windows") {
    return [
      "Open Windows Settings -> Time & language -> Speech.",
      `Under 'Manage voices', click 'Add voices', install ${langTarget}, and restart your browser if needed.`,
    ];
  }
  if (platform === "macos") {
    return [
      "Open System Settings -> Accessibility -> Spoken Content -> System Voice -> Manage Voices.",
      `Download the ${langTarget} voice pack, then return here and tap Re-check Voices.`,
    ];
  }
  return [
    `Install a speech-dispatcher / eSpeak-NG or browser voice pack for ${langTarget}.`,
    "Or enable KitabSuno's built-in Natural AI Voice when connected to the internet.",
  ];
}

export function getCameraBlockedSteps(platform: DevicePlatform): string[] {
  if (platform === "android") {
    return [
      "Tap the lock or site-settings icon next to the browser address bar (or Android Settings -> Apps -> KitabSuno / Chrome -> Permissions).",
      "Set Camera permission to 'Allow', then tap Check Camera Again.",
    ];
  }
  if (platform === "ios") {
    return [
      "Open iOS Settings -> Safari (or Chrome) -> Camera and switch to 'Allow' or 'Ask'.",
      "You can also tap 'AA' / Website Settings in Safari's address bar to allow Camera.",
    ];
  }
  return [
    "Click the site-info / lock icon in your browser's address bar.",
    "Change Camera from 'Block' to 'Allow', then reload or re-check.",
  ];
}

export async function queryCameraPermission(): Promise<PermissionStateValue> {
  if (typeof navigator === "undefined") return "unsupported";
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    return "unsupported";
  }
  try {
    if ("permissions" in navigator && navigator.permissions?.query) {
      const result = await navigator.permissions.query({
        name: "camera" as PermissionName,
      });
      if (
        result.state === "granted" ||
        result.state === "denied" ||
        result.state === "prompt"
      ) {
        return result.state;
      }
    }
  } catch {
    // Safari and some mobile WebViews do not allow querying 'camera' via Permissions API
  }
  return "prompt";
}

export async function requestCameraPermission(): Promise<
  "granted" | "denied" | "unsupported"
> {
  if (
    typeof navigator === "undefined" ||
    !navigator.mediaDevices ||
    !navigator.mediaDevices.getUserMedia
  ) {
    return "unsupported";
  }
  let stream: MediaStream | null = null;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: "environment" },
    });
    return "granted";
  } catch (err) {
    const name = err instanceof Error ? err.name : "";
    if (name === "NotAllowedError" || name === "PermissionDeniedError") {
      return "denied";
    }
    return "denied";
  } finally {
    if (stream) {
      for (const track of stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignore
        }
      }
    }
  }
}

export async function requestOfflineStoragePermission(): Promise<boolean | null> {
  if (typeof navigator === "undefined" || !navigator.storage?.persist) {
    return null;
  }
  try {
    return await navigator.storage.persist();
  } catch {
    return null;
  }
}

export async function requestNotificationPermission(): Promise<
  NotificationPermission | "unsupported"
> {
  if (typeof window === "undefined" || !("Notification" in window)) {
    return "unsupported";
  }
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
}

export async function unlockDeviceAudio(): Promise<boolean> {
  if (typeof window === "undefined") return false;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (AudioCtx) {
      const ctx = new AudioCtx();
      if (ctx.state === "suspended") {
        await ctx.resume();
      }
      const buffer = ctx.createBuffer(1, 1, 22050);
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(ctx.destination);
      source.start(0);
      window.setTimeout(() => {
        ctx.close().catch(() => {});
      }, 120);
    }
    if ("speechSynthesis" in window) {
      window.speechSynthesis.getVoices();
    }
    sessionAudioUnlocked = true;
    return true;
  } catch {
    return false;
  }
}

export async function getDeviceReadinessSnapshot(
  books: Book[] = []
): Promise<DeviceReadinessSnapshot> {
  const platform = detectDevicePlatform();
  const isStandalone = isStandaloneInstalled();

  const storageSupported =
    typeof navigator !== "undefined" && Boolean(navigator.storage?.persist);
  let storagePersisted: boolean | null = null;
  if (typeof navigator !== "undefined" && navigator.storage?.persisted) {
    try {
      storagePersisted = await navigator.storage.persisted();
    } catch {
      storagePersisted = null;
    }
  }

  const cameraPermission = await queryCameraPermission();
  const notificationPermission: NotificationPermission | "unsupported" =
    typeof window !== "undefined" && "Notification" in window
      ? Notification.permission
      : "unsupported";
  const wakeLockSupported =
    typeof navigator !== "undefined" && "wakeLock" in navigator;

  const voiceStatus = await inspectDeviceVoicesAsync();

  let geminiConfigured: boolean | null = null;
  if (typeof navigator === "undefined" || navigator.onLine !== false) {
    try {
      const controller = new AbortController();
      const tId = window.setTimeout(() => controller.abort(), 3500);
      const res = await fetch(resolveApiUrl("/api/health"), {
        signal: controller.signal,
      });
      window.clearTimeout(tId);
      if (res.ok) {
        const data = await parseJsonResponseSafely<{ hasGeminiKey?: boolean }>(
          res,
          "Health"
        );
        geminiConfigured = Boolean(data?.hasGeminiKey);
      }
    } catch {
      geminiConfigured = null;
    }
  }

  const countBooksUsing = (code: MonolingualCode) =>
    books.filter(
      (b) => b.primaryLanguage === code || b.primaryLanguage === "mixed"
    ).length;

  const langSpecs: Array<{
    code: MonolingualCode;
    label: string;
    nativeLabel: string;
    voices: SpeechSynthesisVoice[];
    sampleText: string;
  }> = [
    {
      code: "ur",
      label: "Urdu",
      nativeLabel: "اردو",
      voices: voiceStatus.urVoices,
      sampleText: "کتابوں سے دوستی انسان کے ذہن کو روشن کرتی ہے۔",
    },
    {
      code: "ar",
      label: "Arabic",
      nativeLabel: "العربية",
      voices: voiceStatus.arVoices,
      sampleText: "القراءة نافذةٌ واسعةٌ يطلُّ منها الإنسان على الحكمة.",
    },
    {
      code: "en",
      label: "English",
      nativeLabel: "English",
      voices: voiceStatus.enVoices,
      sampleText: "KitabSuno reads your books clearly offline and online.",
    },
  ];

  const languages: LanguageVoiceCheck[] = langSpecs.map((spec) => {
    const preferred =
      spec.voices.find((v) => v.name.toLowerCase().includes("google")) ||
      spec.voices.find((v) => v.localService) ||
      spec.voices[0] ||
      null;
    return {
      code: spec.code,
      label: spec.label,
      nativeLabel: spec.nativeLabel,
      isInstalled: spec.voices.length > 0,
      installedCount: spec.voices.length,
      recommendedVoiceName: preferred ? preferred.name : null,
      isLocalOfflineVoice: spec.voices.some((v) => v.localService),
      neededByBooksCount: countBooksUsing(spec.code),
      downloadSteps: getLanguageVoiceDownloadSteps(spec.code, platform),
      sampleText: spec.sampleText,
    };
  });

  const missingLanguageCodes = languages
    .filter((l) => !l.isInstalled)
    .map((l) => l.code);

  const neededMissingCodes = languages
    .filter((l) => !l.isInstalled && l.neededByBooksCount > 0)
    .map((l) => l.code);

  const osVoiceListHidden =
    voiceStatus.allVoices.length === 0 &&
    (platform === "android" || platform === "ios");

  let attentionCount = 0;
  if (geminiConfigured === false) attentionCount++;
  if (storageSupported && storagePersisted === false) attentionCount++;
  if (cameraPermission === "prompt" || cameraPermission === "denied")
    attentionCount++;
  if (!osVoiceListHidden) {
    attentionCount += missingLanguageCodes.length;
  }

  return {
    platform,
    isStandalone,
    storagePersisted,
    storageSupported,
    cameraPermission,
    notificationPermission,
    wakeLockSupported,
    audioUnlocked: sessionAudioUnlocked,
    languages,
    missingLanguageCodes,
    neededMissingCodes,
    osVoiceListHidden,
    geminiConfigured,
    attentionCount,
  };
}

export function markDeviceSetupCompleted(): void {
  try {
    localStorage.setItem(SETUP_DONE_KEY, "1");
    localStorage.removeItem(SETUP_SNOOZED_AT_KEY);
  } catch {
    // Ignore
  }
}

export function markDeviceSetupSnoozed(): void {
  try {
    localStorage.setItem(SETUP_SNOOZED_AT_KEY, String(Date.now()));
  } catch {
    // Ignore
  }
}

export function shouldAutoOpenDeviceSetup(
  snapshot: DeviceReadinessSnapshot
): boolean {
  if (snapshot.attentionCount === 0) return false;
  try {
    if (localStorage.getItem(SETUP_DONE_KEY) === "1") {
      return false;
    }
    const snoozedRaw = localStorage.getItem(SETUP_SNOOZED_AT_KEY);
    if (snoozedRaw) {
      const snoozedAt = Number(snoozedRaw);
      // Wait at least 24h after explicit snooze
      if (Number.isFinite(snoozedAt) && Date.now() - snoozedAt < 86_400_000) {
        return false;
      }
    }
  } catch {
    // Ignore storage read error
  }

  // Trigger automatically when installed as standalone mobile/desktop app OR when storage/needed desktop voices need setup
  if (snapshot.isStandalone) return true;
  if (snapshot.osVoiceListHidden) {
    return snapshot.storagePersisted === false;
  }
  return (
    snapshot.neededMissingCodes.length > 0 ||
    snapshot.missingLanguageCodes.includes("ur") ||
    snapshot.storagePersisted === false
  );
}

export function isVoiceHintDismissed(lang: MonolingualCode): boolean {
  try {
    const raw = localStorage.getItem(DISMISSED_LANG_SUGGESTIONS_KEY);
    if (!raw) return false;
    const arr = JSON.parse(raw) as string[];
    return Array.isArray(arr) && arr.includes(lang);
  } catch {
    return false;
  }
}

export function dismissVoiceHint(lang: MonolingualCode): void {
  try {
    const raw = localStorage.getItem(DISMISSED_LANG_SUGGESTIONS_KEY);
    const arr: string[] = raw ? JSON.parse(raw) : [];
    if (!arr.includes(lang)) {
      arr.push(lang);
      localStorage.setItem(DISMISSED_LANG_SUGGESTIONS_KEY, JSON.stringify(arr));
    }
  } catch {
    // Ignore
  }
}
