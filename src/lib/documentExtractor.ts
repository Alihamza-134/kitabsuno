import { pdfjsLib, openPdfFromBlob } from "./pdfConfig";
import mammoth from "mammoth";
import type { Book, BookPage, BookSourceType, LanguageCode } from "../types/book";
import { detectLanguage } from "./textProcessor";
import { isStrictLocalPrivacyEnabled, saveBookFileBlob } from "./storage";
import { applyLearnedOcrCorrections } from "./adaptiveLearning";
import {
  ApiHtmlFallbackError,
  isNativeCapacitorApp,
  parseJsonResponseSafely,
  probeBuiltinCloudServer,
  resolveApiUrl,
} from "./apiClient";

export interface ExtractionProgress {
  stage: string;
  currentPage: number;
  totalPages: number;
  detail: string;
}

export interface OcrApiResponse {
  paragraphs: Array<{ text: string; language: LanguageCode }>;
  detectedPrimaryLanguage: LanguageCode;
  notes?: string;
}

export interface BatchOcrApiResponse {
  results: Array<{
    pageNumber: number;
    detectedPrimaryLanguage: LanguageCode;
    paragraphs: Array<{ text: string; language: LanguageCode }>;
  }>;
}

async function fetchJsonWithTimeout(
  url: string,
  payload: unknown,
  timeoutMs = 25000
): Promise<{ ok: boolean; status: number; data: Record<string, unknown> }> {
  const apiUrl = resolveApiUrl(url);
  const isCrossOrigin = apiUrl.startsWith("http");
  const controller = new AbortController();
  const timerId = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(apiUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: isCrossOrigin ? "omit" : "same-origin",
      signal: controller.signal,
      body: JSON.stringify(payload),
    });
    const parsed = await parseJsonResponseSafely<Record<string, unknown>>(
      response,
      "OCR"
    );
    return { ok: response.ok, status: response.status, data: parsed };
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      throw new Error(
        "OCR timed out on this connection. Your document will still be saved."
      );
    }
    throw err;
  } finally {
    window.clearTimeout(timerId);
  }
}

type TesseractLangBundle = "urd+eng" | "ara+eng" | "eng+urd";

let tesseractWorkerPromise: Promise<import("tesseract.js").Worker> | null =
  null;
let tesseractWorkerLang: TesseractLangBundle | null = null;

function resolveTesseractLangBundle(
  languageHint?: LanguageCode
): TesseractLangBundle {
  if (languageHint === "ar") return "ara+eng";
  if (languageHint === "en") return "eng+urd";
  return "urd+eng";
}

const COMMON_ENGLISH_WORDS_RE =
  /\b(?:the|and|for|that|this|with|from|are|was|were|have|has|not|but|you|your|can|will|all|one|two|book|page|chapter|author|islam|islamic|history|download|upload|urdu|arabic|english|reading|note|notes|part|volume|edition|published|copyright|gmail|library)\b/i;

/**
 * Detects classic OCR gibberish generated when an English/wrong script engine
 * misreads Urdu Nastaliq or Arabic calligraphy into short Latin fragments
 * (e.g. "el Su JAB ASU LL eho SF").
 */
export function isLikelyOcrGibberish(text: string): boolean {
  const trimmed = (text || "").trim();
  if (!trimmed) return false;

  const replacementCount = (trimmed.match(/[\uFFFD\uE000-\uF8FF]/g) || [])
    .length;
  if (replacementCount / trimmed.length > 0.08) return true;

  const withoutUrls = trimmed
    .replace(
      /(?:https?:\/\/|www\.)\S+|\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b|\b[a-z0-9-]+\.(?:com|org|net|pk|in|edu|gov|info|io)\b/gi,
      " "
    )
    .trim();

  const arabicScriptCount = (
    withoutUrls.match(/[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/g) ||
    []
  ).length;
  if (arabicScriptCount >= 4) return false;

  const latinWords = withoutUrls.match(/[A-Za-z]+/g) || [];
  if (latinWords.length < 3) {
    // Also catch long gibberish mixes like "l l / | _ i i y y"
    const noiseTokens = trimmed.split(/\s+/).filter(Boolean);
    const singleNoise = noiseTokens.filter(
      (t) => t.length <= 2 && /^[^0-9\u0600-\u06FF]+$/.test(t)
    ).length;
    return noiseTokens.length >= 5 && singleNoise / noiseTokens.length >= 0.8;
  }

  const shortWords = latinWords.filter((w) => w.length <= 3).length;
  const shortRatio = shortWords / latinWords.length;
  const noVowelWords = latinWords.filter(
    (w) => w.length >= 2 && !/[aeiouyAEIOUY]/.test(w)
  ).length;
  const noVowelRatio = noVowelWords / latinWords.length;
  const avgLen =
    latinWords.reduce((sum, w) => sum + w.length, 0) / latinWords.length;
  const hasRealEnglishWord = COMMON_ENGLISH_WORDS_RE.test(withoutUrls);

  if (!hasRealEnglishWord && avgLen <= 3.7 && (shortRatio >= 0.68 || noVowelRatio >= 0.34)) {
    return true;
  }
  return false;
}

const TESSDATA_BEST_URL = "https://tessdata.projectnaptha.com/4.0.0_best";

async function getOnDeviceTesseractWorker(langBundle: TesseractLangBundle) {
  if (tesseractWorkerPromise && tesseractWorkerLang !== langBundle) {
    try {
      const prevWorker = await tesseractWorkerPromise;
      await prevWorker.terminate();
    } catch {
      // Ignore cleanup errors
    }
    tesseractWorkerPromise = null;
    tesseractWorkerLang = null;
  }

  if (!tesseractWorkerPromise) {
    tesseractWorkerLang = langBundle;
    tesseractWorkerPromise = (async () => {
      const { createWorker } = await import("tesseract.js");
      try {
        // Prefer full-precision tessdata_best LSTM models for crisp Urdu Nastaliq & Arabic
        return await createWorker(langBundle, undefined, {
          langPath: TESSDATA_BEST_URL,
        });
      } catch {
        return await createWorker(langBundle);
      }
    })().catch((err) => {
      tesseractWorkerPromise = null;
      tesseractWorkerLang = null;
      throw err;
    });
  }
  return tesseractWorkerPromise;
}

function cleanTesseractOcrText(
  rawText: string,
  langBundle: TesseractLangBundle
): string[] {
  const normalized = (rawText || "")
    .normalize("NFKC")
    .replace(/\u200C/g, " ")
    .replace(/[\u200B\u200D\u200E\u200F\u202A-\u202E\uFEFF\u0640]/g, "");

  return normalized
    .split(/\n{2,}/)
    .map((block) => {
      let cleaned = block.replace(/\s+/g, " ").trim();
      if (langBundle === "urd+eng") {
        // Standardize stray Arabic-glyph forms on Urdu runs
        cleaned = cleaned
          .replace(/\u064A/g, "\u06CC")
          .replace(/\u0643/g, "\u06A9");
      } else if (langBundle === "ara+eng") {
        cleaned = cleaned
          .replace(/\u06CC/g, "\u064A")
          .replace(/\u06A9/g, "\u0643");
      }
      return cleaned;
    })
    .filter((p) => {
      if (!p) return false;
      if (isLikelyOcrGibberish(p)) return false;
      const letters = (p.match(/\p{L}/gu) || []).length;
      return letters >= 2 || /[\p{L}\p{N}]{2,}/u.test(p);
    });
}

function scoreTesseractCandidate(
  paragraphs: string[],
  confidence: number
): number {
  const joined = paragraphs.join(" ").trim();
  if (!joined) return -100;
  if (isLikelyOcrGibberish(joined)) return -80 + confidence * 0.1;

  const rtlChars = (
    joined.match(/[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/g) ||
    []
  ).length;
  const strictUrduChars = (
    joined.match(/[\u0679\u0688\u0691\u06BA\u06D2\u06BE\u06AF\u0686\u067E\u0698]/g) ||
    []
  ).length;
  const tokens = joined.split(/\s+/).filter(Boolean);
  const meaningfulTokens = tokens.filter((t) => t.length >= 2).length;
  const singleCharNoise = tokens.filter(
    (t) => t.length === 1 && !/[وIa0-9]/.test(t)
  ).length;

  return (
    Math.min(100, Math.max(0, confidence)) +
    Math.min(60, rtlChars * 0.45) +
    Math.min(30, strictUrduChars * 2) +
    Math.min(40, meaningfulTokens * 1.2) -
    singleCharNoise * 4
  );
}

async function preprocessDataUrlForTesseract(
  imageDataUrl: string
): Promise<string> {
  if (typeof document === "undefined") return imageDataUrl;
  return await new Promise<string>((resolve) => {
    const img = new Image();
    img.onerror = () => resolve(imageDataUrl);
    img.onload = () => {
      const canvas = document.createElement("canvas");
      try {
        // Upscale narrower scans so Nastaliq curves and dots are well separated
        const maxAxis = Math.max(img.width, img.height);
        const scale = maxAxis < 1600 ? Math.min(2.0, 1800 / Math.max(1, maxAxis)) : 1;
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) {
          resolve(imageDataUrl);
          return;
        }
        ctx.fillStyle = "#FFFFFF";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        enhanceCanvasForOcr(canvas, { suppressWatermarks: true });
        resolve(canvas.toDataURL("image/png"));
      } catch {
        resolve(imageDataUrl);
      } finally {
        canvas.width = 0;
        canvas.height = 0;
      }
    };
    img.src = imageDataUrl;
  });
}

export async function runOnDeviceTesseractOcr(
  imageDataUrl: string,
  languageHint?: LanguageCode
): Promise<OcrApiResponse> {
  const preparedUrl = await preprocessDataUrlForTesseract(imageDataUrl);
  const primaryBundle = resolveTesseractLangBundle(languageHint);

  const runPass = async (bundle: TesseractLangBundle) => {
    const worker = await getOnDeviceTesseractWorker(bundle);
    const {
      data: { text, confidence },
    } = await worker.recognize(preparedUrl);
    const rawText = text || "";
    const rawParagraphs = cleanTesseractOcrText(rawText, bundle);
    return {
      bundle,
      rawText,
      confidence: Number.isFinite(confidence) ? confidence : 0,
      rawParagraphs,
      score: scoreTesseractCandidate(rawParagraphs, confidence || 0),
    };
  };

  let best = await runPass(primaryBundle);
  const hasRtlChars = /[\u0600-\u06FF]/.test(best.rawText);
  const hasStrictUrdu =
    /[\u0679\u0688\u0691\u06BA\u06D2\u06BE\u06AF\u0686\u067E\u0698]/.test(
      best.rawText
    );

  // Self-healing multi-script retry when the first model misreads Urdu/Arabic
  const candidatesToTry: TesseractLangBundle[] = [];
  if (
    primaryBundle === "eng+urd" &&
    (isLikelyOcrGibberish(best.rawText) || best.confidence < 62 || hasRtlChars)
  ) {
    candidatesToTry.push("urd+eng", "ara+eng");
  } else if (
    primaryBundle === "urd+eng" &&
    (isLikelyOcrGibberish(best.rawText) ||
      best.confidence < 60 ||
      (hasRtlChars && !hasStrictUrdu) ||
      best.rawParagraphs.length === 0)
  ) {
    candidatesToTry.push("ara+eng");
  } else if (
    primaryBundle === "ara+eng" &&
    (isLikelyOcrGibberish(best.rawText) ||
      best.confidence < 58 ||
      hasStrictUrdu ||
      best.rawParagraphs.length === 0)
  ) {
    candidatesToTry.push("urd+eng");
  }

  for (const altBundle of candidatesToTry) {
    try {
      const candidate = await runPass(altBundle);
      if (candidate.score > best.score) {
        best = candidate;
      }
    } catch {
      // Ignore fallback pass failure and keep best result so far
    }
  }

  const finalJoinedRaw = best.rawParagraphs.join("\n\n");
  if (!finalJoinedRaw || isLikelyOcrGibberish(finalJoinedRaw)) {
    return {
      paragraphs: [],
      detectedPrimaryLanguage: languageHint || "mixed",
      notes:
        "This decorative or heavily watermarked page had no cleanly readable text offline.",
    };
  }

  const effectiveHint: LanguageCode =
    best.bundle === "ara+eng"
      ? "ar"
      : best.bundle === "urd+eng"
        ? languageHint === "mixed" || !languageHint
          ? "mixed"
          : "ur"
        : languageHint || "mixed";

  const paragraphs = best.rawParagraphs.map((p) => ({
    text: applyLearnedOcrCorrections(p).text,
    language: detectLanguage(p, effectiveHint),
  }));
  const joined = paragraphs.map((p) => p.text).join("\n\n");
  return {
    paragraphs,
    detectedPrimaryLanguage: joined
      ? detectLanguage(joined, effectiveHint)
      : effectiveHint,
    notes: "Scanned cleanly with On-Device Urdu/Arabic/English OCR.",
  };
}

export async function callGeminiOcr(
  imageDataUrl: string,
  pageHint?: string,
  speedMode: "fast" | "accurate" = "fast",
  languageHint?: LanguageCode
): Promise<OcrApiResponse> {
  if (isStrictLocalPrivacyEnabled()) {
    throw new Error(
      "Local-Only Privacy Mode is enabled. Disable Strict Local Privacy in Compliance & Privacy settings to scan images with Cloud Vision OCR."
    );
  }

  const mimeMatch = imageDataUrl.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,/);
  const mimeType = mimeMatch ? mimeMatch[1] : "image/jpeg";

  let resp: { ok: boolean; status: number; data: Record<string, unknown> };
  try {
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      return await runOnDeviceTesseractOcr(imageDataUrl, languageHint);
    }

    if (isNativeCapacitorApp()) {
      const serverProbe = await probeBuiltinCloudServer();
      if (!serverProbe.connected) {
        return await runOnDeviceTesseractOcr(imageDataUrl, languageHint);
      }
    }

    resp = await fetchJsonWithTimeout(
      "/api/ocr",
      {
        imageBase64: imageDataUrl,
        mimeType,
        pageHint,
        speedMode,
        focusMode: speedMode === "accurate" ? "nastaliq_strict" : "standard",
      },
      speedMode === "accurate" ? 55000 : 25000
    );
  } catch (err) {
    if (err instanceof ApiHtmlFallbackError) {
      return await runOnDeviceTesseractOcr(imageDataUrl, languageHint);
    }
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      return await runOnDeviceTesseractOcr(imageDataUrl, languageHint);
    }
    throw err;
  }

  const { ok, status, data } = resp;

  if (!ok) {
    const err = new Error(
      (typeof data?.error === "string" && data.error) ||
        `OCR failed with status ${status}`
    ) as Error & { status?: number; code?: string };
    err.status = status;
    err.code = typeof data?.code === "string" ? data.code : undefined;
    throw err;
  }
  const typed = data as unknown as OcrApiResponse;
  typed.paragraphs = (typed.paragraphs || []).map((p) => ({
    ...p,
    text: applyLearnedOcrCorrections(p.text).text,
  }));
  return typed;
}

export async function callGeminiOcrBatch(
  pages: Array<{ pageNumber: number; imageDataUrl: string }>,
  speedMode: "fast" | "accurate" = "fast"
): Promise<BatchOcrApiResponse> {
  if (isStrictLocalPrivacyEnabled()) {
    throw new Error(
      "Local-Only Privacy Mode is enabled. Disable Strict Local Privacy in Compliance & Privacy settings to run Cloud Vision OCR."
    );
  }

  if (typeof navigator !== "undefined" && !navigator.onLine) {
    throw new Error(
      "You are offline. Scanned page OCR requires internet once; previously extracted pages and digital PDFs work offline."
    );
  }

  if (isNativeCapacitorApp()) {
    const serverProbe = await probeBuiltinCloudServer();
    if (!serverProbe.connected) {
      throw new ApiHtmlFallbackError("Standalone offline mode active.", 200);
    }
  }

  const payloadPages = pages.map((p) => {
    const mimeMatch = p.imageDataUrl.match(
      /^data:(image\/[a-zA-Z0-9+.-]+);base64,/
    );
    return {
      pageNumber: p.pageNumber,
      imageBase64: p.imageDataUrl,
      mimeType: mimeMatch ? mimeMatch[1] : "image/jpeg",
    };
  });

  const { ok, status, data } = await fetchJsonWithTimeout(
    "/api/ocr-batch",
    {
      pages: payloadPages,
      speedMode,
    },
    speedMode === "accurate" ? 55000 : 28000
  );

  if (!ok) {
    const err = new Error(
      (typeof data?.error === "string" && data.error) ||
        `Batch OCR failed with status ${status}`
    ) as Error & { status?: number; code?: string };
    err.status = status;
    err.code = typeof data?.code === "string" ? data.code : undefined;
    throw err;
  }
  const typed = data as unknown as BatchOcrApiResponse;
  typed.results = (typed.results || []).map((r) => ({
    ...r,
    paragraphs: (r.paragraphs || []).map((p) => ({
      ...p,
      text: applyLearnedOcrCorrections(p.text).text,
    })),
  }));
  return typed;
}

export async function rescanPageWithGemini(
  imageDataUrl: string,
  pageNumber: number,
  languageHint?: LanguageCode
): Promise<{ text: string; notes?: string; language: LanguageCode }> {
  const result = await callGeminiOcr(
    imageDataUrl,
    `Page ${pageNumber} strict re-scan`,
    "accurate",
    languageHint
  );
  const text = result.paragraphs.map((p) => p.text).join("\n\n");
  return {
    text,
    notes: result.notes,
    language: result.detectedPrimaryLanguage,
  };
}

/**
 * Normalizes page luminance for OCR:
 * - Automatically detects dark-background / light-ink pages (e.g. white Nastaliq
 *   on dark green covers) and inverts them so OCR always sees dark ink on white.
 * - When `suppressWatermarks` is enabled (for On-Device Tesseract), strips faint
 *   patterned wallpapers and watermarks to pure white while sharpening dark ink.
 */
function enhanceCanvasForOcr(
  canvas: HTMLCanvasElement,
  options: { suppressWatermarks?: boolean } = {}
): void {
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return;
  const { width, height } = canvas;
  const imgData = ctx.getImageData(0, 0, width, height);
  const d = imgData.data;
  const pixelCount = Math.floor(d.length / 4);
  if (pixelCount === 0) return;

  const hist = new Uint32Array(256);
  for (let i = 0; i < d.length; i += 4) {
    const lum = Math.min(
      255,
      Math.max(0, Math.round(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]))
    );
    hist[lum]++;
  }

  // Find median luminance to detect dark-background pages (white text on green/black)
  let cumulative = 0;
  let medianLum = 128;
  const halfPixels = pixelCount >> 1;
  for (let b = 0; b < 256; b++) {
    cumulative += hist[b];
    if (cumulative >= halfPixels) {
      medianLum = b;
      break;
    }
  }
  const shouldInvert = medianLum < 120;

  // Determine 2% (dark ink) and 90% (paper background) bounds after optional inversion
  const lowTarget = Math.max(1, Math.floor(pixelCount * 0.02));
  const highTarget = Math.max(lowTarget + 1, Math.floor(pixelCount * 0.9));
  let cumLow = 0;
  let lowBound = 0;
  let highBound = 255;

  if (!shouldInvert) {
    for (let b = 0; b < 256; b++) {
      cumLow += hist[b];
      if (lowBound === 0 && cumLow >= lowTarget) lowBound = b;
      if (cumLow >= highTarget) {
        highBound = b;
        break;
      }
    }
  } else {
    for (let b = 255; b >= 0; b--) {
      cumLow += hist[b];
      const inv = 255 - b;
      if (lowBound === 0 && cumLow >= lowTarget) lowBound = inv;
      if (cumLow >= highTarget) {
        highBound = inv;
        break;
      }
    }
  }

  const span = Math.max(24, highBound - lowBound);
  const suppressWatermarks = Boolean(options.suppressWatermarks);
  const contrast = suppressWatermarks ? 1.65 : 1.38;

  for (let i = 0; i < d.length; i += 4) {
    let lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    if (shouldInvert) lum = 255 - lum;
    const stretched = ((lum - lowBound) / span) * 255;
    let adj = (stretched - 128) * contrast + 128;

    // For Tesseract on light pages, softly drop faint background tiles/watermarks to pure white
    if (suppressWatermarks && !shouldInvert && stretched >= 176) {
      adj = 255;
    } else if (suppressWatermarks && stretched <= 95) {
      adj = Math.min(adj, stretched * 0.72);
    }

    if (adj < 0) adj = 0;
    else if (adj > 255) adj = 255;
    d[i] = adj;
    d[i + 1] = adj;
    d[i + 2] = adj;
  }
  ctx.putImageData(imgData, 0, 0);
}

function resizeImageDataUrl(
  file: File,
  maxDim = 1500
): Promise<{ originalDataUrl: string; ocrDataUrl: string }> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(
        new Error(
          "Could not decode this image format. Please select a JPG, PNG, or WebP photo."
        )
      );
    };
    img.onload = () => {
      try {
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        try {
          const ctx = canvas.getContext("2d");
          if (!ctx) {
            reject(new Error("Canvas not available."));
            return;
          }
          ctx.fillStyle = "#FFFFFF";
          ctx.fillRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, h);
          const originalDataUrl = canvas.toDataURL("image/jpeg", 0.86);
          resolve({ originalDataUrl, ocrDataUrl: originalDataUrl });
        } finally {
          canvas.width = 0;
          canvas.height = 0;
        }
      } finally {
        URL.revokeObjectURL(objectUrl);
      }
    };
    img.src = objectUrl;
  });
}

const URL_OR_DOMAIN_RE =
  /(?:https?:\/\/|www\.)\S+|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|org|net|pk|in|edu|gov|info|io|co\.uk|org\.pk|me)\b/gi;

export function stripWatermarksAndUrls(text: string): string {
  return text
    .replace(URL_OR_DOMAIN_RE, " ")
    .replace(/[\d\u0660-\u0669\u06F0-\u06F9]+/g, " ")
    .replace(/[^\p{L}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function hasUrlOrDomain(text: string): boolean {
  URL_OR_DOMAIN_RE.lastIndex = 0;
  return URL_OR_DOMAIN_RE.test(text);
}

export function isSparseOrWatermarkText(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length < 30) return true;
  const replacementCount = (trimmed.match(/[\uFFFD\uE000-\uF8FF]/g) || []).length;
  if (replacementCount / trimmed.length > 0.08) return true;
  const readableLetters = (trimmed.match(/[\p{L}]/gu) || []).length;
  if (readableLetters < 15) return true;

  // Scanned Islamic/Urdu PDFs (e.g. KitaboSunnat.com) frequently embed only a
  // website URL, page number, or short header stamp as a text layer over a scanned image.
  const bodyOnly = stripWatermarksAndUrls(trimmed);
  const bodyLetters = (bodyOnly.match(/[\p{L}]/gu) || []).length;
  const bodyWords = bodyOnly
    ? bodyOnly.split(/\s+/).filter((w) => w.length >= 2).length
    : 0;
  if (bodyLetters < 50 || bodyWords < 10) return true;

  return false;
}

export async function pageHasEmbeddedImage(
  page: pdfjsLib.PDFPageProxy
): Promise<boolean> {
  try {
    const opList = await page.getOperatorList();
    const imageOps = new Set<number>([
      pdfjsLib.OPS.paintImageXObject,
      pdfjsLib.OPS.paintInlineImageXObject,
      pdfjsLib.OPS.paintImageMaskXObject,
      pdfjsLib.OPS.paintImageXObjectRepeat,
      pdfjsLib.OPS.paintImageMaskXObjectRepeat,
      pdfjsLib.OPS.paintFormXObjectBegin,
    ]);
    return opList.fnArray.some((fn) => imageOps.has(fn));
  } catch {
    return false;
  }
}

async function pageNeedsOcr(
  page: pdfjsLib.PDFPageProxy,
  extractedText: string
): Promise<boolean> {
  if (isSparseOrWatermarkText(extractedText)) return true;

  const bodyOnly = stripWatermarksAndUrls(extractedText);
  const bodyLetters = (bodyOnly.match(/[\p{L}]/gu) || []).length;
  const bodyWords = bodyOnly
    ? bodyOnly.split(/\s+/).filter((w) => w.length >= 2).length
    : 0;

  // If the embedded text layer is still relatively short (e.g. website address + header/footer)
  // and the page renders an embedded raster/form image, treat it as a scanned page for OCR.
  if (bodyLetters < 260 || bodyWords < 45) {
    if (await pageHasEmbeddedImage(page)) {
      return true;
    }
  }

  return false;
}

export function findRepeatingWatermarkPageNumbers(
  pages: Array<{ pageNumber: number; text: string; isScanned?: boolean }>
): Set<number> {
  const counts = new Map<string, number[]>();
  for (const p of pages) {
    if (p.isScanned || !p.text) continue;
    const trimmed = p.text.trim();
    if (trimmed.length === 0 || trimmed.length > 450) continue;
    const sig = trimmed
      .replace(/[\d\u0660-\u0669\u06F0-\u06F9]+/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
    if (!sig) continue;
    const list = counts.get(sig) || [];
    list.push(p.pageNumber);
    counts.set(sig, list);
  }

  const flagged = new Set<number>();
  for (const pageNums of counts.values()) {
    if (pageNums.length >= 3) {
      for (const n of pageNums) flagged.add(n);
    }
  }
  return flagged;
}

interface TextItemLike {
  str: string;
  transform: number[];
}

function reconstructPdfPageLines(items: TextItemLike[]): string {
  if (!items || items.length === 0) return "";
  const lines: Array<{ y: number; items: Array<{ x: number; str: string }> }> = [];

  for (const item of items) {
    if (!item.str) continue;
    const x = item.transform?.[4] ?? 0;
    const y = item.transform?.[5] ?? 0;
    let targetLine = lines.find((l) => Math.abs(l.y - y) < 4.5);
    if (!targetLine) {
      targetLine = { y, items: [] };
      lines.push(targetLine);
    }
    targetLine.items.push({ x, str: item.str });
  }

  lines.sort((a, b) => b.y - a.y);

  const lineStrings = lines.map((line) =>
    line.items
      .map((i) => i.str)
      .join(" ")
      .replace(/\s+/g, " ")
      .trim()
  );

  const paragraphs: string[] = [];
  let currentPara: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const text = lineStrings[i];
    if (!text) continue;
    if (i > 0) {
      const gap = Math.abs(lines[i - 1].y - lines[i].y);
      if (gap > 22 && currentPara.length > 0) {
        paragraphs.push(currentPara.join(" "));
        currentPara = [];
      }
    }
    currentPara.push(text);
  }
  if (currentPara.length > 0) {
    paragraphs.push(currentPara.join(" "));
  }

  return paragraphs.join("\n\n");
}

export async function renderPdfPageToDataUrl(
  page: pdfjsLib.PDFPageProxy,
  maxWidth = 1780
): Promise<string> {
  const baseViewport = page.getViewport({ scale: 1.0 });
  const targetScale = Math.min(2.1, Math.max(1.25, maxWidth / baseViewport.width));
  const viewport = page.getViewport({ scale: targetScale });

  const canvas = document.createElement("canvas");
  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    canvas.width = 0;
    canvas.height = 0;
    throw new Error("Canvas 2D context unavailable.");
  }
  try {
    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    await page.render({
      canvasContext: ctx,
      viewport,
      canvas,
      background: "#FFFFFF",
    }).promise;

    return canvas.toDataURL("image/jpeg", 0.82);
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

async function sniffFileHeader(file: File): Promise<{
  isPdf: boolean;
  isZipDocx: boolean;
  isImage: boolean;
}> {
  try {
    const header = new Uint8Array(await file.slice(0, 16).arrayBuffer());
    const isPdf =
      header.length >= 4 &&
      header[0] === 0x25 && // %
      header[1] === 0x50 && // P
      header[2] === 0x44 && // D
      header[3] === 0x46; // F
    const isZipDocx =
      header.length >= 4 &&
      header[0] === 0x50 &&
      header[1] === 0x4b &&
      (header[2] === 0x03 || header[2] === 0x05) &&
      (header[3] === 0x04 || header[3] === 0x06);
    const isPng =
      header.length >= 4 &&
      header[0] === 0x89 &&
      header[1] === 0x50 &&
      header[2] === 0x4e &&
      header[3] === 0x47;
    const isJpeg =
      header.length >= 3 &&
      header[0] === 0xff &&
      header[1] === 0xd8 &&
      header[2] === 0xff;
    const isWebp =
      header.length >= 12 &&
      header[0] === 0x52 &&
      header[1] === 0x49 &&
      header[2] === 0x46 &&
      header[3] === 0x46 &&
      header[8] === 0x57 &&
      header[9] === 0x45 &&
      header[10] === 0x42 &&
      header[11] === 0x50;
    return { isPdf, isZipDocx, isImage: isPng || isJpeg || isWebp };
  } catch {
    return { isPdf: false, isZipDocx: false, isImage: false };
  }
}

export async function extractBookFromFile(
  file: File,
  onProgress?: (progress: ExtractionProgress) => void,
  speedMode: "fast" | "accurate" = "fast"
): Promise<Book> {
  if (!file || file.size === 0) {
    throw new Error("The selected file is empty or unreadable on this device.");
  }

  const ext = file.name.split(".").pop()?.toLowerCase() || "";
  const baseTitle =
    file.name
      .replace(/\.[^.]+$/, "")
      .replace(/[_-]+/g, " ")
      .trim() || "Untitled Document";
  const now = Date.now();
  const bookId = `book-${now}-${Math.random().toString(36).slice(2, 7)}`;
  const pages: BookPage[] = [];
  let sourceType: BookSourceType = "text";
  let hasStoredPdfBlob = false;

  const sniff = await sniffFileHeader(file);
  const isPdfFile =
    sniff.isPdf || ext === "pdf" || file.type === "application/pdf";
  const isDocxFile =
    ext === "docx" ||
    file.type ===
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ||
    (sniff.isZipDocx && !file.type.startsWith("image/"));
  const isImageFile =
    file.type.startsWith("image/") ||
    ["png", "jpg", "jpeg", "webp", "bmp", "gif", "heic", "heif"].includes(ext) ||
    sniff.isImage;

  if (isPdfFile) {
    sourceType = "pdf";
    onProgress?.({
      stage: "Indexing PDF",
      currentPage: 0,
      totalPages: 1,
      detail: "Loading PDF structure...",
    });

    const managedPdf = await openPdfFromBlob(file);
    let totalPages = 0;
    let coverDataUrl: string | undefined;

    try {
      const { pdf } = managedPdf;
      totalPages = pdf.numPages;

      // Scan sequentially in small mobile-safe batches and immediately call page.cleanup()
      // so decoded streams, operator lists, and fonts never pile up in RAM on 400+ page PDFs.
      const SCAN_BATCH = 4;
      for (let start = 1; start <= totalPages; start += SCAN_BATCH) {
        const end = Math.min(totalPages, start + SCAN_BATCH - 1);
        onProgress?.({
          stage: "Scanning PDF Pages",
          currentPage: end,
          totalPages,
          detail: `Checking pages ${start}–${end} of ${totalPages}...`,
        });

        for (let pNum = start; pNum <= end; pNum++) {
          const page = await pdf.getPage(pNum);
          try {
            const textContent = await page.getTextContent();
            const extractedText = reconstructPdfPageLines(
              textContent.items as TextItemLike[]
            );
            const needsOcr = await pageNeedsOcr(page, extractedText);
            pages.push({
              pageNumber: pNum,
              text: needsOcr ? "" : extractedText,
              isScanned: needsOcr,
              ocrStatus: (needsOcr ? "pending" : "done") as BookPage["ocrStatus"],
            });
          } finally {
            page.cleanup();
          }
        }

        // Yield between batches so GC can reclaim page buffers and Android UI stays responsive
        await new Promise((r) => setTimeout(r, 0));
      }

      // Catch any repeating watermark/header text stamped identically across 3+ scanned pages
      const watermarkPages = findRepeatingWatermarkPageNumbers(pages);
      if (watermarkPages.size > 0) {
        for (let i = 0; i < pages.length; i++) {
          if (watermarkPages.has(pages[i].pageNumber)) {
            pages[i] = {
              ...pages[i],
              text: "",
              isScanned: true,
              ocrStatus: "pending",
            };
          }
        }
      }

      // Generate lightweight cover thumbnail from Page 1 for Library cards
      try {
        const firstPage = await pdf.getPage(1);
        const thumbCanvas = document.createElement("canvas");
        try {
          const vp = firstPage.getViewport({ scale: 0.42 });
          thumbCanvas.width = Math.max(1, Math.round(vp.width));
          thumbCanvas.height = Math.max(1, Math.round(vp.height));
          const tCtx = thumbCanvas.getContext("2d", { alpha: false });
          if (tCtx) {
            tCtx.fillStyle = "#FFFFFF";
            tCtx.fillRect(0, 0, thumbCanvas.width, thumbCanvas.height);
            await firstPage.render({
              canvasContext: tCtx,
              viewport: vp,
              canvas: thumbCanvas,
              background: "#FFFFFF",
            }).promise;
            coverDataUrl = thumbCanvas.toDataURL("image/jpeg", 0.7);
          }
        } finally {
          thumbCanvas.width = 0;
          thumbCanvas.height = 0;
          firstPage.cleanup();
        }
      } catch {
        // Optional thumbnail
      }
    } finally {
      // Terminate PDF.js worker and release Blob URL BEFORE persisting to IndexedDB
      await managedPdf.destroy();
    }

    onProgress?.({
      stage: "Saving Book",
      currentPage: totalPages,
      totalPages: Math.max(1, totalPages),
      detail: "Saving book to your library...",
    });

    // Store the original File directly (zero extra Blob/Uint8Array copies)
    try {
      await saveBookFileBlob(bookId, file);
      hasStoredPdfBlob = true;
    } catch {
      hasStoredPdfBlob = false;
    }

    const previewText = pages
      .filter((p) => p.text)
      .slice(0, 5)
      .map((p) => p.text)
      .join("\n\n");
    const hasScannedPages = pages.some((p) => p.isScanned);
    const primaryLanguage: LanguageCode = previewText.trim()
      ? detectLanguage(previewText, hasScannedPages ? "mixed" : undefined)
      : hasScannedPages
        ? "mixed"
        : "en";

    return {
      id: bookId,
      title: baseTitle,
      sourceType,
      primaryLanguage,
      createdAt: now,
      updatedAt: now,
      pages,
      rawText: previewText.slice(0, 1200),
      hasStoredPdfBlob,
      coverDataUrl,
      lastRead: {
        pageIndex: 0,
        sentenceIndex: 0,
        wordIndexInSentence: 0,
        progressPct: 0,
        updatedAt: now,
      },
    };
  } else if (isDocxFile) {
    sourceType = "docx";
    onProgress?.({
      stage: "Reading Word Document",
      currentPage: 1,
      totalPages: 1,
      detail: "Extracting paragraphs from DOCX...",
    });
    const buffer = await file.arrayBuffer();
    const result = await mammoth.extractRawText({ arrayBuffer: buffer });
    const text = result.value
      .replace(/\r\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    pages.push({
      pageNumber: 1,
      text: text || "[Empty document]",
      isScanned: false,
      ocrStatus: "done",
    });
  } else if (isImageFile) {
    sourceType = "image";
    onProgress?.({
      stage: "Scanning Book Page",
      currentPage: 1,
      totalPages: 1,
      detail: "Reading photo text (Urdu Nastaliq, Arabic & English)...",
    });

    const { originalDataUrl, ocrDataUrl } = await resizeImageDataUrl(file, 1500);
    try {
      const ocr = await callGeminiOcr(ocrDataUrl, file.name, speedMode);
      const ocrText = ocr.paragraphs.map((p) => p.text).join("\n\n");
      pages.push({
        pageNumber: 1,
        text: ocrText || "[No readable text detected in this photo]",
        isScanned: true,
        ocrStatus: "done",
        imageDataUrl: originalDataUrl,
        ocrNotes: ocr.notes,
      });
    } catch (err) {
      const note =
        err instanceof Error
          ? err.message
          : "Photo OCR could not complete right now. Tap Edit / OCR -> Strict Re-scan to retry.";
      pages.push({
        pageNumber: 1,
        text: "",
        isScanned: true,
        ocrStatus: "error",
        imageDataUrl: originalDataUrl,
        ocrNotes: note,
      });
    }
  } else {
    sourceType = "text";
    onProgress?.({
      stage: "Reading Text File",
      currentPage: 1,
      totalPages: 1,
      detail: "Loading text...",
    });
    const raw = await file.text();
    pages.push({
      pageNumber: 1,
      text: raw.trim(),
      isScanned: false,
      ocrStatus: "done",
    });
  }

  const previewText = pages
    .filter((p) => p.text)
    .slice(0, 5)
    .map((p) => p.text)
    .join("\n\n");
  const primaryLanguage: LanguageCode = previewText.trim()
    ? detectLanguage(previewText)
    : sourceType === "image"
      ? "mixed"
      : "en";

  return {
    id: bookId,
    title: baseTitle,
    sourceType,
    primaryLanguage,
    createdAt: now,
    updatedAt: now,
    pages,
    rawText: previewText.slice(0, 1200),
    hasStoredPdfBlob,
    coverDataUrl: pages[0]?.imageDataUrl,
    lastRead: {
      pageIndex: 0,
      sentenceIndex: 0,
      wordIndexInSentence: 0,
      progressPct: 0,
      updatedAt: now,
    },
  };
}

export function createBookFromText(title: string, text: string): Book {
  const now = Date.now();
  const cleanText = text.trim();
  const primaryLanguage = detectLanguage(cleanText);
  return {
    id: `book-${now}-${Math.random().toString(36).slice(2, 7)}`,
    title: title.trim() || "Untitled Note",
    sourceType: "text",
    primaryLanguage,
    createdAt: now,
    updatedAt: now,
    pages: [
      { pageNumber: 1, text: cleanText, isScanned: false, ocrStatus: "done" },
    ],
    rawText: cleanText,
    lastRead: {
      pageIndex: 0,
      sentenceIndex: 0,
      wordIndexInSentence: 0,
      progressPct: 0,
      updatedAt: now,
    },
  };
}
