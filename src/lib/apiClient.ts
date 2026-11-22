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

export function resolveApiUrl(path: string): string {
  const cleanPath = path.startsWith("/") ? path : `/${path}`;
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

  const chosenBase = (storedBase || envBase).replace(/\/+$/, "");
  if (chosenBase && (isNativeCapacitorApp() || !window.location.origin.startsWith("http"))) {
    return `${chosenBase}${cleanPath}`;
  }
  if (chosenBase && isNativeCapacitorApp() === false && envBase) {
    // Same-origin relative path on web unless explicit override stored
    return storedBase ? `${storedBase.replace(/\/+$/, "")}${cleanPath}` : cleanPath;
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
        ? `Built-in ${serviceLabel} endpoint is not embedded in this offline Android APK.`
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
