import "dotenv/config";
import express from "express";
import fs from "fs";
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
  "1. Urdu: preserve authentic Urdu characters (ٹ ڈ ڑ ں ے ہ ھ گ چ پ ژ ک ی ۔ ، ؟). Never swap Urdu ک/ی/ہ/ے with Arabic forms unless the text is Arabic.",
  "2. Arabic: preserve exact Arabic spelling and clear diacritics.",
  "3. English: join hyphenated line-breaks cleanly.",
  "4. Reading order: RTL for Urdu/Arabic, LTR for English. Join wrapped lines within a paragraph with a single space.",
  "5. Omit decorative borders, isolated running page numbers, and website watermark headers/footers or URLs (e.g. www.KitaboSunnat.com, archive.org) so they do not interrupt reading.",
  "6. Never stop after reading a top header or watermark — always transcribe the full page body including titles, Bismillah, author lines, and all paragraphs.",
  "7. Never summarize, translate, or invent words.",
].join("\n");

function getOcrModelConfig(speedMode: "fast" | "accurate" = "fast") {
  if (speedMode === "accurate") {
    return {
      model: "gemini-4-hydrogen",
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
    };
  }
  return {
    model: "gemini-3.1-flash-lite",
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

function detectTtsLangFromText(
  text: string,
  hint?: string
): "ur" | "ar" | "en" {
  if (hint === "ur" || hint === "ar" || hint === "en") return hint;
  if (/[\u0679\u0688\u0691\u06BA\u06BE\u06C1\u06D2\u06AF\u0686\u067E\u0698]/.test(text)) {
    return "ur";
  }
  if (/[\u0600-\u06FF]/.test(text)) {
    return "ar";
  }
  return "en";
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

async function synthesizeWithNeuralTts(
  text: string,
  neuralVoice: string
): Promise<{ audioBase64: string; mimeType: string }> {
  const tts = new MsEdgeTTS();
  await tts.setMetadata(
    neuralVoice,
    OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3
  );
  const { audioStream } = tts.toStream(text);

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
      resolve({
        audioBase64: buf.toString("base64"),
        mimeType: "audio/mpeg",
      });
    });
  });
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
  const url = `https://translate.google.com/translate_tts?ie=UTF-8&q=${encodeURIComponent(
    text.slice(0, 200)
  )}&tl=${lang}&client=tw-ob`;
  const resp = await fetch(url, {
    headers: {
      "User-Agent": "Mozilla/5.0",
    },
  });
  if (!resp.ok) {
    throw new Error(`Built-in fallback TTS returned ${resp.status}`);
  }
  const buf = Buffer.from(await resp.arrayBuffer());
  if (buf.length === 0) {
    throw new Error("Empty built-in fallback audio.");
  }
  return {
    audioBase64: buf.toString("base64"),
    mimeType: "audio/mpeg",
  };
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: "25mb" }));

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
      const safeMime =
        mimeType && mimeType.startsWith("image/") ? mimeType : "image/jpeg";

      const ai = getGeminiClient();
      const effectiveMode =
        speedMode || (focusMode === "nastaliq_strict" ? "accurate" : "fast");
      const { model, thinkingConfig } = getOcrModelConfig(effectiveMode);

      const promptText = `Transcribe all text from this page${pageHint ? ` (${pageHint})` : ""} into ordered paragraphs with language labels.`;

      const response = await withRetry(() =>
        ai.models.generateContent({
          model,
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
      const { model, thinkingConfig } = getOcrModelConfig(speedMode || "fast");

      const parts: Array<
        { text: string } | { inlineData: { mimeType: string; data: string } }
      > = [];

      const pageNums: number[] = [];
      for (const p of pages.slice(0, 5)) {
        pageNums.push(p.pageNumber);
        const cleanBase64 = p.imageBase64.includes(",")
          ? p.imageBase64.split(",")[1]
          : p.imageBase64;
        const safeMime =
          p.mimeType && p.mimeType.startsWith("image/")
            ? p.mimeType
            : "image/jpeg";
        parts.push({ text: `--- PAGE ${p.pageNumber} ---` });
        parts.push({ inlineData: { mimeType: safeMime, data: cleanBase64 } });
      }

      parts.push({
        text: `Transcribe each page (${pageNums.join(", ")}) separately in order. Return one entry per pageNumber in the results array.`,
      });

      const response = await withRetry(() =>
        ai.models.generateContent({
          model,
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

      const results = Array.isArray(parsed.results)
        ? parsed.results.map((r) => ({
            pageNumber: Number(r.pageNumber),
            detectedPrimaryLanguage: r.detectedPrimaryLanguage || "mixed",
            paragraphs: Array.isArray(r.paragraphs)
              ? r.paragraphs
                  .map((p) => ({
                    text: String(p?.text || "").trim(),
                    language: (["ur", "ar", "en", "mixed"].includes(p?.language)
                      ? p.language
                      : "mixed") as OcrParagraph["language"],
                  }))
                  .filter((p) => p.text.length > 0)
              : [],
          }))
        : [];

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
      const { text, language, voiceName, provider } = req.body as {
        text?: string;
        language?: "ur" | "ar" | "en";
        voiceName?: string;
        provider?: "auto" | "google_cloud" | "gemini" | "neural";
      };

      const trimmed = (text || "").trim();
      if (!trimmed) {
        res.status(400).json({ error: "text is required." });
        return;
      }

      const chosenVoice = (voiceName || "").trim() || "Kore";
      const requestedProvider = provider || "auto";
      const detectedLang = detectTtsLangFromText(trimmed, language);
      const cacheKey = `${requestedProvider}:${chosenVoice}:${detectedLang}:${trimmed}`;
      const cached = ttsAudioCache.get(cacheKey);
      if (cached) {
        res.json(cached);
        return;
      }

      // Google Cloud Text-to-Speech (WaveNet / Neural2) when selected or configured in auto
      if (
        (requestedProvider === "google_cloud" || requestedProvider === "auto") &&
        process.env.GOOGLE_CLOUD_TTS_API_KEY
      ) {
        try {
          const gcp = await synthesizeWithGoogleCloudTts(
            trimmed,
            detectedLang,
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
          // Fall through seamlessly to Gemini / Neural
        }
      }

      // Gemini Studio AI Voice (when auto or gemini selected)
      if (
        (requestedProvider === "auto" || requestedProvider === "gemini") &&
        process.env.GEMINI_API_KEY
      ) {
        try {
          const ai = getGeminiClient();
          let response;
          try {
            response = await ai.models.generateContent({
              model: "gemini-3.8-flash-lite-tts",
              contents: [
                {
                  role: "user",
                  parts: [{ text: trimmed }],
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
                    parts: [{ text: trimmed }],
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
        } catch {
          // Fall through seamlessly to built-in Neural Voice
        }
      }

      // Built-in Natural Neural Voice (Urdu ur-PK, Arabic ar-SA, English en-US)
      try {
        const neuralVoice = pickNeuralVoice(detectedLang, chosenVoice);
        const neural = await synthesizeWithNeuralTts(trimmed, neuralVoice);
        const payload = {
          ...neural,
          provider: `neural:${neuralVoice}`,
        };
        setTtsCache(cacheKey, payload);
        res.json(payload);
        return;
      } catch {
        // Fall through to Built-in HTTPS Audio Fallback
      }

      const builtin = await synthesizeWithBuiltinFallbackTts(
        trimmed,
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

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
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

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`KitabSuno server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
