import { GoogleGenAI } from "@google/genai";
import express from "express";
import fs from "fs";
import http from "http";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === "production";
const OCR_VISION_MODEL = "gemini-4-hydrogen";

let geminiClient: GoogleGenAI | null = null;
let geminiClientKey = "";

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim() || "";
  if (!apiKey) return null;
  if (!geminiClient || geminiClientKey !== apiKey) {
    geminiClient = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { "User-Agent": "aistudio-build" } },
    });
    geminiClientKey = apiKey;
  }
  return geminiClient;
}

function parseDataUrlImage(dataUrl: string): { mimeType: string; data: string } | null {
  const match = /^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=]+)$/i.exec(
    (dataUrl || "").trim()
  );
  if (!match) return null;
  const rawMime = match[1].toLowerCase();
  const mimeType = rawMime === "image/jpg" ? "image/jpeg" : rawMime;
  return { mimeType, data: match[2] };
}

function parseJsonResponseText(raw: string): unknown {
  const trimmed = (raw || "").trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  return JSON.parse(candidate);
}

async function startServer() {
  const app = express();
  app.disable("x-powered-by");
  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    next();
  });
  const ocrJsonParser = express.json({ limit: "24mb" });
  app.use(express.json({ limit: "1mb" }));

  app.get("/api/ocr/status", (_req, res) => {
    const available = Boolean(process.env.GEMINI_API_KEY?.trim());
    res.json({
      available,
      engine: "gemini-vision-per-line",
      model: OCR_VISION_MODEL,
    });
  });

  app.post("/api/ocr", ocrJsonParser, async (req, res) => {
    const ai = getGeminiClient();
    if (!ai) {
      res.status(503).json({
        error: "Server OCR is not configured (GEMINI_API_KEY missing).",
      });
      return;
    }

    const body = req.body as {
      imageDataUrl?: string;
      languageHint?: string;
      skipWatermarksAndUrls?: boolean;
    } | null;

    if (!body?.imageDataUrl || typeof body.imageDataUrl !== "string") {
      res.status(400).json({ error: "imageDataUrl is required." });
      return;
    }

    const parsedImg = parseDataUrlImage(body.imageDataUrl);
    if (!parsedImg) {
      res.status(400).json({
        error: "Invalid imageDataUrl format. Expected base64 PNG/JPEG/WebP data URL.",
      });
      return;
    }

    const languageHint =
      body.languageHint && ["ur", "ar", "en", "mixed", "auto"].includes(body.languageHint)
        ? body.languageHint
        : "auto";
    const skipWatermarks = Boolean(body.skipWatermarksAndUrls);

    const hintInstruction =
      languageHint === "ur"
        ? "Primary script expected: Urdu (Nastaliq or Naskh), possibly containing inline Arabic verses or English terms."
        : languageHint === "ar"
          ? "Primary script expected: Arabic (Naskh/vocalized), possibly with footnotes or inline Urdu/English."
          : languageHint === "en"
            ? "Primary script expected: English."
            : "Mixed or auto-detected Urdu, Arabic, and/or English text.";

    const systemInstruction =
      "You are an expert high-precision multilingual book OCR transcriber for Urdu (Nastaliq & Naskh), Arabic (with diacritics/harakat), and English. " +
      "Extract text STRICTLY LINE BY LINE in natural reading order (top-to-bottom; for two-column Urdu/Arabic pages, right column top-to-bottom then left column top-to-bottom; for two-column English, left column then right column). " +
      "Read each full horizontal line intact as one complete line string so cursive Urdu/Arabic ligatures, word spacing, dots/nuqtas (پ، چ، ٹ، ڈ، ڑ، ں، ے، گ، ک، ہ، ة، ى), and Arabic harakat stay 100% intact. " +
      "Never translate, summarize, paraphrase, or invent text. Transcribe exact visible characters only. " +
      (skipWatermarks
        ? "Skip edge website watermark banners/URLs (such as archive.org or KitaboSunnat.com) and marginal stamps."
        : "Preserve all printed body text and headings faithfully.");

    const prompt =
      `Transcribe every printed line from this page image accurately line-by-line. ${hintInstruction} ` +
      `Return JSON with primaryLanguage ("ur" | "ar" | "en" | "mixed"), layoutMode ("single_column" | "two_column" | "mixed_script_regions"), and lines (ordered array of { text, language, isHeading, isVerseOrQuote }). If the page has no readable text, return an empty lines array.`;

    try {
      const interaction = await ai.interactions.create({
        model: OCR_VISION_MODEL,
        system_instruction: systemInstruction,
        input: [
          {
            type: "image",
            mime_type: parsedImg.mimeType,
            data: parsedImg.data,
          },
          {
            type: "text",
            text: prompt,
          },
        ],
        generation_config: { thinking_level: "low" },
        response_format: {
          type: "text",
          mime_type: "application/json",
          schema: {
            type: "object",
            properties: {
              primaryLanguage: {
                type: "string",
                enum: ["ur", "ar", "en", "mixed"],
              },
              layoutMode: {
                type: "string",
                enum: ["single_column", "two_column", "mixed_script_regions"],
              },
              lines: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    text: { type: "string" },
                    language: {
                      type: "string",
                      enum: ["ur", "ar", "en", "mixed"],
                    },
                    isHeading: { type: "boolean" },
                    isVerseOrQuote: { type: "boolean" },
                  },
                  required: ["text", "language"],
                },
              },
            },
            required: ["primaryLanguage", "layoutMode", "lines"],
          },
        },
        store: false,
      });

      const rawOutput = interaction.output_text || "";
      const parsed = parseJsonResponseText(rawOutput) as {
        primaryLanguage?: "ur" | "ar" | "en" | "mixed";
        layoutMode?: "single_column" | "two_column" | "mixed_script_regions";
        lines?: Array<{
          text?: string;
          language?: "ur" | "ar" | "en" | "mixed";
          isHeading?: boolean;
          isVerseOrQuote?: boolean;
        }>;
      };

      const cleanLines = (Array.isArray(parsed?.lines) ? parsed.lines : [])
        .map((ln) => ({
          text: String(ln?.text || "")
            .replace(/\s+/g, " ")
            .trim(),
          language:
            ln?.language === "ur" ||
            ln?.language === "ar" ||
            ln?.language === "en" ||
            ln?.language === "mixed"
              ? ln.language
              : ("ur" as const),
          isHeading: Boolean(ln?.isHeading),
          isVerseOrQuote: Boolean(ln?.isVerseOrQuote),
        }))
        .filter((ln) => ln.text.length > 0);

      res.json({
        primaryLanguage:
          parsed?.primaryLanguage === "ur" ||
          parsed?.primaryLanguage === "ar" ||
          parsed?.primaryLanguage === "en" ||
          parsed?.primaryLanguage === "mixed"
            ? parsed.primaryLanguage
            : "mixed",
        layoutMode:
          parsed?.layoutMode === "two_column" ||
          parsed?.layoutMode === "mixed_script_regions"
            ? parsed.layoutMode
            : "single_column",
        lines: cleanLines,
        engine: "gemini-vision-per-line",
        model: OCR_VISION_MODEL,
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Vision OCR failed.";
      const status =
        typeof (err as { status?: unknown })?.status === "number"
          ? ((err as { status: number }).status)
          : 502;
      const safeStatus = status >= 400 && status < 600 ? status : 502;
      console.error("Server OCR error:", msg);
      res.status(safeStatus).json({
        error:
          safeStatus === 401 || safeStatus === 403
            ? "Server OCR API key permission error."
            : safeStatus === 429
              ? "Server OCR quota limit reached; falling back to on-device OCR."
              : "Server OCR request failed.",
      });
    }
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

  app.all("/api/*", (_req, res) => {
    res.status(404).json({ error: "API endpoint not found." });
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
