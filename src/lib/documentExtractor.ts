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
import OcrPreprocessWorker from "./ocrPreprocess.worker?worker";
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
  OcrLanguageOverride,
} from "../types/book";
import {
  cleanPdfExtractedText,
  detectLanguage,
  hasUrlOrDomain,
  isLikelyOcrGibberish,
  isSparseOrWatermarkText,
  joinBrokenLines,
  normalizeArabicPresentationForms,
  normalizeArabicUrduVariants,
  repairReversedRtlLine,
  sanitizeRtlOcrText,
  stripRepeatingHeadersFooters,
  stripWatermarksAndUrls,
} from "./textProcessor";
import { saveBookFileBlob } from "./storage";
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
  partitionWatermarkAndUrlLines,
  scoreOcrQuality,
  type OcrQualityBreakdown,
} from "./ocrQualityGate";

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

type TesseractLangBundle =
  | "urd"
  | "ara"
  | "urd+ara"
  | "urd+eng"
  | "ara+eng"
  | "eng+urd"
  | "eng";
export type FontMetricProfile = "nastaliq" | "naskh";

export interface OcrWordBox {
  text: string;
  confidence: number;
  bbox: { x0: number; y0: number; x1: number; y1: number };
}

export interface OcrParagraphBlock {
  text: string;
  confidence: number;
  bbox: { x0: number; y0: number; x1: number; y1: number };
  words: OcrWordBox[];
}

export interface OcrPassMetrics {
  avgRowHeight: number;
  ascenderDescenderRatio: number;
  baselineSlopeRatio: number;
  verticalWordJitter: number;
  lineCount: number;
  wordCount: number;
  meanWordConfidence: number;
  lowConfWordRatio: number;
  likelyFontStyle: FontMetricProfile;
}

const MAX_TESSERACT_WORKERS = 2;
const tesseractWorkers = new Map<
  TesseractLangBundle,
  Promise<import("tesseract.js").Worker>
>();

export async function terminateOnDeviceOcrWorkers(): Promise<void> {
  const entries = Array.from(tesseractWorkers.values());
  tesseractWorkers.clear();
  for (const workerPromise of entries) {
    try {
      const worker = await workerPromise;
      await worker.terminate();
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

const COMMON_ENGLISH_WORDS_RE =
  /\b(?:the|and|for|that|this|with|from|are|was|were|have|has|not|but|you|your|can|will|all|one|two|book|page|chapter|author|islam|islamic|history|download|upload|urdu|arabic|english|reading|note|notes|part|volume|edition|published|copyright|gmail|library|contents|introduction|foundation|peace|city)\b/i;

/**
 * Resolves offline local Tesseract worker using bundled APK/PWA assets strictly.
 * Zero remote CDN requests are ever made at runtime.
 */
async function getOnDeviceTesseractWorker(langBundle: TesseractLangBundle) {
  const existing = tesseractWorkers.get(langBundle);
  if (existing) {
    tesseractWorkers.delete(langBundle);
    tesseractWorkers.set(langBundle, existing);
    return existing;
  }

  if (tesseractWorkers.size >= MAX_TESSERACT_WORKERS) {
    const oldestKey = tesseractWorkers.keys().next().value;
    if (oldestKey) {
      const oldestPromise = tesseractWorkers.get(oldestKey);
      tesseractWorkers.delete(oldestKey);
      if (oldestPromise) {
        try {
          const prevWorker = await oldestPromise;
          await prevWorker.terminate();
        } catch {
          // Ignore cleanup errors
        }
      }
    }
  }

  const workerPromise = (async () => {
    const { createWorker, OEM } = await import("tesseract.js");
    const baseUrl =
      typeof window !== "undefined" && window.location?.origin
        ? window.location.origin
        : "";
    return await createWorker(langBundle, OEM.LSTM_ONLY, {
      workerPath: `${baseUrl}/tesseract/worker.min.js`,
      corePath: `${baseUrl}/tesseract`,
      langPath: `${baseUrl}/tessdata`,
      workerBlobURL: false,
      gzip: false,
      cacheMethod: "write",
    });
  })().catch((err) => {
    tesseractWorkers.delete(langBundle);
    throw err;
  });

  tesseractWorkers.set(langBundle, workerPromise);
  return workerPromise;
}

const STRICT_URDU_GLYPH_RE =
  /[\u0679\u0688\u0691\u06BA\u06D2\u06BE\u06AF\u0686\u067E\u0698\u06D3]/g;
const PURE_ARABIC_GLYPH_RE =
  /[\u0629\u0649\u0623\u0625\u0624\u064B\u064C\u064D\u0670]/g;
const HARAKAT_GLYPH_RE = /[\u064B-\u0652\u0670]/g;
const URDU_WORD_LEXICON_RE =
  /(?:^|[\s،۔؟!()«»"':])(کے|کی|کا|کو|سے|میں|پر|نے|اور|یہ|وہ|ہے|ہیں|تھا|تھی|تھے|ہو|ہوا|ہوئی|ہوئے|کر|کرتا|کرتی|کرتے|کرنا|کرنے|کیا|کیے|کہ|نہیں|بھی|تک|جب|اب|جو|جس|جن|والا|والے|والی|لیے|لئے|دیا|دے|لیا|سکتے|چاہیے|لیکن|کیونکہ|اگر|مگر|اپنے|اپنی|ہمارے|ہماری|اس|ان|بہت|کچھ|کوئی|کسی|سب|پاس|ساتھ|دوران|مطابق|ذریعے|پھر)(?=$|[\s،۔؟!()«»"':])/g;
const ARABIC_WORD_LEXICON_RE =
  /(?:^|[\s،۔؟!()«»"':])(بسم|الله|الرحمن|الرحيم|الحمد|رب|الذي|التي|الذين|أشهد|محمدا|عبده|رسوله|رسول|نبي|النبي|عليه|عليهم|عليها|وسلم|صلى|تعالى|سبحانه|عز|وجل|اللهم|آمين|رضي|رحمه|العالمين|السلام|عليكم|وبركاته|أعوذ|بالله|الشيطان|الرجيم|صدق|العظيم|في|من|عن|إلى|على|أن|إن|هذا|هذه|ذلك|تلك|كان|كانت|قال|قالت|يقول|حدثنا|أخبرنا|يا|أيها|آمنوا|وهو|وهي|لهم|منهم|بين|عند|مع|بعد|قبل|إذ|إذا|ثم|أو|بل|لكن|حتى|ليس|ما|لا|لم|لن|قد)(?=$|[\s،۔؟!()«»"':])/g;

function normalizeWordForScript(
  wordText: string,
  targetScript: "ur" | "ar" | "en" | "mixed"
): string {
  const cleaned = normalizeArabicPresentationForms(wordText)
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  if (targetScript === "ur") {
    return normalizeArabicUrduVariants(cleaned, "ur");
  }
  if (targetScript === "ar") {
    return normalizeArabicUrduVariants(cleaned, "ar");
  }
  return cleaned;
}

function isPureRtlBundle(bundle: TesseractLangBundle): boolean {
  return bundle === "urd" || bundle === "ara" || bundle === "urd+ara";
}

function isArabicPreferredBundle(bundle: TesseractLangBundle): boolean {
  return bundle === "ara" || bundle === "ara+eng";
}

function isUrduPreferredBundle(bundle: TesseractLangBundle): boolean {
  return bundle === "urd" || bundle === "urd+ara" || bundle === "urd+eng";
}

function cleanTesseractOcrText(
  rawText: string,
  langBundle: TesseractLangBundle
): string[] {
  const sanitized =
    langBundle === "eng"
      ? normalizeArabicPresentationForms(rawText)
      : sanitizeRtlOcrText(rawText, {
          stripLatinNoise: isPureRtlBundle(langBundle),
        });
  const normalized = joinBrokenLines(sanitized);

  return normalized
    .split(/\n{2,}/)
    .map((block) => {
      const cleaned = block.replace(/\s+/g, " ").trim();
      if (isUrduPreferredBundle(langBundle)) {
        return normalizeWordForScript(cleaned, "ur");
      }
      if (isArabicPreferredBundle(langBundle)) {
        return normalizeWordForScript(cleaned, "ar");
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

export function scoreWordLanguageAlignment(
  wordText: string,
  bundle: TesseractLangBundle,
  confidence: number
): { script: "ur" | "ar" | "en" | "neutral"; score: number } {
  const normalized = normalizeArabicPresentationForms(wordText).trim();
  if (!normalized) return { script: "neutral", score: -50 };
  if (isLikelyOcrGibberish(normalized)) {
    return { script: "neutral", score: -60 };
  }

  const SHORT_ENGLISH_RE =
    /^(?:a|i|an|am|as|at|be|by|do|go|he|if|in|is|it|me|my|no|of|ok|on|or|so|to|up|us|we|and|are|but|can|for|had|has|her|him|his|how|its|may|new|not|now|one|our|out|own|say|see|she|the|too|two|use|was|way|who|why|you)$/i;

  const rtlChars = (normalized.match(/[\u0600-\u06FF]/g) || []).length;
  const latinChars = (normalized.match(/[A-Za-z]/g) || []).length;
  if (latinChars > rtlChars && latinChars >= 2) {
    const cleanAlpha = normalized.replace(/[^A-Za-z]/g, "");
    const isRealCommonEnglish =
      SHORT_ENGLISH_RE.test(cleanAlpha) ||
      COMMON_ENGLISH_WORDS_RE.test(cleanAlpha);
    const isShortNoVowelNoise =
      cleanAlpha.length <= 3 && !/[aeiouyAEIOUY]/.test(cleanAlpha);
    const isShortSuspiciousLatin =
      cleanAlpha.length <= 3 && !isRealCommonEnglish;

    let latinBonus = 4;
    if (isRealCommonEnglish) latinBonus = 10;
    else if (isShortNoVowelNoise) latinBonus = -24;
    else if (isShortSuspiciousLatin)
      latinBonus = bundle === "eng" || bundle === "eng+urd" ? -10 : -20;
    else if (bundle !== "eng" && bundle !== "eng+urd" && confidence < 75)
      latinBonus = -8;

    return { script: "en", score: confidence + latinBonus };
  }

  const strictUrduHits = (normalized.match(STRICT_URDU_GLYPH_RE) || []).length;
  const pureArabicHits = (normalized.match(PURE_ARABIC_GLYPH_RE) || []).length;
  const harakatHits = (normalized.match(HARAKAT_GLYPH_RE) || []).length;

  const urForm = normalizeWordForScript(normalized, "ur").replace(
    /[\u064B-\u0652\u0670]/g,
    ""
  );
  const arForm = normalizeWordForScript(normalized, "ar").replace(
    /[\u064B-\u0652\u0670]/g,
    ""
  );
  const isUrduLex = URDU_WORD_LEXICON_RE.test(` ${urForm} `);
  URDU_WORD_LEXICON_RE.lastIndex = 0;
  const isArabicLex = ARABIC_WORD_LEXICON_RE.test(` ${arForm} `);
  ARABIC_WORD_LEXICON_RE.lastIndex = 0;

  let script: "ur" | "ar" | "neutral" = "neutral";
  let bonus = 0;

  if (strictUrduHits > 0 || isUrduLex) {
    script = "ur";
    bonus += strictUrduHits * 7 + (isUrduLex ? 14 : 0);
    if (isUrduPreferredBundle(bundle)) bonus += 8;
    else if (isArabicPreferredBundle(bundle)) bonus -= 6;
  } else if (pureArabicHits > 0 || isArabicLex || harakatHits >= 2) {
    script = "ar";
    bonus += pureArabicHits * 7 + harakatHits * 3 + (isArabicLex ? 14 : 0);
    if (isArabicPreferredBundle(bundle) || bundle === "urd+ara") bonus += 8;
    else if (isUrduPreferredBundle(bundle) && strictUrduHits === 0) bonus -= 4;
  } else if (rtlChars >= 2) {
    bonus += Math.min(8, rtlChars * 1.5);
  } else if (normalized.length === 1 && !/[وIa0-9]/.test(normalized)) {
    bonus -= 16;
  }

  return { script, score: Math.min(100, Math.max(0, confidence)) + bonus };
}

export function analyzeFontMetricsFromBlocks(
  blocks: Array<{
    paragraphs?: Array<{
      lines?: Array<{
        baseline?: { x0: number; y0: number; x1: number; y1: number };
        rowAttributes?: {
          ascenders?: number;
          descenders?: number;
          rowHeight?: number;
        };
        bbox?: { x0: number; y0: number; x1: number; y1: number };
        words?: Array<{
          text?: string;
          confidence?: number;
          bbox?: { x0: number; y0: number; x1: number; y1: number };
        }>;
      }>;
    }>;
  }> | null
): OcrPassMetrics {
  let rowHeightSum = 0;
  let ascDescRatioSum = 0;
  let baselineSlopeSum = 0;
  let verticalJitterSum = 0;
  let lineCount = 0;
  let slopeSamples = 0;
  let jitterSamples = 0;
  let wordCount = 0;
  let wordConfSum = 0;
  let lowConfWords = 0;

  for (const block of blocks || []) {
    for (const para of block.paragraphs || []) {
      for (const line of para.lines || []) {
        lineCount++;
        const lineBoxH = Math.max(
          1,
          (line.bbox?.y1 ?? 0) - (line.bbox?.y0 ?? 0)
        );
        const rowH = Math.max(1, line.rowAttributes?.rowHeight || lineBoxH);
        const asc = Math.abs(line.rowAttributes?.ascenders ?? 0);
        const desc = Math.abs(line.rowAttributes?.descenders ?? 0);
        rowHeightSum += rowH;
        ascDescRatioSum += Math.min(1.5, (asc + desc) / rowH);

        if (line.baseline) {
          const dx = Math.abs(line.baseline.x1 - line.baseline.x0);
          const dy = Math.abs(line.baseline.y1 - line.baseline.y0);
          if (dx > 8) {
            baselineSlopeSum += dy / dx;
            slopeSamples++;
          }
        }

        const words = line.words || [];
        let prevBottom: number | null = null;
        for (const w of words) {
          const conf = Number.isFinite(w.confidence) ? Number(w.confidence) : 0;
          wordCount++;
          wordConfSum += conf;
          if (conf < 62) lowConfWords++;
          if (w.bbox) {
            if (prevBottom !== null) {
              verticalJitterSum += Math.abs(w.bbox.y1 - prevBottom) / rowH;
              jitterSamples++;
            }
            prevBottom = w.bbox.y1;
          }
        }
      }
    }
  }

  const avgRowHeight = lineCount > 0 ? rowHeightSum / lineCount : 0;
  const ascenderDescenderRatio =
    lineCount > 0 ? ascDescRatioSum / lineCount : 0;
  const baselineSlopeRatio =
    slopeSamples > 0 ? baselineSlopeSum / slopeSamples : 0;
  const verticalWordJitter =
    jitterSamples > 0 ? verticalJitterSum / jitterSamples : 0;
  const meanWordConfidence = wordCount > 0 ? wordConfSum / wordCount : 0;
  const lowConfWordRatio = wordCount > 0 ? lowConfWords / wordCount : 0;

  const likelyFontStyle: FontMetricProfile =
    (ascenderDescenderRatio >= 0.48 && verticalWordJitter >= 0.15) ||
    verticalWordJitter >= 0.21 ||
    baselineSlopeRatio >= 0.045
      ? "nastaliq"
      : "naskh";

  return {
    avgRowHeight,
    ascenderDescenderRatio,
    baselineSlopeRatio,
    verticalWordJitter,
    lineCount,
    wordCount,
    meanWordConfidence,
    lowConfWordRatio,
    likelyFontStyle,
  };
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
  const strictUrduChars = (joined.match(STRICT_URDU_GLYPH_RE) || []).length;
  const pureArabicChars = (joined.match(PURE_ARABIC_GLYPH_RE) || []).length;
  const urduLexHits = (
    normalizeWordForScript(joined, "ur").match(URDU_WORD_LEXICON_RE) || []
  ).length;
  const arabicLexHits = (
    normalizeWordForScript(joined, "ar").match(ARABIC_WORD_LEXICON_RE) || []
  ).length;
  const tokens = joined.split(/\s+/).filter(Boolean);
  const meaningfulTokens = tokens.filter((t) => t.length >= 2).length;
  const singleCharNoise = tokens.filter(
    (t) => t.length === 1 && !/[وIa0-9]/.test(t)
  ).length;

  return (
    Math.min(100, Math.max(0, confidence)) +
    Math.min(60, rtlChars * 0.45) +
    Math.min(30, strictUrduChars * 2 + pureArabicChars * 2) +
    Math.min(36, (urduLexHits + arabicLexHits) * 3) +
    Math.min(40, meaningfulTokens * 1.2) -
    singleCharNoise * 4
  );
}

function bboxOverlapRatio(
  a: { x0: number; y0: number; x1: number; y1: number },
  b: { x0: number; y0: number; x1: number; y1: number }
): number {
  const xOverlap = Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0));
  const yOverlap = Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
  const inter = xOverlap * yOverlap;
  if (inter <= 0) return 0;
  const areaA = Math.max(1e-6, (a.x1 - a.x0) * (a.y1 - a.y0));
  const areaB = Math.max(1e-6, (b.x1 - b.x0) * (b.y1 - b.y0));
  return inter / Math.min(areaA, areaB);
}

function normalizeWordsWithBbox(
  words: Array<{
    text?: string;
    confidence?: number;
    bbox?: { x0: number; y0: number; x1: number; y1: number };
  }>,
  imgWidth: number,
  imgHeight: number
): OcrWordBox[] {
  const safeW = Math.max(1, imgWidth);
  const safeH = Math.max(1, imgHeight);
  const out: OcrWordBox[] = [];
  for (const w of words) {
    const txt = normalizeArabicPresentationForms(w.text || "").trim();
    if (!txt) continue;
    const box = w.bbox || { x0: 0, y0: 0, x1: safeW, y1: safeH };
    out.push({
      text: txt,
      confidence: Number.isFinite(w.confidence) ? Number(w.confidence) : 0,
      bbox: {
        x0: box.x0 / safeW,
        y0: box.y0 / safeH,
        x1: box.x1 / safeW,
        y1: box.y1 / safeH,
      },
    });
  }
  return out;
}

function extractParagraphBlocksFromPage(
  blocks: Array<{
    paragraphs?: Array<{
      text?: string;
      confidence?: number;
      bbox?: { x0: number; y0: number; x1: number; y1: number };
      lines?: Array<{
        words?: Array<{
          text?: string;
          confidence?: number;
          bbox?: { x0: number; y0: number; x1: number; y1: number };
        }>;
      }>;
    }>;
  }> | null,
  rawText: string,
  bundle: TesseractLangBundle,
  imgWidth: number,
  imgHeight: number
): OcrParagraphBlock[] {
  const safeW = Math.max(1, imgWidth);
  const safeH = Math.max(1, imgHeight);
  const out: OcrParagraphBlock[] = [];

  for (const block of blocks || []) {
    for (const para of block.paragraphs || []) {
      const rawParaWords = (para.lines || []).flatMap((l) => l.words || []);
      const words = normalizeWordsWithBbox(rawParaWords, safeW, safeH);
      const fallbackText =
        words.map((w) => w.text).join(" ") || para.text || "";
      const cleanedParts = cleanTesseractOcrText(fallbackText, bundle);
      if (cleanedParts.length === 0) continue;
      const box = para.bbox || { x0: 0, y0: 0, x1: safeW, y1: safeH };
      const meanWordConf =
        words.length > 0
          ? words.reduce((s, w) => s + w.confidence, 0) / words.length
          : Number(para.confidence || 0);
      out.push({
        text: cleanedParts.join(" "),
        confidence: Number.isFinite(para.confidence)
          ? Number(para.confidence)
          : meanWordConf,
        bbox: {
          x0: box.x0 / safeW,
          y0: box.y0 / safeH,
          x1: box.x1 / safeW,
          y1: box.y1 / safeH,
        },
        words,
      });
    }
  }

  if (out.length === 0) {
    const cleaned = cleanTesseractOcrText(rawText, bundle);
    cleaned.forEach((pText, idx) => {
      const top = idx / Math.max(1, cleaned.length);
      const bottom = (idx + 1) / Math.max(1, cleaned.length);
      out.push({
        text: pText,
        confidence: 60,
        bbox: { x0: 0, y0: top, x1: 1, y1: bottom },
        words: pText
          .split(/\s+/)
          .filter(Boolean)
          .map((w, wIdx, arr) => ({
            text: w,
            confidence: 60,
            bbox: {
              x0: wIdx / Math.max(1, arr.length),
              y0: top,
              x1: (wIdx + 1) / Math.max(1, arr.length),
              y1: bottom,
            },
          })),
      });
    });
  }
  return out;
}

export interface TwoPassCandidate {
  bundle: TesseractLangBundle;
  metricProfile: FontMetricProfile;
  confidence: number;
  rawText: string;
  paragraphs: string[];
  blocks: OcrParagraphBlock[];
  metrics: OcrPassMetrics;
}

export function reconcileTwoPassParagraphs(
  primary: TwoPassCandidate,
  secondary: TwoPassCandidate | null
): {
  paragraphs: string[];
  dominantBundle: TesseractLangBundle;
} {
  if (!secondary) {
    return {
      paragraphs: primary.paragraphs,
      dominantBundle: primary.bundle,
    };
  }

  const primaryScore = scoreTesseractCandidate(
    primary.paragraphs,
    primary.confidence
  );
  const secondaryScore = scoreTesseractCandidate(
    secondary.paragraphs,
    secondary.confidence
  );

  const base = secondaryScore > primaryScore ? secondary : primary;
  const alt = base === primary ? secondary : primary;

  const baseBlocks = base.blocks;
  const altBlocks = alt.blocks;

  if (baseBlocks.length === 0 || altBlocks.length === 0) {
    return {
      paragraphs: base.paragraphs.length > 0 ? base.paragraphs : alt.paragraphs,
      dominantBundle: base.paragraphs.length > 0 ? base.bundle : alt.bundle,
    };
  }

  const usedAltIndices = new Set<number>();
  const fused: Array<{ y0: number; text: string; bundle: TesseractLangBundle }> =
    [];

  for (const bPara of baseBlocks) {
    let bestAltIdx = -1;
    let bestOverlap = 0;

    for (let i = 0; i < altBlocks.length; i++) {
      const aPara = altBlocks[i];
      const ov = bboxOverlapRatio(bPara.bbox, aPara.bbox);
      const yOverlap =
        Math.max(
          0,
          Math.min(bPara.bbox.y1, aPara.bbox.y1) -
            Math.max(bPara.bbox.y0, aPara.bbox.y0)
        ) /
        Math.max(
          1e-6,
          Math.min(
            bPara.bbox.y1 - bPara.bbox.y0,
            aPara.bbox.y1 - aPara.bbox.y0
          )
        );
      const combinedOv = Math.max(ov, yOverlap * 0.85);
      if (combinedOv >= 0.4 && combinedOv > bestOverlap) {
        bestOverlap = combinedOv;
        bestAltIdx = i;
      }
    }

    if (bestAltIdx === -1) {
      fused.push({ y0: bPara.bbox.y0, text: bPara.text, bundle: base.bundle });
      continue;
    }

    usedAltIndices.add(bestAltIdx);
    const aPara = altBlocks[bestAltIdx];

    const bParaScore = scoreTesseractCandidate([bPara.text], bPara.confidence);
    const aParaScore = scoreTesseractCandidate([aPara.text], aPara.confidence);

    const detectedBaseLang = detectLanguage(bPara.text);
    const detectedAltLang = detectLanguage(aPara.text);
    const altScriptMatchesAltBundle =
      (isArabicPreferredBundle(alt.bundle) &&
        detectedAltLang === "ar" &&
        detectedBaseLang !== "ur") ||
      (isUrduPreferredBundle(alt.bundle) &&
        detectedAltLang === "ur" &&
        detectedBaseLang !== "ar");

    if (
      aParaScore > bParaScore + 10 ||
      (altScriptMatchesAltBundle && aParaScore >= bParaScore - 2)
    ) {
      fused.push({ y0: aPara.bbox.y0, text: aPara.text, bundle: alt.bundle });
      continue;
    }

    if (bPara.words.length > 0 && aPara.words.length > 0) {
      const expectedBaseScript = isArabicPreferredBundle(base.bundle) ? "ar" : "ur";
      const paragraphFallbackScript: "ur" | "ar" | "mixed" =
        detectedBaseLang === "ar"
          ? "ar"
          : detectedBaseLang === "ur"
            ? "ur"
            : "mixed";

      const fusedWords = bPara.words.map((bw) => {
        const bwEval = scoreWordLanguageAlignment(
          bw.text,
          base.bundle,
          bw.confidence
        );
        if (
          bw.confidence >= 80 &&
          bwEval.script === expectedBaseScript &&
          !isLikelyOcrGibberish(bw.text)
        ) {
          return normalizeWordForScript(bw.text, expectedBaseScript);
        }

        let bestAw: OcrWordBox | null = null;
        let bestAwEval: {
          script: "ur" | "ar" | "en" | "neutral";
          score: number;
        } | null = null;
        for (const aw of aPara.words) {
          if (bboxOverlapRatio(bw.bbox, aw.bbox) < 0.35) continue;
          const awEval = scoreWordLanguageAlignment(
            aw.text,
            alt.bundle,
            aw.confidence
          );
          if (!bestAwEval || awEval.score > bestAwEval.score) {
            bestAwEval = awEval;
            bestAw = aw;
          }
        }

        const useAltWord = Boolean(
          bestAw && bestAwEval && bestAwEval.score > bwEval.score + 8
        );
        const chosenWord = useAltWord && bestAw ? bestAw.text : bw.text;
        const chosenScript =
          useAltWord && bestAwEval ? bestAwEval.script : bwEval.script;
        const targetNormScript: "ur" | "ar" | "en" | "mixed" =
          chosenScript === "ar" || chosenScript === "ur" || chosenScript === "en"
            ? chosenScript
            : paragraphFallbackScript;

        return normalizeWordForScript(chosenWord, targetNormScript);
      });

      const mergedLine = fusedWords.filter(Boolean).join(" ").trim();
      fused.push({
        y0: bPara.bbox.y0,
        text: isLikelyOcrGibberish(mergedLine)
          ? bPara.text
          : mergedLine || bPara.text,
        bundle: base.bundle,
      });
    } else {
      fused.push({ y0: bPara.bbox.y0, text: bPara.text, bundle: base.bundle });
    }
  }

  for (let i = 0; i < altBlocks.length; i++) {
    if (usedAltIndices.has(i)) continue;
    const aPara = altBlocks[i];
    if (
      aPara.text &&
      !isLikelyOcrGibberish(aPara.text) &&
      aPara.confidence >= 52 &&
      (aPara.text.match(/\p{L}/gu) || []).length >= 3
    ) {
      fused.push({ y0: aPara.bbox.y0, text: aPara.text, bundle: alt.bundle });
    }
  }

  fused.sort((a, b) => a.y0 - b.y0);
  const paragraphs = fused
    .map((f) => f.text.replace(/\s+/g, " ").trim())
    .filter((p) => p.length > 0 && !isLikelyOcrGibberish(p));

  return {
    paragraphs,
    dominantBundle: base.bundle,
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
      sharedPreprocessWorker = new OcrPreprocessWorker();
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
  if (typeof document === "undefined") {
    return {
      dataUrl: imageDataUrl,
      width: 1000,
      height: 1400,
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
        analysis: emptyAnalysis,
      });
    img.onload = async () => {
      const canvas = document.createElement("canvas");
      try {
        const maxAxis = Math.max(img.width, img.height);
        // Upscale low-res scans cleanly up to ~3.6-4x (~2550px vertical) so Nastaliq nuqtas & hairlines survive
        const targetMinAxis = metricProfile === "nastaliq" ? 2550 : 2300;
        const maxScale = metricProfile === "nastaliq" ? 3.8 : 3.2;
        const scale =
          maxAxis < targetMinAxis
            ? Math.min(maxScale, targetMinAxis / Math.max(1, maxAxis))
            : 1;
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) {
          resolve({
            dataUrl: imageDataUrl,
            width: img.width || 1000,
            height: img.height || 1400,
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
          analysis: processed.analysis,
        });
      } catch {
        resolve({
          dataUrl: imageDataUrl,
          width: img.width || 1000,
          height: img.height || 1400,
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

async function cropLineImagesFromDataUrl(
  preparedDataUrl: string,
  lineBands: Array<{ y0: number; y1: number }>,
  imgWidth: number,
  imgHeight: number
): Promise<Array<{ dataUrl: string; y0: number; y1: number }>> {
  if (typeof document === "undefined" || lineBands.length === 0) return [];
  return await new Promise((resolve) => {
    const img = new Image();
    img.onerror = () => resolve([]);
    img.onload = () => {
      const crops: Array<{ dataUrl: string; y0: number; y1: number }> = [];
      const padY = 6;
      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        resolve([]);
        return;
      }
      try {
        for (const band of lineBands.slice(0, 48)) {
          const y0 = Math.max(0, band.y0 - padY);
          const y1 = Math.min(imgHeight, band.y1 + padY);
          const h = Math.max(12, y1 - y0);
          canvas.width = imgWidth;
          canvas.height = h + 16;
          ctx.fillStyle = "#FFFFFF";
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 0, y0, imgWidth, h, 0, 8, imgWidth, h);
          crops.push({
            dataUrl: canvas.toDataURL("image/png"),
            y0,
            y1,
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
  requestedEngine?: OcrEngineId
): string {
  if (requestedEngine === "tesseract-per-line") return "tesseract-per-line";
  if (isArabicPreferredBundle(bundle)) return "tesseract-arabic-naskh";
  if (bundle === "eng") return "tesseract-eng";
  return "tesseract-urdu-nastaliq";
}

function extractWordBoxesFromBlocks(
  blocks: OcrParagraphBlock[]
): BookPage["ocrWordBoxes"] {
  const boxes: NonNullable<BookPage["ocrWordBoxes"]> = [];
  for (const para of blocks) {
    for (const w of para.words) {
      if (!w.text) continue;
      boxes.push({
        text: w.text,
        leftPct: Number((w.bbox.x0 * 100).toFixed(2)),
        topPct: Number((w.bbox.y0 * 100).toFixed(2)),
        widthPct: Number(((w.bbox.x1 - w.bbox.x0) * 100).toFixed(2)),
        heightPct: Number(((w.bbox.y1 - w.bbox.y0) * 100).toFixed(2)),
      });
      if (boxes.length >= 600) return boxes;
    }
  }
  return boxes.length > 0 ? boxes : undefined;
}

export async function runOnDeviceTesseractOcr(
  imageDataUrl: string,
  languageHint?: LanguageCode | OcrLanguageOverride,
  options?: {
    engine?: OcrEngineId;
    skipWatermarksAndUrls?: boolean;
    bookId?: string;
  }
): Promise<OcrApiResponse> {
  const ocrStartMs = Date.now();
  const { PSM } = await import("tesseract.js");
  // OFF by default per Fix Pack G: never white-fill unless explicitly opted in
  const skipWatermarks = Boolean(options?.skipWatermarksAndUrls);
  const requestedEngine = options?.engine || "auto";
  const normalizedHint: LanguageCode | undefined =
    !languageHint || languageHint === "auto" ? undefined : languageHint;
  const manualOverride = Boolean(
    languageHint && languageHint !== "auto" && languageHint !== "mixed"
  );

  const preprocessedCache = new Map<
    string,
    {
      dataUrl: string;
      width: number;
      height: number;
      analysis: ImageScriptAnalysis;
    }
  >();
  const getPrepared = async (
    profile: FontMetricProfile,
    enhanceMode: "soft_contrast" | "adaptive_binary" = "soft_contrast"
  ) => {
    const key = `${profile}_${enhanceMode}`;
    const cached = preprocessedCache.get(key);
    if (cached) return cached;
    const built = await preprocessDataUrlForTesseract(
      imageDataUrl,
      profile,
      skipWatermarks,
      enhanceMode
    );
    preprocessedCache.set(key, built);
    return built;
  };

  // Analyze pixels FIRST so an Arabic/Urdu page never gets misrouted to `eng` or `urd+eng`
  const initialPrepared = await getPrepared(
    normalizedHint === "ar" || requestedEngine === "tesseract-arabic-naskh"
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
    primaryBundle = pixelAnalysis.detectedImageScript === "arabic_script" ? "urd" : "eng";
  } else if (!manualOverride) {
    if (pixelAnalysis.detectedImageScript === "arabic_script") {
      primaryBundle = normalizedHint === "ar" ? "ara" : "urd";
    } else if (imageLooksRtl) {
      // Never route mixed-metric Nastaliq pages into "urd+eng" (which halluces Latin syllables like "tiie"/"hepa")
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
  } else if (
    normalizedHint === "en" &&
    pixelAnalysis.detectedImageScript === "arabic_script"
  ) {
    // Hard safety guard: never run English-only on an Arabic-script page
    primaryBundle = "urd";
  }

  const primaryProfile: FontMetricProfile =
    isArabicPreferredBundle(primaryBundle) ? "naskh" : "nastaliq";

  const attemptHistory: OcrAttemptDiagnostic[] = [];
  const allSkippedLines: string[] = [];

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
    }
  > => {
    const prepared = await getPrepared(metricProfile, enhanceMode);
    const worker = await getOnDeviceTesseractWorker(bundle);
    try {
      await worker.setParameters({
        preserve_interword_spaces: "1",
        user_defined_dpi: "300",
        tessedit_pageseg_mode: psmMode,
      });
    } catch {
      // Ignore optional parameter tuning error
    }
    const { data } = await withTimeout(
      worker.recognize(prepared.dataUrl, undefined, {
        text: true,
        blocks: true,
      }),
      35_000,
      `Tesseract (${bundle})`
    );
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
      prepared.height
    );
    const metrics = analyzeFontMetricsFromBlocks(data.blocks);
    const wordConfidences = blocks.flatMap((b) =>
      b.words.map((w) => w.confidence)
    );
    const quality = scoreOcrQuality({
      text: paragraphs.join("\n\n") || cleanText || unfilteredRawText,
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
    };
  };

  let pass1 = await runPass(primaryBundle, primaryProfile, PSM.AUTO, undefined, "soft_contrast");
  let pass2:
    | (TwoPassCandidate & {
        quality: OcrQualityBreakdown;
        skippedLines: string[];
        unfilteredRawText: string;
      })
    | null = null;

  if (requestedEngine === "tesseract-per-line") {
    try {
      const prepared = await getPrepared(primaryProfile, "soft_contrast");
      if (prepared.analysis.lineBands.length >= 3) {
        const lineCrops = await cropLineImagesFromDataUrl(
          prepared.dataUrl,
          prepared.analysis.lineBands,
          prepared.width,
          prepared.height
        );
        if (lineCrops.length >= 2) {
          const worker = await getOnDeviceTesseractWorker(primaryBundle);
          try {
            await worker.setParameters({
              preserve_interword_spaces: "1",
              user_defined_dpi: "300",
              tessedit_pageseg_mode: PSM.SINGLE_LINE,
            });
          } catch {
            // Ignore optional param tuning error
          }
          const lineTexts: string[] = [];
          const lineBlocks: OcrParagraphBlock[] = [];
          let confSum = 0;
          for (const crop of lineCrops) {
            const { data } = await withTimeout(
              worker.recognize(crop.dataUrl, undefined, { text: true, blocks: false }),
              12_000,
              `Tesseract per-line (${primaryBundle})`
            );
            const rawLine = (data.text || "").trim();
            const lineConf = Number.isFinite(data.confidence) ? data.confidence : 0;
            confSum += lineConf;
            const cleanedLine = cleanTesseractOcrText(rawLine, primaryBundle).join(" ");
            if (cleanedLine) {
              lineTexts.push(cleanedLine);
              lineBlocks.push({
                text: cleanedLine,
                confidence: lineConf,
                bbox: {
                  x0: 0.05,
                  y0: crop.y0 / Math.max(1, prepared.height),
                  x1: 0.95,
                  y1: crop.y1 / Math.max(1, prepared.height),
                },
                words: cleanedLine
                  .split(/\s+/)
                  .filter(Boolean)
                  .map((w, wIdx, arr) => ({
                    text: w,
                    confidence: lineConf,
                    bbox: {
                      x0: 0.05 + (wIdx / Math.max(1, arr.length)) * 0.9,
                      y0: crop.y0 / Math.max(1, prepared.height),
                      x1: 0.05 + ((wIdx + 1) / Math.max(1, arr.length)) * 0.9,
                      y1: crop.y1 / Math.max(1, prepared.height),
                    },
                  })),
              });
            }
          }
          const perLineJoined = lineTexts.join("\n");
          const avgLineConf = confSum / Math.max(1, lineCrops.length);
          const perLineQuality = scoreOcrQuality({
            text: perLineJoined,
            pageConfidence: avgLineConf,
            expectedImageScript: pixelAnalysis.detectedImageScript,
            languageHint:
              languageHint && languageHint !== "auto" ? languageHint : undefined,
          });
          attemptHistory.push({
            engine: "tesseract-per-line",
            model: modelLabelForBundle(primaryBundle),
            language: primaryBundle,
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
          pass2 = {
            bundle: primaryBundle,
            metricProfile: primaryProfile,
            confidence: avgLineConf,
            rawText: perLineJoined,
            unfilteredRawText: perLineJoined,
            paragraphs: lineTexts,
            blocks: lineBlocks,
            metrics: pass1.metrics,
            quality: perLineQuality,
            skippedLines: [],
          };
        }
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
    } catch {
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
      pass1.confidence < 72 ||
      pass1.metrics.lowConfWordRatio >= 0.16 ||
      pass1.paragraphs.length === 0;

    if (primaryBundle === "eng" || primaryBundle === "eng+urd") {
      const scriptMismatch =
        pixelAnalysis.detectedImageScript === "arabic_script" || hasRtlChars;
      if (!pass1.quality.passed || scriptMismatch || pass1.confidence < 68) {
        const urduPass = await runPass("urd", "nastaliq", PSM.AUTO, undefined, "soft_contrast");
        if (
          urduPass.quality.qualityScore >= pass1.quality.qualityScore ||
          scriptMismatch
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
      }
    } else if (primaryBundle === "urd" || primaryBundle === "urd+eng") {
      const shouldCheckArabicOrHybrid =
        needsCrossVerification ||
        pass1.metrics.likelyFontStyle === "naskh" ||
        hasPureArabic ||
        (hasRtlChars && !hasStrictUrdu);

      if (shouldCheckArabicOrHybrid) {
        try {
          const secondBundle: TesseractLangBundle =
            pass1.metrics.likelyFontStyle === "naskh" && !hasStrictUrdu
              ? "ara"
              : !pass1.quality.passed && primaryBundle === "urd"
                ? "urd"
                : !hasStrictUrdu
                  ? "ara"
                  : "urd+ara";
          const secondPsm =
            secondBundle === "urd" && !pass1.quality.passed
              ? PSM.SINGLE_BLOCK
              : PSM.AUTO;
          pass2 = await runPass(
            secondBundle,
            secondBundle === "ara" ? "naskh" : "nastaliq",
            secondPsm,
            undefined,
            "soft_contrast"
          );
          // If first Nastaliq block retry helped or Arabic check is still needed when still failing
          if (
            secondBundle === "urd" &&
            !pass2.quality.passed &&
            (!hasStrictUrdu || pass2.metrics.likelyFontStyle === "naskh")
          ) {
            const araCandidate = await runPass(
              "urd+ara",
              "nastaliq",
              PSM.SINGLE_BLOCK,
              undefined,
              "soft_contrast"
            );
            if (araCandidate.quality.qualityScore > pass2.quality.qualityScore) {
              pass2 = araCandidate;
            }
          }
        } catch {
          pass2 = null;
        }
      } else if (pass1.metrics.lineCount <= 1 && pass1.rawText.length > 40) {
        try {
          pass2 = await runPass("urd", "nastaliq", PSM.SINGLE_BLOCK, undefined, "soft_contrast");
        } catch {
          pass2 = null;
        }
      }
    } else if (primaryBundle === "ara" || primaryBundle === "ara+eng") {
      const shouldCheckNastaliqUrdu =
        needsCrossVerification ||
        pass1.metrics.likelyFontStyle === "nastaliq" ||
        hasStrictUrdu;

      if (shouldCheckNastaliqUrdu) {
        try {
          pass2 = await runPass(
            hasStrictUrdu ? "urd" : !pass1.quality.passed ? "ara" : "urd+ara",
            hasStrictUrdu ? "nastaliq" : "naskh",
            !pass1.quality.passed ? PSM.SINGLE_BLOCK : PSM.AUTO,
            undefined,
            "soft_contrast"
          );
        } catch {
          pass2 = null;
        }
      } else if (pass1.metrics.lineCount <= 1 && pass1.rawText.length > 40) {
        try {
          pass2 = await runPass("ara", "naskh", PSM.SINGLE_BLOCK, undefined, "soft_contrast");
        } catch {
          pass2 = null;
        }
      }
    }
  } else if (
    !pass1.quality.passed ||
    (pass1.metrics.lineCount <= 1 && pass1.rawText.length > 40)
  ) {
    try {
      pass2 = await runPass(primaryBundle, primaryProfile, PSM.SINGLE_BLOCK, undefined, "soft_contrast");
    } catch {
      pass2 = null;
    }
  }

  // Adaptive-binary retry if soft-contrast passes failed (e.g. uneven phone camera shadow)
  const bestPreRetry =
    pass2 && pass2.quality.qualityScore > pass1.quality.qualityScore
      ? pass2
      : pass1;
  if (!bestPreRetry.quality.passed) {
    try {
      const retryPass = await runPass(
        bestPreRetry.bundle,
        bestPreRetry.metricProfile,
        PSM.SINGLE_BLOCK,
        `${engineLabelForSelection(bestPreRetry.bundle, requestedEngine)}-retry-binary`,
        "adaptive_binary"
      );
      if (retryPass.quality.qualityScore > bestPreRetry.quality.qualityScore) {
        if (!pass2 || pass1.quality.qualityScore <= pass2.quality.qualityScore) {
          pass1 = retryPass;
        } else {
          pass2 = retryPass;
        }
      }
    } catch {
      // Ignore retry error; final gate handles low_quality cleanly
    }
  }

  const { paragraphs: reconciledParagraphs, dominantBundle } =
    reconcileTwoPassParagraphs(pass1, pass2);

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

  const learnedParagraphs = (partitionedFinal.cleanText || "")
    .split(/\n{2,}/)
    .map((p) => {
      const sanitized = forceRtlSanitize
        ? sanitizeRtlOcrText(p, { stripLatinNoise: true })
        : p;
      return applyLearnedOcrCorrections(sanitized, options?.bookId).text.trim();
    })
    .filter(Boolean);

  const finalJoinedText = learnedParagraphs.join("\n\n");
  const winnerCandidate =
    pass2 && pass2.quality.qualityScore > pass1.quality.qualityScore
      ? pass2
      : pass1;
  const finalQuality = scoreOcrQuality({
    text: finalJoinedText,
    wordConfidences: winnerCandidate.blocks.flatMap((b) =>
      b.words.map((w) => w.confidence)
    ),
    pageConfidence: winnerCandidate.confidence,
    expectedImageScript: pixelAnalysis.detectedImageScript,
    languageHint:
      languageHint && languageHint !== "auto" ? languageHint : undefined,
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
    chosenEngine: engineLabelForSelection(dominantBundle, requestedEngine),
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
    rawOcrText: winnerCandidate.unfilteredRawText.slice(0, 4000),
    finalText: finalJoinedText.slice(0, 4000),
    elapsedMs,
    pageWidthPx: initialPrepared.width,
    pageHeightPx: initialPrepared.height,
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
      wordBoxes: extractWordBoxesFromBlocks(winnerCandidate.blocks),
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
    notes: pass2
      ? "Scanned offline with Two-Pass Nastaliq/Naskh OCR."
      : "Scanned offline with On-Device Tesseract OCR.",
    ocrStatus: "done",
    confidence: finalQuality.meanConfidence,
    engine: diagnostics.chosenEngine,
    diagnostics,
    wordBoxes: extractWordBoxesFromBlocks(winnerCandidate.blocks),
  };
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
          resolve(canvas.toDataURL("image/jpeg", 0.9));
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
  extractedText: string
): Promise<boolean> {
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

    const ordered =
      latinCount >= rtlCount
        ? [...line.items].sort((a, b) => a.x - b.x)
        : line.items;

    let built = "";
    for (let idx = 0; idx < ordered.length; idx++) {
      const cur = ordered[idx];
      if (!built) {
        built = cur.str;
        continue;
      }
      const prev = ordered[idx - 1];
      const gap = cur.x - (prev.x + prev.w);
      const needsSpace =
        !/\s$/.test(built) &&
        !/^\s/.test(cur.str) &&
        (prev.w <= 0 || gap > 1.8 || /[\u0600-\u06FF]/.test(cur.str));
      built += (needsSpace ? " " : "") + cur.str;
    }

    return cleanPdfExtractedText(repairReversedRtlLine(built.replace(/\s+/g, " ").trim()));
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
  const extractedText = reconstructPdfPageLines(
    textContent.items as TextItemLike[]
  );
  const needsOcr = await withTimeout(
    pageNeedsOcr(page, extractedText),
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
  maxWidth = 2100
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

    return canvas.toDataURL("image/jpeg", 0.88);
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
      imageDataUrl: croppedDataUrl,
      ocrNotes: ocr.notes,
      ocrConfidence: ocr.confidence,
      ocrEngine: ocr.engine,
      ocrDiagnostics: ocr.diagnostics,
      ocrWordBoxes: ocr.wordBoxes,
    };
  } catch (err) {
    page = {
      pageNumber: 1,
      text: "",
      isScanned: true,
      ocrStatus: "error",
      imageDataUrl: croppedDataUrl,
      ocrNotes:
        err instanceof Error ? err.message : "On-device OCR could not finish.",
    };
  }

  return {
    id: bookId,
    title: title.trim() || "Scanned Page",
    sourceType: "image",
    primaryLanguage: page.text.trim() ? detectLanguage(page.text, detectedLang) : detectedLang,
    createdAt: now,
    updatedAt: now,
    pages: [page],
    rawText: (page.text || "").slice(0, 1200),
    coverDataUrl: croppedDataUrl,
    lastRead: {
      pageIndex: 0,
      sentenceIndex: 0,
      wordIndexInSentence: 0,
      progressPct: 0,
      updatedAt: now,
    },
  };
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
    const previewUrl = await fileToPreviewDataUrl(file, 1800);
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
      detail: "Cleaning Unicode & preparing text...",
    });
    const raw = await file.text();
    const cleaned = joinBrokenLines(normalizeArabicPresentationForms(raw)).trim();
    pages.push({
      pageNumber: 1,
      text: cleaned || raw.trim(),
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

export function createBookFromText(
  title: string,
  text: string,
  author?: string
): Book {
  const now = Date.now();
  const cleanText = joinBrokenLines(
    normalizeArabicPresentationForms(text || "")
  ).trim();
  const primaryLanguage = detectLanguage(cleanText);
  return {
    id: `book-${now}-${Math.random().toString(36).slice(2, 7)}`,
    title: title.trim() || "Untitled Note",
    author: author?.trim() || undefined,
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
      coverDataUrl = imgUrl;
      pages = [
        {
          pageNumber: 1,
          text: "",
          isScanned: true,
          ocrStatus: "pending",
          imageDataUrl: imgUrl,
        },
      ];
    } else {
      sourceType = "text";
      const raw = await blob.text();
      const cleaned = joinBrokenLines(normalizeArabicPresentationForms(raw)).trim();
      pages = [
        {
          pageNumber: 1,
          text: cleaned || raw.trim(),
          isScanned: false,
          ocrStatus: "done",
        },
      ];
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
    const imgUrl = await fileToPreviewDataUrl(file, 1500);
    coverDataUrl = imgUrl;
    pages = [
      {
        pageNumber: 1,
        text: "",
        isScanned: true,
        ocrStatus: "pending",
        imageDataUrl: imgUrl,
      },
    ];
  } else {
    sourceType = "text";
    const raw = await file.text();
    const cleaned = joinBrokenLines(normalizeArabicPresentationForms(raw)).trim();
    pages = [
      {
        pageNumber: 1,
        text: cleaned || raw.trim(),
        isScanned: false,
        ocrStatus: "done",
      },
    ];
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
