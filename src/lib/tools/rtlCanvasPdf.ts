import { PDFDocument } from "pdf-lib";
import {
  assertNotAborted,
  detectTextDirection,
  hasRtlScript,
  isUrduScript,
} from "./fileValidation";

export interface StyledTextBlock {
  text: string;
  isHeading?: boolean;
  align?: "auto" | "left" | "right" | "center";
  fontSize?: number;
  color?: string;
}

export interface StyledTableMerge {
  s: { r: number; c: number };
  e: { r: number; c: number };
}

export interface StyledBorderSide {
  width: number;
  color: string;
}

export interface StyledTableCell {
  bold?: boolean;
  italic?: boolean;
  textColor?: string;
  fillColor?: string;
  fontSizePt?: number;
  hAlign?: "left" | "center" | "right";
  wrapText?: boolean;
  borders?: {
    top?: StyledBorderSide;
    right?: StyledBorderSide;
    bottom?: StyledBorderSide;
    left?: StyledBorderSide;
  };
}

export interface StyledTableData {
  title?: string;
  rows: string[][];
  colCount?: number;
  colWidthsPt?: number[];
  rowHeightsPt?: number[];
  merges?: StyledTableMerge[];
  cellStyles?: Record<string, StyledTableCell>;
  isRtlSheet?: boolean;
}

let fontsEnsured = false;

export async function ensureBundledFontsLoaded(): Promise<void> {
  if (fontsEnsured || typeof document === "undefined" || !("fonts" in document)) {
    return;
  }
  try {
    await Promise.allSettled([
      document.fonts.load('16px "Noto Nastaliq Urdu"'),
      document.fonts.load('16px "Noto Naskh Arabic"'),
      document.fonts.load('16px "Lora"'),
    ]);
    fontsEnsured = true;
  } catch {
    // Graceful fallback to system fonts
  }
}

export function pickFontFamilyForText(text: string): string {
  if (isUrduScript(text)) {
    return '"Noto Nastaliq Urdu", "Noto Naskh Arabic", serif';
  }
  if (hasRtlScript(text)) {
    return '"Noto Naskh Arabic", "Noto Nastaliq Urdu", serif';
  }
  return '"Lora", "Inter", system-ui, sans-serif';
}

function wrapCanvasLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string[] {
  const rawParagraphs = text.split(/\r?\n/);
  const result: string[] = [];

  for (const para of rawParagraphs) {
    const trimmed = para.trim();
    if (!trimmed) {
      result.push("");
      continue;
    }
    const words = trimmed.split(/\s+/);
    let current = "";
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (ctx.measureText(candidate).width <= maxWidth) {
        current = candidate;
      } else {
        if (current) result.push(current);
        if (ctx.measureText(word).width > maxWidth) {
          let chunk = "";
          for (const ch of Array.from(word)) {
            if (ctx.measureText(chunk + ch).width > maxWidth && chunk) {
              result.push(chunk);
              chunk = ch;
            } else {
              chunk += ch;
            }
          }
          current = chunk;
        } else {
          current = word;
        }
      }
    }
    if (current) result.push(current);
  }
  return result;
}

export async function renderBlocksToPdfBytes(
  blocks: StyledTextBlock[],
  options: {
    pageWidthPt?: number;
    pageHeightPt?: number;
    marginPt?: number;
    scale?: number;
    signal?: AbortSignal;
    onProgress?: (pct: number, label: string) => void;
  } = {}
): Promise<Uint8Array> {
  await ensureBundledFontsLoaded();
  const pageW = options.pageWidthPt ?? 595.28; // A4
  const pageH = options.pageHeightPt ?? 841.89;
  const margin = options.marginPt ?? 44;
  const scale = options.scale ?? 2;

  const canvasW = Math.round(pageW * scale);
  const canvasH = Math.round(pageH * scale);
  const padX = Math.round(margin * scale);
  const padY = Math.round(margin * scale);
  const usableW = canvasW - padX * 2;
  const usableH = canvasH - padY * 2;

  const pdfDoc = await PDFDocument.create();
  let canvas = document.createElement("canvas");
  canvas.width = canvasW;
  canvas.height = canvasH;
  let ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) throw new Error("Canvas rendering unavailable on this device.");

  const resetPage = () => {
    ctx!.fillStyle = "#FFFFFF";
    ctx!.fillRect(0, 0, canvasW, canvasH);
    ctx!.textBaseline = "top";
  };

  resetPage();
  let cursorY = padY;
  let pageCount = 0;

  const flushPage = async () => {
    const dataUrl = canvas.toDataURL("image/jpeg", 0.92);
    const bytes = dataUrlToBytes(dataUrl);
    const img = await pdfDoc.embedJpg(bytes);
    const page = pdfDoc.addPage([pageW, pageH]);
    page.drawImage(img, { x: 0, y: 0, width: pageW, height: pageH });
    pageCount++;
    resetPage();
    cursorY = padY;
  };

  const total = Math.max(1, blocks.length);
  for (let i = 0; i < blocks.length; i++) {
    assertNotAborted(options.signal);
    const block = blocks[i];
    const dir = detectTextDirection(block.text);
    const rtl = dir === "rtl";
    const fontFamily = pickFontFamilyForText(block.text);
    const baseSize = (block.fontSize ?? (block.isHeading ? 16 : 11.5)) * scale;
    const isUrdu = isUrduScript(block.text);
    const lineHeight = Math.round(baseSize * (isUrdu ? 2.55 : rtl ? 1.9 : 1.55));
    const weight = block.isHeading ? "700" : "400";

    ctx.font = `${weight} ${baseSize}px ${fontFamily}`;
    ctx.direction = dir;
    ctx.fillStyle = block.color || "#18181B";

    const align =
      block.align && block.align !== "auto"
        ? block.align
        : rtl
          ? "right"
          : "left";
    ctx.textAlign = align;
    const anchorX =
      align === "center"
        ? canvasW / 2
        : align === "right"
          ? canvasW - padX
          : padX;

    const lines = wrapCanvasLines(ctx, block.text, usableW);
    for (const line of lines) {
      if (cursorY + lineHeight > padY + usableH && cursorY > padY) {
        await flushPage();
        ctx.font = `${weight} ${baseSize}px ${fontFamily}`;
        ctx.direction = dir;
        ctx.textAlign = align;
        ctx.fillStyle = block.color || "#18181B";
      }
      if (line) {
        ctx.fillText(line, anchorX, cursorY);
      }
      cursorY += lineHeight;
    }

    cursorY += Math.round((block.isHeading ? 10 : 6) * scale);
    if (options.onProgress && (i % 5 === 0 || i === total - 1)) {
      options.onProgress(
        Math.round(((i + 1) / total) * 90),
        `Laying out block ${i + 1} of ${total}`
      );
    }
  }

  if (cursorY > padY || pageCount === 0) {
    await flushPage();
  }

  canvas.width = 0;
  canvas.height = 0;
  return await pdfDoc.save({ useObjectStreams: true });
}

export async function renderTablesToPdfBytes(
  tables: StyledTableData[],
  options: {
    landscape?: boolean;
    fitToWidth?: boolean;
    signal?: AbortSignal;
    onProgress?: (pct: number, label: string) => void;
  } = {}
): Promise<Uint8Array> {
  await ensureBundledFontsLoaded();
  const pdfDoc = await PDFDocument.create();
  const margin = 28;
  const scale = 2;

  for (let tIdx = 0; tIdx < tables.length; tIdx++) {
    assertNotAborted(options.signal);
    const tbl = tables[tIdx];
    const rowCount = Math.max(1, tbl.rows.length);
    const colCount = Math.max(1, tbl.colCount ?? Math.max(1, ...tbl.rows.map((r) => r.length)));
    const rawColWidths =
      tbl.colWidthsPt && tbl.colWidthsPt.length >= colCount
        ? tbl.colWidthsPt.slice(0, colCount)
        : Array.from({ length: colCount }, () => 78);
    const totalNaturalW = rawColWidths.reduce((s, w) => s + Math.max(24, w), 0);

    // Choose landscape automatically for wide sheets
    const landscape = options.landscape ?? (totalNaturalW > 520 || colCount >= 6);
    const pageW = landscape ? 841.89 : 595.28;
    const pageH = landscape ? 595.28 : 841.89;
    const availW = pageW - margin * 2;

    // Fit wide sheets proportionally to page width so columns never clip
    const fitRatio =
      options.fitToWidth !== false && totalNaturalW > availW
        ? availW / totalNaturalW
        : totalNaturalW < availW
          ? Math.min(1.08, availW / totalNaturalW)
          : 1;
    const colWidthsPt = rawColWidths.map((w) => Math.max(18, w * fitRatio));
    const tableWidthPt = colWidthsPt.reduce((s, w) => s + w, 0);

    // Precompute column X offsets (visual RTL or LTR)
    const isRtlSheet =
      tbl.isRtlSheet ??
      detectTextDirection(tbl.rows.flat().slice(0, 30).join(" ")) === "rtl";
    const colXPt: number[] = new Array(colCount);
    let runX = margin;
    if (isRtlSheet) {
      for (let c = colCount - 1; c >= 0; c--) {
        colXPt[c] = runX;
        runX += colWidthsPt[c];
      }
    } else {
      for (let c = 0; c < colCount; c++) {
        colXPt[c] = runX;
        runX += colWidthsPt[c];
      }
    }

    // Build merge lookup maps
    const mergeMaster = new Map<string, { rSpan: number; cSpan: number }>();
    const mergeHidden = new Set<string>();
    for (const m of tbl.merges || []) {
      const sr = Math.max(0, m.s.r);
      const sc = Math.max(0, m.s.c);
      const er = Math.min(rowCount - 1, m.e.r);
      const ec = Math.min(colCount - 1, m.e.c);
      if (er === sr && ec === sc) continue;
      mergeMaster.set(`${sr},${sc}`, { rSpan: er - sr + 1, cSpan: ec - sc + 1 });
      for (let r = sr; r <= er; r++) {
        for (let c = sc; c <= ec; c++) {
          if (r !== sr || c !== sc) mergeHidden.add(`${r},${c}`);
        }
      }
    }

    const canvasW = Math.round(pageW * scale);
    const canvasH = Math.round(pageH * scale);
    const canvas = document.createElement("canvas");
    canvas.width = canvasW;
    canvas.height = canvasH;
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) throw new Error("Canvas rendering unavailable on this device.");

    const clearCanvas = () => {
      ctx.fillStyle = "#FFFFFF";
      ctx.fillRect(0, 0, canvasW, canvasH);
    };

    const commitPage = async () => {
      const img = await pdfDoc.embedJpg(dataUrlToBytes(canvas.toDataURL("image/jpeg", 0.92)));
      const page = pdfDoc.addPage([pageW, pageH]);
      page.drawImage(img, { x: 0, y: 0, width: pageW, height: pageH });
      clearCanvas();
    };

    const rowHeightPt = (r: number): number => {
      const base = tbl.rowHeightsPt?.[r] ?? 20;
      return Math.max(15, base * Math.max(0.75, Math.min(1.05, fitRatio)));
    };

    const drawCell = (r: number, c: number, topYPt: number, hPt: number, customMasterSpan?: { rSpan: number; cSpan: number }) => {
      if (mergeHidden.has(`${r},${c}`)) return;
      const span = customMasterSpan || mergeMaster.get(`${r},${c}`);
      const cSpan = span?.cSpan ?? 1;
      const rSpan = span?.rSpan ?? 1;

      let cellXPt = colXPt[c];
      let cellWPt = 0;
      let cellHPt = hPt;
      if (cSpan > 1) {
        let minX = colXPt[c];
        let maxX = colXPt[c] + colWidthsPt[c];
        for (let k = c + 1; k < Math.min(colCount, c + cSpan); k++) {
          minX = Math.min(minX, colXPt[k]);
          maxX = Math.max(maxX, colXPt[k] + colWidthsPt[k]);
        }
        cellXPt = minX;
        cellWPt = maxX - minX;
      } else {
        cellWPt = colWidthsPt[c];
      }
      if (rSpan > 1 && !customMasterSpan) {
        cellHPt = 0;
        for (let kr = r; kr < Math.min(rowCount, r + rSpan); kr++) {
          cellHPt += rowHeightPt(kr);
        }
      }

      const x = cellXPt * scale;
      const y = topYPt * scale;
      const w = cellWPt * scale;
      const h = cellHPt * scale;

      const style = tbl.cellStyles?.[`${r},${c}`];
      const cellVal = String(tbl.rows[r]?.[c] ?? "");
      const isHeader = r === 0 && !tbl.cellStyles;

      // Background fill
      const fill = style?.fillColor || (isHeader ? "#E6F4F2" : r % 2 === 1 && !tbl.cellStyles ? "#FAF9F6" : undefined);
      if (fill) {
        ctx.fillStyle = fill;
        ctx.fillRect(x, y, w, h);
      }

      // Cell borders (exact if present, subtle gridline otherwise)
      const b = style?.borders;
      const drawSide = (x1: number, y1: number, x2: number, y2: number, side?: StyledBorderSide, fallback = true) => {
        if (!side && !fallback) return;
        ctx.beginPath();
        ctx.strokeStyle = side?.color || "#D6D3CB";
        ctx.lineWidth = Math.max(0.75, (side?.width ?? 0.45) * scale);
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
      };
      drawSide(x, y, x + w, y, b?.top, true);
      drawSide(x + w, y, x + w, y + h, b?.right, true);
      drawSide(x, y + h, x + w, y + h, b?.bottom, true);
      drawSide(x, y, x, y + h, b?.left, true);

      if (!cellVal) return;

      const dir = detectTextDirection(cellVal);
      const isUrdu = isUrduScript(cellVal);
      const basePt = (style?.fontSizePt ?? (isHeader ? 9.5 : 9)) * Math.max(0.62, Math.min(1.0, fitRatio));
      const fontPx = Math.max(5.8, basePt) * scale;
      const weight = style?.bold || isHeader ? "700" : "400";
      const italic = style?.italic ? "italic " : "";
      ctx.font = `${italic}${weight} ${fontPx}px ${pickFontFamilyForText(cellVal)}`;
      ctx.fillStyle = style?.textColor || "#18181B";
      ctx.direction = dir;

      const align =
        style?.hAlign ||
        (dir === "rtl" ? "right" : /^-?[\d,.%$]+$/.test(cellVal.trim()) ? "right" : "left");
      ctx.textAlign = align;
      ctx.textBaseline = "middle";

      const padX = Math.max(2.5, 4 * fitRatio) * scale;
      const innerW = Math.max(8, w - padX * 2);
      const anchorX =
        align === "center" ? x + w / 2 : align === "right" ? x + w - padX : x + padX;

      ctx.save();
      ctx.beginPath();
      ctx.rect(x + 1, y + 1, Math.max(1, w - 2), Math.max(1, h - 2));
      ctx.clip();

      if (style?.wrapText || cellVal.includes("\n") || (isUrdu && cellVal.length > 18)) {
        const lines = wrapCanvasLines(ctx, cellVal, innerW);
        const lh = fontPx * (isUrdu ? 1.85 : 1.25);
        const startY = y + Math.max(lh / 2 + 2, (h - (lines.length - 1) * lh) / 2);
        lines.forEach((ln, li) => {
          ctx.fillText(ln, anchorX, startY + li * lh);
        });
      } else {
        ctx.fillText(cellVal, anchorX, y + h / 2);
      }
      ctx.restore();
    };

    clearCanvas();
    let cursorYPt = margin;

    const drawSheetHeader = () => {
      if (!tbl.title) return;
      const dir = detectTextDirection(tbl.title);
      ctx.font = `700 ${13 * scale}px ${pickFontFamilyForText(tbl.title)}`;
      ctx.direction = dir;
      ctx.fillStyle = "#0F766E";
      ctx.textAlign = dir === "rtl" ? "right" : "left";
      ctx.textBaseline = "middle";
      ctx.fillText(
        tbl.title,
        dir === "rtl" ? (margin + tableWidthPt) * scale : margin * scale,
        (cursorYPt + 10) * scale
      );
      cursorYPt += 24;
    };

    drawSheetHeader();

    for (let r = 0; r < rowCount; r++) {
      assertNotAborted(options.signal);
      const hPt = rowHeightPt(r);
      if (cursorYPt + hPt > pageH - margin && cursorYPt > margin + 24) {
        await commitPage();
        cursorYPt = margin;
        drawSheetHeader();
        // Repeat first row if not merged vertically past row 0
        if (r > 0 && rowCount > 2) {
          const hdrH = rowHeightPt(0);
          for (let c = 0; c < colCount; c++) {
            const m = mergeMaster.get(`0,${c}`);
            drawCell(0, c, cursorYPt, hdrH, m && m.rSpan === 1 ? m : undefined);
          }
          cursorYPt += hdrH;
        }
      }
      for (let c = 0; c < colCount; c++) {
        drawCell(r, c, cursorYPt, hPt);
      }
      cursorYPt += hPt;
    }

    await commitPage();
    canvas.width = 0;
    canvas.height = 0;

    options.onProgress?.(
      Math.round(((tIdx + 1) / Math.max(1, tables.length)) * 92),
      `Rendered sheet ${tIdx + 1} of ${tables.length}`
    );
  }

  if (pdfDoc.getPageCount() === 0) {
    pdfDoc.addPage([595.28, 841.89]);
  }
  return await pdfDoc.save({ useObjectStreams: true });
}

export async function renderTextStampPng(
  text: string,
  options: {
    fontSizePx?: number;
    color?: string;
    opacity?: number;
    bold?: boolean;
    maxWidthPx?: number;
  } = {}
): Promise<{ pngBytes: Uint8Array; width: number; height: number }> {
  await ensureBundledFontsLoaded();
  const fontSize = options.fontSizePx ?? 36;
  const dir = detectTextDirection(text);
  const family = pickFontFamilyForText(text);
  const isUrdu = isUrduScript(text);
  const lineH = Math.round(fontSize * (isUrdu ? 2.5 : dir === "rtl" ? 1.8 : 1.35));

  const measure = document.createElement("canvas");
  const mCtx = measure.getContext("2d");
  if (!mCtx) throw new Error("Canvas unavailable.");
  mCtx.font = `${options.bold ? "700" : "500"} ${fontSize}px ${family}`;
  mCtx.direction = dir;
  const maxW = options.maxWidthPx ?? 1400;
  const lines = wrapCanvasLines(mCtx, text, maxW);
  const longest = Math.max(
    40,
    ...lines.map((l) => Math.ceil(mCtx.measureText(l || " ").width))
  );
  const pad = Math.round(fontSize * 0.45);
  const width = Math.min(maxW + pad * 2, longest + pad * 2);
  const height = Math.max(lineH + pad * 2, lines.length * lineH + pad * 2);

  measure.width = width;
  measure.height = height;
  const ctx = measure.getContext("2d");
  if (!ctx) throw new Error("Canvas unavailable.");
  ctx.clearRect(0, 0, width, height);
  ctx.globalAlpha = options.opacity ?? 1;
  ctx.fillStyle = options.color ?? "#111827";
  ctx.font = `${options.bold ? "700" : "500"} ${fontSize}px ${family}`;
  ctx.direction = dir;
  ctx.textBaseline = "middle";
  ctx.textAlign = dir === "rtl" ? "right" : "left";
  const x = dir === "rtl" ? width - pad : pad;

  lines.forEach((line, idx) => {
    ctx.fillText(line, x, pad + idx * lineH + lineH / 2);
  });

  const pngBytes = dataUrlToBytes(measure.toDataURL("image/png"));
  measure.width = 0;
  measure.height = 0;
  return { pngBytes, width, height };
}

export function dataUrlToBytes(dataUrl: string): Uint8Array {
  const b64 = dataUrl.includes(",") ? dataUrl.split(",")[1] : dataUrl;
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export function bytesToDataUrl(bytes: Uint8Array, mime: string): string {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return `data:${mime};base64,${btoa(bin)}`;
}
