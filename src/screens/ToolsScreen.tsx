import React, { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  BookOpen,
  CheckCircle2,
  Download,
  Eraser,
  FileImage,
  FileSpreadsheet,
  FileText,
  FileType,
  Files,
  Highlighter,
  ImagePlus,
  Layers,
  Loader2,
  Minimize2,
  PenLine,
  Presentation,
  Redo2,
  RotateCw,
  ScanText,
  Scissors,
  Share2,
  Stamp,
  StickyNote,
  Trash2,
  Type,
  Undo2,
  Upload,
  X,
} from "lucide-react";
import { useAppStore } from "../store/useAppStore";
import {
  friendlyToolError,
  makeOutputCopyName,
  triggerDownloadOrShare,
  validateToolFileBytes,
} from "../lib/tools/fileValidation";
import {
  convertDocxToPdf,
  convertImagesToPdf,
  convertPdfToDocx,
  convertPdfToImages,
  convertPdfToPptx,
  convertPdfToXlsx,
  convertPptxToPdf,
  convertScannedToEditable,
  convertXlsxToPdf,
  isPdfPasswordError,
  renderDocxWithPreview,
  triggerDocxPrintToPdf,
} from "../lib/tools/officeConverters";
import {
  addPageNumbersBytes,
  addWatermarkBytes,
  applyOverlayAnnotationsBytes,
  applyPageArrangementBytes,
  compressPdfBytes,
  fillPdfFormFieldsBytes,
  listPdfFormFields,
  mergePdfBytes,
  renderPdfThumbnails,
  splitOrExtractPdfBytes,
  type PdfFormFieldInfo,
  type PdfOverlayAnnotation,
  type PdfPageItem,
} from "../lib/tools/pdfEditor";
import { formatBytes, triggerHaptic } from "../lib/rtl";
import { t } from "../i18n";

type ToolId =
  | "docx-to-pdf"
  | "pdf-to-docx"
  | "xlsx-to-pdf"
  | "pdf-to-xlsx"
  | "pptx-to-pdf"
  | "pdf-to-pptx"
  | "images-to-pdf"
  | "pdf-to-images"
  | "ocr-to-editable"
  | "pdf-merge"
  | "pdf-split"
  | "pdf-organize"
  | "pdf-annotate"
  | "pdf-forms"
  | "pdf-numbers"
  | "pdf-watermark"
  | "pdf-compress";

interface ToolMeta {
  id: ToolId;
  section: "convert" | "edit";
  title: string;
  desc: string;
  approx?: boolean;
  beta?: boolean;
  accept: string;
  multiple?: boolean;
  icon: React.FC<{ className?: string }>;
}

const TOOLS: ToolMeta[] = [
  {
    id: "docx-to-pdf",
    section: "convert",
    title: "Word → PDF",
    desc: "Render full layout, tables, images & Urdu, then Save as PDF",
    accept: ".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    icon: FileText,
  },
  {
    id: "pdf-to-docx",
    section: "convert",
    title: "PDF → Word",
    desc: "Choose Exact look (page images) or Editable text",
    approx: true,
    accept: ".pdf,application/pdf",
    icon: FileType,
  },
  {
    id: "xlsx-to-pdf",
    section: "convert",
    title: "Excel → PDF",
    desc: "Keeps widths, merges & borders; fits wide sheets to page",
    approx: true,
    accept: ".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    icon: FileSpreadsheet,
  },
  {
    id: "pdf-to-xlsx",
    section: "convert",
    title: "PDF → Excel",
    desc: "Detect tabular rows into RTL-aware .xlsx",
    approx: true,
    accept: ".pdf,application/pdf",
    icon: FileSpreadsheet,
  },
  {
    id: "pptx-to-pdf",
    section: "convert",
    title: "PowerPoint → PDF",
    desc: "Keeps slide positions, colors, backgrounds & images",
    beta: true,
    approx: true,
    accept: ".pptx,application/vnd.openxmlformats-officedocument.presentationml.presentation",
    icon: Presentation,
  },
  {
    id: "pdf-to-pptx",
    section: "convert",
    title: "PDF → PowerPoint",
    desc: "Choose Exact look (page images) or Editable text",
    approx: true,
    accept: ".pdf,application/pdf",
    icon: Presentation,
  },
  {
    id: "images-to-pdf",
    section: "convert",
    title: "Images → PDF",
    desc: "Combine & reorder JPG, PNG, WebP pages",
    accept: "image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp",
    multiple: true,
    icon: ImagePlus,
  },
  {
    id: "pdf-to-images",
    section: "convert",
    title: "PDF → JPG / PNG",
    desc: "Export all or selected pages as images",
    accept: ".pdf,application/pdf",
    icon: FileImage,
  },
  {
    id: "ocr-to-editable",
    section: "convert",
    title: "Scan / Image → Word / TXT",
    desc: "Offline OCR for English, Arabic & Urdu",
    approx: true,
    accept: ".pdf,application/pdf,image/jpeg,image/png,image/webp",
    icon: ScanText,
  },
  {
    id: "pdf-merge",
    section: "edit",
    title: "Merge PDFs",
    desc: "Combine multiple PDF files in order",
    accept: ".pdf,application/pdf",
    multiple: true,
    icon: Files,
  },
  {
    id: "pdf-split",
    section: "edit",
    title: "Split / Extract Pages",
    desc: "Extract a range or split every page to ZIP",
    accept: ".pdf,application/pdf",
    icon: Scissors,
  },
  {
    id: "pdf-organize",
    section: "edit",
    title: "Reorder, Rotate & Delete",
    desc: "Manage pages visually with Undo/Redo",
    accept: ".pdf,application/pdf",
    icon: Layers,
  },
  {
    id: "pdf-annotate",
    section: "edit",
    title: "Sign, Draw, Text & Notes",
    desc: "Add text, image, signature, highlight, drawing",
    accept: ".pdf,application/pdf",
    icon: PenLine,
  },
  {
    id: "pdf-forms",
    section: "edit",
    title: "Fill PDF Forms",
    desc: "Fill text boxes, checkboxes & dropdowns",
    accept: ".pdf,application/pdf",
    icon: FileText,
  },
  {
    id: "pdf-numbers",
    section: "edit",
    title: "Add Page Numbers",
    desc: "Stamp clean page numbers on every page",
    accept: ".pdf,application/pdf",
    icon: Type,
  },
  {
    id: "pdf-watermark",
    section: "edit",
    title: "Add Watermark",
    desc: "Diagonal or flat text (Urdu/Arabic supported)",
    accept: ".pdf,application/pdf",
    icon: Stamp,
  },
  {
    id: "pdf-compress",
    section: "edit",
    title: "Compress PDF",
    desc: "Shrink PDF size offline (lossless or raster)",
    approx: true,
    accept: ".pdf,application/pdf",
    icon: Minimize2,
  },
];

interface ToolResult {
  bytes: Uint8Array;
  fileName: string;
  mimeType: string;
  previewText?: string;
  previewImageUrl?: string;
  canOpenInReader: boolean;
}

export const ToolsScreen: React.FC = () => {
  const uiLang = useAppStore((s) => s.settings.uiLanguage);
  const handleIncomingFile = useAppStore((s) => s.handleIncomingFile);
  const showToast = useAppStore((s) => s.showToast);

  const [activeToolId, setActiveToolId] = useState<ToolId | null>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [password, setPassword] = useState("");
  const [needsPassword, setNeedsPassword] = useState(false);

  // Common options
  const [pageRange, setPageRange] = useState("");
  const [imageFormat, setImageFormat] = useState<"jpg" | "png">("jpg");
  const [imageScale, setImageScale] = useState(1.8);
  const [pageSize, setPageSize] = useState<"a4" | "letter" | "fit">("a4");
  const [pdfToDocxMode, setPdfToDocxMode] = useState<"exact" | "editable">("exact");
  const [pptxMode, setPptxMode] = useState<"imageSlides" | "editableText">("imageSlides");
  const [docxPrintHtml, setDocxPrintHtml] = useState("");
  const [docxPageEstimate, setDocxPageEstimate] = useState(0);
  const docxPreviewRef = useRef<HTMLDivElement | null>(null);
  const [ocrFormat, setOcrFormat] = useState<"docx" | "txt">("docx");
  const [ocrLang, setOcrLang] = useState<"auto" | "en" | "ur" | "ar" | "mixed">("auto");
  const [splitMode, setSplitMode] = useState<"extract" | "splitEach">("extract");
  const [numPosition, setNumPosition] = useState<"bottom-center" | "bottom-right" | "top-right">("bottom-center");
  const [numStart, setNumStart] = useState(1);
  const [watermarkText, setWatermarkText] = useState("CONFIDENTIAL");
  const [watermarkDiagonal, setWatermarkDiagonal] = useState(true);
  const [watermarkOpacity, setWatermarkOpacity] = useState(0.24);
  const [compressLevel, setCompressLevel] = useState<"lossless" | "balanced" | "small">("balanced");

  // Organize / Undo / Redo state
  const [pdfRawBytes, setPdfRawBytes] = useState<Uint8Array | null>(null);
  const [pageThumbs, setPageThumbs] = useState<string[]>([]);
  const [pageItems, setPageItems] = useState<PdfPageItem[]>([]);
  const [historyPast, setHistoryPast] = useState<PdfPageItem[][]>([]);
  const [historyFuture, setHistoryFuture] = useState<PdfPageItem[][]>([]);

  // Form fill state
  const [formFields, setFormFields] = useState<PdfFormFieldInfo[]>([]);
  const [formValues, setFormValues] = useState<Record<string, string | boolean>>({});

  // Annotate / Overlay state
  const [overlayPageIdx, setOverlayPageIdx] = useState(0);
  const [annotations, setAnnotations] = useState<PdfOverlayAnnotation[]>([]);
  const [annPast, setAnnPast] = useState<PdfOverlayAnnotation[][]>([]);
  const [annFuture, setAnnFuture] = useState<PdfOverlayAnnotation[][]>([]);
  const [annKind, setAnnKind] = useState<"text" | "highlight" | "note" | "signature" | "drawing" | "image">("text");
  const [annText, setAnnText] = useState("");
  const [annColor, setAnnColor] = useState("#0F766E");
  const [annX, setAnnX] = useState(12);
  const [annY, setAnnY] = useState(18);
  const [annImageData, setAnnImageData] = useState<string>("");
  const drawCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const isDrawingRef = useRef(false);

  // Run state
  const [busy, setBusy] = useState(false);
  const [progressPct, setProgressPct] = useState(0);
  const [progressLabel, setProgressLabel] = useState("");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [warningMsg, setWarningMsg] = useState<string | null>(null);
  const [result, setResult] = useState<ToolResult | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const extraImageInputRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const activeTool = TOOLS.find((item) => item.id === activeToolId) || null;

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const resetToolState = (nextTool: ToolId | null) => {
    abortRef.current?.abort();
    setActiveToolId(nextTool);
    setFiles([]);
    setPassword("");
    setNeedsPassword(false);
    setPageRange("");
    setPdfRawBytes(null);
    setPageThumbs([]);
    setPageItems([]);
    setHistoryPast([]);
    setHistoryFuture([]);
    setFormFields([]);
    setFormValues({});
    setAnnotations([]);
    setAnnPast([]);
    setAnnFuture([]);
    setOverlayPageIdx(0);
    setBusy(false);
    setProgressPct(0);
    setProgressLabel("");
    setErrorMsg(null);
    setWarningMsg(null);
    setResult(null);
    setDocxPrintHtml("");
    setDocxPageEstimate(0);
    if (docxPreviewRef.current) docxPreviewRef.current.innerHTML = "";
  };

  const loadPdfMetaForEditor = async (file: File, toolId: ToolId, pwd?: string) => {
    setBusy(true);
    setErrorMsg(null);
    setProgressLabel("Inspecting PDF...");
    try {
      const raw = new Uint8Array(await file.arrayBuffer());
      const check = validateToolFileBytes(raw, "pdf", file.name);
      if (!check.ok) throw new Error(check.error);
      setWarningMsg(check.warning || null);
      setPdfRawBytes(raw);

      if (toolId === "pdf-forms") {
        const fields = await listPdfFormFields(raw);
        setFormFields(fields);
        const vals: Record<string, string | boolean> = {};
        fields.forEach((f) => {
          vals[f.name] = f.value;
        });
        setFormValues(vals);
      } else {
        const { pageCount, thumbs } = await renderPdfThumbnails(raw, 40, pwd);
        setPageThumbs(thumbs);
        setPageItems(
          Array.from({ length: pageCount }, (_, i) => ({
            originalIndex: i,
            rotationDelta: 0,
          }))
        );
        setHistoryPast([]);
        setHistoryFuture([]);
      }
      setNeedsPassword(false);
    } catch (err) {
      if (isPdfPasswordError(err)) {
        setNeedsPassword(true);
        setErrorMsg(t(uiLang, "toolsNoPasswordSupport"));
      } else {
        setErrorMsg(friendlyToolError(err));
      }
    } finally {
      setBusy(false);
      setProgressLabel("");
    }
  };

  const onFilesSelected = async (incoming: FileList | null) => {
    if (!incoming || incoming.length === 0 || !activeTool) return;
    const picked = Array.from(incoming);
    setErrorMsg(null);
    setResult(null);

    if (activeTool.multiple) {
      setFiles((prev) => [...prev, ...picked]);
      return;
    }

    const first = picked[0];
    setFiles([first]);

    if (
      activeTool.id === "pdf-organize" ||
      activeTool.id === "pdf-forms" ||
      activeTool.id === "pdf-annotate"
    ) {
      await loadPdfMetaForEditor(first, activeTool.id, password);
    } else {
      const headBytes = new Uint8Array(await first.slice(0, 1024).arrayBuffer());
      const expected =
        activeTool.id === "docx-to-pdf"
          ? "docx"
          : activeTool.id === "xlsx-to-pdf"
            ? "xlsx"
            : activeTool.id === "pptx-to-pdf"
              ? "pptx"
              : activeTool.id === "ocr-to-editable" && !/\.pdf$/i.test(first.name)
                ? "image"
                : "pdf";
      const check = validateToolFileBytes(headBytes, expected, first.name);
      if (!check.ok) {
        setErrorMsg(check.error || "Unsupported file format.");
      } else if (check.warning) {
        setWarningMsg(check.warning);
      }
    }
  };

  const pushPageHistory = (next: PdfPageItem[]) => {
    setHistoryPast((p) => [...p.slice(-19), pageItems]);
    setHistoryFuture([]);
    setPageItems(next);
  };

  const pushAnnHistory = (next: PdfOverlayAnnotation[]) => {
    setAnnPast((p) => [...p.slice(-19), annotations]);
    setAnnFuture([]);
    setAnnotations(next);
  };

  const clearDrawCanvas = () => {
    const c = drawCanvasRef.current;
    if (!c) return;
    const ctx = c.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, c.width, c.height);
  };

  const captureDrawCanvasDataUrl = (): string => {
    const c = drawCanvasRef.current;
    if (!c) return "";
    return c.toDataURL("image/png");
  };

  const handleAddAnnotation = () => {
    if (annKind === "text") {
      if (!annText.trim()) return;
      pushAnnHistory([
        ...annotations,
        {
          kind: "text",
          pageIndex: overlayPageIdx,
          xPct: annX / 100,
          yPct: annY / 100,
          text: annText.trim(),
          color: annColor,
          fontSize: 16,
        },
      ]);
      setAnnText("");
    } else if (annKind === "note") {
      if (!annText.trim()) return;
      pushAnnHistory([
        ...annotations,
        {
          kind: "note",
          pageIndex: overlayPageIdx,
          xPct: annX / 100,
          yPct: annY / 100,
          text: annText.trim(),
        },
      ]);
      setAnnText("");
    } else if (annKind === "highlight") {
      pushAnnHistory([
        ...annotations,
        {
          kind: "highlight",
          pageIndex: overlayPageIdx,
          xPct: annX / 100,
          yPct: annY / 100,
          widthPct: 0.42,
          heightPct: 0.055,
          color: annColor,
        },
      ]);
    } else if (annKind === "signature" || annKind === "drawing") {
      const dataUrl = captureDrawCanvasDataUrl();
      if (!dataUrl) return;
      if (annKind === "signature") {
        pushAnnHistory([
          ...annotations,
          {
            kind: "signature",
            pageIndex: overlayPageIdx,
            xPct: annX / 100,
            yPct: annY / 100,
            widthPct: 0.34,
            dataUrl,
          },
        ]);
      } else {
        pushAnnHistory([
          ...annotations,
          {
            kind: "drawing",
            pageIndex: overlayPageIdx,
            dataUrl,
          },
        ]);
      }
      clearDrawCanvas();
    } else if (annKind === "image") {
      if (!annImageData) return;
      pushAnnHistory([
        ...annotations,
        {
          kind: "image",
          pageIndex: overlayPageIdx,
          xPct: annX / 100,
          yPct: annY / 100,
          widthPct: 0.3,
          dataUrl: annImageData,
        },
      ]);
      setAnnImageData("");
    }
    triggerHaptic("selection");
  };

  const runTool = async () => {
    if (!activeTool || files.length === 0) return;
    triggerHaptic("medium");
    setErrorMsg(null);
    setResult(null);
    setBusy(true);
    setProgressPct(5);
    setProgressLabel(t(uiLang, "toolsProcessing"));

    const controller = new AbortController();
    abortRef.current = controller;
    const onProgress = (pct: number, label: string) => {
      setProgressPct(pct);
      setProgressLabel(label);
    };

    try {
      const first = files[0];
      switch (activeTool.id) {
        case "docx-to-pdf": {
          if (docxPreviewRef.current) {
            onProgress(35, "Rendering Word layout...");
            const preview = await renderDocxWithPreview(first, docxPreviewRef.current);
            setDocxPrintHtml(preview.htmlForPrint);
            setDocxPageEstimate(preview.pageCountEstimate);
            onProgress(100, "Ready to Save as PDF");
            showToast("Preview ready — tap Save as PDF / Print.", "success");
          } else {
            const out = await convertDocxToPdf(first, { signal: controller.signal, onProgress });
            setResult({
              bytes: out.bytes,
              fileName: makeOutputCopyName(first.name, "converted", "pdf"),
              mimeType: "application/pdf",
              previewText: out.previewText,
              canOpenInReader: true,
            });
          }
          break;
        }
        case "pdf-to-docx": {
          const out = await convertPdfToDocx(first, {
            mode: pdfToDocxMode,
            password,
            pageRange,
            signal: controller.signal,
            onProgress,
          });
          setResult({
            bytes: out.bytes,
            fileName: makeOutputCopyName(first.name, "converted", "docx"),
            mimeType:
              "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            previewText:
              out.emptyTextPages > 0
                ? `${out.previewText}\n\nNote: ${out.emptyTextPages} scanned page(s) had no embedded text — use "Scan / Image → Word / TXT" for OCR.`
                : out.previewText,
            canOpenInReader: true,
          });
          break;
        }
        case "xlsx-to-pdf": {
          const out = await convertXlsxToPdf(first, {
            signal: controller.signal,
            onProgress,
          });
          setResult({
            bytes: out.bytes,
            fileName: makeOutputCopyName(first.name, "converted", "pdf"),
            mimeType: "application/pdf",
            previewText: out.previewText,
            canOpenInReader: true,
          });
          break;
        }
        case "pdf-to-xlsx": {
          const out = await convertPdfToXlsx(first, {
            password,
            pageRange,
            signal: controller.signal,
            onProgress,
          });
          setResult({
            bytes: out.bytes,
            fileName: makeOutputCopyName(first.name, "tables", "xlsx"),
            mimeType:
              "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            previewText: out.previewText,
            canOpenInReader: false,
          });
          break;
        }
        case "pptx-to-pdf": {
          const out = await convertPptxToPdf(first, {
            signal: controller.signal,
            onProgress,
          });
          setResult({
            bytes: out.bytes,
            fileName: makeOutputCopyName(first.name, "slides", "pdf"),
            mimeType: "application/pdf",
            previewText: out.previewText,
            canOpenInReader: true,
          });
          break;
        }
        case "pdf-to-pptx": {
          const out = await convertPdfToPptx(first, {
            password,
            pageRange,
            mode: pptxMode,
            signal: controller.signal,
            onProgress,
          });
          setResult({
            bytes: out.bytes,
            fileName: makeOutputCopyName(first.name, "slides", "pptx"),
            mimeType:
              "application/vnd.openxmlformats-officedocument.presentationml.presentation",
            previewText: out.previewText,
            canOpenInReader: false,
          });
          break;
        }
        case "images-to-pdf": {
          const out = await convertImagesToPdf(files, {
            pageSize,
            signal: controller.signal,
            onProgress,
          });
          setResult({
            bytes: out.bytes,
            fileName: makeOutputCopyName(first.name, "images", "pdf"),
            mimeType: "application/pdf",
            previewText: out.previewText,
            canOpenInReader: true,
          });
          break;
        }
        case "pdf-to-images": {
          const out = await convertPdfToImages(first, {
            format: imageFormat,
            scale: imageScale,
            pageRange,
            password,
            signal: controller.signal,
            onProgress,
          });
          const previewImageUrl =
            out.count === 1
              ? URL.createObjectURL(
                  new Blob([out.bytes.slice()], { type: out.mimeType })
                )
              : undefined;
          setResult({
            bytes: out.bytes,
            fileName: makeOutputCopyName(first.name, "pages", out.extension),
            mimeType: out.mimeType,
            previewText: out.previewText,
            previewImageUrl,
            canOpenInReader: false,
          });
          break;
        }
        case "ocr-to-editable": {
          const out = await convertScannedToEditable(first, {
            outputFormat: ocrFormat,
            language: ocrLang,
            pageRange,
            password,
            signal: controller.signal,
            onProgress,
          });
          setResult({
            bytes: out.bytes,
            fileName: makeOutputCopyName(first.name, "ocr", out.extension),
            mimeType: out.mimeType,
            previewText: out.previewText,
            canOpenInReader: true,
          });
          break;
        }
        case "pdf-merge": {
          const inputs = await Promise.all(
            files.map(async (f) => ({
              name: f.name,
              bytes: new Uint8Array(await f.arrayBuffer()),
            }))
          );
          const out = await mergePdfBytes(inputs, {
            signal: controller.signal,
            onProgress,
          });
          setResult({
            bytes: out,
            fileName: makeOutputCopyName(first.name, "merged", "pdf"),
            mimeType: "application/pdf",
            previewText: `Merged ${files.length} PDF files.`,
            canOpenInReader: true,
          });
          break;
        }
        case "pdf-split": {
          const raw = new Uint8Array(await first.arrayBuffer());
          const out = await splitOrExtractPdfBytes(raw, pageRange, splitMode, {
            signal: controller.signal,
            onProgress,
          });
          setResult({
            bytes: out.bytes,
            fileName: makeOutputCopyName(
              first.name,
              splitMode === "extract" ? "extracted" : "split",
              out.extension
            ),
            mimeType: out.mimeType,
            previewText:
              splitMode === "extract"
                ? `Extracted ${out.count} page(s).`
                : `Split into ${out.count} individual PDF file(s) inside ZIP.`,
            canOpenInReader: splitMode === "extract",
          });
          break;
        }
        case "pdf-organize": {
          if (!pdfRawBytes) throw new Error("Load a PDF first.");
          const out = await applyPageArrangementBytes(pdfRawBytes, pageItems);
          setResult({
            bytes: out,
            fileName: makeOutputCopyName(first.name, "edited", "pdf"),
            mimeType: "application/pdf",
            previewText: `Saved ${pageItems.length} arranged page(s).`,
            canOpenInReader: true,
          });
          break;
        }
        case "pdf-annotate": {
          if (!pdfRawBytes) throw new Error("Load a PDF first.");
          const out = await applyOverlayAnnotationsBytes(pdfRawBytes, annotations);
          setResult({
            bytes: out,
            fileName: makeOutputCopyName(first.name, "annotated", "pdf"),
            mimeType: "application/pdf",
            previewText: `Applied ${annotations.length} overlay item(s).`,
            canOpenInReader: true,
          });
          break;
        }
        case "pdf-forms": {
          if (!pdfRawBytes) throw new Error("Load a PDF first.");
          const out = await fillPdfFormFieldsBytes(pdfRawBytes, formValues);
          setResult({
            bytes: out,
            fileName: makeOutputCopyName(first.name, "filled", "pdf"),
            mimeType: "application/pdf",
            previewText: `Filled ${formFields.length} form field(s).`,
            canOpenInReader: true,
          });
          break;
        }
        case "pdf-numbers": {
          const raw = new Uint8Array(await first.arrayBuffer());
          const out = await addPageNumbersBytes(raw, numPosition, numStart);
          setResult({
            bytes: out,
            fileName: makeOutputCopyName(first.name, "numbered", "pdf"),
            mimeType: "application/pdf",
            previewText: `Added page numbers (${numPosition}, starting at ${numStart}).`,
            canOpenInReader: true,
          });
          break;
        }
        case "pdf-watermark": {
          const raw = new Uint8Array(await first.arrayBuffer());
          const out = await addWatermarkBytes(raw, watermarkText, {
            opacity: watermarkOpacity,
            diagonal: watermarkDiagonal,
          });
          setResult({
            bytes: out,
            fileName: makeOutputCopyName(first.name, "watermarked", "pdf"),
            mimeType: "application/pdf",
            previewText: `Stamped watermark "${watermarkText.trim()}".`,
            canOpenInReader: true,
          });
          break;
        }
        case "pdf-compress": {
          const raw = new Uint8Array(await first.arrayBuffer());
          const out = await compressPdfBytes(raw, compressLevel, {
            signal: controller.signal,
            onProgress,
          });
          setResult({
            bytes: out.bytes,
            fileName: makeOutputCopyName(first.name, "compressed", "pdf"),
            mimeType: "application/pdf",
            previewText: `Size: ${formatBytes(out.beforeBytes)} → ${formatBytes(out.afterBytes)}`,
            canOpenInReader: true,
          });
          break;
        }
      }
      setNeedsPassword(false);
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        showToast(t(uiLang, "toolsCancelled"), "info");
      } else if (isPdfPasswordError(err)) {
        setNeedsPassword(true);
        setErrorMsg(t(uiLang, "toolsNoPasswordSupport"));
      } else {
        setErrorMsg(friendlyToolError(err));
      }
    } finally {
      setBusy(false);
      abortRef.current = null;
    }
  };

  const handleSaveOrShare = async (preferShare: boolean) => {
    if (!result) return;
    const blob = new Blob([result.bytes.slice()], { type: result.mimeType });
    try {
      const outcome = await triggerDownloadOrShare(
        blob,
        result.fileName,
        preferShare
      );
      showToast(
        outcome === "shared"
          ? `Shared ${result.fileName}`
          : `Saved ${result.fileName}`,
        "success"
      );
    } catch (err) {
      if (!(err instanceof DOMException && err.name === "AbortError")) {
        showToast("Could not save or share file.", "error");
      }
    }
  };

  const handleOpenInKitabSuno = async () => {
    if (!result) return;
    const file = new File([result.bytes.slice()], result.fileName, {
      type: result.mimeType,
    });
    await handleIncomingFile(file);
  };

  const renderToolGrid = (section: "convert" | "edit") => (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
      {TOOLS.filter((item) => item.section === section).map((item) => {
        const Icon = item.icon;
        return (
          <button
            key={item.id}
            type="button"
            onClick={() => {
              triggerHaptic("selection");
              resetToolState(item.id);
            }}
            className="ks-card p-4 text-start flex items-start gap-3.5 hover:border-[var(--ks-accent)]/50 active:scale-[0.99] transition-all min-h-[76px]"
          >
            <div className="w-11 h-11 rounded-xl bg-[var(--ks-accent-soft)] text-[var(--ks-accent)] flex items-center justify-center shrink-0">
              <Icon className="w-5 h-5" />
            </div>
            <div className="min-w-0 flex-1 space-y-1">
              <div className="text-sm font-bold leading-snug text-[var(--ks-text)]">
                {item.title}
              </div>
              <p className="text-xs text-[var(--ks-text-muted)] leading-snug">
                {item.desc}
              </p>
              {(item.beta || item.approx) && (
                <div className="text-[11px] font-medium text-[var(--ks-warning)]">
                  {item.beta ? `Beta · ${t(uiLang, "toolsApproxBadge")}` : t(uiLang, "toolsApproxBadge")}
                </div>
              )}
            </div>
          </button>
        );
      })}
    </div>
  );

  // Canvas pointer drawing handlers for signature & freehand drawing
  const startStroke = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const c = drawCanvasRef.current;
    if (!c) return;
    const ctx = c.getContext("2d");
    if (!ctx) return;
    const rect = c.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * c.width;
    const y = ((e.clientY - rect.top) / rect.height) * c.height;
    isDrawingRef.current = true;
    ctx.strokeStyle = annColor;
    ctx.lineWidth = annKind === "signature" ? 3.5 : 4;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(x, y);
  };

  const moveStroke = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isDrawingRef.current) return;
    const c = drawCanvasRef.current;
    if (!c) return;
    const ctx = c.getContext("2d");
    if (!ctx) return;
    const rect = c.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * c.width;
    const y = ((e.clientY - rect.top) / rect.height) * c.height;
    ctx.lineTo(x, y);
    ctx.stroke();
  };

  const endStroke = () => {
    isDrawingRef.current = false;
  };

  return (
    <div className="min-h-dvh pb-40 min-[900px]:pb-24">
      <header className="sticky top-0 z-20 ks-chrome border-b border-[var(--ks-border)] pt-safe">
        <div className="max-w-5xl mx-auto px-4 h-14 flex items-center justify-between gap-2">
          {activeTool ? (
            <div className="flex items-center gap-2 min-w-0">
              <button
                type="button"
                onClick={() => resetToolState(null)}
                aria-label={t(uiLang, "toolsBackToList")}
                className="touch-target flex items-center justify-center rounded-xl hover:bg-[var(--ks-bg-subtle)] shrink-0"
              >
                <ArrowLeft className="w-5 h-5 rtl-flip" />
              </button>
              <div className="min-w-0">
                <h1 className="text-base font-bold truncate">{activeTool.title}</h1>
                {activeTool.approx && (
                  <p className="text-[11px] text-[var(--ks-warning)] truncate">
                    {t(uiLang, "toolsApproxBadge")}
                  </p>
                )}
              </div>
            </div>
          ) : (
            <div className="min-w-0">
              <h1 className="text-lg font-bold tracking-tight truncate">
                {t(uiLang, "toolsTitle")}
              </h1>
            </div>
          )}
        </div>
      </header>

      <div className="max-w-5xl mx-auto px-4 pt-4 space-y-6">
        {!activeTool ? (
          <>
            <p className="text-xs text-[var(--ks-text-secondary)]">
              {t(uiLang, "toolsSubtitle")}
            </p>

            {/* Convert Section */}
            <section className="space-y-3">
              <h2 className="text-xs font-bold uppercase tracking-wide text-[var(--ks-text-muted)] px-1">
                {t(uiLang, "toolsSectionConvert")}
              </h2>
              {renderToolGrid("convert")}
            </section>

            {/* Edit PDF Section */}
            <section className="space-y-3">
              <h2 className="text-xs font-bold uppercase tracking-wide text-[var(--ks-text-muted)] px-1">
                {t(uiLang, "toolsSectionEditPdf")}
              </h2>
              {renderToolGrid("edit")}

              {/* Honest Direct PDF Text Editing Notice */}
              <div className="ks-card p-4 border-[var(--ks-warning)]/35 bg-[var(--ks-warning-soft)]/60 space-y-2.5">
                <div className="flex items-start gap-2.5">
                  <AlertTriangle className="w-5 h-5 text-[var(--ks-warning)] shrink-0 mt-0.5" />
                  <div className="space-y-1 min-w-0">
                    <h3 className="text-sm font-bold text-[var(--ks-text)]">
                      {t(uiLang, "toolsHonestTextEditTitle")}
                    </h3>
                    <p className="text-xs text-[var(--ks-text-secondary)] leading-relaxed">
                      {t(uiLang, "toolsHonestTextEditBody")}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => resetToolState("pdf-to-docx")}
                  className="min-h-[48px] px-4 rounded-xl bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] text-xs font-semibold inline-flex items-center gap-2"
                >
                  <FileType className="w-4 h-4" />
                  <span>{t(uiLang, "toolsConvertToWordCta")}</span>
                </button>
              </div>
            </section>
          </>
        ) : (
          <div className="space-y-4 max-w-3xl">
            <p className="text-xs text-[var(--ks-text-secondary)]">
              {activeTool.desc} · {t(uiLang, "toolsNewCopyNote")}
            </p>

            {/* File Picker */}
            <div className="ks-card p-4 space-y-3">
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="min-h-[48px] px-4 rounded-xl bg-[var(--ks-accent)] hover:bg-[var(--ks-accent-hover)] text-[var(--ks-accent-fg)] text-sm font-semibold inline-flex items-center gap-2"
                >
                  <Upload className="w-4 h-4" />
                  <span>
                    {files.length > 0 && activeTool.multiple
                      ? t(uiLang, "toolsAddMore")
                      : activeTool.multiple
                        ? t(uiLang, "toolsPickFiles")
                        : t(uiLang, "toolsPickFile")}
                  </span>
                </button>
                {files.length > 0 && (
                  <button
                    type="button"
                    onClick={() => resetToolState(activeTool.id)}
                    className="min-h-[48px] px-3.5 rounded-xl border border-[var(--ks-border)] text-xs font-semibold"
                  >
                    Clear
                  </button>
                )}
              </div>

              <input
                ref={fileInputRef}
                type="file"
                accept={activeTool.accept}
                multiple={Boolean(activeTool.multiple)}
                className="hidden"
                onChange={(e) => {
                  void onFilesSelected(e.target.files);
                  e.target.value = "";
                }}
              />

              {/* Selected File List (reorderable for multi-file tools) */}
              {files.length > 0 && (
                <div className="space-y-1.5 pt-1">
                  {files.map((f, idx) => (
                    <div
                      key={`${f.name}-${idx}`}
                      className="rounded-xl border border-[var(--ks-border)] bg-[var(--ks-bg)] px-3 py-2 flex items-center justify-between gap-2 text-xs"
                    >
                      <span className="truncate font-medium">
                        {idx + 1}. {f.name}{" "}
                        <span className="text-[var(--ks-text-muted)] font-mono-tabular">
                          ({formatBytes(f.size)})
                        </span>
                      </span>
                      {activeTool.multiple && (
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            disabled={idx === 0}
                            aria-label="Move up"
                            onClick={() =>
                              setFiles((arr) => {
                                const copy = [...arr];
                                [copy[idx - 1], copy[idx]] = [copy[idx], copy[idx - 1]];
                                return copy;
                              })
                            }
                            className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg border border-[var(--ks-border)] disabled:opacity-35"
                          >
                            <ArrowUp className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === files.length - 1}
                            aria-label="Move down"
                            onClick={() =>
                              setFiles((arr) => {
                                const copy = [...arr];
                                [copy[idx + 1], copy[idx]] = [copy[idx], copy[idx + 1]];
                                return copy;
                              })
                            }
                            className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg border border-[var(--ks-border)] disabled:opacity-35"
                          >
                            <ArrowDown className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            aria-label="Remove file"
                            onClick={() =>
                              setFiles((arr) => arr.filter((_, i) => i !== idx))
                            }
                            className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg text-[var(--ks-danger)]"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {needsPassword && (
                <div className="space-y-1.5 pt-1">
                  <label className="text-xs font-semibold block">
                    PDF Password
                  </label>
                  <input
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter password"
                    className="w-full min-h-[48px] px-3 rounded-xl border border-[var(--ks-border-strong)] bg-[var(--ks-bg)] text-sm"
                  />
                </div>
              )}
            </div>

            {warningMsg && (
              <div className="rounded-xl border border-[var(--ks-warning)]/40 bg-[var(--ks-warning-soft)] px-3.5 py-2.5 text-xs text-[var(--ks-text)]">
                {warningMsg}
              </div>
            )}

            {errorMsg && (
              <div
                role="alert"
                className="rounded-xl border border-[var(--ks-danger)]/45 bg-[var(--ks-danger-soft)] px-3.5 py-2.5 text-xs text-[var(--ks-danger)] font-medium"
              >
                {errorMsg}
              </div>
            )}

            {/* Tool-specific Options */}
            {files.length > 0 && (
              <div className="ks-card p-4 space-y-4">
                {(activeTool.id === "pdf-to-docx" ||
                  activeTool.id === "pdf-to-xlsx" ||
                  activeTool.id === "pdf-to-pptx" ||
                  activeTool.id === "pdf-to-images" ||
                  activeTool.id === "ocr-to-editable" ||
                  activeTool.id === "pdf-split") && (
                  <div className="space-y-1.5">
                    <label className="text-xs font-semibold block">
                      Page range (optional — e.g. 1-3, 5; blank = all)
                    </label>
                    <input
                      type="text"
                      value={pageRange}
                      onChange={(e) => setPageRange(e.target.value)}
                      placeholder="All pages"
                      className="w-full min-h-[48px] px-3 rounded-xl border border-[var(--ks-border)] bg-[var(--ks-bg)] text-sm"
                    />
                  </div>
                )}

                {activeTool.id === "images-to-pdf" && (
                  <div className="space-y-2">
                    <label className="text-xs font-semibold block">Page size</label>
                    <div className="grid grid-cols-3 gap-2">
                      {(["a4", "letter", "fit"] as const).map((sz) => (
                        <button
                          key={sz}
                          type="button"
                          onClick={() => setPageSize(sz)}
                          className={`min-h-[48px] rounded-xl border text-xs font-semibold uppercase ${
                            pageSize === sz
                              ? "bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] border-transparent"
                              : "border-[var(--ks-border)]"
                          }`}
                        >
                          {sz === "fit" ? "Fit image" : sz}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {activeTool.id === "pdf-to-images" && (
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <label className="text-xs font-semibold block">Format</label>
                      <div className="grid grid-cols-2 gap-2">
                        {(["jpg", "png"] as const).map((fmt) => (
                          <button
                            key={fmt}
                            type="button"
                            onClick={() => setImageFormat(fmt)}
                            className={`min-h-[48px] rounded-xl border text-xs font-semibold uppercase ${
                              imageFormat === fmt
                                ? "bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] border-transparent"
                                : "border-[var(--ks-border)]"
                            }`}
                          >
                            {fmt}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="space-y-1.5">
                      <label className="text-xs font-semibold block">
                        Resolution ({imageScale.toFixed(1)}×)
                      </label>
                      <input
                        type="range"
                        min={1}
                        max={2.6}
                        step={0.2}
                        value={imageScale}
                        onChange={(e) => setImageScale(Number(e.target.value))}
                        className="w-full accent-[var(--ks-accent)] mt-3"
                      />
                    </div>
                  </div>
                )}

                {activeTool.id === "pdf-to-docx" && (
                  <div className="grid grid-cols-2 gap-2">
                    {(
                      [
                        { id: "exact", label: "Exact look", sub: "Page images, not editable" },
                        { id: "editable", label: "Editable", sub: "Layout may change" },
                      ] as const
                    ).map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => setPdfToDocxMode(m.id)}
                        className={`min-h-[54px] rounded-xl border px-3 py-2 text-start ${
                          pdfToDocxMode === m.id
                            ? "bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] border-transparent"
                            : "border-[var(--ks-border)]"
                        }`}
                      >
                        <div className="text-xs font-bold">{m.label}</div>
                        <div className={`text-[10px] ${pdfToDocxMode === m.id ? "opacity-90" : "text-[var(--ks-text-muted)]"}`}>
                          {m.sub}
                        </div>
                      </button>
                    ))}
                  </div>
                )}

                {activeTool.id === "pdf-to-pptx" && (
                  <div className="grid grid-cols-2 gap-2">
                    {(
                      [
                        { id: "imageSlides", label: "Exact look", sub: "Page images, not editable" },
                        { id: "editableText", label: "Editable", sub: "Layout may change" },
                      ] as const
                    ).map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => setPptxMode(m.id)}
                        className={`min-h-[54px] rounded-xl border px-3 py-2 text-start ${
                          pptxMode === m.id
                            ? "bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] border-transparent"
                            : "border-[var(--ks-border)]"
                        }`}
                      >
                        <div className="text-xs font-bold">{m.label}</div>
                        <div className={`text-[10px] ${pptxMode === m.id ? "opacity-90" : "text-[var(--ks-text-muted)]"}`}>
                          {m.sub}
                        </div>
                      </button>
                    ))}
                  </div>
                )}

                {activeTool.id === "ocr-to-editable" && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <label className="text-xs font-semibold block">Output</label>
                      <div className="grid grid-cols-2 gap-2">
                        {(["docx", "txt"] as const).map((fmt) => (
                          <button
                            key={fmt}
                            type="button"
                            onClick={() => setOcrFormat(fmt)}
                            className={`min-h-[48px] rounded-xl border text-xs font-semibold uppercase ${
                              ocrFormat === fmt
                                ? "bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] border-transparent"
                                : "border-[var(--ks-border)]"
                            }`}
                          >
                            .{fmt}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="space-y-1.5">
                      <label className="text-xs font-semibold block">Language</label>
                      <select
                        value={ocrLang}
                        onChange={(e) => setOcrLang(e.target.value as typeof ocrLang)}
                        className="w-full min-h-[48px] px-3 rounded-xl border border-[var(--ks-border)] bg-[var(--ks-bg)] text-sm"
                      >
                        <option value="auto">Auto detect</option>
                        <option value="en">English</option>
                        <option value="ur">Urdu (experimental)</option>
                        <option value="ar">Arabic</option>
                        <option value="mixed">Mixed Urdu + English</option>
                      </select>
                    </div>
                  </div>
                )}

                {activeTool.id === "pdf-split" && (
                  <div className="grid grid-cols-2 gap-2">
                    {(
                      [
                        { id: "extract", label: "Extract to 1 PDF" },
                        { id: "splitEach", label: "Split each page (ZIP)" },
                      ] as const
                    ).map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => setSplitMode(m.id)}
                        className={`min-h-[48px] rounded-xl border text-xs font-semibold px-3 ${
                          splitMode === m.id
                            ? "bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] border-transparent"
                            : "border-[var(--ks-border)]"
                        }`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                )}

                {activeTool.id === "pdf-numbers" && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <label className="text-xs font-semibold block">Position</label>
                      <select
                        value={numPosition}
                        onChange={(e) =>
                          setNumPosition(e.target.value as typeof numPosition)
                        }
                        className="w-full min-h-[48px] px-3 rounded-xl border border-[var(--ks-border)] bg-[var(--ks-bg)] text-sm"
                      >
                        <option value="bottom-center">Bottom center</option>
                        <option value="bottom-right">Bottom right</option>
                        <option value="top-right">Top right</option>
                      </select>
                    </div>
                    <div className="space-y-1.5">
                      <label className="text-xs font-semibold block">Start number</label>
                      <input
                        type="number"
                        min={1}
                        value={numStart}
                        onChange={(e) => setNumStart(Math.max(1, Number(e.target.value) || 1))}
                        className="w-full min-h-[48px] px-3 rounded-xl border border-[var(--ks-border)] bg-[var(--ks-bg)] text-sm"
                      />
                    </div>
                  </div>
                )}

                {activeTool.id === "pdf-watermark" && (
                  <div className="space-y-3">
                    <input
                      dir="auto"
                      type="text"
                      value={watermarkText}
                      onChange={(e) => setWatermarkText(e.target.value)}
                      placeholder="Watermark text (English, اردو, العربية)"
                      className="w-full min-h-[48px] px-3 rounded-xl border border-[var(--ks-border)] bg-[var(--ks-bg)] text-sm"
                    />
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <label className="min-h-[44px] flex items-center gap-2 text-xs font-semibold">
                        <input
                          type="checkbox"
                          checked={watermarkDiagonal}
                          onChange={(e) => setWatermarkDiagonal(e.target.checked)}
                          className="w-4 h-4 accent-[var(--ks-accent)]"
                        />
                        Diagonal
                      </label>
                      <label className="flex items-center gap-2 text-xs font-semibold">
                        Opacity {Math.round(watermarkOpacity * 100)}%
                        <input
                          type="range"
                          min={0.08}
                          max={0.7}
                          step={0.04}
                          value={watermarkOpacity}
                          onChange={(e) => setWatermarkOpacity(Number(e.target.value))}
                          className="w-28 accent-[var(--ks-accent)]"
                        />
                      </label>
                    </div>
                  </div>
                )}

                {activeTool.id === "pdf-compress" && (
                  <div className="grid grid-cols-3 gap-2">
                    {(
                      [
                        { id: "lossless", label: "Lossless" },
                        { id: "balanced", label: "Balanced" },
                        { id: "small", label: "Smallest" },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setCompressLevel(opt.id)}
                        className={`min-h-[48px] rounded-xl border text-xs font-semibold ${
                          compressLevel === opt.id
                            ? "bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] border-transparent"
                            : "border-[var(--ks-border)]"
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                )}

                {/* Visual Page Organizer */}
                {activeTool.id === "pdf-organize" && pageItems.length > 0 && (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold">
                        {pageItems.length} pages
                      </span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={historyPast.length === 0}
                          onClick={() => {
                            const prev = historyPast[historyPast.length - 1];
                            setHistoryPast((p) => p.slice(0, -1));
                            setHistoryFuture((f) => [pageItems, ...f]);
                            setPageItems(prev);
                          }}
                          className="min-h-[40px] px-3 rounded-xl border border-[var(--ks-border)] text-xs font-semibold flex items-center gap-1 disabled:opacity-40"
                        >
                          <Undo2 className="w-3.5 h-3.5" />
                          {t(uiLang, "toolsUndo")}
                        </button>
                        <button
                          type="button"
                          disabled={historyFuture.length === 0}
                          onClick={() => {
                            const next = historyFuture[0];
                            setHistoryFuture((f) => f.slice(1));
                            setHistoryPast((p) => [...p, pageItems]);
                            setPageItems(next);
                          }}
                          className="min-h-[40px] px-3 rounded-xl border border-[var(--ks-border)] text-xs font-semibold flex items-center gap-1 disabled:opacity-40"
                        >
                          <Redo2 className="w-3.5 h-3.5" />
                          {t(uiLang, "toolsRedo")}
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
                      {pageItems.map((item, idx) => (
                        <div
                          key={`${item.originalIndex}-${idx}`}
                          className="rounded-xl border border-[var(--ks-border)] bg-[var(--ks-bg)] p-2 space-y-2"
                        >
                          <div className="aspect-[3/4] rounded-lg bg-white overflow-hidden flex items-center justify-center">
                            {pageThumbs[item.originalIndex] ? (
                              <img
                                src={pageThumbs[item.originalIndex]}
                                alt={`Page ${item.originalIndex + 1}`}
                                className="max-w-full max-h-full object-contain transition-transform"
                                style={{
                                  transform: `rotate(${item.rotationDelta}deg)`,
                                }}
                              />
                            ) : (
                              <span className="text-xs text-slate-500">
                                p. {item.originalIndex + 1}
                              </span>
                            )}
                          </div>
                          <div className="flex items-center justify-between gap-1">
                            <span className="text-[11px] font-mono-tabular font-semibold">
                              #{idx + 1}
                            </span>
                            <div className="flex items-center gap-0.5">
                              <button
                                type="button"
                                aria-label="Move left"
                                disabled={idx === 0}
                                onClick={() => {
                                  const next = [...pageItems];
                                  [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
                                  pushPageHistory(next);
                                }}
                                className="min-w-[32px] min-h-[32px] rounded-lg hover:bg-[var(--ks-bg-subtle)] flex items-center justify-center disabled:opacity-30"
                              >
                                <ArrowUp className="w-3.5 h-3.5 -rotate-90" />
                              </button>
                              <button
                                type="button"
                                aria-label="Rotate"
                                onClick={() => {
                                  const next = pageItems.map((p, i) =>
                                    i === idx
                                      ? {
                                          ...p,
                                          rotationDelta: (p.rotationDelta + 90) % 360,
                                        }
                                      : p
                                  );
                                  pushPageHistory(next);
                                }}
                                className="min-w-[32px] min-h-[32px] rounded-lg hover:bg-[var(--ks-bg-subtle)] flex items-center justify-center"
                              >
                                <RotateCw className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                aria-label="Delete page"
                                disabled={pageItems.length <= 1}
                                onClick={() =>
                                  pushPageHistory(pageItems.filter((_, i) => i !== idx))
                                }
                                className="min-w-[32px] min-h-[32px] rounded-lg hover:bg-[var(--ks-danger-soft)] text-[var(--ks-danger)] flex items-center justify-center disabled:opacity-30"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Form Field Filler */}
                {activeTool.id === "pdf-forms" && (
                  <div className="space-y-3">
                    {formFields.length === 0 ? (
                      <p className="text-xs text-[var(--ks-text-muted)]">
                        No fillable AcroForm fields detected in this PDF.
                      </p>
                    ) : (
                      formFields.map((field) => (
                        <div key={field.name} className="space-y-1">
                          <label className="text-xs font-semibold block">
                            {field.name}
                          </label>
                          {field.type === "checkbox" ? (
                            <input
                              type="checkbox"
                              checked={Boolean(formValues[field.name])}
                              onChange={(e) =>
                                setFormValues((v) => ({
                                  ...v,
                                  [field.name]: e.target.checked,
                                }))
                              }
                              className="w-5 h-5 accent-[var(--ks-accent)]"
                            />
                          ) : field.type === "dropdown" || field.type === "radio" ? (
                            <select
                              value={String(formValues[field.name] || "")}
                              onChange={(e) =>
                                setFormValues((v) => ({
                                  ...v,
                                  [field.name]: e.target.value,
                                }))
                              }
                              className="w-full min-h-[48px] px-3 rounded-xl border border-[var(--ks-border)] bg-[var(--ks-bg)] text-sm"
                            >
                              <option value="">Select...</option>
                              {(field.options || []).map((opt) => (
                                <option key={opt} value={opt}>
                                  {opt}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <input
                              dir="auto"
                              type="text"
                              value={String(formValues[field.name] || "")}
                              onChange={(e) =>
                                setFormValues((v) => ({
                                  ...v,
                                  [field.name]: e.target.value,
                                }))
                              }
                              className="w-full min-h-[48px] px-3 rounded-xl border border-[var(--ks-border)] bg-[var(--ks-bg)] text-sm"
                            />
                          )}
                        </div>
                      ))
                    )}
                  </div>
                )}

                {/* Annotate / Sign / Draw / Image / Highlight / Note */}
                {activeTool.id === "pdf-annotate" && pageThumbs.length > 0 && (
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <select
                        value={overlayPageIdx}
                        onChange={(e) => setOverlayPageIdx(Number(e.target.value))}
                        className="min-h-[44px] px-3 rounded-xl border border-[var(--ks-border)] bg-[var(--ks-bg)] text-xs font-semibold"
                      >
                        {pageThumbs.map((_, idx) => (
                          <option key={idx} value={idx}>
                            Page {idx + 1}
                          </option>
                        ))}
                      </select>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={annPast.length === 0}
                          onClick={() => {
                            const prev = annPast[annPast.length - 1];
                            setAnnPast((p) => p.slice(0, -1));
                            setAnnFuture((f) => [annotations, ...f]);
                            setAnnotations(prev);
                          }}
                          className="min-h-[40px] px-3 rounded-xl border border-[var(--ks-border)] text-xs font-semibold flex items-center gap-1 disabled:opacity-40"
                        >
                          <Undo2 className="w-3.5 h-3.5" />
                          {t(uiLang, "toolsUndo")}
                        </button>
                        <button
                          type="button"
                          disabled={annFuture.length === 0}
                          onClick={() => {
                            const next = annFuture[0];
                            setAnnFuture((f) => f.slice(1));
                            setAnnPast((p) => [...p, annotations]);
                            setAnnotations(next);
                          }}
                          className="min-h-[40px] px-3 rounded-xl border border-[var(--ks-border)] text-xs font-semibold flex items-center gap-1 disabled:opacity-40"
                        >
                          <Redo2 className="w-3.5 h-3.5" />
                          {t(uiLang, "toolsRedo")}
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5">
                      {(
                        [
                          { id: "text", label: "Text", icon: Type },
                          { id: "highlight", label: "Highlight", icon: Highlighter },
                          { id: "note", label: "Note", icon: StickyNote },
                          { id: "signature", label: "Sign", icon: PenLine },
                          { id: "drawing", label: "Draw", icon: Eraser },
                          { id: "image", label: "Image", icon: ImagePlus },
                        ] as const
                      ).map((k) => {
                        const KIcon = k.icon;
                        return (
                          <button
                            key={k.id}
                            type="button"
                            onClick={() => setAnnKind(k.id)}
                            className={`min-h-[44px] rounded-xl border text-[11px] font-semibold flex flex-col items-center justify-center gap-0.5 ${
                              annKind === k.id
                                ? "bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] border-transparent"
                                : "border-[var(--ks-border)]"
                            }`}
                          >
                            <KIcon className="w-3.5 h-3.5" />
                            {k.label}
                          </button>
                        );
                      })}
                    </div>

                    {(annKind === "text" || annKind === "note") && (
                      <input
                        dir="auto"
                        type="text"
                        value={annText}
                        onChange={(e) => setAnnText(e.target.value)}
                        placeholder={
                          annKind === "text"
                            ? "Text stamp (English, اردو, العربية)"
                            : "Sticky note text"
                        }
                        className="w-full min-h-[48px] px-3 rounded-xl border border-[var(--ks-border)] bg-[var(--ks-bg)] text-sm"
                      />
                    )}

                    {(annKind === "signature" || annKind === "drawing") && (
                      <div className="space-y-2">
                        <canvas
                          ref={drawCanvasRef}
                          width={640}
                          height={220}
                          onPointerDown={startStroke}
                          onPointerMove={moveStroke}
                          onPointerUp={endStroke}
                          onPointerLeave={endStroke}
                          className="w-full h-40 rounded-xl border border-[var(--ks-border-strong)] bg-white touch-none cursor-crosshair"
                        />
                        <button
                          type="button"
                          onClick={clearDrawCanvas}
                          className="min-h-[38px] px-3 rounded-lg border border-[var(--ks-border)] text-xs font-semibold"
                        >
                          Clear pad
                        </button>
                      </div>
                    )}

                    {annKind === "image" && (
                      <div className="space-y-2">
                        <button
                          type="button"
                          onClick={() => extraImageInputRef.current?.click()}
                          className="min-h-[48px] px-4 rounded-xl border border-[var(--ks-border-strong)] text-xs font-semibold"
                        >
                          {annImageData ? "Change overlay image" : "Pick JPG / PNG image"}
                        </button>
                        <input
                          ref={extraImageInputRef}
                          type="file"
                          accept="image/jpeg,image/png"
                          className="hidden"
                          onChange={async (e) => {
                            const f = e.target.files?.[0];
                            if (!f) return;
                            const reader = new FileReader();
                            reader.onload = () =>
                              setAnnImageData(String(reader.result || ""));
                            reader.readAsDataURL(f);
                          }}
                        />
                      </div>
                    )}

                    <div className="grid grid-cols-3 gap-2 text-xs">
                      <label className="space-y-1">
                        <span className="font-semibold">X ({annX}%)</span>
                        <input
                          type="range"
                          min={2}
                          max={80}
                          value={annX}
                          onChange={(e) => setAnnX(Number(e.target.value))}
                          className="w-full accent-[var(--ks-accent)]"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="font-semibold">Y ({annY}%)</span>
                        <input
                          type="range"
                          min={2}
                          max={85}
                          value={annY}
                          onChange={(e) => setAnnY(Number(e.target.value))}
                          className="w-full accent-[var(--ks-accent)]"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="font-semibold">Color</span>
                        <input
                          type="color"
                          value={annColor}
                          onChange={(e) => setAnnColor(e.target.value)}
                          className="w-full h-9 rounded-lg border border-[var(--ks-border)]"
                        />
                      </label>
                    </div>

                    <button
                      type="button"
                      onClick={handleAddAnnotation}
                      className="min-h-[48px] px-4 rounded-xl bg-[var(--ks-accent-soft)] text-[var(--ks-accent)] text-xs font-semibold"
                    >
                      + Add to page {overlayPageIdx + 1}
                    </button>

                    {annotations.length > 0 && (
                      <div className="text-xs text-[var(--ks-text-secondary)]">
                        Queued items: {annotations.length}
                      </div>
                    )}
                  </div>
                )}

                {/* Run / Cancel Action Row */}
                <div className="flex flex-wrap items-center gap-2 pt-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void runTool()}
                    className="flex-1 min-h-[50px] px-5 rounded-xl bg-[var(--ks-accent)] hover:bg-[var(--ks-accent-hover)] text-[var(--ks-accent-fg)] text-sm font-semibold flex items-center justify-center gap-2 disabled:opacity-65"
                  >
                    {busy ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <CheckCircle2 className="w-4 h-4" />
                    )}
                    <span>{busy ? progressLabel || t(uiLang, "toolsProcessing") : t(uiLang, "toolsStartBtn")}</span>
                  </button>
                  {busy && (
                    <button
                      type="button"
                      onClick={() => abortRef.current?.abort()}
                      className="min-h-[50px] px-4 rounded-xl border border-[var(--ks-danger)]/40 text-[var(--ks-danger)] text-sm font-semibold"
                    >
                      {t(uiLang, "toolsCancelBtn")}
                    </button>
                  )}
                </div>

                {busy && (
                  <div className="h-2 rounded-full bg-[var(--ks-bg-subtle)] overflow-hidden">
                    <div
                      className="h-full bg-[var(--ks-accent)] transition-[width] duration-200"
                      style={{ width: `${Math.max(4, Math.min(100, progressPct))}%` }}
                    />
                  </div>
                )}
              </div>
            )}

            {/* Word -> PDF Live Preview (docx-preview) + Native Print / Quick File */}
            {activeTool.id === "docx-to-pdf" && (
              <div className={`ks-card p-4 space-y-3 ${docxPrintHtml ? "" : "hidden"}`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-sm font-bold text-[var(--ks-accent)]">
                      Preview ready ({docxPageEstimate} page{docxPageEstimate === 1 ? "" : "s"})
                    </div>
                    <p className="text-xs text-[var(--ks-text-muted)]">
                      Choose &quot;Save as PDF&quot; in the print window to keep fonts, tables, images &amp; Urdu shaping.
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        const jobName = makeOutputCopyName(
                          files[0]?.name || "document.docx",
                          "converted",
                          "pdf"
                        );
                        const mode = triggerDocxPrintToPdf(
                          jobName,
                          docxPrintHtml,
                          docxPreviewRef.current
                        );
                        if (mode === "web") {
                          showToast("Choose 'Save as PDF' as your printer.", "info");
                        }
                      }}
                      className="min-h-[48px] px-4 rounded-xl bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] text-xs font-semibold inline-flex items-center gap-2"
                    >
                      <Download className="w-4 h-4" />
                      <span>Save as PDF / Print</span>
                    </button>
                  </div>
                </div>
                <div
                  ref={docxPreviewRef}
                  className="max-h-[420px] overflow-auto rounded-xl border border-[var(--ks-border)] bg-white text-black p-2"
                />
              </div>
            )}

            {/* Output Preview + Save / Share / Open */}
            {result && (
              <div className="ks-card p-4 border-[var(--ks-accent)]/40 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-sm font-bold text-[var(--ks-accent)]">
                      {t(uiLang, "toolsReadyTitle")}
                    </div>
                    <div className="text-xs font-mono-tabular text-[var(--ks-text-muted)] truncate">
                      {result.fileName} · {formatBytes(result.bytes.byteLength)}
                    </div>
                  </div>
                </div>

                {result.previewImageUrl && (
                  <img
                    src={result.previewImageUrl}
                    alt={result.fileName}
                    className="max-h-72 rounded-xl border border-[var(--ks-border)] mx-auto"
                  />
                )}

                {result.previewText && (
                  <pre
                    dir="auto"
                    className="whitespace-pre-wrap text-xs bg-[var(--ks-bg)] border border-[var(--ks-border)] rounded-xl p-3 max-h-48 overflow-auto font-sans"
                  >
                    {result.previewText}
                  </pre>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <button
                    type="button"
                    onClick={() => void handleSaveOrShare(false)}
                    className="min-h-[48px] px-4 rounded-xl bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] text-xs font-semibold flex items-center justify-center gap-1.5"
                  >
                    <Download className="w-4 h-4" />
                    <span>{t(uiLang, "toolsSaveBtn")}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSaveOrShare(true)}
                    className="min-h-[48px] px-4 rounded-xl border border-[var(--ks-border-strong)] text-xs font-semibold flex items-center justify-center gap-1.5"
                  >
                    <Share2 className="w-4 h-4" />
                    <span>{t(uiLang, "toolsShareBtn")}</span>
                  </button>
                  {result.canOpenInReader && (
                    <button
                      type="button"
                      onClick={() => void handleOpenInKitabSuno()}
                      className="min-h-[48px] px-4 rounded-xl border border-[var(--ks-border-strong)] text-xs font-semibold flex items-center justify-center gap-1.5 text-[var(--ks-accent)]"
                    >
                      <BookOpen className="w-4 h-4" />
                      <span>{t(uiLang, "toolsOpenInAppBtn")}</span>
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

export default ToolsScreen;
