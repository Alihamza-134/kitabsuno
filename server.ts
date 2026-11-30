import "dotenv/config";
import express from "express";
import fs from "fs";
import http from "http";
import path from "path";
import { fileURLToPath } from "url";
import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";
import { MsEdgeTTS, OUTPUT_FORMAT } from "msedge-tts";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === "production";

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw Object.assign(
      new Error("GEMINI_API_KEY is not configured in Settings > Secrets."),
      { statusCode: 500, code: "MISSING_API_KEY" }
    );
  }
  return new GoogleGenAI({
    apiKey,
    apiVersion: "v1beta",
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });
}

function normalizeGeminiError(err: unknown): {
  status: number;
  code: string;
  message: string;
} {
  const raw = err as {
    status?: number;
    statusCode?: number;
    code?: string;
    message?: string;
  };
  const msg = raw?.message || "Unexpected Gemini API error";
  const status = raw?.statusCode || raw?.status || 500;

  if (
    status === 429 ||
    msg.includes("RESOURCE_EXHAUSTED") ||
    msg.includes("429")
  ) {
    return {
      status: 429,
      code: "RESOURCE_EXHAUSTED",
      message:
        "Rate limit or quota reached on the Gemini API. Slowing down automatically — please wait a moment.",
    };
  }
  if (
    status === 403 ||
    status === 401 ||
    msg.includes("PERMISSION_DENIED") ||
    msg.includes("API_KEY_INVALID")
  ) {
    return {
      status: 403,
      code: "API_KEY_ERROR",
      message:
        "Gemini API key was rejected. Please verify GEMINI_API_KEY in Settings > Secrets.",
    };
  }
  if (raw?.code === "MISSING_API_KEY") {
    return {
      status: 500,
      code: "MISSING_API_KEY",
      message:
        "GEMINI_API_KEY is not set. Add it in Settings > Secrets to enable OCR and Studio AI Voice.",
    };
  }
  return {
    status: status >= 400 && status < 600 ? status : 500,
    code: raw?.code || "GEMINI_ERROR",
    message: msg,
  };
}

async function withRetry<T>(
  fn: () => Promise<T>,
  maxAttempts = 3
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      const normalized = normalizeGeminiError(err);
      const retryable =
        normalized.status === 429 || normalized.status >= 500;
      if (!retryable || attempt === maxAttempts) {
        throw err;
      }
      const delayMs = 600 * Math.pow(2, attempt - 1);
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  throw lastError;
}

const OCR_SYSTEM_INSTRUCTION = [
  "You are a high-speed, precision multilingual book OCR engine for Urdu (Nastaliq and Naskh), Arabic, and English.",
  "Transcribe EVERY readable line of the main page content in exact natural reading order from top to bottom, preserving clean paragraph breaks.",
  "Rules:",
  "1. Urdu: preserve authentic Urdu characters (ٹ ڈ ڑ ں ے ہ ھ گ چ پ ژ ک ی ۔ ، ؟) for Urdu text, including faint Nastaliq nuqtas/dots and inline English words (e.g., Download, Upload, PDF) in their exact place.",
  "2. Arabic: whenever a paragraph, heading, header banner, Quranic verse, Hadith, salawat, or dua is in Arabic (even inside an Urdu book), write it using authentic Arabic Unicode letters (ه ي ك ة ى — NOT Urdu ہ ی ک ے) and preserve all visible Arabic diacritics (َ ِ ُ ً ٍ ٌ ْ ّ). Tag Arabic paragraphs with language 'ar'.",
  "3. English: join hyphenated line-breaks cleanly.",
  "4. Reading order: RTL for Urdu/Arabic, LTR for English. Join wrapped lines within a paragraph with a single space.",
  "5. Ignore patterned background textures, faint diagonal/center watermarks (e.g., ISLAMIC, library stamps), decorative borders, isolated running page numbers, and repeated website URL/email stamps (e.g., www.KitaboSunnat.com) unless no other readable body text exists on the page.",
  "6. Handle white or colored text inside dark/colored banners and badges just as carefully as dark ink on light paper; never stop after a top banner — transcribe the complete page body.",
  "7. Never summarize, translate, or invent words or random Latin letters for illegible Urdu calligraphy.",
  "8. If the page or image is blank, decorative only, or contains no readable text, return an empty paragraphs array ([]) and do not guess or invent text.",
].join("\n");

function getOcrModelConfig(speedMode: "fast" | "accurate" = "fast") {
  if (speedMode === "accurate") {
    return {
      model: "gemini-4-hydrogen",
      fallbackModel: "gemini-3.1-flash-lite",
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
    };
  }
  return {
    model: "gemini-4-hydrogen",
    fallbackModel: "gemini-3.1-flash-lite",
    thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
  };
}

interface OcrParagraph {
  text: string;
  language: "ur" | "ar" | "en" | "mixed";
}

interface OcrPayload {
  paragraphs: OcrParagraph[];
  detectedPrimaryLanguage: "ur" | "ar" | "en" | "mixed";
  notes?: string;
}

const ttsAudioCache = new Map<
  string,
  { audioBase64: string; mimeType: string; provider: string }
>();

function setTtsCache(
  key: string,
  val: { audioBase64: string; mimeType: string; provider: string }
) {
  if (ttsAudioCache.size >= 150) {
    const oldest = ttsAudioCache.keys().next().value;
    if (oldest) ttsAudioCache.delete(oldest);
  }
  ttsAudioCache.set(key, val);
}

let geminiTtsCooldownUntil = 0;

function parseGeminiRetryDelayMs(err: unknown): number {
  const msg = err instanceof Error ? err.message : String(err);
  const match = msg.match(/"retryDelay"\s*:\s*"(\d+)s"/i);
  if (match) {
    const sec = Number(match[1]);
    if (Number.isFinite(sec) && sec > 0) {
      return Math.min(sec * 1000, 6 * 60 * 60 * 1000);
    }
  }
  return 30 * 60 * 1000;
}

function isQuotaOrRateLimitError(err: unknown): boolean {
  const normalized = normalizeGeminiError(err);
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    normalized.status === 429 ||
    normalized.code === "RESOURCE_EXHAUSTED" ||
    msg.includes("quota") ||
    msg.includes("resource_exhausted") ||
    msg.includes("429")
  );
}

const DEEP_MALE_VOICES = new Set([
  "Charon",
  "Fenrir",
  "Orus",
  "Alnilam",
  "Gacrux",
  "Iapetus",
  "Umbriel",
  "Algieba",
  "Algenib",
  "Rasalgethi",
  "Schedar",
  "Puck",
  "Enceladus",
]);

const STRICT_URDU_RE =
  /[\u0679\u0688\u0691\u06BA\u06D2\u06BE\u06AF\u0686\u067E\u0698\u06D3]/;
const PURE_ARABIC_MARKER_RE =
  /[\u0629\u0649\u0623\u0625\u0624\u064B\u064C\u064D\u0670]/g;
const ARABIC_DIACRITIC_RE = /[\u064B-\u0652\u0670]/g;
const URDU_WORD_RE =
  /(?:^|[\s،۔؟!()«»"':])(کے|کی|کا|کو|سے|میں|پر|نے|اور|یہ|وہ|ہے|ہیں|تھا|تھی|تھے|ہو|ہوا|ہوئی|ہوئے|گا|گی|گے|کر|کرتا|کرتی|کرتے|کرنا|کرنے|کیا|کیے|کہ|نہیں|بھی|تک|جب|اب|جو|جس|جن|ہوتا|ہوتی|ہوتے|رہا|رہی|رہے|گیا|گئی|گئے|والا|والے|والی|لیے|لئے|دیا|دے|لیا|سکتے|سکتا|سکتی|چاہیے|چاہئے|چکا|چکی|چکے|از|ڈاکٹر|سیکرٹری|لیکن|کیونکہ|تاکہ|اگر|مگر|اپنے|اپنی|اپنا|ہمارے|ہماری|ہمارا|انھوں|انہوں|اس|ان|بہت|زیادہ|کچھ|کوئی|کسی|سب|پاس|ساتھ|دوران|بارے|مطابق|ذریعے|علاوہ|بغیر|پھر|کیوں|کیسے|کہاں|کون|گزار|بنا|بنی|بنے)(?=$|[\s،۔؟!()«»"':])/g;
const ARABIC_WORD_RE =
  /(?:^|[\s،۔؟!()«»"':])(بسم|اللہ|الله|للہ|لله|الرحمن|الرحيم|الرحیم|الحمد|رب|الذي|الذی|التي|التی|الذين|الذین|أشهد|أشہد|اشہد|محمدا|عبدہ|عبده|رسولہ|رسوله|رسول|نبي|نبی|النبي|النبی|وصفیہ|وخلیلہ|علیہ|عليه|عليهم|عليها|وسلم|صلى|تعالى|سبحانه|عز|وجل|تبارك|اللهم|آمين|آمیں|رضي|رحمه|وحدہ|وحده|لاشریک|لاشريك|الصالحات|العالمين|العالمین|إنما|الأعمال|بالنيات|سبحان|السلام|عليكم|علیکم|وبركاته|أعوذ|بالله|الشيطان|الرجيم|الرجیم|صدق|العظيم|العظیم|بنعمته|تتم|أدى|الرسالة|وبلغ|الأمانة|ونصح|الأمة|فصلى|تسليما|كثيرا|کثیرا|الہ|إله|في|من|عن|إلى|على|أن|إن|هذا|هذه|ذلك|تلك|كان|كانت|قال|قالت|يقول|حدثنا|أخبرنا|عنه|عنها|عنهم|أجمعين|يا|أيها|آمنوا|وهو|وهي|لهم|منهم|فيها|منها|بين|عند|مع|بعد|قبل|تحت|فوق|إذ|إذا|ثم|أو|بل|لكن|حتى|سوى|لدى|متى|بلى|أولى|أخرى|نحن|أنتم|ليس|ليست|ما|لا|لم|لن|قد)(?=$|[\s،۔؟!()«»"':])/g;

function normalizeToUrduCheckForm(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/\u200C/g, " ")
    .replace(/[\u200B\u200D\u200E\u200F\u202A-\u202E\uFEFF\u0640]/g, "")
    .replace(/[\u064B-\u065F\u0670]/g, "")
    .replace(/\u064A/g, "\u06CC")
    .replace(/\u0649/g, "\u06CC")
    .replace(/\u0643/g, "\u06A9")
    .replace(/\u0647/g, "\u06C1")
    .replace(/\u0629/g, "\u06C3");
}

function normalizeToArabicCheckForm(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/\u200C/g, " ")
    .replace(/[\u200B\u200D\u200E\u200F\u202A-\u202E\uFEFF\u0640]/g, "")
    .replace(/[\u064B-\u065F\u0670]/g, "")
    .replace(/\u06A9/g, "\u0643")
    .replace(/[\u06C1\u06BE]/g, "\u0647")
    .replace(/\u06C3/g, "\u0629")
    .replace(/[\u06CC\u06D2]/g, "\u064A");
}

const ALIF_MAQSURA_WORDS = new Set([
  "على",
  "علی",
  "إلى",
  "إلی",
  "الی",
  "صلى",
  "صلی",
  "فصلى",
  "فصلی",
  "تعالى",
  "تعالی",
  "حتى",
  "حتی",
  "أدى",
  "أدی",
  "ادی",
  "سوى",
  "سوی",
  "لدى",
  "لدی",
  "متى",
  "متی",
  "بلى",
  "بلی",
  "أعلى",
  "أعلی",
  "أولى",
  "أولی",
  "أخرى",
  "أخری",
  "هدى",
  "ہدی",
  "عيسى",
  "عیسی",
  "موسى",
  "موسی",
  "مصطفى",
  "مصطفی",
]);

function normalizeArabicForTts(text: string): string {
  let out = text
    .normalize("NFKC")
    .replace(/\u200C/g, " ")
    .replace(/[\u200B\u200D\u200E\u200F\u202A-\u202E\uFEFF\u0640]/g, "")
    .replace(/\uFDFA/g, "صلى الله عليه وسلم")
    .replace(/\u0612/g, "رحمه الله")
    .replace(/\u0613/g, "رضي الله عنه")
    .replace(/\u0610/g, "عليه السلام")
    .replace(/\u06D4/g, ".")
    .replace(/\u06A9/g, "\u0643")
    .replace(/[\u06C1\u06BE]/g, "\u0647")
    .replace(/\u06C3/g, "\u0629")
    .replace(/[\u06CC\u06D2]/g, "\u064A");

  out = out.replace(/[\u0600-\u06FF]+/g, (word) => {
    const bare = word.replace(/[\u064B-\u0652\u0670]/g, "");
    if (ALIF_MAQSURA_WORDS.has(bare) && word.endsWith("\u064A")) {
      return word.slice(0, -1) + "\u0649";
    }
    return word;
  });

  return out.replace(/\s+/g, " ").trim();
}

function normalizeUrduForTts(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/\u200C/g, " ")
    .replace(/[\u200B\u200D\u200E\u200F\u202A-\u202E\uFEFF\u0640]/g, "")
    .replace(/\uFDFA/g, "صلی اللہ علیہ وسلم")
    .replace(/\u0612/g, "رحمہ اللہ")
    .replace(/\u0613/g, "رضی اللہ عنہ")
    .replace(/\u0610/g, "علیہ السلام")
    .replace(/\u064A/g, "\u06CC")
    .replace(/\u0643/g, "\u06A9")
    .replace(/\s+/g, " ")
    .trim();
}

function classifyArabicScriptRun(
  text: string,
  hint?: "ur" | "ar" | "en"
): "ur" | "ar" {
  const urForm = normalizeToUrduCheckForm(text);
  const arForm = normalizeToArabicCheckForm(text);
  const strictHits = (text.match(new RegExp(STRICT_URDU_RE.source, "g")) || [])
    .length;
  const urduWordHits = (urForm.match(URDU_WORD_RE) || []).length;
  const pureArabicMarkers = (text.match(PURE_ARABIC_MARKER_RE) || []).length;
  const harakatCount = (text.match(ARABIC_DIACRITIC_RE) || []).length;
  const legacyArabicHits = (text.match(/[\u064A\u0643\u0647]/g) || []).length;
  const arabicWordHits = (arForm.match(ARABIC_WORD_RE) || []).length;

  const urduScore = strictHits * 3 + urduWordHits * 4;
  const denseHarakatBonus = harakatCount >= 4 ? Math.floor(harakatCount / 2) : 0;
  const arabicScore =
    arabicWordHits * 4 +
    pureArabicMarkers * 2 +
    denseHarakatBonus +
    legacyArabicHits * 0.35;

  if (urduScore > 0 && urduScore >= arabicScore) return "ur";
  if (
    arabicScore > urduScore &&
    (arabicWordHits > 0 || pureArabicMarkers > 0 || denseHarakatBonus > 0)
  ) {
    return "ar";
  }
  if (strictHits > 0 || urduWordHits > 0) return "ur";
  if (hint === "ar") return "ar";
  if (hint === "ur") return "ur";
  return /[\u06C1\u06CC\u06A9]/.test(text) ? "ur" : "ar";
}

function splitArabicScriptIntoUrArSubsegments(
  text: string,
  hint?: "ur" | "ar" | "en"
): Array<{ lang: "ur" | "ar"; text: string }> {
  // Split at clause boundaries (: ، ؛ quotes parentheses) first so Arabic quotes inside Urdu get ar-SA
  const clauses = text
    .split(/(?<=[،؛:()«»"'])\s+/)
    .map((c) => c.trim())
    .filter(Boolean);

  const rawSegments: Array<{ lang: "ur" | "ar"; text: string }> = [];

  for (const clause of clauses) {
    const clauseLang = classifyArabicScriptRun(clause, hint);
    // Check if an Urdu clause embeds a multi-word Arabic-diacritic/Arabic-letter quote inline
    if (clauseLang === "ur") {
      const tokens = clause.split(/\s+/).filter(Boolean);
      const tokenLangs: Array<"ur" | "ar" | "neutral"> = tokens.map((tok) => {
        const urTok = normalizeToUrduCheckForm(tok);
        const arTok = normalizeToArabicCheckForm(tok);
        if (
          STRICT_URDU_RE.test(tok) ||
          new RegExp(URDU_WORD_RE.source).test(` ${urTok} `)
        ) {
          return "ur";
        }
        const diacriticCount = (tok.match(ARABIC_DIACRITIC_RE) || []).length;
        const hasPureArabic = new RegExp(PURE_ARABIC_MARKER_RE.source).test(tok);
        if (
          new RegExp(ARABIC_WORD_RE.source).test(` ${arTok} `) ||
          (diacriticCount >= 3 && hasPureArabic)
        ) {
          return "ar";
        }
        return "neutral";
      });

      // Bridge single neutral words (e.g. رب, في, من) surrounded by Arabic tokens
      for (let k = 1; k < tokenLangs.length - 1; k++) {
        if (
          tokenLangs[k] === "neutral" &&
          tokenLangs[k - 1] === "ar" &&
          tokenLangs[k + 1] === "ar"
        ) {
          tokenLangs[k] = "ar";
        }
      }

      // Split inline Arabic when it's a real Arabic phrase (>= 3 words, >= 2 words with harakat, or single word with >= 3 harakat)
      let i = 0;
      while (i < tokens.length) {
        if (tokenLangs[i] === "ar") {
          let j = i + 1;
          while (j < tokens.length && tokenLangs[j] === "ar") j++;
          const spanLen = j - i;
          const spanText = tokens.slice(i, j).join(" ");
          const spanDiacritics = (spanText.match(/[\u064B-\u0652]/g) || []).length;
          if (
            spanLen >= 3 ||
            (spanLen >= 2 && spanDiacritics >= 2) ||
            (spanLen === 1 && spanDiacritics >= 3)
          ) {
            rawSegments.push({
              lang: "ar",
              text: spanText,
            });
            i = j;
            continue;
          }
        }
        let j = i + 1;
        while (j < tokens.length && tokenLangs[j] !== "ar") j++;
        const piece = tokens.slice(i, j).join(" ");
        rawSegments.push({ lang: "ur", text: piece });
        i = j;
      }
    } else {
      rawSegments.push({ lang: clauseLang, text: clause });
    }
  }

  return rawSegments;
}

interface TtsSegment {
  lang: "ur" | "ar" | "en";
  text: string;
}

function segmentTextByLanguage(
  text: string,
  hint?: "ur" | "ar" | "en"
): TtsSegment[] {
  const expanded = text
    .replace(/\uFDFA/g, " صلى الله عليه وسلم ")
    .replace(/\s+/g, " ")
    .trim();
  if (!expanded) return [];

  // Split into Latin/English runs vs Arabic-script runs (keeping numbers/punctuation with neighbors)
  const rawChunks = expanded
    .split(/([A-Za-z][A-Za-z0-9''\-.,!?;:()/ ]*[A-Za-z0-9]|[A-Za-z]+)/g)
    .map((s) => s.trim())
    .filter(Boolean);

  const segments: TtsSegment[] = [];
  for (const chunk of rawChunks) {
    const hasArabicScript = /[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/.test(
      chunk
    );
    const hasLatin = /[A-Za-z]/.test(chunk);

    if (hasLatin && !hasArabicScript) {
      segments.push({ lang: "en", text: chunk });
    } else if (hasArabicScript) {
      const subSegs = splitArabicScriptIntoUrArSubsegments(chunk, hint);
      segments.push(...subSegs);
    } else {
      // Punctuation / numbers only: attach to previous segment or use hint
      if (segments.length > 0) {
        segments[segments.length - 1].text += ` ${chunk}`;
      } else {
        segments.push({ lang: hint || "en", text: chunk });
      }
    }
  }

  // Merge adjacent segments of the same language & normalize text per language
  const merged: TtsSegment[] = [];
  for (const seg of segments) {
    const clean =
      seg.lang === "ar"
        ? normalizeArabicForTts(seg.text)
        : seg.lang === "ur"
          ? normalizeUrduForTts(seg.text)
          : seg.text.trim();
    if (!clean || !/[\p{L}\p{N}]/u.test(clean)) continue;
    const prev = merged[merged.length - 1];
    if (prev && prev.lang === seg.lang) {
      prev.text = `${prev.text} ${clean}`.trim();
    } else {
      merged.push({ lang: seg.lang, text: clean });
    }
  }

  return merged;
}

function detectTtsLangFromText(
  text: string,
  hint?: string
): "ur" | "ar" | "en" {
  const safeHint =
    hint === "ur" || hint === "ar" || hint === "en" ? hint : undefined;
  const hasArabicScript = /[\u0600-\u06FF]/.test(text);
  const hasLatin = /[A-Za-z]/.test(text);
  if (hasArabicScript) {
    return classifyArabicScriptRun(text, safeHint);
  }
  if (hasLatin) return "en";
  return safeHint || "en";
}

function escapeXmlForSsml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function pickNeuralVoice(lang: "ur" | "ar" | "en", geminiVoice: string): string {
  const isMale = DEEP_MALE_VOICES.has(geminiVoice);
  if (lang === "ur") {
    return isMale ? "ur-PK-AsadNeural" : "ur-PK-UzmaNeural";
  }
  if (lang === "ar") {
    return isMale ? "ar-SA-HamedNeural" : "ar-SA-ZariyahNeural";
  }
  return isMale ? "en-US-AndrewNeural" : "en-US-JennyNeural";
}

async function synthesizeNeuralSegmentBuffer(
  text: string,
  neuralVoice: string
): Promise<Buffer> {
  const tts = new MsEdgeTTS();
  await tts.setMetadata(
    neuralVoice,
    OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3
  );
  const { audioStream } = tts.toStream(escapeXmlForSsml(text));

  return await new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    const timer = setTimeout(() => {
      try {
        tts.close();
      } catch {
        // Ignore
      }
      reject(new Error("Neural TTS timed out."));
    }, 12000);

    audioStream.on("data", (chunk: Buffer) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });
    audioStream.on("error", (err: Error) => {
      clearTimeout(timer);
      try {
        tts.close();
      } catch {
        // Ignore
      }
      reject(err);
    });
    audioStream.on("close", () => {
      clearTimeout(timer);
      try {
        tts.close();
      } catch {
        // Ignore
      }
      const buf = Buffer.concat(chunks);
      if (buf.length === 0) {
        reject(new Error("Empty neural TTS audio."));
        return;
      }
      resolve(buf);
    });
  });
}

async function synthesizeWithNeuralTts(
  segments: TtsSegment[],
  chosenVoice: string
): Promise<{ audioBase64: string; mimeType: string; voicesUsed: string[] }> {
  const voicesUsed: string[] = [];
  const buffers = await Promise.all(
    segments.map(async (seg) => {
      const voice = pickNeuralVoice(seg.lang, chosenVoice);
      if (!voicesUsed.includes(voice)) voicesUsed.push(voice);
      return synthesizeNeuralSegmentBuffer(seg.text, voice);
    })
  );
  const combined = Buffer.concat(buffers);
  return {
    audioBase64: combined.toString("base64"),
    mimeType: "audio/mpeg",
    voicesUsed,
  };
}

function pickGoogleCloudVoice(
  lang: "ur" | "ar" | "en",
  geminiVoice: string
): { languageCode: string; name: string } {
  const isMale = DEEP_MALE_VOICES.has(geminiVoice);
  if (lang === "ur") {
    return {
      languageCode: "ur-IN",
      name: isMale ? "ur-IN-Wavenet-B" : "ur-IN-Wavenet-A",
    };
  }
  if (lang === "ar") {
    return {
      languageCode: "ar-XA",
      name: isMale ? "ar-XA-Wavenet-B" : "ar-XA-Wavenet-A",
    };
  }
  return {
    languageCode: "en-US",
    name: isMale ? "en-US-Neural2-J" : "en-US-Neural2-F",
  };
}

async function synthesizeWithGoogleCloudTts(
  text: string,
  lang: "ur" | "ar" | "en",
  chosenVoice: string
): Promise<{ audioBase64: string; mimeType: string; voiceUsed: string }> {
  const apiKey = process.env.GOOGLE_CLOUD_TTS_API_KEY;
  if (!apiKey) {
    throw new Error("GOOGLE_CLOUD_TTS_API_KEY is not configured.");
  }
  const voice = pickGoogleCloudVoice(lang, chosenVoice);
  const resp = await fetch(
    `https://texttospeech.googleapis.com/v1/text:synthesize?key=${encodeURIComponent(
      apiKey
    )}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        input: { text },
        voice: {
          languageCode: voice.languageCode,
          name: voice.name,
        },
        audioConfig: {
          audioEncoding: "MP3",
          speakingRate: 1.0,
        },
      }),
    }
  );
  const data = (await resp.json()) as {
    audioContent?: string;
    error?: { message?: string };
  };
  if (!resp.ok || !data.audioContent) {
    throw new Error(
      data?.error?.message || `Google Cloud TTS failed (${resp.status})`
    );
  }
  return {
    audioBase64: data.audioContent,
    mimeType: "audio/mpeg",
    voiceUsed: voice.name,
  };
}

async function synthesizeWithBuiltinFallbackTts(
  text: string,
  lang: "ur" | "ar" | "en"
): Promise<{ audioBase64: string; mimeType: string }> {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const chunks: string[] = [];
  let buf = "";
  for (const w of words) {
    if (buf && buf.length + 1 + w.length > 190) {
      chunks.push(buf);
      buf = w;
    } else {
      buf = buf ? `${buf} ${w}` : w;
    }
  }
  if (buf) chunks.push(buf);
  if (chunks.length === 0) chunks.push(text.slice(0, 190));

  const audioParts: Buffer[] = [];
  for (const part of chunks) {
    const url = `https://translate.google.com/translate_tts?ie=UTF-8&q=${encodeURIComponent(
      part
    )}&tl=${lang}&client=tw-ob`;
    const resp = await fetch(url, {
      headers: {
        "User-Agent": "Mozilla/5.0",
      },
    });
    if (!resp.ok) {
      throw new Error(`Built-in fallback TTS returned ${resp.status}`);
    }
    const bufPart = Buffer.from(await resp.arrayBuffer());
    if (bufPart.length > 0) audioParts.push(bufPart);
  }
  const combined = Buffer.concat(audioParts);
  if (combined.length === 0) {
    throw new Error("Empty built-in fallback audio.");
  }
  return {
    audioBase64: combined.toString("base64"),
    mimeType: "audio/mpeg",
  };
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: "25mb" }));

  // Allow Capacitor native Android WebView and standalone origins to call /api/*
  app.use("/api", (req, res, next) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    if (req.method === "OPTIONS") {
      res.status(204).end();
      return;
    }
    next();
  });

  // Serve PDF.js decoders (JBIG2/OpenJPEG WASM, CMaps, ICCs, standard fonts)
  const pdfjsRoot = path.resolve(__dirname, "node_modules/pdfjs-dist");
  for (const sub of ["wasm", "cmaps", "standard_fonts", "iccs"]) {
    const dirPath = path.join(pdfjsRoot, sub);
    if (fs.existsSync(dirPath)) {
      app.use(
        `/pdfjs/${sub}`,
        express.static(dirPath, {
          maxAge: "7d",
          setHeaders: (res, filePath) => {
            if (filePath.endsWith(".wasm")) {
              res.setHeader("Content-Type", "application/wasm");
            }
          },
        })
      );
    }
  }

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true, hasGeminiKey: Boolean(process.env.GEMINI_API_KEY) });
  });

  app.get("/api/tts/status", (_req, res) => {
    res.json({
      hasGeminiStudio: Boolean(process.env.GEMINI_API_KEY),
      hasGoogleCloudTts: Boolean(process.env.GOOGLE_CLOUD_TTS_API_KEY),
      hasBuiltinNeural: true,
    });
  });

  // Single-page priority OCR (used for photos, re-scans, and immediate current-page priority)
  app.post("/api/ocr", async (req, res) => {
    try {
      const { imageBase64, mimeType, pageHint, focusMode, speedMode } =
        req.body as {
          imageBase64?: string;
          mimeType?: string;
          pageHint?: string;
          focusMode?: "standard" | "nastaliq_strict";
          speedMode?: "fast" | "accurate";
        };

      if (!imageBase64 || typeof imageBase64 !== "string") {
        res.status(400).json({ error: "imageBase64 is required." });
        return;
      }

      const cleanBase64 = imageBase64.includes(",")
        ? imageBase64.split(",")[1]
        : imageBase64;
      if (Buffer.from(cleanBase64, "base64").length < 150) {
        res.json({
          paragraphs: [],
          detectedPrimaryLanguage: "mixed",
          notes: "Blank or tiny non-text image skipped.",
        });
        return;
      }
      const safeMime =
        mimeType && mimeType.startsWith("image/") ? mimeType : "image/jpeg";

      const ai = getGeminiClient();
      const effectiveMode =
        speedMode || (focusMode === "nastaliq_strict" ? "accurate" : "fast");
      const { model, fallbackModel, thinkingConfig } =
        getOcrModelConfig(effectiveMode);

      const promptText = `Transcribe only the text visibly printed in this image${pageHint ? ` (${pageHint})` : ""} into ordered paragraphs with language labels. If the page is blank or has no legible text, return an empty paragraphs array [].`;

      const runSingleOcr = (selectedModel: string) =>
        withRetry(() =>
          ai.models.generateContent({
            model: selectedModel,
            contents: {
              parts: [
                {
                  inlineData: {
                    mimeType: safeMime,
                    data: cleanBase64,
                  },
                },
                { text: promptText },
              ],
            },
            config: {
              systemInstruction: OCR_SYSTEM_INSTRUCTION,
              thinkingConfig,
              responseMimeType: "application/json",
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  detectedPrimaryLanguage: { type: Type.STRING },
                  paragraphs: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        text: { type: Type.STRING },
                        language: { type: Type.STRING },
                      },
                      required: ["text", "language"],
                    },
                  },
                  notes: { type: Type.STRING },
                },
                required: ["detectedPrimaryLanguage", "paragraphs"],
              },
            },
          })
        );

      let response;
      try {
        response = await runSingleOcr(model);
      } catch (primaryErr) {
        if (isQuotaOrRateLimitError(primaryErr) && fallbackModel !== model) {
          response = await runSingleOcr(fallbackModel);
        } else {
          throw primaryErr;
        }
      }

      const rawText = (response.text || "{}").trim();
      let parsed: OcrPayload;
      try {
        parsed = JSON.parse(rawText) as OcrPayload;
      } catch {
        parsed = {
          detectedPrimaryLanguage: "mixed",
          paragraphs: rawText
            ? [{ text: rawText, language: "mixed" }]
            : [],
        };
      }

      const paragraphs = Array.isArray(parsed.paragraphs)
        ? parsed.paragraphs
            .map((p) => ({
              text: String(p?.text || "").trim(),
              language: (["ur", "ar", "en", "mixed"].includes(p?.language)
                ? p.language
                : "mixed") as OcrParagraph["language"],
            }))
            .filter((p) => p.text.length > 0)
        : [];

      res.json({
        paragraphs,
        detectedPrimaryLanguage: parsed.detectedPrimaryLanguage || "mixed",
        notes: parsed.notes || "",
      });
    } catch (err) {
      const normalized = normalizeGeminiError(err);
      res.status(normalized.status).json({
        error: normalized.message,
        code: normalized.code,
      });
    }
  });

  // High-throughput multi-page batch OCR (transcribes 3-4 pages per API call)
  app.post("/api/ocr-batch", async (req, res) => {
    try {
      const { pages, speedMode } = req.body as {
        pages?: Array<{
          pageNumber: number;
          imageBase64: string;
          mimeType?: string;
        }>;
        speedMode?: "fast" | "accurate";
      };

      if (!Array.isArray(pages) || pages.length === 0) {
        res.status(400).json({ error: "pages array is required." });
        return;
      }

      const ai = getGeminiClient();
      const { model, fallbackModel, thinkingConfig } = getOcrModelConfig(
        speedMode || "fast"
      );

      const parts: Array<
        { text: string } | { inlineData: { mimeType: string; data: string } }
      > = [];

      const pageNums: number[] = [];
      const skippedBlankResults: Array<{
        pageNumber: number;
        detectedPrimaryLanguage: string;
        paragraphs: OcrParagraph[];
      }> = [];
      for (const p of pages.slice(0, 5)) {
        if (!p || typeof p.imageBase64 !== "string" || !p.imageBase64.trim()) {
          res.status(400).json({
            error: `imageBase64 is required for page ${p?.pageNumber ?? "unknown"}.`,
          });
          return;
        }
        const cleanBase64 = p.imageBase64.includes(",")
          ? p.imageBase64.split(",")[1]
          : p.imageBase64;
        if (Buffer.from(cleanBase64, "base64").length < 150) {
          skippedBlankResults.push({
            pageNumber: Number(p.pageNumber),
            detectedPrimaryLanguage: "mixed",
            paragraphs: [],
          });
          continue;
        }
        pageNums.push(p.pageNumber);
        const safeMime =
          p.mimeType && p.mimeType.startsWith("image/")
            ? p.mimeType
            : "image/jpeg";
        parts.push({ text: `--- PAGE ${p.pageNumber} ---` });
        parts.push({ inlineData: { mimeType: safeMime, data: cleanBase64 } });
      }

      if (pageNums.length === 0) {
        res.json({ results: skippedBlankResults });
        return;
      }

      parts.push({
        text: `Transcribe each page (${pageNums.join(", ")}) separately in order using only visibly printed text. If any page is blank or illegible, return paragraphs: [] for that pageNumber.`,
      });

      const runBatchOcr = (selectedModel: string) =>
        withRetry(() =>
          ai.models.generateContent({
            model: selectedModel,
            contents: { parts },
            config: {
              systemInstruction: OCR_SYSTEM_INSTRUCTION,
              thinkingConfig,
              responseMimeType: "application/json",
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  results: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        pageNumber: { type: Type.INTEGER },
                        detectedPrimaryLanguage: { type: Type.STRING },
                        paragraphs: {
                          type: Type.ARRAY,
                          items: {
                            type: Type.OBJECT,
                            properties: {
                              text: { type: Type.STRING },
                              language: { type: Type.STRING },
                            },
                            required: ["text", "language"],
                          },
                        },
                      },
                      required: [
                        "pageNumber",
                        "detectedPrimaryLanguage",
                        "paragraphs",
                      ],
                    },
                  },
                },
                required: ["results"],
              },
            },
          })
        );

      let response;
      try {
        response = await runBatchOcr(model);
      } catch (primaryErr) {
        if (isQuotaOrRateLimitError(primaryErr) && fallbackModel !== model) {
          response = await runBatchOcr(fallbackModel);
        } else {
          throw primaryErr;
        }
      }

      const rawText = (response.text || "{}").trim();
      let parsed: {
        results?: Array<{
          pageNumber: number;
          detectedPrimaryLanguage: string;
          paragraphs: OcrParagraph[];
        }>;
      } = {};
      try {
        parsed = JSON.parse(rawText);
      } catch {
        parsed = { results: [] };
      }

      const results = [
        ...skippedBlankResults,
        ...(Array.isArray(parsed.results)
          ? parsed.results.map((r) => ({
              pageNumber: Number(r.pageNumber),
              detectedPrimaryLanguage: r.detectedPrimaryLanguage || "mixed",
              paragraphs: Array.isArray(r.paragraphs)
                ? r.paragraphs
                    .map((p) => ({
                      text: String(p?.text || "").trim(),
                      language: (["ur", "ar", "en", "mixed"].includes(
                        p?.language
                      )
                        ? p.language
                        : "mixed") as OcrParagraph["language"],
                    }))
                    .filter((p) => p.text.length > 0)
                : [],
            }))
          : []),
      ].sort((a, b) => a.pageNumber - b.pageNumber);

      res.json({ results });
    } catch (err) {
      const normalized = normalizeGeminiError(err);
      res.status(normalized.status).json({
        error: normalized.message,
        code: normalized.code,
      });
    }
  });

  app.post("/api/tts", async (req, res) => {
    try {
      const { text, language, voiceName, provider, segments: rawInputSegments } =
        req.body as {
          text?: string;
          language?: "ur" | "ar" | "en";
          voiceName?: string;
          provider?: "auto" | "google_cloud" | "gemini" | "neural";
          segments?: Array<{ language?: string; text?: string }>;
        };

      const trimmed = (text || "").trim();
      if (!trimmed && (!Array.isArray(rawInputSegments) || rawInputSegments.length === 0)) {
        res.status(400).json({ error: "text is required." });
        return;
      }

      const chosenVoice = (voiceName || "").trim() || "Kore";
      const requestedProvider = provider || "auto";
      const baseText =
        trimmed ||
        (Array.isArray(rawInputSegments)
          ? rawInputSegments.map((s) => String(s?.text || "").trim()).filter(Boolean).join(" ")
          : "");
      const detectedLang = detectTtsLangFromText(baseText, language);

      // Build segments from pre-tagged client segments when provided, otherwise segment server-side
      const clientTaggedSegments: TtsSegment[] = [];
      if (Array.isArray(rawInputSegments) && rawInputSegments.length > 0) {
        for (const item of rawInputSegments) {
          const rawSegText = String(item?.text || "").trim();
          if (!rawSegText || !/[\p{L}\p{N}]/u.test(rawSegText)) continue;
          const segLang: "ur" | "ar" | "en" =
            item?.language === "ar" || item?.language === "ur" || item?.language === "en"
              ? item.language
              : detectTtsLangFromText(rawSegText, detectedLang);
          const normalizedSeg =
            segLang === "ar"
              ? normalizeArabicForTts(rawSegText)
              : segLang === "ur"
                ? normalizeUrduForTts(rawSegText)
                : rawSegText.replace(/\s+/g, " ").trim();
          if (!normalizedSeg || !/[\p{L}\p{N}]/u.test(normalizedSeg)) continue;
          const prev = clientTaggedSegments[clientTaggedSegments.length - 1];
          if (prev && prev.lang === segLang) {
            prev.text = `${prev.text} ${normalizedSeg}`.trim();
          } else {
            clientTaggedSegments.push({ lang: segLang, text: normalizedSeg });
          }
        }
      }

      const serverSegments =
        clientTaggedSegments.length > 0
          ? clientTaggedSegments
          : segmentTextByLanguage(baseText, detectedLang);

      const effectiveSegments: TtsSegment[] =
        serverSegments.length > 0
          ? serverSegments
          : [
              {
                lang: detectedLang,
                text:
                  detectedLang === "ar"
                    ? normalizeArabicForTts(baseText)
                    : detectedLang === "ur"
                      ? normalizeUrduForTts(baseText)
                      : baseText,
              },
            ];
      const normalizedWholeText = effectiveSegments.map((s) => s.text).join(" ");
      const isMixedSegments =
        new Set(effectiveSegments.map((s) => s.lang)).size > 1;
      const segmentSignature = effectiveSegments
        .map((s) => `${s.lang}:${s.text}`)
        .join("|");
      const cacheKey = `v3:${requestedProvider}:${chosenVoice}:${detectedLang}:${segmentSignature}`;
      const cached = ttsAudioCache.get(cacheKey);
      if (cached) {
        res.json(cached);
        return;
      }

      // Google Cloud Text-to-Speech (WaveNet / Neural2) when selected or configured in auto
      if (
        (requestedProvider === "google_cloud" || requestedProvider === "auto") &&
        process.env.GOOGLE_CLOUD_TTS_API_KEY &&
        !isMixedSegments
      ) {
        try {
          const gcp = await synthesizeWithGoogleCloudTts(
            normalizedWholeText,
            effectiveSegments[0]?.lang || detectedLang,
            chosenVoice
          );
          const payload = {
            audioBase64: gcp.audioBase64,
            mimeType: gcp.mimeType,
            provider: `google_cloud:${gcp.voiceUsed}`,
          };
          setTtsCache(cacheKey, payload);
          res.json(payload);
          return;
        } catch {
          // Fall through seamlessly to Neural / Gemini
        }
      }

      // Built-in Natural Neural Voice (fast ~25KB MP3, native ur-PK / ar-SA / en-US + mixed-script switching)
      if (requestedProvider === "auto" || requestedProvider === "neural") {
        try {
          const neural = await synthesizeWithNeuralTts(
            effectiveSegments,
            chosenVoice
          );
          const payload = {
            audioBase64: neural.audioBase64,
            mimeType: neural.mimeType,
            provider: `neural:${neural.voicesUsed.join("+")}`,
          };
          setTtsCache(cacheKey, payload);
          res.json(payload);
          return;
        } catch {
          // Fall through to Gemini / Built-in HTTPS Audio Fallback
        }
      }

      // Gemini Studio AI Voice (primary when 'gemini' selected, or fallback if Neural fails)
      const shouldTryGeminiTts =
        Boolean(process.env.GEMINI_API_KEY) &&
        Date.now() >= geminiTtsCooldownUntil &&
        (requestedProvider === "gemini" ||
          requestedProvider === "auto" ||
          requestedProvider === "google_cloud");

      if (shouldTryGeminiTts) {
        try {
          const ai = getGeminiClient();
          const speechStyle = isMixedSegments
            ? "Multilingual book narrator fluent in Classical/Modern Standard Arabic (Fusha), Pakistani Urdu, and English. Pronounce Arabic phrases with clear Fusha articulation, Urdu naturally, and English cleanly."
            : detectedLang === "ar"
              ? "Clear, articulate Classical and Modern Standard Arabic (Fusha) pronunciation with crisp vowel and consonant articulation."
              : detectedLang === "ur"
                ? "Clear, natural Pakistani Urdu narration."
                : "Clear, articulate English narration.";
          let response;
          try {
            response = await ai.models.generateContent({
              model: "gemini-3.8-flash-lite-tts",
              contents: [
                {
                  role: "user",
                  parts: [
                    {
                      text: normalizedWholeText,
                      speechMetadata: { style: speechStyle },
                    },
                  ],
                },
              ],
              config: {
                responseModalities: ["AUDIO"],
                speechConfig: {
                  voiceConfig: {
                    prebuiltVoiceConfig: {
                      voiceName: chosenVoice,
                    },
                  },
                },
              },
            });
          } catch (voiceErr) {
            const errMsg =
              voiceErr instanceof Error ? voiceErr.message : String(voiceErr);
            if (errMsg.includes("400") || errMsg.includes("INVALID_ARGUMENT")) {
              response = await ai.models.generateContent({
                model: "gemini-3.8-flash-lite-tts",
                contents: [
                  {
                    role: "user",
                    parts: [{ text: normalizedWholeText }],
                  },
                ],
                config: {
                  responseModalities: ["AUDIO"],
                },
              });
            } else {
              throw voiceErr;
            }
          }

          const inlineData =
            response.candidates?.[0]?.content?.parts?.[0]?.inlineData;
          if (inlineData?.data) {
            const payload = {
              audioBase64: inlineData.data,
              mimeType: inlineData.mimeType || "audio/wav",
              provider: "gemini",
            };
            setTtsCache(cacheKey, payload);
            res.json(payload);
            return;
          }
        } catch (geminiTtsErr) {
          if (isQuotaOrRateLimitError(geminiTtsErr)) {
            geminiTtsCooldownUntil =
              Date.now() + parseGeminiRetryDelayMs(geminiTtsErr);
          } else {
            geminiTtsCooldownUntil = Date.now() + 60 * 1000;
          }
          // Fall through cleanly to Built-in fallback without noisy error spam
        }
      }

      // Retry Built-in Neural if an explicit non-neural provider failed above
      if (requestedProvider !== "auto" && requestedProvider !== "neural") {
        try {
          const neural = await synthesizeWithNeuralTts(
            effectiveSegments,
            chosenVoice
          );
          const payload = {
            audioBase64: neural.audioBase64,
            mimeType: neural.mimeType,
            provider: `neural:${neural.voicesUsed.join("+")}`,
          };
          setTtsCache(cacheKey, payload);
          res.json(payload);
          return;
        } catch {
          // Fall through to Built-in HTTPS Audio Fallback
        }
      }

      const builtin = await synthesizeWithBuiltinFallbackTts(
        normalizedWholeText,
        detectedLang
      );
      const payload = {
        ...builtin,
        provider: "builtin",
      };
      setTtsCache(cacheKey, payload);
      res.json(payload);
    } catch (err) {
      const normalized = normalizeGeminiError(err);
      res.status(normalized.status).json({
        error: normalized.message,
        code: normalized.code,
      });
    }
  });

  // Guarantee unmatched /api/* routes always return JSON, never HTML index.html
  app.use("/api", (_req, res) => {
    res.status(404).json({ error: "API route not found.", code: "NOT_FOUND" });
  });

  const httpServer = http.createServer(app);

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import("vite");
    const hmrDisabled = process.env.DISABLE_HMR === "true";
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        ws: { server: httpServer },
        ...(hmrDisabled ? { hmr: false } : {}),
      },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, "dist");
    app.use(express.static(distDir));
    app.get("*", (_req, res) => {
      const indexHtml = path.join(distDir, "index.html");
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send("Build output not found. Run npm run build.");
      }
    });
  }

  httpServer.listen(PORT, "0.0.0.0", () => {
    console.log(`KitabSuno server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
