import type { DeviceVoiceStatus, MonolingualCode } from "../types/book";
import { inspectDeviceVoices, inspectDeviceVoicesAsync } from "./ttsEngine";

export type PermissionItemStatus =
  | "granted"
  | "prompt"
  | "denied"
  | "unsupported";

export interface LanguageVoiceReadiness {
  code: MonolingualCode;
  label: string;
  installed: boolean;
  offlineReady: boolean;
  voiceCount: number;
  sampleVoiceName?: string;
}

export interface DeviceReadinessReport {
  isAndroid: boolean;
  isCapacitorNative: boolean;
  storagePersisted: boolean | null;
  cameraStatus: PermissionItemStatus;
  notificationStatus: PermissionItemStatus;
  microphoneStatus: PermissionItemStatus;
  wakeLockSupported: boolean;
  voiceStatus: DeviceVoiceStatus;
  languageReadiness: LanguageVoiceReadiness[];
  allRecommendedReady: boolean;
  pendingCount: number;
}

const SETUP_DISMISSED_KEY = "kitabsuno_device_setup_done_v1";

export function isDeviceSetupMarkedDone(): boolean {
  try {
    return localStorage.getItem(SETUP_DISMISSED_KEY) === "1";
  } catch {
    return false;
  }
}

export function markDeviceSetupDone(done = true): void {
  try {
    if (done) {
      localStorage.setItem(SETUP_DISMISSED_KEY, "1");
    } else {
      localStorage.removeItem(SETUP_DISMISSED_KEY);
    }
  } catch {
    // Ignore storage error
  }
}

export function isRunningInsideCapacitor(): boolean {
  if (typeof window === "undefined") return false;
  const win = window as unknown as {
    Capacitor?: { isNativePlatform?: () => boolean };
  };
  return Boolean(win.Capacitor?.isNativePlatform?.());
}

async function queryPermissionState(
  name: "camera" | "microphone" | "notifications"
): Promise<PermissionItemStatus> {
  if (name === "notifications") {
    if (typeof Notification === "undefined") return "unsupported";
    if (Notification.permission === "granted") return "granted";
    if (Notification.permission === "denied") return "denied";
    return "prompt";
  }

  try {
    if (typeof navigator !== "undefined" && navigator.permissions?.query) {
      const res = await navigator.permissions.query({
        name: name as PermissionName,
      });
      if (res.state === "granted") return "granted";
      if (res.state === "denied") return "denied";
      return "prompt";
    }
  } catch {
    // Safari / WebView fallback
  }

  if (
    typeof navigator !== "undefined" &&
    typeof navigator.mediaDevices?.getUserMedia === "function"
  ) {
    return "prompt";
  }
  return "unsupported";
}

export function buildLanguageVoiceReadiness(
  voiceStatus: DeviceVoiceStatus
): LanguageVoiceReadiness[] {
  const langSpecs: Array<{
    code: MonolingualCode;
    label: string;
    pool: DeviceVoiceStatus["urVoices"];
    hasLang: boolean;
  }> = [
    {
      code: "ur",
      label: "Urdu (اردو)",
      pool: voiceStatus.urVoices,
      hasLang: voiceStatus.hasUrduVoice,
    },
    {
      code: "ar",
      label: "Arabic (العربية)",
      pool: voiceStatus.arVoices,
      hasLang: voiceStatus.hasArabicVoice,
    },
    {
      code: "en",
      label: "English",
      pool: voiceStatus.enVoices,
      hasLang: voiceStatus.hasEnglishVoice,
    },
  ];

  return langSpecs.map((spec) => {
    const installed = spec.hasLang || spec.pool.length > 0;
    const offlineVoice = spec.pool.find((v) => v.isLocal);
    const primaryVoice = offlineVoice || spec.pool[0];
    return {
      code: spec.code,
      label: spec.label,
      installed,
      offlineReady: installed && Boolean(offlineVoice || voiceStatus.isAndroid),
      voiceCount: spec.pool.length,
      sampleVoiceName: primaryVoice
        ? primaryVoice.name
        : installed
          ? "System Offline Voice"
          : undefined,
    };
  });
}

export async function inspectDeviceReadiness(
  waitForVoices = true
): Promise<DeviceReadinessReport> {
  const voiceStatus = waitForVoices
    ? await inspectDeviceVoicesAsync(1200)
    : inspectDeviceVoices();

  let storagePersisted: boolean | null = null;
  try {
    if (typeof navigator !== "undefined" && navigator.storage?.persisted) {
      storagePersisted = await navigator.storage.persisted();
    }
  } catch {
    storagePersisted = null;
  }

  const [cameraStatus, notificationStatus, microphoneStatus] =
    await Promise.all([
      queryPermissionState("camera"),
      queryPermissionState("notifications"),
      queryPermissionState("microphone"),
    ]);

  const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
  const isAndroid = /Android/i.test(ua);
  const isCapacitorNative = isRunningInsideCapacitor();
  const wakeLockSupported =
    typeof navigator !== "undefined" && "wakeLock" in navigator;

  const languageReadiness = buildLanguageVoiceReadiness(voiceStatus);
  const missingUrdu = !voiceStatus.hasUrduVoice;

  const recommendedIssues = [
    storagePersisted === false,
    cameraStatus === "prompt" || cameraStatus === "denied",
    notificationStatus === "prompt",
    missingUrdu,
  ].filter(Boolean).length;

  return {
    isAndroid,
    isCapacitorNative,
    storagePersisted,
    cameraStatus,
    notificationStatus,
    microphoneStatus,
    wakeLockSupported,
    voiceStatus,
    languageReadiness,
    allRecommendedReady: recommendedIssues === 0,
    pendingCount: recommendedIssues,
  };
}

export async function requestPersistentStorage(): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.storage?.persist) {
      return await navigator.storage.persist();
    }
  } catch {
    // Ignore failure
  }
  return false;
}

export async function requestCameraPermissionForApp(): Promise<PermissionItemStatus> {
  if (
    typeof navigator === "undefined" ||
    !navigator.mediaDevices?.getUserMedia
  ) {
    return "unsupported";
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: "environment" },
    });
    stream.getTracks().forEach((t) => t.stop());
    return "granted";
  } catch (err) {
    const name = err instanceof Error ? err.name : "";
    if (name === "NotAllowedError" || name === "PermissionDeniedError") {
      return "denied";
    }
    return "prompt";
  }
}

export async function requestNotificationPermissionForApp(): Promise<PermissionItemStatus> {
  if (typeof Notification === "undefined") return "unsupported";
  if (Notification.permission === "granted") return "granted";
  try {
    const res = await Notification.requestPermission();
    if (res === "granted") return "granted";
    if (res === "denied") return "denied";
    return "prompt";
  } catch {
    return "denied";
  }
}

export async function requestAllRecommendedPermissions(): Promise<DeviceReadinessReport> {
  await requestPersistentStorage();
  await requestNotificationPermissionForApp();
  await requestCameraPermissionForApp();
  return inspectDeviceReadiness(false);
}
