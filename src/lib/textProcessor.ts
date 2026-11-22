import type {
  LanguageCode,
  MonolingualCode,
  ParagraphBlock,
  ParsedDocument,
  SentenceChunk,
  WordToken,
} from "../types/book";

const URDU_SPECIFIC_RE =
  /[\u0679\u0688\u0691\u06BA\u06D2\u06C1\u06BE\u06AF\u0686\u067E\u0698\u06A9\u06CC\u06D4\u06C3\u06C2\u06D3]/g;
const ARABIC_SPECIFIC_RE = /[\u0629\u0649\u064A\u0643\u064B-\u0652]/g;
const ARABIC_SCRIPT_RE = /[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/g;
const LATIN_RE = /[A-Za-z]/g;
const SPEAKABLE_RE = /[\p{L}\p{N}]/u;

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

  const urduHits = trimmed.match(URDU_SPECIFIC_RE)?.length || 0;
  const arabicHits = trimmed.match(ARABIC_SPECIFIC_RE)?.length || 0;

  const rtlRatio = arabicScriptMatches / totalAlpha;
  const latinRatio = latinMatches / totalAlpha;

  if (rtlRatio > 0.25 && latinRatio > 0.25) {
    return "mixed";
  }

  if (rtlRatio >= 0.5) {
    if (urduHits > 0 && urduHits >= arabicHits * 0.5) {
      return "ur";
    }
    if (arabicHits > 0 && urduHits === 0) {
      return "ar";
    }
    if (hint === "ur" || hint === "ar") return hint;
    return urduHits > 0 ? "ur" : "ar";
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
    if (arabicCount >= latinCount * 0.5) {
      const urduHits = text.match(URDU_SPECIFIC_RE)?.length || 0;
      if (urduHits > 0 || docHint === "ur") return "ur";
      return "ar";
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
  const rawParts = normalized
    .split(/(?<=[.!?۔؟؛])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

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

export function formatLanguageLabel(lang: LanguageCode): string {
  switch (lang) {
    case "ur":
      return "Urdu";
    case "ar":
      return "Arabic";
    case "en":
      return "English";
    case "mixed":
      return "Multilingual";
  }
}
