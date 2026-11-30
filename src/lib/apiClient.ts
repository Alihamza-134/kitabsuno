export const BUILTIN_GOOGLE_CLOUD_URL =
  "https://ais-pre-wacswpl6rz2ls3fxvbo4g2-767969636475.asia-southeast1.run.app";

export class ApiHtmlFallbackError extends Error {
  public readonly code = "API_HTML_FALLBACK";
  public readonly status: number;

  constructor(message: string, status = 200) {
    super(message);
    this.name = "ApiHtmlFallbackError";
    this.status = status;
  }
}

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

function getConfiguredCustomApiBase(): { storedBase: string; envBase: string } {
  const envBase =
    (
      import.meta as unknown as {
        env?: Record<string, string | undefined>;
      }
    ).env?.VITE_API_BASE_URL?.trim() || "";

  let storedBase = "";
  if (typeof window !== "undefined") {
    try {
      storedBase = (
        window.localStorage.getItem("kitabsuno_api_base_url") || ""
      ).trim();
    } catch {
      storedBase = "";
    }
  }
  return {
    storedBase: storedBase.replace(/\/+$/, ""),
    envBase: envBase.replace(/\/+$/, ""),
  };
}

let builtinProbeResult: boolean | null = null;
let builtinProbeInFlight: Promise<boolean> | null = null;

/**
 * In standalone Android APK builds without a custom server URL, automatically
 * probes the built-in Google Cloud Run server once per session. If deployed,
 * the APK uses Google's server automatically; otherwise it runs 100% on-device
 * with zero manual server configuration.
 */
export async function probeBuiltinCloudServer(
  force = false
): Promise<{ connected: boolean; url: string | null; source: "web" | "custom" | "google_cloud" | "offline" }> {
  const { storedBase, envBase } = getConfiguredCustomApiBase();
  const customBase = storedBase || envBase;
  if (customBase) {
    return { connected: true, url: customBase, source: "custom" };
  }

  if (!isNativeCapacitorApp()) {
    return {
      connected: true,
      url: typeof window !== "undefined" ? window.location.origin : "",
      source: "web",
    };
  }

  if (typeof navigator !== "undefined" && !navigator.onLine) {
    return { connected: false, url: null, source: "offline" };
  }

  if (!force && builtinProbeResult !== null) {
    return {
      connected: builtinProbeResult,
      url: builtinProbeResult ? BUILTIN_GOOGLE_CLOUD_URL : null,
      source: builtinProbeResult ? "google_cloud" : "offline",
    };
  }

  if (force) {
    builtinProbeResult = null;
    builtinProbeInFlight = null;
  }

  if (!builtinProbeInFlight) {
    builtinProbeInFlight = (async () => {
      const controller = new AbortController();
      const timerId = window.setTimeout(() => controller.abort(), 3500);
      try {
        const res = await fetch(`${BUILTIN_GOOGLE_CLOUD_URL}/api/health`, {
          method: "GET",
          credentials: "omit",
          signal: controller.signal,
        });
        if (!res.ok) return false;
        const data = await parseJsonResponseSafely<{ ok?: boolean }>(
          res,
          "Google Cloud Server"
        );
        return Boolean(data?.ok);
      } catch {
        return false;
      } finally {
        window.clearTimeout(timerId);
        builtinProbeInFlight = null;
      }
    })();
  }

  const ok = await builtinProbeInFlight;
  builtinProbeResult = ok;
  return {
    connected: ok,
    url: ok ? BUILTIN_GOOGLE_CLOUD_URL : null,
    source: ok ? "google_cloud" : "offline",
  };
}

export function resolveApiUrl(path: string): string {
  const cleanPath = path.startsWith("/") ? path : `/${path}`;
  const { storedBase, envBase } = getConfiguredCustomApiBase();
  const chosenBase = storedBase || envBase;

  if (chosenBase && (isNativeCapacitorApp() || !window.location.origin.startsWith("http"))) {
    return `${chosenBase}${cleanPath}`;
  }
  if (isNativeCapacitorApp()) {
    if (builtinProbeResult === true) {
      return `${BUILTIN_GOOGLE_CLOUD_URL}${cleanPath}`;
    }
    return cleanPath;
  }
  if (chosenBase && !isNativeCapacitorApp() && envBase) {
    return storedBase ? `${storedBase}${cleanPath}` : cleanPath;
  }
  return cleanPath;
}

export async function parseJsonResponseSafely<T = Record<string, unknown>>(
  response: Response,
  serviceLabel = "server"
): Promise<T> {
  const contentType = (response.headers.get("content-type") || "").toLowerCase();
  const rawText = await response.text();
  const trimmed = rawText.trimStart();

  const looksLikeHtml =
    contentType.includes("text/html") ||
    trimmed.startsWith("<!doctype") ||
    trimmed.startsWith("<!DOCTYPE") ||
    trimmed.startsWith("<html") ||
    trimmed.startsWith("<");

  if (looksLikeHtml) {
    throw new ApiHtmlFallbackError(
      isNativeCapacitorApp()
        ? `Running in standalone offline mode on this device.`
        : `${serviceLabel} returned a webpage instead of data (${response.status}).`,
      response.status
    );
  }

  if (!trimmed) {
    return {} as T;
  }

  try {
    return JSON.parse(rawText) as T;
  } catch {
    throw new Error(
      response.ok
        ? `Unexpected ${serviceLabel} response format.`
        : `${serviceLabel} error (${response.status}).`
    );
  }
}
