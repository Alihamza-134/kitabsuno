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
const ARABIC_SPECIFIC_RE =
  /[\u0629\u0649\u064A\u0643\u0647\u0623\u0625\u0624\u064B-\u0652\u0670]/g;
const ARABIC_SCRIPT_RE = /[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/g;
const LATIN_RE = /[A-Za-z]/g;
const SPEAKABLE_RE = /[\p{L}\p{N}]/u;

const URDU_FUNCTION_WORDS_RE =
  /(?:^|[\s،۔؟!()«»"':])(کے|کی|کا|کو|سے|میں|پر|نے|اور|یہ|وہ|ہے|ہیں|تھا|تھی|تھے|ہو|گا|گی|گے|کر|کہ|نہیں|بھی|تک|جب|اب|جو|جس|جن|ہوتا|ہوتی|ہوتے|رہا|رہی|رہے|گیا|گئی|گئے|والا|والے|والی|لیے|دیا|سکتے|کرتی|کرتا|از|ڈاکٹر|سیکرٹری|لیکن|کیونکہ|تاکہ|اگر|مگر|اپنے|اپنی|اپنا)(?=$|[\s،۔؟!()«»"':])/g;

const ARABIC_COMMON_WORDS_RE =
  /(?:^|[\s،۔؟!()«»"':])(بسم|اللہ|الله|للہ|لله|الرحمن|الرحيم|الرحیم|الحمد|رب|الذي|الذی|التي|التی|أشهد|أشہد|اشہد|محمدا|عبدہ|عبده|رسولہ|رسوله|وصفیہ|وخلیلہ|علیہ|عليه|وسلم|صلى|تعالى|رضي|رحمه|وحدہ|وحده|لاشریک|لاشريك|الصالحات|العالمين|العالمین|إنما|الأعمال|بالنيات|سبحان|السلام|عليكم|علیکم|وبركاته|أعوذ|بالله|الشيطان|الرجيم|الرجیم|صدق|العظيم|العظیم|بنعمته|تتم|أدى|الرسالة|وبلغ|الأمانة|ونصح|الأمة|فصلى|تسليما|كثيرا|کثیرا|الہ|إله)(?=$|[\s،۔؟!()«»"':])/g;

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
  const trimmed = text.trim();
  if (!trimmed) return hint || "en";

  const arabicScriptMatches = trimmed.match(ARABIC_SCRIPT_RE)?.length || 0;
  const latinMatches = trimmed.match(LATIN_RE)?.length || 0;
  const totalAlpha = arabicScriptMatches + latinMatches;

  if (totalAlpha === 0) return hint || "en";

  const strictUrduHits = trimmed.match(STRICT_URDU_RE)?.length || 0;
  const urduGlyphHits = trimmed.match(URDU_GLYPH_RE)?.length || 0;
  const arabicHits = trimmed.match(ARABIC_SPECIFIC_RE)?.length || 0;
  const urduWordHits = trimmed.match(URDU_FUNCTION_WORDS_RE)?.length || 0;
  const arabicWordHits = trimmed.match(ARABIC_COMMON_WORDS_RE)?.length || 0;

  const rtlRatio = arabicScriptMatches / totalAlpha;
  const latinRatio = latinMatches / totalAlpha;

  if (rtlRatio > 0.16 && latinRatio > 0.16) {
    return "mixed";
  }

  if (rtlRatio >= 0.5) {
    const hasDistinctUrdu = strictUrduHits >= 2 || urduWordHits >= 2;
    const hasDistinctArabic = arabicHits >= 2 && arabicWordHits >= 2;

    // Mixed Urdu + Arabic books (e.g. Urdu commentary with Arabic verses/Hadith)
    if (hasDistinctUrdu && hasDistinctArabic) {
      return "mixed";
    }

    // Strictly-Urdu letters (ٹ ڈ ڑ ں ے ھ گ چ پ ژ) or Urdu grammar words clearly mark Urdu
    if (strictUrduHits > 0 || urduWordHits > 0) {
      if (strictUrduHits === 0 && arabicHits + arabicWordHits > urduWordHits * 2) {
        return "ar";
      }
      return "ur";
    }

    // Pure Arabic even when typed with Urdu glyphs (ہ ی ک)
    if (arabicHits > 0 || arabicWordHits > 0) {
      return "ar";
    }

    if (urduGlyphHits > 0) {
      if (hint === "ar") return "ar";
      return "ur";
    }

    if (hint === "ur" || hint === "ar") return hint;
    return "ar";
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
      const urduWordHits = text.match(URDU_FUNCTION_WORDS_RE)?.length || 0;
      if (strictUrduHits > 0 || urduWordHits > 0) return "ur";
      const arabicHits = text.match(ARABIC_SPECIFIC_RE)?.length || 0;
      const arabicWordHits = text.match(ARABIC_COMMON_WORDS_RE)?.length || 0;
      if (arabicHits > 0 || arabicWordHits > 0 || docHint === "ar") return "ar";
      return docHint === "ur" ? "ur" : "ar";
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
  const normalized = paragraphText.replace(/\s+/g, " ").trim();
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

function normalizeSegmentTextForLanguage(
  rawText: string,
  lang: MonolingualCode
): string {
  if (lang === "ar") {
    return normalizeArabicForTts(rawText);
  }
  if (lang === "ur") {
    return rawText
      .replace(/\uFDFA/g, "صلی اللہ علیہ وسلم")
      .replace(/\u0612/g, "رحمہ اللہ")
      .replace(/\u0613/g, "رضی اللہ عنہ")
      .replace(/\u0610/g, "علیہ السلام")
      .replace(/\s+/g, " ")
      .trim();
  }
  return rawText.replace(/\s+/g, " ").trim();
}

function classifyWordScriptForTts(
  word: WordToken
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
    if (
      new RegExp(STRICT_URDU_RE.source).test(txt) ||
      new RegExp(URDU_FUNCTION_WORDS_RE.source).test(` ${txt} `)
    ) {
      return "ur";
    }
    const diacriticCount = (txt.match(/[\u064B-\u0652\u0670]/g) || []).length;
    if (
      diacriticCount >= 2 ||
      new RegExp(ARABIC_SPECIFIC_RE.source).test(txt) ||
      new RegExp(ARABIC_COMMON_WORDS_RE.source).test(` ${txt} `) ||
      txt.includes("\uFDFA")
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

  const rawTags = words.map((w, idx) => forcedScripts[idx] || classifyWordScriptForTts(w));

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
  const trimmed = (text || "").trim();
  if (!trimmed) {
    return fallback ? formatLanguageLabel(fallback) : "Auto-Detect";
  }

  const strictUrduHits = trimmed.match(STRICT_URDU_RE)?.length || 0;
  const urduWordHits = trimmed.match(URDU_FUNCTION_WORDS_RE)?.length || 0;
  const arabicHits = trimmed.match(ARABIC_SPECIFIC_RE)?.length || 0;
  const arabicWordHits = trimmed.match(ARABIC_COMMON_WORDS_RE)?.length || 0;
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
    arabicHits >= 2 ||
    arabicWordHits >= 2 ||
    (arabicScriptCount > 8 && !hasUrdu);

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
