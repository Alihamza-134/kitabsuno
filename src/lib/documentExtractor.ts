import { pdfjsLib, getPdfDocumentParams } from "./pdfConfig";
import mammoth from "mammoth";
import type { Book, BookPage, BookSourceType, LanguageCode } from "../types/book";
import { detectLanguage } from "./textProcessor";
import { isStrictLocalPrivacyEnabled, saveBookFileBlob } from "./storage";
import { applyLearnedOcrCorrections } from "./adaptiveLearning";
import { parseJsonResponseSafely, resolveApiUrl } from "./apiClient";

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
}

export interface BatchOcrApiResponse {
  results: Array<{
    pageNumber: number;
    detectedPrimaryLanguage: LanguageCode;
    paragraphs: Array<{ text: string; language: LanguageCode }>;
  }>;
}

async function fetchJsonWithTimeout(
  url: string,
  payload: unknown,
  timeoutMs = 25000
): Promise<{ ok: boolean; status: number; data: Record<string, unknown> }> {
  const apiUrl = resolveApiUrl(url);
  const isCrossOrigin = apiUrl.startsWith("http");
  const controller = new AbortController();
  const timerId = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(apiUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: isCrossOrigin ? "omit" : "same-origin",
      signal: controller.signal,
      body: JSON.stringify(payload),
    });
    const parsed = await parseJsonResponseSafely<Record<string, unknown>>(
      response,
      "OCR"
    );
    return { ok: response.ok, status: response.status, data: parsed };
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      throw new Error(
        "OCR timed out on this connection. Your document will still be saved."
      );
    }
    throw err;
  } finally {
    window.clearTimeout(timerId);
  }
}

export async function callGeminiOcr(
  imageDataUrl: string,
  pageHint?: string,
  speedMode: "fast" | "accurate" = "fast"
): Promise<OcrApiResponse> {
  if (isStrictLocalPrivacyEnabled()) {
    throw new Error(
      "Local-Only Privacy Mode is enabled. Disable Strict Local Privacy in Compliance & Privacy settings to scan images with Cloud Vision OCR."
    );
  }

  if (typeof navigator !== "undefined" && !navigator.onLine) {
    throw new Error(
      "You are offline. Scanned page OCR needs an internet connection once; already-opened PDFs and text documents work fully offline."
    );
  }

  const mimeMatch = imageDataUrl.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,/);
  const mimeType = mimeMatch ? mimeMatch[1] : "image/jpeg";

  const { ok, status, data } = await fetchJsonWithTimeout(
    "/api/ocr",
    {
      imageBase64: imageDataUrl,
      mimeType,
      pageHint,
      speedMode,
      focusMode: speedMode === "accurate" ? "nastaliq_strict" : "standard",
    },
    speedMode === "accurate" ? 55000 : 25000
  );

  if (!ok) {
    const err = new Error(
      (typeof data?.error === "string" && data.error) ||
        `OCR failed with status ${status}`
    ) as Error & { status?: number; code?: string };
    err.status = status;
    err.code = typeof data?.code === "string" ? data.code : undefined;
    throw err;
  }
  const typed = data as unknown as OcrApiResponse;
  typed.paragraphs = (typed.paragraphs || []).map((p) => ({
    ...p,
    text: applyLearnedOcrCorrections(p.text).text,
  }));
  return typed;
}

export async function callGeminiOcrBatch(
  pages: Array<{ pageNumber: number; imageDataUrl: string }>,
  speedMode: "fast" | "accurate" = "fast"
): Promise<BatchOcrApiResponse> {
  if (isStrictLocalPrivacyEnabled()) {
    throw new Error(
      "Local-Only Privacy Mode is enabled. Disable Strict Local Privacy in Compliance & Privacy settings to run Cloud Vision OCR."
    );
  }

  if (typeof navigator !== "undefined" && !navigator.onLine) {
    throw new Error(
      "You are offline. Scanned page OCR requires internet once; previously extracted pages and digital PDFs work offline."
    );
  }

  const payloadPages = pages.map((p) => {
    const mimeMatch = p.imageDataUrl.match(
      /^data:(image\/[a-zA-Z0-9+.-]+);base64,/
    );
    return {
      pageNumber: p.pageNumber,
      imageBase64: p.imageDataUrl,
      mimeType: mimeMatch ? mimeMatch[1] : "image/jpeg",
    };
  });

  const { ok, status, data } = await fetchJsonWithTimeout(
    "/api/ocr-batch",
    {
      pages: payloadPages,
      speedMode,
    },
    speedMode === "accurate" ? 55000 : 28000
  );

  if (!ok) {
    const err = new Error(
      (typeof data?.error === "string" && data.error) ||
        `Batch OCR failed with status ${status}`
    ) as Error & { status?: number; code?: string };
    err.status = status;
    err.code = typeof data?.code === "string" ? data.code : undefined;
    throw err;
  }
  const typed = data as unknown as BatchOcrApiResponse;
  typed.results = (typed.results || []).map((r) => ({
    ...r,
    paragraphs: (r.paragraphs || []).map((p) => ({
      ...p,
      text: applyLearnedOcrCorrections(p.text).text,
    })),
  }));
  return typed;
}

export async function rescanPageWithGemini(
  imageDataUrl: string,
  pageNumber: number
): Promise<{ text: string; notes?: string; language: LanguageCode }> {
  const result = await callGeminiOcr(
    imageDataUrl,
    `Page ${pageNumber} strict re-scan`,
    "accurate"
  );
  const text = result.paragraphs.map((p) => p.text).join("\n\n");
  return {
    text,
    notes: result.notes,
    language: result.detectedPrimaryLanguage,
  };
}

/**
 * Converts canvas pixels to crisp high-contrast grayscale so Nastaliq/Arabic ink
 * stands out clearly while cutting JPEG payload size by ~60%.
 */
function enhanceCanvasForOcr(canvas: HTMLCanvasElement): void {
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return;
  const { width, height } = canvas;
  const imgData = ctx.getImageData(0, 0, width, height);
  const d = imgData.data;
  const contrast = 1.24;
  for (let i = 0; i < d.length; i += 4) {
    const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    let adj = (lum - 128) * contrast + 128;
    if (adj < 0) adj = 0;
    else if (adj > 255) adj = 255;
    d[i] = adj;
    d[i + 1] = adj;
    d[i + 2] = adj;
  }
  ctx.putImageData(imgData, 0, 0);
}

function resizeImageDataUrl(
  file: File,
  maxDim = 1400
): Promise<{ originalDataUrl: string; ocrDataUrl: string }> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(
        new Error(
          "Could not decode this image format. Please select a JPG, PNG, or WebP photo."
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
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          reject(new Error("Canvas not available."));
          return;
        }
        ctx.fillStyle = "#FFFFFF";
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        const originalDataUrl = canvas.toDataURL("image/jpeg", 0.85);
        enhanceCanvasForOcr(canvas);
        const ocrDataUrl = canvas.toDataURL("image/jpeg", 0.76);
        resolve({ originalDataUrl, ocrDataUrl });
      } finally {
        URL.revokeObjectURL(objectUrl);
      }
    };
    img.src = objectUrl;
  });
}

const URL_OR_DOMAIN_RE =
  /(?:https?:\/\/|www\.)\S+|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|org|net|pk|in|edu|gov|info|io|co\.uk|org\.pk|me)\b/gi;

export function stripWatermarksAndUrls(text: string): string {
  return text
    .replace(URL_OR_DOMAIN_RE, " ")
    .replace(/[\d\u0660-\u0669\u06F0-\u06F9]+/g, " ")
    .replace(/[^\p{L}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function hasUrlOrDomain(text: string): boolean {
  URL_OR_DOMAIN_RE.lastIndex = 0;
  return URL_OR_DOMAIN_RE.test(text);
}

export function isSparseOrWatermarkText(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length < 30) return true;
  const replacementCount = (trimmed.match(/[\uFFFD\uE000-\uF8FF]/g) || []).length;
  if (replacementCount / trimmed.length > 0.08) return true;
  const readableLetters = (trimmed.match(/[\p{L}]/gu) || []).length;
  if (readableLetters < 15) return true;

  // Scanned Islamic/Urdu PDFs (e.g. KitaboSunnat.com) frequently embed only a
  // website URL, page number, or short header stamp as a text layer over a scanned image.
  const bodyOnly = stripWatermarksAndUrls(trimmed);
  const bodyLetters = (bodyOnly.match(/[\p{L}]/gu) || []).length;
  const bodyWords = bodyOnly
    ? bodyOnly.split(/\s+/).filter((w) => w.length >= 2).length
    : 0;
  if (bodyLetters < 50 || bodyWords < 10) return true;

  return false;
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

  const bodyOnly = stripWatermarksAndUrls(extractedText);
  const bodyLetters = (bodyOnly.match(/[\p{L}]/gu) || []).length;
  const bodyWords = bodyOnly
    ? bodyOnly.split(/\s+/).filter((w) => w.length >= 2).length
    : 0;

  // If the embedded text layer is still relatively short (e.g. website address + header/footer)
  // and the page renders an embedded raster/form image, treat it as a scanned page for OCR.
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
}

function reconstructPdfPageLines(items: TextItemLike[]): string {
  if (!items || items.length === 0) return "";
  const lines: Array<{ y: number; items: Array<{ x: number; str: string }> }> = [];

  for (const item of items) {
    if (!item.str) continue;
    const x = item.transform?.[4] ?? 0;
    const y = item.transform?.[5] ?? 0;
    let targetLine = lines.find((l) => Math.abs(l.y - y) < 4.5);
    if (!targetLine) {
      targetLine = { y, items: [] };
      lines.push(targetLine);
    }
    targetLine.items.push({ x, str: item.str });
  }

  lines.sort((a, b) => b.y - a.y);

  const lineStrings = lines.map((line) =>
    line.items
      .map((i) => i.str)
      .join(" ")
      .replace(/\s+/g, " ")
      .trim()
  );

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

  return paragraphs.join("\n\n");
}

export async function renderPdfPageToDataUrl(
  page: pdfjsLib.PDFPageProxy,
  maxWidth = 1320
): Promise<string> {
  const baseViewport = page.getViewport({ scale: 1.0 });
  const targetScale = Math.min(2.0, Math.max(1.2, maxWidth / baseViewport.width));
  const viewport = page.getViewport({ scale: targetScale });

  const canvas = document.createElement("canvas");
  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D context unavailable.");
  ctx.fillStyle = "#FFFFFF";
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  await page.render({
    canvasContext: ctx,
    viewport,
    canvas,
    background: "#FFFFFF",
  }).promise;

  enhanceCanvasForOcr(canvas);
  return canvas.toDataURL("image/jpeg", 0.76);
}

async function sniffFileHeader(file: File): Promise<{
  isPdf: boolean;
  isZipDocx: boolean;
  isImage: boolean;
}> {
  try {
    const header = new Uint8Array(await file.slice(0, 16).arrayBuffer());
    const isPdf =
      header.length >= 4 &&
      header[0] === 0x25 && // %
      header[1] === 0x50 && // P
      header[2] === 0x44 && // D
      header[3] === 0x46; // F
    const isZipDocx =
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
    return { isPdf, isZipDocx, isImage: isPng || isJpeg || isWebp };
  } catch {
    return { isPdf: false, isZipDocx: false, isImage: false };
  }
}

export async function extractBookFromFile(
  file: File,
  onProgress?: (progress: ExtractionProgress) => void,
  speedMode: "fast" | "accurate" = "fast"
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
  const pages: BookPage[] = [];
  let sourceType: BookSourceType = "text";
  let hasStoredPdfBlob = false;

  const sniff = await sniffFileHeader(file);
  const isPdfFile =
    sniff.isPdf || ext === "pdf" || file.type === "application/pdf";
  const isDocxFile =
    ext === "docx" ||
    file.type ===
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ||
    (sniff.isZipDocx && !file.type.startsWith("image/"));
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

    const rawBytes = new Uint8Array(await file.arrayBuffer());
    const storedPdfBlob = new Blob([rawBytes], { type: "application/pdf" });
    const pdf = await pdfjsLib.getDocument(
      getPdfDocumentParams(rawBytes.slice().buffer)
    ).promise;
    const totalPages = pdf.numPages;

    // Scan in mobile-safe batches of 8 pages to avoid out-of-memory errors on large PDFs
    const SCAN_BATCH = 8;
    for (let start = 1; start <= totalPages; start += SCAN_BATCH) {
      const end = Math.min(totalPages, start + SCAN_BATCH - 1);
      onProgress?.({
        stage: "Scanning PDF Pages",
        currentPage: end,
        totalPages,
        detail: `Checking pages ${start}–${end} of ${totalPages}...`,
      });

      const batchResults = await Promise.all(
        Array.from({ length: end - start + 1 }, async (_, idx) => {
          const pNum = start + idx;
          const page = await pdf.getPage(pNum);
          const textContent = await page.getTextContent();
          const extractedText = reconstructPdfPageLines(
            textContent.items as TextItemLike[]
          );
          const needsOcr = await pageNeedsOcr(page, extractedText);
          return {
            pageNumber: pNum,
            text: needsOcr ? "" : extractedText,
            isScanned: needsOcr,
            ocrStatus: (needsOcr ? "pending" : "done") as BookPage["ocrStatus"],
          };
        })
      );
      pages.push(...batchResults);
    }

    // Catch any repeating watermark/header text stamped identically across 3+ scanned pages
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

    // Store PDF blob when device quota allows so OriginalPageViewer renders crisp pages
    try {
      await saveBookFileBlob(bookId, storedPdfBlob);
      hasStoredPdfBlob = true;
    } catch {
      hasStoredPdfBlob = false;
    }

    // Generate lightweight cover thumbnail from Page 1 for Library cards
    let coverDataUrl: string | undefined;
    try {
      const firstPage = await pdf.getPage(1);
      const vp = firstPage.getViewport({ scale: 0.45 });
      const thumbCanvas = document.createElement("canvas");
      thumbCanvas.width = Math.max(1, Math.round(vp.width));
      thumbCanvas.height = Math.max(1, Math.round(vp.height));
      const tCtx = thumbCanvas.getContext("2d");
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
    } catch {
      // Optional thumbnail
    }

    const pendingIndices = pages
      .map((p, idx) => (p.ocrStatus === "pending" ? idx : -1))
      .filter((idx) => idx >= 0);

    if (
      pendingIndices.length > 0 &&
      !isStrictLocalPrivacyEnabled() &&
      (typeof navigator === "undefined" || navigator.onLine !== false)
    ) {
      // Immediately OCR only the first 2 pending pages if online; never block PDF import if slow/offline
      const initialSlice = pendingIndices.slice(0, 2);
      onProgress?.({
        stage: "Preparing First Pages",
        currentPage: initialSlice.length,
        totalPages,
        detail: `Reading opening ${initialSlice.length === 1 ? "page" : "pages"} with OCR (remaining pages continue in Reader)...`,
      });

      try {
        const renderedInitial = await Promise.all(
          initialSlice.map(async (idx) => {
            const page = await pdf.getPage(pages[idx].pageNumber);
            const imageDataUrl = await renderPdfPageToDataUrl(page);
            return { idx, pageNumber: pages[idx].pageNumber, imageDataUrl };
          })
        );

        const batchResp = await callGeminiOcrBatch(
          renderedInitial.map((r) => ({
            pageNumber: r.pageNumber,
            imageDataUrl: r.imageDataUrl,
          })),
          "fast"
        );

        for (const item of renderedInitial) {
          const match = batchResp.results.find(
            (r) => r.pageNumber === item.pageNumber
          );
          const text =
            match?.paragraphs.map((p) => p.text).join("\n\n") ||
            "[No readable text detected on this page]";
          pages[item.idx] = {
            ...pages[item.idx],
            text,
            ocrStatus: "done",
          };
        }
      } catch {
        // Non-fatal: PDF still saves and opens immediately; Reader scheduler/Edit modal can OCR pages
      }
    }

    await pdf.cleanup();

    const previewText = pages
      .filter((p) => p.text)
      .slice(0, 5)
      .map((p) => p.text)
      .join("\n\n");
    const primaryLanguage = detectLanguage(previewText);

    return {
      id: bookId,
      title: baseTitle,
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
    const text = result.value
      .replace(/\r\n/g, "\n")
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
    onProgress?.({
      stage: "Scanning Book Page",
      currentPage: 1,
      totalPages: 1,
      detail: "Reading photo text (Urdu Nastaliq, Arabic & English)...",
    });

    const { originalDataUrl, ocrDataUrl } = await resizeImageDataUrl(file, 1500);
    try {
      const ocr = await callGeminiOcr(ocrDataUrl, file.name, speedMode);
      const ocrText = ocr.paragraphs.map((p) => p.text).join("\n\n");
      pages.push({
        pageNumber: 1,
        text: ocrText || "[No readable text detected in this photo]",
        isScanned: true,
        ocrStatus: "done",
        imageDataUrl: originalDataUrl,
        ocrNotes: ocr.notes,
      });
    } catch (err) {
      const note =
        err instanceof Error
          ? err.message
          : "Photo OCR could not complete right now. Tap Edit / OCR -> Strict Re-scan to retry.";
      pages.push({
        pageNumber: 1,
        text: "",
        isScanned: true,
        ocrStatus: "error",
        imageDataUrl: originalDataUrl,
        ocrNotes: note,
      });
    }
  } else {
    sourceType = "text";
    onProgress?.({
      stage: "Reading Text File",
      currentPage: 1,
      totalPages: 1,
      detail: "Loading text...",
    });
    const raw = await file.text();
    pages.push({
      pageNumber: 1,
      text: raw.trim(),
      isScanned: false,
      ocrStatus: "done",
    });
  }

  const previewText = pages
    .filter((p) => p.text)
    .slice(0, 5)
    .map((p) => p.text)
    .join("\n\n");
  const primaryLanguage = detectLanguage(previewText);

  return {
    id: bookId,
    title: baseTitle,
    sourceType,
    primaryLanguage,
    createdAt: now,
    updatedAt: now,
    pages,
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

export function createBookFromText(title: string, text: string): Book {
  const now = Date.now();
  const cleanText = text.trim();
  const primaryLanguage = detectLanguage(cleanText);
  return {
    id: `book-${now}-${Math.random().toString(36).slice(2, 7)}`,
    title: title.trim() || "Untitled Note",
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
