import JSZip from "jszip";
import mammoth from "mammoth";
import {
  pdfjsLib,
  openPdfFromBlob,
  openPdfFromExternalUri,
  openPdfFromFolder,
} from "./pdfConfig";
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
  stripRepeatingHeadersFooters,
  stripWatermarksAndUrls,
} from "./textProcessor";
import { saveBookFileBlob } from "./storage";
import { applyLearnedOcrCorrections } from "./adaptiveLearning";
import {
  checkExternalUriStatusNative,
  computeContentHash,
  computeUriFingerprintNative,
  readExternalUriBlobNative,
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

type TesseractLangBundle = "urd+eng" | "ara+eng" | "eng+urd" | "eng";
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
  if (languageHint === "ar") return "ara+eng";
  if (languageHint === "en") return "eng";
  return "urd+eng";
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

function cleanTesseractOcrText(
  rawText: string,
  langBundle: TesseractLangBundle
): string[] {
  const normalized = joinBrokenLines(normalizeArabicPresentationForms(rawText));

  return normalized
    .split(/\n{2,}/)
    .map((block) => {
      const cleaned = block.replace(/\s+/g, " ").trim();
      if (langBundle === "urd+eng") {
        return normalizeWordForScript(cleaned, "ur");
      }
      if (langBundle === "ara+eng") {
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
    if (bundle === "urd+eng") bonus += 8;
    else if (bundle === "ara+eng") bonus -= 6;
  } else if (pureArabicHits > 0 || isArabicLex || harakatHits >= 2) {
    script = "ar";
    bonus += pureArabicHits * 7 + harakatHits * 3 + (isArabicLex ? 14 : 0);
    if (bundle === "ara+eng") bonus += 8;
    else if (bundle === "urd+eng" && strictUrduHits === 0) bonus -= 4;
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
      (alt.bundle === "ara+eng" &&
        detectedAltLang === "ar" &&
        detectedBaseLang !== "ur") ||
      (alt.bundle === "urd+eng" &&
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
      const expectedBaseScript = base.bundle === "ara+eng" ? "ar" : "ur";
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

/**
 * Horizontal projection variance deskew: checks small angles (-5°..+5° in 0.5° steps)
 * on downscaled luminance buffer and rotates the canvas if skew >= 0.8°.
 */
function deskewCanvasInPlace(canvas: HTMLCanvasElement): void {
  const { width, height } = canvas;
  if (width < 120 || height < 120) return;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return;

  const sampleMax = 360;
  const scale = Math.min(1, sampleMax / Math.max(width, height));
  const sw = Math.max(40, Math.round(width * scale));
  const sh = Math.max(40, Math.round(height * scale));

  const sampleCanvas = document.createElement("canvas");
  sampleCanvas.width = sw;
  sampleCanvas.height = sh;
  let bestAngleDeg = 0;

  try {
    const sCtx = sampleCanvas.getContext("2d", { willReadFrequently: true });
    if (!sCtx) return;
    sCtx.drawImage(canvas, 0, 0, sw, sh);
    const data = sCtx.getImageData(0, 0, sw, sh).data;
    const bin = new Uint8Array(sw * sh);
    for (let i = 0, p = 0; i < data.length; i += 4, p++) {
      const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      bin[p] = lum < 165 ? 1 : 0;
    }

    const cx = sw * 0.5;
    const cy = sh * 0.5;
    let bestScore = -1;

    for (let deg = -5.0; deg <= 5.001; deg += 0.5) {
      const rad = (deg * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const rowSums = new Uint32Array(sh);

      for (let y = 0; y < sh; y += 2) {
        const dy = y - cy;
        const rowOff = y * sw;
        for (let x = 0; x < sw; x += 2) {
          if (bin[rowOff + x] === 0) continue;
          const ry = Math.round(cy + -(x - cx) * sin + dy * cos);
          if (ry >= 0 && ry < sh) {
            rowSums[ry]++;
          }
        }
      }

      let score = 0;
      for (let r = 0; r < sh; r++) {
        const c = rowSums[r];
        score += c * c;
      }
      if (score > bestScore) {
        bestScore = score;
        bestAngleDeg = deg;
      }
    }
  } finally {
    sampleCanvas.width = 0;
    sampleCanvas.height = 0;
  }

  if (Math.abs(bestAngleDeg) < 0.8) return;

  const rotatedCanvas = document.createElement("canvas");
  rotatedCanvas.width = width;
  rotatedCanvas.height = height;
  try {
    const rCtx = rotatedCanvas.getContext("2d", { willReadFrequently: true });
    if (!rCtx) return;
    rCtx.fillStyle = "#FFFFFF";
    rCtx.fillRect(0, 0, width, height);
    rCtx.translate(width / 2, height / 2);
    rCtx.rotate((bestAngleDeg * Math.PI) / 180);
    rCtx.drawImage(canvas, -width / 2, -height / 2);

    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(rotatedCanvas, 0, 0);
  } finally {
    rotatedCanvas.width = 0;
    rotatedCanvas.height = 0;
  }
}

async function preprocessDataUrlForTesseract(
  imageDataUrl: string,
  metricProfile: FontMetricProfile = "nastaliq",
  skipWatermarks = true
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
    img.onload = () => {
      const canvas = document.createElement("canvas");
      try {
        const maxAxis = Math.max(img.width, img.height);
        const targetMinAxis = metricProfile === "nastaliq" ? 2100 : 1900;
        const maxScale = metricProfile === "nastaliq" ? 2.5 : 2.3;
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

        const rawPixels = ctx.getImageData(
          0,
          0,
          canvas.width,
          canvas.height
        ).data;
        const analysis = analyzeImagePixelsForOcr(
          rawPixels,
          canvas.width,
          canvas.height
        );

        // White out edge watermark/URL header/footer strips before OCR
        if (skipWatermarks && analysis.maskedBands.length > 0) {
          ctx.fillStyle = "#FFFFFF";
          for (const band of analysis.maskedBands) {
            const topPx = Math.max(
              0,
              Math.floor((band.topPct / 100) * canvas.height) - 2
            );
            const hPx = Math.min(
              canvas.height - topPx,
              Math.ceil((band.heightPct / 100) * canvas.height) + 4
            );
            if (hPx > 0) {
              ctx.fillRect(0, topPx, canvas.width, hPx);
            }
          }
        }

        enhanceCanvasForOcr(canvas, {
          suppressWatermarks: skipWatermarks,
          metricProfile,
        });
        deskewCanvasInPlace(canvas);

        resolve({
          dataUrl: canvas.toDataURL("image/png"),
          width: canvas.width,
          height: canvas.height,
          analysis,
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

function modelLabelForBundle(bundle: TesseractLangBundle): string {
  if (bundle === "ara+eng") return "ara.traineddata + eng.traineddata";
  if (bundle === "eng") return "eng.traineddata";
  return "urd.traineddata + eng.traineddata";
}

function engineLabelForSelection(
  bundle: TesseractLangBundle,
  requestedEngine?: OcrEngineId
): string {
  if (requestedEngine === "tesseract-per-line") return "tesseract-per-line";
  if (bundle === "ara+eng") return "tesseract-arabic-naskh";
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
  const { PSM } = await import("tesseract.js");
  const skipWatermarks = options?.skipWatermarksAndUrls !== false;
  const requestedEngine = options?.engine || "auto";
  const normalizedHint: LanguageCode | undefined =
    !languageHint || languageHint === "auto" ? undefined : languageHint;
  const manualOverride = Boolean(
    languageHint && languageHint !== "auto" && languageHint !== "mixed"
  );

  const preprocessedCache = new Map<
    FontMetricProfile,
    {
      dataUrl: string;
      width: number;
      height: number;
      analysis: ImageScriptAnalysis;
    }
  >();
  const getPrepared = async (profile: FontMetricProfile) => {
    const cached = preprocessedCache.get(profile);
    if (cached) return cached;
    const built = await preprocessDataUrlForTesseract(
      imageDataUrl,
      profile,
      skipWatermarks
    );
    preprocessedCache.set(profile, built);
    return built;
  };

  // Analyze pixels FIRST so an Arabic/Urdu page never gets misrouted to `eng`
  const initialPrepared = await getPrepared(
    normalizedHint === "ar" || requestedEngine === "tesseract-arabic-naskh"
      ? "naskh"
      : "nastaliq"
  );
  const pixelAnalysis = initialPrepared.analysis;

  let primaryBundle: TesseractLangBundle =
    resolveTesseractLangBundle(normalizedHint);
  if (requestedEngine === "tesseract-urdu-nastaliq") {
    primaryBundle = "urd+eng";
  } else if (requestedEngine === "tesseract-arabic-naskh") {
    primaryBundle = "ara+eng";
  } else if (requestedEngine === "tesseract-eng") {
    primaryBundle = "eng";
  } else if (!manualOverride) {
    if (pixelAnalysis.detectedImageScript === "arabic_script") {
      primaryBundle = normalizedHint === "ar" ? "ara+eng" : "urd+eng";
    } else if (
      pixelAnalysis.detectedImageScript === "latin" &&
      !normalizedHint
    ) {
      primaryBundle = "eng";
    } else if (pixelAnalysis.detectedImageScript === "mixed") {
      primaryBundle = "urd+eng";
    }
  }

  const primaryProfile: FontMetricProfile =
    primaryBundle === "ara+eng" ? "naskh" : "nastaliq";

  const attemptHistory: OcrAttemptDiagnostic[] = [];
  const allSkippedLines: string[] = [];

  const runPass = async (
    bundle: TesseractLangBundle,
    metricProfile: FontMetricProfile,
    psmMode = PSM.AUTO,
    engineTag?: string
  ): Promise<
    TwoPassCandidate & { quality: OcrQualityBreakdown; skippedLines: string[] }
  > => {
    const prepared = await getPrepared(metricProfile);
    const worker = await getOnDeviceTesseractWorker(bundle);
    try {
      await worker.setParameters({
        preserve_interword_spaces: "1",
        user_defined_dpi: metricProfile === "nastaliq" ? "300" : "320",
        tessedit_pageseg_mode: psmMode,
      });
    } catch {
      // Ignore optional parameter tuning error
    }
    const { data } = await worker.recognize(prepared.dataUrl, undefined, {
      text: true,
      blocks: true,
    });
    const rawText = data.text || "";
    const confidence = Number.isFinite(data.confidence) ? data.confidence : 0;
    const { cleanText, skippedLines } = partitionWatermarkAndUrlLines(
      rawText,
      skipWatermarks
    );
    for (const s of skippedLines) {
      if (!allSkippedLines.includes(s)) allSkippedLines.push(s);
    }

    const paragraphs = cleanTesseractOcrText(cleanText || rawText, bundle);
    const blocks = extractParagraphBlocksFromPage(
      data.blocks,
      cleanText || rawText,
      bundle,
      prepared.width,
      prepared.height
    );
    const metrics = analyzeFontMetricsFromBlocks(data.blocks);
    const wordConfidences = blocks.flatMap((b) =>
      b.words.map((w) => w.confidence)
    );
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
      paragraphs,
      blocks,
      metrics,
      quality,
      skippedLines,
    };
  };

  let pass1 = await runPass(primaryBundle, primaryProfile, PSM.AUTO);
  let pass2:
    | (TwoPassCandidate & {
        quality: OcrQualityBreakdown;
        skippedLines: string[];
      })
    | null = null;

  if (requestedEngine === "tesseract-per-line") {
    try {
      pass2 = await runPass(
        primaryBundle,
        primaryProfile,
        PSM.SINGLE_BLOCK,
        "tesseract-per-line"
      );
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
      pass1.confidence < 74 ||
      pass1.metrics.lowConfWordRatio >= 0.16 ||
      pass1.paragraphs.length === 0;

    if (primaryBundle === "eng" || primaryBundle === "eng+urd") {
      const scriptMismatch =
        pixelAnalysis.detectedImageScript === "arabic_script" || hasRtlChars;
      if (!pass1.quality.passed || scriptMismatch || pass1.confidence < 68) {
        const urduPass = await runPass("urd+eng", "nastaliq", PSM.AUTO);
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
          pass2 = await runPass("ara+eng", "naskh", PSM.AUTO);
        }
      }
    } else if (primaryBundle === "urd+eng") {
      const shouldCheckNaskhArabic =
        needsCrossVerification ||
        pass1.metrics.likelyFontStyle === "naskh" ||
        hasPureArabic ||
        (hasRtlChars && !hasStrictUrdu);

      if (shouldCheckNaskhArabic) {
        try {
          pass2 = await runPass("ara+eng", "naskh", PSM.AUTO);
        } catch {
          pass2 = null;
        }
      } else if (pass1.metrics.lineCount <= 1 && pass1.rawText.length > 40) {
        try {
          pass2 = await runPass("urd+eng", "nastaliq", PSM.SINGLE_BLOCK);
        } catch {
          pass2 = null;
        }
      }
    } else if (primaryBundle === "ara+eng") {
      const shouldCheckNastaliqUrdu =
        needsCrossVerification ||
        pass1.metrics.likelyFontStyle === "nastaliq" ||
        hasStrictUrdu;

      if (shouldCheckNastaliqUrdu) {
        try {
          pass2 = await runPass("urd+eng", "nastaliq", PSM.AUTO);
        } catch {
          pass2 = null;
        }
      } else if (pass1.metrics.lineCount <= 1 && pass1.rawText.length > 40) {
        try {
          pass2 = await runPass("ara+eng", "naskh", PSM.SINGLE_BLOCK);
        } catch {
          pass2 = null;
        }
      }
    }
  } else if (pass1.metrics.lineCount <= 1 && pass1.rawText.length > 40) {
    try {
      pass2 = await runPass(primaryBundle, primaryProfile, PSM.SINGLE_BLOCK);
    } catch {
      pass2 = null;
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

  const learnedParagraphs = (partitionedFinal.cleanText || "")
    .split(/\n{2,}/)
    .map((p) => applyLearnedOcrCorrections(p, options?.bookId).text.trim())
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
      : dominantBundle === "ara+eng"
        ? "ar"
        : dominantBundle === "urd+eng"
          ? normalizedHint === "mixed" || !normalizedHint
            ? "mixed"
            : "ur"
          : "en";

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
      pixelAnalysis.maskedBands.length > 0 || allSkippedLines.length > 0,
    maskedBands: pixelAnalysis.maskedBands,
    skippedLines: allSkippedLines.slice(0, 12),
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
          ? `OCR quality low (${finalQuality.failureReasons.join(", ")}) — please review or retry.`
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

function enhanceCanvasForOcr(
  canvas: HTMLCanvasElement,
  options: {
    suppressWatermarks?: boolean;
    metricProfile?: FontMetricProfile;
  } = {}
): void {
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return;
  const { width, height } = canvas;
  const imgData = ctx.getImageData(0, 0, width, height);
  const d = imgData.data;
  const pixelCount = Math.floor(d.length / 4);
  if (pixelCount === 0) return;

  const hist = new Uint32Array(256);
  const lums = new Uint8Array(pixelCount);
  for (let i = 0, p = 0; i < d.length; i += 4, p++) {
    const lum = Math.min(
      255,
      Math.max(0, Math.round(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]))
    );
    lums[p] = lum;
    hist[lum]++;
  }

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

  const suppressWatermarks = Boolean(options.suppressWatermarks);
  const metricProfile: FontMetricProfile = options.metricProfile || "nastaliq";

  const cols = 12;
  const rows = 16;
  const tileBg = new Float32Array(cols * rows);
  if (suppressWatermarks && !shouldInvert && width >= 48 && height >= 48) {
    const cellW = width / cols;
    const cellH = height / rows;
    for (let r = 0; r < rows; r++) {
      const yStart = Math.floor(r * cellH);
      const yEnd = Math.min(height, Math.floor((r + 1) * cellH));
      for (let c = 0; c < cols; c++) {
        const xStart = Math.floor(c * cellW);
        const xEnd = Math.min(width, Math.floor((c + 1) * cellW));
        let sumTop = 0;
        let countTop = 0;
        for (let y = yStart; y < yEnd; y += 2) {
          const rowOff = y * width;
          for (let x = xStart; x < xEnd; x += 2) {
            const v = lums[rowOff + x];
            if (v >= 145) {
              sumTop += v;
              countTop++;
            }
          }
        }
        tileBg[r * cols + c] =
          countTop >= 8 ? sumTop / countTop : Math.max(200, highBound);
      }
    }
  }

  const span = Math.max(24, highBound - lowBound);
  const contrast = suppressWatermarks
    ? metricProfile === "naskh"
      ? 1.72
      : 1.48
    : 1.38;
  const bgClamp = metricProfile === "naskh" ? 174 : 182;
  const inkCurve = metricProfile === "naskh" ? 0.68 : 0.84;

  for (let y = 0; y < height; y++) {
    const rowGrid = Math.min(rows - 1, Math.floor((y * rows) / height));
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      const p = rowOff + x;
      const i = p * 4;
      let lum = lums[p];
      if (shouldInvert) lum = 255 - lum;

      let effectiveHigh = highBound;
      if (suppressWatermarks && !shouldInvert && tileBg[0] > 0) {
        const colGrid = Math.min(cols - 1, Math.floor((x * cols) / width));
        const localBg = tileBg[rowGrid * cols + colGrid];
        if (localBg > lowBound + 32) {
          effectiveHigh = localBg;
        }
      }

      const localSpan = Math.max(24, effectiveHigh - lowBound);
      const stretched =
        ((lum - lowBound) / (suppressWatermarks ? localSpan : span)) * 255;
      let adj = (stretched - 128) * contrast + 128;

      if (suppressWatermarks && !shouldInvert && stretched >= bgClamp) {
        adj = 255;
      } else if (suppressWatermarks && stretched <= 96) {
        adj = Math.min(adj, stretched * inkCurve);
      }

      if (adj < 0) adj = 0;
      else if (adj > 255) adj = 255;
      d[i] = adj;
      d[i + 1] = adj;
      d[i + 2] = adj;
    }
  }
  ctx.putImageData(imgData, 0, 0);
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

    return cleanPdfExtractedText(built.replace(/\s+/g, " ").trim());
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

export async function renderPdfPageToDataUrl(
  page: pdfjsLib.PDFPageProxy,
  maxWidth = 2100
): Promise<string> {
  const baseViewport = page.getViewport({ scale: 1.0 });
  const targetScale = Math.min(2.6, Math.max(2.0, maxWidth / baseViewport.width));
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

export async function prepareImportPreview(
  file: File,
  onProgress?: (progress: ExtractionProgress) => void,
  options?: {
    password?: string;
    ocrLanguageOverride?: OcrLanguageOverride;
    autoOcrDefault?: boolean;
  }
): Promise<import("../types/book").ImportPreviewDraft> {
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

  let pages: BookPage[] = [];
  let chapters: Array<{ title: string; pageNumber: number }> | undefined;
  let sourceType: BookSourceType = "text";
  let title = baseTitle;
  let author = "";
  let coverDataUrl: string | undefined;

  if (isPdfFile) {
    sourceType = "pdf";
    onProgress?.({
      stage: "Indexing PDF",
      currentPage: 0,
      totalPages: 1,
      detail: "Inspecting PDF pages locally...",
    });

    const managedPdf = await openPdfFromBlob(file, options?.password);
    try {
      const { pdf } = managedPdf;
      const totalPages = pdf.numPages;

      try {
        const meta = await pdf.getMetadata();
        const info = (meta?.info || {}) as { Title?: string; Author?: string };
        if (info.Title && info.Title.trim().length > 1) {
          title = info.Title.trim();
        }
        if (info.Author && info.Author.trim().length > 0) {
          author = info.Author.trim();
        }
      } catch {
        // Ignore optional metadata errors
      }

      const SCAN_BATCH = 5;
      for (let start = 1; start <= totalPages; start += SCAN_BATCH) {
        const end = Math.min(totalPages, start + SCAN_BATCH - 1);
        onProgress?.({
          stage: "Inspecting PDF",
          currentPage: end,
          totalPages,
          detail: `${end} / ${totalPages}`,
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
          const vp = firstPage.getViewport({ scale: 0.45 });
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
            coverDataUrl = thumbCanvas.toDataURL("image/jpeg", 0.72);
          }
        } finally {
          thumbCanvas.width = 0;
          thumbCanvas.height = 0;
          firstPage.cleanup();
        }
      } catch {
        // Optional cover
      }
    } finally {
      await managedPdf.destroy();
    }
  } else if (isEpubFile) {
    sourceType = "epub";
    const epub = await extractEpubArchive(file, baseTitle, onProgress);
    title = epub.title || baseTitle;
    pages = stripRepeatingHeadersFooters(epub.pages);
    chapters = epub.chapters;
  } else if (isDocxFile) {
    sourceType = "docx";
    onProgress?.({
      stage: "Inspecting DOCX",
      currentPage: 1,
      totalPages: 1,
      detail: "Reading paragraphs locally...",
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
    sourceType = "image";
    const imgUrl = await fileToPreviewDataUrl(file, 1800);
    coverDataUrl = imgUrl;
    pages.push({
      pageNumber: 1,
      text: "",
      isScanned: true,
      ocrStatus: "pending",
      imageDataUrl: imgUrl,
    });
  } else {
    sourceType = "text";
    const raw = await file.text();
    const cleaned = joinBrokenLines(normalizeArabicPresentationForms(raw)).trim();
    pages.push({
      pageNumber: 1,
      text: cleaned || raw.trim(),
      isScanned: false,
      ocrStatus: "done",
    });
  }

  const sampleText = pages
    .filter((p) => p.text)
    .slice(0, 5)
    .map((p) => p.text)
    .join("\n\n");
  const isScannedDoc = pages.some((p) => p.isScanned);
  const sampleLines = buildSampleLines(pages, 5);
  const hasGarbledText =
    Boolean(sampleText.trim()) &&
    (isLikelyOcrGibberish(sampleText) || isSparseOrWatermarkText(sampleText));
  const detectedLanguage: LanguageCode = sampleText.trim()
    ? detectLanguage(sampleText, isScannedDoc ? "mixed" : undefined)
    : isScannedDoc
      ? "mixed"
      : "en";

  const contentHash = await computeContentHash(file);
  const resolvedExt =
    ext ||
    (sourceType === "pdf"
      ? "pdf"
      : sourceType === "docx"
        ? "docx"
        : sourceType === "epub"
          ? "epub"
          : sourceType === "image"
            ? "jpg"
            : "txt");

  return {
    id: bookId,
    fileName: file.name,
    fileSizeBytes: file.size,
    title,
    author,
    sourceType,
    pageCount: Math.max(1, pages.length),
    detectedLanguage,
    isScannedDoc,
    autoRunOcr:
      options?.autoOcrDefault !== undefined
        ? options.autoOcrDefault
        : isScannedDoc,
    languageOverride: options?.ocrLanguageOverride || "auto",
    sampleLines,
    hasGarbledText,
    coverDataUrl,
    pages,
    chapters,
    sourceFile: file,
    contentHash,
    originalExt: resolvedExt,
  };
}

/**
 * Handles ALL Android external/shared URIs (`content://` / `file://`) IN PLACE without copying
 * the book binary into app storage (Add-on F). Reads PDF lazily via native range slices, or parses
 * EPUB/DOCX/TXT/Image transiently in RAM.
 */
export async function prepareImportPreviewFromContentUri(
  payload: {
    name: string;
    mimeType?: string;
    contentUri: string;
    size?: number;
    persisted?: boolean;
    lastModified?: number;
    canDeleteOriginal?: boolean;
  },
  onProgress?: (progress: ExtractionProgress) => void,
  options?: {
    password?: string;
    ocrLanguageOverride?: OcrLanguageOverride;
    autoOcrDefault?: boolean;
  }
): Promise<import("../types/book").ImportPreviewDraft> {
  const fileName = payload.name || "SharedDocument.pdf";
  const ext = fileName.split(".").pop()?.toLowerCase() || "pdf";
  const baseTitle =
    fileName
      .replace(/\.[^.]+$/, "")
      .replace(/[_-]+/g, " ")
      .trim() || "Untitled Document";
  const now = Date.now();
  const bookId = `book-${now}-${Math.random().toString(36).slice(2, 7)}`;

  onProgress?.({
    stage: "Linking Book In Place",
    currentPage: 0,
    totalPages: 1,
    detail: fileName,
  });

  const [fpRes, uriStatus] = await Promise.all([
    computeUriFingerprintNative(payload.contentUri).catch(() => null),
    checkExternalUriStatusNative(payload.contentUri).catch(() => null),
  ]);
  const fileSizeBytes = fpRes?.size || uriStatus?.size || payload.size || 0;
  const fingerprint =
    fpRes?.fingerprint || `uri_${fileSizeBytes}_${fileName}`;
  const persisted = uriStatus ? uriStatus.persisted : Boolean(payload.persisted);
  const canDeleteOriginal = uriStatus
    ? Boolean(uriStatus.canDeleteOriginal)
    : Boolean(payload.canDeleteOriginal);
  const lastModified = uriStatus?.lastModified || payload.lastModified || now;

  let pages: BookPage[] = [];
  let chapters: Array<{ title: string; pageNumber: number }> | undefined;
  let sourceType: BookSourceType = "pdf";
  let title = baseTitle;
  let author = "";
  let coverDataUrl: string | undefined;

  const isPdf = ext === "pdf" || payload.mimeType === "application/pdf";
  const isEpub = ext === "epub" || payload.mimeType === "application/epub+zip";
  const isDocx =
    ext === "docx" ||
    payload.mimeType ===
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  const isImage =
    Boolean(payload.mimeType?.startsWith("image/")) ||
    ["png", "jpg", "jpeg", "webp", "bmp", "gif", "heic", "heif"].includes(ext);

  if (isPdf) {
    sourceType = "pdf";
    const managedPdf = await openPdfFromExternalUri(
      payload.contentUri,
      fileSizeBytes > 0 ? fileSizeBytes : undefined,
      options?.password
    );
    if (!managedPdf) {
      throw new Error(
        "Could not read PDF directly from its storage link. Re-select the file."
      );
    }
    try {
      const { pdf } = managedPdf;
      const totalPages = pdf.numPages;

      try {
        const meta = await pdf.getMetadata();
        const info = (meta?.info || {}) as { Title?: string; Author?: string };
        if (info.Title && info.Title.trim().length > 1) title = info.Title.trim();
        if (info.Author && info.Author.trim().length > 0) author = info.Author.trim();
      } catch {
        // Ignore metadata failure
      }

      const SCAN_BATCH = 5;
      for (let start = 1; start <= totalPages; start += SCAN_BATCH) {
        const end = Math.min(totalPages, start + SCAN_BATCH - 1);
        onProgress?.({
          stage: "Inspecting PDF",
          currentPage: end,
          totalPages,
          detail: `${end} / ${totalPages}`,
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

      pages = stripRepeatingHeadersFooters(pages);

      try {
        const firstPage = await pdf.getPage(1);
        const thumbCanvas = document.createElement("canvas");
        try {
          const vp = firstPage.getViewport({ scale: 0.45 });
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
            coverDataUrl = thumbCanvas.toDataURL("image/jpeg", 0.72);
          }
        } finally {
          thumbCanvas.width = 0;
          thumbCanvas.height = 0;
          firstPage.cleanup();
        }
      } catch {
        // Optional cover
      }
    } finally {
      await managedPdf.destroy();
    }
  } else {
    const blob = await readExternalUriBlobNative(
      payload.contentUri,
      payload.mimeType
    );
    if (!blob || blob.size === 0) {
      throw new Error("Could not read this file from its Android storage link.");
    }
    if (isEpub) {
      sourceType = "epub";
      const epub = await extractEpubArchive(blob, baseTitle, onProgress);
      title = epub.title || baseTitle;
      pages = stripRepeatingHeadersFooters(epub.pages);
      chapters = epub.chapters;
    } else if (isDocx) {
      sourceType = "docx";
      onProgress?.({
        stage: "Inspecting DOCX",
        currentPage: 1,
        totalPages: 1,
        detail: "Reading paragraphs locally...",
      });
      const buffer = await blob.arrayBuffer();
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
    } else if (isImage) {
      sourceType = "image";
      const fileObj = new File([blob], fileName, {
        type: payload.mimeType || "image/jpeg",
      });
      const imgUrl = await fileToPreviewDataUrl(fileObj, 1800);
      coverDataUrl = imgUrl;
      pages.push({
        pageNumber: 1,
        text: "",
        isScanned: true,
        ocrStatus: "pending",
        imageDataUrl: imgUrl,
      });
    } else {
      sourceType = "text";
      const raw = await blob.text();
      const cleaned = joinBrokenLines(normalizeArabicPresentationForms(raw)).trim();
      pages.push({
        pageNumber: 1,
        text: cleaned || raw.trim(),
        isScanned: false,
        ocrStatus: "done",
      });
    }
  }

  const sampleText = pages
    .filter((p) => p.text)
    .slice(0, 5)
    .map((p) => p.text)
    .join("\n\n");
  const isScannedDoc = pages.some((p) => p.isScanned);
  const detectedLanguage: LanguageCode = sampleText.trim()
    ? detectLanguage(sampleText, isScannedDoc ? "mixed" : undefined)
    : isScannedDoc
      ? "mixed"
      : "en";

  return {
    id: bookId,
    fileName,
    fileSizeBytes: fileSizeBytes || undefined || 0,
    title,
    author,
    sourceType,
    pageCount: Math.max(1, pages.length),
    detectedLanguage,
    isScannedDoc,
    autoRunOcr:
      options?.autoOcrDefault !== undefined
        ? options.autoOcrDefault
        : isScannedDoc,
    languageOverride: options?.ocrLanguageOverride || "auto",
    sampleLines: buildSampleLines(pages, 5),
    hasGarbledText:
      Boolean(sampleText.trim()) &&
      (isLikelyOcrGibberish(sampleText) || isSparseOrWatermarkText(sampleText)),
    coverDataUrl,
    pages,
    chapters,
    sourceContentUri: payload.contentUri,
    sourceUri: payload.contentUri,
    sourceUriPersisted: persisted,
    sourceUriAccess: persisted ? "persisted" : "temporary",
    canDeleteOriginal,
    lastModified,
    fingerprint,
    originalExt: ext,
    contentHash: fingerprint,
  };
}

/**
 * Fast batch in-place importer for Add-on F multi-file picker & Add Folder scans.
 * Never copies original files into app storage; reads metadata, page count, sample pages,
 * and first-page cover thumbnail in <1-2s per PDF.
 */
export async function importNativeExternalBookInPlace(
  entry: {
    uri: string;
    name: string;
    mimeType?: string;
    size?: number;
    lastModified?: number;
    persisted?: boolean;
    canDeleteOriginal?: boolean;
    linkedFolderId?: string;
    linkedFolderName?: string;
  },
  options?: {
    existingByFingerprint?: Map<string, Book>;
    ocrLanguageOverride?: OcrLanguageOverride;
  }
): Promise<{ status: "imported" | "duplicate" | "skipped"; book?: Book }> {
  const fileName = entry.name || "Book.pdf";
  const ext = fileName.split(".").pop()?.toLowerCase() || "";
  const [fpRes, uriStatus] = await Promise.all([
    computeUriFingerprintNative(entry.uri).catch(() => null),
    checkExternalUriStatusNative(entry.uri).catch(() => null),
  ]);
  const size = fpRes?.size || uriStatus?.size || entry.size || 0;
  const fingerprint = fpRes?.fingerprint || `uri_${size}_${fileName}`;
  const existing = options?.existingByFingerprint?.get(fingerprint);
  if (existing) {
    return { status: "duplicate", book: existing };
  }

  const now = Date.now();
  const bookId = `book-${now}-${Math.random().toString(36).slice(2, 7)}`;
  const baseTitle =
    fileName
      .replace(/\.[^.]+$/, "")
      .replace(/[_-]+/g, " ")
      .trim() || "Untitled Book";

  let title = baseTitle;
  let author: string | undefined;
  let sourceType: BookSourceType = "text";
  let pages: BookPage[] = [];
  let chapters: Array<{ title: string; pageNumber: number }> | undefined;
  let coverDataUrl: string | undefined;

  const isPdf = ext === "pdf" || entry.mimeType === "application/pdf";
  const isEpub = ext === "epub" || entry.mimeType === "application/epub+zip";
  const isDocx =
    ext === "docx" ||
    entry.mimeType ===
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  const isImage =
    Boolean(entry.mimeType?.startsWith("image/")) ||
    ["png", "jpg", "jpeg", "webp", "bmp"].includes(ext);

  if (isPdf) {
    sourceType = "pdf";
    const managedPdf = await openPdfFromExternalUri(
      entry.uri,
      size > 0 ? size : undefined
    );
    if (!managedPdf) {
      return { status: "skipped" };
    }
    try {
      const { pdf } = managedPdf;
      const totalPages = Math.max(1, pdf.numPages);
      try {
        const meta = await pdf.getMetadata();
        const info = (meta?.info || {}) as { Title?: string; Author?: string };
        if (info.Title && info.Title.trim().length > 1) title = info.Title.trim();
        if (info.Author && info.Author.trim().length > 0) author = info.Author.trim();
      } catch {
        // Ignore optional metadata
      }

      // Inspect up to first 12 pages immediately for ultra-fast batch import,
      // and lazily populate remaining pages for instant opening
      const eagerCount = totalPages <= 40 ? totalPages : 12;
      for (let pNum = 1; pNum <= totalPages; pNum++) {
        if (pNum <= eagerCount) {
          const page = await pdf.getPage(pNum);
          try {
            const tc = await page.getTextContent();
            const extractedText = reconstructPdfPageLines(
              tc.items as TextItemLike[]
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
        } else {
          pages.push({
            pageNumber: pNum,
            text: "",
            isScanned: true,
            ocrStatus: "pending",
          });
        }
      }
      pages = stripRepeatingHeadersFooters(pages);

      try {
        const firstPage = await pdf.getPage(1);
        const thumbCanvas = document.createElement("canvas");
        try {
          const vp = firstPage.getViewport({ scale: 0.4 });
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
        // Optional cover
      }
    } finally {
      await managedPdf.destroy();
    }
  } else {
    const blob = await readExternalUriBlobNative(entry.uri, entry.mimeType);
    if (!blob || blob.size === 0) return { status: "skipped" };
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
      const imgUrl = await fileToPreviewDataUrl(
        new File([blob], fileName, { type: entry.mimeType || "image/jpeg" }),
        1800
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

  const sampleText = pages
    .filter((p) => p.text)
    .slice(0, 5)
    .map((p) => p.text)
    .join("\n\n");
  const isScannedDoc = pages.some((p) => p.isScanned);
  const primaryLanguage: LanguageCode = sampleText.trim()
    ? detectLanguage(sampleText, isScannedDoc ? "mixed" : undefined)
    : isScannedDoc
      ? "mixed"
      : "en";

  const persisted = uriStatus ? uriStatus.persisted : Boolean(entry.persisted);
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
    rawText: sampleText.slice(0, 1200),
    hasStoredPdfBlob: false,
    hasFolderOriginal: false,
    sourceUri: entry.uri,
    sourceUriPersisted: persisted,
    sourceUriAccess: persisted ? "persisted" : "temporary",
    linkedFolderId: entry.linkedFolderId,
    linkedFolderName: entry.linkedFolderName,
    fingerprint,
    lastModified: uriStatus?.lastModified || entry.lastModified || now,
    canDeleteOriginal:
      (uriStatus ? uriStatus.canDeleteOriginal : undefined) ??
      entry.canDeleteOriginal,
    coverDataUrl,
    contentHash: fingerprint,
    fileSizeBytes: size,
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
    await writeCoverToCache(book.id, coverDataUrl).catch(() => {});
  }
  await syncFullBookToFolder(book).catch(() => {});
  return { status: "imported", book };
}

export async function runPreviewSampleOcr(
  draft: import("../types/book").ImportPreviewDraft,
  languageOverride?: OcrLanguageOverride
): Promise<import("../types/book").ImportPreviewDraft> {
  const lang = languageOverride || draft.languageOverride || "auto";
  let imageUrl = draft.pages[0]?.imageDataUrl;

  if (!imageUrl && draft.sourceType === "pdf") {
    const managedPdf = draft.sourceUri || draft.sourceContentUri
      ? await openPdfFromExternalUri(
          (draft.sourceUri || draft.sourceContentUri)!,
          draft.fileSizeBytes
        )
      : draft.sourceFile
        ? await openPdfFromBlob(draft.sourceFile)
        : await openPdfFromFolder(draft.id, draft.originalExt || "pdf");
    if (managedPdf) {
      try {
        const firstPage = await managedPdf.pdf.getPage(1);
        try {
          imageUrl = await renderPdfPageToDataUrl(firstPage, 2100);
        } finally {
          firstPage.cleanup();
        }
      } finally {
        await managedPdf.destroy();
      }
    }
  }

  if (!imageUrl) return draft;

  const ocr = await runOnDeviceTesseractOcr(imageUrl, lang);
  const ocrText = ocr.paragraphs.map((p) => p.text).join("\n\n").trim();

  const updatedPages = draft.pages.map((p, idx) =>
    idx === 0
      ? {
          ...p,
          text: ocrText || p.text,
          isScanned: true,
          ocrStatus: ocr.ocrStatus || ("done" as const),
          ocrNotes: ocr.notes,
          ocrConfidence: ocr.confidence,
          ocrEngine: ocr.engine,
          ocrDiagnostics: ocr.diagnostics,
          ocrWordBoxes: ocr.wordBoxes,
        }
      : draft.sourceType === "pdf" && draft.hasGarbledText
        ? {
            ...p,
            text: "",
            isScanned: true,
            ocrStatus: "pending" as const,
          }
        : p
  );

  const sampleLines = buildSampleLines(updatedPages, 5);
  const detectedLanguage: LanguageCode = ocrText
    ? detectLanguage(ocrText, ocr.detectedPrimaryLanguage)
    : draft.detectedLanguage;

  return {
    ...draft,
    isScannedDoc: true,
    autoRunOcr: true,
    hasGarbledText:
      ocr.ocrStatus === "low_quality" ||
      !ocrText ||
      isLikelyOcrGibberish(ocrText),
    detectedLanguage,
    sampleLines,
    pages: updatedPages,
  };
}

export async function commitImportPreviewToLibrary(
  draft: import("../types/book").ImportPreviewDraft,
  onProgress?: (written: number, total: number) => void,
  options?: { keepSharedIntentCopy?: boolean }
): Promise<Book> {
  const effectiveSourceUri = draft.sourceUri || draft.sourceContentUri;
  let hasStoredPdfBlob = false;
  let hasFolderOriginal = false;

  // Add-on F: Never copy SAF/external-URI files into app storage unless caller explicitly opted into
  // keepSharedIntentCopy for temporary shared intents
  const shouldKeepIntentCopy =
    Boolean(options?.keepSharedIntentCopy) &&
    draft.sourceUriAccess === "temporary" &&
    Boolean(effectiveSourceUri);

  if (
    draft.sourceFile &&
    !effectiveSourceUri &&
    draft.sourceType === "pdf" &&
    draft.sourceFile.size <= 32 * 1024 * 1024
  ) {
    try {
      await saveBookFileBlob(draft.id, draft.sourceFile);
      hasStoredPdfBlob = true;
    } catch {
      hasStoredPdfBlob = false;
    }
  }

  const now = Date.now();
  const previewText = draft.pages
    .filter((p) => p.text)
    .slice(0, 5)
    .map((p) => p.text)
    .join("\n\n");

  const resolvedLanguage: LanguageCode =
    draft.languageOverride !== "auto"
      ? draft.languageOverride
      : previewText.trim()
        ? detectLanguage(previewText, draft.detectedLanguage)
        : draft.detectedLanguage;

  const baseBook: Book = {
    id: draft.id,
    title: draft.title.trim() || draft.fileName,
    author: draft.author.trim() || undefined,
    sourceType: draft.sourceType,
    primaryLanguage: resolvedLanguage,
    createdAt: now,
    updatedAt: now,
    pages: draft.pages,
    chapters: draft.chapters,
    rawText: previewText.slice(0, 1200),
    hasStoredPdfBlob,
    hasFolderOriginal,
    sourceUri: effectiveSourceUri,
    sourceUriPersisted: draft.sourceUriPersisted,
    sourceUriAccess: effectiveSourceUri
      ? shouldKeepIntentCopy
        ? "cache-copy"
        : draft.sourceUriAccess ||
          (draft.sourceUriPersisted ? "persisted" : "temporary")
      : undefined,
    linkedFolderId: draft.linkedFolderId,
    linkedFolderName: draft.linkedFolderName,
    fingerprint: draft.fingerprint || draft.contentHash,
    lastModified: draft.lastModified,
    canDeleteOriginal: draft.canDeleteOriginal,
    coverDataUrl: draft.coverDataUrl || draft.pages[0]?.imageDataUrl,
    contentHash: draft.contentHash,
    fileSizeBytes: draft.fileSizeBytes,
    originalFileName: draft.fileName,
    originalExt: draft.originalExt,
    lastRead: {
      pageIndex: 0,
      sentenceIndex: 0,
      wordIndexInSentence: 0,
      progressPct: 0,
      updatedAt: now,
    },
  };

  if (baseBook.coverDataUrl) {
    await writeCoverToCache(baseBook.id, baseBook.coverDataUrl).catch(() => {});
  }

  const syncedOriginal = await (async () => {
    let copyBlob: Blob | undefined = !effectiveSourceUri
      ? draft.sourceFile
      : undefined;
    if (shouldKeepIntentCopy && effectiveSourceUri) {
      copyBlob = (await readExternalUriBlobNative(effectiveSourceUri)) || undefined;
    }
    const wantCopy = Boolean(copyBlob) && (!effectiveSourceUri || shouldKeepIntentCopy);
    return await syncFullBookToFolder(baseBook, {
      sourceFile: wantCopy ? copyBlob : undefined,
      copyOriginal: wantCopy,
      onFileProgress: onProgress,
    });
  })();

  if (syncedOriginal) {
    baseBook.hasFolderOriginal = true;
  }

  return baseBook;
}
