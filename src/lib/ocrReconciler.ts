import type { BookPage } from "../types/book";
import {
  detectLanguage,
  isLikelyOcrGibberish,
  joinBrokenLines,
  normalizeArabicPresentationForms,
  normalizeArabicUrduVariants,
  sanitizeRtlOcrText,
} from "./textProcessor";

export type TesseractLangBundle =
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

export interface OcrLineBlock {
  text: string;
  confidence: number;
  bbox: { x0: number; y0: number; x1: number; y1: number };
  words: OcrWordBox[];
}

export interface OcrParagraphBlock {
  text: string;
  confidence: number;
  bbox: { x0: number; y0: number; x1: number; y1: number };
  words: OcrWordBox[];
  lines?: OcrLineBlock[];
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

export interface BboxCoordTransform {
  offsetX: number;
  offsetY: number;
  uncroppedW: number;
  uncroppedH: number;
  skewDeg: number;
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

export const STRICT_URDU_GLYPH_RE =
  /[\u0679\u0688\u0691\u06BA\u06D2\u06BE\u06AF\u0686\u067E\u0698\u06D3]/g;
export const PURE_ARABIC_GLYPH_RE =
  /[\u0629\u0649\u0623\u0625\u0624\u064B\u064C\u064D\u0670]/g;
const HARAKAT_GLYPH_RE = /[\u064B-\u0652\u0670]/g;

const COMMON_ENGLISH_WORDS_RE =
  /\b(?:the|and|for|that|this|with|from|are|was|were|have|has|not|but|you|your|can|will|all|one|two|book|page|chapter|author|islam|islamic|history|download|upload|urdu|arabic|english|reading|note|notes|part|volume|edition|published|copyright|gmail|library|contents|introduction|foundation|peace|city)\b/i;

const URDU_WORD_LEXICON_RE =
  /(?:^|[\s،۔؟!()«»"':])(کے|کی|کا|کو|سے|میں|پر|نے|اور|یہ|وہ|ہے|ہیں|تھا|تھی|تھے|ہو|ہوا|ہوئی|ہوئے|کر|کرتا|کرتی|کرتے|کرنا|کرنے|کیا|کیے|کہ|نہیں|بھی|تک|جب|اب|جو|جس|جن|والا|والے|والی|لیے|لئے|دیا|دے|لیا|سکتے|چاہیے|لیکن|کیونکہ|اگر|مگر|اپنے|اپنی|ہمارے|ہماری|اس|ان|بہت|کچھ|کوئی|کسی|سب|پاس|ساتھ|دوران|مطابق|ذریعے|پھر)(?=$|[\s،۔؟!()«»"':])/g;

const ARABIC_WORD_LEXICON_RE =
  /(?:^|[\s،۔؟!()«»"':])(بسم|الله|الرحمن|الرحيم|الحمد|رب|الذي|التي|الذين|أشهد|محمدا|عبده|رسوله|رسول|نبي|النبي|عليه|عليهم|عليها|وسلم|صلى|تعالى|سبحانه|عز|وجل|اللهم|آمين|رضي|رحمه|العالمين|السلام|عليكم|وبركاته|أعوذ|بالله|الشيطان|الرجيم|صدق|العظيم|في|من|عن|إلى|على|أن|إن|هذا|هذه|ذلك|تلك|كان|كانت|قال|قالت|يقول|حدثنا|أخبرنا|يا|أيها|آمنوا|وهو|وهي|لهم|منهم|بين|عند|مع|بعد|قبل|إذ|إذا|ثم|أو|بل|لكن|حتى|ليس|ما|لا|لم|لن|قد)(?=$|[\s،۔؟!()«»"':])/g;

export function normalizeWordForScript(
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

export function isPureRtlBundle(bundle: TesseractLangBundle): boolean {
  return bundle === "urd" || bundle === "ara" || bundle === "urd+ara";
}

export function isArabicPreferredBundle(bundle: TesseractLangBundle): boolean {
  return bundle === "ara" || bundle === "ara+eng";
}

export function isUrduPreferredBundle(bundle: TesseractLangBundle): boolean {
  return bundle === "urd" || bundle === "urd+ara" || bundle === "urd+eng";
}

export function cleanTesseractOcrText(
  rawText: string,
  langBundle: TesseractLangBundle
): string[] {
  const sanitized =
    langBundle === "eng"
      ? normalizeArabicPresentationForms(rawText)
      : sanitizeRtlOcrText(rawText, {
          stripLatinNoise: isPureRtlBundle(langBundle),
          repairReversed: false,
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
      const rtlLetters = (p.match(/[\u0600-\u06FF]/g) || []).length;
      const totalLetters = (p.match(/\p{L}/gu) || []).length;
      if (rtlLetters >= 3) {
        return true;
      }
      if (isLikelyOcrGibberish(p)) return false;
      return totalLetters >= 2 || /[\p{L}\p{N}]{2,}/u.test(p);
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

export function scoreTesseractCandidate(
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

export function mapProcessedBboxToNormalizedPage(
  box: { x0: number; y0: number; x1: number; y1: number },
  fallbackW: number,
  fallbackH: number,
  transform?: BboxCoordTransform
): { x0: number; y0: number; x1: number; y1: number } {
  const safeW = Math.max(1, transform?.uncroppedW || fallbackW);
  const safeH = Math.max(1, transform?.uncroppedH || fallbackH);
  const ox = transform?.offsetX ?? 0;
  const oy = transform?.offsetY ?? 0;
  const skewDeg = transform?.skewDeg ?? 0;

  let x0Px = box.x0 + ox;
  let y0Px = box.y0 + oy;
  let x1Px = box.x1 + ox;
  let y1Px = box.y1 + oy;

  if (Math.abs(skewDeg) >= 0.75) {
    const rad = (-skewDeg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const cx = safeW * 0.5;
    const cy = safeH * 0.5;
    const corners = [
      [x0Px, y0Px],
      [x1Px, y0Px],
      [x0Px, y1Px],
      [x1Px, y1Px],
    ].map(([px, py]) => {
      const dx = px - cx;
      const dy = py - cy;
      return [cx + dx * cos - dy * sin, cy + dx * sin + dy * cos];
    });
    x0Px = Math.min(...corners.map((c) => c[0]));
    x1Px = Math.max(...corners.map((c) => c[0]));
    y0Px = Math.min(...corners.map((c) => c[1]));
    y1Px = Math.max(...corners.map((c) => c[1]));
  }

  return {
    x0: Math.max(0, Math.min(1, x0Px / safeW)),
    y0: Math.max(0, Math.min(1, y0Px / safeH)),
    x1: Math.max(0, Math.min(1, x1Px / safeW)),
    y1: Math.max(0, Math.min(1, y1Px / safeH)),
  };
}

function normalizeWordsWithBbox(
  words: Array<{
    text?: string;
    confidence?: number;
    bbox?: { x0: number; y0: number; x1: number; y1: number };
  }>,
  imgWidth: number,
  imgHeight: number,
  coordTransform?: BboxCoordTransform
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
      bbox: mapProcessedBboxToNormalizedPage(box, safeW, safeH, coordTransform),
    });
  }
  return out;
}

export function extractParagraphBlocksFromPage(
  blocks: Array<{
    paragraphs?: Array<{
      text?: string;
      confidence?: number;
      bbox?: { x0: number; y0: number; x1: number; y1: number };
      lines?: Array<{
        text?: string;
        confidence?: number;
        bbox?: { x0: number; y0: number; x1: number; y1: number };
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
  imgHeight: number,
  coordTransform?: BboxCoordTransform
): OcrParagraphBlock[] {
  const safeW = Math.max(1, imgWidth);
  const safeH = Math.max(1, imgHeight);
  const out: OcrParagraphBlock[] = [];

  for (const block of blocks || []) {
    for (const para of block.paragraphs || []) {
      const lineBlocks: OcrLineBlock[] = [];
      for (const line of para.lines || []) {
        const lineWords = normalizeWordsWithBbox(
          line.words || [],
          safeW,
          safeH,
          coordTransform
        );
        const rawLineTxt = lineWords.map((w) => w.text).join(" ") || line.text || "";
        const cleanedLine = cleanTesseractOcrText(rawLineTxt, bundle).join(" ").trim();
        const fallbackClean = normalizeArabicPresentationForms(rawLineTxt)
          .replace(/\s+/g, " ")
          .trim();
        const finalLineText = cleanedLine || fallbackClean;
        if (!finalLineText && lineWords.length === 0) continue;
        const lBox = line.bbox || { x0: 0, y0: 0, x1: safeW, y1: safeH };
        const meanLineConf =
          lineWords.length > 0
            ? lineWords.reduce((s, w) => s + w.confidence, 0) / lineWords.length
            : Number(line.confidence || para.confidence || 0);
        lineBlocks.push({
          text: finalLineText,
          confidence: Number.isFinite(line.confidence)
            ? Number(line.confidence)
            : meanLineConf,
          bbox: mapProcessedBboxToNormalizedPage(lBox, safeW, safeH, coordTransform),
          words: lineWords,
        });
      }

      const words = lineBlocks.flatMap((l) => l.words);
      const fallbackText =
        lineBlocks.map((l) => l.text).join("\n") || para.text || "";
      const cleanedParts = cleanTesseractOcrText(fallbackText, bundle);
      const text = cleanedParts.join(" ").trim() || lineBlocks.map((l) => l.text).join(" ").trim();
      if (!text && words.length === 0) continue;
      const box = para.bbox || { x0: 0, y0: 0, x1: safeW, y1: safeH };
      const meanWordConf =
        words.length > 0
          ? words.reduce((s, w) => s + w.confidence, 0) / words.length
          : Number(para.confidence || 0);
      out.push({
        text,
        confidence: Number.isFinite(para.confidence)
          ? Number(para.confidence)
          : meanWordConf,
        bbox: mapProcessedBboxToNormalizedPage(box, safeW, safeH, coordTransform),
        words,
        lines: lineBlocks,
      });
    }
  }

  if (out.length === 0) {
    const cleaned = cleanTesseractOcrText(rawText, bundle);
    cleaned.forEach((pText, idx) => {
      const top = idx / Math.max(1, cleaned.length);
      const bottom = (idx + 1) / Math.max(1, cleaned.length);
      const words = pText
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
        }));
      out.push({
        text: pText,
        confidence: 60,
        bbox: { x0: 0, y0: top, x1: 1, y1: bottom },
        words,
        lines: [
          {
            text: pText,
            confidence: 60,
            bbox: { x0: 0, y0: top, x1: 1, y1: bottom },
            words,
          },
        ],
      });
    });
  }
  return out;
}

export function extractWordBoxesFromBlocks(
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
        widthPct: Number(Math.max(0.4, (w.bbox.x1 - w.bbox.x0) * 100).toFixed(2)),
        heightPct: Number(Math.max(0.8, (w.bbox.y1 - w.bbox.y0) * 100).toFixed(2)),
      });
      if (boxes.length >= 1200) return boxes;
    }
  }
  return boxes.length > 0 ? boxes : undefined;
}

function collectCandidateLines(candidate: TwoPassCandidate): OcrLineBlock[] {
  const lines: OcrLineBlock[] = [];
  for (const para of candidate.blocks) {
    if (para.lines && para.lines.length > 0) {
      for (const l of para.lines) {
        if (l.text.trim() || l.words.length > 0) lines.push(l);
      }
    } else if (para.text.trim()) {
      lines.push({
        text: para.text,
        confidence: para.confidence,
        bbox: para.bbox,
        words: para.words,
      });
    }
  }
  return lines.sort((a, b) => a.bbox.y0 - b.bbox.y0);
}

function lineVerticalOverlapRatio(
  a: { y0: number; y1: number },
  b: { y0: number; y1: number }
): number {
  const overlap = Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
  const minH = Math.max(1e-4, Math.min(a.y1 - a.y0, b.y1 - b.y0));
  return overlap / minH;
}

function mergeMissingWordsOnLine(
  baseLine: OcrLineBlock,
  altLine: OcrLineBlock,
  baseBundle: TesseractLangBundle,
  altBundle: TesseractLangBundle,
  allBaseWords: OcrWordBox[] = baseLine.words
): { text: string; words: OcrWordBox[] } {
  const baseWords = baseLine.words;
  const altWords = altLine.words;
  if (baseWords.length === 0) {
    return { text: altLine.text, words: altWords };
  }
  if (altWords.length === 0) {
    return { text: baseLine.text, words: baseWords };
  }

  const expectedBaseScript = isArabicPreferredBundle(baseBundle) ? "ar" : "ur";
  const detectedBaseLang = detectLanguage(baseLine.text);
  const lineFallbackScript: "ur" | "ar" | "mixed" =
    detectedBaseLang === "ar" ? "ar" : detectedBaseLang === "ur" ? "ur" : "mixed";

  const usedAlt = new Set<number>();
  const mergedBoxes: OcrWordBox[] = [];

  for (const bw of baseWords) {
    const bwEval = scoreWordLanguageAlignment(bw.text, baseBundle, bw.confidence);
    let bestAltIdx = -1;
    let bestAwEval: { script: "ur" | "ar" | "en" | "neutral"; score: number } | null = null;
    for (let i = 0; i < altWords.length; i++) {
      if (bboxOverlapRatio(bw.bbox, altWords[i].bbox) < 0.3) continue;
      usedAlt.add(i);
      const awEval = scoreWordLanguageAlignment(
        altWords[i].text,
        altBundle,
        altWords[i].confidence
      );
      if (!bestAwEval || awEval.score > bestAwEval.score) {
        bestAwEval = awEval;
        bestAltIdx = i;
      }
    }

    const keepBase =
      bw.confidence >= 80 &&
      bwEval.script === expectedBaseScript &&
      !isLikelyOcrGibberish(bw.text);
    const useAlt =
      !keepBase &&
      bestAltIdx >= 0 &&
      bestAwEval &&
      bestAwEval.score > bwEval.score + 6;

    const chosen = useAlt ? altWords[bestAltIdx] : bw;
    const chosenScript = useAlt && bestAwEval ? bestAwEval.script : bwEval.script;
    const normScript: "ur" | "ar" | "en" | "mixed" =
      chosenScript === "ar" || chosenScript === "ur" || chosenScript === "en"
        ? chosenScript
        : lineFallbackScript;
    const cleanText = normalizeWordForScript(chosen.text, normScript);
    if (cleanText) {
      mergedBoxes.push({ ...chosen, text: cleanText });
    }
  }

  // Rescue non-overlapping RTL words from alt line that base missed across all blocks
  for (let i = 0; i < altWords.length; i++) {
    if (usedAlt.has(i)) continue;
    const aw = altWords[i];
    const hasOverlap = allBaseWords.some((bw) => bboxOverlapRatio(bw.bbox, aw.bbox) >= 0.25);
    if (hasOverlap) continue;
    const awEval = scoreWordLanguageAlignment(aw.text, altBundle, aw.confidence);
    const rtlLetters = (aw.text.match(/[\u0600-\u06FF]/g) || []).length;
    if (rtlLetters >= 2 && awEval.score >= 16) {
      mergedBoxes.push({
        ...aw,
        text: normalizeWordForScript(aw.text, awEval.script === "ar" ? "ar" : lineFallbackScript),
      });
    }
  }

  const isRtlLine =
    isPureRtlBundle(baseBundle) ||
    /[\u0600-\u06FF]/.test(baseLine.text + " " + altLine.text);
  mergedBoxes.sort((a, b) => (isRtlLine ? b.bbox.x0 - a.bbox.x0 : a.bbox.x0 - b.bbox.x0));

  const mergedText = mergedBoxes.map((w) => w.text).filter(Boolean).join(" ").trim();
  return {
    text: mergedText || baseLine.text,
    words: mergedBoxes.length > 0 ? mergedBoxes : baseWords,
  };
}

export function reconcileTwoPassParagraphs(
  primary: TwoPassCandidate,
  secondary: TwoPassCandidate | null
): {
  paragraphs: string[];
  dominantBundle: TesseractLangBundle;
  wordBoxes?: BookPage["ocrWordBoxes"];
} {
  if (!secondary) {
    return {
      paragraphs: primary.paragraphs,
      dominantBundle: primary.bundle,
      wordBoxes: extractWordBoxesFromBlocks(primary.blocks),
    };
  }

  const primaryScore = scoreTesseractCandidate(primary.paragraphs, primary.confidence);
  const secondaryScore = scoreTesseractCandidate(secondary.paragraphs, secondary.confidence);

  const base = secondaryScore > primaryScore ? secondary : primary;
  const alt = base === primary ? secondary : primary;

  const baseLines = collectCandidateLines(base);
  const altLines = collectCandidateLines(alt);

  if (baseLines.length === 0 || altLines.length === 0) {
    const winner = baseLines.length >= altLines.length ? base : alt;
    return {
      paragraphs: winner.paragraphs.length > 0 ? winner.paragraphs : alt.paragraphs,
      dominantBundle: winner.bundle,
      wordBoxes: extractWordBoxesFromBlocks(winner.blocks),
    };
  }

  const allBaseWords = baseLines.flatMap((l) => l.words);
  const usedAltLineIdx = new Set<number>();
  const fusedLines: Array<{
    y0: number;
    y1: number;
    text: string;
    words: OcrWordBox[];
    bundle: TesseractLangBundle;
  }> = [];

  for (const bLine of baseLines) {
    let bestAltIdx = -1;
    let bestOverlap = 0;

    for (let i = 0; i < altLines.length; i++) {
      if (usedAltLineIdx.has(i)) continue;
      const ov = lineVerticalOverlapRatio(bLine.bbox, altLines[i].bbox);
      if (ov >= 0.42 && ov > bestOverlap) {
        bestOverlap = ov;
        bestAltIdx = i;
      }
    }

    if (bestAltIdx === -1) {
      fusedLines.push({
        y0: bLine.bbox.y0,
        y1: bLine.bbox.y1,
        text: bLine.text,
        words: bLine.words,
        bundle: base.bundle,
      });
      continue;
    }

    usedAltLineIdx.add(bestAltIdx);
    const aLine = altLines[bestAltIdx];
    const bScore = scoreTesseractCandidate([bLine.text], bLine.confidence);
    const aScore = scoreTesseractCandidate([aLine.text], aLine.confidence);

    if (aScore > bScore + 8 && aLine.words.length >= bLine.words.length) {
      fusedLines.push({
        y0: aLine.bbox.y0,
        y1: aLine.bbox.y1,
        text: aLine.text,
        words: aLine.words,
        bundle: alt.bundle,
      });
    } else {
      const merged = mergeMissingWordsOnLine(
        bLine,
        aLine,
        base.bundle,
        alt.bundle,
        allBaseWords
      );
      fusedLines.push({
        y0: bLine.bbox.y0,
        y1: Math.max(bLine.bbox.y1, aLine.bbox.y1),
        text: merged.text || bLine.text,
        words: merged.words,
        bundle: base.bundle,
      });
    }
  }

  // Rescue any whole lines present in alt pass that base missed completely (top/bottom/marginal lines)
  for (let i = 0; i < altLines.length; i++) {
    if (usedAltLineIdx.has(i)) continue;
    const aLine = altLines[i];
    const overlapWithExisting = fusedLines.some(
      (f) => lineVerticalOverlapRatio(f, aLine.bbox) >= 0.35
    );
    if (overlapWithExisting) continue;
    const rtlLetters = (aLine.text.match(/[\u0600-\u06FF]/g) || []).length;
    const totalLetters = (aLine.text.match(/\p{L}/gu) || []).length;
    if (
      rtlLetters >= 3 ||
      (totalLetters >= 3 && aLine.confidence >= 15 && !isLikelyOcrGibberish(aLine.text))
    ) {
      fusedLines.push({
        y0: aLine.bbox.y0,
        y1: aLine.bbox.y1,
        text: aLine.text,
        words: aLine.words,
        bundle: alt.bundle,
      });
    }
  }

  fusedLines.sort((a, b) => a.y0 - b.y0);

  // Group sorted visual lines into paragraphs cleanly by vertical gap
  const lineHeights = fusedLines
    .map((l) => Math.max(0.008, l.y1 - l.y0))
    .sort((a, b) => a - b);
  const medianLineH =
    lineHeights.length > 0 ? lineHeights[Math.floor(lineHeights.length / 2)] : 0.032;

  const paragraphStrings: string[] = [];
  let curLines: string[] = [];
  for (let i = 0; i < fusedLines.length; i++) {
    const fl = fusedLines[i];
    const cleanTxt = fl.text.replace(/\s+/g, " ").trim();
    if (!cleanTxt) continue;
    if (i > 0 && curLines.length > 0) {
      const gap = fl.y0 - fusedLines[i - 1].y1;
      const prevLineEndedPara = /[۔.!?؟]$/.test(curLines[curLines.length - 1]);
      if (gap > medianLineH * 0.85 || (prevLineEndedPara && gap > medianLineH * 0.45)) {
        paragraphStrings.push(curLines.join(" ").replace(/\s+/g, " ").trim());
        curLines = [];
      }
    }
    curLines.push(cleanTxt);
  }
  if (curLines.length > 0) {
    paragraphStrings.push(curLines.join(" ").replace(/\s+/g, " ").trim());
  }

  const allMergedBoxes: NonNullable<BookPage["ocrWordBoxes"]> = [];
  for (const fl of fusedLines) {
    for (const w of fl.words) {
      if (!w.text) continue;
      allMergedBoxes.push({
        text: w.text,
        leftPct: Number((w.bbox.x0 * 100).toFixed(2)),
        topPct: Number((w.bbox.y0 * 100).toFixed(2)),
        widthPct: Number(Math.max(0.4, (w.bbox.x1 - w.bbox.x0) * 100).toFixed(2)),
        heightPct: Number(Math.max(0.8, (w.bbox.y1 - w.bbox.y0) * 100).toFixed(2)),
      });
      if (allMergedBoxes.length >= 1200) break;
    }
    if (allMergedBoxes.length >= 1200) break;
  }

  return {
    paragraphs: paragraphStrings.filter(Boolean),
    dominantBundle: base.bundle,
    wordBoxes:
      allMergedBoxes.length > 0
        ? allMergedBoxes
        : extractWordBoxesFromBlocks(base.blocks),
  };
}
