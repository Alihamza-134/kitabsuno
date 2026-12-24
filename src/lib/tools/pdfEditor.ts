import {
  assertNotAborted,
  isSupportedImageHeader,
  parsePageRange,
  validateToolFileBytes,
} from "./fileValidation";
import {
  closePdfDocumentSafe,
  openPdfDocumentForTool,
  type ProgressFn,
} from "./officeConverters";
import { dataUrlToBytes, renderTextStampPng } from "./rtlCanvasPdf";

export interface PdfPageItem {
  originalIndex: number; // 0-based index in loaded PDF
  rotationDelta: number; // 0, 90, 180, 270
}

export interface PdfFormFieldInfo {
  name: string;
  type: "text" | "checkbox" | "dropdown" | "radio" | "other";
  value: string | boolean;
  options?: string[];
}

export type PdfOverlayAnnotation =
  | {
      kind: "text";
      pageIndex: number;
      xPct: number;
      yPct: number;
      text: string;
      color: string;
      fontSize: number;
    }
  | {
      kind: "image" | "signature";
      pageIndex: number;
      xPct: number;
      yPct: number;
      widthPct: number;
      dataUrl: string;
    }
  | {
      kind: "highlight";
      pageIndex: number;
      xPct: number;
      yPct: number;
      widthPct: number;
      heightPct: number;
      color: string;
    }
  | {
      kind: "note";
      pageIndex: number;
      xPct: number;
      yPct: number;
      text: string;
    }
  | {
      kind: "drawing";
      pageIndex: number;
      dataUrl: string; // transparent PNG overlay matching page ratio
    };

function hexToRgb01(hex: string): { r: number; g: number; b: number } {
  const clean = (hex || "#F5B942").replace("#", "");
  const full =
    clean.length === 3
      ? clean
          .split("")
          .map((c) => c + c)
          .join("")
      : clean.padEnd(6, "0").slice(0, 6);
  const n = parseInt(full, 16);
  return {
    r: ((n >> 16) & 255) / 255,
    g: ((n >> 8) & 255) / 255,
    b: (n & 255) / 255,
  };
}

export async function renderPdfThumbnails(
  bytes: Uint8Array,
  maxPages = 40,
  password?: string
): Promise<{ pageCount: number; thumbs: string[] }> {
  const doc = await openPdfDocumentForTool(bytes, password);
  try {
    const count = Math.min(doc.numPages, maxPages);
    const thumbs: string[] = [];
    for (let p = 1; p <= count; p++) {
      const page = await doc.getPage(p);
      const vp0 = page.getViewport({ scale: 1 });
      const targetScale = Math.min(0.45, 220 / Math.max(vp0.width, vp0.height));
      const vp = page.getViewport({ scale: targetScale });
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.ceil(vp.width));
      canvas.height = Math.max(1, Math.ceil(vp.height));
      const ctx = canvas.getContext("2d", { alpha: false });
      if (ctx) {
        ctx.fillStyle = "#FFFFFF";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvas, canvasContext: ctx, viewport: vp }).promise;
        thumbs.push(canvas.toDataURL("image/jpeg", 0.72));
      } else {
        thumbs.push("");
      }
      canvas.width = 0;
      canvas.height = 0;
    }
    return { pageCount: doc.numPages, thumbs };
  } finally {
    await closePdfDocumentSafe(doc);
  }
}

export async function mergePdfBytes(
  inputs: Array<{ name: string; bytes: Uint8Array }>,
  options: { signal?: AbortSignal; onProgress?: ProgressFn } = {}
): Promise<Uint8Array> {
  if (inputs.length < 2) {
    throw new Error("Add at least 2 PDF files to merge.");
  }
  const { PDFDocument } = await import("pdf-lib");
  const merged = await PDFDocument.create();
  for (let i = 0; i < inputs.length; i++) {
    assertNotAborted(options.signal);
    const check = validateToolFileBytes(inputs[i].bytes, "pdf", inputs[i].name);
    if (!check.ok) throw new Error(check.error);
    const src = await PDFDocument.load(inputs[i].bytes, {
      ignoreEncryption: false,
    });
    const indices = src.getPageIndices();
    const copied = await merged.copyPages(src, indices);
    for (const p of copied) merged.addPage(p);
    options.onProgress?.(
      Math.round(((i + 1) / inputs.length) * 90),
      `Merged ${i + 1} of ${inputs.length}`
    );
  }
  const out = await merged.save({ useObjectStreams: true });
  options.onProgress?.(100, "Done");
  return out;
}

export async function splitOrExtractPdfBytes(
  pdfBytes: Uint8Array,
  rangeStr: string,
  mode: "extract" | "splitEach",
  options: { signal?: AbortSignal; onProgress?: ProgressFn } = {}
): Promise<{ bytes: Uint8Array; mimeType: string; extension: string; count: number }> {
  const { PDFDocument } = await import("pdf-lib");
  const src = await PDFDocument.load(pdfBytes);
  const total = src.getPageCount();
  const pages = parsePageRange(rangeStr, total);
  if (pages.length === 0) {
    throw new Error(`Enter pages between 1 and ${total}.`);
  }

  if (mode === "extract") {
    const outDoc = await PDFDocument.create();
    const copied = await outDoc.copyPages(
      src,
      pages.map((p) => p - 1)
    );
    for (const p of copied) outDoc.addPage(p);
    options.onProgress?.(100, "Done");
    return {
      bytes: await outDoc.save({ useObjectStreams: true }),
      mimeType: "application/pdf",
      extension: "pdf",
      count: pages.length,
    };
  }

  const JSZip = (await import("jszip")).default;
  const zip = new JSZip();
  for (let i = 0; i < pages.length; i++) {
    assertNotAborted(options.signal);
    const pNum = pages[i];
    const single = await PDFDocument.create();
    const [copied] = await single.copyPages(src, [pNum - 1]);
    single.addPage(copied);
    zip.file(
      `page-${String(pNum).padStart(3, "0")}.pdf`,
      await single.save({ useObjectStreams: true })
    );
    options.onProgress?.(
      Math.round(((i + 1) / pages.length) * 90),
      `Split page ${pNum}`
    );
  }
  const zipBytes = await zip.generateAsync({ type: "uint8array" });
  options.onProgress?.(100, "Done");
  return {
    bytes: zipBytes,
    mimeType: "application/zip",
    extension: "zip",
    count: pages.length,
  };
}

export async function applyPageArrangementBytes(
  pdfBytes: Uint8Array,
  items: PdfPageItem[]
): Promise<Uint8Array> {
  if (items.length === 0) {
    throw new Error("At least 1 page must remain in the PDF.");
  }
  const { PDFDocument, degrees } = await import("pdf-lib");
  const src = await PDFDocument.load(pdfBytes);
  const out = await PDFDocument.create();
  for (const item of items) {
    const [page] = await out.copyPages(src, [item.originalIndex]);
    const current = page.getRotation().angle;
    page.setRotation(degrees((current + item.rotationDelta) % 360));
    out.addPage(page);
  }
  return await out.save({ useObjectStreams: true });
}

export async function addPageNumbersBytes(
  pdfBytes: Uint8Array,
  position: "bottom-center" | "bottom-right" | "top-right" = "bottom-center",
  startNumber = 1
): Promise<Uint8Array> {
  const { PDFDocument, StandardFonts, rgb } = await import("pdf-lib");
  const doc = await PDFDocument.load(pdfBytes);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const pages = doc.getPages();
  const total = pages.length;

  pages.forEach((page, idx) => {
    const { width, height } = page.getSize();
    const label = `${startNumber + idx} / ${startNumber + total - 1}`;
    const size = 10;
    const tw = font.widthOfTextAtSize(label, size);
    const x =
      position === "bottom-center"
        ? (width - tw) / 2
        : Math.max(20, width - tw - 28);
    const y = position === "top-right" ? height - 28 : 22;
    page.drawText(label, {
      x,
      y,
      size,
      font,
      color: rgb(0.25, 0.25, 0.28),
    });
  });

  return await doc.save({ useObjectStreams: true });
}

export async function addWatermarkBytes(
  pdfBytes: Uint8Array,
  text: string,
  options: { opacity?: number; color?: string; diagonal?: boolean } = {}
): Promise<Uint8Array> {
  const clean = text.trim();
  if (!clean) throw new Error("Enter watermark text.");
  const { PDFDocument, degrees } = await import("pdf-lib");
  const doc = await PDFDocument.load(pdfBytes);
  const stamp = await renderTextStampPng(clean, {
    fontSizePx: 72,
    bold: true,
    color: options.color || "#64748B",
    opacity: options.opacity ?? 0.24,
  });
  const img = await doc.embedPng(stamp.pngBytes);

  for (const page of doc.getPages()) {
    const { width, height } = page.getSize();
    const targetW = width * 0.68;
    const ratio = targetW / stamp.width;
    const targetH = stamp.height * ratio;
    page.drawImage(img, {
      x: (width - targetW) / 2,
      y: (height - targetH) / 2,
      width: targetW,
      height: targetH,
      rotate: options.diagonal === false ? degrees(0) : degrees(32),
    });
  }
  return await doc.save({ useObjectStreams: true });
}

export async function applyOverlayAnnotationsBytes(
  pdfBytes: Uint8Array,
  annotations: PdfOverlayAnnotation[]
): Promise<Uint8Array> {
  const { PDFDocument, StandardFonts, rgb } = await import("pdf-lib");
  const doc = await PDFDocument.load(pdfBytes);
  const pages = doc.getPages();
  const noteFont = await doc.embedFont(StandardFonts.HelveticaBold);

  for (const ann of annotations) {
    const page = pages[ann.pageIndex];
    if (!page) continue;
    const { width, height } = page.getSize();

    if (ann.kind === "text") {
      if (!ann.text.trim()) continue;
      // Uses HarfBuzz/canvas shaping so Urdu Nastaliq & Arabic render properly joined!
      const stamp = await renderTextStampPng(ann.text, {
        fontSizePx: Math.max(18, Math.round(ann.fontSize * 2.2)),
        color: ann.color || "#111827",
      });
      const img = await doc.embedPng(stamp.pngBytes);
      const drawW = Math.min(width * 0.8, stamp.width / 2.2);
      const drawH = drawW * (stamp.height / stamp.width);
      const x = Math.max(8, Math.min(width - drawW - 8, ann.xPct * width));
      const y = Math.max(8, Math.min(height - drawH - 8, (1 - ann.yPct) * height - drawH));
      page.drawImage(img, { x, y, width: drawW, height: drawH });
    } else if (ann.kind === "image" || ann.kind === "signature" || ann.kind === "drawing") {
      const bytes = dataUrlToBytes(ann.dataUrl);
      const kind = isSupportedImageHeader(bytes);
      const embedded =
        kind === "jpg" ? await doc.embedJpg(bytes) : await doc.embedPng(bytes);
      if (ann.kind === "drawing") {
        page.drawImage(embedded, { x: 0, y: 0, width, height });
      } else {
        const drawW = Math.min(width * 0.9, Math.max(36, ann.widthPct * width));
        const drawH = drawW * (embedded.height / embedded.width);
        const x = Math.max(0, Math.min(width - drawW, ann.xPct * width));
        const y = Math.max(0, Math.min(height - drawH, (1 - ann.yPct) * height - drawH));
        page.drawImage(embedded, { x, y, width: drawW, height: drawH });
      }
    } else if (ann.kind === "highlight") {
      const c = hexToRgb01(ann.color || "#F5B942");
      const rw = Math.max(20, ann.widthPct * width);
      const rh = Math.max(12, ann.heightPct * height);
      page.drawRectangle({
        x: Math.max(0, Math.min(width - rw, ann.xPct * width)),
        y: Math.max(0, Math.min(height - rh, (1 - ann.yPct) * height - rh)),
        width: rw,
        height: rh,
        color: rgb(c.r, c.g, c.b),
        opacity: 0.34,
      });
    } else if (ann.kind === "note") {
      const clean = ann.text.trim();
      if (!clean) continue;
      const boxW = Math.min(width * 0.6, 220);
      const boxH = 54;
      const x = Math.max(10, Math.min(width - boxW - 10, ann.xPct * width));
      const y = Math.max(10, Math.min(height - boxH - 10, (1 - ann.yPct) * height - boxH));
      page.drawRectangle({
        x,
        y,
        width: boxW,
        height: boxH,
        color: rgb(0.99, 0.95, 0.72),
        borderColor: rgb(0.85, 0.65, 0.12),
        borderWidth: 1,
      });
      const stamp = await renderTextStampPng(clean.slice(0, 140), {
        fontSizePx: 22,
        color: "#1F2937",
        maxWidthPx: 420,
      });
      const img = await doc.embedPng(stamp.pngBytes);
      const dw = Math.min(boxW - 12, stamp.width / 2);
      const dh = Math.min(boxH - 18, dw * (stamp.height / stamp.width));
      page.drawImage(img, { x: x + 6, y: y + 6, width: dw, height: dh });
      page.drawText("Note", {
        x: x + 6,
        y: y + boxH - 11,
        size: 7,
        font: noteFont,
        color: rgb(0.55, 0.4, 0.05),
      });
    }
  }

  return await doc.save({ useObjectStreams: true });
}

export async function listPdfFormFields(
  pdfBytes: Uint8Array
): Promise<PdfFormFieldInfo[]> {
  const {
    PDFDocument,
    PDFTextField,
    PDFCheckBox,
    PDFDropdown,
    PDFRadioGroup,
  } = await import("pdf-lib");
  const doc = await PDFDocument.load(pdfBytes);
  const form = doc.getForm();
  const fields = form.getFields();
  return fields.map((f) => {
    const name = f.getName();
    if (f instanceof PDFTextField) {
      return { name, type: "text", value: f.getText() || "" };
    }
    if (f instanceof PDFCheckBox) {
      return { name, type: "checkbox", value: f.isChecked() };
    }
    if (f instanceof PDFDropdown) {
      return {
        name,
        type: "dropdown",
        value: f.getSelected()[0] || "",
        options: f.getOptions(),
      };
    }
    if (f instanceof PDFRadioGroup) {
      return {
        name,
        type: "radio",
        value: f.getSelected() || "",
        options: f.getOptions(),
      };
    }
    return { name, type: "other", value: "" };
  });
}

export async function fillPdfFormFieldsBytes(
  pdfBytes: Uint8Array,
  values: Record<string, string | boolean>
): Promise<Uint8Array> {
  const {
    PDFDocument,
    PDFTextField,
    PDFCheckBox,
    PDFDropdown,
    PDFRadioGroup,
  } = await import("pdf-lib");
  const doc = await PDFDocument.load(pdfBytes);
  const form = doc.getForm();
  for (const field of form.getFields()) {
    const name = field.getName();
    if (!(name in values)) continue;
    const val = values[name];
    if (field instanceof PDFTextField && typeof val === "string") {
      field.setText(val);
    } else if (field instanceof PDFCheckBox && typeof val === "boolean") {
      if (val) field.check();
      else field.uncheck();
    } else if (field instanceof PDFDropdown && typeof val === "string" && val) {
      field.select(val);
    } else if (field instanceof PDFRadioGroup && typeof val === "string" && val) {
      field.select(val);
    }
  }
  return await doc.save({ useObjectStreams: true });
}

export async function compressPdfBytes(
  pdfBytes: Uint8Array,
  level: "lossless" | "balanced" | "small",
  options: { signal?: AbortSignal; onProgress?: ProgressFn } = {}
): Promise<{ bytes: Uint8Array; beforeBytes: number; afterBytes: number }> {
  const beforeBytes = pdfBytes.byteLength;
  const { PDFDocument } = await import("pdf-lib");

  if (level === "lossless") {
    options.onProgress?.(40, "Re-packing PDF object streams...");
    const doc = await PDFDocument.load(pdfBytes);
    const saved = await doc.save({ useObjectStreams: true });
    options.onProgress?.(100, "Done");
    return { bytes: saved, beforeBytes, afterBytes: saved.byteLength };
  }

  // Re-rasterize pages as compressed JPEG (reduces large scanned PDFs dramatically while staying 100% offline)
  const srcDoc = await openPdfDocumentForTool(pdfBytes);
  try {
    const outDoc = await PDFDocument.create();
    const scale = level === "small" ? 1.15 : 1.5;
    const quality = level === "small" ? 0.56 : 0.72;
    for (let p = 1; p <= srcDoc.numPages; p++) {
      assertNotAborted(options.signal);
      const page = await srcDoc.getPage(p);
      const vp0 = page.getViewport({ scale: 1 });
      const vp = page.getViewport({ scale });
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.ceil(vp.width));
      canvas.height = Math.max(1, Math.ceil(vp.height));
      const ctx = canvas.getContext("2d", { alpha: false });
      if (!ctx) throw new Error("Canvas unavailable.");
      ctx.fillStyle = "#FFFFFF";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvas, canvasContext: ctx, viewport: vp }).promise;
      const jpg = dataUrlToBytes(canvas.toDataURL("image/jpeg", quality));
      canvas.width = 0;
      canvas.height = 0;
      const embedded = await outDoc.embedJpg(jpg);
      const outPage = outDoc.addPage([vp0.width, vp0.height]);
      outPage.drawImage(embedded, {
        x: 0,
        y: 0,
        width: vp0.width,
        height: vp0.height,
      });
      options.onProgress?.(
        Math.round((p / Math.max(1, srcDoc.numPages)) * 92),
        `Compressing page ${p} of ${srcDoc.numPages}`
      );
    }
    const saved = await outDoc.save({ useObjectStreams: true });
    options.onProgress?.(100, "Done");
    return { bytes: saved, beforeBytes, afterBytes: saved.byteLength };
  } finally {
    await closePdfDocumentSafe(srcDoc);
  }
}
