import type {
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
// Distinct Arabic-only letters/marks (taa marbuta, alif maqsura, hamza-alif/waw, tanwin, dagger alif)
const PURE_ARABIC_MARKER_RE =
  /[\u0629\u0649\u0623\u0625\u0624\u064B\u064C\u064D\u0670]/g;
// Legacy Arabic codepoints (ي ك ه) + basic harakat often shared with legacy Urdu PDFs
const ARABIC_SPECIFIC_RE =
  /[\u0629\u0649\u064A\u0643\u0647\u0623\u0625\u0624\u064B-\u0652\u0670]/g;
const ARABIC_SCRIPT_RE = /[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/g;
const LATIN_RE = /[A-Za-z]/g;
const SPEAKABLE_RE = /[\p{L}\p{N}]/u;

const URDU_FUNCTION_WORDS_RE =
  /(?:^|[\s،۔؟!()«»"':])(کے|کی|کا|کو|سے|میں|پر|نے|اور|یہ|وہ|ہے|ہیں|تھا|تھی|تھے|ہو|ہوا|ہوئی|ہوئے|گا|گی|گے|کر|کرتا|کرتی|کرتے|کرنا|کرنے|کیا|کیے|کہ|نہیں|بھی|تک|جب|اب|جو|جس|جن|ہوتا|ہوتی|ہوتے|رہا|رہی|رہے|گیا|گئی|گئے|والا|والے|والی|لیے|لئے|دیا|دے|لیا|سکتے|سکتا|سکتی|چاہیے|چاہئے|چکا|چکی|چکے|از|ڈاکٹر|سیکرٹری|لیکن|کیونکہ|تاکہ|اگر|مگر|اپنے|اپنی|اپنا|ہمارے|ہماری|ہمارا|انھوں|انہوں|اس|ان|بہت|زیادہ|کچھ|کوئی|کسی|سب|پاس|ساتھ|دوران|بارے|مطابق|ذریعے|علاوہ|بغیر|پھر|کیوں|کیسے|کہاں|کون|گزار|بنا|بنی|بنے)(?=$|[\s،۔؟!()«»"':])/g;

const ARABIC_COMMON_WORDS_RE =
  /(?:^|[\s،۔؟!()«»"':])(بسم|اللہ|الله|للہ|لله|الرحمن|الرحيم|الرحیم|الحمد|رب|الذي|الذی|التي|التی|الذين|الذین|أشهد|أشہد|اشہد|محمدا|عبدہ|عبده|رسولہ|رسوله|رسول|نبي|نبی|النبي|النبی|وصفیہ|وخلیلہ|علیہ|عليه|عليهم|عليها|وسلم|صلى|تعالى|سبحانه|عز|وجل|تبارك|اللهم|آمين|آمیں|رضي|رحمه|وحدہ|وحده|لاشریک|لاشريك|الصالحات|العالمين|العالمین|إنما|الأعمال|بالنيات|سبحان|السلام|عليكم|علیکم|وبركاته|أعوذ|بالله|الشيطان|الرجيم|الرجیم|صدق|العظيم|العظیم|بنعمته|تتم|أدى|الرسالة|وبلغ|الأمانة|ونصح|الأمة|فصلى|تسليما|كثيرا|کثیرا|الہ|إله|في|من|عن|إلى|على|أن|إن|هذا|هذه|ذلك|تلك|كان|كانت|قال|قالت|يقول|حدثنا|أخبرنا|عنه|عنها|عنهم|أجمعين|يا|أيها|آمنوا|وهو|وهي|لهم|منهم|فيها|منها|بين|عند|مع|بعد|قبل|تحت|فوق|إذ|إذا|ثم|أو|بل|لكن|حتى|سوى|لدى|متى|بلى|أولى|أخرى|نحن|أنتم|ليس|ليست|ما|لا|لم|لن|قد)(?=$|[\s،۔؟!()«»"':])/g;

function normalizeToUrduCheckForm(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/\u200C/g, " ")
    .replace(/[\u200B\u200D\u200E\u200F\u202A-\u202E\uFEFF\u0640]/g, "")
    .replace(/[\u064B-\u065F\u0670]/g, "")
    .replace(/\u064A/g, "\u06CC") // ي -> ی
    .replace(/\u0649/g, "\u06CC") // ى -> ی
    .replace(/\u0643/g, "\u06A9") // ك -> ک
    .replace(/\u0647/g, "\u06C1") // ه -> ہ
    .replace(/\u0629/g, "\u06C3"); // ة -> ۃ
}

function normalizeToArabicCheckForm(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/\u200C/g, " ")
    .replace(/[\u200B\u200D\u200E\u200F\u202A-\u202E\uFEFF\u0640]/g, "")
    .replace(/[\u064B-\u065F\u0670]/g, "")
    .replace(/\u06A9/g, "\u0643") // ک -> ك
    .replace(/[\u06C1\u06BE]/g, "\u0647") // ہ ھ -> ه
    .replace(/\u06C3/g, "\u0629") // ۃ -> ة
    .replace(/[\u06CC\u06D2]/g, "\u064A"); // ی ے -> ي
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

/**
 * Converts Urdu-keyboard glyphs (ہ ی ک ۔) inside Arabic passages into standard
 * Arabic Unicode (ه ي ك .) and expands common honorific ligatures so Arabic TTS
 * engines pronounce every word accurately.
 */
export function normalizeArabicForTts(text: string): string {
  let out = text
    .replace(/\uFDFA/g, "صلى الله عليه وسلم")
    .replace(/\u0612/g, "رحمه الله")
    .replace(/\u0613/g, "رضي الله عنه")
    .replace(/\u0614/g, "تخلص")
    .replace(/\u0610/g, "عليه السلام")
    .replace(/\u06D4/g, ".")
    .replace(/\u06A9/g, "\u0643") // ک -> ك
    .replace(/[\u06C1\u06BE]/g, "\u0647") // ہ ھ -> ه
    .replace(/\u06C3/g, "\u0629") // ۃ -> ة
    .replace(/\u06CC/g, "\u064A") // ی -> ي
    .replace(/\u06D2/g, "\u064A"); // ے -> ي

  out = out.replace(/[\u0600-\u06FF]+/g, (word) => {
    const bare = word.replace(/[\u064B-\u0652\u0670]/g, "");
    if (ALIF_MAQSURA_MAP[bare]) {
      return word.endsWith("\u064A") ? word.slice(0, -1) + "\u0649" : word;
    }
    return word;
  });

  return out.replace(/\s+/g, " ").trim();
}

export function detectLanguage(
  text: string,
  hint?: LanguageCode
): LanguageCode {
  const trimmed = text.normalize("NFKC").trim();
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

  if (rtlRatio > 0.16 && latinRatio > 0.16) {
    return "mixed";
  }

  if (rtlRatio >= 0.5) {
    // Weighted language scores prevent legacy Urdu fonts (ي ك ه) or light Urdu zer/zabar
    // from hijacking Urdu books as Arabic, while still catching unvocalized or Urdu-typed Arabic.
    const urduScore = strictUrduHits * 3 + urduWordHits * 4;
    const denseHarakatBonus = harakatCount >= 4 ? Math.floor(harakatCount / 2) : 0;
    const arabicScore =
      arabicWordHits * 4 +
      pureArabicMarkers * 2 +
      denseHarakatBonus +
      legacyArabicHits * 0.35;

    const hasDistinctUrdu = strictUrduHits >= 2 || urduWordHits >= 2;
    const hasDistinctArabic =
      arabicWordHits >= 2 && (pureArabicMarkers >= 1 || harakatCount >= 3);

    // Mixed Urdu + Arabic books (e.g. Urdu commentary with Arabic verses/Hadith)
    if (hasDistinctUrdu && hasDistinctArabic && urduScore >= 6 && arabicScore >= 8) {
      return "mixed";
    }

    if (urduScore > 0 && urduScore >= arabicScore) {
      return "ur";
    }

    if (arabicScore > urduScore && (arabicWordHits > 0 || pureArabicMarkers > 0 || denseHarakatBonus > 0)) {
      return "ar";
    }

    if (strictUrduHits > 0 || urduWordHits > 0) {
      return "ur";
    }

    if (legacyArabicHits > 0 && urduGlyphHits === 0) {
      return hint === "ur" ? "ur" : "ar";
    }

    if (urduGlyphHits > 0) {
      if (hint === "ar") return "ar";
      return "ur";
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
      const urduCheckText = normalizeToUrduCheckForm(text);
      const arabicCheckText = normalizeToArabicCheckForm(text);
      const strictUrduHits = text.match(STRICT_URDU_RE)?.length || 0;
      const urduWordHits = urduCheckText.match(URDU_FUNCTION_WORDS_RE)?.length || 0;
      const arabicWordHits = arabicCheckText.match(ARABIC_COMMON_WORDS_RE)?.length || 0;
      const pureArabicMarkers = text.match(PURE_ARABIC_MARKER_RE)?.length || 0;

      const urduScore = strictUrduHits * 3 + urduWordHits * 4;
      const arabicScore = arabicWordHits * 4 + pureArabicMarkers * 2;
      if (urduScore > arabicScore) return "ur";
      if (arabicScore > urduScore) return "ar";
      if (docHint === "ar") return "ar";
      return "ur";
    }
    return "en";
  }
  return detected;
}

export function getDirection(lang: LanguageCode): "rtl" | "ltr" {
  if (lang === "ur" || lang === "ar") return "rtl";
  if (lang === "mixed") return "rtl";
  return "ltr";
}

/**
 * Splits a paragraph into manageable spoken sentence chunks (< ~210 chars)
 * so mobile Web Speech API never cuts off mid-utterance and punctuation pauses stay natural.
 */
function splitParagraphIntoSentences(paragraphText: string): string[] {
  const normalized = paragraphText
    .replace(/([۔؟؛])(?=\S)/g, "$1 ")
    .replace(/\s+/g, " ")
    .trim();
  if (!normalized) return [];

  // Split after sentence-ending punctuation (. ! ? ۔ ؟ ؛) followed by space or end
  const sentenceParts = normalized
    .split(/(?<=[.!?۔؟؛])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  // Also split at colon boundaries when language shifts (e.g. Urdu intro: Arabic quote)
  const rawParts: string[] = [];
  for (const part of sentenceParts) {
    const colonIdx = part.indexOf(":");
    if (colonIdx > 4 && colonIdx < part.length - 6) {
      const left = part.slice(0, colonIdx + 1).trim();
      const right = part.slice(colonIdx + 1).trim();
      const leftLang = resolveMonolingual(left);
      const rightLang = resolveMonolingual(right);
      if (leftLang !== rightLang) {
        rawParts.push(left, right);
        continue;
      }
    }
    rawParts.push(part);
  }

  const chunks: string[] = [];
  const MAX_CHUNK_CHARS = 210;

  for (const part of rawParts) {
    if (part.length <= MAX_CHUNK_CHARS) {
      chunks.push(part);
      continue;
    }

    // Sub-split long sentences at commas/semicolons first
    const clauses = part
      .split(/(?<=[,،;:])\s+/)
      .map((c) => c.trim())
      .filter(Boolean);

    let buffer = "";
    for (const clause of clauses) {
      if (buffer && buffer.length + 1 + clause.length > MAX_CHUNK_CHARS) {
        chunks.push(buffer);
        buffer = clause;
      } else {
        buffer = buffer ? `${buffer} ${clause}` : clause;
      }
    }
    if (buffer) {
      // If a single clause is still huge, split by words
      if (buffer.length > MAX_CHUNK_CHARS) {
        const words = buffer.split(" ");
        let wordBuf = "";
        for (const w of words) {
          if (wordBuf && wordBuf.length + 1 + w.length > MAX_CHUNK_CHARS) {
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
  // Urdu/Arabic words tend to pack slightly more syllables per character than English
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
  const cleanRaw = rawText.replace(/\r\n/g, "\n").trim();
  const docLang =
    primaryLanguageHint && primaryLanguageHint !== "mixed"
      ? primaryLanguageHint
      : detectLanguage(cleanRaw);

  const rawParagraphs = cleanRaw
    .split(/\n{2,}/)
    .flatMap((block) => {
      // Keep single line breaks if lines look like headings/poems or distinct short lines
      const lines = block
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean);
      if (lines.length <= 1) return lines;
      // If lines are consistently short (< 70 chars), treat each line as its own paragraph/verse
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
      const sLang = resolveMonolingual(sStr, pLang === "mixed" ? docLang : pLang);
      const sDir: "rtl" | "ltr" = sLang === "en" ? "ltr" : "rtl";

      // Normalize spaces so charStart/charEnd align 1:1 with SpeechSynthesisUtterance.text
      const rawTokens = sStr.split(/\s+/).filter(Boolean);
      const normalizedText = rawTokens.join(" ");

      const words: WordToken[] = [];
      let cursor = 0;
      let totalWeight = 0;

      rawTokens.forEach((tok, wIdx) => {
        const charStart = cursor;
        const charEnd = charStart + tok.length;
        cursor = charEnd + 1; // +1 for single space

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

      // Average conversational reading speed ~13.5 weight units per second at 1.0x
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
  lang: MonolingualCode
): string {
  const base = rawText
    .normalize("NFKC")
    .replace(/\u200C/g, " ")
    .replace(/[\u200B\u200D\u200E\u200F\u202A-\u202E\uFEFF\u0640]/g, "");

  if (lang === "ar") {
    return normalizeArabicForTts(base);
  }
  if (lang === "ur") {
    return base
      .replace(/\uFDFA/g, "صلی اللہ علیہ وسلم")
      .replace(/\u0612/g, "رحمہ اللہ")
      .replace(/\u0613/g, "رضی اللہ عنہ")
      .replace(/\u0610/g, "علیہ السلام")
      // Standardize legacy Arabic codepoints inside Urdu runs so Android ur-PK speaks cleanly
      .replace(/\u064A/g, "\u06CC")
      .replace(/\u0643/g, "\u06A9")
      .replace(/\s+/g, " ")
      .trim();
  }
  return base.replace(/\s+/g, " ").trim();
}

function classifyWordScriptForTts(
  word: WordToken,
  sentenceLang?: MonolingualCode
): "en" | "ur" | "ar" | "neutral" {
  const txt = word.text;
  const latinCount = (txt.match(LATIN_RE) || []).length;
  const arabicScriptCount = (txt.match(ARABIC_SCRIPT_RE) || []).length;

  if (latinCount > 0 && arabicScriptCount === 0) {
    return "en";
  }
  if (latinCount > 0 && arabicScriptCount > 0) {
    return word.isLatin ? "en" : "ur";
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
    const hasPureArabicMarker = new RegExp(PURE_ARABIC_MARKER_RE.source).test(txt);
    const isArabicVocab = new RegExp(ARABIC_COMMON_WORDS_RE.source).test(
      ` ${arForm} `
    );
    if (
      txt.includes("\uFDFA") ||
      isArabicVocab ||
      (sentenceLang === "ar" &&
        (diacriticCount >= 1 ||
          hasPureArabicMarker ||
          new RegExp(ARABIC_SPECIFIC_RE.source).test(txt))) ||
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
  sentenceLang: MonolingualCode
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

  // Bridge single neutral words between Arabic tokens or digits between English tokens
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

  // Promote validated Arabic spans; demote isolated weak Arabic-looking tokens inside Urdu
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
      while (end < words.length && rawTags[end] === "ar" && !forcedScripts[end]) {
        end++;
      }
      const spanLen = end - idx;
      const spanText = words
        .slice(idx, end)
        .map((w) => w.text)
        .join(" ");
      const harakatCount = (spanText.match(/[\u064B-\u0652]/g) || []).length;
      const hasHonorific = spanText.includes("\uFDFA");
      const isTrueArabicSpan =
        sentenceLang === "ar" ||
        spanLen >= 3 ||
        (spanLen >= 2 && harakatCount >= 2) ||
        (spanLen === 1 && (harakatCount >= 3 || hasHonorific));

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

    // Neutral token (punctuation, numbers, or shared Arabic/Urdu root)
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
      segLang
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

/**
 * Pre-processes parsed sentences before sending to the TTS engine:
 * tags each Arabic, Urdu, and English word separately and builds contiguous
 * script-tagged segments so mixed-script lines render accurate phonemes/talaffuz.
 */
export function preprocessSentencesForTts(
  sentences: SentenceChunk[]
): SentenceChunk[] {
  return sentences.map((sentence) => {
    const { taggedWords, segments } = buildTaggedTtsWordsAndSegments(
      sentence.words,
      sentence.language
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
  startWordIndex: number
): TtsScriptSegment[] {
  const learnedRuleMap = getLearnedWordRuleMap();
  const baseSegments =
    sentence.ttsSegments && sentence.ttsSegments.length > 0
      ? sentence.ttsSegments
      : buildTaggedTtsWordsAndSegments(sentence.words, sentence.language)
          .segments;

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
        seg.language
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

/**
 * Builds Android/Browser-TTS-friendly segments starting at `startWordIndex`.
 * - Avoids switching TTS engine mid-sentence for tiny 1–2 word inline English words/years
 *   so Google/Android TTS doesn't clip or drop surrounding Urdu/Arabic words.
 * - Records exact character bounds for each word inside the spoken string so onRangeStart
 *   highlights every word accurately without weight drift.
 */
export function buildDeviceTtsSegments(
  sentence: SentenceChunk,
  startWordIndex: number,
  options: { hasArabicVoice?: boolean } = {}
): DeviceTtsSegment[] {
  const learnedRuleMap = getLearnedWordRuleMap();
  const baseSegments = sliceTtsSegmentsFromWord(sentence, startWordIndex);
  if (baseSegments.length === 0) return [];

  // Coalesce micro-islands so on-device TTS doesn't chop/drop words switching engines rapidly
  const mergedRanges: Array<{
    language: MonolingualCode;
    startWordIndex: number;
    endWordIndex: number;
  }> = [];

  for (const seg of baseSegments) {
    let lang = seg.language;
    const wordCount = seg.endWordIndex - seg.startWordIndex + 1;

    if (lang === "ar" && options.hasArabicVoice === false && sentence.language === "ur") {
      lang = "ur";
    }

    const prev = mergedRanges[mergedRanges.length - 1];
    // Merge short 1–2 word inline English names/dates into surrounding Urdu/Arabic run
    if (
      prev &&
      (prev.language === "ur" || prev.language === "ar") &&
      lang === "en" &&
      wordCount <= 2
    ) {
      prev.endWordIndex = seg.endWordIndex;
      continue;
    }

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

  // Also absorb a leading 1–2 word English island if immediately followed by Urdu/Arabic
  if (
    mergedRanges.length >= 2 &&
    mergedRanges[0].language === "en" &&
    mergedRanges[0].endWordIndex - mergedRanges[0].startWordIndex + 1 <= 2 &&
    (mergedRanges[1].language === "ur" || mergedRanges[1].language === "ar")
  ) {
    mergedRanges[1].startWordIndex = mergedRanges[0].startWordIndex;
    mergedRanges.shift();
  }

  // Final pass to merge adjacent identical languages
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
      // Clean word individually so character offsets in the joined text stay exact
      const cleaned = normalizeSegmentTextForLanguage(rawSpoken, range.language);
      if (!cleaned) continue;
      if (spokenParts.length > 0) {
        cursor += 1; // single space separator
      }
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
        text: joined,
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
      return "Mixed · Auto";
  }
}

/**
 * Summarizes detected scripts in a book sample cleanly without forcing mixed or
 * multilingual books into an inaccurate single-language category.
 */
export function detectBookScriptSummary(
  text: string,
  fallback?: LanguageCode
): string {
  const trimmed = (text || "").normalize("NFKC").trim();
  if (!trimmed) {
    return fallback ? formatLanguageLabel(fallback) : "Auto-Detect";
  }

  const urduCheckText = normalizeToUrduCheckForm(trimmed);
  const arabicCheckText = normalizeToArabicCheckForm(trimmed);

  const strictUrduHits = trimmed.match(STRICT_URDU_RE)?.length || 0;
  const urduWordHits = urduCheckText.match(URDU_FUNCTION_WORDS_RE)?.length || 0;
  const pureArabicMarkers = trimmed.match(PURE_ARABIC_MARKER_RE)?.length || 0;
  const harakatCount = (trimmed.match(/[\u064B-\u0652\u0670]/g) || []).length;
  const arabicWordHits = arabicCheckText.match(ARABIC_COMMON_WORDS_RE)?.length || 0;
  const arabicScriptCount = trimmed.match(ARABIC_SCRIPT_RE)?.length || 0;
  const latinCount = trimmed.match(LATIN_RE)?.length || 0;
  const otherLettersCount =
    trimmed
      .replace(ARABIC_SCRIPT_RE, "")
      .replace(LATIN_RE, "")
      .match(/\p{L}/gu)?.length || 0;

  const detected: string[] = [];
  const hasUrdu = strictUrduHits > 0 || urduWordHits > 0;
  const hasArabic =
    (arabicWordHits >= 2 && (pureArabicMarkers >= 1 || harakatCount >= 3 || !hasUrdu)) ||
    (!hasUrdu && (pureArabicMarkers >= 2 || harakatCount >= 4 || arabicScriptCount > 8));

  if (hasUrdu) detected.push("Urdu");
  if (hasArabic) detected.push("Arabic");
  if (latinCount >= 12) detected.push("English");
  if (otherLettersCount >= 8) detected.push("Other");

  if (detected.length === 0) {
    return fallback ? formatLanguageLabel(fallback) : "Auto-Detect";
  }
  if (detected.length === 1) {
    return `Auto · ${detected[0]}`;
  }
  if (detected.length === 2) {
    return `Mixed · ${detected[0]} + ${detected[1]}`;
  }
  return "Multilingual · Auto";
}
