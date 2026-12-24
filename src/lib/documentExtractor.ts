import JSZip from "jszip";
import mammoth from "mammoth";
import {
  pdfjsLib,
  openPdfFromBlob,
  openPdfFromExternalUri,
  openPdfFromFolder,
  openPdfForBook,
  withTimeout,
  PDF_PAGE_OP_TIMEOUT_MS,
} from "./pdfConfig";
import {
  preprocessRgbaForOcr,
  type PreprocessOcrOptions,
  type PreprocessOcrResult,
} from "./ocrPreprocess.worker";
import type {
  Book,
  BookPage,
  BookSourceType,
  LanguageCode,
  OcrAttemptDiagnostic,
  OcrDiagnostics,
  OcrEngineId,
  OcrFlaggedItem,
  OcrLanguageOverride,
} from "../types/book";
import {
  applySafeEnglishOcrPostCorrections,
  applySafeRtlOcrPostCorrections,
  cleanPdfExtractedText,
  decodeTextFileBytes,
  detectLanguage,
  hasUrlOrDomain,
  inspectPdfTextLayerCorruption,
  isLikelyOcrGibberish,
  isSparseOrWatermarkText,
  joinBrokenLines,
  normalizeArabicPresentationForms,
  normalizeArabicUrduVariants,
  parseTxtToStructuredPages,
  repairReversedRtlLine,
  sanitizeRtlOcrText,
  sanitizeRtlOcrTextWithReport,
  stripRepeatingHeadersFooters,
  stripWatermarksAndUrls,
} from "./textProcessor";
import { putPersistedPageImageDataUrl } from "./pageImageCache";
import { applyLearnedOcrCorrections } from "./adaptiveLearning";
import {
  checkExternalUriStatusNative,
  computeContentHash,
  computeUriFingerprintNative,
  fetchBookStreamArrayBuffer,
  readExternalUriBlobNative,
  registerBookUriNative,
  syncFullBookToFolder,
  writeCoverToCache,
} from "./folderStorage";
import {
  analyzeImagePixelsForOcr,
  type ImageScriptAnalysis,
} from "./ocrImageAnalyzer";
import {
  checkServerOcrAvailable,
  isOfflineOnlyRuntime,
  requestServerLineOcr,
} from "./apiClient";
import { isStrictLocalPrivacyEnabled } from "./storage";
import {
  evaluateOcrCoverage,
  partitionWatermarkAndUrlLines,
  scoreOcrQuality,
  type OcrQualityBreakdown,
} from "./ocrQualityGate";
import {
  analyzeFontMetricsFromBlocks,
  cleanTesseractOcrText,
  extractParagraphBlocksFromPage,
  extractWordBoxesFromBlocks,
  isArabicPreferredBundle,
  isPureRtlBundle,
  isUrduPreferredBundle,
  mapProcessedBboxToNormalizedPage,
  PURE_ARABIC_GLYPH_RE,
  reconcileTwoPassParagraphs,
  scoreTesseractCandidate,
  scoreWordLanguageAlignment,
  spliceRegionBlocksIntoCandidate,
  STRICT_URDU_GLYPH_RE,
  type BboxCoordTransform,
  type FontMetricProfile,
  type OcrLineBlock,
  type OcrParagraphBlock,
  type OcrPassMetrics,
  type OcrWordBox,
  type TesseractLangBundle,
  type TwoPassCandidate,
} from "./ocrReconciler";

export {
  analyzeFontMetricsFromBlocks,
  mapProcessedBboxToNormalizedPage,
  reconcileTwoPassParagraphs,
  scoreWordLanguageAlignment,
  type FontMetricProfile,
  type OcrLineBlock,
  type OcrParagraphBlock,
  type OcrPassMetrics,
  type OcrWordBox,
  type TwoPassCandidate,
};

export {
  cleanPdfExtractedText,
  hasUrlOrDomain,
  isLikelyOcrGibberish,
  isSparseOrWatermarkText,
  stripWatermarksAndUrls,
};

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
  ocrStatus?: BookPage["ocrStatus"];
  confidence?: number;
  engine?: string;
  diagnostics?: OcrDiagnostics;
  wordBoxes?: BookPage["ocrWordBoxes"];
}



export class OcrAbortedError extends Error {
  constructor(message = "OCR job preempted") {
    super(message);
    this.name = "OcrAbortedError";
  }
}

export function getOcrWorkerPoolSize(): number {
  if (typeof navigator === "undefined") return 1;
  const nav = navigator as Navigator & { deviceMemory?: number };
  const cores = typeof nav.hardwareConcurrency === "number" ? nav.hardwareConcurrency : 4;
  const mem = typeof nav.deviceMemory === "number" ? nav.deviceMemory : 4;
  return mem >= 4 && cores >= 4 ? 2 : 1;
}

interface PooledTesseractWorker {
  id: string;
  bundle: TesseractLangBundle;
  worker: import("tesseract.js").Worker;
  busyJobId: string | null;
  lastUsedAt: number;
}

const workerPool: PooledTesseractWorker[] = [];
const activeOcrJobs = new Map<
  string,
  { abort: () => void; slot?: PooledTesseractWorker }
>();

export function abortOcrJob(jobId: string): boolean {
  const entry = activeOcrJobs.get(jobId);
  if (!entry) return false;
  activeOcrJobs.delete(jobId);
  try {
    entry.abort();
  } catch {
    // Preemption abort callback must never throw synchronously to callers (e.g. prioritizePage)
  }
  if (entry.slot) {
    const slot = entry.slot;
    const idx = workerPool.indexOf(slot);
    if (idx !== -1) workerPool.splice(idx, 1);
    void slot.worker.terminate().catch(() => {});
  }
  return true;
}

export async function terminateOnDeviceOcrWorkers(): Promise<void> {
  for (const jobId of Array.from(activeOcrJobs.keys())) {
    abortOcrJob(jobId);
  }
  const slots = workerPool.splice(0, workerPool.length);
  for (const slot of slots) {
    try {
      await slot.worker.terminate();
    } catch {
      // Ignore cleanup errors
    }
  }
}

function resolveTesseractLangBundle(
  languageHint?: LanguageCode | OcrLanguageOverride
): TesseractLangBundle {
  if (languageHint === "ar") return "ara";
  if (languageHint === "en") return "eng";
  if (languageHint === "mixed") return "urd+eng";
  return "urd";
}

async function createTesseractWorkerInstance(langBundle: TesseractLangBundle) {
  const { createWorker, OEM } = await import("tesseract.js");
  const baseUrl =
    typeof window !== "undefined" && window.location?.origin
      ? window.location.origin
      : "";
  return await createWorker(langBundle, OEM.LSTM_ONLY, {
    workerPath: `${baseUrl}/tesseract/worker.min.js`,
    corePath: `${baseUrl}/tesseract/tesseract-core-lstm.wasm.js`,
    langPath: `${baseUrl}/tessdata`,
    workerBlobURL: false,
    gzip: false,
    cacheMethod: "write",
  });
}

/**
 * Resolves an idle offline Tesseract worker slot matching `langBundle` using bundled
 * APK/PWA assets strictly. Zero remote CDN requests are ever made at runtime.
 */
async function acquireOnDeviceTesseractWorker(
  langBundle: TesseractLangBundle,
  jobId?: string,
  shouldAbort?: () => boolean
): Promise<{
  slot: PooledTesseractWorker;
  release: () => void;
}> {
  if (shouldAbort?.()) {
    throw new OcrAbortedError("OCR job preempted");
  }
  const maxPool = Math.max(2, getOcrWorkerPoolSize() + 1);
  // 1. Prefer idle slot already initialized for this bundle
  let slot = workerPool.find((w) => !w.busyJobId && w.bundle === langBundle);

  if (!slot) {
    // 2. Evict oldest idle slot if pool reached maxPool
    if (workerPool.length >= maxPool) {
      const idleSlots = workerPool
        .filter((w) => !w.busyJobId)
        .sort((a, b) => a.lastUsedAt - b.lastUsedAt);
      if (idleSlots.length > 0) {
        const victim = idleSlots[0];
        const idx = workerPool.indexOf(victim);
        if (idx !== -1) workerPool.splice(idx, 1);
        await victim.worker.terminate().catch(() => {});
      }
    }
    if (shouldAbort?.()) {
      throw new OcrAbortedError("OCR job preempted");
    }
    const worker = await createTesseractWorkerInstance(langBundle);
    if (shouldAbort?.()) {
      void worker.terminate().catch(() => {});
      throw new OcrAbortedError("OCR job preempted");
    }
    slot = {
      id: `tw-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      bundle: langBundle,
      worker,
      busyJobId: null,
      lastUsedAt: Date.now(),
    };
    workerPool.push(slot);
  }

  slot.busyJobId = jobId || "single";
  slot.lastUsedAt = Date.now();
  if (jobId) {
    const rec = activeOcrJobs.get(jobId);
    if (rec) rec.slot = slot;
  }

  return {
    slot,
    release: () => {
      if (slot) {
        slot.busyJobId = null;
        slot.lastUsedAt = Date.now();
      }
    },
  };
}

let sharedPreprocessWorker: Worker | null = null;
let preprocessSeq = 1;

async function runPreprocessInWorker(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  options: PreprocessOcrOptions
): Promise<PreprocessOcrResult> {
  if (typeof Worker === "undefined") {
    return preprocessRgbaForOcr(rgba, width, height, options);
  }
  try {
    if (!sharedPreprocessWorker) {
      const workerMod = await import("./ocrPreprocess.worker?worker");
      const WorkerCtor = workerMod.default;
      sharedPreprocessWorker = new WorkerCtor();
    }
    const worker = sharedPreprocessWorker;
    const reqId = preprocessSeq++;
    const copyBuf = rgba.buffer.slice(
      rgba.byteOffset,
      rgba.byteOffset + rgba.byteLength
    ) as ArrayBuffer;

    return await withTimeout(
      new Promise<PreprocessOcrResult>((resolve, reject) => {
        const onMsg = (ev: MessageEvent) => {
          const d = ev.data;
          if (!d || d.id !== reqId) return;
          cleanup();
          if (d.ok) {
            resolve({
              rgba: new Uint8ClampedArray(d.buffer),
              width: d.width,
              height: d.height,
              analysis: d.analysis,
              skewDeg: d.skewDeg,
              croppedMarginPx: d.croppedMarginPx,
              originOffsetPx: d.originOffsetPx || { x: d.croppedMarginPx?.left || 0, y: d.croppedMarginPx?.top || 0 },
              uncroppedSize: d.uncroppedSize || { width, height },
            });
          } else {
            reject(new Error(d.error || "Preprocess worker failed"));
          }
        };
        const onErr = (err: ErrorEvent) => {
          cleanup();
          reject(new Error(err.message || "Preprocess worker error"));
        };
        const cleanup = () => {
          worker.removeEventListener("message", onMsg);
          worker.removeEventListener("error", onErr);
        };
        worker.addEventListener("message", onMsg);
        worker.addEventListener("error", onErr);
        worker.postMessage(
          { id: reqId, buffer: copyBuf, width, height, options },
          [copyBuf]
        );
      }),
      15_000,
      "OCR image preprocess"
    );
  } catch {
    // Graceful direct fallback if worker terminates or is blocked
    sharedPreprocessWorker = null;
    return preprocessRgbaForOcr(rgba, width, height, options);
  }
}

async function preprocessDataUrlForTesseract(
  imageDataUrl: string,
  metricProfile: FontMetricProfile = "nastaliq",
  skipWatermarks = false,
  enhanceMode: "soft_contrast" | "adaptive_binary" = "soft_contrast"
): Promise<{
  dataUrl: string;
  width: number;
  height: number;
  coordTransform: BboxCoordTransform;
  analysis: ImageScriptAnalysis;
}> {
  const emptyAnalysis: ImageScriptAnalysis = {
    detectedImageScript: "unknown",
    arabicScriptScore: 0,
    latinScriptScore: 0,
    dotComponentShare: 0,
    wideLigatureShare: 0,
    narrowStemShare: 0,
    isDarkBackgroundInverted: false,
    maskedBands: [],
    lineBands: [],
    width: 1000,
    height: 1400,
  };
  const emptyTransform: BboxCoordTransform = {
    offsetX: 0,
    offsetY: 0,
    uncroppedW: 1000,
    uncroppedH: 1400,
    skewDeg: 0,
  };
  if (typeof document === "undefined") {
    return {
      dataUrl: imageDataUrl,
      width: 1000,
      height: 1400,
      coordTransform: emptyTransform,
      analysis: emptyAnalysis,
    };
  }
  return await new Promise((resolve) => {
    const img = new Image();
    img.onerror = () =>
      resolve({
        dataUrl: imageDataUrl,
        width: 1000,
        height: 1400,
        coordTransform: emptyTransform,
        analysis: emptyAnalysis,
      });
    img.onload = async () => {
      const canvas = document.createElement("canvas");
      try {
        const maxAxis = Math.max(img.width, img.height);
        // Upscale low-res scans cleanly without over-eroding thin Nastaliq connectors
        const targetMinAxis = metricProfile === "nastaliq" ? 2250 : 2100;
        const maxScale = metricProfile === "nastaliq" ? 3.35 : 3.2;
        const scale =
          maxAxis < targetMinAxis
            ? Math.min(maxScale, targetMinAxis / Math.max(1, maxAxis))
            : 1;
        const scaledW = Math.max(1, Math.round(img.width * scale));
        const scaledH = Math.max(1, Math.round(img.height * scale));
        canvas.width = scaledW;
        canvas.height = scaledH;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) {
          resolve({
            dataUrl: imageDataUrl,
            width: img.width || 1000,
            height: img.height || 1400,
            coordTransform: {
              offsetX: 0,
              offsetY: 0,
              uncroppedW: img.width || 1000,
              uncroppedH: img.height || 1400,
              skewDeg: 0,
            },
            analysis: emptyAnalysis,
          });
          return;
        }
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = "high";
        ctx.fillStyle = "#FFFFFF";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

        const rawImageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const processed = await runPreprocessInWorker(
          rawImageData.data,
          canvas.width,
          canvas.height,
          {
            metricProfile,
            skipWatermarks,
            binarize: enhanceMode === "adaptive_binary",
            enhanceMode,
            suppressBoxRules: true,
            deskew: true,
            cropMargins: true,
          }
        );

        canvas.width = processed.width;
        canvas.height = processed.height;
        const outCtx = canvas.getContext("2d", { willReadFrequently: true });
        if (outCtx) {
          const outImgData = new ImageData(
            new Uint8ClampedArray(processed.rgba),
            processed.width,
            processed.height
          );
          outCtx.putImageData(outImgData, 0, 0);
        }

        resolve({
          dataUrl: canvas.toDataURL("image/png"),
          width: processed.width,
          height: processed.height,
          coordTransform: {
            offsetX: processed.originOffsetPx.x,
            offsetY: processed.originOffsetPx.y,
            uncroppedW: processed.uncroppedSize.width || scaledW,
            uncroppedH: processed.uncroppedSize.height || scaledH,
            skewDeg: processed.skewDeg || 0,
          },
          analysis: processed.analysis,
        });
      } catch {
        resolve({
          dataUrl: imageDataUrl,
          width: img.width || 1000,
          height: img.height || 1400,
          coordTransform: {
            offsetX: 0,
            offsetY: 0,
            uncroppedW: img.width || 1000,
            uncroppedH: img.height || 1400,
            skewDeg: 0,
          },
          analysis: emptyAnalysis,
        });
      } finally {
        canvas.width = 0;
        canvas.height = 0;
      }
    };
    img.src = imageDataUrl;
  });
}

interface CroppedLineStrip {
  dataUrl: string;
  y0: number;
  y1: number;
  cropX0: number;
  cropW: number;
  stripScale: number;
  padX: number;
  padY: number;
  likelyFontStyle?: "nastaliq" | "naskh" | "unknown";
}

async function cropLineImagesFromDataUrl(
  preparedDataUrl: string,
  lineBands: Array<{
    y0: number;
    y1: number;
    x0?: number;
    x1?: number;
    likelyFontStyle?: "nastaliq" | "naskh" | "unknown";
  }>,
  imgWidth: number,
  imgHeight: number,
  allBands: Array<{
    y0: number;
    y1: number;
    x0?: number;
    x1?: number;
    likelyFontStyle?: "nastaliq" | "naskh" | "unknown";
  }> = lineBands
): Promise<CroppedLineStrip[]> {
  if (typeof document === "undefined" || lineBands.length === 0) return [];
  const sortedAll = [...allBands].sort((a, b) => a.y0 - b.y0);
  const maxSingleLineH = Math.max(260, Math.round(imgHeight * 0.14));
  return await new Promise((resolve) => {
    const img = new Image();
    img.onerror = () => resolve([]);
    img.onload = () => {
      const crops: CroppedLineStrip[] = [];
      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        resolve([]);
        return;
      }
      try {
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = "high";
        for (const band of lineBands.slice(0, 180)) {
          const bh = band.y1 - band.y0 + 1;
          if (bh > maxSingleLineH) continue;
          if (bh < 14 && (band.y0 < imgHeight * 0.035 || band.y1 > imgHeight * 0.965)) {
            continue;
          }
          // Clamp vertical padding to roughly half the clear whitespace gap above/below so adjacent Nastaliq lines never collide
          let prevEnd = -1;
          let nextStart = imgHeight;
          for (const other of sortedAll) {
            if (other.y1 < band.y0 && other.y1 > prevEnd) prevEnd = other.y1;
            if (other.y0 > band.y1 && other.y0 < nextStart) nextStart = other.y0;
          }
          const padTop = Math.max(6, Math.min(28, prevEnd >= 0 ? Math.floor((band.y0 - prevEnd) * 0.52) : 22));
          const padBot = Math.max(6, Math.min(28, nextStart < imgHeight ? Math.floor((nextStart - band.y1) * 0.52) : 22));
          const y0 = Math.max(0, band.y0 - padTop);
          const y1 = Math.min(imgHeight, band.y1 + padBot);
          const h = Math.max(12, y1 - y0);
          const hasTightX =
            typeof band.x0 === "number" &&
            typeof band.x1 === "number" &&
            band.x1 - band.x0 >= 16;
          const cropX0 = hasTightX ? Math.max(0, Math.floor((band.x0 as number) - 28)) : 0;
          const cropX1 = hasTightX ? Math.min(imgWidth, Math.ceil((band.x1 as number) + 28)) : imgWidth;
          const cropW = Math.max(16, cropX1 - cropX0);
          // Upscale short strips cleanly toward ~96px height so Tesseract LSTM gets crisp full-line ligature context
          const stripScale = h < 96 ? Math.min(2.25, 96 / h) : 1;
          const borderX = 28;
          const borderY = 24;
          const drawW = Math.max(16, Math.round(cropW * stripScale));
          const drawH = Math.max(20, Math.round(h * stripScale));
          canvas.width = drawW + borderX * 2;
          canvas.height = drawH + borderY * 2;
          ctx.fillStyle = "#FFFFFF";
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, cropX0, y0, cropW, h, borderX, borderY, drawW, drawH);
          crops.push({
            dataUrl: canvas.toDataURL("image/png"),
            y0,
            y1,
            cropX0,
            cropW,
            stripScale,
            padX: borderX,
            padY: borderY,
            likelyFontStyle: band.likelyFontStyle,
          });
        }
      } finally {
        canvas.width = 0;
        canvas.height = 0;
      }
      resolve(crops);
    };
    img.src = preparedDataUrl;
  });
}

async function cropRectFromPreparedDataUrl(
  preparedDataUrl: string,
  rect: { x0: number; y0: number; x1: number; y1: number },
  padPx = 22
): Promise<{
  dataUrl: string;
  cropX0: number;
  cropY0: number;
  cropW: number;
  cropH: number;
  canvasW: number;
  canvasH: number;
  padPx: number;
} | null> {
  if (typeof document === "undefined") return null;
  return await new Promise((resolve) => {
    const img = new Image();
    img.onerror = () => resolve(null);
    img.onload = () => {
      const cropX0 = Math.max(0, Math.floor(rect.x0));
      const cropY0 = Math.max(0, Math.floor(rect.y0));
      const cropX1 = Math.min(img.width, Math.ceil(rect.x1));
      const cropY1 = Math.min(img.height, Math.ceil(rect.y1));
      const cropW = cropX1 - cropX0;
      const cropH = cropY1 - cropY0;
      if (cropW < 16 || cropH < 16) {
        resolve(null);
        return;
      }
      const canvas = document.createElement("canvas");
      const canvasW = cropW + padPx * 2;
      const canvasH = cropH + padPx * 2;
      canvas.width = canvasW;
      canvas.height = canvasH;
      try {
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          resolve(null);
          return;
        }
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = "high";
        ctx.fillStyle = "#FFFFFF";
        ctx.fillRect(0, 0, canvasW, canvasH);
        ctx.drawImage(img, cropX0, cropY0, cropW, cropH, padPx, padPx, cropW, cropH);
        resolve({
          dataUrl: canvas.toDataURL("image/png"),
          cropX0,
          cropY0,
          cropW,
          cropH,
          canvasW,
          canvasH,
          padPx,
        });
      } finally {
        canvas.width = 0;
        canvas.height = 0;
      }
    };
    img.src = preparedDataUrl;
  });
}

function modelLabelForBundle(bundle: TesseractLangBundle): string {
  switch (bundle) {
    case "urd":
      return "urd.traineddata";
    case "ara":
      return "ara.traineddata";
    case "urd+ara":
      return "urd.traineddata + ara.traineddata";
    case "ara+eng":
      return "ara.traineddata + eng.traineddata";
    case "urd+eng":
      return "urd.traineddata + eng.traineddata";
    case "eng+urd":
      return "eng.traineddata + urd.traineddata";
    case "eng":
      return "eng.traineddata";
  }
}

function engineLabelForSelection(
  bundle: TesseractLangBundle,
  requestedEngine?: OcrEngineId,
  usedPerLine = false
): string {
  if (requestedEngine === "gemini-vision") return "gemini-vision-per-line";
  if (requestedEngine === "tesseract-per-line" || usedPerLine) return "tesseract-per-line";
  if (isArabicPreferredBundle(bundle)) return "tesseract-arabic-naskh";
  if (bundle === "eng") return "tesseract-eng";
  return "tesseract-urdu-nastaliq";
}

export async function runOnDeviceTesseractOcr(
  imageDataUrl: string,
  languageHint?: LanguageCode | OcrLanguageOverride,
  options?: {
    engine?: OcrEngineId;
    skipWatermarksAndUrls?: boolean;
    bookId?: string;
    jobId?: string;
    signal?: AbortSignal;
    preferOfflineOnly?: boolean;
  }
): Promise<OcrApiResponse> {
  const ocrStartMs = Date.now();
  const jobId =
    options?.jobId || `ocr-${ocrStartMs}-${Math.random().toString(36).slice(2, 6)}`;
  let aborted = Boolean(options?.signal?.aborted);
  let abortReject: ((err: Error) => void) | null = null;
  const jobPromiseGuard = new Promise<never>((_, reject) => {
    abortReject = reject;
  });
  // Attach no-op handler so preemption outside a Promise.race never emits an unhandledrejection
  void jobPromiseGuard.catch(() => {});

  const triggerAbort = () => {
    aborted = true;
    const fn = abortReject;
    abortReject = null;
    if (fn) {
      fn(new OcrAbortedError("OCR job preempted"));
    }
  };

  activeOcrJobs.set(jobId, {
    abort: triggerAbort,
  });
  const onExternalAbort = () => {
    if (!abortOcrJob(jobId)) {
      triggerAbort();
    }
  };
  options?.signal?.addEventListener("abort", onExternalAbort, { once: true });

  const isJobAborted = () => aborted || Boolean(options?.signal?.aborted);
  const assertNotAborted = () => {
    if (isJobAborted()) {
      throw new OcrAbortedError("OCR job preempted");
    }
  };
  const raceWithAbort = <T>(promise: Promise<T>): Promise<T> => {
    assertNotAborted();
    void promise.catch(() => {});
    return Promise.race([promise, jobPromiseGuard]);
  };

  try {
    assertNotAborted();
    const skipWatermarks = Boolean(options?.skipWatermarksAndUrls);
    const requestedEngine = options?.engine || "auto";
    const normalizedHint: LanguageCode | undefined =
      !languageHint || languageHint === "auto" ? undefined : languageHint;
    const manualOverride = Boolean(
      languageHint && languageHint !== "auto" && languageHint !== "mixed"
    );

    // Optional Dual-Mode: Server-side Gemini Vision line-by-line OCR when online & permitted
    const canTryServerVision =
      !options?.preferOfflineOnly &&
      !isOfflineOnlyRuntime() &&
      (requestedEngine === "gemini-vision" ||
        (requestedEngine === "auto" && !isStrictLocalPrivacyEnabled()));

    if (canTryServerVision) {
      try {
        const serverAvailable = await raceWithAbort(checkServerOcrAvailable());
        assertNotAborted();
        if (serverAvailable) {
          const visionResult = await raceWithAbort(
            requestServerLineOcr(imageDataUrl, {
              languageHint:
                languageHint === "ur" ||
                languageHint === "ar" ||
                languageHint === "en" ||
                languageHint === "mixed"
                  ? languageHint
                  : "auto",
              skipWatermarksAndUrls: skipWatermarks,
              signal: options?.signal,
            })
          );
          assertNotAborted();
          if (visionResult && Array.isArray(visionResult.lines) && visionResult.lines.length > 0) {
            let postCorrectionsApplied = 0;
            const allSkippedLines: string[] = [];
            const cleanedLineObjs: Array<{
              text: string;
              language: LanguageCode;
              isHeading?: boolean;
              isVerseOrQuote?: boolean;
            }> = [];

            for (const lineItem of visionResult.lines) {
              const rawText = normalizeArabicPresentationForms(lineItem.text || "").trim();
              if (!rawText) continue;
              const { cleanText, skippedLines } = partitionWatermarkAndUrlLines(
                rawText,
                skipWatermarks
              );
              for (const s of skippedLines) {
                if (!allSkippedLines.includes(s)) allSkippedLines.push(s);
              }
              const candidateText = (cleanText || rawText).trim();
              if (!candidateText) continue;

              const lineLang = detectLanguage(
                candidateText,
                lineItem.language || visionResult.primaryLanguage
              );
              const rtlCount = (candidateText.match(/[\u0600-\u06FF]/g) || []).length;
              const latinCount = (candidateText.match(/[A-Za-z]/g) || []).length;
              const isEngLine = lineLang === "en" || (latinCount >= 6 && latinCount > rtlCount * 2);

              const repaired = isEngLine
                ? applySafeEnglishOcrPostCorrections(candidateText)
                : applySafeRtlOcrPostCorrections(candidateText, {
                    targetScript:
                      lineLang === "ar" ? "ar" : lineLang === "ur" ? "ur" : "mixed",
                  });
              postCorrectionsApplied += repaired.correctionsCount;
              const learned = applyLearnedOcrCorrections(repaired.text, options?.bookId).text.trim();
              if (learned) {
                cleanedLineObjs.push({
                  text: learned,
                  language: detectLanguage(learned, lineLang),
                  isHeading: lineItem.isHeading,
                  isVerseOrQuote: lineItem.isVerseOrQuote,
                });
              }
            }

            if (cleanedLineObjs.length > 0) {
              const paragraphs: Array<{ text: string; language: LanguageCode }> = [];
              let pendingEnProse: string[] = [];
              const flushPendingEn = () => {
                if (pendingEnProse.length > 0) {
                  paragraphs.push({
                    text: pendingEnProse.join(" ").replace(/\s+/g, " ").trim(),
                    language: "en",
                  });
                  pendingEnProse = [];
                }
              };

              for (const item of cleanedLineObjs) {
                if (item.language === "en" && !item.isHeading && !item.isVerseOrQuote) {
                  pendingEnProse.push(item.text);
                } else {
                  flushPendingEn();
                  paragraphs.push({ text: item.text, language: item.language });
                }
              }
              flushPendingEn();

              const finalJoined = paragraphs.map((p) => p.text).join("\n\n");
              const primaryLang = detectLanguage(
                finalJoined,
                normalizedHint || visionResult.primaryLanguage
              );
              const visionQuality = scoreOcrQuality({
                text: finalJoined,
                pageConfidence: 92,
                languageHint: normalizedHint,
                sourceEngine: "gemini-vision-per-line",
                isPerLineMode: true,
              });

              if (visionQuality.passed && finalJoined.trim()) {
                const elapsedMs = Math.max(1, Date.now() - ocrStartMs);
                const diagnostics: OcrDiagnostics = {
                  detectedImageScript:
                    primaryLang === "en"
                      ? "latin"
                      : primaryLang === "mixed"
                        ? "mixed"
                        : "arabic_script",
                  chosenEngine: "gemini-vision-per-line",
                  chosenModel: visionResult.model || "gemini-4-hydrogen",
                  chosenLanguage: primaryLang,
                  qualityScore: Math.max(78, visionQuality.qualityScore),
                  meanConfidence: 0.92,
                  dictionaryMatchRatio: visionQuality.dictionaryMatchRatio,
                  scriptConsistency: visionQuality.scriptConsistency,
                  charPlausibility: visionQuality.charPlausibility,
                  passedGate: true,
                  watermarkMasked: allSkippedLines.length > 0,
                  skippedLines: allSkippedLines.slice(0, 12),
                  coverageRatio: 1,
                  expectedLineBands: cleanedLineObjs.length,
                  recognizedLines: cleanedLineObjs.length,
                  possiblyIncomplete: false,
                  rawOcrText: visionResult.lines
                    .map((l) => l.text)
                    .join("\n")
                    .slice(0, 24000),
                  finalText: finalJoined.slice(0, 24000),
                  elapsedMs,
                  layoutMode: visionResult.layoutMode || "single_column",
                  postCorrectionsApplied,
                  attemptHistory: [
                    {
                      engine: "gemini-vision-per-line",
                      model: visionResult.model || "gemini-4-hydrogen",
                      language: primaryLang,
                      qualityScore: Math.max(78, visionQuality.qualityScore),
                      meanConfidence: 0.92,
                      dictionaryMatchRatio: visionQuality.dictionaryMatchRatio,
                      scriptConsistency: visionQuality.scriptConsistency,
                      charPlausibility: visionQuality.charPlausibility,
                      passed: true,
                      failureReasons: [],
                      preview: finalJoined.slice(0, 120),
                    },
                  ],
                  timestamp: Date.now(),
                };

                return {
                  paragraphs,
                  detectedPrimaryLanguage: primaryLang,
                  notes: "Scanned line-by-line with AI Vision OCR.",
                  ocrStatus: "done",
                  confidence: 0.92,
                  engine: "gemini-vision-per-line",
                  diagnostics,
                };
              }
            }
          }
        }
      } catch (err) {
        if (err instanceof OcrAbortedError || options?.signal?.aborted) {
          throw err;
        }
        // Gracefully fall back to 100% offline on-device full-line Tesseract
      }
    }

    const { PSM } = await raceWithAbort(import("tesseract.js"));
    assertNotAborted();

    const preprocessedCache = new Map<
      string,
      {
        dataUrl: string;
        width: number;
        height: number;
        coordTransform: BboxCoordTransform;
        analysis: ImageScriptAnalysis;
        enhanceMode: "soft_contrast" | "adaptive_binary";
      }
    >();
    const getPrepared = async (
      profile: FontMetricProfile,
      enhanceMode: "soft_contrast" | "adaptive_binary" = "soft_contrast"
    ) => {
      assertNotAborted();
      const key = `${profile}_${enhanceMode}`;
      const cached = preprocessedCache.get(key);
      if (cached) return cached;
      const built = await raceWithAbort(
        preprocessDataUrlForTesseract(
          imageDataUrl,
          profile,
          skipWatermarks,
          enhanceMode
        )
      );
      assertNotAborted();
      const entry = { ...built, enhanceMode };
      preprocessedCache.set(key, entry);
      return entry;
    };

    const initialPrepared = await getPrepared(
      normalizedHint === "ar" ||
        normalizedHint === "en" ||
        requestedEngine === "tesseract-arabic-naskh" ||
        requestedEngine === "tesseract-eng"
        ? "naskh"
        : "nastaliq",
      "soft_contrast"
    );
    const pixelAnalysis = initialPrepared.analysis;

    let primaryBundle: TesseractLangBundle =
      resolveTesseractLangBundle(normalizedHint);
    const imageLooksRtl =
      pixelAnalysis.detectedImageScript === "arabic_script" ||
      (pixelAnalysis.detectedImageScript === "mixed" &&
        pixelAnalysis.arabicScriptScore >= pixelAnalysis.latinScriptScore - 10 &&
        normalizedHint !== "en");

    if (requestedEngine === "tesseract-urdu-nastaliq") {
      primaryBundle = "urd";
    } else if (requestedEngine === "tesseract-arabic-naskh") {
      primaryBundle = "ara";
    } else if (requestedEngine === "tesseract-eng") {
      primaryBundle = "eng";
    } else if (!manualOverride) {
      if (pixelAnalysis.detectedImageScript === "arabic_script") {
        primaryBundle = normalizedHint === "ar" ? "ara" : "urd";
      } else if (imageLooksRtl) {
        primaryBundle = normalizedHint === "ar" ? "ara" : "urd";
      } else if (
        pixelAnalysis.detectedImageScript === "latin" &&
        !normalizedHint
      ) {
        primaryBundle = "eng";
      } else if (pixelAnalysis.detectedImageScript === "mixed") {
        primaryBundle =
          pixelAnalysis.latinScriptScore > pixelAnalysis.arabicScriptScore + 18
            ? "urd+eng"
            : "urd";
      }
    } else if (normalizedHint === "en") {
      primaryBundle = "eng";
    }

    const primaryProfile: FontMetricProfile =
      isArabicPreferredBundle(primaryBundle) ? "naskh" : "nastaliq";

    const attemptHistory: OcrAttemptDiagnostic[] = [];
    const allSkippedLines: string[] = [];
    let bestWinningPsm = Number(PSM.AUTO);
    let bestEnhanceMode: "soft_contrast" | "adaptive_binary" = "soft_contrast";

    const runPass = async (
      bundle: TesseractLangBundle,
      metricProfile: FontMetricProfile,
      psmMode = PSM.AUTO,
      engineTag?: string,
      enhanceMode: "soft_contrast" | "adaptive_binary" = "soft_contrast"
    ): Promise<
      TwoPassCandidate & {
        quality: OcrQualityBreakdown;
        skippedLines: string[];
        unfilteredRawText: string;
        psmUsed: number;
        enhanceMode: "soft_contrast" | "adaptive_binary";
      }
    > => {
      assertNotAborted();
      const prepared = await getPrepared(metricProfile, enhanceMode);
      const { slot, release } = await raceWithAbort(
        acquireOnDeviceTesseractWorker(bundle, jobId, isJobAborted)
      );
      let data: import("tesseract.js").Page;
      try {
        assertNotAborted();
        try {
          await raceWithAbort(
            slot.worker.setParameters({
              preserve_interword_spaces: "1",
              user_defined_dpi: "300",
              tessedit_pageseg_mode: psmMode,
            })
          );
        } catch (err) {
          if (err instanceof OcrAbortedError) throw err;
          // Ignore optional parameter tuning error
        }
        const recognizeRes = await raceWithAbort(
          withTimeout(
            slot.worker.recognize(prepared.dataUrl, undefined, {
              text: true,
              blocks: true,
            }),
            35_000,
            `Tesseract (${bundle})`
          )
        );
        data = recognizeRes.data;
      } finally {
        release();
      }
      assertNotAborted();

      const unfilteredRawText = data.text || "";
      const confidence = Number.isFinite(data.confidence) ? data.confidence : 0;
      const { cleanText, skippedLines } = partitionWatermarkAndUrlLines(
        unfilteredRawText,
        skipWatermarks
      );
      for (const s of skippedLines) {
        if (!allSkippedLines.includes(s)) allSkippedLines.push(s);
      }

      const paragraphs = cleanTesseractOcrText(cleanText || unfilteredRawText, bundle);
      const blocks = extractParagraphBlocksFromPage(
        data.blocks,
        cleanText || unfilteredRawText,
        bundle,
        prepared.width,
        prepared.height,
        prepared.coordTransform
      );
      const metrics = analyzeFontMetricsFromBlocks(data.blocks);
      const wordConfidences = blocks.flatMap((b) =>
        b.words.map((w) => w.confidence)
      );
      const recognizedLines = Math.max(
        blocks.reduce((s, b) => s + (b.lines?.length || 1), 0),
        (paragraphs.join("\n") || cleanText || unfilteredRawText)
          .split("\n")
          .filter((l) => l.trim().length > 0).length
      );
      const quality = scoreOcrQuality({
        text: paragraphs.join("\n\n") || cleanText || unfilteredRawText,
        wordConfidences,
        pageConfidence: confidence,
        expectedImageScript: pixelAnalysis.detectedImageScript,
        languageHint:
          languageHint && languageHint !== "auto" ? languageHint : undefined,
        expectedLineBands: pixelAnalysis.lineBands.length,
        recognizedLines,
      });

      attemptHistory.push({
        engine: engineTag || engineLabelForSelection(bundle, requestedEngine),
        model: modelLabelForBundle(bundle),
        language: bundle,
        psm: Number(psmMode),
        qualityScore: quality.qualityScore,
        meanConfidence: quality.meanConfidence,
        dictionaryMatchRatio: quality.dictionaryMatchRatio,
        scriptConsistency: quality.scriptConsistency,
        charPlausibility: quality.charPlausibility,
        passed: quality.passed,
        failureReasons: quality.failureReasons,
        preview: (paragraphs[0] || cleanText || unfilteredRawText).slice(0, 120),
      });

      return {
        bundle,
        metricProfile,
        confidence,
        rawText: cleanText || unfilteredRawText,
        unfilteredRawText,
        paragraphs,
        blocks,
        metrics,
        quality,
        skippedLines,
        psmUsed: Number(psmMode),
        enhanceMode,
      };
    };

    type PassResult = Awaited<ReturnType<typeof runPass>>;
    let pass1: PassResult = await runPass(
      primaryBundle,
      primaryProfile,
      PSM.AUTO,
      undefined,
      "soft_contrast"
    );
    let pass2: PassResult | null = null;

    const runPerLineCandidate = async (
      bundle: TesseractLangBundle,
      metricProfile: FontMetricProfile,
      targetBands: Array<{
        y0: number;
        y1: number;
        x0?: number;
        x1?: number;
        likelyFontStyle?: "nastaliq" | "naskh" | "unknown";
      }>,
      tag = "tesseract-per-line"
    ): Promise<PassResult | null> => {
      if (targetBands.length === 0) return null;
      const prepared = await getPrepared(metricProfile, "soft_contrast");
      const lineCrops = await raceWithAbort(
        cropLineImagesFromDataUrl(
          prepared.dataUrl,
          targetBands,
          prepared.width,
          prepared.height,
          prepared.analysis.lineBands
        )
      );
      if (lineCrops.length === 0) return null;

      interface PerCropSlotResult {
        crop: CroppedLineStrip;
        text: string;
        conf: number;
        extractedBlocks: OcrParagraphBlock[];
        usedPrepared: typeof prepared;
      }

      const cropResults: PerCropSlotResult[] = new Array(lineCrops.length);

      // Step 1: Recognize every line strip once with primary bundle, then release slot before any secondary worker acquire
      {
        const { slot, release } = await raceWithAbort(
          acquireOnDeviceTesseractWorker(bundle, jobId, isJobAborted)
        );
        try {
          try {
            await raceWithAbort(
              slot.worker.setParameters({
                preserve_interword_spaces: "1",
                user_defined_dpi: "300",
                tessedit_pageseg_mode: PSM.SINGLE_LINE,
              })
            );
          } catch (err) {
            if (err instanceof OcrAbortedError) throw err;
            // Ignore optional param tuning error
          }
          for (let i = 0; i < lineCrops.length; i++) {
            const crop = lineCrops[i];
            assertNotAborted();
            const { data } = await raceWithAbort(
              withTimeout(
                slot.worker.recognize(crop.dataUrl, undefined, { text: true, blocks: true }),
                12_000,
                `Tesseract per-line (${bundle})`
              )
            );
            const rawLine = (data.text || "").trim();
            const lineConf = Number.isFinite(data.confidence) ? data.confidence : 0;
            const cleanedLine = cleanTesseractOcrText(rawLine, bundle).join(" ").trim();
            const extractedBlocks = cleanedLine
              ? extractParagraphBlocksFromPage(
                  data.blocks,
                  cleanedLine,
                  bundle,
                  Math.max(1, Math.round(crop.cropW * crop.stripScale) + crop.padX * 2),
                  Math.max(1, Math.round((crop.y1 - crop.y0) * crop.stripScale) + crop.padY * 2)
                )
              : [];
            cropResults[i] = {
              crop,
              text: cleanedLine,
              conf: lineConf,
              extractedBlocks,
              usedPrepared: prepared,
            };
          }
        } finally {
          release();
        }
      }

      // Step 2: Adaptive-binary rescue for blank or severely low-confidence line strips (Urdu, Arabic, English, Mixed)
      {
        const binaryRetryIndices: number[] = [];
        for (let i = 0; i < cropResults.length; i++) {
          const r = cropResults[i];
          const alphaLen = r.text.replace(/[^\u0600-\u06FFa-zA-Z]/g, "").length;
          if (!r.text || r.conf < 24 || alphaLen < 3) {
            binaryRetryIndices.push(i);
          }
        }
        if (binaryRetryIndices.length > 0) {
          const binPrepared = await getPrepared(metricProfile, "adaptive_binary");
          const binBandsToCrop = binaryRetryIndices.map((idx) => {
            const c = cropResults[idx].crop;
            const normBand = mapProcessedBboxToNormalizedPage(
              { x0: c.cropX0, y0: c.y0, x1: c.cropX0 + c.cropW, y1: c.y1 },
              prepared.width,
              prepared.height,
              prepared.coordTransform
            );
            const uncW = binPrepared.coordTransform.uncroppedW || binPrepared.width;
            const uncH = binPrepared.coordTransform.uncroppedH || binPrepared.height;
            return {
              x0: Math.max(0, Math.round(normBand.x0 * uncW - binPrepared.coordTransform.offsetX)),
              y0: Math.max(0, Math.round(normBand.y0 * uncH - binPrepared.coordTransform.offsetY)),
              x1: Math.min(binPrepared.width, Math.round(normBand.x1 * uncW - binPrepared.coordTransform.offsetX)),
              y1: Math.min(binPrepared.height, Math.round(normBand.y1 * uncH - binPrepared.coordTransform.offsetY)),
              likelyFontStyle: c.likelyFontStyle,
            };
          });
          const binCrops = await raceWithAbort(
            cropLineImagesFromDataUrl(
              binPrepared.dataUrl,
              binBandsToCrop,
              binPrepared.width,
              binPrepared.height,
              binPrepared.analysis.lineBands
            )
          );
          if (binCrops.length === binaryRetryIndices.length) {
            const { slot, release } = await raceWithAbort(
              acquireOnDeviceTesseractWorker(bundle, jobId, isJobAborted)
            );
            try {
              try {
                await raceWithAbort(
                  slot.worker.setParameters({
                    preserve_interword_spaces: "1",
                    user_defined_dpi: "300",
                    tessedit_pageseg_mode: PSM.SINGLE_LINE,
                  })
                );
              } catch (err) {
                if (err instanceof OcrAbortedError) throw err;
                // Ignore optional param tuning error
              }
              for (let k = 0; k < binaryRetryIndices.length; k++) {
                const targetIdx = binaryRetryIndices[k];
                const bCrop = binCrops[k];
                const orig = cropResults[targetIdx];
                assertNotAborted();
                const { data } = await raceWithAbort(
                  withTimeout(
                    slot.worker.recognize(bCrop.dataUrl, undefined, { text: true, blocks: true }),
                    12_000,
                    `Tesseract per-line bin (${bundle})`
                  )
                );
                const rawBin = (data.text || "").trim();
                const binConf = Number.isFinite(data.confidence) ? data.confidence : 0;
                const cleanBin = cleanTesseractOcrText(rawBin, bundle).join(" ").trim();
                if (!cleanBin) continue;
                const origAlpha = orig.text.replace(/[^\u0600-\u06FFa-zA-Z]/g, "").length;
                const binAlpha = cleanBin.replace(/[^\u0600-\u06FFa-zA-Z]/g, "").length;
                const binBetter =
                  !orig.text ||
                  (origAlpha < 3 && binAlpha >= 3) ||
                  (scoreTesseractCandidate([cleanBin], binConf) >
                    scoreTesseractCandidate([orig.text], orig.conf) &&
                    binConf >= orig.conf);
                if (binBetter) {
                  cropResults[targetIdx] = {
                    crop: bCrop,
                    text: cleanBin,
                    conf: binConf,
                    extractedBlocks: extractParagraphBlocksFromPage(
                      data.blocks,
                      cleanBin,
                      bundle,
                      Math.max(1, Math.round(bCrop.cropW * bCrop.stripScale) + bCrop.padX * 2),
                      Math.max(1, Math.round((bCrop.y1 - bCrop.y0) * bCrop.stripScale) + bCrop.padY * 2)
                    ),
                    usedPrepared: binPrepared,
                  };
                }
              }
            } finally {
              release();
            }
          }
        }
      }

      // Step 3: Per-line Arabic Naskh ('ara') specialist pass only on Naskh/harakat lines (never overriding true Urdu lines)
      if (isPureRtlBundle(bundle) && bundle !== "ara") {
        const URDU_FUNC_GUARD_RE =
          /(?:^|\s)(?:میں|ہیں|ہے|کے|کی|کا|کو|نے|سے|پر|اور|تم|لوگ|تھا|تھی|تھے)(?=\s|$)/g;
        const araIndices: number[] = [];
        for (let i = 0; i < cropResults.length; i++) {
          const r = cropResults[i];
          const hasUrduGlyph = new RegExp(STRICT_URDU_GLYPH_RE.source).test(r.text);
          const urduFuncHits = (r.text.match(URDU_FUNC_GUARD_RE) || []).length;
          if (hasUrduGlyph || urduFuncHits >= 2) continue;
          const harakatHits = (r.text.match(/[\u064B-\u0652\u0670]/g) || []).length;
          const isNaskhBand = r.crop.likelyFontStyle === "naskh";
          const looksArabic =
            (isNaskhBand && urduFuncHits <= 1) ||
            (harakatHits >= 2 && urduFuncHits === 0) ||
            (r.conf < 38 && urduFuncHits === 0 && r.text.length >= 8);
          if (looksArabic) {
            araIndices.push(i);
          }
        }
        if (araIndices.length > 0) {
          const { slot: araSlot, release: araRelease } = await raceWithAbort(
            acquireOnDeviceTesseractWorker("ara", jobId, isJobAborted)
          );
          try {
            try {
              await raceWithAbort(
                araSlot.worker.setParameters({
                  preserve_interword_spaces: "1",
                  user_defined_dpi: "300",
                  tessedit_pageseg_mode: PSM.SINGLE_LINE,
                })
              );
            } catch (err) {
              if (err instanceof OcrAbortedError) throw err;
              // Ignore optional param tuning error
            }
            for (const targetIdx of araIndices) {
              const orig = cropResults[targetIdx];
              assertNotAborted();
              const { data } = await raceWithAbort(
                withTimeout(
                  araSlot.worker.recognize(orig.crop.dataUrl, undefined, { text: true, blocks: true }),
                  12_000,
                  "Tesseract per-line (ara)"
                )
              );
              const rawAra = (data.text || "").trim();
              const araConf = Number.isFinite(data.confidence) ? data.confidence : 0;
              const cleanAra = cleanTesseractOcrText(rawAra, "ara").join(" ").trim();
              if (!cleanAra) continue;
              const origFuncHits = (orig.text.match(URDU_FUNC_GUARD_RE) || []).length;
              if (origFuncHits >= 1 && !orig.crop.likelyFontStyle?.includes("naskh")) continue;
              const araHarakat = (cleanAra.match(/[\u064B-\u0652]/g) || []).length;
              const origHarakat = (orig.text.match(/[\u064B-\u0652]/g) || []).length;
              const araScore =
                scoreTesseractCandidate([cleanAra], araConf) +
                (araHarakat > origHarakat ? 2 : 0);
              const origScore = scoreTesseractCandidate([orig.text], orig.conf);
              if (!orig.text || araScore > origScore) {
                cropResults[targetIdx] = {
                  crop: orig.crop,
                  text: cleanAra,
                  conf: araConf,
                  extractedBlocks: extractParagraphBlocksFromPage(
                    data.blocks,
                    cleanAra,
                    "ara",
                    Math.max(1, Math.round(orig.crop.cropW * orig.crop.stripScale) + orig.crop.padX * 2),
                    Math.max(1, Math.round((orig.crop.y1 - orig.crop.y0) * orig.crop.stripScale) + orig.crop.padY * 2)
                  ),
                  usedPrepared: orig.usedPrepared,
                };
              }
            }
          } finally {
            araRelease();
          }
        }
      }

      // Step 4: Per-line English ('eng') specialist pass for mixed Latin/Urdu/Arabic lines (headings, references, URLs, citations)
      if (bundle !== "eng") {
        const engIndices: number[] = [];
        for (let i = 0; i < cropResults.length; i++) {
          const r = cropResults[i];
          if (!r) continue;
          const latinMatches = (r.text.match(/[A-Za-z]{3,}/g) || []).length;
          const rtlChars = (r.text.match(/[\u0600-\u06FF]/g) || []).length;
          const digitNoise = (r.text.match(/[0-9]/g) || []).length;
          if (
            latinMatches >= 2 ||
            (latinMatches >= 1 && rtlChars <= 6) ||
            (r.conf < 36 && digitNoise >= 4 && rtlChars <= 8 && r.text.length >= 6)
          ) {
            engIndices.push(i);
          }
        }
        if (engIndices.length > 0 && engIndices.length <= 16) {
          const { slot: engSlot, release: engRelease } = await raceWithAbort(
            acquireOnDeviceTesseractWorker("eng", jobId, isJobAborted)
          );
          try {
            try {
              await raceWithAbort(
                engSlot.worker.setParameters({
                  preserve_interword_spaces: "1",
                  user_defined_dpi: "300",
                  tessedit_pageseg_mode: PSM.SINGLE_LINE,
                })
              );
            } catch (err) {
              if (err instanceof OcrAbortedError) throw err;
            }
            for (const targetIdx of engIndices) {
              const orig = cropResults[targetIdx];
              assertNotAborted();
              const { data } = await raceWithAbort(
                withTimeout(
                  engSlot.worker.recognize(orig.crop.dataUrl, undefined, { text: true, blocks: true }),
                  12_000,
                  "Tesseract per-line (eng)"
                )
              );
              const rawEng = (data.text || "").trim();
              const engConf = Number.isFinite(data.confidence) ? data.confidence : 0;
              const cleanEng = applySafeEnglishOcrPostCorrections(
                cleanTesseractOcrText(rawEng, "eng").join(" ").trim()
              ).text.trim();
              const engLatin = (cleanEng.match(/[A-Za-z]/g) || []).length;
              if (engLatin >= 5 && engConf >= 48) {
                const engQ = scoreOcrQuality({
                  text: cleanEng,
                  pageConfidence: engConf,
                  languageHint: "en",
                  expectedImageScript: "latin",
                });
                const origRtl = (orig.text.match(/[\u0600-\u06FF]/g) || []).length;
                if (
                  engQ.latinScriptShare >= 0.72 &&
                  engQ.dictionaryMatchRatio >= 0.2 &&
                  (engConf >= orig.conf + 8 || origRtl <= 4)
                ) {
                  cropResults[targetIdx] = {
                    crop: orig.crop,
                    text: cleanEng,
                    conf: engConf,
                    extractedBlocks: extractParagraphBlocksFromPage(
                      data.blocks,
                      cleanEng,
                      "eng",
                      Math.max(1, Math.round(orig.crop.cropW * orig.crop.stripScale) + orig.crop.padX * 2),
                      Math.max(1, Math.round((orig.crop.y1 - orig.crop.y0) * orig.crop.stripScale) + orig.crop.padY * 2)
                    ),
                    usedPrepared: orig.usedPrepared,
                  };
                }
              }
            }
          } finally {
            engRelease();
          }
        }
      }

      const lineTexts: string[] = [];
      const lineBlocks: OcrParagraphBlock[] = [];
      const wordConfs: number[] = [];
      let confSum = 0;

      for (const resItem of cropResults) {
        if (!resItem || !resItem.text) continue;
        const { crop, text: cleanedLine, conf: lineConf, extractedBlocks, usedPrepared } = resItem;
        confSum += lineConf;
        lineTexts.push(cleanedLine);

        const cropWords = extractedBlocks.flatMap((b) => b.words);
        const lineBox = mapProcessedBboxToNormalizedPage(
          { x0: crop.cropX0, y0: crop.y0, x1: crop.cropX0 + crop.cropW, y1: crop.y1 },
          usedPrepared.width,
          usedPrepared.height,
          usedPrepared.coordTransform
        );

        const mappedWords: OcrWordBox[] =
          cropWords.length > 0
            ? cropWords.map((w) => {
                wordConfs.push(w.confidence);
                const stripW = Math.max(1, crop.cropW * crop.stripScale + crop.padX * 2);
                const stripH = Math.max(1, (crop.y1 - crop.y0) * crop.stripScale + crop.padY * 2);
                const pageX0 = Math.max(
                  crop.cropX0,
                  crop.cropX0 + (w.bbox.x0 * stripW - crop.padX) / crop.stripScale
                );
                const pageX1 = Math.min(
                  crop.cropX0 + crop.cropW,
                  Math.max(pageX0 + 2, crop.cropX0 + (w.bbox.x1 * stripW - crop.padX) / crop.stripScale)
                );
                const pageY0 = Math.max(crop.y0, crop.y0 + (w.bbox.y0 * stripH - crop.padY) / crop.stripScale);
                const pageY1 = Math.min(
                  crop.y1,
                  Math.max(pageY0 + 2, crop.y0 + (w.bbox.y1 * stripH - crop.padY) / crop.stripScale)
                );
                return {
                  text: w.text,
                  confidence: w.confidence,
                  bbox: mapProcessedBboxToNormalizedPage(
                    { x0: pageX0, y0: pageY0, x1: pageX1, y1: pageY1 },
                    usedPrepared.width,
                    usedPrepared.height,
                    usedPrepared.coordTransform
                  ),
                };
              })
            : cleanedLine
                .split(/\s+/)
                .filter(Boolean)
                .map((w, wIdx, arr) => {
                  wordConfs.push(lineConf);
                  return {
                    text: w,
                    confidence: lineConf,
                    bbox: {
                      x0: lineBox.x0 + (wIdx / Math.max(1, arr.length)) * (lineBox.x1 - lineBox.x0),
                      y0: lineBox.y0,
                      x1: lineBox.x0 + ((wIdx + 1) / Math.max(1, arr.length)) * (lineBox.x1 - lineBox.x0),
                      y1: lineBox.y1,
                    },
                  };
                });

        lineBlocks.push({
          text: cleanedLine,
          confidence: lineConf,
          bbox: lineBox,
          words: mappedWords,
          lines: [
            {
              text: cleanedLine,
              confidence: lineConf,
              bbox: lineBox,
              words: mappedWords,
            },
          ],
        });
      }

      const perLineJoined = lineTexts.join("\n");
      const avgLineConf = lineTexts.length > 0 ? confSum / lineTexts.length : 0;
      const perLineQuality = scoreOcrQuality({
        text: perLineJoined,
        wordConfidences: wordConfs,
        pageConfidence: avgLineConf,
        expectedImageScript: pixelAnalysis.detectedImageScript,
        languageHint:
          languageHint && languageHint !== "auto" ? languageHint : undefined,
        expectedLineBands: pixelAnalysis.lineBands.length,
        recognizedLines: lineBlocks.length,
      });
      attemptHistory.push({
        engine: tag,
        model: modelLabelForBundle(bundle),
        language: bundle,
        psm: Number(PSM.SINGLE_LINE),
        qualityScore: perLineQuality.qualityScore,
        meanConfidence: perLineQuality.meanConfidence,
        dictionaryMatchRatio: perLineQuality.dictionaryMatchRatio,
        scriptConsistency: perLineQuality.scriptConsistency,
        charPlausibility: perLineQuality.charPlausibility,
        passed: perLineQuality.passed,
        failureReasons: perLineQuality.failureReasons,
        preview: (lineTexts[0] || "").slice(0, 120),
      });
      return {
        bundle,
        metricProfile,
        confidence: avgLineConf,
        rawText: perLineJoined,
        unfilteredRawText: perLineJoined,
        paragraphs: lineTexts,
        blocks: lineBlocks,
        metrics: {
          ...pass1.metrics,
          lineCount: lineBlocks.length,
          wordCount: wordConfs.length,
          meanWordConfidence: avgLineConf,
        },
        quality: perLineQuality,
        skippedLines: [],
        psmUsed: Number(PSM.SINGLE_LINE),
        enhanceMode: "soft_contrast",
      };
    };

    const runRegionOcrPass = async (
      prepared: {
        dataUrl: string;
        width: number;
        height: number;
        coordTransform: BboxCoordTransform;
      },
      rect: { x0: number; y0: number; x1: number; y1: number },
      bundle: TesseractLangBundle,
      metricProfile: FontMetricProfile,
      psmMode = PSM.SINGLE_BLOCK,
      engineTag?: string
    ): Promise<PassResult | null> => {
      const cropped = await raceWithAbort(
        cropRectFromPreparedDataUrl(prepared.dataUrl, rect, 22)
      );
      if (!cropped) return null;
      const { slot, release } = await raceWithAbort(
        acquireOnDeviceTesseractWorker(bundle, jobId, isJobAborted)
      );
      let data: import("tesseract.js").Page;
      try {
        assertNotAborted();
        try {
          await raceWithAbort(
            slot.worker.setParameters({
              preserve_interword_spaces: "1",
              user_defined_dpi: "300",
              tessedit_pageseg_mode: psmMode,
            })
          );
        } catch (err) {
          if (err instanceof OcrAbortedError) throw err;
          // Ignore optional tuning error
        }
        const recognizeRes = await raceWithAbort(
          withTimeout(
            slot.worker.recognize(cropped.dataUrl, undefined, {
              text: true,
              blocks: true,
            }),
            24_000,
            `Tesseract region (${bundle})`
          )
        );
        data = recognizeRes.data;
      } finally {
        release();
      }
      assertNotAborted();

      const rawText = data.text || "";
      const confidence = Number.isFinite(data.confidence) ? data.confidence : 0;
      const { cleanText, skippedLines } = partitionWatermarkAndUrlLines(rawText, skipWatermarks);
      for (const s of skippedLines) {
        if (!allSkippedLines.includes(s)) allSkippedLines.push(s);
      }

      const localTransform: BboxCoordTransform = {
        offsetX: prepared.coordTransform.offsetX + cropped.cropX0 - cropped.padPx,
        offsetY: prepared.coordTransform.offsetY + cropped.cropY0 - cropped.padPx,
        uncroppedW: prepared.coordTransform.uncroppedW || prepared.width,
        uncroppedH: prepared.coordTransform.uncroppedH || prepared.height,
        skewDeg: 0,
      };
      const paragraphs = cleanTesseractOcrText(cleanText || rawText, bundle);
      const blocks = extractParagraphBlocksFromPage(
        data.blocks,
        cleanText || rawText,
        bundle,
        cropped.canvasW,
        cropped.canvasH,
        localTransform
      );
      const metrics = analyzeFontMetricsFromBlocks(data.blocks);
      const wordConfidences = blocks.flatMap((b) => b.words.map((w) => w.confidence));
      const quality = scoreOcrQuality({
        text: paragraphs.join("\n\n") || cleanText || rawText,
        wordConfidences,
        pageConfidence: confidence,
        expectedImageScript: pixelAnalysis.detectedImageScript,
        languageHint:
          languageHint && languageHint !== "auto" ? languageHint : undefined,
      });

      attemptHistory.push({
        engine: engineTag || engineLabelForSelection(bundle, requestedEngine),
        model: modelLabelForBundle(bundle),
        language: bundle,
        psm: Number(psmMode),
        qualityScore: quality.qualityScore,
        meanConfidence: quality.meanConfidence,
        dictionaryMatchRatio: quality.dictionaryMatchRatio,
        scriptConsistency: quality.scriptConsistency,
        charPlausibility: quality.charPlausibility,
        passed: quality.passed,
        failureReasons: quality.failureReasons,
        preview: (paragraphs[0] || cleanText || rawText).slice(0, 120),
      });

      return {
        bundle,
        metricProfile,
        confidence,
        rawText: cleanText || rawText,
        unfilteredRawText: rawText,
        paragraphs,
        blocks,
        metrics,
        quality,
        skippedLines,
        psmUsed: Number(psmMode),
        enhanceMode: "soft_contrast",
      };
    };

    let layoutMode: OcrDiagnostics["layoutMode"] = "single_column";
    let columnCount = 1;
    let arabicRegionCount = 0;

    if (requestedEngine === "tesseract-per-line") {
      try {
        const prepared = await getPrepared(primaryProfile, "soft_contrast");
        if (prepared.analysis.lineBands.length >= 2) {
          pass2 = await runPerLineCandidate(
            primaryBundle,
            primaryProfile,
            prepared.analysis.lineBands,
            "tesseract-per-line"
          );
        }
        if (!pass2) {
          pass2 = await runPass(
            primaryBundle,
            primaryProfile,
            PSM.SINGLE_BLOCK,
            "tesseract-per-line",
            "soft_contrast"
          );
        }
      } catch (err) {
        if (err instanceof OcrAbortedError) throw err;
        pass2 = null;
      }
    } else if (!manualOverride && requestedEngine === "auto") {
      const hasRtlChars = /[\u0600-\u06FF]/.test(pass1.rawText);
      const hasStrictUrdu = new RegExp(STRICT_URDU_GLYPH_RE.source).test(
        pass1.rawText
      );
      const hasPureArabic = new RegExp(PURE_ARABIC_GLYPH_RE.source).test(
        pass1.rawText
      );
      const needsCrossVerification =
        !pass1.quality.passed ||
        !normalizedHint ||
        normalizedHint === "mixed" ||
        pass1.confidence < 75 ||
        pass1.metrics.lowConfWordRatio >= 0.14 ||
        pass1.paragraphs.length === 0;

      if (primaryBundle === "eng" || primaryBundle === "eng+urd") {
        const scriptMismatch =
          pixelAnalysis.detectedImageScript === "arabic_script" || hasRtlChars;
        if (
          scriptMismatch &&
          (!pass1.quality.passed || pixelAnalysis.detectedImageScript === "arabic_script")
        ) {
          const urduPass = await runPass("urd", "nastaliq", PSM.AUTO, undefined, "soft_contrast");
          if (
            urduPass.quality.qualityScore >= pass1.quality.qualityScore ||
            pixelAnalysis.detectedImageScript === "arabic_script"
          ) {
            pass1 = urduPass;
          }
          if (
            !pass1.quality.passed ||
            urduPass.metrics.likelyFontStyle === "naskh" ||
            urduPass.confidence < 72
          ) {
            pass2 = await runPass("ara", "naskh", PSM.AUTO, undefined, "soft_contrast");
          }
        } else if (!pass1.quality.passed || pass1.confidence < 70) {
          const retryEngBundle: TesseractLangBundle =
            pixelAnalysis.detectedImageScript === "mixed" || hasRtlChars ? "eng+urd" : "eng";
          pass2 = await runPass(
            retryEngBundle,
            "naskh",
            PSM.SINGLE_BLOCK,
            undefined,
            "adaptive_binary"
          );
        }
      } else if (primaryBundle === "urd" || primaryBundle === "urd+eng") {
        const expectedLineCount = pixelAnalysis.lineBands.length;
        const missingLinesLikely =
          expectedLineCount >= 6 && pass1.metrics.lineCount < expectedLineCount * 0.78;
        const shouldCheckSecondPass =
          needsCrossVerification ||
          missingLinesLikely ||
          pass1.metrics.likelyFontStyle === "naskh" ||
          hasPureArabic ||
          (hasRtlChars && !hasStrictUrdu);

        if (shouldCheckSecondPass) {
          try {
            const urdLikelyWrongScript =
              !pass1.quality.passed &&
              pass1.quality.dictionaryMatchRatio < 0.08 &&
              (pixelAnalysis.latinScriptScore >= 32 ||
                pass1.quality.failureReasons.includes("noisy_symbols_and_digits") ||
                pass1.quality.failureReasons.includes("very_low_ocr_confidence"));

            const secondBundle: TesseractLangBundle = urdLikelyWrongScript
              ? pixelAnalysis.latinScriptScore >= pixelAnalysis.arabicScriptScore
                ? "eng"
                : "urd+eng"
              : pass1.metrics.likelyFontStyle === "naskh" && !hasStrictUrdu
                ? "ara"
                : !hasStrictUrdu && pass1.quality.passed
                  ? "ara"
                  : primaryBundle === "urd"
                    ? "urd"
                    : "urd+ara";
            const secondPsm =
              secondBundle === "urd"
                ? PSM.SINGLE_COLUMN
                : PSM.AUTO;
            pass2 = await runPass(
              secondBundle,
              secondBundle === "ara" || secondBundle === "eng" ? "naskh" : "nastaliq",
              secondPsm,
              undefined,
              "soft_contrast"
            );
            if (
              secondBundle === "urd" &&
              !pass2.quality.passed &&
              (!hasStrictUrdu || pass2.metrics.likelyFontStyle === "naskh")
            ) {
              const araCandidate = await runPass(
                "urd+ara",
                "nastaliq",
                PSM.SINGLE_COLUMN,
                undefined,
                "soft_contrast"
              );
              if (araCandidate.quality.qualityScore > pass2.quality.qualityScore) {
                pass2 = araCandidate;
              }
            }
            if (
              Math.max(pass1.quality.qualityScore, pass2?.quality.qualityScore ?? 0) < 62 ||
              (!pass1.quality.passed && (!pass2 || !pass2.quality.passed))
            ) {
              const singleBlockPass = await runPass(
                primaryBundle,
                primaryProfile,
                PSM.SINGLE_BLOCK,
                undefined,
                "soft_contrast"
              );
              if (
                !pass2 ||
                singleBlockPass.quality.qualityScore > pass2.quality.qualityScore
              ) {
                pass2 = singleBlockPass;
              }
            }
            // If primary Urdu pass saw noisy mixed Urdu+English (e.g. screenshot with English heading & Urdu body), try urd+eng too
            if (
              !pass1.quality.passed &&
              (!pass2 || !pass2.quality.passed) &&
              secondBundle !== "urd+eng" &&
              pixelAnalysis.latinScriptScore >= 22
            ) {
              const mixedCandidate = await runPass(
                "urd+eng",
                "nastaliq",
                PSM.AUTO,
                undefined,
                "soft_contrast"
              );
              if (
                !pass2 ||
                mixedCandidate.quality.qualityScore > pass2.quality.qualityScore
              ) {
                pass2 = mixedCandidate;
              }
            }
          } catch (err) {
            if (err instanceof OcrAbortedError) throw err;
            pass2 = null;
          }
        } else if (pass1.metrics.lineCount <= 1 && pass1.rawText.length > 40) {
          try {
            pass2 = await runPass("urd", "nastaliq", PSM.SINGLE_COLUMN, undefined, "soft_contrast");
          } catch (err) {
            if (err instanceof OcrAbortedError) throw err;
            pass2 = null;
          }
        }
      } else if (primaryBundle === "ara" || primaryBundle === "ara+eng") {
        const expectedLineCount = pixelAnalysis.lineBands.length;
        const missingLinesLikely =
          expectedLineCount >= 6 && pass1.metrics.lineCount < expectedLineCount * 0.8;
        const shouldCheckNastaliqUrdu =
          needsCrossVerification ||
          missingLinesLikely ||
          pass1.metrics.likelyFontStyle === "nastaliq" ||
          hasStrictUrdu;

        if (shouldCheckNastaliqUrdu) {
          try {
            pass2 = await runPass(
              hasStrictUrdu ? "urd" : !pass1.quality.passed || missingLinesLikely ? "ara" : "urd+ara",
              hasStrictUrdu ? "nastaliq" : "naskh",
              !pass1.quality.passed || missingLinesLikely ? PSM.SINGLE_COLUMN : PSM.AUTO,
              undefined,
              "soft_contrast"
            );
          } catch (err) {
            if (err instanceof OcrAbortedError) throw err;
            pass2 = null;
          }
        } else if (pass1.metrics.lineCount <= 1 && pass1.rawText.length > 40) {
          try {
            pass2 = await runPass("ara", "naskh", PSM.SINGLE_COLUMN, undefined, "soft_contrast");
          } catch (err) {
            if (err instanceof OcrAbortedError) throw err;
            pass2 = null;
          }
        }
      }
    } else {
      const expectedLineCount = pixelAnalysis.lineBands.length;
      const missingLinesLikely =
        expectedLineCount >= 6 && pass1.metrics.lineCount < expectedLineCount * 0.78;
      if (
        !pass1.quality.passed ||
        pass1.confidence < 78 ||
        missingLinesLikely ||
        pass1.metrics.lowConfWordRatio >= 0.12 ||
        (pass1.metrics.lineCount <= 1 && pass1.rawText.length > 40)
      ) {
        try {
          pass2 = await runPass(
            primaryBundle,
            primaryProfile,
            PSM.SINGLE_COLUMN,
            undefined,
            "soft_contrast"
          );
        } catch (err) {
          if (err instanceof OcrAbortedError) throw err;
          pass2 = null;
        }
      }
    }

    // Coverage + quality check BEFORE settling: rescue missed ink lineBands or low-confidence pages via PSM.SINGLE_LINE
    const currentBestPreCov =
      pass2 && pass2.quality.qualityScore > pass1.quality.qualityScore
        ? pass2
        : pass1;
    const preCoverage = evaluateOcrCoverage({
      lineBands: pixelAnalysis.lineBands,
      blocks: currentBestPreCov.blocks,
      pageHeightPx: initialPrepared.height,
      text: currentBestPreCov.paragraphs.join("\n"),
    });

    const preferProactivePerLine =
      requestedEngine !== "tesseract-per-line" &&
      pixelAnalysis.lineBands.length >= 2 &&
      pixelAnalysis.lineBands.length <= 90 &&
      (imageLooksRtl ||
        pixelAnalysis.detectedImageScript === "mixed" ||
        pixelAnalysis.detectedImageScript === "arabic_script" ||
        !currentBestPreCov.quality.passed ||
        currentBestPreCov.confidence < 68);

    if (preCoverage.possiblyIncomplete || !currentBestPreCov.quality.passed || preferProactivePerLine) {
      // 1. Primary or selective full-line OCR using padded upscaled strips + PSM.SINGLE_LINE
      const rescueSourcePrepared =
        currentBestPreCov.metricProfile === primaryProfile
          ? initialPrepared
          : await getPrepared(currentBestPreCov.metricProfile, "soft_contrast");
      const sourceBands =
        currentBestPreCov.metricProfile === primaryProfile
          ? pixelAnalysis.lineBands
          : rescueSourcePrepared.analysis.lineBands;
      if (sourceBands.length >= 2) {
        try {
          let targetBands = sourceBands;
          if (
            !preferProactivePerLine &&
            preCoverage.possiblyIncomplete &&
            preCoverage.missingRegions.length > 0
          ) {
            const missed = sourceBands.filter((b) => {
              const y0Pct = (b.y0 / Math.max(1, rescueSourcePrepared.height)) * 100;
              const y1Pct = (b.y1 / Math.max(1, rescueSourcePrepared.height)) * 100;
              return preCoverage.missingRegions.some(
                (r) => Math.min(y1Pct + 1.5, r.y1Pct) > Math.max(y0Pct - 1.5, r.y0Pct)
              );
            });
            if (missed.length > 0 && missed.length <= sourceBands.length) {
              targetBands = missed;
            }
          }
          if (targetBands.length <= 90) {
            const perLineRes = await runPerLineCandidate(
              currentBestPreCov.bundle,
              currentBestPreCov.metricProfile,
              targetBands,
              "tesseract-per-line"
            );
            if (perLineRes && perLineRes.paragraphs.length > 0) {
              const perLineClean =
                !perLineRes.quality.failureReasons.includes("excessive_short_fragments") &&
                !perLineRes.quality.failureReasons.includes("line_noise_explosion");
              const isFullBandRun = targetBands.length >= Math.max(1, sourceBands.length - 1);

              if (
                isFullBandRun &&
                perLineClean &&
                ((!currentBestPreCov.quality.passed && perLineRes.quality.passed) ||
                  (perLineRes.quality.passed &&
                    perLineRes.quality.qualityScore >= currentBestPreCov.quality.qualityScore - 2) ||
                  perLineRes.quality.qualityScore > currentBestPreCov.quality.qualityScore ||
                  (perLineRes.quality.qualityScore >= currentBestPreCov.quality.qualityScore - 2 &&
                    perLineRes.blocks.length >= currentBestPreCov.blocks.length))
              ) {
                pass2 = perLineRes;
              } else {
                const nonOverlappingRescued = perLineRes.blocks.filter(
                  (rb) =>
                    !currentBestPreCov.blocks.some(
                      (pb) =>
                        Math.max(0, Math.min(pb.bbox.y1, rb.bbox.y1) - Math.max(pb.bbox.y0, rb.bbox.y0)) /
                          Math.max(1e-4, Math.min(pb.bbox.y1 - pb.bbox.y0, rb.bbox.y1 - rb.bbox.y0)) >=
                        0.4
                    )
                );
                const betterOverlappingReplacements = perLineRes.blocks
                  .map((rb) => {
                    const rbMidY = (rb.bbox.y0 + rb.bbox.y1) * 0.5;
                    const overlappingCur = currentBestPreCov.blocks.filter(
                      (pb) =>
                        Math.max(0, Math.min(pb.bbox.y1, rb.bbox.y1) - Math.max(pb.bbox.y0, rb.bbox.y0)) /
                          Math.max(1e-4, Math.min(pb.bbox.y1 - pb.bbox.y0, rb.bbox.y1 - rb.bbox.y0)) >=
                        0.45
                    );
                    if (overlappingCur.length !== 1) return null;
                    const curBlock = overlappingCur[0];
                    const curScore = scoreTesseractCandidate([curBlock.text], curBlock.confidence);
                    const rbScore = scoreTesseractCandidate([rb.text], rb.confidence);
                    const curDictRes = scoreOcrQuality({
                      text: curBlock.text,
                      pageConfidence: curBlock.confidence,
                      expectedImageScript: pixelAnalysis.detectedImageScript,
                    });
                    const rbDictRes = scoreOcrQuality({
                      text: rb.text,
                      pageConfidence: rb.confidence,
                      expectedImageScript: pixelAnalysis.detectedImageScript,
                    });
                    if (
                      rb.confidence >= curBlock.confidence + 14 &&
                      rbScore >= curScore + 4 &&
                      rbDictRes.dictionaryMatchRatio >= curDictRes.dictionaryMatchRatio
                    ) {
                      return {
                        y0Norm: Math.min(curBlock.bbox.y0, rbMidY - 0.01),
                        y1Norm: Math.max(curBlock.bbox.y1, rbMidY + 0.01),
                        candidate: {
                          ...perLineRes,
                          blocks: [rb],
                          paragraphs: [rb.text],
                          rawText: rb.text,
                        } as TwoPassCandidate,
                      };
                    }
                    return null;
                  })
                  .filter((x): x is NonNullable<typeof x> => Boolean(x));

                if (nonOverlappingRescued.length > 0 || betterOverlappingReplacements.length > 0) {
                  let baseCandidate: TwoPassCandidate = currentBestPreCov;
                  if (betterOverlappingReplacements.length > 0) {
                    baseCandidate = spliceRegionBlocksIntoCandidate(
                      baseCandidate,
                      betterOverlappingReplacements
                    );
                  }
                  const combinedBlocks = [...baseCandidate.blocks, ...nonOverlappingRescued].sort(
                    (a, b) => (a.bbox.y0 + a.bbox.y1) * 0.5 - (b.bbox.y0 + b.bbox.y1) * 0.5
                  );
                  const splicedParagraphs = combinedBlocks.map((b) => b.text).filter(Boolean);
                  const splicedJoined = splicedParagraphs.join("\n\n");
                  const splicedQuality = scoreOcrQuality({
                    text: splicedJoined,
                    wordConfidences: combinedBlocks.flatMap((b) => b.words.map((w) => w.confidence)),
                    pageConfidence: baseCandidate.confidence,
                    expectedImageScript: pixelAnalysis.detectedImageScript,
                    languageHint:
                      languageHint && languageHint !== "auto" ? languageHint : undefined,
                  });
                  if (splicedQuality.qualityScore >= currentBestPreCov.quality.qualityScore) {
                    pass2 = {
                      ...currentBestPreCov,
                      blocks: combinedBlocks,
                      paragraphs: splicedParagraphs,
                      rawText: splicedJoined,
                      unfilteredRawText: splicedJoined,
                      quality: splicedQuality,
                    };
                  }
                }
              }
            }
          }
        } catch (err) {
          if (err instanceof OcrAbortedError) throw err;
        }
      }

      // 2. Fallback alternate enhancement / block retry if STILL below quality gate after per-line rescue
      const currentBestPostLine =
        pass2 && pass2.quality.qualityScore > pass1.quality.qualityScore
          ? pass2
          : pass1;
      const postLineCov = evaluateOcrCoverage({
        lineBands: pixelAnalysis.lineBands,
        blocks: currentBestPostLine.blocks,
        pageHeightPx: initialPrepared.height,
        text: currentBestPostLine.paragraphs.join("\n"),
      });

      if (!currentBestPostLine.quality.passed || postLineCov.coverageRatio < 0.72) {
        const retryCandidates: Array<{
          psm: typeof PSM.AUTO | typeof PSM.SINGLE_BLOCK | typeof PSM.SPARSE_TEXT;
          enhance: "soft_contrast" | "adaptive_binary";
          bundle: TesseractLangBundle;
          tag: string;
        }> = [
          {
            // On sparse/cover/bordered pages (<10 bands), avoid PSM.SINGLE_BLOCK forcing graphics into text lines
            psm: pixelAnalysis.lineBands.length >= 10 ? PSM.SINGLE_BLOCK : PSM.AUTO,
            enhance: "adaptive_binary",
            bundle: currentBestPostLine.bundle,
            tag: `${engineLabelForSelection(currentBestPostLine.bundle, requestedEngine)}-retry-binary`,
          },
        ];

        if (postLineCov.possiblyIncomplete && pixelAnalysis.lineBands.length === 0) {
          retryCandidates.push({
            psm: PSM.SPARSE_TEXT,
            enhance: "soft_contrast",
            bundle: currentBestPostLine.bundle,
            tag: `${engineLabelForSelection(currentBestPostLine.bundle, requestedEngine)}-cov-sparse`,
          });
        }

        for (const rc of retryCandidates) {
          try {
            assertNotAborted();
            const retryPass = await runPass(
              rc.bundle,
              currentBestPostLine.metricProfile,
              rc.psm,
              rc.tag,
              rc.enhance
            );
            const retryCov = evaluateOcrCoverage({
              lineBands: pixelAnalysis.lineBands,
              blocks: retryPass.blocks,
              pageHeightPx: initialPrepared.height,
              text: retryPass.paragraphs.join("\n"),
            });
            // Never reward over-fragmented noise explosions (e.g. 67 lines on an 8-band cover/border page)
            const noisyBinarizedExplosion =
              !retryPass.quality.passed &&
              (retryCov.overFragmented ||
                (retryPass.quality.meanConfidence < currentBestPostLine.quality.meanConfidence - 0.06 &&
                  retryPass.metrics.wordCount > currentBestPostLine.metrics.wordCount * 1.9));
            if (noisyBinarizedExplosion) {
              continue;
            }
            const curCovBonus = postLineCov.overFragmented ? -25 : postLineCov.coverageRatio * 30;
            const retryCovBonus = retryCov.overFragmented ? -25 : retryCov.coverageRatio * 30;
            const retryRank = retryPass.quality.qualityScore + retryCovBonus;
            const curRank = currentBestPostLine.quality.qualityScore + curCovBonus;
            if (retryRank > curRank + 2) {
              if (!pass2 || pass1.quality.qualityScore <= pass2.quality.qualityScore) {
                pass1 = retryPass;
              } else {
                pass2 = retryPass;
              }
            }
          } catch (err) {
            if (err instanceof OcrAbortedError) throw err;
          }
        }

        // 2b. Ornate-frame / oval-border interior rescue:
        // If coverage is still incomplete or <= 3 lines on a bordered page, try centered interior crops
        // (both tight soft_contrast and adaptive_binary) so ornamental frames never hide or garble center text.
        const postRetryBest =
          pass2 && pass2.quality.qualityScore > pass1.quality.qualityScore
            ? pass2
            : pass1;
        const postRetryCov = evaluateOcrCoverage({
          lineBands: pixelAnalysis.lineBands,
          blocks: postRetryBest.blocks,
          pageHeightPx: initialPrepared.height,
          text: postRetryBest.paragraphs.join("\n"),
        });
        if (
          (postRetryCov.possiblyIncomplete ||
            !postRetryBest.quality.passed ||
            postRetryBest.metrics.lineCount <= 3) &&
          pixelAnalysis.lineBands.length >= 2 &&
          pixelAnalysis.lineBands.length <= 16
        ) {
          const interiorBoxes: Array<{
            enhance: "soft_contrast" | "adaptive_binary";
            x0r: number;
            y0r: number;
            x1r: number;
            y1r: number;
          }> = [
            { enhance: "soft_contrast", x0r: 0.22, y0r: 0.18, x1r: 0.78, y1r: 0.82 },
            { enhance: "adaptive_binary", x0r: 0.18, y0r: 0.14, x1r: 0.82, y1r: 0.86 },
          ];
          for (const box of interiorBoxes) {
            try {
              const curBest =
                pass2 && pass2.quality.qualityScore > pass1.quality.qualityScore
                  ? pass2
                  : pass1;
              const preparedBox = await getPrepared(
                curBest.metricProfile,
                box.enhance
              );
              const interiorRes = await runRegionOcrPass(
                preparedBox,
                {
                  x0: Math.round(preparedBox.width * box.x0r),
                  y0: Math.round(preparedBox.height * box.y0r),
                  x1: Math.round(preparedBox.width * box.x1r),
                  y1: Math.round(preparedBox.height * box.y1r),
                },
                curBest.bundle,
                curBest.metricProfile,
                PSM.AUTO,
                `${engineLabelForSelection(curBest.bundle, requestedEngine)}-frame-interior`
              );
              if (
                interiorRes &&
                interiorRes.paragraphs.length > 0 &&
                (interiorRes.quality.passed ||
                  interiorRes.quality.qualityScore >= curBest.quality.qualityScore) &&
                (!curBest.quality.passed ||
                  interiorRes.metrics.lineCount > curBest.metrics.lineCount ||
                  interiorRes.quality.qualityScore > curBest.quality.qualityScore + 2)
              ) {
                if (!pass2 || pass1.quality.qualityScore <= pass2.quality.qualityScore) {
                  pass1 = interiorRes;
                } else {
                  pass2 = interiorRes;
                }
                if (interiorRes.quality.passed && interiorRes.metrics.lineCount >= 2) {
                  break;
                }
              }
            } catch (err) {
              if (err instanceof OcrAbortedError) throw err;
            }
          }
        }
      }
    }

    // 1. Two-Column RTL layout routing (e.g. Table of Contents or dual-column pages)
    if (
      requestedEngine === "auto" &&
      pixelAnalysis.hasTwoColumns &&
      pixelAnalysis.columnSplitX &&
      initialPrepared.width >= 300 &&
      isPureRtlBundle(primaryBundle)
    ) {
      try {
        const splitX = pixelAnalysis.columnSplitX;
        const headerBottom = Math.round(initialPrepared.height * 0.14);
        const headerBands = pixelAnalysis.lineBands.filter((b) => b.y1 <= headerBottom);
        const hasFullWidthHeader = headerBands.some(
          (b) => b.x0 < splitX - initialPrepared.width * 0.1 && b.x1 > splitX + initialPrepared.width * 0.1
        );
        const bodyTopY = hasFullWidthHeader
          ? Math.min(
              Math.round(initialPrepared.height * 0.25),
              Math.max(...headerBands.map((b) => b.y1)) + 4
            )
          : 0;

        const regionsToScan: Array<{ rect: { x0: number; y0: number; x1: number; y1: number }; tag: string }> = [];
        if (hasFullWidthHeader && bodyTopY >= 24) {
          regionsToScan.push({
            rect: { x0: 0, y0: 0, x1: initialPrepared.width, y1: bodyTopY },
            tag: `${engineLabelForSelection(primaryBundle, requestedEngine)}-col-header`,
          });
        }
        // RTL reading order: Right column first, then Left column
        regionsToScan.push({
          rect: {
            x0: Math.max(0, splitX - 4),
            y0: bodyTopY,
            x1: initialPrepared.width,
            y1: initialPrepared.height,
          },
          tag: `${engineLabelForSelection(primaryBundle, requestedEngine)}-col-right`,
        });
        regionsToScan.push({
          rect: {
            x0: 0,
            y0: bodyTopY,
            x1: Math.min(initialPrepared.width, splitX + 4),
            y1: initialPrepared.height,
          },
          tag: `${engineLabelForSelection(primaryBundle, requestedEngine)}-col-left`,
        });

        const colResults: PassResult[] = [];
        for (const reg of regionsToScan) {
          const res = await runRegionOcrPass(
            initialPrepared,
            reg.rect,
            primaryBundle,
            primaryProfile,
            PSM.SINGLE_BLOCK,
            reg.tag
          );
          if (res && res.paragraphs.length > 0) {
            colResults.push(res);
          }
        }
        if (colResults.length >= 2) {
          const mergedParagraphs = colResults.flatMap((c) => c.paragraphs);
          const mergedBlocks = colResults.flatMap((c) => c.blocks);
          const meanConf =
            colResults.reduce((s, c) => s + c.confidence, 0) / colResults.length;
          const colJoined = mergedParagraphs.join("\n\n");
          const colQuality = scoreOcrQuality({
            text: colJoined,
            wordConfidences: mergedBlocks.flatMap((b) => b.words.map((w) => w.confidence)),
            pageConfidence: meanConf,
            expectedImageScript: pixelAnalysis.detectedImageScript,
            languageHint:
              languageHint && languageHint !== "auto" ? languageHint : undefined,
          });
          if (
            colQuality.qualityScore >= pass1.quality.qualityScore - 4 ||
            colQuality.dictionaryMatchRatio >= pass1.quality.dictionaryMatchRatio
          ) {
            pass1 = {
              bundle: primaryBundle,
              metricProfile: primaryProfile,
              confidence: meanConf,
              rawText: colJoined,
              unfilteredRawText: colResults.map((c) => c.unfilteredRawText).join("\n\n"),
              paragraphs: mergedParagraphs,
              blocks: mergedBlocks,
              metrics: {
                ...pass1.metrics,
                lineCount: mergedBlocks.reduce((s, b) => s + (b.lines?.length || 1), 0),
                wordCount: mergedBlocks.reduce((s, b) => s + b.words.length, 0),
                meanWordConfidence: meanConf,
              },
              quality: colQuality,
              skippedLines: colResults.flatMap((c) => c.skippedLines),
              psmUsed: Number(PSM.SINGLE_BLOCK),
              enhanceMode: "soft_contrast",
            };
            pass2 = null;
            layoutMode = "two_column";
            columnCount = 2;
          }
        }
      } catch (err) {
        if (err instanceof OcrAbortedError) throw err;
      }
    }

    // 2. Mixed Urdu Nastaliq + Arabic Quran/Hadith region routing (e.g. dense vocalized Naskh ayat inside Urdu prose)
    const arabicTargetWinner =
      pass2 && pass2.quality.qualityScore > pass1.quality.qualityScore
        ? pass2
        : pass1;
    const targetIsSevereNoise =
      !arabicTargetWinner.quality.passed &&
      (arabicTargetWinner.quality.meanConfidence < 0.28 ||
        arabicTargetWinner.quality.failureReasons.includes("line_noise_explosion") ||
        arabicTargetWinner.quality.failureReasons.includes("excessive_short_fragments"));
    if (
      requestedEngine === "auto" &&
      layoutMode !== "two_column" &&
      !targetIsSevereNoise &&
      (arabicTargetWinner.bundle === "urd" || arabicTargetWinner.bundle === "urd+eng")
    ) {
      try {
        // Detect contiguous regions of Arabic Naskh text either via per-line OCR harakat/script cues or pixel Naskh bands
        const baseLines = arabicTargetWinner.blocks
          .flatMap((b) =>
            b.lines && b.lines.length > 0
              ? b.lines
              : [{ text: b.text, confidence: b.confidence, bbox: b.bbox, words: b.words }]
          )
          .sort((a, b) => a.bbox.y0 - b.bbox.y0);

        const ARABIC_FORMULA_RE =
          /(?:الحمد\s*ل[لہ]ه|لا\s*[اإأ]ل[ہه]\s*[اإ]لا\s*الل[ہه]|رسول\s*الل[ہه]|وعل[ىی]\s*[آا]ل[ہه]|يوم\s*الدين|[أا]ما\s*بعد|لقد\s*كان|أش[ہه]د\s*[أا]ن|عبده\s*ورسول[ہه]|الرحم[نٰ]\s*الرحيم|صل[ىی]\s*الل[ہه]|المبعوث|رحم[ةہ]\s*للعالمین|رسول\s*الہد[ىی]|طریق\s*النجا[ةہ]|وعل[ىی]\s*[آا]ل[ہه]\s*وصحب[ہه]|کنتم\s*خیر|ت[أا]مرون\s*بالمعروف|تومنون\s*بالل[ہه])/;

        const rawRegions: Array<{ y0Norm: number; y1Norm: number }> = [];
        let runStartIdx = -1;
        for (let i = 0; i < baseLines.length; i++) {
          const lineTxt = baseLines[i].text;
          const strictUrdu = (lineTxt.match(STRICT_URDU_GLYPH_RE) || []).length;
          const harakat = (lineTxt.match(/[\u064B-\u0652\u0670]/g) || []).length;
          const pureAr = (lineTxt.match(PURE_ARABIC_GLYPH_RE) || []).length;
          const ltrMidY =
            (baseLines[i].bbox.y0 + baseLines[i].bbox.y1) * 0.5 * initialPrepared.height;
          const matchingBand = pixelAnalysis.lineBands.find(
            (b) => ltrMidY >= b.y0 - 8 && ltrMidY <= b.y1 + 8
          );
          const hasArabicFormula = ARABIC_FORMULA_RE.test(lineTxt);
          const isArabicCue =
            (strictUrdu <= 2 &&
              (harakat >= 2 ||
                hasArabicFormula ||
                (pureAr >= 1 && lineTxt.length >= 14))) ||
            (matchingBand?.likelyFontStyle === "naskh" &&
              strictUrdu <= 2 &&
              lineTxt.length >= 10);

          if (isArabicCue) {
            if (runStartIdx === -1) runStartIdx = i;
          } else if (runStartIdx !== -1) {
            if (i - runStartIdx >= 2) {
              rawRegions.push({
                y0Norm: baseLines[runStartIdx].bbox.y0,
                y1Norm: baseLines[i - 1].bbox.y1,
              });
            }
            runStartIdx = -1;
          }
        }
        if (runStartIdx !== -1 && baseLines.length - runStartIdx >= 2) {
          rawRegions.push({
            y0Norm: baseLines[runStartIdx].bbox.y0,
            y1Norm: baseLines[baseLines.length - 1].bbox.y1,
          });
        }

        // Also detect contiguous pixel Naskh bands (e.g. 2+ line Quranic ayat at bottom or uncaptured middle Khutbah)
        const naskhBands = pixelAnalysis.lineBands.filter((b) => b.likelyFontStyle === "naskh");
        if (
          naskhBands.length >= 2 &&
          naskhBands.length < pixelAnalysis.lineBands.length * 0.88
        ) {
          let startBand = -1;
          const pushPixelSpan = (fromIdx: number, toIdx: number) => {
            if (toIdx - fromIdx + 1 < 2) return;
            const py0 = pixelAnalysis.lineBands[fromIdx].y0 / Math.max(1, initialPrepared.height);
            const py1 = pixelAnalysis.lineBands[toIdx].y1 / Math.max(1, initialPrepared.height);
            const overlapsExisting = rawRegions.some(
              (r) => Math.min(r.y1Norm, py1) > Math.max(r.y0Norm, py0)
            );
            if (!overlapsExisting) {
              rawRegions.push({ y0Norm: py0, y1Norm: py1 });
            }
          };
          for (let i = 0; i < pixelAnalysis.lineBands.length; i++) {
            if (pixelAnalysis.lineBands[i].likelyFontStyle === "naskh") {
              if (startBand === -1) startBand = i;
            } else if (startBand !== -1) {
              pushPixelSpan(startBand, i - 1);
              startBand = -1;
            }
          }
          if (startBand !== -1) {
            pushPixelSpan(startBand, pixelAnalysis.lineBands.length - 1);
          }
        }

        rawRegions.sort((a, b) => a.y0Norm - b.y0Norm);

        // Merge closely adjacent Arabic regions and process up to 4 blocks
        const mergedRegions: Array<{ y0Norm: number; y1Norm: number }> = [];
        for (const reg of rawRegions) {
          if (reg.y1Norm - reg.y0Norm < 0.038) continue;
          const prev = mergedRegions[mergedRegions.length - 1];
          if (prev && reg.y0Norm - prev.y1Norm <= 0.025) {
            prev.y1Norm = Math.max(prev.y1Norm, reg.y1Norm);
          } else {
            mergedRegions.push({ ...reg });
          }
        }

        if (mergedRegions.length > 0) {
          const naskhPrepared = await getPrepared("naskh", "soft_contrast");
          const uncroppedH =
            initialPrepared.coordTransform.uncroppedH || initialPrepared.height;
          const replacements: Array<{
            y0Norm: number;
            y1Norm: number;
            candidate: TwoPassCandidate;
          }> = [];

          for (const reg of mergedRegions.slice(0, 4)) {
            const cropY0 = Math.max(
              0,
              Math.round(reg.y0Norm * uncroppedH - naskhPrepared.coordTransform.offsetY) - 10
            );
            const cropY1 = Math.min(
              naskhPrepared.height,
              Math.round(reg.y1Norm * uncroppedH - naskhPrepared.coordTransform.offsetY) + 10
            );
            let araRes = await runRegionOcrPass(
              naskhPrepared,
              { x0: 0, y0: cropY0, x1: naskhPrepared.width, y1: cropY1 },
              "ara",
              "naskh",
              PSM.SINGLE_BLOCK,
              "tesseract-arabic-region"
            );
            if (!araRes || araRes.paragraphs.length === 0 || araRes.confidence < 35) {
              const naskhBinPrepared = await getPrepared("naskh", "adaptive_binary");
              const binY0 = Math.max(
                0,
                Math.round(reg.y0Norm * uncroppedH - naskhBinPrepared.coordTransform.offsetY) - 10
              );
              const binY1 = Math.min(
                naskhBinPrepared.height,
                Math.round(reg.y1Norm * uncroppedH - naskhBinPrepared.coordTransform.offsetY) + 10
              );
              const araBinRes = await runRegionOcrPass(
                naskhBinPrepared,
                { x0: 0, y0: binY0, x1: naskhBinPrepared.width, y1: binY1 },
                "ara",
                "naskh",
                PSM.SINGLE_BLOCK,
                "tesseract-arabic-region-bin"
              );
              if (
                araBinRes &&
                araBinRes.paragraphs.length > 0 &&
                (!araRes ||
                  araRes.paragraphs.length === 0 ||
                  scoreTesseractCandidate(araBinRes.paragraphs, araBinRes.confidence) >
                    scoreTesseractCandidate(araRes.paragraphs, araRes.confidence))
              ) {
                araRes = araBinRes;
              }
            }
            if (!araRes || araRes.paragraphs.length === 0) continue;

            const origRegionText = baseLines
              .filter((l) => {
                const mid = (l.bbox.y0 + l.bbox.y1) * 0.5;
                return mid >= reg.y0Norm - 0.006 && mid <= reg.y1Norm + 0.006;
              })
              .map((l) => l.text);
            const origJoined = origRegionText.join(" ");
            const araJoined = araRes.paragraphs.join(" ");
            // Skip replacing if region actually contains strongly Urdu-specific syntax ("میں", "ہیں", "کے", "نے", "ہے")
            const urdFuncHits = (
              origJoined.match(/(?:^|\s)(?:میں|ہیں|ہے|کے|کی|کا|کو|نے|سے|پر|اور|تھا|تھی|تھے)(?=\s|$)/g) ||
              []
            ).length;
            if (urdFuncHits >= 3) continue;

            const origCandScore = scoreTesseractCandidate(
              origRegionText,
              arabicTargetWinner.confidence
            );
            const araCandScore = scoreTesseractCandidate(
              araRes.paragraphs,
              araRes.confidence
            );
            const araHarakatCount = (araJoined.match(/[\u064B-\u0652]/g) || []).length;
            const origHarakatCount = (origJoined.match(/[\u064B-\u0652]/g) || []).length;
            const araHasRichArabic =
              araHarakatCount > origHarakatCount ||
              (araJoined.match(/[\u0623\u0625\u0629\u0649]/g) || []).length >
                (origJoined.match(/[\u0623\u0625\u0629\u0649]/g) || []).length;

            if (
              araCandScore >= origCandScore - 1 ||
              (araHasRichArabic && araRes.quality.qualityScore >= arabicTargetWinner.quality.qualityScore - 6)
            ) {
              replacements.push({
                y0Norm: reg.y0Norm,
                y1Norm: reg.y1Norm,
                candidate: araRes,
              });
            }
          }

          if (replacements.length > 0) {
            const spliced = spliceRegionBlocksIntoCandidate(
              arabicTargetWinner,
              replacements
            );
            const splicedQuality = scoreOcrQuality({
              text: spliced.paragraphs.join("\n\n"),
              wordConfidences: spliced.blocks.flatMap((b) =>
                b.words.map((w) => w.confidence)
              ),
              pageConfidence: spliced.confidence,
              expectedImageScript: pixelAnalysis.detectedImageScript,
              languageHint:
                languageHint && languageHint !== "auto" ? languageHint : undefined,
            });
            const updatedArabicWinner = {
              ...arabicTargetWinner,
              ...spliced,
              quality: splicedQuality,
              skippedLines: arabicTargetWinner.skippedLines,
              unfilteredRawText: spliced.rawText,
              psmUsed: arabicTargetWinner.psmUsed,
              enhanceMode: arabicTargetWinner.enhanceMode,
            };
            if (arabicTargetWinner === pass2 && pass2) {
              pass2 = updatedArabicWinner;
            } else {
              pass1 = updatedArabicWinner;
            }
            arabicRegionCount = replacements.length;
            layoutMode = "mixed_script_regions";
          }
        }
      } catch (err) {
        if (err instanceof OcrAbortedError) throw err;
      }
    }

    // 2b. Inline English line rescue on Urdu/Arabic pages (e.g. "Registration number 4371 Copyright", DOIs, emails)
    // Without polluting RTL prose lines via urd+eng, re-OCR only isolated garbled/Latin-like lines with `eng`.
    const engTargetWinner =
      pass2 && pass2.quality.qualityScore > pass1.quality.qualityScore
        ? pass2
        : pass1;
    const engTargetIsSevereNoise =
      !engTargetWinner.quality.passed &&
      (engTargetWinner.quality.meanConfidence < 0.3 ||
        engTargetWinner.quality.failureReasons.includes("line_noise_explosion") ||
        engTargetWinner.quality.failureReasons.includes("excessive_short_fragments"));
    if (
      requestedEngine === "auto" &&
      layoutMode !== "two_column" &&
      !engTargetIsSevereNoise &&
      isPureRtlBundle(engTargetWinner.bundle)
    ) {
      try {
        const rtlLines = engTargetWinner.blocks
          .flatMap((b) =>
            b.lines && b.lines.length > 0
              ? b.lines
              : [{ text: b.text, confidence: b.confidence, bbox: b.bbox, words: b.words }]
          )
          .sort((a, b) => a.bbox.y0 - b.bbox.y0);

        const suspectEngLines = rtlLines
          .filter((l) => {
            const txt = l.text.trim();
            if (!txt || txt.length < 6 || txt.length > 90) return false;
            // Ignore bottom page margin lines below 93% (e.g. URL watermarks) unless already unmasked
            const midY = (l.bbox.y0 + l.bbox.y1) * 0.5;
            if (midY < 0.05 || midY > 0.93) return false;
            const digitsOrSymbols = (txt.match(/[0-9\u0660-\u0669\u06F0-\u06F9؛٭]/g) || []).length;
            const bareLetters = txt.replace(/[^\p{L}]/gu, "");
            const tokens = txt.split(/\s+/).filter(Boolean);
            const hasLatin = /[A-Za-z]{3,}/.test(txt);
            const shortNoise = tokens.filter((t) => t.replace(/[^\p{L}]/gu, "").length <= 2).length;
            return (
              hasLatin ||
              (digitsOrSymbols >= 4 && bareLetters.length < txt.length * 0.55) ||
              (l.confidence < 38 && shortNoise >= Math.max(2, Math.ceil(tokens.length * 0.6)))
            );
          })
          .slice(0, 3);

        if (suspectEngLines.length > 0) {
          const engPrepared = await getPrepared("naskh", "soft_contrast");
          const uncroppedH = initialPrepared.coordTransform.uncroppedH || initialPrepared.height;
          const engReplacements: Array<{
            y0Norm: number;
            y1Norm: number;
            candidate: TwoPassCandidate;
          }> = [];

          for (const sl of suspectEngLines) {
            const cropY0 = Math.max(
              0,
              Math.round(sl.bbox.y0 * uncroppedH - engPrepared.coordTransform.offsetY) - 10
            );
            const cropY1 = Math.min(
              engPrepared.height,
              Math.round(sl.bbox.y1 * uncroppedH - engPrepared.coordTransform.offsetY) + 10
            );
            const engRes = await runRegionOcrPass(
              engPrepared,
              { x0: 0, y0: cropY0, x1: engPrepared.width, y1: cropY1 },
              "eng",
              "naskh",
              PSM.SINGLE_LINE,
              "tesseract-eng-region"
            );
            if (!engRes || engRes.paragraphs.length === 0) continue;
            const engText = applySafeEnglishOcrPostCorrections(
              engRes.paragraphs.join(" ").trim()
            ).text.trim();
            const engLatin = (engText.match(/[A-Za-z]/g) || []).length;
            if (
              engLatin >= 6 &&
              engRes.quality.latinScriptShare >= 0.72 &&
              engRes.quality.meanConfidence >= 0.52 &&
              engRes.quality.dictionaryMatchRatio >= 0.24
            ) {
              engReplacements.push({
                y0Norm: sl.bbox.y0,
                y1Norm: sl.bbox.y1,
                candidate: {
                  ...engRes,
                  paragraphs: [engText],
                  rawText: engText,
                  blocks: engRes.blocks.map((b, idx) =>
                    idx === 0 ? { ...b, text: engText } : b
                  ),
                },
              });
            }
          }

          if (engReplacements.length > 0) {
            const spliced = spliceRegionBlocksIntoCandidate(engTargetWinner, engReplacements);
            const splicedQuality = scoreOcrQuality({
              text: spliced.paragraphs.join("\n\n"),
              wordConfidences: spliced.blocks.flatMap((b) => b.words.map((w) => w.confidence)),
              pageConfidence: spliced.confidence,
              expectedImageScript: pixelAnalysis.detectedImageScript,
              languageHint:
                languageHint && languageHint !== "auto" ? languageHint : undefined,
            });
            const updatedTarget = {
              ...engTargetWinner,
              ...spliced,
              quality: splicedQuality,
              skippedLines: engTargetWinner.skippedLines,
              unfilteredRawText: spliced.rawText,
              psmUsed: engTargetWinner.psmUsed,
              enhanceMode: engTargetWinner.enhanceMode,
            };
            if (engTargetWinner === pass2 && pass2) {
              pass2 = updatedTarget;
            } else {
              pass1 = updatedTarget;
            }
            layoutMode = "mixed_script_regions";
          }
        }
      } catch (err) {
        if (err instanceof OcrAbortedError) throw err;
      }
    }

    const footnoteDividerNormY =
      typeof pixelAnalysis.footnoteDividerYPx === "number"
        ? mapProcessedBboxToNormalizedPage(
            {
              x0: 0,
              y0: pixelAnalysis.footnoteDividerYPx,
              x1: initialPrepared.width,
              y1: pixelAnalysis.footnoteDividerYPx + 1,
            },
            initialPrepared.width,
            initialPrepared.height,
            initialPrepared.coordTransform
          ).y0
        : undefined;

    const preferFullPerLineWinner =
      Boolean(pass2 && pass2.paragraphs.length > 0 && pass2.psmUsed === Number(PSM.SINGLE_LINE) && pass2.blocks.length >= 2) &&
      (requestedEngine === "tesseract-per-line" ||
        ((pass2!.quality.passed || !pass1.quality.passed) &&
          pass2!.quality.qualityScore >= pass1.quality.qualityScore - 2));

    const winnerFirst =
      preferFullPerLineWinner && pass2
        ? pass2
        : pass2 && pass2.quality.qualityScore > pass1.quality.qualityScore
          ? pass2
          : pass1;
    const loserCandidate =
      winnerFirst === pass1 ? pass2 : pass1;
    const winnerIsSingleLineWinner =
      winnerFirst.psmUsed === Number(PSM.SINGLE_LINE) &&
      winnerFirst.blocks.length >= 2;
    const suppressNoisyLoser =
      preferFullPerLineWinner ||
      Boolean(
        loserCandidate &&
          ((winnerIsSingleLineWinner &&
            winnerFirst.quality.qualityScore >= loserCandidate.quality.qualityScore - 2) ||
            (!loserCandidate.quality.passed &&
              (loserCandidate.quality.failureReasons.includes("line_noise_explosion") ||
                loserCandidate.quality.failureReasons.includes("excessive_short_fragments") ||
                winnerFirst.quality.qualityScore - loserCandidate.quality.qualityScore >= 14)))
      );

    const {
      paragraphs: reconciledParagraphs,
      dominantBundle,
      wordBoxes: mergedWordBoxes,
    } = reconcileTwoPassParagraphs(
      winnerFirst,
      suppressNoisyLoser ? null : loserCandidate,
      { footnoteDividerNormY }
    );

    const partitionedFinal = partitionWatermarkAndUrlLines(
      reconciledParagraphs.join("\n\n"),
      skipWatermarks
    );
    for (const s of partitionedFinal.skippedLines) {
      if (!allSkippedLines.includes(s)) allSkippedLines.push(s);
    }

    const forceRtlSanitize =
      isPureRtlBundle(dominantBundle) ||
      pixelAnalysis.detectedImageScript === "arabic_script";

    const droppedOrFlaggedItems: OcrFlaggedItem[] = [];
    for (const s of allSkippedLines) {
      droppedOrFlaggedItems.push({
        text: s,
        reason: "watermark_or_url_filter_opt_in",
        retained: false,
      });
    }

    let postCorrectionsApplied = 0;
    const learnedParagraphs = (partitionedFinal.cleanText || "")
      .split(/\n{2,}/)
      .map((p) => {
        const sanitizedRes = forceRtlSanitize
          ? sanitizeRtlOcrTextWithReport(p, { stripLatinNoise: false, repairReversed: false })
          : { text: p, flaggedItems: [] };
        for (const item of sanitizedRes.flaggedItems) {
          if (droppedOrFlaggedItems.length < 40) {
            droppedOrFlaggedItems.push(item);
          }
        }
        const pLatinCount = (sanitizedRes.text.match(/[A-Za-z]/g) || []).length;
        const pRtlCount = (sanitizedRes.text.match(/[\u0600-\u06FF]/g) || []).length;
        const isParaEnglish =
          dominantBundle === "eng" || (pLatinCount >= 6 && pLatinCount > pRtlCount * 2);
        const safePost = isParaEnglish
          ? applySafeEnglishOcrPostCorrections(sanitizedRes.text)
          : applySafeRtlOcrPostCorrections(sanitizedRes.text, {
              targetScript: isArabicPreferredBundle(dominantBundle)
                ? "ar"
                : isUrduPreferredBundle(dominantBundle)
                  ? "ur"
                  : "mixed",
            });
        postCorrectionsApplied += safePost.correctionsCount;
        return applyLearnedOcrCorrections(safePost.text, options?.bookId).text.trim();
      })
      .filter(Boolean);

    const finalJoinedText = learnedParagraphs.join("\n\n");
    const winnerCandidate = winnerFirst;
    bestWinningPsm = winnerCandidate.psmUsed;
    bestEnhanceMode = winnerCandidate.enhanceMode;

    const finalWordBoxes =
      mergedWordBoxes && mergedWordBoxes.length > 0
        ? mergedWordBoxes
        : extractWordBoxesFromBlocks(winnerCandidate.blocks);

    for (const wb of finalWordBoxes || []) {
      if (wb.lowConfidence && droppedOrFlaggedItems.length < 40) {
        droppedOrFlaggedItems.push({
          text: wb.text,
          reason: `low_confidence (${wb.confidence ?? 0}%)`,
          retained: true,
        });
      }
    }

    const finalCoverage = evaluateOcrCoverage({
      lineBands: pixelAnalysis.lineBands,
      blocks: winnerCandidate.blocks,
      pageHeightPx: initialPrepared.height,
      text: finalJoinedText,
    });

    const finalQuality = scoreOcrQuality({
      text: finalJoinedText,
      wordConfidences: winnerCandidate.blocks.flatMap((b) =>
        b.words.map((w) => w.confidence)
      ),
      pageConfidence: winnerCandidate.confidence,
      expectedImageScript: pixelAnalysis.detectedImageScript,
      languageHint:
        languageHint && languageHint !== "auto" ? languageHint : undefined,
      expectedLineBands: pixelAnalysis.lineBands.length,
      recognizedLines: finalCoverage.recognizedLines,
    });

    const effectiveHint: LanguageCode =
      normalizedHint && normalizedHint !== "mixed"
        ? normalizedHint
        : isArabicPreferredBundle(dominantBundle)
          ? "ar"
          : isUrduPreferredBundle(dominantBundle)
            ? normalizedHint === "mixed"
              ? "mixed"
              : "ur"
            : "en";

    const elapsedMs = Math.max(1, Date.now() - ocrStartMs);

    const diagnostics: OcrDiagnostics = {
      detectedImageScript: pixelAnalysis.detectedImageScript,
      imageScriptScores: {
        arabic: pixelAnalysis.arabicScriptScore,
        latin: pixelAnalysis.latinScriptScore,
        dotShare: pixelAnalysis.dotComponentShare,
        wideLigatureShare: pixelAnalysis.wideLigatureShare,
      },
      chosenEngine: engineLabelForSelection(
        dominantBundle,
        requestedEngine,
        winnerIsSingleLineWinner
      ),
      chosenModel: modelLabelForBundle(dominantBundle),
      chosenLanguage: dominantBundle,
      qualityScore: finalQuality.qualityScore,
      meanConfidence: finalQuality.meanConfidence,
      dictionaryMatchRatio: finalQuality.dictionaryMatchRatio,
      scriptConsistency: finalQuality.scriptConsistency,
      charPlausibility: finalQuality.charPlausibility,
      passedGate: finalQuality.passed,
      watermarkMasked:
        Boolean(skipWatermarks && pixelAnalysis.maskedBands.length > 0) ||
        allSkippedLines.length > 0,
      maskedBands: pixelAnalysis.maskedBands,
      skippedLines: allSkippedLines.slice(0, 12),
      droppedOrFlaggedItems,
      coverageRatio: finalCoverage.coverageRatio,
      expectedLineBands: finalCoverage.expectedLineBands,
      recognizedLines: finalCoverage.recognizedLines,
      possiblyIncomplete: finalCoverage.possiblyIncomplete,
      psm: bestWinningPsm,
      enhanceMode: bestEnhanceMode,
      workerSlots: getOcrWorkerPoolSize(),
      rawOcrText: winnerCandidate.unfilteredRawText.slice(0, 24000),
      finalText: finalJoinedText.slice(0, 24000),
      elapsedMs,
      pageWidthPx: initialPrepared.coordTransform.uncroppedW || initialPrepared.width,
      pageHeightPx: initialPrepared.coordTransform.uncroppedH || initialPrepared.height,
      layoutMode,
      columnCount,
      footnoteDetected: typeof footnoteDividerNormY === "number",
      arabicRegionCount,
      postCorrectionsApplied,
      attemptHistory,
      failureReason: finalQuality.passed
        ? undefined
        : finalQuality.failureReasons.join(", "),
      timestamp: Date.now(),
    };

    if (!finalQuality.passed || !finalJoinedText) {
      return {
        paragraphs: learnedParagraphs.map((p) => ({
          text: p,
          language: detectLanguage(p, effectiveHint),
        })),
        detectedPrimaryLanguage: effectiveHint,
        notes:
          finalQuality.failureReasons.length > 0
            ? `OCR quality low (${finalQuality.failureReasons.join(", ")}) — retry, pick language, crop, or edit.`
            : "OCR quality low — please review or retry.",
        ocrStatus: "low_quality",
        confidence: finalQuality.meanConfidence,
        engine: diagnostics.chosenEngine,
        diagnostics,
        wordBoxes: finalWordBoxes,
      };
    }

    const paragraphs = learnedParagraphs.map((p) => ({
      text: p,
      language: detectLanguage(p, effectiveHint),
    }));

    return {
      paragraphs,
      detectedPrimaryLanguage: finalJoinedText
        ? detectLanguage(finalJoinedText, effectiveHint)
        : effectiveHint,
      notes: finalCoverage.possiblyIncomplete
        ? `Possibly incomplete scan (${Math.round(finalCoverage.coverageRatio * 100)}% coverage) — tap Rescan if lines are missing.`
        : pass2
          ? "Scanned offline with Two-Pass Nastaliq/Naskh OCR."
          : "Scanned offline with On-Device Tesseract OCR.",
      ocrStatus: "done",
      confidence: finalQuality.meanConfidence,
      engine: diagnostics.chosenEngine,
      diagnostics,
      wordBoxes: finalWordBoxes,
    };
  } finally {
    options?.signal?.removeEventListener("abort", onExternalAbort);
    activeOcrJobs.delete(jobId);
  }
}

export async function rescanPageOnDevice(
  imageDataUrl: string,
  languageHint?: LanguageCode | OcrLanguageOverride,
  options?: {
    engine?: OcrEngineId;
    skipWatermarksAndUrls?: boolean;
    bookId?: string;
  }
): Promise<{
  text: string;
  notes?: string;
  language: LanguageCode;
  ocrStatus?: BookPage["ocrStatus"];
  confidence?: number;
  engine?: string;
  diagnostics?: OcrDiagnostics;
  wordBoxes?: BookPage["ocrWordBoxes"];
}> {
  const result = await runOnDeviceTesseractOcr(imageDataUrl, languageHint, options);
  const text = result.paragraphs.map((p) => p.text).join("\n\n");
  return {
    text,
    notes: result.notes,
    language: result.detectedPrimaryLanguage,
    ocrStatus: result.ocrStatus,
    confidence: result.confidence,
    engine: result.engine,
    diagnostics: result.diagnostics,
    wordBoxes: result.wordBoxes,
  };
}

export async function fileToPreviewDataUrl(
  file: File,
  maxDim = 1800
): Promise<string> {
  return await new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(
        new Error(
          "Could not decode this image format. Please choose a JPG, PNG, or WebP photo."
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
          const isPngLike =
            file.type === "image/png" ||
            file.name.toLowerCase().endsWith(".png") ||
            w * h <= 4_500_000;
          resolve(isPngLike ? canvas.toDataURL("image/png") : canvas.toDataURL("image/jpeg", 0.95));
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
  extractedText: string,
  rawItems?: TextItemLike[]
): Promise<boolean> {
  if (rawItems && inspectPdfTextLayerCorruption(rawItems).isCorrupted) {
    return true;
  }
  if (isSparseOrWatermarkText(extractedText)) return true;
  if (isLikelyOcrGibberish(extractedText)) return true;

  const strangeSymbolRatio =
    (
      extractedText.match(/[^\p{L}\p{N}\s.,!?;:'"()،۔؟؛«»\-–—/]/gu) || []
    ).length / Math.max(1, extractedText.length);
  if (strangeSymbolRatio > 0.14) return true;

  const bodyOnly = stripWatermarksAndUrls(extractedText);
  const bodyLetters = (bodyOnly.match(/[\p{L}]/gu) || []).length;
  const bodyWords = bodyOnly
    ? bodyOnly.split(/\s+/).filter((w) => w.length >= 2).length
    : 0;

  if (bodyLetters < 260 || bodyWords < 45) {
    if (await pageHasEmbeddedImage(page)) {
      return true;
    }
  }

  const rtlCharCount = (bodyOnly.match(/[\u0600-\u06FF]/g) || []).length;
  if (rtlCharCount >= 20) {
    const q = scoreOcrQuality({ text: bodyOnly, pageConfidence: 76 });
    if (!q.passed && q.dictionaryMatchRatio < 0.12 && (await pageHasEmbeddedImage(page))) {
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
  width?: number;
  fontName?: string;
}

function reconstructPdfPageLines(items: TextItemLike[]): string {
  if (!items || items.length === 0) return "";
  const lines: Array<{
    y: number;
    items: Array<{ x: number; w: number; str: string }>;
  }> = [];

  for (const item of items) {
    if (!item.str) continue;
    const x = item.transform?.[4] ?? 0;
    const y = item.transform?.[5] ?? 0;
    const w = typeof item.width === "number" ? item.width : 0;
    let targetLine = lines.find((l) => Math.abs(l.y - y) < 4.5);
    if (!targetLine) {
      targetLine = { y, items: [] };
      lines.push(targetLine);
    }
    targetLine.items.push({ x, w, str: item.str });
  }

  lines.sort((a, b) => b.y - a.y);

  const lineStrings = lines.map((line) => {
    const joinedRaw = line.items.map((i) => i.str).join("");
    const rtlCount = (joinedRaw.match(/[\u0600-\u06FF]/g) || []).length;
    const latinCount = (joinedRaw.match(/[A-Za-z]/g) || []).length;

    const buildFromItems = (seq: typeof line.items) => {
      let built = "";
      for (let idx = 0; idx < seq.length; idx++) {
        const cur = seq[idx];
        if (!built) {
          built = cur.str;
          continue;
        }
        const prev = seq[idx - 1];
        const gap = cur.x - (prev.x + prev.w);
        const needsSpace =
          !/\s$/.test(built) &&
          !/^\s/.test(cur.str) &&
          (prev.w <= 0 || gap > 1.8 || /[\u0600-\u06FF]/.test(cur.str));
        built += (needsSpace ? " " : "") + cur.str;
      }
      return cleanPdfExtractedText(repairReversedRtlLine(built.replace(/\s+/g, " ").trim()));
    };

    if (latinCount >= rtlCount) {
      return buildFromItems([...line.items].sort((a, b) => a.x - b.x));
    }
    const rawStr = buildFromItems(line.items);
    if (line.items.length >= 3) {
      const descStr = buildFromItems([...line.items].sort((a, b) => b.x - a.x));
      if (scoreTesseractCandidate([descStr], 75) > scoreTesseractCandidate([rawStr], 75) + 8) {
        return descStr;
      }
    }
    return rawStr;
  });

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

  return cleanPdfExtractedText(paragraphs.join("\n\n"));
}

export async function inspectSinglePdfPageText(
  page: pdfjsLib.PDFPageProxy
): Promise<{ text: string; needsOcr: boolean }> {
  const textContent = await withTimeout(
    page.getTextContent(),
    PDF_PAGE_OP_TIMEOUT_MS,
    `PDF text layer (page ${page.pageNumber})`
  );
  const rawItems = textContent.items as TextItemLike[];
  const corruption = inspectPdfTextLayerCorruption(rawItems);
  if (corruption.isCorrupted) {
    return {
      text: "",
      needsOcr: true,
    };
  }
  const extractedText = reconstructPdfPageLines(rawItems);
  const needsOcr = await withTimeout(
    pageNeedsOcr(page, extractedText, rawItems),
    PDF_PAGE_OP_TIMEOUT_MS,
    `PDF image check (page ${page.pageNumber})`
  );
  return {
    text: needsOcr ? "" : extractedText,
    needsOcr,
  };
}

export async function renderPdfPageToDataUrl(
  page: pdfjsLib.PDFPageProxy,
  maxWidth = 2400
): Promise<string> {
  const baseViewport = page.getViewport({ scale: 1.0 });
  const targetScale = Math.min(
    4.2,
    Math.max(2.0, maxWidth / Math.max(1, baseViewport.width))
  );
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

    await withTimeout(
      page.render({
        canvasContext: ctx,
        viewport,
        canvas,
        background: "#FFFFFF",
      }).promise,
      PDF_PAGE_OP_TIMEOUT_MS,
      `PDF render (page ${page.pageNumber})`
    );

    return canvas.toDataURL("image/png");
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

function resolveZipRelativePath(baseFilePath: string, href: string): string {
  const cleanHref = decodeURIComponent(href.split("#")[0].split("?")[0]);
  if (!baseFilePath.includes("/")) return cleanHref.replace(/^\/+/, "");
  const baseDir = baseFilePath.slice(0, baseFilePath.lastIndexOf("/") + 1);
  const parts = (baseDir + cleanHref).split("/");
  const resolved: string[] = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") resolved.pop();
    else resolved.push(part);
  }
  return resolved.join("/");
}

function htmlToCleanParagraphText(html: string): {
  title: string;
  text: string;
} {
  // Works reliably both in Browser (DOMParser) and Node tests (regex fallback)
  let title = "";
  const titleMatch = html.match(/<(?:title|h1|h2)[^>]*>([\s\S]*?)<\/(?:title|h1|h2)>/i);
  if (titleMatch) {
    title = titleMatch[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  }

  let bodyHtml = html;
  const bodyMatch = html.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
  if (bodyMatch) bodyHtml = bodyMatch[1];

  const stripped = bodyHtml
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<(?:br|hr)\s*\/?>/gi, "\n")
    .replace(/<\/(?:p|div|h1|h2|h3|h4|h5|h6|li|blockquote|section|article|tr)>/gi, "\n\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) =>
      String.fromCodePoint(parseInt(hex, 16))
    );

  const text = joinBrokenLines(normalizeArabicPresentationForms(stripped))
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { title, text };
}

export async function extractEpubArchive(
  source: File | Blob | ArrayBuffer | Uint8Array,
  fallbackTitle = "EPUB Book",
  onProgress?: (progress: ExtractionProgress) => void
): Promise<{
  title: string;
  pages: BookPage[];
  chapters: Array<{ title: string; pageNumber: number }>;
}> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(source);
  } catch {
    throw new Error("Could not read this EPUB file. The archive may be corrupted.");
  }

  const containerEntry = zip.file("META-INF/container.xml");
  let opfPath = "";
  if (containerEntry) {
    const containerXml = await containerEntry.async("string");
    const rootMatch = containerXml.match(/full-path=["']([^"']+)["']/i);
    if (rootMatch) opfPath = rootMatch[1];
  }
  if (!opfPath) {
    opfPath =
      Object.keys(zip.files).find((k) => k.toLowerCase().endsWith(".opf")) || "";
  }

  const manifest = new Map<string, { href: string; mediaType: string }>();
  const spineIds: string[] = [];
  let epubTitle = fallbackTitle;

  if (opfPath && zip.file(opfPath)) {
    const opfXml = await zip.file(opfPath)!.async("string");
    const dcTitle = opfXml.match(/<dc:title[^>]*>([\s\S]*?)<\/dc:title>/i);
    if (dcTitle) {
      const candidate = dcTitle[1].replace(/<[^>]+>/g, "").trim();
      if (candidate) epubTitle = candidate;
    }

    const itemRegex = /<item\b([^>]+)\/?>/gi;
    let m: RegExpExecArray | null;
    while ((m = itemRegex.exec(opfXml)) !== null) {
      const attrs = m[1];
      const id = attrs.match(/\bid=["']([^"']+)["']/i)?.[1];
      const href = attrs.match(/\bhref=["']([^"']+)["']/i)?.[1];
      const mediaType =
        attrs.match(/\bmedia-type=["']([^"']+)["']/i)?.[1] || "";
      if (id && href) {
        manifest.set(id, { href, mediaType });
      }
    }

    const itemrefRegex = /<itemref\b([^>]+)\/?>/gi;
    while ((m = itemrefRegex.exec(opfXml)) !== null) {
      const idref = m[1].match(/\bidref=["']([^"']+)["']/i)?.[1];
      if (idref) spineIds.push(idref);
    }
  }

  let htmlPaths: string[] = [];
  for (const id of spineIds) {
    const item = manifest.get(id);
    if (!item) continue;
    const resolved = resolveZipRelativePath(opfPath, item.href);
    if (zip.file(resolved)) htmlPaths.push(resolved);
  }

  if (htmlPaths.length === 0) {
    htmlPaths = Object.keys(zip.files)
      .filter((k) => /\.(xhtml|html|htm)$/i.test(k) && !zip.files[k].dir)
      .sort();
  }

  if (htmlPaths.length === 0) {
    throw new Error("No readable chapters were found inside this EPUB file.");
  }

  const pages: BookPage[] = [];
  const chapters: Array<{ title: string; pageNumber: number }> = [];

  for (let i = 0; i < htmlPaths.length; i++) {
    const pPath = htmlPaths[i];
    onProgress?.({
      stage: "Extracting EPUB",
      currentPage: i + 1,
      totalPages: htmlPaths.length,
      detail: `Reading chapter ${i + 1} of ${htmlPaths.length}...`,
    });

    const entry = zip.file(pPath);
    if (!entry) continue;
    const html = await entry.async("string");
    const { title: chTitle, text } = htmlToCleanParagraphText(html);
    if (!text) continue;

    // Split very long EPUB chapters into readable ~2200-char pages for smooth TTS/navigation
    const paragraphs = text.split(/\n{2,}/);
    let buffer = "";
    let chunkIdx = 0;
    for (const para of paragraphs) {
      if (buffer && buffer.length + para.length + 2 > 2400) {
        const pageNumber = pages.length + 1;
        const heading = chTitle || `Chapter ${chapters.length + 1}`;
        if (chunkIdx === 0) {
          chapters.push({ title: heading, pageNumber });
        }
        pages.push({
          pageNumber,
          chapterTitle: heading,
          text: buffer.trim(),
          isScanned: false,
          ocrStatus: "done",
        });
        buffer = para;
        chunkIdx++;
      } else {
        buffer = buffer ? `${buffer}\n\n${para}` : para;
      }
    }
    if (buffer.trim()) {
      const pageNumber = pages.length + 1;
      const heading = chTitle || `Chapter ${chapters.length + 1}`;
      if (chunkIdx === 0) {
        chapters.push({ title: heading, pageNumber });
      }
      pages.push({
        pageNumber,
        chapterTitle: heading,
        text: buffer.trim(),
        isScanned: false,
        ocrStatus: "done",
      });
    }
  }

  if (pages.length === 0) {
    throw new Error("This EPUB appears empty or contains image-only pages.");
  }

  return { title: epubTitle, pages, chapters };
}

async function sniffFileHeader(file: File): Promise<{
  isPdf: boolean;
  isZip: boolean;
  isImage: boolean;
}> {
  try {
    const header = new Uint8Array(await file.slice(0, 16).arrayBuffer());
    const isPdf =
      header.length >= 4 &&
      header[0] === 0x25 &&
      header[1] === 0x50 &&
      header[2] === 0x44 &&
      header[3] === 0x46;
    const isZip =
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
    return { isPdf, isZip, isImage: isPng || isJpeg || isWebp };
  } catch {
    return { isPdf: false, isZip: false, isImage: false };
  }
}

export async function extractImageBookFromDataUrl(
  title: string,
  croppedDataUrl: string,
  ocrLanguageOverride: OcrLanguageOverride = "auto",
  onProgress?: (progress: ExtractionProgress) => void
): Promise<Book> {
  const now = Date.now();
  const bookId = `book-${now}-${Math.random().toString(36).slice(2, 7)}`;

  onProgress?.({
    stage: "Scanning Page Offline",
    currentPage: 1,
    totalPages: 1,
    detail: "Running on-device OCR (Urdu, Arabic, English)...",
  });

  let page: BookPage;
  let detectedLang: LanguageCode = "mixed";

  await putPersistedPageImageDataUrl(bookId, 1, croppedDataUrl, "orig").catch(() => false);

  try {
    const ocr = await runOnDeviceTesseractOcr(croppedDataUrl, ocrLanguageOverride);
    const ocrText = ocr.paragraphs.map((p) => p.text).join("\n\n");
    detectedLang = ocr.detectedPrimaryLanguage || "mixed";
    page = {
      pageNumber: 1,
      text:
        ocr.ocrStatus === "low_quality"
          ? ocrText || ""
          : ocrText || "[No readable text detected in this photo]",
      isScanned: true,
      ocrStatus: ocr.ocrStatus || "done",
      ocrNotes: ocr.notes,
      ocrConfidence: ocr.confidence,
      ocrEngine: ocr.engine,
      ocrVersion: 7,
      ocrDiagnostics: ocr.diagnostics,
      ocrWordBoxes: ocr.wordBoxes,
    };
  } catch (err) {
    page = {
      pageNumber: 1,
      text: "",
      isScanned: true,
      ocrStatus: "error",
      ocrNotes:
        err instanceof Error ? err.message : "On-device OCR could not finish.",
    };
  }

  const compactCoverUrl = await shrinkImageDataUrlForCover(croppedDataUrl, 360);

  return {
    id: bookId,
    title: title.trim() || "Scanned Page",
    sourceType: "image",
    primaryLanguage: page.text.trim() ? detectLanguage(page.text, detectedLang) : detectedLang,
    createdAt: now,
    updatedAt: now,
    pages: [page],
    rawText: (page.text || "").slice(0, 1200),
    hasStoredPdfBlob: false,
    coverDataUrl: compactCoverUrl || croppedDataUrl,
    lastRead: {
      pageIndex: 0,
      sentenceIndex: 0,
      wordIndexInSentence: 0,
      progressPct: 0,
      updatedAt: now,
    },
  };
}

async function shrinkImageDataUrlForCover(
  dataUrl: string,
  maxWidth = 360
): Promise<string | undefined> {
  if (typeof document === "undefined" || !dataUrl.startsWith("data:image/")) {
    return undefined;
  }
  return await new Promise((resolve) => {
    const img = new Image();
    img.onerror = () => resolve(undefined);
    img.onload = () => {
      const canvas = document.createElement("canvas");
      try {
        const scale = Math.min(1, maxWidth / Math.max(1, img.width));
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        const ctx = canvas.getContext("2d", { alpha: false });
        if (!ctx) {
          resolve(undefined);
          return;
        }
        ctx.fillStyle = "#FFFFFF";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL("image/jpeg", 0.72));
      } catch {
        resolve(undefined);
      } finally {
        canvas.width = 0;
        canvas.height = 0;
      }
    };
    img.src = dataUrl;
  });
}

export async function extractBookFromFile(
  file: File,
  onProgress?: (progress: ExtractionProgress) => void,
  _speedMode: "fast" | "accurate" = "fast",
  options?: {
    password?: string;
    ocrLanguageOverride?: OcrLanguageOverride;
  }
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
  let pages: BookPage[] = [];
  let chapters: Array<{ title: string; pageNumber: number }> | undefined;
  let sourceType: BookSourceType = "text";
  let hasStoredPdfBlob = false;
  let resolvedTitle = baseTitle;

  const sniff = await sniffFileHeader(file);
  const isPdfFile =
    sniff.isPdf || ext === "pdf" || file.type === "application/pdf";
  const isEpubFile =
    ext === "epub" || file.type === "application/epub+zip";
  const isDocxFile =
    !isEpubFile &&
    (ext === "docx" ||
      file.type ===
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ||
      (sniff.isZip && !file.type.startsWith("image/")));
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

    const managedPdf = await openPdfFromBlob(file, options?.password);
    let totalPages = 0;
    let coverDataUrl: string | undefined;

    try {
      const { pdf } = managedPdf;
      totalPages = pdf.numPages;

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
            const rawItems = textContent.items as TextItemLike[];
            const corruption = inspectPdfTextLayerCorruption(rawItems);
            const extractedText = corruption.isCorrupted
              ? ""
              : reconstructPdfPageLines(rawItems);
            const needsOcr = corruption.isCorrupted
              ? true
              : await pageNeedsOcr(page, extractedText, rawItems);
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

        await new Promise((r) => setTimeout(r, 0));
      }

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

      pages = stripRepeatingHeadersFooters(pages);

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
      await managedPdf.destroy();
    }

    onProgress?.({
      stage: "Saving Book",
      currentPage: totalPages,
      totalPages: Math.max(1, totalPages),
      detail: "Saving book offline to library...",
    });

    hasStoredPdfBlob = false;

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
      title: resolvedTitle,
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
  } else if (isEpubFile) {
    sourceType = "epub";
    const epub = await extractEpubArchive(file, baseTitle, onProgress);
    resolvedTitle = epub.title || baseTitle;
    pages = stripRepeatingHeadersFooters(epub.pages);
    chapters = epub.chapters;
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
    const text = joinBrokenLines(
      normalizeArabicPresentationForms(result.value || "")
    )
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    pages.push({
      pageNumber: 1,
      text: text || "[Empty document]",
      isScanned: false,
      ocrStatus: "done",
    });
  } else if (isImageFile) {
    const previewUrl = await fileToPreviewDataUrl(file, 2200);
    return await extractImageBookFromDataUrl(
      baseTitle,
      previewUrl,
      options?.ocrLanguageOverride || "auto",
      onProgress
    );
  } else {
    sourceType = "text";
    onProgress?.({
      stage: "Reading Text File",
      currentPage: 1,
      totalPages: 1,
      detail: "Decoding Unicode/ANSI & paginating chapters...",
    });
    const bytes = new Uint8Array(await file.arrayBuffer());
    const decoded = decodeTextFileBytes(bytes);
    const parsedTxt = parseTxtToStructuredPages(decoded.text);
    pages.push(...parsedTxt.pages);
    if (parsedTxt.chapters.length > 0) {
      chapters = parsedTxt.chapters;
    }
  }

  const previewText = pages
    .filter((p) => p.text)
    .slice(0, 5)
    .map((p) => p.text)
    .join("\n\n");
  const primaryLanguage: LanguageCode = previewText.trim()
    ? detectLanguage(previewText)
    : "en";

  return {
    id: bookId,
    title: resolvedTitle,
    sourceType,
    primaryLanguage,
    createdAt: now,
    updatedAt: now,
    pages,
    chapters,
    rawText: previewText.slice(0, 1200),
    hasStoredPdfBlob,
    lastRead: {
      pageIndex: 0,
      sentenceIndex: 0,
      wordIndexInSentence: 0,
      progressPct: 0,
      updatedAt: now,
    },
  };
}

export function createBookFromText(
  title: string,
  text: string,
  author?: string
): Book {
  const now = Date.now();
  const parsedTxt = parseTxtToStructuredPages(text || "");
  const previewText = parsedTxt.pages
    .slice(0, 3)
    .map((p) => p.text)
    .join("\n\n")
    .trim();
  const primaryLanguage = detectLanguage(previewText);
  return {
    id: `book-${now}-${Math.random().toString(36).slice(2, 7)}`,
    title: title.trim() || "Untitled Note",
    author: author?.trim() || undefined,
    sourceType: "text",
    primaryLanguage,
    createdAt: now,
    updatedAt: now,
    pages: parsedTxt.pages,
    chapters: parsedTxt.chapters.length > 0 ? parsedTxt.chapters : undefined,
    rawText: previewText.slice(0, 2400),
    lastRead: {
      pageIndex: 0,
      sentenceIndex: 0,
      wordIndexInSentence: 0,
      progressPct: 0,
      updatedAt: now,
    },
  };
}

function buildSampleLines(pages: BookPage[], maxLines = 5): string[] {
  const lines: string[] = [];
  for (const p of pages) {
    if (!p.text) continue;
    for (const ln of p.text.split(/\n+/)) {
      const trimmed = ln.trim();
      if (!trimmed) continue;
      lines.push(trimmed);
      if (lines.length >= maxLines) return lines;
    }
  }
  return lines;
}

async function renderPdfPageThumbnailDataUrl(
  page: pdfjsLib.PDFPageProxy,
  scale = 0.48
): Promise<string | undefined> {
  const thumbCanvas = document.createElement("canvas");
  try {
    const vp = page.getViewport({ scale });
    thumbCanvas.width = Math.max(1, Math.round(vp.width));
    thumbCanvas.height = Math.max(1, Math.round(vp.height));
    const tCtx = thumbCanvas.getContext("2d", { alpha: false });
    if (!tCtx) return undefined;
    tCtx.fillStyle = "#FFFFFF";
    tCtx.fillRect(0, 0, thumbCanvas.width, thumbCanvas.height);
    await withTimeout(
      page.render({
        canvasContext: tCtx,
        viewport: vp,
        canvas: thumbCanvas,
        background: "#FFFFFF",
      }).promise,
      PDF_PAGE_OP_TIMEOUT_MS,
      "PDF page 1 preview render"
    );
    return thumbCanvas.toDataURL("image/jpeg", 0.78);
  } finally {
    thumbCanvas.width = 0;
    thumbCanvas.height = 0;
  }
}

function buildStubPagesForPdf(
  totalPages: number,
  page1Info: { text: string; needsOcr: boolean }
): BookPage[] {
  const pages: BookPage[] = [
    {
      pageNumber: 1,
      text: page1Info.text,
      isScanned: page1Info.needsOcr,
      ocrStatus: page1Info.needsOcr ? "pending" : "done",
    },
  ];
  for (let pNum = 2; pNum <= totalPages; pNum++) {
    pages.push({
      pageNumber: pNum,
      text: "",
      isScanned: true,
      ocrStatus: "pending",
    });
  }
  return pages;
}

/**
 * Fix Pack G: Instant zero-copy native URI book import (~1s preview).
 * - Registers content:// URI in BookStreamServer immediately (no copying, no base64).
 * - For PDFs: renders ONLY page 1 into cover/preview canvas and inspects ONLY page 1.
 *   Pages 2..N start as lightweight stubs and are inspected in background.
 * - For Images: builds preview DataURL immediately with ocrStatus="pending" (never awaits OCR).
 * - Never blocks on full-file fingerprinting or all-page text analysis.
 */
export async function createInstantBookFromNativeUri(
  entry: {
    uri: string;
    name: string;
    mimeType?: string;
    size?: number;
    lastModified?: number;
    persisted?: boolean;
  },
  options?: {
    password?: string;
  }
): Promise<Book> {
  const now = Date.now();
  const bookId = `book-${now}-${Math.random().toString(36).slice(2, 7)}`;
  const fileName = entry.name || "Book.pdf";
  const ext = fileName.split(".").pop()?.toLowerCase() || "";
  const baseTitle =
    fileName
      .replace(/\.[^.]+$/, "")
      .replace(/[_-]+/g, " ")
      .trim() || "Untitled Book";

  await registerBookUriNative(bookId, entry.uri).catch(() => false);

  const isPdf = ext === "pdf" || entry.mimeType === "application/pdf";
  const isEpub = ext === "epub" || entry.mimeType === "application/epub+zip";
  const isDocx =
    ext === "docx" ||
    entry.mimeType ===
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  const isImage =
    Boolean(entry.mimeType?.startsWith("image/")) ||
    ["png", "jpg", "jpeg", "webp", "bmp", "gif", "heic", "heif"].includes(ext);

  let title = baseTitle;
  let author: string | undefined;
  let sourceType: BookSourceType = "text";
  let pages: BookPage[] = [];
  let chapters: Array<{ title: string; pageNumber: number }> | undefined;
  let coverDataUrl: string | undefined;
  let previewStatus: "ready" | "error" = "ready";
  let previewError: string | undefined;
  let backgroundStatus: Book["backgroundStatus"] = "ready";

  if (isPdf) {
    sourceType = "pdf";
    backgroundStatus = "idle";
    const managedPdf = await openPdfFromExternalUri(
      entry.uri,
      entry.size || 0,
      options?.password,
      bookId
    );
    if (!managedPdf) {
      throw new Error(
        "Could not open PDF stream from this storage link. Tap Retry or re-select the file."
      );
    }
    try {
      const { pdf } = managedPdf;
      const totalPages = Math.max(1, pdf.numPages);

      try {
        const meta = await withTimeout(pdf.getMetadata(), 2500, "PDF metadata");
        const info = (meta?.info || {}) as { Title?: string; Author?: string };
        if (info.Title && info.Title.trim().length > 1) title = info.Title.trim();
        if (info.Author && info.Author.trim().length > 0) author = info.Author.trim();
      } catch {
        // Metadata is optional — never block page 1 preview
      }

      let p1Info: { text: string; needsOcr: boolean } = {
        text: "",
        needsOcr: true,
      };
      const firstPage = await withTimeout(
        pdf.getPage(1),
        PDF_PAGE_OP_TIMEOUT_MS,
        "PDF page 1 load"
      );
      try {
        try {
          coverDataUrl = await renderPdfPageThumbnailDataUrl(firstPage, 0.48);
        } catch (renderErr) {
          previewStatus = "error";
          previewError =
            renderErr instanceof Error
              ? renderErr.message
              : "Could not render first page preview.";
        }
        try {
          p1Info = await inspectSinglePdfPageText(firstPage);
        } catch {
          p1Info = { text: "", needsOcr: true };
        }
      } finally {
        firstPage.cleanup();
      }

      pages = buildStubPagesForPdf(totalPages, p1Info);
    } finally {
      await managedPdf.destroy();
    }
  } else {
    const streamBuf = await fetchBookStreamArrayBuffer(bookId, entry.uri, 25_000);
    const blob = streamBuf
      ? new Blob([streamBuf], { type: entry.mimeType || "application/octet-stream" })
      : await readExternalUriBlobNative(entry.uri, entry.mimeType);
    if (!blob || blob.size === 0) {
      throw new Error("Could not read this file from its storage link.");
    }

    if (isEpub) {
      sourceType = "epub";
      const epub = await extractEpubArchive(blob, baseTitle);
      title = epub.title || baseTitle;
      pages = stripRepeatingHeadersFooters(epub.pages);
      chapters = epub.chapters;
    } else if (isDocx) {
      sourceType = "docx";
      const result = await mammoth.extractRawText({
        arrayBuffer: await blob.arrayBuffer(),
      });
      const text = joinBrokenLines(
        normalizeArabicPresentationForms(result.value || "")
      )
        .replace(/\n{3,}/g, "\n\n")
        .trim();
      pages = [
        {
          pageNumber: 1,
          text: text || "[Empty document]",
          isScanned: false,
          ocrStatus: "done",
        },
      ];
    } else if (isImage) {
      sourceType = "image";
      backgroundStatus = "idle";
      const imgUrl = await fileToPreviewDataUrl(
        new File([blob], fileName, { type: entry.mimeType || "image/jpeg" }),
        1500
      );
      await putPersistedPageImageDataUrl(bookId, 1, imgUrl, "orig").catch(() => false);
      coverDataUrl = imgUrl;
      pages = [
        {
          pageNumber: 1,
          text: "",
          isScanned: true,
          ocrStatus: "pending",
        },
      ];
    } else {
      sourceType = "text";
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const decoded = decodeTextFileBytes(bytes);
      const parsedTxt = parseTxtToStructuredPages(decoded.text);
      pages = parsedTxt.pages;
      if (parsedTxt.chapters.length > 0) {
        chapters = parsedTxt.chapters;
      }
    }
  }

  const p1Text = pages[0]?.text || "";
  const primaryLanguage: LanguageCode = p1Text.trim()
    ? detectLanguage(p1Text, pages[0]?.isScanned ? "mixed" : undefined)
    : sourceType === "pdf" || sourceType === "image"
      ? "mixed"
      : "en";

  const book: Book = {
    id: bookId,
    title,
    author,
    sourceType,
    primaryLanguage,
    createdAt: now,
    updatedAt: now,
    pages,
    chapters,
    rawText: p1Text.slice(0, 1200),
    hasStoredPdfBlob: false,
    hasFolderOriginal: false,
    sourceUri: entry.uri,
    sourceUriPersisted: entry.persisted ?? true,
    sourceUriAccess: entry.persisted === false ? "temporary" : "persisted",
    lastModified: entry.lastModified || now,
    coverDataUrl,
    previewStatus,
    previewError,
    backgroundStatus,
    fileSizeBytes: entry.size || 0,
    originalFileName: fileName,
    originalExt: ext || (sourceType === "pdf" ? "pdf" : "txt"),
    lastRead: {
      pageIndex: 0,
      sentenceIndex: 0,
      wordIndexInSentence: 0,
      progressPct: 0,
      updatedAt: now,
    },
  };

  if (coverDataUrl) {
    void writeCoverToCache(book.id, coverDataUrl).catch(() => {});
  }
  return book;
}

/**
 * Fix Pack G: Instant web/desktop File importer (~1s preview).
 * Never scans all pages or awaits OCR before showing page 1 in library & reader.
 */
export async function createInstantBookFromFile(
  file: File,
  options?: { password?: string }
): Promise<Book> {
  if (!file || file.size === 0) {
    throw new Error("The selected file is empty or unreadable.");
  }

  const now = Date.now();
  const bookId = `book-${now}-${Math.random().toString(36).slice(2, 7)}`;
  const ext = file.name.split(".").pop()?.toLowerCase() || "";
  const baseTitle =
    file.name
      .replace(/\.[^.]+$/, "")
      .replace(/[_-]+/g, " ")
      .trim() || "Untitled Document";

  const sniff = await sniffFileHeader(file);
  const isPdf = sniff.isPdf || ext === "pdf" || file.type === "application/pdf";
  const isEpub = ext === "epub" || file.type === "application/epub+zip";
  const isDocx =
    !isEpub &&
    (ext === "docx" ||
      file.type ===
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ||
      (sniff.isZip && !file.type.startsWith("image/")));
  const isImage =
    file.type.startsWith("image/") ||
    ["png", "jpg", "jpeg", "webp", "bmp", "gif", "heic", "heif"].includes(ext) ||
    sniff.isImage;

  let title = baseTitle;
  let author: string | undefined;
  let sourceType: BookSourceType = "text";
  let pages: BookPage[] = [];
  let chapters: Array<{ title: string; pageNumber: number }> | undefined;
  let coverDataUrl: string | undefined;
  let previewStatus: "ready" | "error" = "ready";
  let previewError: string | undefined;
  let backgroundStatus: Book["backgroundStatus"] = "ready";

  if (isPdf) {
    sourceType = "pdf";
    backgroundStatus = "idle";
    const managedPdf = await openPdfFromBlob(file, options?.password);
    try {
      const { pdf } = managedPdf;
      const totalPages = Math.max(1, pdf.numPages);

      try {
        const meta = await withTimeout(pdf.getMetadata(), 2500, "PDF metadata");
        const info = (meta?.info || {}) as { Title?: string; Author?: string };
        if (info.Title && info.Title.trim().length > 1) title = info.Title.trim();
        if (info.Author && info.Author.trim().length > 0) author = info.Author.trim();
      } catch {
        // Optional metadata
      }

      let p1Info: { text: string; needsOcr: boolean } = {
        text: "",
        needsOcr: true,
      };
      const firstPage = await withTimeout(
        pdf.getPage(1),
        PDF_PAGE_OP_TIMEOUT_MS,
        "PDF page 1 load"
      );
      try {
        try {
          coverDataUrl = await renderPdfPageThumbnailDataUrl(firstPage, 0.48);
        } catch (renderErr) {
          previewStatus = "error";
          previewError =
            renderErr instanceof Error
              ? renderErr.message
              : "Could not render first page preview.";
        }
        try {
          p1Info = await inspectSinglePdfPageText(firstPage);
        } catch {
          p1Info = { text: "", needsOcr: true };
        }
      } finally {
        firstPage.cleanup();
      }

      pages = buildStubPagesForPdf(totalPages, p1Info);
    } finally {
      await managedPdf.destroy();
    }
  } else if (isEpub) {
    sourceType = "epub";
    const epub = await extractEpubArchive(file, baseTitle);
    title = epub.title || baseTitle;
    pages = stripRepeatingHeadersFooters(epub.pages);
    chapters = epub.chapters;
  } else if (isDocx) {
    sourceType = "docx";
    const result = await mammoth.extractRawText({
      arrayBuffer: await file.arrayBuffer(),
    });
    const text = joinBrokenLines(
      normalizeArabicPresentationForms(result.value || "")
    )
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    pages = [
      {
        pageNumber: 1,
        text: text || "[Empty document]",
        isScanned: false,
        ocrStatus: "done",
      },
    ];
  } else if (isImage) {
    sourceType = "image";
    backgroundStatus = "idle";
    const imgUrl = await fileToPreviewDataUrl(file, 2200);
    await putPersistedPageImageDataUrl(bookId, 1, imgUrl, "orig").catch(() => false);
    coverDataUrl = imgUrl;
    pages = [
      {
        pageNumber: 1,
        text: "",
        isScanned: true,
        ocrStatus: "pending",
      },
    ];
  } else {
    sourceType = "text";
    const bytes = new Uint8Array(await file.arrayBuffer());
    const decoded = decodeTextFileBytes(bytes);
    const parsedTxt = parseTxtToStructuredPages(decoded.text);
    pages = parsedTxt.pages;
    if (parsedTxt.chapters.length > 0) {
      chapters = parsedTxt.chapters;
    }
  }

  const p1Text = pages[0]?.text || "";
  const primaryLanguage: LanguageCode = p1Text.trim()
    ? detectLanguage(p1Text, pages[0]?.isScanned ? "mixed" : undefined)
    : sourceType === "pdf" || sourceType === "image"
      ? "mixed"
      : "en";

  return {
    id: bookId,
    title,
    author,
    sourceType,
    primaryLanguage,
    createdAt: now,
    updatedAt: now,
    pages,
    chapters,
    rawText: p1Text.slice(0, 1200),
    hasStoredPdfBlob: false,
    coverDataUrl,
    previewStatus,
    previewError,
    backgroundStatus,
    fileSizeBytes: file.size,
    lastModified: file.lastModified || now,
    originalFileName: file.name,
    originalExt: ext || (sourceType === "pdf" ? "pdf" : "txt"),
    lastRead: {
      pageIndex: 0,
      sentenceIndex: 0,
      wordIndexInSentence: 0,
      progressPct: 0,
      updatedAt: now,
    },
  };
}

/**
 * Background inspector triggered AFTER Page-1 preview is visible.
 * Inspects PDF text layers in small chunks and yields cleanly between batches.
 */
export async function inspectPdfBookInBackground(
  book: Book,
  callbacks: {
    isCancelled?: () => boolean;
    onBatch?: (pages: BookPage[], primaryLanguage: LanguageCode) => void;
    onComplete?: (pages: BookPage[], primaryLanguage: LanguageCode) => void;
    onError?: (errorMessage: string) => void;
  }
): Promise<void> {
  if (book.sourceType !== "pdf") return;

  let managedPdf: Awaited<ReturnType<typeof openPdfForBook>> = null;
  try {
    managedPdf = await openPdfForBook(book, book.originalExt || "pdf");
    if (!managedPdf) {
      callbacks.onError?.("Could not open PDF for background indexing.");
      return;
    }

    const { pdf } = managedPdf;
    const totalPages = Math.max(book.pages.length, pdf.numPages);
    const workingPages: BookPage[] = [];
    for (let i = 1; i <= totalPages; i++) {
      workingPages.push(
        book.pages[i - 1]
          ? { ...book.pages[i - 1] }
          : {
              pageNumber: i,
              text: "",
              isScanned: true,
              ocrStatus: "pending",
            }
      );
    }

    const BATCH_SIZE = 6;
    for (let start = 1; start <= totalPages; start += BATCH_SIZE) {
      if (callbacks.isCancelled?.()) return;
      const end = Math.min(totalPages, start + BATCH_SIZE - 1);

      for (let pNum = start; pNum <= end; pNum++) {
        if (callbacks.isCancelled?.()) return;
        const existing = workingPages[pNum - 1];
        // Skip pages already populated via OCR or user edit or already extracted text
        if (
          existing &&
          (existing.userEdited ||
            (existing.ocrStatus === "done" && existing.text.trim().length > 0))
        ) {
          continue;
        }
        const pdfPage = await withTimeout(
          pdf.getPage(pNum),
          PDF_PAGE_OP_TIMEOUT_MS,
          `PDF page ${pNum} load`
        );
        try {
          const info = await inspectSinglePdfPageText(pdfPage);
          if (!workingPages[pNum - 1]?.userEdited) {
            workingPages[pNum - 1] = {
              ...workingPages[pNum - 1],
              pageNumber: pNum,
              text: info.needsOcr ? workingPages[pNum - 1]?.text || "" : info.text,
              isScanned: info.needsOcr,
              ocrStatus: info.needsOcr
                ? workingPages[pNum - 1]?.ocrStatus === "done"
                  ? "done"
                  : "pending"
                : "done",
            };
          }
        } finally {
          pdfPage.cleanup();
        }
      }

      const sampleText = workingPages
        .filter((p) => p.text)
        .slice(0, 6)
        .map((p) => p.text)
        .join("\n\n");
      const lang: LanguageCode = sampleText.trim()
        ? detectLanguage(
            sampleText,
            workingPages.some((p) => p.isScanned) ? "mixed" : undefined
          )
        : book.primaryLanguage;

      callbacks.onBatch?.([...workingPages], lang);
      await new Promise((r) => setTimeout(r, 8));
    }

    const sampleText = workingPages
      .filter((p) => p.text)
      .slice(0, 6)
      .map((p) => p.text)
      .join("\n\n");
    const finalLang: LanguageCode = sampleText.trim()
      ? detectLanguage(
          sampleText,
          workingPages.some((p) => p.isScanned) ? "mixed" : undefined
        )
      : book.primaryLanguage;
    callbacks.onComplete?.(workingPages, finalLang);
  } catch (err) {
    callbacks.onError?.(
      err instanceof Error ? err.message : "Background PDF inspection failed."
    );
  } finally {
    if (managedPdf) {
      await managedPdf.destroy().catch(() => {});
    }
  }
}
