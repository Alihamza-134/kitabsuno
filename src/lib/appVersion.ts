import { App } from "@capacitor/app";
import { Capacitor } from "@capacitor/core";

export interface RuntimeAppInfo {
  versionName: string;
  versionCode: string;
  packageName: string;
}

declare global {
  interface Window {
    KitabSunoAppBridge?: {
      getAppInfoJson?: () => string;
      minimizeApp?: () => boolean;
    };
  }
}

function getBuildVersionFallback(): string {
  try {
    if (typeof __APP_VERSION__ === "string" && __APP_VERSION__.trim()) {
      return __APP_VERSION__.trim();
    }
  } catch {
    // Running outside Vite (e.g., tsx CLI verification script)
  }
  return "0.0.0";
}

function deriveVersionCodeFromName(versionName: string): string {
  const parts = versionName.split(".");
  const last = parts[parts.length - 1];
  return /^\d+$/.test(last || "") ? String(Number(last)) : "1";
}

let cachedRuntimeInfo: RuntimeAppInfo | null = null;
const listeners = new Set<(info: RuntimeAppInfo) => void>();

export function getRuntimeAppInfo(): RuntimeAppInfo {
  if (cachedRuntimeInfo) {
    return cachedRuntimeInfo;
  }

  const fallbackVersion = getBuildVersionFallback();
  let info: RuntimeAppInfo = {
    versionName: fallbackVersion,
    versionCode: deriveVersionCodeFromName(fallbackVersion),
    packageName: "com.kitabsuno.app",
  };

  if (typeof window !== "undefined") {
    try {
      const raw = window.KitabSunoAppBridge?.getAppInfoJson?.();
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<{
          versionName: string;
          versionCode: string | number;
          packageName: string;
        }>;
        if (parsed.versionName && parsed.versionName.trim()) {
          info = {
            versionName: parsed.versionName.trim(),
            versionCode: String(parsed.versionCode ?? info.versionCode),
            packageName: parsed.packageName || info.packageName,
          };
        }
      }
    } catch {
      // Keep fallback
    }
  }

  cachedRuntimeInfo = info;
  return info;
}

export function getAppVersionName(): string {
  return getRuntimeAppInfo().versionName;
}

export async function refreshRuntimeAppInfo(): Promise<RuntimeAppInfo> {
  const current = getRuntimeAppInfo();
  if (typeof window === "undefined" || !Capacitor.isNativePlatform()) {
    return current;
  }
  try {
    const capInfo = await App.getInfo();
    if (capInfo?.version && capInfo.version.trim()) {
      const next: RuntimeAppInfo = {
        versionName: capInfo.version.trim(),
        versionCode: String(capInfo.build || current.versionCode),
        packageName: capInfo.id || current.packageName,
      };
      cachedRuntimeInfo = next;
      for (const listener of listeners) {
        listener(next);
      }
      return next;
    }
  } catch {
    // Native bridge unavailable
  }
  return current;
}

export function subscribeRuntimeAppInfo(
  fn: (info: RuntimeAppInfo) => void
): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
