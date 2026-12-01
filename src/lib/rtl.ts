import type { UiLanguage } from "../types/book";

export function isRtlLanguage(lang: UiLanguage): boolean {
  return lang === "ur";
}

export function getUiDirection(lang: UiLanguage): "rtl" | "ltr" {
  return isRtlLanguage(lang) ? "rtl" : "ltr";
}

export function triggerHaptic(kind: "light" | "medium" | "selection" = "light"): void {
  if (typeof navigator === "undefined" || typeof navigator.vibrate !== "function") {
    return;
  }
  try {
    const ms = kind === "medium" ? 18 : kind === "selection" ? 8 : 10;
    navigator.vibrate(ms);
  } catch {
    // Ignore restricted haptic contexts
  }
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 KB";
  const units = ["B", "KB", "MB", "GB"];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val < 10 && idx > 0 ? val.toFixed(1) : Math.round(val)} ${units[idx]}`;
}

export function formatShortDate(ts: number, lang: UiLanguage): string {
  try {
    return new Intl.DateTimeFormat(lang === "ur" ? "ur-PK" : "en-US", {
      month: "short",
      day: "numeric",
    }).format(new Date(ts));
  } catch {
    return new Date(ts).toLocaleDateString();
  }
}
