import type {
  BookPage,
  LanguageCode,
  MonolingualCode,
  ParagraphBlock,
  ParsedDocument,
  SentenceChunk,
  TtsScriptSegment,
  WordToken,
} from "../types/book";
import {
  getLearnedWordRuleMap,
  normalizeWordLookupKey,
  type LearnedWordRule,
} from "./adaptiveLearning";

const STRICT_URDU_RE =
  /[\u0679\u0688\u0691\u06BA\u06D2\u06BE\u06AF\u0686\u067E\u0698\u06D3]/g;
const URDU_GLYPH_RE = /[\u06A9\u06CC\u06C1\u06D4\u06C3\u06C2]/g;
const PURE_ARABIC_MARKER_RE =
  /[\u0629\u0649\u0623\u0625\u0624\u064B\u064C\u064D\u0670]/g;
const ARABIC_SPECIFIC_RE =
  /[\u0629\u0649\u064A\u0643\u0647\u0623\u0625\u0624\u064B-\u0652\u0670]/g;
const ARABIC_SCRIPT_RE =
  /[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/g;
const LATIN_RE = /[A-Za-z]/g;
const SPEAKABLE_RE = /[\p{L}\p{N}]/u;

// Android TTS Binder transaction ceiling is 4000 chars; chunk cleanly at ~220-260 chars
export const ANDROID_TTS_MAX_CHARS = 3000;

const URDU_FUNCTION_WORDS_RE =
  /(?:^|[\s،۔؟!()«»"':])(کے|کی|کا|کو|سے|میں|پر|نے|اور|یہ|وہ|ہے|ہیں|تھا|تھی|تھے|ہو|ہوا|ہوئی|ہوئے|گا|گی|گے|کر|کرتا|کرتی|کرتے|کرنا|کرنے|کیا|کیے|کہ|نہیں|بھی|تک|جب|اب|جو|جس|جن|ہوتا|ہوتی|ہوتے|رہا|رہی|رہے|گیا|گئی|گئے|والا|والے|والی|لیے|لئے|دیا|دے|لیا|سکتے|سکتا|سکتی|چاہیے|چاہئے|چکا|چکی|چکے|از|ڈاکٹر|سیکرٹری|لیکن|کیونکہ|تاکہ|اگر|مگر|اپنے|اپنی|اپنا|ہمارے|ہماری|ہمارا|انھوں|انہوں|اس|ان|بہت|زیادہ|کچھ|کوئی|کسی|سب|پاس|ساتھ|دوران|بارے|مطابق|ذریعے|علاوہ|بغیر|پھر|کیوں|کیسے|کہاں|کون|گزار|بنا|بنی|بنے)(?=$|[\s،۔؟!()«»"':])/g;

const ARABIC_COMMON_WORDS_RE =
  /(?:^|[\s،۔؟!()«»"':])(بسم|اللہ|الله|للہ|لله|الرحمن|الرحيم|الرحیم|الحمد|رب|الذي|الذی|التي|التی|الذين|الذین|أشهد|أشہد|اشہد|محمدا|عبدہ|عبده|رسولہ|رسوله|رسول|نبي|نبی|النبي|النبی|وصفیہ|وخلیلہ|علیہ|عليه|عليهم|عليها|وسلم|صلى|تعالى|سبحانه|عز|وجل|تبارك|اللهم|آمين|آمیں|رضي|رحمه|وحدہ|وحده|لاشریک|لاشريك|الصالحات|العالمين|العالمین|إنما|الأعمال|بالنيات|سبحان|السلام|عليكم|علیکم|وبركاته|أعوذ|بالله|الشيطان|الرجيم|الرجیم|صدق|العظيم|العظیم|بنعمته|تتم|أدى|الرسالة|وبلغ|الأمانة|ونصح|الأمة|فصلى|تسليما|كثيرا|کثیرا|الہ|إله|في|من|عن|إلى|على|أن|إن|هذا|هذه|ذلك|تلك|كان|كانت|قال|قالت|يقول|حدثنا|أخبرنا|عنه|عنها|عنهم|أجمعين|يا|أيها|آمنوا|وهو|وهي|لهم|منهم|فيها|منها|بين|عند|مع|بعد|قبل|تحت|فوق|إذ|إذا|ثم|أو|بل|لكن|حتى|سوى|لدى|متى|بلى|أولى|أخرى|نحن|أنتم|ليس|ليست|ما|لا|لم|لن|قد)(?=$|[\s،۔؟!()«»"':])/g;

const REVERSED_URDU_MARKERS = new Set([
  "ےہ",
  "ںیہ",
  "ںیم",
  "روا",
  "ےک",
  "ےس",
  "ےن",
  "وک",
  "اک",
  "یک",
  "ہی",
  "اہک",
  "ایگ",
  "یئگ",
  "ےئگ",
  "یھت",
  "ےھت",
  "اھت",
  "ںیہن",
  "یھب",
  "نکیل",
  "بج",
  "ےیل",
  "رپ",
  "باتک",
]);

/**
 * Converts Arabic Presentation Forms A & B (FB50-FDFF, FE70-FEFF) & ligatures
 * into canonical Unicode NFC base characters cleanly.
 */
export function normalizeArabicPresentationForms(text: string): string {
  if (!text) return "";
  return text
    .replace(/\uFDFD/g, "بسم الله الرحمن الرحيم")
    .replace(/\uFDFA/g, "صلى الله عليه وسلم")
    .replace(/\uFDFB/g, "جل جلاله")
    .replace(/\uFDF2/g, "الله")
    .replace(/[\uFEFB\uFEFC]/g, "لا")
    .replace(/[\uFEF7\uFEF8]/g, "لأ")
    .replace(/[\uFEF9\uFEFA]/g, "لإ")
    .replace(/[\uFEF5\uFEF6]/g, "لآ")
    .normalize("NFKC")
    .normalize("NFC")
    .replace(/\u200C/g, " ")
    .replace(/[\u200B\u200D\u200E\u200F\u202A-\u202E\uFEFF\u0640]/g, "");
}

/**
 * Strips Urdu/Arabic diacritics. When `preservePhoneticMarks` is true, keeps
 * shadda (\u0651), word-final tanwin (\u064B-\u064D), and Urdu izafat kasra (\u0650)
 * at word endings so TTS voices keep stress and izafat pronunciation intact.
 */
export function stripDiacriticsFromText(
  text: string,
  preservePhoneticMarks = false
): string {
  const src = text || "";
  if (!preservePhoneticMarks) {
    return src.replace(/[\u064B-\u065F\u0670]/g, "");
  }
  return src
    .replace(/[\u064B-\u064D](?!$|\s|[.,،۔؟!؛:()«»])/g, "")
    .replace(/\u0650(?!$|\s|[.,،۔؟!؛:()«»])/g, "")
    .replace(/[\u064E\u064F\u0652-\u065F\u0670]/g, "");
}

const KNOWN_KEEP_URL_RE =
  /^(?:https?:\/\/|www\.)\S+$|^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|org|net|pk|in|edu|gov|info|io|co\.uk|org\.pk)$/i;

export interface SanitizeRtlReportItem {
  text: string;
  reason: string;
  retained: boolean;
}

function isLikelyLegitLatinToken(tok: string): boolean {
  if (!tok) return false;
  if (KNOWN_KEEP_URL_RE.test(tok)) return true;
  const bare = tok.replace(/[^A-Za-z0-9]/g, "");
  if (!bare) return false;
  if (/^\d+$/.test(bare)) return true;
  const alpha = bare.replace(/[^A-Za-z]/g, "");
  if (alpha.length >= 2 && /[aeiouyAEIOUY]/.test(alpha)) return true;
  if (/^[A-Z]{2,6}$/.test(alpha) && !/^[AI]{1}$/.test(alpha)) return true;
  return false;
}

/**
 * Cleans box-frame rule artifacts on Urdu/Arabic OCR text and flags/strips only
 * isolated stray noise without silently deleting real recognized words (including inline English words).
 */
export function sanitizeRtlOcrTextWithReport(
  text: string,
  options: { stripLatinNoise?: boolean; repairReversed?: boolean } = {}
): { text: string; flaggedItems: SanitizeRtlReportItem[] } {
  if (!text) return { text: "", flaggedItems: [] };
  const stripLatinNoise = options.stripLatinNoise === true;
  const shouldRepairReversed = options.repairReversed === true;
  const flaggedItems: SanitizeRtlReportItem[] = [];
  const normalized = normalizeArabicPresentationForms(text).replace(
    /\r\n/g,
    "\n"
  );

  const cleanedLines = normalized.split("\n").map((line) => {
    let out = (shouldRepairReversed ? repairReversedRtlLine(line) : line)
      .replace(/[|│┃¦¬¤§]+/g, " ")
      .replace(/(?:^|\s)[\[\]]+(?=\s|$)/g, " ")
      .replace(/(?:^|\s)[_=~\\/<>*^`]{2,}(?=\s|$)/g, " ")
      .replace(/(?:\s*[-=~_*•·+]{1,3}\s*){3,}/g, " ");

    const rtlCount = (
      out.match(/[\u0600-\u06FF\u0750-\u077F]/g) || []
    ).length;
    const latinCount = (out.match(/[A-Za-z]/g) || []).length;

    if (rtlCount >= 3 && rtlCount >= latinCount) {
      // Never delete real multi-letter English words (e.g. "Charter of Democracy");
      // clean glued 1-2 char Latin noise on RTL tokens and flag any suspicious artifacts.
      out = out
        .split(/\s+/)
        .map((tok) => {
          if (!tok) return "";
          const bareLatin = tok.replace(/[^A-Za-z]/g, "");
          const bareRtl = tok.replace(/[^\u0600-\u06FF]/g, "");
          if (stripLatinNoise && bareLatin.length > 0 && bareRtl.length === 0) {
            if (isLikelyLegitLatinToken(tok)) {
              return tok;
            }
            if (bareLatin.length <= 1) {
              flaggedItems.push({
                text: tok,
                reason: "isolated_1char_latin_artifact",
                retained: false,
              });
              return "";
            }
            // Keep suspicious 2+ char token intact instead of silently deleting user words; mark for debug
            flaggedItems.push({
              text: tok,
              reason: "suspicious_latin_in_rtl_line",
              retained: true,
            });
            return tok;
          }
          if (bareLatin.length > 0 && bareRtl.length > 0) {
            if (bareRtl.length >= 2 && bareLatin.length <= 2) {
              const cleaned = tok.replace(/[A-Za-z]/g, "");
              flaggedItems.push({
                text: tok,
                reason: "glued_latin_suffix_trimmed",
                retained: true,
              });
              return cleaned;
            }
            flaggedItems.push({
              text: tok,
              reason: "mixed_script_token",
              retained: true,
            });
            return tok;
          }
          return tok;
        })
        .filter(Boolean)
        .join(" ");
    }

    out = out
      .replace(/\s+[`^~|]+(?=\s|$)/g, " ")
      .replace(/\s{2,}/g, " ")
      .trim();

    return out;
  });

  const joined = cleanedLines
    .filter((l, idx, arr) => l.length > 0 || (idx > 0 && idx < arr.length - 1))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return { text: joined, flaggedItems };
}

export function sanitizeRtlOcrText(
  text: string,
  options: { stripLatinNoise?: boolean; repairReversed?: boolean } = {}
): string {
  return sanitizeRtlOcrTextWithReport(text, options).text;
}

/**
 * Normalizes Urdu and Eastern Arabic-Indic digits into standard ASCII digits
 * for clean TTS pronunciation while leaving original prose untouched when needed.
 */
export function normalizeIndicDigitsToAscii(text: string): string {
  return (text || "")
    .replace(/[\u0660-\u0669]/g, (d) =>
      String.fromCharCode(48 + (d.charCodeAt(0) - 0x0660))
    )
    .replace(/[\u06F0-\u06F9]/g, (d) =>
      String.fromCharCode(48 + (d.charCodeAt(0) - 0x06f0))
    );
}

/**
 * Repairs visually-reversed RTL text produced by legacy PDF encoders
 * (where "کتاب" appears as "باتک" and tokens start with word-final forms ے/ں/ۃ/ة).
 */
export function repairReversedRtlLine(line: string): string {
  if (!line || !/[\u0600-\u06FF]/.test(line)) return line;
  const tokens = line.trim().split(/\s+/).filter(Boolean);
  if (tokens.length < 2) return line;

  let reversedHits = 0;
  let forwardHits = 0;

  for (const rawTok of tokens) {
    const bare = rawTok.replace(/[^\u0600-\u06FF]/g, "");
    if (bare.length < 2) continue;
    // Badi ye (ے), Noon Ghunna (ں), and Taa Marbuta (ۃ/ة) NEVER begin a real multi-char Urdu/Arabic word
    if (/^[\u06D2\u06BA\u06C3\u0629\u0649]/.test(bare)) {
      reversedHits += 2;
    }
    if (REVERSED_URDU_MARKERS.has(bare)) {
      reversedHits += 2;
    }
    if (
      new RegExp(URDU_FUNCTION_WORDS_RE.source).test(` ${bare} `) ||
      new RegExp(ARABIC_COMMON_WORDS_RE.source).test(` ${bare} `)
    ) {
      forwardHits += 2;
    }
  }

  const minReversedHits = tokens.length === 2 ? 2 : 4;
  if (reversedHits >= minReversedHits && reversedHits > forwardHits * 1.35) {
    // Reverse characters inside each pure RTL token and reverse RTL contiguous runs
    const fixedTokens = tokens.map((tok) => {
      if (
        /[\u0600-\u06FF]/.test(tok) &&
        !/[A-Za-z]/.test(tok) &&
        !/^[\d.]+$/.test(tok)
      ) {
        const chars = Array.from(tok);
        return chars
          .reverse()
          .map((c) => {
            if (c === "(") return ")";
            if (c === ")") return "(";
            if (c === "«") return "»";
            if (c === "»") return "«";
            return c;
          })
          .join("");
      }
      return tok;
    });
    fixedTokens.reverse();
    const candidate = fixedTokens.join(" ");
    // Verify the repaired line genuinely has strictly more forward Urdu/Arabic dictionary words
    let postForwardHits = 0;
    for (const tok of fixedTokens) {
      const bare = tok.replace(/[^\u0600-\u06FF]/g, "");
      if (bare.length < 2) continue;
      if (
        new RegExp(URDU_FUNCTION_WORDS_RE.source).test(` ${bare} `) ||
        new RegExp(ARABIC_COMMON_WORDS_RE.source).test(` ${bare} `)
      ) {
        postForwardHits += 2;
      }
    }
    if (postForwardHits > forwardHits) {
      return candidate;
    }
  }

  return line;
}

/**
 * Normalizes Arabic vs Urdu variants cleanly based on detected or specified target script.
 */
export function normalizeArabicUrduVariants(
  text: string,
  target: "ur" | "ar"
): string {
  if (target === "ar") {
    return text
      .replace(/\u06A9/g, "\u0643") // ک -> ك
      .replace(/[\u06C1\u06BE]/g, "\u0647") // ہ ھ -> ه
      .replace(/\u06C3/g, "\u0629") // ۃ -> ة
      .replace(/\u06CC/g, "\u064A") // ی -> ي
      .replace(/\u06D2/g, "\u064A") // ے -> ي
      .replace(/\u06D4/g, ".");
  }
  return text
    .replace(/\u064A/g, "\u06CC") // ي -> ی
    .replace(/\u0649/g, "\u06CC") // ى -> ی
    .replace(/\u0643/g, "\u06A9") // ك -> ک
    .replace(/\u0647/g, "\u06C1") // ه -> ہ
    .replace(/\u0629/g, "\u06C3"); // ة -> ۃ
}

function normalizeToUrduCheckForm(text: string): string {
  return normalizeArabicUrduVariants(
    stripDiacriticsFromText(normalizeArabicPresentationForms(text)),
    "ur"
  );
}

function normalizeToArabicCheckForm(text: string): string {
  return normalizeArabicUrduVariants(
    stripDiacriticsFromText(normalizeArabicPresentationForms(text)),
    "ar"
  );
}

const ALIF_MAQSURA_MAP: Record<string, string> = {
  على: "على",
  علی: "على",
  إلى: "إلى",
  إلی: "إلى",
  الی: "إلى",
  صلى: "صلى",
  صلی: "صلى",
  فصلى: "فصلى",
  فصلی: "فصلى",
  تعالى: "تعالى",
  تعالی: "تعالى",
  حتى: "حتى",
  حتی: "حتى",
  أدى: "أدى",
  أدی: "أدى",
  ادی: "أدى",
  سوى: "سوى",
  سوی: "سوى",
  لدى: "لدى",
  لدی: "لدى",
  متى: "متى",
  متی: "متى",
  بلى: "بلى",
  بلی: "بلى",
  أعلى: "أعلى",
  أعلی: "أعلى",
  أولى: "أولى",
  أولی: "أولى",
  أخرى: "أخرى",
  أخری: "أخرى",
  هدى: "هدى",
  ہدی: "هدى",
  عيسى: "عيسى",
  عیسی: "عيسى",
  موسى: "موسى",
  موسی: "موسى",
  مصطفى: "مصطفى",
  مصطفی: "مصطفى",
};

const URDU_NUM_0_99: string[] = [
  "صفر", "ایک", "دو", "تین", "چار", "پانچ", "چھ", "سات", "آٹھ", "نو",
  "دس", "گیارہ", "بارہ", "تیرہ", "چودہ", "پندرہ", "سولہ", "سترہ", "اٹھارہ", "انیس",
  "بیس", "اکیس", "بائیس", "تئیس", "چوبیس", "پچیس", "چھبیس", "ستائیس", "اٹھائیس", "انتیس",
  "تیس", "اکتیس", "بتیس", "تینتیس", "چونتیس", "پینتیس", "چھتیس", "سینتیس", "اڑتیس", "انتالیس",
  "چالیس", "اکتالیس", "بیالیس", "تینتالیس", "چوالیس", "پینتالیس", "چھیالیس", "سینتالیس", "اڑتالیس", "انچاس",
  "پچاس", "اکیاون", "باون", "ترپن", "چون", "پچپن", "چھپن", "ستاون", "اٹھاون", "انسٹھ",
  "ساٹھ", "اکسٹھ", "باسٹھ", "تریسٹھ", "چونسٹھ", "پینسٹھ", "چھیاسٹھ", "سڑسٹھ", "اڑسٹھ", "انہتر",
  "ستر", "اکہتر", "بہتر", "تہتر", "چوہتر", "پچہتر", "چھہتر", "ستتر", "اٹھہتر", "اناسی",
  "اسی", "اکیاسی", "بیاسی", "تراسی", "چوراسی", "پچاسی", "چھیاسی", "ستاسی", "اٹھاسی", "نواسی",
  "نوے", "اکانوے", "بانوے", "ترانوے", "چورانوے", "پچانوے", "چھیانوے", "ستانوے", "اٹھانوے", "ننانوے",
];

function integerToUrduWords(n: number): string {
  if (!Number.isFinite(n) || n < 0 || !Number.isInteger(n) || n > 9999999) {
    return String(n);
  }
  if (n < 100) return URDU_NUM_0_99[n];
  const parts: string[] = [];
  let rem = n;
  if (rem >= 100000) {
    const lakhs = Math.floor(rem / 100000);
    rem %= 100000;
    parts.push(`${integerToUrduWords(lakhs)} لاکھ`);
  }
  if (rem >= 1000) {
    const thousands = Math.floor(rem / 1000);
    rem %= 1000;
    parts.push(`${integerToUrduWords(thousands)} ہزار`);
  }
  if (rem >= 100) {
    const hundreds = Math.floor(rem / 100);
    rem %= 100;
    parts.push(`${URDU_NUM_0_99[hundreds]} سو`);
  }
  if (rem > 0) {
    parts.push(URDU_NUM_0_99[rem]);
  }
  return parts.join(" ");
}

function decimalFractionToWords(frac: string, target: "ur" | "ar"): string {
  const digitsOnly = frac.replace(/\D/g, "");
  if (!digitsOnly) return "";
  if (!digitsOnly.startsWith("0") && digitsOnly.length <= 2) {
    const num = Number(digitsOnly);
    return target === "ur" ? integerToUrduWords(num) : integerToArabicWords(num);
  }
  return Array.from(digitsOnly)
    .map((ch) => (target === "ur" ? URDU_NUM_0_99[Number(ch)] : integerToArabicWords(Number(ch))))
    .join(" ");
}

function ordinalToUrduWords(n: number, suffix: string): string {
  if (!Number.isFinite(n) || n <= 0 || !Number.isInteger(n) || n > 999) {
    return `${n}${suffix}`;
  }
  const isFeminineOrOblique = suffix === "ویں" || suffix === "وی";
  if (n === 1) return isFeminineOrOblique ? (suffix === "وی" ? "پہلی" : "پہلی") : "پہلا";
  if (n === 2) return isFeminineOrOblique ? "دوسری" : "دوسرا";
  if (n === 3) return isFeminineOrOblique ? "تیسری" : "تیسرا";
  if (n === 4) return isFeminineOrOblique ? "چوتھی" : "چوتھا";
  if (n === 6) return isFeminineOrOblique ? "چھٹی" : "چھٹا";
  return `${integerToUrduWords(n)}${suffix}`;
}

const ARABIC_ONES = ["", "واحد", "اثنان", "ثلاثة", "أربعة", "خمسة", "ستة", "سبعة", "ثمانية", "تسعة"];
const ARABIC_TENS = ["", "عشرة", "عشرون", "ثلاثون", "أربعون", "خمسون", "ستون", "سبعون", "ثمانون", "تسعون"];

function integerToArabicWords(n: number): string {
  if (!Number.isFinite(n) || n < 0 || !Number.isInteger(n) || n > 99999) {
    return String(n);
  }
  if (n === 0) return "صفر";
  if (n === 10) return "عشرة";
  if (n === 11) return "أحد عشر";
  if (n === 12) return "اثنا عشر";
  if (n >= 13 && n <= 19) return `${ARABIC_ONES[n - 10]} عشر`;
  if (n < 10) return ARABIC_ONES[n];
  if (n < 100) {
    const u = n % 10;
    const t = Math.floor(n / 10);
    return u === 0 ? ARABIC_TENS[t] : `${ARABIC_ONES[u]} و${ARABIC_TENS[t]}`;
  }
  const parts: string[] = [];
  let rem = n;
  if (rem >= 1000) {
    const th = Math.floor(rem / 1000);
    rem %= 1000;
    parts.push(th === 1 ? "ألف" : th === 2 ? "ألفان" : `${integerToArabicWords(th)} آلاف`);
  }
  if (rem >= 100) {
    const h = Math.floor(rem / 100);
    rem %= 100;
    const hNames = ["", "مائة", "مائتان", "ثلاثمائة", "أربعمائة", "خمسمائة", "ستمائة", "سبعمائة", "ثمانمائة", "تسعمائة"];
    parts.push(hNames[h]);
  }
  if (rem > 0) parts.push(integerToArabicWords(rem));
  return parts.join(" و");
}

function expandHonorificsAndAbbreviations(
  text: string,
  target: "ur" | "ar"
): string {
  const salla = target === "ur" ? "صلی اللہ علیہ وسلم" : "صلى الله عليه وسلم";
  const alayh = target === "ur" ? "علیہ السلام" : "عليه السلام";
  const rahim = target === "ur" ? "رحمۃ اللہ علیہ" : "رحمه الله";
  const radhi = target === "ur" ? "رضی اللہ عنہ" : "رضي الله عنه";
  const radhiHa = target === "ur" ? "رضی اللہ عنہا" : "رضي الله عنها";
  const radhiHum = target === "ur" ? "رضی اللہ عنہم" : "رضي الله عنهم";

  return text
    .replace(/\uFDFA/g, salla)
    .replace(/\u0610/g, salla)
    .replace(/\u0611/g, alayh)
    .replace(/\u0612/g, rahim)
    .replace(/\u0613/g, radhi)
    .replace(/\u0614/g, target === "ur" ? "" : "تخلص")
    .replace(/\uFDFB/g, target === "ur" ? "جل جلالہ" : "جل جلاله")
    .replace(/\(\s*(?:ص|صلعم|صلی\s*اللہ\s*علیہ\s*وسلم)\s*\)/g, ` ${salla} `)
    .replace(/\(\s*ع\s*\)/g, ` ${alayh} `)
    .replace(/\(\s*(?:رح|رحمہ)\s*\)/g, ` ${rahim} `)
    .replace(/\(\s*رض\s*\)/g, ` ${radhi} `)
    .replace(/(?:^|\s)رضی\s*اللہ\s*عنہا(?=\s|$|[۔،])/g, ` ${radhiHa}`)
    .replace(/(?:^|\s)رضی\s*اللہ\s*عنہم(?=\s|$|[۔،])/g, ` ${radhiHum}`)
    .replace(/\b(?:ڈاکٹر|Dr\.)\s*/gi, target === "ur" ? "ڈاکٹر " : "الدكتور ");
}

export function normalizeArabicForTts(
  text: string,
  stripDiacritics = false
): string {
  let out = expandHonorificsAndAbbreviations(normalizeArabicPresentationForms(text), "ar");
  out = normalizeArabicUrduVariants(out, "ar");

  out = out.replace(/[\u0600-\u06FF]+/g, (word) => {
    const bare = stripDiacriticsFromText(word);
    if (ALIF_MAQSURA_MAP[bare]) {
      return word.endsWith("\u064A") ? word.slice(0, -1) + "\u0649" : word;
    }
    return word;
  });

  if (stripDiacritics) {
    out = stripDiacriticsFromText(out, true);
  }
  out = normalizeIndicDigitsToAscii(out)
    .replace(/(\d{1,5})\s*[%٪]/g, (_, p) => `${integerToArabicWords(Number(p))} في المائة`)
    .replace(/(\d{1,4})\.(\d{1,4})/g, (_, a, b) => `${integerToArabicWords(Number(a))} فاصلة ${decimalFractionToWords(b, "ar")}`)
    .replace(/(\d{3,4})\s*ھـ?/g, (_, y) => `${integerToArabicWords(Number(y))} هجري`)
    .replace(/(\d{1,4})\s*\/\s*(\d{1,4})/g, (_, a, b) => `${integerToArabicWords(Number(a))}، ${integerToArabicWords(Number(b))}`)
    .replace(/(?<!\d)\d{1,5}(?!\d)/g, (d) => integerToArabicWords(Number(d)))
    .replace(/(?:^|\s)(?:—+|–+|-{2,})(?=\s|$)/g, "، ")
    .replace(/[(«“‘]+/g, "")
    .replace(/[)»”’]+(?=\s|$)/g, "، ")
    .replace(/([.,!?،۔؟؛:])(?=\S)/g, "$1 ");
  return out.replace(/\s+/g, " ").trim();
}

export function detectLanguage(
  text: string,
  hint?: LanguageCode
): LanguageCode {
  const trimmed = normalizeArabicPresentationForms(text || "").trim();
  if (!trimmed) return hint || "en";

  const arabicScriptMatches = trimmed.match(ARABIC_SCRIPT_RE)?.length || 0;
  const latinMatches = trimmed.match(LATIN_RE)?.length || 0;
  const totalAlpha = arabicScriptMatches + latinMatches;

  if (totalAlpha === 0) return hint || "en";

  const urduCheckText = normalizeToUrduCheckForm(trimmed);
  const arabicCheckText = normalizeToArabicCheckForm(trimmed);

  const strictUrduHits = trimmed.match(STRICT_URDU_RE)?.length || 0;
  const urduGlyphHits = trimmed.match(URDU_GLYPH_RE)?.length || 0;
  const pureArabicMarkers = trimmed.match(PURE_ARABIC_MARKER_RE)?.length || 0;
  const harakatCount = (trimmed.match(/[\u064B-\u0652\u0670]/g) || []).length;
  const legacyArabicHits = (trimmed.match(/[\u064A\u0643\u0647]/g) || []).length;

  const urduWordHits = urduCheckText.match(URDU_FUNCTION_WORDS_RE)?.length || 0;
  const arabicWordHits =
    arabicCheckText.match(ARABIC_COMMON_WORDS_RE)?.length || 0;

  const rtlRatio = arabicScriptMatches / totalAlpha;
  const latinRatio = latinMatches / totalAlpha;

  if (
    rtlRatio > 0.14 &&
    latinRatio > 0.14 &&
    arabicScriptMatches >= 6 &&
    latinMatches >= 6
  ) {
    return "mixed";
  }

  if (rtlRatio >= 0.5) {
    // Strip standard inline honorific phrases before comparing Urdu vs Arabic vocabulary density
    // so Urdu Seerah/Islamic sentences with "صلى الله عليه وسلم" stay classified as Urdu.
    const forLangCompare = trimmed
      .replace(/صلى الله عليه وسلم/g, " ")
      .replace(/عليه السلام/g, " ")
      .replace(/رحمه الله/g, " ")
      .replace(/رضي الله عن[هها]+/g, " ")
      .replace(/عز وجل/g, " ");
    const cmpUrduCheck = normalizeToUrduCheckForm(forLangCompare);
    const cmpArabicCheck = normalizeToArabicCheckForm(forLangCompare);
    const cmpPureArabicMarkers =
      forLangCompare.match(PURE_ARABIC_MARKER_RE)?.length || 0;
    const cmpArabicWordHits =
      cmpArabicCheck.match(ARABIC_COMMON_WORDS_RE)?.length || 0;
    const cmpUrduWordHits =
      cmpUrduCheck.match(URDU_FUNCTION_WORDS_RE)?.length || 0;

    const urduScore = strictUrduHits * 4 + cmpUrduWordHits * 4 + (urduWordHits > 0 && strictUrduHits > 0 ? 2 : 0);
    const denseHarakatBonus = harakatCount >= 4 ? Math.floor(harakatCount / 2) : 0;
    const arabicScore =
      cmpArabicWordHits * 4 +
      cmpPureArabicMarkers * 2 +
      denseHarakatBonus +
      legacyArabicHits * 0.35;

    const hasDistinctUrdu = strictUrduHits >= 2 || (strictUrduHits >= 1 && urduWordHits >= 1) || urduWordHits >= 2;
    const hasDistinctArabic =
      cmpArabicWordHits >= 2 && (cmpPureArabicMarkers >= 1 || harakatCount >= 4);

    if (hasDistinctUrdu && hasDistinctArabic && urduScore >= 8 && arabicScore >= 12) {
      return "mixed";
    }
    if (urduScore > 0 && urduScore >= arabicScore) return "ur";
    if (
      arabicScore > urduScore &&
      (cmpArabicWordHits > 0 || cmpPureArabicMarkers > 0 || denseHarakatBonus > 0)
    ) {
      return "ar";
    }
    if (strictUrduHits > 0 || urduWordHits > 0) return "ur";
    if (legacyArabicHits > 0 && urduGlyphHits === 0) {
      return hint === "ur" ? "ur" : "ar";
    }
    if (urduGlyphHits > 0) {
      return hint === "ar" ? "ar" : "ur";
    }
    if (arabicWordHits > 0 || pureArabicMarkers > 0) {
      return hint === "ur" && strictUrduHits > 0 ? "ur" : "ar";
    }
    if (hint === "ur" || hint === "ar") return hint;
    return "ur";
  }

  return "en";
}

export function resolveMonolingual(
  text: string,
  docHint?: LanguageCode
): MonolingualCode {
  const detected = detectLanguage(text, docHint);
  if (detected === "mixed") {
    const arabicCount = text.match(ARABIC_SCRIPT_RE)?.length || 0;
    const latinCount = text.match(LATIN_RE)?.length || 0;
    if (arabicCount >= latinCount * 0.45) {
      const strictUrduHits = text.match(STRICT_URDU_RE)?.length || 0;
      const urduCheckText = normalizeToUrduCheckForm(text);
      const urduWordHits =
        urduCheckText.match(URDU_FUNCTION_WORDS_RE)?.length || 0;
      const harakatCount = (text.match(/[\u064B-\u0652\u0670]/g) || []).length;

      // In Urdu books, sentences containing Urdu-only letters/grammar stay Urdu
      // unless they are clearly standalone heavily-vocalized Arabic with no Urdu grammar.
      if (docHint === "ur" && (strictUrduHits >= 1 || urduWordHits >= 2) && harakatCount < 6) {
        return "ur";
      }

      const arabicCheckText = normalizeToArabicCheckForm(text);
      const arabicWordHits =
        arabicCheckText.match(ARABIC_COMMON_WORDS_RE)?.length || 0;
      const pureArabicMarkers = text.match(PURE_ARABIC_MARKER_RE)?.length || 0;

      const urduScore = strictUrduHits * 4 + urduWordHits * 4;
      const arabicScore = arabicWordHits * 4 + pureArabicMarkers * 2 + Math.floor(harakatCount / 2);
      if (urduScore >= arabicScore && urduScore > 0) return "ur";
      if (arabicScore > urduScore) return "ar";
      if (docHint === "ar") return "ar";
      return "ur";
    }
    return "en";
  }
  return detected;
}

export function getDirection(lang: LanguageCode): "rtl" | "ltr" {
  if (lang === "ur" || lang === "ar" || lang === "mixed") return "rtl";
  return "ltr";
}

/**
 * Joins hyphenated English line breaks and mid-sentence wrapped lines cleanly
 * into natural paragraphs while respecting paragraph breaks.
 */
export function joinBrokenLines(text: string): string {
  const normalized = normalizeArabicPresentationForms(text || "")
    .replace(/\u0000/g, "")
    .replace(/\r\n?/g, "\n");
  const rawBlocks = normalized.split(/\n{2,}/);
  const lineMajorScript = (line: string): "rtl" | "en" | "neutral" => {
    const rtl = (line.match(/[\u0600-\u06FF]/g) || []).length;
    const lat = (line.match(/[A-Za-z]/g) || []).length;
    if (rtl === 0 && lat === 0) return "neutral";
    if (rtl >= lat * 1.4 && rtl >= 3) return "rtl";
    if (lat >= rtl * 1.8 && lat >= 4) return "en";
    return "neutral";
  };

  const joinedBlocks = rawBlocks
    .map((block) => {
      const lines = block
        .split("\n")
        .map((l) => repairReversedRtlLine(l.trim()))
        .filter(Boolean);
      if (lines.length === 0) return "";
      if (lines.length === 1) return lines[0];

      // Preserve short poetry couplets, headings, or bullet lists cleanly; join wrapped 42+ char prose lines
      const avgLen =
        lines.reduce((sum, l) => sum + l.length, 0) / lines.length;
      const hasBullets = lines.some((l) => /^([•\-*–]|\d+[.)]|[\u0660-\u0669\u06F0-\u06F9]+[.)۔])\s/.test(l));
      const mostlyTerminated =
        lines.filter((l) => /[.!?۔؟؛:]$/.test(l)).length >= Math.ceil(lines.length * 0.75);
      if (hasBullets || avgLen < 42 || (avgLen < 54 && mostlyTerminated)) {
        return lines.join("\n");
      }

      const chunks: string[] = [];
      let out = lines[0];
      const looksLikeStandaloneHeading = (line: string, prevLine?: string) => {
        if (/^(?:#{1,6}\s+|(?:chapter|part|section|lesson|باب|فصل|سبق|المبحث|الدرس|سورة|سورت)\b)/i.test(line)) {
          return line.length <= 75;
        }
        if (line.length < 4 || line.length > 42) return false;
        if (/[.!?۔؟،؛:]$/.test(line)) return false;
        const words = line.split(/\s+/).filter(Boolean).length;
        if (words < 2 || words > 7) return false;
        return !prevLine || /[.!?۔؟]$/.test(prevLine);
      };

      const startIdx = looksLikeStandaloneHeading(out) && lines[1].length >= 34 ? 2 : 1;
      if (startIdx === 2) {
        chunks.push(out);
        out = lines[1];
      }

      for (let i = startIdx; i < lines.length; i++) {
        const nextLine = lines[i];
        if (
          looksLikeStandaloneHeading(nextLine, out) &&
          i + 1 < lines.length &&
          lines[i + 1].length >= 34
        ) {
          chunks.push(out.replace(/\s+/g, " ").trim());
          chunks.push(nextLine);
          out = lines[++i];
          continue;
        }
        // Keep clear script switches (e.g. Arabic/Urdu translation line vs English header/note) on separate blocks
        const prevScr = lineMajorScript(out);
        const nextScr = lineMajorScript(nextLine);
        if (
          prevScr !== "neutral" &&
          nextScr !== "neutral" &&
          prevScr !== nextScr &&
          /[.!?۔؟:]$/.test(out)
        ) {
          chunks.push(out.replace(/\s+/g, " ").trim());
          out = nextLine;
          continue;
        }
        // English soft hyphenation: "comprehen-\nsive" -> "comprehensive"
        if (/[A-Za-z]-$/.test(out) && /^[a-z]/.test(nextLine)) {
          out = out.slice(0, -1) + nextLine;
        } else {
          out = `${out} ${nextLine}`;
        }
      }
      chunks.push(out.replace(/\s+/g, " ").trim());
      return chunks.join("\n\n");
    })
    .filter(Boolean);

  return joinedBlocks.join("\n\n");
}

/**
 * Strips repeating page headers, footers, and isolated page numbers across multi-page documents.
 */
export function stripRepeatingHeadersFooters(pages: BookPage[]): BookPage[] {
  if (pages.length < 3) return pages;

  const normalizeEdgeLine = (line: string) =>
    line
      .replace(/[\d\u0660-\u0669\u06F0-\u06F9]+/g, "#")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();

  const firstLineCounts = new Map<string, number>();
  const lastLineCounts = new Map<string, number>();

  const splitLinesPerPage = pages.map((p) =>
    (p.text || "")
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean)
  );

  for (const lines of splitLinesPerPage) {
    if (lines.length >= 2) {
      const firstKey = normalizeEdgeLine(lines[0]);
      if (firstKey && firstKey.length <= 90) {
        firstLineCounts.set(firstKey, (firstLineCounts.get(firstKey) || 0) + 1);
      }
      const lastKey = normalizeEdgeLine(lines[lines.length - 1]);
      if (lastKey && lastKey.length <= 90) {
        lastLineCounts.set(lastKey, (lastLineCounts.get(lastKey) || 0) + 1);
      }
    }
  }

  const repeatThreshold = Math.max(3, Math.floor(pages.length * 0.25));
  const repeatingHeaders = new Set(
    Array.from(firstLineCounts.entries())
      .filter(([, count]) => count >= repeatThreshold)
      .map(([k]) => k)
  );
  const repeatingFooters = new Set(
    Array.from(lastLineCounts.entries())
      .filter(([, count]) => count >= repeatThreshold)
      .map(([k]) => k)
  );

  const isolatedPageNumRe =
    /^(?:page|pg\.?|صفحہ|ص\.?)?\s*[-–—|]*\s*[\d\u0660-\u0669\u06F0-\u06F9]{1,5}\s*[-–—|]*$/i;

  return pages.map((p, idx) => {
    const lines = [...splitLinesPerPage[idx]];
    if (lines.length === 0) return p;

    if (
      lines.length >= 2 &&
      (repeatingHeaders.has(normalizeEdgeLine(lines[0])) ||
        isolatedPageNumRe.test(lines[0]))
    ) {
      lines.shift();
    }
    if (
      lines.length >= 1 &&
      (repeatingFooters.has(normalizeEdgeLine(lines[lines.length - 1])) ||
        isolatedPageNumRe.test(lines[lines.length - 1]))
    ) {
      lines.pop();
    }

    const filtered = lines.filter((l) => !isolatedPageNumRe.test(l));
    const nextText = filtered.join("\n").replace(/\n{3,}/g, "\n\n").trim();
    if (nextText === (p.text || "").trim()) return p;
    return { ...p, text: nextText };
  });
}

/**
 * Splits a paragraph into spoken sentence chunks using both Urdu (۔ ؟ ! ،)
 * and English (. ? !) punctuation while staying well below Android's TTS length limit.
 */
export function splitParagraphIntoSentences(
  paragraphText: string,
  maxChunkChars = 220
): string[] {
  const safeMax = Math.min(ANDROID_TTS_MAX_CHARS, Math.max(80, maxChunkChars));
  const normalized = paragraphText
    .replace(/([۔؟؛،])(?=\S)/g, "$1 ")
    .replace(/\s+/g, " ")
    .trim();
  if (!normalized) return [];

  // Split after sentence-ending punctuation (. ! ? ۔ ؟ ؛) followed by space or end
  const sentenceParts = normalized
    .split(/(?<=[.!?۔؟؛])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  // Split at colon boundaries when language switches (e.g. Urdu intro: Arabic quote)
  const rawParts: string[] = [];
  for (const part of sentenceParts) {
    const colonIdx = part.indexOf(":");
    if (colonIdx > 4 && colonIdx < part.length - 6) {
      const left = part.slice(0, colonIdx + 1).trim();
      const right = part.slice(colonIdx + 1).trim();
      if (resolveMonolingual(left) !== resolveMonolingual(right)) {
        rawParts.push(left, right);
        continue;
      }
    }
    rawParts.push(part);
  }

  const chunks: string[] = [];
  for (const part of rawParts) {
    const hasUrduComma = part.includes("،");
    if (part.length <= safeMax && (!hasUrduComma || part.length < 90)) {
      chunks.push(part);
      continue;
    }

    // Sub-split long sentences or substantial Urdu comma (،) / em-dash clauses cleanly
    const clauses = part
      .split(/(?<=[,،;:—])\s+/)
      .map((c) => c.trim())
      .filter(Boolean);

    let buffer = "";
    const clauseSoftMax = hasUrduComma ? Math.min(safeMax, 130) : safeMax;
    for (const clause of clauses) {
      if (buffer && buffer.length + 1 + clause.length > clauseSoftMax) {
        chunks.push(buffer);
        buffer = clause;
      } else {
        buffer = buffer ? `${buffer} ${clause}` : clause;
      }
    }
    if (buffer) {
      if (buffer.length > safeMax) {
        const words = buffer.split(" ");
        let wordBuf = "";
        for (const w of words) {
          if (wordBuf && wordBuf.length + 1 + w.length > safeMax) {
            chunks.push(wordBuf);
            wordBuf = w;
          } else {
            wordBuf = wordBuf ? `${wordBuf} ${w}` : w;
          }
        }
        if (wordBuf) chunks.push(wordBuf);
      } else {
        chunks.push(buffer);
      }
    }
  }

  return chunks;
}

function computeWordWeight(tokenText: string, lang: MonolingualCode): number {
  const clean = tokenText.replace(/[^\p{L}\p{N}]/gu, "");
  const baseLen = Math.max(1.5, clean.length);
  const scriptFactor = lang === "en" ? 1.0 : 1.25;
  let pauseBonus = 0;
  if (/[.!?۔؟؛]$/.test(tokenText)) pauseBonus = 3.2;
  else if (/[,،:;—–-]$/.test(tokenText)) pauseBonus = 1.6;
  return baseLen * scriptFactor + pauseBonus;
}

export function parseDocumentText(
  rawText: string,
  primaryLanguageHint?: LanguageCode
): ParsedDocument {
  const cleanRaw = joinBrokenLines(rawText);
  const docLang =
    primaryLanguageHint && primaryLanguageHint !== "mixed"
      ? primaryLanguageHint
      : detectLanguage(cleanRaw);

  const rawParagraphs = cleanRaw
    .split(/\n{2,}/)
    .flatMap((block) => {
      const lines = block
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean);
      if (lines.length <= 1) return lines;
      const avgLen =
        lines.reduce((acc, l) => acc + l.length, 0) / lines.length;
      if (avgLen < 68) return lines;
      return [lines.join(" ")];
    })
    .filter((p) => p.length > 0);

  const paragraphs: ParagraphBlock[] = [];
  const sentences: SentenceChunk[] = [];
  let globalWordIndex = 0;

  rawParagraphs.forEach((pText, pIdx) => {
    const pLang = detectLanguage(pText, docLang);
    const pDir =
      pLang === "mixed"
        ? (pText.match(ARABIC_SCRIPT_RE)?.length || 0) >=
          (pText.match(LATIN_RE)?.length || 0) * 0.45
          ? "rtl"
          : "ltr"
        : getDirection(pLang);

    const sentenceStrings = splitParagraphIntoSentences(pText);
    const pSentences: SentenceChunk[] = [];

    sentenceStrings.forEach((sStr) => {
      const sentenceIndex = sentences.length;
      const sLang = resolveMonolingual(
        sStr,
        pLang === "mixed" ? docLang : pLang
      );
      const sDir: "rtl" | "ltr" = sLang === "en" ? "ltr" : "rtl";

      const rawTokens = sStr.split(/\s+/).filter(Boolean);
      const normalizedText = rawTokens.join(" ");

      const words: WordToken[] = [];
      let cursor = 0;
      let totalWeight = 0;

      rawTokens.forEach((tok, wIdx) => {
        const charStart = cursor;
        const charEnd = charStart + tok.length;
        cursor = charEnd + 1;

        const isSpeakable = SPEAKABLE_RE.test(tok);
        const isLatin =
          (tok.match(LATIN_RE)?.length || 0) >
          (tok.match(ARABIC_SCRIPT_RE)?.length || 0);
        const weight = isSpeakable ? computeWordWeight(tok, sLang) : 0.4;
        const cumWeightStart = totalWeight;
        totalWeight += weight;
        const cumWeightEnd = totalWeight;

        words.push({
          id: `w-${sentenceIndex}-${wIdx}`,
          text: tok,
          cleanText: tok.replace(/[^\p{L}\p{N}]/gu, ""),
          isSpeakable,
          isLatin,
          charStart,
          charEnd,
          weight,
          cumWeightStart,
          cumWeightEnd,
          paragraphIndex: pIdx,
          sentenceIndex,
          wordIndexInSentence: wIdx,
          globalWordIndex: globalWordIndex++,
        });
      });

      const estimatedDurationSec = Math.max(0.9, totalWeight / 13.5);

      const chunk: SentenceChunk = {
        id: `s-${sentenceIndex}`,
        paragraphIndex: pIdx,
        sentenceIndex,
        text: normalizedText,
        language: sLang,
        dir: sDir,
        words,
        totalWeight: Math.max(1, totalWeight),
        estimatedDurationSec,
      };

      pSentences.push(chunk);
      sentences.push(chunk);
    });

    paragraphs.push({
      id: `p-${pIdx}`,
      index: pIdx,
      text: pText,
      language: pLang,
      dir: pDir,
      sentences: pSentences,
    });
  });

  return {
    paragraphs,
    sentences,
    totalWords: globalWordIndex,
    primaryLanguage: docLang,
  };
}

export function normalizeSegmentTextForLanguage(
  rawText: string,
  lang: MonolingualCode,
  stripDiacritics = false
): string {
  let base = normalizeArabicPresentationForms(rawText);

  if (lang === "ar") {
    return normalizeArabicForTts(base, stripDiacritics);
  }
  if (lang === "ur") {
    base = expandHonorificsAndAbbreviations(base, "ur")
      // Izafat on final choti he / ye reads clearer as زیر in Urdu TTS
      .replace(/\u06C1\u0654(?=\s|$)/g, "\u06C1\u0650")
      .replace(/[\u06CC\u06D2]\u0654(?=\s|$)/g, "\u06CC\u0650");
    base = normalizeArabicUrduVariants(base, "ur");
    if (stripDiacritics) {
      // Preserve shadda, word-final tanwin (مثلاً/یقیناً), and izafat kasra
      base = stripDiacriticsFromText(base, true);
    }
    base = normalizeIndicDigitsToAscii(base)
      .replace(/(\d{1,3})\s*(ویں|واں|وی)(?=\s|$|[.,،۔؟!؛:])/g, (_, n, suf) => ordinalToUrduWords(Number(n), suf))
      .replace(/(\d{1,5})\s*[%٪]/g, (_, p) => `${integerToUrduWords(Number(p))} فیصد`)
      .replace(/(\d{1,4})\.(\d{1,4})/g, (_, a, b) => `${integerToUrduWords(Number(a))} اعشاریہ ${decimalFractionToWords(b, "ur")}`)
      .replace(/(\d{1,4})\s*(?:ق\.?\s*م\.?|ق۔م)(?=\s|$|[.,،۔؟!؛:])/g, (_, y) => `${integerToUrduWords(Number(y))} قبل از مسیح`)
      .replace(/(\d{3,4})\s*ء(?=\s|$|[.,،۔؟!؛:])/g, (_, y) => `${integerToUrduWords(Number(y))} عیسوی`)
      .replace(/(\d{3,4})\s*[\u06BE\u06C1](?=\s|$|[.,،۔؟!؛:])/g, (_, y) => `${integerToUrduWords(Number(y))} ہجری`)
      .replace(/(\d{1,4})\s*\/\s*(\d{1,4})/g, (_, a, b) => `${integerToUrduWords(Number(a))}، ${integerToUrduWords(Number(b))}`)
      .replace(/(?<!\d)\d{1,6}(?!\d)/g, (d) => integerToUrduWords(Number(d)))
      .replace(/(?:^|\s)(?:—+|–+|-{2,})(?=\s|$)/g, "، ")
      .replace(/[(«“‘]+/g, "")
      .replace(/[)»”’]+(?=\s|$)/g, "، ")
      .replace(/([۔؟؛])(?=\S)/g, "$1 ")
      .replace(/([،,:!])(?=\S)/g, "$1 ");
    return base.replace(/\s+/g, " ").trim();
  }
  if (stripDiacritics) {
    base = stripDiacriticsFromText(base, true);
  }
  return normalizeIndicDigitsToAscii(base).replace(/\s+/g, " ").trim();
}

function isPronounceableEnglishToken(tok: string): boolean {
  const clean = tok.replace(/[^A-Za-z]/g, "");
  if (clean.length < 2) return false;
  if (/^[A-Z]{2,6}$/.test(clean) && !/^[AI]{1}$/.test(clean)) return true;
  if (!/[aeiouyAEIOUY]/.test(clean)) return false;
  if (
    clean.length === 2 &&
    !/^(an|as|at|be|by|do|go|he|if|in|is|it|me|my|no|of|ok|on|or|so|to|up|us|we|mr|dr|ms|al)$/i.test(
      clean
    )
  ) {
    return false;
  }
  return true;
}

function classifyWordScriptForTts(
  word: WordToken,
  sentenceLang?: MonolingualCode
): "en" | "ur" | "ar" | "neutral" {
  const txt = word.text;
  const latinCount = (txt.match(LATIN_RE) || []).length;
  const arabicScriptCount = (txt.match(ARABIC_SCRIPT_RE) || []).length;

  if (latinCount > 0 && arabicScriptCount === 0) {
    // Do not break Urdu/Arabic flow for 1-2 char stray unpronounceable Latin artifacts
    if (sentenceLang !== "en" && !isPronounceableEnglishToken(txt)) {
      return "neutral";
    }
    return "en";
  }
  if (latinCount > 0 && arabicScriptCount > 0) {
    return word.isLatin && isPronounceableEnglishToken(txt) ? "en" : "ur";
  }
  if (arabicScriptCount > 0) {
    const urForm = normalizeToUrduCheckForm(txt);
    const arForm = normalizeToArabicCheckForm(txt);
    if (
      new RegExp(STRICT_URDU_RE.source).test(txt) ||
      new RegExp(URDU_FUNCTION_WORDS_RE.source).test(` ${urForm} `)
    ) {
      return "ur";
    }
    const diacriticCount = (txt.match(/[\u064B-\u0652\u0670]/g) || []).length;
    const hasPureArabicMarker = new RegExp(PURE_ARABIC_MARKER_RE.source).test(
      txt
    );
    const isArabicVocab = new RegExp(ARABIC_COMMON_WORDS_RE.source).test(
      ` ${arForm} `
    );
    if (
      (sentenceLang === "ar" &&
        (diacriticCount >= 1 ||
          hasPureArabicMarker ||
          isArabicVocab ||
          new RegExp(ARABIC_SPECIFIC_RE.source).test(txt))) ||
      (sentenceLang !== "ur" && (isArabicVocab || diacriticCount >= 2)) ||
      (diacriticCount >= 3 && hasPureArabicMarker)
    ) {
      return "ar";
    }
    return "neutral";
  }
  return "neutral";
}

function getSpokenWordText(
  word: WordToken,
  ruleMap: Map<string, LearnedWordRule>
): string {
  const cleanKey = normalizeWordLookupKey(word.text);
  const rule = cleanKey ? ruleMap.get(cleanKey) : undefined;
  if (!rule?.spokenAs) return word.text;
  const leadingMatch = word.text.match(/^[\s"'`“”‘’«»()[\]{}.,،۔؟!؛:]+/);
  const trailingMatch = word.text.match(/[\s"'`“”‘’«»()[\]{}.,،۔؟!؛:]+$/);
  const lead = leadingMatch ? leadingMatch[0] : "";
  const trail = trailingMatch ? trailingMatch[0] : "";
  return `${lead}${rule.spokenAs}${trail}`;
}

function buildTaggedTtsWordsAndSegments(
  words: WordToken[],
  sentenceLang: MonolingualCode,
  stripDiacritics = false
): { taggedWords: WordToken[]; segments: TtsScriptSegment[] } {
  if (words.length === 0) {
    return { taggedWords: words, segments: [] };
  }

  const learnedRuleMap = getLearnedWordRuleMap();
  const forcedScripts: Array<MonolingualCode | undefined> = words.map((w) => {
    const key = normalizeWordLookupKey(w.text);
    return key ? learnedRuleMap.get(key)?.forcedScript : undefined;
  });

  const rawTags = words.map(
    (w, idx) =>
      forcedScripts[idx] || classifyWordScriptForTts(w, sentenceLang)
  );

  for (let i = 1; i < rawTags.length - 1; i++) {
    if (rawTags[i] === "neutral") {
      if (rawTags[i - 1] === "ar" && rawTags[i + 1] === "ar") {
        rawTags[i] = "ar";
      } else if (
        rawTags[i - 1] === "en" &&
        rawTags[i + 1] === "en" &&
        /^[0-9.,:/-]+$/.test(words[i].text)
      ) {
        rawTags[i] = "en";
      }
    }
  }

  const resolved: MonolingualCode[] = new Array(words.length);
  const fallbackRtl: MonolingualCode = sentenceLang === "ar" ? "ar" : "ur";

  let idx = 0;
  while (idx < words.length) {
    if (forcedScripts[idx]) {
      resolved[idx] = forcedScripts[idx]!;
      idx++;
      continue;
    }

    if (rawTags[idx] === "en") {
      resolved[idx] = "en";
      idx++;
      continue;
    }

    if (rawTags[idx] === "ar") {
      let end = idx + 1;
      while (
        end < words.length &&
        rawTags[end] === "ar" &&
        !forcedScripts[end]
      ) {
        end++;
      }
      const spanLen = end - idx;
      const spanText = words
        .slice(idx, end)
        .map((w) => w.text)
        .join(" ");
      const harakatCount = (spanText.match(/[\u064B-\u0652]/g) || []).length;
      // Avoid jarring mid-sentence voice swaps inside Urdu prose for ordinary Islamic terms
      // (صلی اللہ علیہ وسلم, رسول اللہ, مکہ, مدینہ). Only switch to ar-SA for genuine
      // vocalized Arabic clauses or long standalone Arabic quotations.
      const isTrueArabicSpan =
        sentenceLang === "ar" ||
        (sentenceLang === "ur"
          ? (spanLen >= 6 && harakatCount >= 4) ||
            (spanLen >= 3 && harakatCount >= 6)
          : spanLen >= 3 || (spanLen >= 2 && harakatCount >= 2));

      const assigned: MonolingualCode = isTrueArabicSpan ? "ar" : fallbackRtl;
      for (let k = idx; k < end; k++) {
        resolved[k] = assigned;
      }
      idx = end;
      continue;
    }

    if (rawTags[idx] === "ur") {
      resolved[idx] = "ur";
      idx++;
      continue;
    }

    const hasArabicChars = new RegExp(ARABIC_SCRIPT_RE.source).test(
      words[idx].text
    );
    if (!hasArabicChars && idx > 0 && resolved[idx - 1] === "en") {
      resolved[idx] = "en";
    } else if (hasArabicChars) {
      resolved[idx] = sentenceLang === "en" ? "ur" : sentenceLang;
    } else {
      resolved[idx] = idx > 0 ? resolved[idx - 1] : sentenceLang;
    }
    idx++;
  }

  const taggedWords: WordToken[] = words.map((w, i) => ({
    ...w,
    scriptTag: resolved[i],
  }));

  const segments: TtsScriptSegment[] = [];
  let segStart = 0;
  while (segStart < taggedWords.length) {
    const segLang = taggedWords[segStart].scriptTag || sentenceLang;
    let segEnd = segStart;
    while (
      segEnd + 1 < taggedWords.length &&
      (taggedWords[segEnd + 1].scriptTag || sentenceLang) === segLang
    ) {
      segEnd++;
    }
    const rawSegText = taggedWords
      .slice(segStart, segEnd + 1)
      .map((w) => getSpokenWordText(w, learnedRuleMap))
      .join(" ");
    const normalizedSegText = normalizeSegmentTextForLanguage(
      rawSegText,
      segLang,
      stripDiacritics
    );
    if (normalizedSegText && /[\p{L}\p{N}]/u.test(normalizedSegText)) {
      segments.push({
        language: segLang,
        text: normalizedSegText,
        startWordIndex: segStart,
        endWordIndex: segEnd,
      });
    }
    segStart = segEnd + 1;
  }

  return { taggedWords, segments };
}

export function preprocessSentencesForTts(
  sentences: SentenceChunk[],
  stripDiacritics = false
): SentenceChunk[] {
  return sentences.map((sentence) => {
    const { taggedWords, segments } = buildTaggedTtsWordsAndSegments(
      sentence.words,
      sentence.language,
      stripDiacritics
    );
    return {
      ...sentence,
      words: taggedWords,
      ttsSegments: segments,
    };
  });
}

export function sliceTtsSegmentsFromWord(
  sentence: SentenceChunk,
  startWordIndex: number,
  stripDiacritics = false
): TtsScriptSegment[] {
  const learnedRuleMap = getLearnedWordRuleMap();
  const baseSegments =
    sentence.ttsSegments && sentence.ttsSegments.length > 0 && !stripDiacritics
      ? sentence.ttsSegments
      : buildTaggedTtsWordsAndSegments(
          sentence.words,
          sentence.language,
          stripDiacritics
        ).segments;

  if (startWordIndex <= 0) return baseSegments;

  const sliced: TtsScriptSegment[] = [];
  for (const seg of baseSegments) {
    if (seg.endWordIndex < startWordIndex) continue;
    if (seg.startWordIndex >= startWordIndex) {
      sliced.push(seg);
    } else {
      const partialText = normalizeSegmentTextForLanguage(
        sentence.words
          .slice(startWordIndex, seg.endWordIndex + 1)
          .map((w) => getSpokenWordText(w, learnedRuleMap))
          .join(" "),
        seg.language,
        stripDiacritics
      );
      if (partialText && /[\p{L}\p{N}]/u.test(partialText)) {
        sliced.push({
          language: seg.language,
          text: partialText,
          startWordIndex,
          endWordIndex: seg.endWordIndex,
        });
      }
    }
  }
  return sliced;
}

export interface DeviceTtsWordSpan {
  wordIndexInSentence: number;
  charStart: number;
  charEnd: number;
}

export interface DeviceTtsSegment {
  language: MonolingualCode;
  text: string;
  startWordIndex: number;
  endWordIndex: number;
  wordSpans: DeviceTtsWordSpan[];
}

export function buildDeviceTtsSegments(
  sentence: SentenceChunk,
  startWordIndex: number,
  options: {
    hasArabicVoice?: boolean;
    hasUrduVoice?: boolean;
    stripDiacritics?: boolean;
  } = {}
): DeviceTtsSegment[] {
  const learnedRuleMap = getLearnedWordRuleMap();
  const stripDiac = Boolean(options.stripDiacritics);
  const baseSegments = sliceTtsSegmentsFromWord(
    sentence,
    startWordIndex,
    stripDiac
  );
  if (baseSegments.length === 0) return [];

  const mergedRanges: Array<{
    language: MonolingualCode;
    startWordIndex: number;
    endWordIndex: number;
  }> = [];

  for (const seg of baseSegments) {
    let lang = seg.language;
    // If device lacks Arabic voice but has Urdu voice, keep continuous Urdu-voiced playback
    if (
      lang === "ar" &&
      options.hasArabicVoice === false &&
      options.hasUrduVoice !== false
    ) {
      lang = "ur";
    }
    const prev = mergedRanges[mergedRanges.length - 1];
    if (prev && prev.language === lang) {
      prev.endWordIndex = seg.endWordIndex;
    } else {
      mergedRanges.push({
        language: lang,
        startWordIndex: seg.startWordIndex,
        endWordIndex: seg.endWordIndex,
      });
    }
  }

  const collapsed: typeof mergedRanges = [];
  for (const item of mergedRanges) {
    const prev = collapsed[collapsed.length - 1];
    if (prev && prev.language === item.language) {
      prev.endWordIndex = item.endWordIndex;
    } else {
      collapsed.push({ ...item });
    }
  }

  const out: DeviceTtsSegment[] = [];
  for (const range of collapsed) {
    const sliceWords = sentence.words.filter(
      (w) =>
        w.wordIndexInSentence >= range.startWordIndex &&
        w.wordIndexInSentence <= range.endWordIndex
    );
    if (sliceWords.length === 0) continue;

    const spokenParts: string[] = [];
    const wordSpans: DeviceTtsWordSpan[] = [];
    let cursor = 0;

    for (const w of sliceWords) {
      const rawSpoken = getSpokenWordText(w, learnedRuleMap);
      const cleaned = normalizeSegmentTextForLanguage(
        rawSpoken,
        range.language,
        stripDiac
      );
      if (!cleaned) continue;
      if (spokenParts.length > 0) cursor += 1;
      const charStart = cursor;
      const charEnd = charStart + cleaned.length;
      cursor = charEnd;
      spokenParts.push(cleaned);
      wordSpans.push({
        wordIndexInSentence: w.wordIndexInSentence,
        charStart,
        charEnd,
      });
    }

    const joined = spokenParts.join(" ").trim();
    if (joined && /[\p{L}\p{N}]/u.test(joined)) {
      out.push({
        language: range.language,
        text: joined.slice(0, ANDROID_TTS_MAX_CHARS),
        startWordIndex: range.startWordIndex,
        endWordIndex: range.endWordIndex,
        wordSpans,
      });
    }
  }

  return out;
}

export function formatLanguageLabel(lang: LanguageCode): string {
  switch (lang) {
    case "ur":
      return "Urdu";
    case "ar":
      return "Arabic";
    case "en":
      return "English";
    case "mixed":
      return "Multilingual · Unified";
  }
}

export function detectBookScriptSummary(
  text: string,
  fallback?: LanguageCode
): string {
  const trimmed = normalizeArabicPresentationForms(text || "")
    .replace(
      /(?:^|[\s\-=~_*«»+.,:;])[\u0600-\u06FF]{1,2}(?=[\s\-=~_*«»+.,:;]|$)/g,
      " "
    )
    .trim();
  if (!trimmed) {
    return fallback ? formatLanguageLabel(fallback) : "Auto-Detect";
  }

  const urduCheckText = normalizeToUrduCheckForm(trimmed);
  const arabicCheckText = normalizeToArabicCheckForm(trimmed);

  const strictUrduHits = trimmed.match(STRICT_URDU_RE)?.length || 0;
  const urduWordHits = urduCheckText.match(URDU_FUNCTION_WORDS_RE)?.length || 0;
  const pureArabicMarkers = trimmed.match(PURE_ARABIC_MARKER_RE)?.length || 0;
  const harakatCount = (trimmed.match(/[\u064B-\u0652\u0670]/g) || []).length;
  const arabicWordHits =
    arabicCheckText.match(ARABIC_COMMON_WORDS_RE)?.length || 0;
  const arabicScriptCount = trimmed.match(ARABIC_SCRIPT_RE)?.length || 0;
  const latinWords = (trimmed.match(/[A-Za-z]{2,}/g) || []).length;
  const latinCount = trimmed.match(LATIN_RE)?.length || 0;

  const detected: string[] = [];
  const hasUrdu =
    urduWordHits >= 2 ||
    (strictUrduHits >= 2 && arabicScriptCount >= 6) ||
    (strictUrduHits >= 1 && urduWordHits >= 1 && arabicScriptCount >= 6);
  const hasArabic =
    (arabicWordHits >= 2 &&
      (pureArabicMarkers >= 1 || harakatCount >= 3 || !hasUrdu)) ||
    (!hasUrdu &&
      (pureArabicMarkers >= 3 || harakatCount >= 5 || arabicScriptCount >= 14));
  const hasEnglish = latinCount >= 14 && latinWords >= 3;

  if (hasUrdu) detected.push("Urdu");
  if (hasArabic) detected.push("Arabic");
  if (hasEnglish) detected.push("English");

  if (detected.length === 0) {
    return fallback ? formatLanguageLabel(fallback) : "Auto-Detect";
  }
  if (detected.length === 1) return detected[0];
  return detected.join(" + ");
}

const PDF_COMMON_ENGLISH_WORDS_RE =
  /\b(?:the|and|for|that|this|with|from|are|was|were|have|has|not|but|you|your|can|will|all|one|two|book|books|page|pages|chapter|author|islam|islamic|history|download|upload|urdu|arabic|english|reading|note|notes|part|volume|edition|published|copyright|gmail|library|contents|introduction|foundation|peace|city|oxford|dictionary|digital|audio|university|study|studies)\b/i;

const PDF_URL_OR_DOMAIN_RE =
  /(?:https?:\/\/|www\.)\S+|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|org|net|pk|in|edu|gov|info|io|co\.uk|org\.pk|me)\b/gi;

export function stripWatermarksAndUrls(text: string): string {
  return text
    .replace(PDF_URL_OR_DOMAIN_RE, " ")
    .replace(/[\d\u0660-\u0669\u06F0-\u06F9]+/g, " ")
    .replace(/[^\p{L}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function hasUrlOrDomain(text: string): boolean {
  PDF_URL_OR_DOMAIN_RE.lastIndex = 0;
  return PDF_URL_OR_DOMAIN_RE.test(text);
}

export function isSparseOrWatermarkText(text: string): boolean {
  const trimmed = (text || "").trim();
  if (trimmed.length < 30) return true;
  const replacementCount = (trimmed.match(/[\uFFFD\uE000-\uF8FF]/g) || [])
    .length;
  if (replacementCount / trimmed.length > 0.08) return true;
  const readableLetters = (trimmed.match(/[\p{L}]/gu) || []).length;
  if (readableLetters < 15) return true;

  const bodyOnly = stripWatermarksAndUrls(trimmed);
  const bodyLetters = (bodyOnly.match(/[\p{L}]/gu) || []).length;
  const bodyWords = bodyOnly
    ? bodyOnly.split(/\s+/).filter((w) => w.length >= 2).length
    : 0;
  if (bodyLetters < 50 || bodyWords < 10) return true;

  return false;
}

export function cleanPdfExtractedText(raw: string): string {
  if (!raw) return "";
  const normalized = normalizeArabicPresentationForms(raw)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, " ")
    .replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  const cleanedLines = lines.map((line) => {
    let out = repairReversedRtlLine(line);
    const latinCount = (out.match(/[A-Za-z]/g) || []).length;
    const rtlCount = (
      out.match(/[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/g) ||
      []
    ).length;

    if (
      latinCount >= 8 &&
      rtlCount > 0 &&
      rtlCount <= 12 &&
      latinCount >= rtlCount * 2.2
    ) {
      out = out.replace(
        /(?:^|[\s\-=~_*•·«»+.,:;0-9])[\u0600-\u06FF]{1,2}(?:\s+[\u0600-\u06FF]{1,2})*(?=[\s\-=~_*•·«»+.,:;0-9]|$)/g,
        " "
      );
    }

    out = out
      .replace(/(?:\s*[-=~_*•·«»+]{1,3}\s*){3,}/g, " — ")
      .replace(/[-=~_*•·«»+]{4,}/g, " — ")
      .replace(/\s+[«»=+]{1,3}\s+/g, " ")
      .replace(/\s{2,}/g, " ")
      .trim();
    return out;
  });

  return joinBrokenLines(
    cleanedLines
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim()
  );
}

export function isLikelyOcrGibberish(text: string): boolean {
  const trimmed = (text || "").trim();
  if (!trimmed) return false;

  const replacementCount = (trimmed.match(/[\uFFFD\uE000-\uF8FF]/g) || [])
    .length;
  if (replacementCount / trimmed.length > 0.06) return true;

  const withoutUrls = trimmed
    .replace(
      /(?:https?:\/\/|www\.)\S+|\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b|\b[a-z0-9-]+\.(?:com|org|net|pk|in|edu|gov|info|io)\b/gi,
      " "
    )
    .trim();

  const tokens = withoutUrls.split(/\s+/).filter(Boolean);
  const arabicWords =
    withoutUrls.match(
      /[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]+/g
    ) || [];
  const latinWords = withoutUrls.match(/[A-Za-z]+/g) || [];
  const hasRealEnglishWord = PDF_COMMON_ENGLISH_WORDS_RE.test(withoutUrls);

  const normalizedUr = normalizeToUrduCheckForm(withoutUrls);
  const normalizedAr = normalizeToArabicCheckForm(withoutUrls);
  const urduLexCount = (normalizedUr.match(URDU_FUNCTION_WORDS_RE) || [])
    .length;
  const arabicLexCount = (normalizedAr.match(ARABIC_COMMON_WORDS_RE) || [])
    .length;
  const totalRtlLexCount = urduLexCount + arabicLexCount;

  if (tokens.length >= 8) {
    const fragmentOrNoiseCount = tokens.filter((t) => {
      const bare = t.replace(/[^\p{L}\p{N}]/gu, "");
      if (!bare) return true;
      // Valid numbers (e.g. TOC page numbers, years) are not character gibberish
      if (/^[\d\u0660-\u0669\u06F0-\u06F9]+$/.test(bare)) return false;
      if (bare.length <= 1) return bare !== "و" && !/^[aAiI]$/.test(bare);
      if (bare.length === 2) {
        const urNorm = normalizeArabicUrduVariants(bare, "ur");
        const isKnown2Char =
          /^(?:کا|کی|کے|کو|نے|سے|پر|تو|جو|وہ|یہ|اس|ان|اب|تب|جب|سب|ہر|ہم|تم|ہو|نا|نہ|یا|دو|سو|بن|فی|من|عن|ان|لا|ما|قد|ثم|او|ام|بل|لو|اذ|هو|ہی|هم|کم|به|دی|لی|ہی|ہیں|گے)$/i.test(
            urNorm
          ) ||
          /^(?:in|of|to|is|it|on|by|or|an|as|at|be|do|go|he|if|me|my|no|so|up|us|we|mr|dr|ms)$/i.test(
            bare
          );
        return !isKnown2Char;
      }
      return false;
    }).length;
    const fragmentRatio = fragmentOrNoiseCount / tokens.length;
    const longRealWords = tokens.filter((t) => {
      const bare = t.replace(/[^\p{L}]/gu, "");
      return bare.length >= 4;
    }).length;

    if (
      fragmentRatio >= 0.64 &&
      longRealWords / tokens.length < 0.18 &&
      !hasRealEnglishWord &&
      totalRtlLexCount <= Math.max(2, Math.floor(tokens.length * 0.1))
    ) {
      return true;
    }
  }

  if (latinWords.length >= 3) {
    const shortWords = latinWords.filter((w) => w.length <= 3).length;
    const shortRatio = shortWords / latinWords.length;
    const noVowelWords = latinWords.filter(
      (w) => w.length >= 2 && !/[aeiouyAEIOUY]/.test(w)
    ).length;
    const noVowelRatio = noVowelWords / latinWords.length;
    const capsOrTinyJunk = latinWords.filter(
      (w) =>
        w.length <= 2 ||
        (w.length <= 4 && /^[A-Z]+$/.test(w)) ||
        /([a-zA-Z])\1\1/.test(w)
    ).length;
    const avgLen =
      latinWords.reduce((sum, w) => sum + w.length, 0) / latinWords.length;
    const latinLooksGibberish =
      !hasRealEnglishWord &&
      ((avgLen <= 3.7 && (shortRatio >= 0.65 || noVowelRatio >= 0.34)) ||
        (latinWords.length >= 4 && capsOrTinyJunk / latinWords.length >= 0.34) ||
        (latinWords.length >= 6 && avgLen <= 3.85 && arabicWords.length >= 4));

    if (latinLooksGibberish) {
      if (arabicWords.length === 0) return true;
      const avgRtlLen =
        arabicWords.reduce((sum, w) => sum + w.length, 0) / arabicWords.length;
      const tinyRtlRatio =
        arabicWords.filter((w) => w.length <= 2).length / arabicWords.length;
      if (
        (avgRtlLen <= 3.1 || tinyRtlRatio >= 0.44) &&
        totalRtlLexCount <= Math.max(2, Math.floor(arabicWords.length * 0.25))
      ) {
        return true;
      }
    }
  }

  if (latinWords.length < 3) {
    const singleNoise = tokens.filter(
      (t) => t.length <= 2 && /^[^0-9\u0600-\u06FF]+$/.test(t)
    ).length;
    if (tokens.length >= 5 && singleNoise / tokens.length >= 0.8) {
      return true;
    }
    if (arabicWords.length >= 10) {
      const tinyRtl = arabicWords.filter((w) => w.length <= 2).length;
      const avgRtlLen =
        arabicWords.reduce((sum, w) => sum + w.length, 0) / arabicWords.length;
      if (
        tinyRtl / arabicWords.length >= 0.78 &&
        avgRtlLen <= 2.15 &&
        totalRtlLexCount <= 1
      ) {
        return true;
      }
    }
  }

  return false;
}

export interface PdfTextItemForCorruptionCheck {
  str?: string;
  fontName?: string;
}

export interface PdfTextLayerCorruptionReport {
  isCorrupted: boolean;
  corruptedFonts: Set<string>;
  controlCharCount: number;
  garbledGlyphCount: number;
  duplicateRtlActualTextCount: number;
  hasCleanNativeLatin: boolean;
  duplicatedRtlRuns: Set<string>;
  reasons: string[];
}

const PDF_CTRL_CHAR_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\uFFFD]/g;
// Latin-Extended A/B, IPA extensions, Greek & Coptic, and Private Use Area
// (excludes normal Latin-1 accented letters \u00C0-\u00FF, Arabic/Urdu, and standard punctuation)
const PDF_GARBLED_GLYPH_RE = /[\u0100-\u02AF\u0370-\u03FF\uE000-\uF8FF]/g;
const PDF_ARABIC_RUN_RE = /[\u0600-\u06FF\u0750-\u077F][\u0600-\u06FF\u0750-\u077F\s،۔؟؛]{19,}/g;

function extractLongestRtlRunKey(str: string): string | null {
  if (!str) return null;
  const matches = str.match(PDF_ARABIC_RUN_RE);
  if (!matches) return null;
  let longest = "";
  for (const m of matches) {
    const compact = m.replace(/\s+/g, " ").trim();
    if (compact.length > longest.length) longest = compact;
  }
  return longest.length >= 24 ? longest : null;
}

/**
 * Inspects raw pdf.js `getTextContent().items` (before control-char stripping)
 * to detect broken/corrupted `/ToUnicode` CMaps and buggy duplicated `/ActualText`
 * chunks commonly produced by WeasyPrint / HarfBuzz Nastaliq Urdu PDFs.
 */
export function inspectPdfTextLayerCorruption(
  items: PdfTextItemForCorruptionCheck[]
): PdfTextLayerCorruptionReport {
  const corruptedFonts = new Set<string>();
  const duplicatedRtlRuns = new Set<string>();
  const reasons: string[] = [];

  if (!items || items.length === 0) {
    return {
      isCorrupted: false,
      corruptedFonts,
      controlCharCount: 0,
      garbledGlyphCount: 0,
      duplicateRtlActualTextCount: 0,
      hasCleanNativeLatin: false,
      duplicatedRtlRuns,
      reasons,
    };
  }

  let controlCharCount = 0;
  let garbledGlyphCount = 0;
  let cleanNativeLatinCount = 0;

  const fontStats = new Map<
    string,
    {
      ctrl: number;
      garbled: number;
      rtl: number;
      latin: number;
      nonWs: number;
      sampleLatin: string[];
    }
  >();
  const rtlRunCounts = new Map<string, { count: number; fonts: Set<string> }>();

  for (const it of items) {
    const str = it?.str;
    if (!str) continue;
    const fontName = it.fontName || "__unknown__";
    let st = fontStats.get(fontName);
    if (!st) {
      st = { ctrl: 0, garbled: 0, rtl: 0, latin: 0, nonWs: 0, sampleLatin: [] };
      fontStats.set(fontName, st);
    }

    const ctrl = (str.match(PDF_CTRL_CHAR_RE) || []).length;
    const garbled = (str.match(PDF_GARBLED_GLYPH_RE) || []).length;
    const rtl = (str.match(/[\u0600-\u06FF\u0750-\u077F]/g) || []).length;
    const latin = (str.match(/[A-Za-z]/g) || []).length;
    const nonWs = str.replace(/\s/g, "").length;

    controlCharCount += ctrl;
    garbledGlyphCount += garbled;
    st.ctrl += ctrl;
    st.garbled += garbled;
    st.rtl += rtl;
    st.latin += latin;
    st.nonWs += nonWs;
    if (latin >= 2 && st.sampleLatin.length < 12) {
      st.sampleLatin.push(str);
    }

    const runKey = extractLongestRtlRunKey(str);
    if (runKey) {
      const entry = rtlRunCounts.get(runKey) || { count: 0, fonts: new Set<string>() };
      entry.count += 1;
      entry.fonts.add(fontName);
      rtlRunCounts.set(runKey, entry);
    }
  }

  let duplicateRtlActualTextCount = 0;
  for (const [runKey, entry] of rtlRunCounts.entries()) {
    if (entry.count >= 2) {
      duplicatedRtlRuns.add(runKey);
      duplicateRtlActualTextCount += entry.count - 1;
      for (const f of entry.fonts) {
        corruptedFonts.add(f);
      }
    }
  }

  for (const [fontName, st] of fontStats.entries()) {
    const hasCommonEnglish =
      st.sampleLatin.length > 0 &&
      PDF_COMMON_ENGLISH_WORDS_RE.test(st.sampleLatin.join(" "));
    const garbledRatio = st.nonWs > 0 ? st.garbled / st.nonWs : 0;

    const fontHasBadCtrl = st.ctrl >= 4 && st.ctrl / Math.max(1, st.nonWs) >= 0.015;
    const fontHasBadGarbledWithCue =
      st.garbled >= 5 && (st.ctrl >= 1 || st.rtl >= 1);
    const fontHasHeavyGarbled =
      st.garbled >= 12 && garbledRatio >= 0.12 && !hasCommonEnglish;

    if (fontHasBadCtrl || fontHasBadGarbledWithCue || fontHasHeavyGarbled) {
      corruptedFonts.add(fontName);
    } else if (!corruptedFonts.has(fontName) && st.ctrl === 0 && st.latin >= 40) {
      cleanNativeLatinCount += st.latin;
    }
  }

  if (corruptedFonts.size > 0) {
    reasons.push("corrupted_font_tounicode");
  }
  if (controlCharCount >= 8) {
    reasons.push("pdf_control_chars");
  }
  if (duplicateRtlActualTextCount >= 1) {
    reasons.push("duplicate_rtl_actualtext");
  }
  if (
    garbledGlyphCount >= 12 &&
    (controlCharCount >= 1 ||
      Array.from(fontStats.values()).some((s) => s.rtl > 0))
  ) {
    reasons.push("garbled_glyph_mapping");
  }

  return {
    isCorrupted: reasons.length > 0,
    corruptedFonts,
    controlCharCount,
    garbledGlyphCount,
    duplicateRtlActualTextCount,
    hasCleanNativeLatin: cleanNativeLatinCount >= 60,
    duplicatedRtlRuns,
    reasons,
  };
}

/**
 * Returns true if an individual raw pdf.js text item looks corrupted and must
 * be excluded from live highlight overlay boxes.
 */
export function isCorruptedPdfTextItem(
  item: PdfTextItemForCorruptionCheck,
  report: PdfTextLayerCorruptionReport
): boolean {
  if (!item?.str) return true;
  if (item.fontName && report.corruptedFonts.has(item.fontName)) return true;
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\uFFFD]/.test(item.str)) {
    return true;
  }
  if (/[\u0100-\u02AF\u0370-\u03FF\uE000-\uF8FF]/.test(item.str)) {
    const garbledLen = (item.str.match(PDF_GARBLED_GLYPH_RE) || []).length;
    if (garbledLen >= 1 && report.isCorrupted) return true;
  }
  const runKey = extractLongestRtlRunKey(item.str);
  if (runKey && report.duplicatedRtlRuns.has(runKey)) return true;
  return false;
}

/**
 * Detects previously-imported PDF page text stored in the library that was
 * corrupted by broken `/ToUnicode` CMaps or duplicated `/ActualText` chunks
 * so it can automatically heal by re-running OCR.
 */
export function hasCorruptedPdfText(text: string): boolean {
  const src = (text || "").trim();
  if (!src) return false;

  const ctrlCount = (src.match(PDF_CTRL_CHAR_RE) || []).length;
  if (ctrlCount >= 6) return true;

  const garbledCount = (src.match(PDF_GARBLED_GLYPH_RE) || []).length;
  const rtlCount = (src.match(/[\u0600-\u06FF\u0750-\u077F]/g) || []).length;
  if (garbledCount >= 8 && (rtlCount >= 6 || ctrlCount >= 1)) return true;
  if (garbledCount >= 18 && garbledCount / Math.max(1, src.length) >= 0.04) {
    return true;
  }

  // Repeated long Arabic/Urdu ActualText sentence (>= 36 chars repeated >= 2 times on one page)
  if (rtlCount >= 72) {
    const seen = new Map<string, number>();
    const matches = src.match(PDF_ARABIC_RUN_RE) || [];
    for (const m of matches) {
      const compact = m.replace(/\s+/g, " ").trim();
      if (compact.length < 36) continue;
      const next = (seen.get(compact) || 0) + 1;
      if (next >= 2) return true;
      seen.set(compact, next);
    }
  }

  return false;
}

const VALID_POST_HONORIFIC_WORDS = new Set([
  "نے", "کا", "کی", "کے", "کو", "سے", "میں", "پر", "اور", "بھی", "تو", "ہی", "یہ", "وہ",
  "اس", "ان", "جو", "جس", "جن", "جب", "اب", "پھر", "صرف", "بہت", "کچھ", "کوئی", "سب",
  "ہاں", "نہیں", "تشریف", "فرما", "فرمایا", "فرماتے", "حاضر", "دیکھ", "سنا", "بتایا",
  "لکھا", "پوچھا", "اٹھے", "بیٹھے", "گئے", "آئے", "لائے", "ہوئے", "کعبہ", "والے",
  "والی", "والا", "صلی", "اللہ", "الله", "علیہ", "عليه", "وسلم", "رضی", "رحمہ", "تعالی",
  "کریم", "اکرم", "صاحب", "پاک", "آخر", "آخری", "اول", "مبارک", "خود", "اپنے", "اپنی",
  "اپنا", "انھوں", "انہوں", "تم", "ہم", "کبھی", "ہمیشہ", "فوراً", "جلد", "عین", "ساتھ",
  "پاس", "ہاتھ", "چہرہ", "لب", "دل", "گھر", "شہر", "مکہ", "مدینہ", "طائف", "قیام",
]);

const SAFE_ASPIRATE_H_TO_HE_REPAIRS: Record<string, string> = {
  تہا: "تھا",
  تہی: "تھی",
  تہے: "تھے",
  تہیں: "تھیں",
  ابہی: "ابھی",
  کبہی: "کبھی",
  سبہی: "سبھی",
  کچہ: "کچھ",
  مجہ: "مجھ",
  مجہے: "مجھے",
  تجہ: "تجھ",
  تجہے: "تجھے",
  سمجہ: "سمجھ",
  سمجہے: "سمجھے",
  سمجہا: "سمجھا",
  سمجہی: "سمجھی",
  پڑہ: "پڑھ",
  پڑہا: "پڑھا",
  پڑہی: "پڑھی",
  پڑہے: "پڑھے",
  بڑہ: "بڑھ",
  بڑہا: "بڑھا",
  بڑہی: "بڑھی",
  بڑہے: "بڑھے",
  چڑہ: "چڑھ",
  چڑہا: "چڑھا",
  چڑہی: "چڑھی",
  چڑہے: "چڑھے",
  لکہ: "لکھ",
  لکہا: "لکھا",
  لکہی: "لکھی",
  لکہے: "لکھے",
  دیکہا: "دیکھا",
  دیکہی: "دیکھی",
  دیکہے: "دیکھے",
  رکہا: "رکھا",
  رکہی: "رکھی",
  رکہے: "رکھے",
};

function isGarbledSalatCluster(tok: string): boolean {
  const bare = stripDiacriticsFromText(tok).replace(/[^\u0600-\u06FF0-9A-Za-z]/g, "");
  if (!bare || bare.length < 2 || bare.length > 10) return false;
  if (bare.includes("ﷺ")) return false;
  const urNorm = normalizeArabicUrduVariants(bare, "ur");
  if (VALID_POST_HONORIFIC_WORDS.has(urNorm)) return false;
  // Never rewrite words in Urdu/Arabic function lists
  if (
    new RegExp(URDU_FUNCTION_WORDS_RE.source).test(` ${urNorm} `) ||
    new RegExp(ARABIC_COMMON_WORDS_RE.source).test(` ${normalizeArabicUrduVariants(bare, "ar")} `)
  ) {
    return false;
  }
  const retroflexOrCluster = (bare.match(/[ٹڈڑظپچگ]/g) || []).length;
  const weirdDigitsOrLatin = /[0-9A-Za-z]/.test(bare) && /[\u0600-\u06FF]/.test(bare);
  const looksLikeSalatMangle =
    /(?:ٹپ|ڈل|ڈپ|یلپ|ٹیل|لکڈ|ڈیٹ|ٹاہ|ڈلن|پٹیل|پظ|ٹنل|چٹ|ظل|ٹک)/.test(bare);
  return looksLikeSalatMangle || retroflexOrCluster >= 2 || weirdDigitsOrLatin;
}

/**
 * Applies strictly high-confidence, dictionary-safe offline post-OCR repairs
 * for Urdu Nastaliq & Arabic Naskh without hallucinating or deleting real words.
 */
export function applySafeRtlOcrPostCorrections(
  text: string,
  options: { targetScript?: "ur" | "ar" | "mixed" } = {}
): { text: string; correctionsCount: number } {
  if (!text) return { text: "", correctionsCount: 0 };
  let correctionsCount = 0;
  let out = normalizeArabicPresentationForms(text);

  // 1. Rejoin unambiguously split Urdu particles & common function words
  if (options.targetScript !== "ar") {
    const splitFixes: Array<[RegExp, string]> = [
      [/(^|[\s«"(])م\s+یں(?=$|[\s۔،؟!؛:"')»])/g, "$1میں"],
      [/(^|[\s«"(])ک\s+([ےیاوہ])(?=$|[\s۔،؟!؛:"')»])/g, "$1ک$2"],
      [/(^|[\s«"(])پ\s+ر(?=$|[\s۔،؟!؛:"')»])/g, "$1پر"],
      [/(^|[\s«"(])س\s+ے(?=$|[\s۔،؟!؛:"')»])/g, "$1سے"],
      [/(^|[\s«"(])ن\s+ے(?=$|[\s۔،؟!؛:"')»])/g, "$1نے"],
      [/(^|[\s«"(])ہ\s+(ے|یں|وا|وئی|وئے|وتا|وتی|وتے)(?=$|[\s۔،؟!؛:"')»])/g, "$1ہ$2"],
      [/(^|[\s«"(])تھ\s+([ایے]|یں)(?=$|[\s۔،؟!؛:"')»])/g, "$1تھ$2"],
      [/(^|[\s«"(])بھ\s+ی(?=$|[\s۔،؟!؛:"')»])/g, "$1بھی"],
      [/(^|[\s«"(])نہ\s+یں(?=$|[\s۔،؟!؛:"')»])/g, "$1نہیں"],
      [/(^|[\s«"(])چنان\s+چہ(?=$|[\s۔،؟!؛:"')»])/g, "$1چنانچہ"],
      [/(^|[\s«"(])کیون\s+کہ(?=$|[\s۔،؟!؛:"')»])/g, "$1کیونکہ"],
      [/(^|[\s«"(])ا\s+(للہ|ور|پنے|پنی|پنا)(?=$|[\s۔،؟!؛:"')»])/g, "$1ا$2"],
      [/(^|[\s«"(])رسو\s+ل(?=$|[\s۔،؟!؛:"')»])/g, "$1رسول"],
    ];
    for (const [re, rep] of splitFixes) {
      out = out.replace(re, (_m, g1, g2) => {
        correctionsCount++;
        if (typeof g2 === "string") {
          return rep.replace("$1", g1 || "").replace("$2", g2);
        }
        return rep.replace("$1", g1 || "");
      });
    }

    // 2. Fix high-confidence ہ -> ھ aspirate non-words (exclude Urdu/Arabic punctuation like ۔ ، ؟ ؛)
    out = out.replace(/[\u0620-\u064A\u066E-\u06D3\u06D5\u064B-\u0652\u0670]+/g, (word) => {
      const bare = stripDiacriticsFromText(word);
      const urForm = normalizeArabicUrduVariants(bare, "ur");
      const replacement = SAFE_ASPIRATE_H_TO_HE_REPAIRS[urForm];
      if (replacement && replacement !== word) {
        correctionsCount++;
        return replacement;
      }
      return word;
    });

    // 3. Contextual ﷺ repair immediately after honorific prefixes ("رسول اللہ", "آپ", "نبی", "حضور", "آنحضرت", "محمد")
    const lines = out.split("\n");
    out = lines
      .map((line) => {
        const toks = line.split(/\s+/).filter(Boolean);
        if (toks.length < 2) return line;
        const rebuilt: string[] = [];
        for (let i = 0; i < toks.length; i++) {
          const prevClean = i > 0 ? stripDiacriticsFromText(toks[i - 1]).replace(/[^\u0600-\u06FF]/g, "") : "";
          const prev2Clean = i > 1 ? stripDiacriticsFromText(toks[i - 2]).replace(/[^\u0600-\u06FF]/g, "") : "";
          const hasStrongHonorificPrefix =
            (prev2Clean === "رسول" && (prevClean === "اللہ" || prevClean === "الله")) ||
            prevClean === "آنحضرت" ||
            prevClean === "حضور" ||
            prevClean === "نبی" ||
            prevClean === "پیغمبر" ||
            prevClean === "محمد" ||
            (prevClean === "آپ" && isGarbledSalatCluster(toks[i]));

          if (hasStrongHonorificPrefix && isGarbledSalatCluster(toks[i])) {
            // Check if the garbled ﷺ calligraph was split into 2 adjacent junk tokens
            if (i + 1 < toks.length && isGarbledSalatCluster(toks[i + 1])) {
              i++;
            }
            rebuilt.push("ﷺ");
            correctionsCount++;
            continue;
          }
          rebuilt.push(toks[i]);
        }
        return rebuilt.join(" ");
      })
      .join("\n");
    // 3b. Remove isolated 1-2 digit ASCII hallucinations strictly sandwiched between real multi-char Urdu words
    //     while preserving all dates, page numbers, citations (5/130), and numeric labels ("8 سال", "صفحہ 12")
    const NUMERIC_CONTEXT_WORD_RE =
      /^(?:صفحہ|صفحات|ص|نمبر|جلد|ج|آیت|آیات|باب|فصل|سن|سنہ|ہجری|عیسوی|مئی|جون|جولائی|اگست|ستمبر|اکتوبر|نومبر|دسمبر|جنوری|فروری|مارچ|اپریل|روپے|سال|برس|دن|ماہ|مہینے|مہینہ|بجے|فیصد|دفعہ|حصہ|سطر|بار|کل|سو|ہزار|لاکھ|کروڑ|پانچ|ایک|دو|تین|چار|چھ|سات|آٹھ|نو|دس|روڈ|ٹیلیفون|فیکس|قیمت)$/;
    out = out
      .split("\n")
      .map((line) => {
        const toks = line.split(/\s+/).filter(Boolean);
        if (toks.length < 3) return line;
        const kept: string[] = [];
        for (let i = 0; i < toks.length; i++) {
          const cur = toks[i];
          if (/^[0-9]{1,2}$/.test(cur) && i > 0 && i < toks.length - 1) {
            const prevTok = toks[i - 1];
            const nextTok = toks[i + 1];
            const prevClean = prevTok.replace(/[^\u0600-\u06FF]/g, "");
            const nextClean = nextTok.replace(/[^\u0600-\u06FF]/g, "");
            const bothCleanRtlWords =
              prevClean.length >= 1 &&
              nextClean.length >= 1 &&
              prevClean.length + nextClean.length >= 3 &&
              !/[A-Za-z0-9/\\:\-()۔،؛؟!]/.test(prevTok) &&
              !/[A-Za-z0-9/\\:\-()]/.test(nextTok) &&
              !NUMERIC_CONTEXT_WORD_RE.test(prevClean) &&
              !NUMERIC_CONTEXT_WORD_RE.test(nextClean);
            if (bothCleanRtlWords) {
              correctionsCount++;
              continue;
            }
          }
          kept.push(cur);
        }
        return kept.join(" ");
      })
      .join("\n");
  }

  // 4. Remove stray spaces before combining harakat marks & normalize Arabic/Urdu punctuation spacing
  const beforePunct = out;
  out = out
    .replace(/\s+([\u064B-\u065F\u0670]+)/g, "$1")
    .replace(/\s+([۔،؟؛!])/g, "$1")
    .replace(/([۔،؟؛])(?=[\u0600-\u06FFA-Za-z0-9])/g, "$1 ");

  // Clean isolated ©/O/@ acting as Quranic Ayah separator ۝ strictly between vocalized Arabic words
  out = out.replace(
    /([\u0600-\u06FF]*[\u064B-\u0652][\u0600-\u06FF\u064B-\u0652]*)\s+[©O®@]\s+([\u0600-\u06FF]*[\u064B-\u0652][\u0600-\u06FF\u064B-\u0652]*)/g,
    (_, a, b) => {
      correctionsCount++;
      return `${a} ۝ ${b}`;
    }
  );
  if (out !== beforePunct && correctionsCount === 0) {
    correctionsCount++;
  }

  return { text: out, correctionsCount };
}

/**
 * Applies deterministic, zero-hallucination post-OCR repairs for English / Latin text:
 * - Expands typographic ligatures (ﬁ ﬂ ﬀ ﬃ ﬄ) & normalizes smart quotes/dashes
 * - Strips stray vertical-bar border artifacts (|, ¦, │)
 * - Repairs obvious digit-confusable letters inside numeric IDs/years/phones (e.g. 437l -> 4371, 199O -> 1990)
 * - Fixes missing space after sentence/clause punctuation before letters while preserving decimals & URLs
 */
export function applySafeEnglishOcrPostCorrections(
  text: string
): { text: string; correctionsCount: number } {
  if (!text) return { text: "", correctionsCount: 0 };
  let correctionsCount = 0;
  let out = text
    .replace(/\uFB00/g, "ff")
    .replace(/\uFB01/g, "fi")
    .replace(/\uFB02/g, "fl")
    .replace(/\uFB03/g, "ffi")
    .replace(/\uFB04/g, "ffl")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, " — ")
    .replace(/[|│┃¦]+/g, " ");

  const beforeRepairs = out;
  // Soft-hyphen line wrap inside English words ("comprehen-\nsive" -> "comprehensive")
  out = out.replace(/([A-Za-z]{2,})-\s*\n\s*([a-z]{2,})/g, (_, a, b) => {
    correctionsCount++;
    return `${a}${b}`;
  });
  // Numeric tokens where OCR confused l/I with 1 or O with 0 (e.g. "437l" -> "4371", "199O" -> "1990")
  out = out.replace(/\b(\d+)([lIOo])(?=\d|\b)/g, (full, digits, conf) => {
    const mapped = conf === "O" || conf === "o" ? "0" : "1";
    correctionsCount++;
    return `${digits}${mapped}`;
  });
  out = out.replace(/\b([lI])(\d{2,})\b/g, (_, _conf, digits) => {
    correctionsCount++;
    return `1${digits}`;
  });
  // Missing space after comma/semicolon/colon/sentence period when followed by an English word (avoid URLs/decimals)
  out = out.replace(
    /([A-Za-z]{2,}[,;!?])([A-Za-z]{2,})/g,
    (_, left, right) => {
      correctionsCount++;
      return `${left} ${right}`;
    }
  );
  out = out.replace(/\s{2,}/g, " ").trim();
  if (out !== beforeRepairs && correctionsCount === 0) {
    correctionsCount++;
  }
  return { text: out, correctionsCount };
}

/**
 * Decodes raw .txt file bytes cleanly across UTF-8 (with or without BOM), UTF-16LE/BE,
 * and legacy Windows-1256 (Arabic/Urdu ANSI) or Windows-1252 (English ANSI) 100% offline.
 */
export function decodeTextFileBytes(
  bytes: Uint8Array
): { text: string; encoding: string } {
  if (!bytes || bytes.byteLength === 0) {
    return { text: "", encoding: "utf-8" };
  }

  const decodeUtf16BeSafe = (slice: Uint8Array): string => {
    try {
      return new TextDecoder("utf-16be").decode(slice);
    } catch {
      const swapped = new Uint8Array(slice.length);
      for (let i = 0; i + 1 < slice.length; i += 2) {
        swapped[i] = slice[i + 1];
        swapped[i + 1] = slice[i];
      }
      return new TextDecoder("utf-16le").decode(swapped);
    }
  };

  // 1. Explicit BOM checks
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return {
      text: new TextDecoder("utf-8").decode(bytes.subarray(3)).replace(/^\uFEFF/, ""),
      encoding: "utf-8-bom",
    };
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return {
      text: new TextDecoder("utf-16le").decode(bytes.subarray(2)).replace(/^\uFEFF/, ""),
      encoding: "utf-16le",
    };
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return {
      text: decodeUtf16BeSafe(bytes.subarray(2)).replace(/^\uFEFF/, ""),
      encoding: "utf-16be",
    };
  }

  // 2. BOM-less UTF-16LE / UTF-16BE heuristic on sample prefix (handles both ASCII 0x00 high byte AND Arabic 0x06 high byte!)
  const sampleLen = Math.min(bytes.length, 512);
  if (sampleLen >= 8 && bytes.length % 2 === 0) {
    let evenZeros = 0;
    let oddZeros = 0;
    let evenArabicHigh = 0;
    let oddArabicHigh = 0;
    const pairs = Math.floor(sampleLen / 2);
    for (let i = 0; i < pairs * 2; i += 2) {
      const b0 = bytes[i];
      const b1 = bytes[i + 1];
      if (b0 === 0) evenZeros++;
      if (b1 === 0) oddZeros++;
      if (b0 === 0x06) evenArabicHigh++;
      if (b1 === 0x06) oddArabicHigh++;
    }
    const leStrongZero = oddZeros >= pairs * 0.28 && evenZeros < pairs * 0.08;
    const beStrongZero = evenZeros >= pairs * 0.28 && oddZeros < pairs * 0.08;
    const lePureArabic =
      oddArabicHigh >= pairs * 0.35 &&
      oddArabicHigh + oddZeros >= pairs * 0.72 &&
      evenArabicHigh + evenZeros < pairs * 0.16;
    const bePureArabic =
      evenArabicHigh >= pairs * 0.35 &&
      evenArabicHigh + evenZeros >= pairs * 0.72 &&
      oddArabicHigh + oddZeros < pairs * 0.16;

    if (leStrongZero || lePureArabic) {
      return {
        text: new TextDecoder("utf-16le").decode(bytes).replace(/^\uFEFF/, ""),
        encoding: "utf-16le",
      };
    }
    if (beStrongZero || bePureArabic) {
      return {
        text: decodeUtf16BeSafe(bytes).replace(/^\uFEFF/, ""),
        encoding: "utf-16be",
      };
    }
  }

  // 3. Strict UTF-8 validation first
  try {
    const strictUtf8 = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return { text: strictUtf8.replace(/^\uFEFF/, ""), encoding: "utf-8" };
  } catch {
    // Disambiguate legacy Windows-1256 / ISO-8859-6 (Arabic/Urdu ANSI) vs Windows-1252 (English ANSI)
    let asciiLetters = 0;
    let win1256ArabicBytes = 0;
    let win1256UrduExtBytes = 0;
    let win1256ConsecutiveRun = 0;
    let maxWin1256Run = 0;
    let win1252PunctBytes = 0;
    const scanLen = Math.min(bytes.length, 4096);
    for (let i = 0; i < scanLen; i++) {
      const b = bytes[i];
      if ((b >= 0x41 && b <= 0x5a) || (b >= 0x61 && b <= 0x7a)) {
        asciiLetters++;
        win1256ConsecutiveRun = 0;
      } else if (b >= 0xc1 && b <= 0xed) {
        win1256ArabicBytes++;
        win1256ConsecutiveRun++;
        if (win1256ConsecutiveRun > maxWin1256Run) {
          maxWin1256Run = win1256ConsecutiveRun;
        }
      } else if (b === 0x81 || b === 0x8a || b === 0x8d || b === 0x8e || b === 0x90 || b === 0xff) {
        // Windows-1256 Urdu/Persian extended letters (پ ٹ چ ژ گ ے)
        win1256UrduExtBytes++;
        win1256ConsecutiveRun++;
        if (win1256ConsecutiveRun > maxWin1256Run) {
          maxWin1256Run = win1256ConsecutiveRun;
        }
      } else {
        win1256ConsecutiveRun = 0;
        if ((b >= 0x91 && b <= 0x97) || b === 0xa9 || b === 0xae) {
          win1252PunctBytes++;
        }
      }
    }

    const totalWin1256Hits = win1256ArabicBytes + win1256UrduExtBytes;
    const looksLikeWin1256 =
      totalWin1256Hits > 0 &&
      (maxWin1256Run >= 2 ||
        (win1256UrduExtBytes >= 2 && win1252PunctBytes === 0) ||
        asciiLetters === 0 ||
        (totalWin1256Hits >= asciiLetters * 0.4 && win1252PunctBytes === 0));

    if (looksLikeWin1256) {
      try {
        const win1256 = new TextDecoder("windows-1256").decode(bytes);
        return { text: win1256, encoding: "windows-1256" };
      } catch {
        try {
          const iso6 = new TextDecoder("iso-8859-6").decode(bytes);
          return { text: iso6, encoding: "iso-8859-6" };
        } catch {
          // fallback below
        }
      }
    }
    try {
      const win1252 = new TextDecoder("windows-1252").decode(bytes);
      return { text: win1252, encoding: "windows-1252" };
    } catch {
      try {
        const win1256 = new TextDecoder("windows-1256").decode(bytes);
        return { text: win1256, encoding: "windows-1256" };
      } catch {
        return { text: new TextDecoder("utf-8").decode(bytes), encoding: "utf-8" };
      }
    }
  }
}

function detectTxtChapterHeading(block: string): string | undefined {
  const firstLine = (block || "").split("\n")[0]?.trim() || "";
  if (!firstLine || firstLine.length < 3 || firstLine.length > 96) return undefined;

  // Markdown heading (# .. ###### Heading)
  const md = firstLine.match(/^#{1,6}\s+(.+)$/);
  if (md) return md[1].trim().slice(0, 80);

  // Explicit English chapter / part heading
  if (
    /^(?:chapter|part|section|book|preface|introduction|prologue|epilogue|appendix|foreword|lesson|unit|act|scene|module|topic)\b(?:\s+(?:\d+|[ivxlcdm]+))?(?:[:.\-–—]\s*.+)?$/i.test(
      firstLine
    )
  ) {
    return firstLine.slice(0, 80);
  }

  // Explicit Urdu / Arabic heading keywords
  if (
    /^(?:باب|فصل|عنوان|حصہ|جلد|مقدمہ|دیباچہ|تعارف|خاتمہ|عرض\s+ناشر|پیش\s+لفظ|فہرست|سبق|مضمون|خطبہ|غزوہ|سورة|سورت|الدرس|المقدمة|الفصل|الباب|التمهيد|الخاتمة|الجزء|المجلد|المبحث|المطلب|السورة|الحديث|آیت|حدیث)\b/i.test(
      firstLine
    ) &&
    firstLine.length <= 82
  ) {
    return firstLine.slice(0, 80);
  }

  // Numbered short standalone heading without terminal sentence punctuation
  if (
    /^(?:[\d\u0660-\u0669\u06F0-\u06F9]+[.)۔:\-–]|\(\s*[\d\u0660-\u0669\u06F0-\u06F9]+\s*\))\s*\S+/.test(
      firstLine
    ) &&
    firstLine.length <= 62 &&
    !/[۔.!?؟،]$/.test(firstLine)
  ) {
    return firstLine.slice(0, 80);
  }

  // Standalone short title block (1 line, 1-7 words, no sentence period)
  if (!block.includes("\n") && firstLine.length >= 4 && firstLine.length <= 46) {
    const words = firstLine.split(/\s+/).filter(Boolean);
    if (words.length >= 1 && words.length <= 7 && !/[۔.!?؟،,;:\-—]$/.test(firstLine)) {
      return firstLine;
    }
  }

  return undefined;
}

/**
 * Parses a raw `.txt` string into structured, paginated BookPage[] + Table of Contents chapters.
 * Supports KitabSuno `=== Page N ===` / `=== صفحہ N ===` markers, `\f` form feeds,
 * Markdown/Urdu/Arabic/English chapter detection, and clean paragraph wrapping preservation.
 */
export function parseTxtToStructuredPages(
  rawText: string,
  options: { targetCharsPerPage?: number; preserveExplicitBreaks?: boolean } = {}
): {
  pages: BookPage[];
  chapters: Array<{ title: string; pageNumber: number }>;
} {
  const targetChars = Math.max(800, options.targetCharsPerPage ?? 2000);
  const hardMaxChars = Math.round(targetChars * 1.42);
  const preserveExplicit = options.preserveExplicitBreaks !== false;

  const cleanNormalized = normalizeArabicPresentationForms(rawText || "")
    .replace(/\u0000/g, "")
    .replace(/\r\n?/g, "\n")
    .trim();

  if (!cleanNormalized) {
    return {
      pages: [{ pageNumber: 1, text: "", isScanned: false, ocrStatus: "done" }],
      chapters: [],
    };
  }

  const EXPLICIT_BREAK_RE =
    /(?:\f+|^(?:={3,}\s*(?:page|pg\.?|صفحہ)\s*[\d\u0660-\u0669\u06F0-\u06F9]+\s*={3,}|-{3,}\s*(?:page|pg\.?|صفحہ)\s*[\d\u0660-\u0669\u06F0-\u06F9]+\s*-{3,})$)/gim;

  const hasExplicitBreaks = preserveExplicit && EXPLICIT_BREAK_RE.test(cleanNormalized);
  EXPLICIT_BREAK_RE.lastIndex = 0;

  const chapters: Array<{ title: string; pageNumber: number }> = [];
  const seenChapters = new Set<string>();
  const registerChapter = (title: string | undefined, pageNumber: number) => {
    if (!title) return;
    const key = `${pageNumber}:${title}`;
    if (seenChapters.has(key)) return;
    seenChapters.add(key);
    chapters.push({ title, pageNumber });
  };

  if (hasExplicitBreaks) {
    // If file begins with an export metadata header before the first explicit page marker,
    // trim the preamble so Page 1 stays Page 1 on round-trip re-import.
    const firstMarkerMatch = EXPLICIT_BREAK_RE.exec(cleanNormalized);
    EXPLICIT_BREAK_RE.lastIndex = 0;
    let bodyForSplit = cleanNormalized;
    if (firstMarkerMatch && firstMarkerMatch.index > 0) {
      const preamble = cleanNormalized.slice(0, firstMarkerMatch.index).trim();
      if (
        /^(?:title\s*:|author\s*:|language\s*:|chapters?\s*:|={3,}|---\s*kitabsuno)/im.test(
          preamble
        ) ||
        preamble.length <= 900
      ) {
        bodyForSplit = cleanNormalized.slice(firstMarkerMatch.index);
      }
    }

    const sections = bodyForSplit
      .split(EXPLICIT_BREAK_RE)
      .map((s) => joinBrokenLines(s).replace(/^#{1,6}\s+/gm, "").trim())
      .filter(Boolean);

    if (sections.length >= 1) {
      const pages: BookPage[] = sections.map((secText, idx) => {
        const pageNumber = idx + 1;
        const firstPara = secText.split(/\n{2,}/)[0] || "";
        const heading = detectTxtChapterHeading(firstPara);
        registerChapter(heading, pageNumber);
        return {
          pageNumber,
          text: secText,
          chapterTitle: heading,
          isScanned: false,
          ocrStatus: "done",
        };
      });
      return { pages, chapters };
    }
  }

  // Split plain text into clean blocks separated by blank lines or horizontal dividers (=== / ---)
  const rawBlocks = cleanNormalized
    .split(/\n(?:\s*(?:[-=_*]{3,}|[۔]{3,})\s*\n+|\n+)/)
    .map((b) => {
      // Strip markdown heading hashes cleanly for display while detecting heading
      const headingOnly = b.trim().match(/^#{1,6}\s+(.+)$/);
      if (headingOnly) return headingOnly[1].trim();
      return joinBrokenLines(b).replace(/^#{1,6}\s+/gm, "").trim();
    })
    .filter(Boolean);

  // Split any oversized single block without blank lines cleanly at sentence boundaries
  const normalizedBlocks: string[] = [];
  for (const blk of rawBlocks) {
    if (blk.length <= hardMaxChars) {
      normalizedBlocks.push(blk);
      continue;
    }
    const sentences = splitParagraphIntoSentences(blk, 260);
    let chunk = "";
    for (const s of sentences) {
      if (chunk && chunk.length + 2 + s.length > targetChars) {
        normalizedBlocks.push(chunk.trim());
        chunk = s;
      } else {
        chunk = chunk ? `${chunk} ${s}` : s;
      }
    }
    if (chunk.trim()) normalizedBlocks.push(chunk.trim());
  }

  const pages: BookPage[] = [];
  let curBlocks: string[] = [];
  let curChars = 0;
  let curHeading: string | undefined;

  const flushPage = () => {
    if (curBlocks.length === 0) return;
    const pageNumber = pages.length + 1;
    const text = curBlocks.join("\n\n").trim();
    if (curHeading) {
      registerChapter(curHeading, pageNumber);
    }
    pages.push({
      pageNumber,
      text,
      chapterTitle: curHeading,
      isScanned: false,
      ocrStatus: "done",
    });
    curBlocks = [];
    curChars = 0;
    curHeading = undefined;
  };

  for (let i = 0; i < normalizedBlocks.length; i++) {
    const blk = normalizedBlocks[i];
    const heading = detectTxtChapterHeading(blk);
    const nextPageThreshold = Math.round(targetChars * 0.38);

    // Start new page cleanly before major headings if current page already has real content
    if (heading && curBlocks.length > 0 && curChars >= nextPageThreshold) {
      flushPage();
    } else if (curBlocks.length > 0 && curChars + blk.length + 2 > targetChars) {
      // Avoid stranding a heading alone at the very bottom of a page
      flushPage();
    }

    if (heading) {
      if (!curHeading) curHeading = heading;
      else {
        // Still record mid-page chapter heading in TOC mapped to this page
        registerChapter(heading, pages.length + 1);
      }
    }

    curBlocks.push(blk);
    curChars += blk.length + 2;
  }
  flushPage();

  if (pages.length === 0) {
    pages.push({ pageNumber: 1, text: cleanNormalized, isScanned: false, ocrStatus: "done" });
  }

  return { pages, chapters };
}

