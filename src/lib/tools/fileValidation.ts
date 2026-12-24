export type SupportedToolFileKind =
  | "pdf"
  | "docx"
  | "xlsx"
  | "pptx"
  | "image";

export interface ValidationResult {
  ok: boolean;
  error?: string;
  warning?: string;
}

const MAX_BYTES_HARD = 180 * 1024 * 1024; // 180 MB safety cap for in-browser RAM
const WARN_BYTES_LARGE = 35 * 1024 * 1024; // 35 MB large-file warning

const RTL_CHAR_RE = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;
const ARABIC_URDU_GLOBAL_RE = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/g;
const LATIN_GLOBAL_RE = /[A-Za-z]/g;
const URDU_SPECIFIC_RE = /[\u0679\u0686\u0688\u0691\u0698\u06A9\u06AF\u06BA\u06BE\u06C1\u06C3\u06CC\u06D2\u06D3]/;

export function hasRtlScript(text: string): boolean {
  return RTL_CHAR_RE.test(text || "");
}

export function isUrduScript(text: string): boolean {
  return URDU_SPECIFIC_RE.test(text || "");
}

export function detectTextDirection(text: string): "rtl" | "ltr" {
  const rtlCount = (text.match(ARABIC_URDU_GLOBAL_RE) || []).length;
  const latinCount = (text.match(LATIN_GLOBAL_RE) || []).length;
  if (rtlCount === 0) return "ltr";
  return rtlCount >= Math.max(1, latinCount * 0.35) ? "rtl" : "ltr";
}

export function startsWithBytes(bytes: Uint8Array, signature: number[]): boolean {
  if (bytes.length < signature.length) return false;
  for (let i = 0; i < signature.length; i++) {
    if (bytes[i] !== signature[i]) return false;
  }
  return true;
}

export function isPdfHeader(bytes: Uint8Array): boolean {
  const scanLen = Math.min(bytes.length, 1024);
  const head = bytes.subarray(0, scanLen);
  for (let i = 0; i <= head.length - 5; i++) {
    if (
      head[i] === 0x25 && // %
      head[i + 1] === 0x50 && // P
      head[i + 2] === 0x44 && // D
      head[i + 3] === 0x46 && // F
      head[i + 4] === 0x2d // -
    ) {
      return true;
    }
  }
  return false;
}

export function isZipHeader(bytes: Uint8Array): boolean {
  return (
    startsWithBytes(bytes, [0x50, 0x4b, 0x03, 0x04]) ||
    startsWithBytes(bytes, [0x50, 0x4b, 0x05, 0x06]) ||
    startsWithBytes(bytes, [0x50, 0x4b, 0x07, 0x08])
  );
}

export function isSupportedImageHeader(bytes: Uint8Array): "jpg" | "png" | "webp" | null {
  if (startsWithBytes(bytes, [0xff, 0xd8, 0xff])) return "jpg";
  if (startsWithBytes(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "png";
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && // R
    bytes[1] === 0x49 && // I
    bytes[2] === 0x46 && // F
    bytes[3] === 0x46 && // F
    bytes[8] === 0x57 && // W
    bytes[9] === 0x45 && // E
    bytes[10] === 0x42 && // B
    bytes[11] === 0x50 // P
  ) {
    return "webp";
  }
  return null;
}

export function validateToolFileBytes(
  bytes: Uint8Array,
  expected: SupportedToolFileKind,
  fileName: string
): ValidationResult {
  if (!bytes || bytes.byteLength === 0) {
    return { ok: false, error: `"${fileName}" is empty (0 bytes).` };
  }
  if (bytes.byteLength > MAX_BYTES_HARD) {
    return {
      ok: false,
      error: `"${fileName}" is too large (${Math.round(bytes.byteLength / (1024 * 1024))} MB). Max supported offline size is 180 MB.`,
    };
  }

  let warning: string | undefined;
  if (bytes.byteLength >= WARN_BYTES_LARGE) {
    warning = `Large file (${Math.round(bytes.byteLength / (1024 * 1024))} MB) — processing may take longer on mobile.`;
  }

  if (expected === "pdf") {
    if (!isPdfHeader(bytes)) {
      return { ok: false, error: `"${fileName}" is not a valid PDF file.` };
    }
    return { ok: true, warning };
  }

  if (expected === "docx" || expected === "xlsx" || expected === "pptx") {
    if (!isZipHeader(bytes)) {
      return {
        ok: false,
        error: `"${fileName}" is not a valid .${expected.toUpperCase()} document (legacy binary .doc/.xls/.ppt files must be saved as .${expected} first).`,
      };
    }
    return { ok: true, warning };
  }

  if (expected === "image") {
    if (!isSupportedImageHeader(bytes)) {
      return {
        ok: false,
        error: `"${fileName}" is not a supported JPG, PNG, or WebP image.`,
      };
    }
    return { ok: true, warning };
  }

  return { ok: true, warning };
}

export function assertNotAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException("Operation cancelled", "AbortError");
  }
}

export function makeOutputCopyName(
  originalName: string,
  suffix: string,
  newExt: string
): string {
  const cleanBase = (originalName || "document")
    .replace(/\.[^.]+$/, "")
    .replace(/[<>:"/\\|?*]+/g, "_")
    .trim()
    .slice(0, 64) || "document";
  const ext = newExt.startsWith(".") ? newExt : `.${newExt}`;
  return `${cleanBase}-${suffix}${ext}`;
}

export function parsePageRange(input: string, totalPages: number): number[] {
  const clean = (input || "").trim();
  if (!clean) {
    return Array.from({ length: totalPages }, (_, i) => i + 1);
  }
  const out = new Set<number>();
  for (const part of clean.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const rangeMatch = trimmed.match(/^(\d+)\s*-\s*(\d+)$/);
    if (rangeMatch) {
      let a = Number(rangeMatch[1]);
      let b = Number(rangeMatch[2]);
      if (a > b) [a, b] = [b, a];
      for (let p = Math.max(1, a); p <= Math.min(totalPages, b); p++) {
        out.add(p);
      }
      continue;
    }
    const single = Number(trimmed);
    if (Number.isInteger(single) && single >= 1 && single <= totalPages) {
      out.add(single);
    }
  }
  return Array.from(out).sort((a, b) => a - b);
}

export async function triggerDownloadOrShare(
  blob: Blob,
  fileName: string,
  preferShare: boolean
): Promise<"shared" | "downloaded"> {
  if (preferShare && typeof navigator !== "undefined" && typeof navigator.share === "function") {
    try {
      const file = new File([blob], fileName, {
        type: blob.type || "application/octet-stream",
      });
      if (!navigator.canShare || navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title: fileName });
        return "shared";
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        throw err;
      }
      // Fall through to standard download copy
    }
  }

  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
  return "downloaded";
}

/**
 * Converts internal or runtime errors into short, plain-language messages
 * with zero URLs, file paths, or stack traces.
 */
export function friendlyToolError(err: unknown): string {
  const raw =
    err instanceof Error
      ? err.message
      : typeof err === "string"
        ? err
        : "";
  const lower = raw.toLowerCase();

  if (lower.includes("password")) {
    return "This PDF is locked with a password. Enter it to continue.";
  }
  if (lower.includes("worker") || lower.includes("dynamically imported module")) {
    return "Could not load the offline PDF engine. Restart the app and try again.";
  }
  if (
    lower.includes("invalid pdf") ||
    lower.includes("corrupt") ||
    lower.includes("xref") ||
    lower.includes("missing pdf")
  ) {
    return "This file looks damaged or incomplete and cannot be opened.";
  }
  if (lower.includes("empty (0 bytes)")) {
    return "This file is empty. Please choose another file.";
  }
  if (lower.includes("too large")) {
    return "This file is too large to process offline on this device.";
  }
  if (lower.includes("canvas")) {
    return "Your device could not render this page. Try fewer pages or lower quality.";
  }
  if (lower.includes("memory") || lower.includes("out of memory")) {
    return "Not enough memory for this file. Try splitting it or selecting fewer pages.";
  }
  if (lower.includes("cancelled") || lower.includes("abort")) {
    return "Operation cancelled.";
  }
  // Strip any URLs or paths before surfacing a short readable message
  const cleaned = raw
    .replace(/https?:\/\/\S+/gi, "")
    .replace(/\/[A-Za-z0-9._/-]+\.(?:mjs|js|wasm|ttf)/gi, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  if (!cleaned || cleaned.length > 140 || /[{[\]}]|exception|undefined|null/i.test(cleaned)) {
    return "Could not process this file. Please try another file.";
  }
  return cleaned;
}
