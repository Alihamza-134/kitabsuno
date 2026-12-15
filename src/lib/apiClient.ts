export function isNativeCapacitorApp(): boolean {
  if (typeof window === "undefined") return false;
  const cap = (
    window as unknown as {
      Capacitor?: { isNativePlatform?: () => boolean };
    }
  ).Capacitor;
  if (typeof cap?.isNativePlatform === "function") {
    return Boolean(cap.isNativePlatform());
  }
  return window.location.protocol === "capacitor:";
}

let cachedServerStatus: { available: boolean; checkedAt: number } | null = null;
const SERVER_STATUS_TTL_MS = 60_000;

export function isOfflineOnlyRuntime(): boolean {
  if (typeof window === "undefined") return true;
  if (isNativeCapacitorApp()) return true;
  if (typeof navigator !== "undefined" && navigator.onLine === false) return true;
  return !/^https?:$/i.test(window.location.protocol);
}

export async function checkServerOcrAvailable(forceRefresh = false): Promise<boolean> {
  if (isOfflineOnlyRuntime()) return false;
  const now = Date.now();
  if (
    !forceRefresh &&
    cachedServerStatus &&
    now - cachedServerStatus.checkedAt < SERVER_STATUS_TTL_MS
  ) {
    return cachedServerStatus.available;
  }
  try {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 3000);
    try {
      const resp = await fetch("/api/ocr/status", {
        method: "GET",
        signal: controller.signal,
      });
      if (!resp.ok) {
        cachedServerStatus = { available: false, checkedAt: now };
        return false;
      }
      const data = (await resp.json()) as { available?: boolean };
      const available = Boolean(data?.available);
      cachedServerStatus = { available, checkedAt: now };
      return available;
    } finally {
      window.clearTimeout(timer);
    }
  } catch {
    cachedServerStatus = { available: false, checkedAt: now };
    return false;
  }
}

export interface ServerLineOcrItem {
  text: string;
  language: "ur" | "ar" | "en" | "mixed";
  isHeading?: boolean;
  isVerseOrQuote?: boolean;
}

export interface ServerLineOcrResult {
  primaryLanguage: "ur" | "ar" | "en" | "mixed";
  layoutMode: "single_column" | "two_column" | "mixed_script_regions";
  lines: ServerLineOcrItem[];
  engine: string;
  model: string;
}

export async function requestServerLineOcr(
  imageDataUrl: string,
  options?: {
    languageHint?: "auto" | "ur" | "ar" | "en" | "mixed";
    skipWatermarksAndUrls?: boolean;
    signal?: AbortSignal;
  }
): Promise<ServerLineOcrResult | null> {
  if (isOfflineOnlyRuntime()) return null;
  const available = await checkServerOcrAvailable();
  if (!available) return null;

  const controller = new AbortController();
  const onExternalAbort = () => controller.abort();
  options?.signal?.addEventListener("abort", onExternalAbort, { once: true });
  const timer = window.setTimeout(() => controller.abort(), 45_000);

  try {
    const resp = await fetch("/api/ocr", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        imageDataUrl,
        languageHint: options?.languageHint || "auto",
        skipWatermarksAndUrls: Boolean(options?.skipWatermarksAndUrls),
      }),
      signal: controller.signal,
    });
    if (!resp.ok) {
      if (resp.status === 503) {
        cachedServerStatus = { available: false, checkedAt: Date.now() };
      }
      return null;
    }
    const data = (await resp.json()) as ServerLineOcrResult;
    if (!data || !Array.isArray(data.lines)) return null;
    return data;
  } catch (err) {
    if (options?.signal?.aborted) throw err;
    return null;
  } finally {
    window.clearTimeout(timer);
    options?.signal?.removeEventListener("abort", onExternalAbort);
  }
}
