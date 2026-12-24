import {
  assertNotAborted,
  detectTextDirection,
  hasRtlScript,
  isSupportedImageHeader,
  isUrduScript,
  parsePageRange,
  validateToolFileBytes,
} from "./fileValidation";
import {
  bytesToDataUrl,
  dataUrlToBytes,
  renderBlocksToPdfBytes,
  renderTablesToPdfBytes,
  type StyledTextBlock,
} from "./rtlCanvasPdf";

export type ProgressFn = (pct: number, label: string) => void;

export interface ExtractedPdfPageLines {
  pageNumber: number;
  width: number;
  height: number;
  lines: Array<{
    text: string;
    isRtl: boolean;
    cells: string[];
  }>;
}

export async function closePdfDocumentSafe(doc: unknown): Promise<void> {
  if (!doc || typeof doc !== "object") return;
  const d = doc as {
    destroy?: () => Promise<void>;
    cleanup?: () => Promise<void>;
  };
  try {
    if (typeof d.destroy === "function") await d.destroy();
    else if (typeof d.cleanup === "function") await d.cleanup();
  } catch {
    // Ignore teardown errors
  }
}

export async function openPdfDocumentForTool(
  bytes: Uint8Array,
  password?: string
) {
  // Single shared PDF.js instance & Vite-hashed worker from src/lib/pdfConfig.ts
  const { ensurePdfWorker, getPdfAssetParams, pdfjsLib } = await import(
    "../pdfConfig"
  );
  await ensurePdfWorker();
  const task = pdfjsLib.getDocument({
    data: bytes.slice(),
    ...(password ? { password } : {}),
    ...getPdfAssetParams(),
  });
  return await task.promise;
}

export function isPdfPasswordError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const name = (err as { name?: string }).name || "";
  const msg = String((err as { message?: string }).message || "");
  return name === "PasswordException" || /password/i.test(msg);
}

/**
 * Pure line/table grouping helper (also exported for Node unit tests!).
 * Sorts RTL lines right-to-left and LTR lines left-to-right.
 */
export function groupTextItemsIntoLines(
  items: Array<{ str: string; x: number; y: number; width?: number }>
): Array<{ text: string; isRtl: boolean; cells: string[] }> {
  const nonEmpty = items.filter((it) => (it.str || "").trim().length > 0);
  if (nonEmpty.length === 0) return [];

  // Sort top-to-bottom by Y descending
  const sortedY = [...nonEmpty].sort((a, b) => b.y - a.y);
  const rows: Array<{ avgY: number; items: typeof nonEmpty }> = [];
  for (const item of sortedY) {
    const target = rows.find((r) => Math.abs(r.avgY - item.y) <= 6);
    if (target) {
      target.items.push(item);
      target.avgY =
        (target.avgY * (target.items.length - 1) + item.y) / target.items.length;
    } else {
      rows.push({ avgY: item.y, items: [item] });
    }
  }

  return rows.map((row) => {
    const joinedRough = row.items.map((i) => i.str).join(" ");
    const isRtl = detectTextDirection(joinedRough) === "rtl";
    const ordered = [...row.items].sort((a, b) =>
      isRtl ? b.x - a.x : a.x - b.x
    );
    const cells: string[] = [];
    let currentCell = "";
    for (let i = 0; i < ordered.length; i++) {
      const it = ordered[i];
      const prev = i > 0 ? ordered[i - 1] : null;
      if (prev) {
        const gap = isRtl
          ? prev.x - (it.x + (it.width || 0))
          : it.x - (prev.x + (prev.width || 0));
        if (gap > 24) {
          if (currentCell.trim()) cells.push(currentCell.trim());
          currentCell = it.str;
          continue;
        }
        currentCell += gap > 2 ? ` ${it.str}` : it.str;
      } else {
        currentCell = it.str;
      }
    }
    if (currentCell.trim()) cells.push(currentCell.trim());
    return {
      text: cells.join(" ").replace(/\s+/g, " ").trim(),
      isRtl,
      cells,
    };
  });
}

async function extractStructuredPdfPages(
  bytes: Uint8Array,
  options: {
    password?: string;
    pageNumbers?: number[];
    signal?: AbortSignal;
    onProgress?: ProgressFn;
  }
): Promise<ExtractedPdfPageLines[]> {
  const doc = await openPdfDocumentForTool(bytes, options.password);
  try {
    const pagesToRead =
      options.pageNumbers && options.pageNumbers.length > 0
        ? options.pageNumbers.filter((p) => p >= 1 && p <= doc.numPages)
        : Array.from({ length: doc.numPages }, (_, i) => i + 1);

    const out: ExtractedPdfPageLines[] = [];
    for (let i = 0; i < pagesToRead.length; i++) {
      assertNotAborted(options.signal);
      const pNum = pagesToRead[i];
      const page = await doc.getPage(pNum);
      const viewport = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      const rawItems: Array<{ str: string; x: number; y: number; width?: number }> = [];
      for (const item of content.items as Array<Record<string, unknown>>) {
        if (typeof item.str === "string" && Array.isArray(item.transform)) {
          rawItems.push({
            str: item.str,
            x: Number(item.transform[4] || 0),
            y: Number(item.transform[5] || 0),
            width: Number(item.width || 0),
          });
        }
      }
      out.push({
        pageNumber: pNum,
        width: viewport.width,
        height: viewport.height,
        lines: groupTextItemsIntoLines(rawItems),
      });
      options.onProgress?.(
        Math.round(((i + 1) / Math.max(1, pagesToRead.length)) * 65),
        `Reading PDF page ${pNum} of ${doc.numPages}`
      );
    }
    return out;
  } finally {
    await closePdfDocumentSafe(doc);
  }
}

export async function buildDocxBytesFromPages(
  pages: Array<{ title?: string; lines: string[] }>,
  onProgress?: ProgressFn
): Promise<Uint8Array> {
  const docx = await import("docx");
  const children: InstanceType<typeof docx.Paragraph>[] = [];

  for (let i = 0; i < pages.length; i++) {
    const page = pages[i];
    if (page.title) {
      const rtl = detectTextDirection(page.title) === "rtl";
      const urdu = isUrduScript(page.title);
      children.push(
        new docx.Paragraph({
          heading: docx.HeadingLevel.HEADING_2,
          bidirectional: rtl,
          alignment: rtl ? docx.AlignmentType.RIGHT : docx.AlignmentType.LEFT,
          pageBreakBefore: i > 0,
          children: [
            new docx.TextRun({
              text: page.title,
              bold: true,
              rightToLeft: rtl,
              font: urdu
                ? "Noto Nastaliq Urdu"
                : rtl
                  ? "Noto Naskh Arabic"
                  : "Calibri",
              size: 28,
            }),
          ],
        })
      );
    } else if (i > 0) {
      children.push(
        new docx.Paragraph({ pageBreakBefore: true, children: [] })
      );
    }

    for (const rawLine of page.lines) {
      const line = rawLine.trim();
      if (!line) {
        children.push(new docx.Paragraph({ children: [] }));
        continue;
      }
      const rtl = detectTextDirection(line) === "rtl";
      const urdu = isUrduScript(line);
      children.push(
        new docx.Paragraph({
          bidirectional: rtl,
          alignment: rtl ? docx.AlignmentType.RIGHT : docx.AlignmentType.LEFT,
          spacing: { after: 120, line: urdu ? 440 : 300 },
          children: [
            new docx.TextRun({
              text: line,
              rightToLeft: rtl,
              font: urdu
                ? "Noto Nastaliq Urdu"
                : rtl
                  ? "Noto Naskh Arabic"
                  : "Calibri",
              size: urdu ? 24 : 22,
            }),
          ],
        })
      );
    }
    onProgress?.(
      70 + Math.round(((i + 1) / Math.max(1, pages.length)) * 25),
      `Building Word page ${i + 1} of ${pages.length}`
    );
  }

  const doc = new docx.Document({
    sections: [
      {
        properties: {},
        children:
          children.length > 0
            ? children
            : [new docx.Paragraph({ text: "" })],
      },
    ],
  });
  const buf = await docx.Packer.toArrayBuffer(doc);
  return new Uint8Array(buf);
}

export async function buildXlsxBytesFromSheets(
  sheets: Array<{ name: string; rows: string[][] }>
): Promise<Uint8Array> {
  const XLSX = await import("xlsx");
  const wb = XLSX.utils.book_new();
  const usedNames = new Set<string>();
  const rtlSheetIndexes: number[] = [];

  for (let i = 0; i < sheets.length; i++) {
    const sh = sheets[i];
    const baseName = (sh.name || `Sheet ${i + 1}`)
      .replace(/[\\/?*[\]:]/g, "_")
      .slice(0, 28) || `Sheet${i + 1}`;
    let finalName = baseName;
    let suffix = 2;
    while (usedNames.has(finalName)) {
      finalName = `${baseName.slice(0, 24)}_${suffix++}`;
    }
    usedNames.add(finalName);

    const rows = sh.rows.length > 0 ? sh.rows : [[""]];
    const ws = XLSX.utils.aoa_to_sheet(rows);
    const sampleText = rows.flat().slice(0, 40).join(" ");
    if (hasRtlScript(sampleText)) {
      rtlSheetIndexes.push(i + 1);
      (ws as Record<string, unknown>)["!views"] = [{ rightToLeft: true }];
    }
    XLSX.utils.book_append_sheet(wb, ws, finalName);
  }

  const out = XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
  if (rtlSheetIndexes.length === 0) {
    return new Uint8Array(out);
  }

  // SheetJS CE drops ws['!views'] on XLSX write; patch <sheetView> so Excel/LibreOffice open columns right-to-left.
  const JSZip = (await import("jszip")).default;
  const zip = await JSZip.loadAsync(out);
  for (const sheetNum of rtlSheetIndexes) {
    const entry = zip.file(`xl/worksheets/sheet${sheetNum}.xml`);
    if (!entry) continue;
    const xml = await entry.async("text");
    if (xml.includes("rightToLeft")) continue;
    const patched = xml.includes("<sheetView ")
      ? xml.replace(/<sheetView\b/, '<sheetView rightToLeft="1"')
      : xml.replace(
          /<worksheet([^>]*)>/,
          '<worksheet$1><sheetViews><sheetView workbookViewId="0" rightToLeft="1"/></sheetViews>'
        );
    zip.file(`xl/worksheets/sheet${sheetNum}.xml`, patched);
  }
  return await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
}

// ---------------------------------------------------------------------------
// 1. DOCX -> PDF (docx-preview + Android native print / web Save-as-PDF)
// ---------------------------------------------------------------------------
export async function renderDocxWithPreview(
  file: File,
  targetEl: HTMLElement
): Promise<{ pageCountEstimate: number; htmlForPrint: string }> {
  const raw = new Uint8Array(await file.arrayBuffer());
  const check = validateToolFileBytes(raw, "docx", file.name);
  if (!check.ok) throw new Error(check.error);

  const { renderAsync } = await import("docx-preview");
  targetEl.innerHTML = "";
  const styleHost = document.createElement("div");
  const bodyHost = document.createElement("div");
  targetEl.appendChild(styleHost);
  targetEl.appendChild(bodyHost);

  await renderAsync(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength), bodyHost, styleHost, {
    className: "docx",
    inWrapper: true,
    ignoreWidth: false,
    ignoreHeight: false,
    ignoreFonts: false,
    breakPages: true,
    renderHeaders: true,
    renderFooters: true,
    renderFootnotes: true,
    renderEndnotes: true,
    useBase64URL: true,
  });

  const sections = bodyHost.querySelectorAll("section.docx");
  const pageCountEstimate = Math.max(1, sections.length);

  // Build self-contained printable HTML referencing bundled offline fonts
  const htmlForPrint = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<style>
@font-face { font-family: "Noto Nastaliq Urdu"; src: url("/fonts/NotoNastaliqUrdu.ttf") format("truetype"); font-weight: 400 700; font-display: swap; }
@font-face { font-family: "Noto Naskh Arabic"; src: url("/fonts/NotoNaskhArabic.ttf") format("truetype"); font-weight: 400 700; font-display: swap; }
@font-face { font-family: "Lora"; src: url("/fonts/Lora.ttf") format("truetype"); font-weight: 400 700; font-display: swap; }
@font-face { font-family: "Outfit"; src: url("/fonts/Outfit.ttf") format("truetype"); font-weight: 100 900; font-display: swap; }
@page { margin: 8mm; }
html, body { margin: 0; padding: 0; background: #ffffff; color: #111827; font-family: "Lora", "Noto Nastaliq Urdu", "Noto Naskh Arabic", system-ui, sans-serif; }
.docx-wrapper { background: #ffffff !important; padding: 0 !important; }
.docx-wrapper > section.docx { box-shadow: none !important; margin: 0 auto !important; page-break-after: always; }
.docx-wrapper > section.docx:last-child { page-break-after: auto; }
img { max-width: 100%; height: auto; }
</style>
${styleHost.innerHTML}
</head>
<body>${bodyHost.innerHTML}</body>
</html>`;

  return { pageCountEstimate, htmlForPrint };
}

export function triggerDocxPrintToPdf(
  jobName: string,
  htmlForPrint: string,
  renderedContainer?: HTMLElement | null
): "native" | "web" {
  const win = window as unknown as {
    KitabSunoPrint?: { isSupported?: () => boolean; printHtml?: (name: string, html: string) => boolean };
  };
  if (win.KitabSunoPrint?.printHtml) {
    const ok = win.KitabSunoPrint.printHtml(jobName, htmlForPrint);
    if (ok) return "native";
  }

  // Web / Desktop browser fallback via isolated @media print root
  let printRoot = document.getElementById("ks-docx-print-root");
  if (!printRoot) {
    printRoot = document.createElement("div");
    printRoot.id = "ks-docx-print-root";
    document.body.appendChild(printRoot);
  }
  printRoot.innerHTML = renderedContainer ? renderedContainer.innerHTML : "";
  window.print();
  return "web";
}

export async function convertDocxToPdf(
  file: File,
  options: { signal?: AbortSignal; onProgress?: ProgressFn } = {}
): Promise<{ bytes: Uint8Array; previewText: string }> {
  const raw = new Uint8Array(await file.arrayBuffer());
  const check = validateToolFileBytes(raw, "docx", file.name);
  if (!check.ok) throw new Error(check.error);
  options.onProgress?.(15, "Reading Word document...");
  assertNotAborted(options.signal);

  const mammoth = await import("mammoth");
  const result = await mammoth.convertToHtml({
    arrayBuffer: raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength),
  });
  const parser = new DOMParser();
  const htmlDoc = parser.parseFromString(result.value || "", "text/html");
  const blocks: StyledTextBlock[] = [];
  const elements = Array.from(
    htmlDoc.body.querySelectorAll("h1,h2,h3,h4,p,li,tr")
  );
  if (elements.length > 0) {
    for (const el of elements) {
      const txt = (el.textContent || "").replace(/\s+/g, " ").trim();
      if (!txt) continue;
      blocks.push({
        text: txt,
        isHeading: /^H[1-4]$/.test(el.tagName),
      });
    }
  } else {
    const plain = (htmlDoc.body.textContent || "").trim();
    for (const para of plain.split(/\n+/)) {
      if (para.trim()) blocks.push({ text: para.trim() });
    }
  }
  if (blocks.length === 0) {
    blocks.push({ text: "(Empty document)" });
  }

  const bytes = await renderBlocksToPdfBytes(blocks, {
    signal: options.signal,
    onProgress: options.onProgress,
  });
  options.onProgress?.(100, "Done");
  return {
    bytes,
    previewText: blocks
      .slice(0, 6)
      .map((b) => b.text)
      .join("\n"),
  };
}

// ---------------------------------------------------------------------------
// 2. PDF -> DOCX ("exact" page images OR "editable" text/RTL paragraphs)
// ---------------------------------------------------------------------------
export async function buildExactImageDocxFromPages(
  images: Array<{ bytes: Uint8Array; widthPx: number; heightPx: number; type: "jpg" | "png" }>,
  onProgress?: ProgressFn
): Promise<Uint8Array> {
  const docx = await import("docx");
  const sections = images.map((img, i) => {
    const isLandscape = img.widthPx > img.heightPx;
    // Standard A4 in twips (1440 twips = 1 inch) and target image box in pixels (96 dpi)
    const maxWpx = isLandscape ? 1050 : 730;
    const maxHpx = isLandscape ? 720 : 1040;
    const ratio = Math.min(maxWpx / Math.max(1, img.widthPx), maxHpx / Math.max(1, img.heightPx));
    const drawW = Math.max(40, Math.round(img.widthPx * ratio));
    const drawH = Math.max(40, Math.round(img.heightPx * ratio));
    onProgress?.(
      70 + Math.round(((i + 1) / Math.max(1, images.length)) * 25),
      `Embedding page ${i + 1} of ${images.length}`
    );
    return {
      properties: {
        page: {
          margin: { top: 280, right: 280, bottom: 280, left: 280 },
          size: {
            orientation: isLandscape
              ? docx.PageOrientation.LANDSCAPE
              : docx.PageOrientation.PORTRAIT,
          },
        },
      },
      children: [
        new docx.Paragraph({
          alignment: docx.AlignmentType.CENTER,
          children: [
            new docx.ImageRun({
              type: img.type,
              data: img.bytes,
              transformation: { width: drawW, height: drawH },
            }),
          ],
        }),
      ],
    };
  });

  const doc = new docx.Document({
    sections:
      sections.length > 0
        ? sections
        : [{ properties: {}, children: [new docx.Paragraph({ text: "" })] }],
  });
  const buf = await docx.Packer.toArrayBuffer(doc);
  return new Uint8Array(buf);
}

export async function convertPdfToDocx(
  file: File,
  options: {
    mode?: "exact" | "editable";
    password?: string;
    pageRange?: string;
    signal?: AbortSignal;
    onProgress?: ProgressFn;
  } = {}
): Promise<{ bytes: Uint8Array; previewText: string; emptyTextPages: number }> {
  const raw = new Uint8Array(await file.arrayBuffer());
  const check = validateToolFileBytes(raw, "pdf", file.name);
  if (!check.ok) throw new Error(check.error);

  const mode = options.mode || "exact";
  const doc = await openPdfDocumentForTool(raw, options.password);
  const pageNumbers = parsePageRange(options.pageRange || "", doc.numPages);

  if (mode === "exact") {
    try {
      const images: Array<{ bytes: Uint8Array; widthPx: number; heightPx: number; type: "jpg" | "png" }> = [];
      for (let i = 0; i < pageNumbers.length; i++) {
        assertNotAborted(options.signal);
        const pNum = pageNumbers[i];
        const page = await doc.getPage(pNum);
        const vp = page.getViewport({ scale: 1.9 });
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.ceil(vp.width));
        canvas.height = Math.max(1, Math.ceil(vp.height));
        const ctx = canvas.getContext("2d", { alpha: false });
        if (!ctx) throw new Error("Canvas unavailable.");
        ctx.fillStyle = "#FFFFFF";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvas, canvasContext: ctx, viewport: vp }).promise;
        const jpgBytes = dataUrlToBytes(canvas.toDataURL("image/jpeg", 0.9));
        images.push({
          bytes: jpgBytes,
          widthPx: canvas.width,
          heightPx: canvas.height,
          type: "jpg",
        });
        canvas.width = 0;
        canvas.height = 0;
        options.onProgress?.(
          Math.round(((i + 1) / Math.max(1, pageNumbers.length)) * 68),
          `Rendering page ${pNum} (${i + 1}/${pageNumbers.length})`
        );
      }
      const docxBytes = await buildExactImageDocxFromPages(images, options.onProgress);
      options.onProgress?.(100, "Done");
      return {
        bytes: docxBytes,
        emptyTextPages: 0,
        previewText: `Exact look: ${images.length} page image(s) embedded in Word (not editable text).`,
      };
    } finally {
      await closePdfDocumentSafe(doc);
    }
  }

  await closePdfDocumentSafe(doc);
  const pages = await extractStructuredPdfPages(raw, {
    password: options.password,
    pageNumbers,
    signal: options.signal,
    onProgress: options.onProgress,
  });

  const emptyTextPages = pages.filter((p) => p.lines.length === 0).length;
  const docxBytes = await buildDocxBytesFromPages(
    pages.map((p) => ({
      title: pages.length > 1 ? `Page ${p.pageNumber}` : undefined,
      lines: p.lines.map((l) => l.text),
    })),
    options.onProgress
  );
  options.onProgress?.(100, "Done");
  return {
    bytes: docxBytes,
    emptyTextPages,
    previewText: pages
      .flatMap((p) => p.lines.map((l) => l.text))
      .slice(0, 10)
      .join("\n"),
  };
}

// ---------------------------------------------------------------------------
// 3. XLSX -> PDF (keeps column widths, row heights, merges, borders, fits wide sheets)
// ---------------------------------------------------------------------------
export async function convertXlsxToPdf(
  file: File,
  options: { landscape?: boolean; fitToWidth?: boolean; signal?: AbortSignal; onProgress?: ProgressFn } = {}
): Promise<{ bytes: Uint8Array; previewText: string }> {
  const raw = new Uint8Array(await file.arrayBuffer());
  const check = validateToolFileBytes(raw, "xlsx", file.name);
  if (!check.ok) throw new Error(check.error);
  options.onProgress?.(20, "Reading spreadsheet layout & styles...");
  assertNotAborted(options.signal);

  const { parseXlsxVisualTables } = await import("./xlsxStyleParser");
  const tables = await parseXlsxVisualTables(raw);

  const bytes = await renderTablesToPdfBytes(tables, {
    landscape: options.landscape,
    fitToWidth: options.fitToWidth ?? true,
    signal: options.signal,
    onProgress: options.onProgress,
  });
  options.onProgress?.(100, "Done");
  return {
    bytes,
    previewText: `${tables.length} sheet(s): ${tables.map((t) => t.title).join(", ")}`,
  };
}

// ---------------------------------------------------------------------------
// 4. PDF -> XLSX
// ---------------------------------------------------------------------------
export async function convertPdfToXlsx(
  file: File,
  options: {
    password?: string;
    pageRange?: string;
    signal?: AbortSignal;
    onProgress?: ProgressFn;
  } = {}
): Promise<{ bytes: Uint8Array; previewText: string }> {
  const raw = new Uint8Array(await file.arrayBuffer());
  const check = validateToolFileBytes(raw, "pdf", file.name);
  if (!check.ok) throw new Error(check.error);
  const doc = await openPdfDocumentForTool(raw, options.password);
  const pageNumbers = parsePageRange(options.pageRange || "", doc.numPages);
  await closePdfDocumentSafe(doc);

  const pages = await extractStructuredPdfPages(raw, {
    password: options.password,
    pageNumbers,
    signal: options.signal,
    onProgress: options.onProgress,
  });

  options.onProgress?.(85, "Building Excel workbook...");
  const bytes = await buildXlsxBytesFromSheets(
    pages.map((p) => ({
      name: `Page_${p.pageNumber}`,
      rows: p.lines.map((l) => (l.cells.length > 0 ? l.cells : [l.text])),
    }))
  );
  options.onProgress?.(100, "Done");
  return {
    bytes,
    previewText: `${pages.length} sheet(s) extracted from PDF.`,
  };
}

// ---------------------------------------------------------------------------
// 5. PPTX -> PDF (Beta: preserves slide size, backgrounds, positions, colors, images)
// ---------------------------------------------------------------------------
export async function convertPptxToPdf(
  file: File,
  options: { signal?: AbortSignal; onProgress?: ProgressFn } = {}
): Promise<{ bytes: Uint8Array; previewText: string }> {
  const raw = new Uint8Array(await file.arrayBuffer());
  const check = validateToolFileBytes(raw, "pptx", file.name);
  if (!check.ok) throw new Error(check.error);
  options.onProgress?.(12, "Reading PowerPoint slides...");
  assertNotAborted(options.signal);

  const { renderPptxFileToPdfBytes } = await import("./pptxRenderer");
  const out = await renderPptxFileToPdfBytes(raw, options);
  options.onProgress?.(100, "Done");
  return {
    bytes: out.bytes,
    previewText: `${out.slideCount} slide(s) rendered to PDF (Beta — complex charts or SmartArt may differ).`,
  };
}

// ---------------------------------------------------------------------------
// 6. PDF -> PPTX
// ---------------------------------------------------------------------------
export async function convertPdfToPptx(
  file: File,
  options: {
    password?: string;
    pageRange?: string;
    mode?: "imageSlides" | "editableText";
    signal?: AbortSignal;
    onProgress?: ProgressFn;
  } = {}
): Promise<{ bytes: Uint8Array; previewText: string }> {
  const raw = new Uint8Array(await file.arrayBuffer());
  const check = validateToolFileBytes(raw, "pdf", file.name);
  if (!check.ok) throw new Error(check.error);

  const PptxGenJS = (await import("pptxgenjs")).default;
  const pptx = new PptxGenJS();
  pptx.layout = "LAYOUT_16x9";

  const doc = await openPdfDocumentForTool(raw, options.password);
  try {
    const pages = parsePageRange(options.pageRange || "", doc.numPages);
    const mode = options.mode || "imageSlides";

    for (let i = 0; i < pages.length; i++) {
      assertNotAborted(options.signal);
      const pNum = pages[i];
      const page = await doc.getPage(pNum);
      const slide = pptx.addSlide();

      if (mode === "imageSlides") {
        const vp = page.getViewport({ scale: 1.5 });
        const canvas = document.createElement("canvas");
        canvas.width = Math.ceil(vp.width);
        canvas.height = Math.ceil(vp.height);
        const ctx = canvas.getContext("2d", { alpha: false });
        if (ctx) {
          ctx.fillStyle = "#FFFFFF";
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          await page.render({ canvas, canvasContext: ctx, viewport: vp }).promise;
          const imgData = canvas.toDataURL("image/jpeg", 0.86);
          slide.addImage({
            data: imgData,
            x: 0.25,
            y: 0.15,
            w: 9.5,
            h: 5.3,
            sizing: { type: "contain", w: 9.5, h: 5.3 },
          });
          canvas.width = 0;
          canvas.height = 0;
        }
      } else {
        const content = await page.getTextContent();
        const items: Array<{ str: string; x: number; y: number; width?: number }> = [];
        for (const it of content.items as Array<Record<string, unknown>>) {
          if (typeof it.str === "string" && Array.isArray(it.transform)) {
            items.push({
              str: it.str,
              x: Number(it.transform[4] || 0),
              y: Number(it.transform[5] || 0),
              width: Number(it.width || 0),
            });
          }
        }
        const lines = groupTextItemsIntoLines(items);
        const text = lines.map((l) => l.text).join("\n") || `(Page ${pNum})`;
        const rtl = detectTextDirection(text) === "rtl";
        slide.addText(text, {
          x: 0.5,
          y: 0.4,
          w: 9.0,
          h: 4.8,
          fontSize: rtl ? 15 : 13,
          color: "18181B",
          align: rtl ? "right" : "left",
          valign: "top",
          rtlMode: rtl,
          fontFace: isUrduScript(text)
            ? "Noto Nastaliq Urdu"
            : rtl
              ? "Noto Naskh Arabic"
              : "Calibri",
        });
      }

      options.onProgress?.(
        Math.round(((i + 1) / Math.max(1, pages.length)) * 90),
        `Creating slide ${i + 1} of ${pages.length}`
      );
    }

    const out = (await pptx.write({ outputType: "uint8array" })) as Uint8Array;
    options.onProgress?.(100, "Done");
    return {
      bytes: out,
      previewText: `${pages.length} PowerPoint slide(s) generated.`,
    };
  } finally {
    await closePdfDocumentSafe(doc);
  }
}

// ---------------------------------------------------------------------------
// 7. Images -> PDF (multi, reorderable)
// ---------------------------------------------------------------------------
async function normalizeImageToEmbeddable(
  bytes: Uint8Array,
  kind: "jpg" | "png" | "webp"
): Promise<{ bytes: Uint8Array; format: "jpg" | "png" }> {
  if (kind === "jpg" || kind === "png") return { bytes, format: kind };
  // Convert WebP via browser canvas to JPEG so pdf-lib can embed it cleanly offline
  const dataUrl = bytesToDataUrl(bytes, "image/webp");
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error("Could not decode WebP image."));
    el.src = dataUrl;
  });
  const canvas = document.createElement("canvas");
  canvas.width = img.naturalWidth || img.width;
  canvas.height = img.naturalHeight || img.height;
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) throw new Error("Canvas unavailable.");
  ctx.fillStyle = "#FFFFFF";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0);
  const jpgBytes = dataUrlToBytes(canvas.toDataURL("image/jpeg", 0.92));
  canvas.width = 0;
  canvas.height = 0;
  return { bytes: jpgBytes, format: "jpg" };
}

export async function convertImagesToPdf(
  files: File[],
  options: {
    pageSize?: "a4" | "letter" | "fit";
    marginPt?: number;
    signal?: AbortSignal;
    onProgress?: ProgressFn;
  } = {}
): Promise<{ bytes: Uint8Array; previewText: string }> {
  if (!files || files.length === 0) {
    throw new Error("Select at least one image.");
  }
  const { PDFDocument } = await import("pdf-lib");
  const pdfDoc = await PDFDocument.create();
  const pageSize = options.pageSize || "a4";
  const margin = options.marginPt ?? 24;

  for (let i = 0; i < files.length; i++) {
    assertNotAborted(options.signal);
    const f = files[i];
    const raw = new Uint8Array(await f.arrayBuffer());
    const check = validateToolFileBytes(raw, "image", f.name);
    if (!check.ok) throw new Error(check.error);
    const kind = isSupportedImageHeader(raw)!;
    const normalized = await normalizeImageToEmbeddable(raw, kind);
    const embedded =
      normalized.format === "jpg"
        ? await pdfDoc.embedJpg(normalized.bytes)
        : await pdfDoc.embedPng(normalized.bytes);

    if (pageSize === "fit") {
      const page = pdfDoc.addPage([embedded.width, embedded.height]);
      page.drawImage(embedded, {
        x: 0,
        y: 0,
        width: embedded.width,
        height: embedded.height,
      });
    } else {
      const [pw, ph] = pageSize === "letter" ? [612, 792] : [595.28, 841.89];
      const landscape = embedded.width > embedded.height;
      const pageW = landscape ? ph : pw;
      const pageH = landscape ? pw : ph;
      const availW = Math.max(40, pageW - margin * 2);
      const availH = Math.max(40, pageH - margin * 2);
      const ratio = Math.min(availW / embedded.width, availH / embedded.height);
      const drawW = embedded.width * ratio;
      const drawH = embedded.height * ratio;
      const page = pdfDoc.addPage([pageW, pageH]);
      page.drawImage(embedded, {
        x: (pageW - drawW) / 2,
        y: (pageH - drawH) / 2,
        width: drawW,
        height: drawH,
      });
    }

    options.onProgress?.(
      Math.round(((i + 1) / files.length) * 90),
      `Added image ${i + 1} of ${files.length}`
    );
  }

  const out = await pdfDoc.save({ useObjectStreams: true });
  options.onProgress?.(100, "Done");
  return { bytes: out, previewText: `Combined ${files.length} image(s) into PDF.` };
}

// ---------------------------------------------------------------------------
// 8. PDF -> JPG / PNG (all or selected pages)
// ---------------------------------------------------------------------------
export async function convertPdfToImages(
  file: File,
  options: {
    format?: "jpg" | "png";
    scale?: number;
    pageRange?: string;
    password?: string;
    signal?: AbortSignal;
    onProgress?: ProgressFn;
  } = {}
): Promise<{
  bytes: Uint8Array;
  mimeType: string;
  extension: string;
  count: number;
  previewText: string;
}> {
  const raw = new Uint8Array(await file.arrayBuffer());
  const check = validateToolFileBytes(raw, "pdf", file.name);
  if (!check.ok) throw new Error(check.error);

  const fmt = options.format || "jpg";
  const scale = options.scale ?? 1.8;
  const doc = await openPdfDocumentForTool(raw, options.password);
  try {
    const pages = parsePageRange(options.pageRange || "", doc.numPages);
    if (pages.length === 0) {
      throw new Error("No valid pages matched that range.");
    }

    const rendered: Array<{ name: string; bytes: Uint8Array }> = [];
    for (let i = 0; i < pages.length; i++) {
      assertNotAborted(options.signal);
      const pNum = pages[i];
      const page = await doc.getPage(pNum);
      const vp = page.getViewport({ scale });
      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil(vp.width);
      canvas.height = Math.ceil(vp.height);
      const ctx = canvas.getContext("2d", { alpha: false });
      if (!ctx) throw new Error("Canvas unavailable.");
      ctx.fillStyle = "#FFFFFF";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvas, canvasContext: ctx, viewport: vp }).promise;
      const mime = fmt === "png" ? "image/png" : "image/jpeg";
      const dataUrl = canvas.toDataURL(mime, fmt === "jpg" ? 0.9 : undefined);
      rendered.push({
        name: `page-${String(pNum).padStart(3, "0")}.${fmt}`,
        bytes: dataUrlToBytes(dataUrl),
      });
      canvas.width = 0;
      canvas.height = 0;
      options.onProgress?.(
        Math.round(((i + 1) / pages.length) * 88),
        `Rendered page ${pNum} (${i + 1}/${pages.length})`
      );
    }

    if (rendered.length === 1) {
      options.onProgress?.(100, "Done");
      return {
        bytes: rendered[0].bytes,
        mimeType: fmt === "png" ? "image/png" : "image/jpeg",
        extension: fmt,
        count: 1,
        previewText: `Exported 1 ${fmt.toUpperCase()} image.`,
      };
    }

    const JSZip = (await import("jszip")).default;
    const zip = new JSZip();
    for (const item of rendered) {
      zip.file(item.name, item.bytes);
    }
    const zipBytes = await zip.generateAsync({ type: "uint8array" });
    options.onProgress?.(100, "Done");
    return {
      bytes: zipBytes,
      mimeType: "application/zip",
      extension: "zip",
      count: rendered.length,
      previewText: `Packaged ${rendered.length} ${fmt.toUpperCase()} images into a ZIP archive.`,
    };
  } finally {
    await closePdfDocumentSafe(doc);
  }
}

// ---------------------------------------------------------------------------
// 9. Scanned PDF or Image -> Editable DOCX or TXT (Offline OCR)
// ---------------------------------------------------------------------------
export async function convertScannedToEditable(
  file: File,
  options: {
    outputFormat: "docx" | "txt";
    language: "auto" | "en" | "ur" | "ar" | "mixed";
    pageRange?: string;
    password?: string;
    signal?: AbortSignal;
    onProgress?: ProgressFn;
  }
): Promise<{ bytes: Uint8Array; mimeType: string; extension: string; previewText: string }> {
  const raw = new Uint8Array(await file.arrayBuffer());
  const isPdf = /\.pdf$/i.test(file.name) || file.type === "application/pdf";
  const check = validateToolFileBytes(raw, isPdf ? "pdf" : "image", file.name);
  if (!check.ok) throw new Error(check.error);

  const { runOnDeviceTesseractOcr } = await import("../documentExtractor");
  const langHint = options.language === "auto" ? undefined : options.language;
  const pageTexts: Array<{ title?: string; lines: string[] }> = [];

  if (!isPdf) {
    assertNotAborted(options.signal);
    options.onProgress?.(20, "Running offline OCR on image...");
    const kind = isSupportedImageHeader(raw) || "png";
    const dataUrl = bytesToDataUrl(raw, kind === "jpg" ? "image/jpeg" : `image/${kind}`);
    const ocr = await runOnDeviceTesseractOcr(dataUrl, langHint, {
      signal: options.signal,
      preferOfflineOnly: true,
    });
    const ocrLines = ocr.paragraphs.map((p) => p.text).filter(Boolean);
    pageTexts.push({
      lines: ocrLines,
    });
  } else {
    const doc = await openPdfDocumentForTool(raw, options.password);
    try {
      const pages = parsePageRange(options.pageRange || "", doc.numPages);
      for (let i = 0; i < pages.length; i++) {
        assertNotAborted(options.signal);
        const pNum = pages[i];
        const page = await doc.getPage(pNum);
        const vp = page.getViewport({ scale: 2.0 });
        const canvas = document.createElement("canvas");
        canvas.width = Math.ceil(vp.width);
        canvas.height = Math.ceil(vp.height);
        const ctx = canvas.getContext("2d", { alpha: false });
        if (!ctx) throw new Error("Canvas unavailable.");
        ctx.fillStyle = "#FFFFFF";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvas, canvasContext: ctx, viewport: vp }).promise;
        const imgUrl = canvas.toDataURL("image/png");
        canvas.width = 0;
        canvas.height = 0;

        options.onProgress?.(
          Math.round((i / Math.max(1, pages.length)) * 80) + 10,
          `Scanning page ${pNum} (${i + 1}/${pages.length})...`
        );
        const ocr = await runOnDeviceTesseractOcr(imgUrl, langHint, {
          signal: options.signal,
          preferOfflineOnly: true,
        });
        const ocrLines = ocr.paragraphs.map((p) => p.text).filter(Boolean);
        pageTexts.push({
          title: pages.length > 1 ? `Page ${pNum}` : undefined,
          lines: ocrLines,
        });
      }
    } finally {
      await closePdfDocumentSafe(doc);
    }
  }

  const combinedText = pageTexts
    .map((p) => (p.title ? `--- ${p.title} ---\n${p.lines.join("\n")}` : p.lines.join("\n")))
    .join("\n\n")
    .trim();

  if (options.outputFormat === "txt") {
    options.onProgress?.(100, "Done");
    const encoded = new TextEncoder().encode(combinedText);
    return {
      bytes: encoded,
      mimeType: "text/plain;charset=utf-8",
      extension: "txt",
      previewText: combinedText.slice(0, 600),
    };
  }

  const docxBytes = await buildDocxBytesFromPages(pageTexts, options.onProgress);
  options.onProgress?.(100, "Done");
  return {
    bytes: docxBytes,
    mimeType:
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    extension: "docx",
    previewText: combinedText.slice(0, 600),
  };
}
