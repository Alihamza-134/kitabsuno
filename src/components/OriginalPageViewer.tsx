import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Eye,
  Link2,
  Loader2,
  RefreshCw,
  RotateCcw,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import type {
  BookSourceType,
  OcrMaskedBand,
  OcrWordBox,
  SourceUriAccess,
} from "../types/book";
import { useAppStore } from "../store/useAppStore";
import { t } from "../i18n";
import {
  computeSentenceHighlightBoxes,
  type HighlightTextBox,
} from "../lib/highlightMatcher";
export { computeSentenceHighlightBoxes, type HighlightTextBox };
import {
  pdfjsLib,
  openPdfForBook,
  PDF_OPEN_TIMEOUT_MS,
  PDF_PAGE_OP_TIMEOUT_MS,
  withTimeout,
  type ManagedPdfDocument,
} from "../lib/pdfConfig";
import {
  getCachedPageEntry,
  getPersistedPageImageObjectUrl,
  putMemoryPageImageBlob,
  viewerProfiler,
} from "../lib/pageImageCache";

export interface OriginalPageViewerProps {
  bookId: string;
  bookTitle?: string;
  sourceType: BookSourceType;
  sourceUri?: string;
  sourceUriAccess?: SourceUriAccess;
  hasFolderOriginal?: boolean;
  fileSizeBytes?: number;
  sourceVersion?: number;
  originalExt?: string;
  pageNumber: number;
  isScanned?: boolean;
  ocrWordBoxes?: OcrWordBox[];
  maskedBands?: OcrMaskedBand[];
  showMaskDebugOverlay?: boolean;
  onToggleMaskDebug?: () => void;
  activeSentenceText?: string;
  activeWordText?: string;
}

type TextBox = HighlightTextBox;

async function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob | null> {
  if (typeof canvas.toBlob !== "function") return null;
  return await new Promise<Blob | null>((resolve) => {
    canvas.toBlob((blob) => resolve(blob), "image/jpeg", 0.9);
  });
}

const OriginalPageViewerInner: React.FC<OriginalPageViewerProps> = ({
  bookId,
  bookTitle,
  sourceType,
  sourceUri,
  sourceUriAccess,
  hasFolderOriginal,
  fileSizeBytes,
  sourceVersion,
  originalExt,
  pageNumber,
  isScanned,
  ocrWordBoxes,
  maskedBands,
  showMaskDebugOverlay,
  onToggleMaskDebug,
  activeSentenceText,
  activeWordText,
}) => {
  viewerProfiler.recordOriginalRender();

  const uiLang = useAppStore((s) => s.settings.uiLanguage);
  const relinkBookFile = useAppStore((s) => s.relinkBookFile);
  const retryBookPreview = useAppStore((s) => s.retryBookPreview);
  const logImportError = useAppStore((s) => s.logImportError);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const managedPdfRef = useRef<ManagedPdfDocument | null>(null);
  const loadedBookIdRef = useRef<string | null>(null);
  const loadedSourceVersionRef = useRef<number | undefined>(sourceVersion);
  const paintedPageKeyRef = useRef<string>("");
  const lastImageSrcRef = useRef<string | null>(null);
  const renderSeqRef = useRef(0);

  const [zoom, setZoom] = useState(1);
  const [containerWidth, setContainerWidth] = useState(0);
  const [imageObjectUrl, setImageObjectUrl] = useState<string | null>(null);
  const [isRendering, setIsRendering] = useState(false);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const [textBoxes, setTextBoxes] = useState<TextBox[]>([]);

  // Observe container resize so PDF sheet re-fits smoothly on rotation or split-view toggle
  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let timer: number | null = null;
    const ro = new ResizeObserver((entries) => {
      const w = Math.round(entries[0]?.contentRect.width || 0);
      if (w > 0) {
        if (timer !== null) window.clearTimeout(timer);
        timer = window.setTimeout(() => {
          setContainerWidth((prev) => (Math.abs(prev - w) > 16 ? w : prev));
        }, 160);
      }
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      if (timer !== null) window.clearTimeout(timer);
    };
  }, []);

  // Cleanup PDF doc when book changes or unmounts
  useEffect(() => {
    return () => {
      if (managedPdfRef.current) {
        managedPdfRef.current.destroy().catch(() => {});
        managedPdfRef.current = null;
        loadedBookIdRef.current = null;
      }
    };
  }, [bookId]);

  // Image books: load stable ObjectURL from rebuildable cache
  useEffect(() => {
    if (sourceType !== "image") {
      if (lastImageSrcRef.current !== null) {
        lastImageSrcRef.current = null;
        setImageObjectUrl(null);
      }
      return;
    }

    let cancelled = false;
    setRenderError(null);
    const immediate = getCachedPageEntry(bookId, pageNumber, "orig")?.objectUrl;
    if (immediate) {
      if (lastImageSrcRef.current !== immediate) {
        lastImageSrcRef.current = immediate;
        viewerProfiler.recordSrcChange();
        setImageObjectUrl(immediate);
      }
      setIsRendering(false);
      return;
    }

    setIsRendering(true);
    void getPersistedPageImageObjectUrl(bookId, pageNumber, "orig").then((url) => {
      if (cancelled) return;
      if (url) {
        if (lastImageSrcRef.current !== url) {
          lastImageSrcRef.current = url;
          viewerProfiler.recordSrcChange();
          setImageObjectUrl(url);
        }
        setIsRendering(false);
      } else {
        setIsRendering(false);
        setRenderError(
          "Cached page image was cleared. Tap Retry or re-import the photo."
        );
      }
    });

    return () => {
      cancelled = true;
    };
  }, [bookId, pageNumber, sourceType, retryNonce]);

  // PDF books: progressive canvas paint backed by ObjectURL LRU cache so page re-visits & OCR updates never flash
  useEffect(() => {
    if (sourceType === "image") return;
    const hasExternalSource = Boolean(
      sourceUri && sourceUriAccess !== "missing"
    );
    const hasAnySource =
      sourceType === "pdf" || Boolean(hasFolderOriginal) || hasExternalSource;
    if (!hasAnySource) return;

    const scaleBucket = String(Math.round(zoom * 100));
    const pageIdentity = `${bookId}:${pageNumber}:${scaleBucket}`;
    const alreadyPaintedSamePage =
      paintedPageKeyRef.current.startsWith(`${bookId}:${pageNumber}:`);

    const mySeq = ++renderSeqRef.current;
    let cancelled = false;
    let activeRenderTask: pdfjsLib.RenderTask | null = null;

    const renderPage = async () => {
      const canvas = canvasRef.current;
      const container = containerRef.current;

      // Fast path: paint cached high-res bitmap immediately with zero white flash
      const cached = getCachedPageEntry(bookId, pageNumber, scaleBucket);
      if (cached && canvas && container) {
        const img = new Image();
        const painted = await new Promise<boolean>((resolve) => {
          img.onload = () => {
            if (cancelled || mySeq !== renderSeqRef.current) {
              resolve(false);
              return;
            }
            const measuredWidth = containerWidth || container.clientWidth || 640;
            const displayW = Math.round(Math.max(280, measuredWidth - 2) * zoom);
            const aspect =
              img.naturalHeight / Math.max(1, img.naturalWidth);
            canvas.width = img.naturalWidth;
            canvas.height = img.naturalHeight;
            canvas.style.width = `${displayW}px`;
            canvas.style.height = `${Math.round(displayW * aspect)}px`;
            const ctx = canvas.getContext("2d", { alpha: false });
            if (ctx) {
              ctx.fillStyle = "#FFFFFF";
              ctx.fillRect(0, 0, canvas.width, canvas.height);
              ctx.drawImage(img, 0, 0);
            }
            paintedPageKeyRef.current = pageIdentity;
            viewerProfiler.recordCanvasRedraw();
            setIsRendering(false);
            resolve(true);
          };
          img.onerror = () => resolve(false);
          img.src = cached.objectUrl;
        });

        if (painted && !cancelled && mySeq === renderSeqRef.current) {
          // Ensure text overlay boxes exist if native PDF
          if (!isScanned) {
            try {
              if (
                !managedPdfRef.current ||
                loadedBookIdRef.current !== bookId ||
                loadedSourceVersionRef.current !== sourceVersion
              ) {
                const loaded = await openPdfForBook(
                  {
                    id: bookId,
                    sourceType,
                    sourceUri,
                    sourceUriAccess,
                    hasFolderOriginal,
                    fileSizeBytes,
                    originalExt,
                  } as never,
                  originalExt || "pdf"
                );
                if (loaded && !cancelled) {
                  managedPdfRef.current = loaded;
                  loadedBookIdRef.current = bookId;
                  loadedSourceVersionRef.current = sourceVersion;
                }
              }
              const pdf = managedPdfRef.current?.pdf;
              if (pdf && !cancelled && mySeq === renderSeqRef.current) {
                const p = await pdf.getPage(pageNumber);
                try {
                  const baseVp = p.getViewport({ scale: 1.0 });
                  const measuredW = containerWidth || container.clientWidth || 640;
                  const cssScale =
                    (Math.max(280, measuredW - 2) / Math.max(1, baseVp.width)) * zoom;
                  const displayVp = p.getViewport({ scale: cssScale });
                  const textContent = await p.getTextContent();
                  const boxes: TextBox[] = [];
                  for (const item of textContent.items) {
                    if (!("str" in item) || !item.str.trim()) continue;
                    const tx = pdfjsLib.Util.transform(
                      displayVp.transform,
                      item.transform
                    );
                    const fontHeight =
                      Math.hypot(tx[2], tx[3]) || item.height * cssScale || 12;
                    const itemWidth = Math.max(6, (item.width || 10) * cssScale);
                    const left = tx[4];
                    const top = tx[5] - fontHeight * 0.85;
                    boxes.push({
                      str: item.str.trim(),
                      leftPct: (left / displayVp.width) * 100,
                      topPct: (top / displayVp.height) * 100,
                      widthPct: (itemWidth / displayVp.width) * 100,
                      heightPct: ((fontHeight * 1.15) / displayVp.height) * 100,
                    });
                  }
                  if (!cancelled && mySeq === renderSeqRef.current) {
                    setTextBoxes(boxes);
                  }
                } finally {
                  p.cleanup();
                }
              }
            } catch {
              // Non-fatal text-box overlay hydration failure
            }
          }
          return;
        }
      }

      if (!alreadyPaintedSamePage) {
        setIsRendering(true);
      }
      setRenderError(null);
      if (!alreadyPaintedSamePage) {
        setTextBoxes([]);
      }

      let activePage: pdfjsLib.PDFPageProxy | null = null;
      let stage1Canvas: HTMLCanvasElement | null = null;
      let offscreen: HTMLCanvasElement | null = null;

      try {
        if (
          !managedPdfRef.current ||
          loadedBookIdRef.current !== bookId ||
          loadedSourceVersionRef.current !== sourceVersion
        ) {
          if (managedPdfRef.current) {
            await managedPdfRef.current.destroy().catch(() => {});
            managedPdfRef.current = null;
          }
          const loaded = await withTimeout(
            openPdfForBook(
              {
                id: bookId,
                sourceType,
                sourceUri,
                sourceUriAccess,
                hasFolderOriginal,
                fileSizeBytes,
                originalExt,
              } as never,
              originalExt || "pdf"
            ),
            PDF_OPEN_TIMEOUT_MS,
            "open original PDF"
          );
          if (cancelled || mySeq !== renderSeqRef.current) {
            await loaded?.destroy().catch(() => {});
            return;
          }
          if (!loaded) {
            const msg =
              "Original PDF file is unavailable locally. Tap Retry or relink the file.";
            setRenderError(msg);
            logImportError({
              bookId,
              title: bookTitle || bookId,
              step: "viewer_open_pdf",
              message: msg,
            });
            return;
          }
          managedPdfRef.current = loaded;
          loadedBookIdRef.current = bookId;
          loadedSourceVersionRef.current = sourceVersion;
        }

        const pdf = managedPdfRef.current?.pdf;
        if (!pdf || cancelled || mySeq !== renderSeqRef.current) return;

        const page = await withTimeout(
          pdf.getPage(pageNumber),
          PDF_PAGE_OP_TIMEOUT_MS,
          `load page ${pageNumber}`
        );
        activePage = page;
        if (cancelled || mySeq !== renderSeqRef.current) return;

        const targetCanvas = canvasRef.current;
        const targetContainer = containerRef.current;
        if (!targetCanvas || !targetContainer) return;

        const baseViewport = page.getViewport({ scale: 1.0 });
        const measuredWidth =
          containerWidth || targetContainer.clientWidth || 640;
        const availableWidth = Math.max(280, measuredWidth - 2);
        const cssScale =
          (availableWidth / Math.max(1, baseViewport.width)) * zoom;
        const displayViewport = page.getViewport({ scale: cssScale });

        // Stage 1: Fast low-res immediate paint when changing pages
        const fastScale = Math.min(cssScale, 0.55);
        if (!alreadyPaintedSamePage) {
          const fastViewport = page.getViewport({ scale: fastScale });
          stage1Canvas = document.createElement("canvas");
          stage1Canvas.width = Math.max(1, Math.round(fastViewport.width));
          stage1Canvas.height = Math.max(1, Math.round(fastViewport.height));
          const s1Ctx = stage1Canvas.getContext("2d", { alpha: false });
          if (s1Ctx) {
            s1Ctx.fillStyle = "#FFFFFF";
            s1Ctx.fillRect(0, 0, stage1Canvas.width, stage1Canvas.height);
            activeRenderTask = page.render({
              canvasContext: s1Ctx,
              viewport: fastViewport,
              canvas: stage1Canvas,
              background: "#FFFFFF",
            });
            await withTimeout(
              activeRenderTask.promise,
              PDF_PAGE_OP_TIMEOUT_MS,
              `fast preview page ${pageNumber}`
            );
            if (cancelled || mySeq !== renderSeqRef.current) return;

            targetCanvas.width = stage1Canvas.width;
            targetCanvas.height = stage1Canvas.height;
            targetCanvas.style.width = `${Math.round(displayViewport.width)}px`;
            targetCanvas.style.height = `${Math.round(displayViewport.height)}px`;
            const vCtx1 = targetCanvas.getContext("2d", { alpha: false });
            if (vCtx1) {
              vCtx1.fillStyle = "#FFFFFF";
              vCtx1.fillRect(0, 0, targetCanvas.width, targetCanvas.height);
              vCtx1.drawImage(stage1Canvas, 0, 0);
            }
            paintedPageKeyRef.current = pageIdentity;
            viewerProfiler.recordCanvasRedraw();
            setIsRendering(false);
          }
          stage1Canvas.width = 0;
          stage1Canvas.height = 0;
        }

        // Stage 2: Crisp DPR upgrade in background
        const desiredDpr = Math.min(2.0, window.devicePixelRatio || 1.5);
        const maxSide = 2200;
        const maxArea = 4_200_000;
        let effectiveScale = cssScale * desiredDpr;
        const rawW = baseViewport.width * effectiveScale;
        const rawH = baseViewport.height * effectiveScale;
        if (Math.max(rawW, rawH) > maxSide) {
          effectiveScale *= maxSide / Math.max(rawW, rawH);
        }
        if (
          baseViewport.width *
            effectiveScale *
            (baseViewport.height * effectiveScale) >
          maxArea
        ) {
          effectiveScale *= Math.sqrt(
            maxArea /
              (baseViewport.width *
                effectiveScale *
                (baseViewport.height * effectiveScale))
          );
        }

        if (
          (alreadyPaintedSamePage || effectiveScale > fastScale * 1.15) &&
          !cancelled &&
          mySeq === renderSeqRef.current
        ) {
          const renderViewport = page.getViewport({ scale: effectiveScale });
          offscreen = document.createElement("canvas");
          offscreen.width = Math.max(1, Math.round(renderViewport.width));
          offscreen.height = Math.max(1, Math.round(renderViewport.height));
          const offCtx = offscreen.getContext("2d", { alpha: false });
          if (offCtx) {
            offCtx.fillStyle = "#FFFFFF";
            offCtx.fillRect(0, 0, offscreen.width, offscreen.height);

            activeRenderTask = page.render({
              canvasContext: offCtx,
              viewport: renderViewport,
              canvas: offscreen,
              background: "#FFFFFF",
            });
            await withTimeout(
              activeRenderTask.promise,
              PDF_PAGE_OP_TIMEOUT_MS,
              `sharpen page ${pageNumber}`
            );

            if (cancelled || mySeq !== renderSeqRef.current) return;

            targetCanvas.width = offscreen.width;
            targetCanvas.height = offscreen.height;
            targetCanvas.style.width = `${Math.round(displayViewport.width)}px`;
            targetCanvas.style.height = `${Math.round(displayViewport.height)}px`;

            const visibleCtx = targetCanvas.getContext("2d", { alpha: false });
            if (visibleCtx) {
              visibleCtx.fillStyle = "#FFFFFF";
              visibleCtx.fillRect(0, 0, targetCanvas.width, targetCanvas.height);
              visibleCtx.drawImage(offscreen, 0, 0);
            }
            paintedPageKeyRef.current = pageIdentity;
            viewerProfiler.recordCanvasRedraw();

            // Cache rendered bitmap into bounded ObjectURL LRU for instant blink-free revisit
            const blob = await canvasToBlob(offscreen);
            if (blob && !cancelled) {
              putMemoryPageImageBlob(bookId, pageNumber, blob, scaleBucket, {
                width: offscreen.width,
                height: offscreen.height,
              });
            }
          }
        }

        // Collect text boxes for live highlight overlays on native text PDFs
        if (!isScanned && !cancelled && mySeq === renderSeqRef.current) {
          const textContent = await page.getTextContent();
          const boxes: TextBox[] = [];
          const vpWidth = displayViewport.width;
          const vpHeight = displayViewport.height;

          for (const item of textContent.items) {
            if (!("str" in item) || !item.str.trim()) continue;
            const tx = pdfjsLib.Util.transform(
              displayViewport.transform,
              item.transform
            );
            const fontHeight =
              Math.hypot(tx[2], tx[3]) || item.height * cssScale || 12;
            const itemWidth = Math.max(6, (item.width || 10) * cssScale);
            const left = tx[4];
            const top = tx[5] - fontHeight * 0.85;

            boxes.push({
              str: item.str.trim(),
              leftPct: (left / vpWidth) * 100,
              topPct: (top / vpHeight) * 100,
              widthPct: (itemWidth / vpWidth) * 100,
              heightPct: ((fontHeight * 1.15) / vpHeight) * 100,
            });
          }
          if (!cancelled && mySeq === renderSeqRef.current) {
            setTextBoxes(boxes);
          }
        }
      } catch (err) {
        if (cancelled || mySeq !== renderSeqRef.current) return;
        const msg =
          err instanceof Error ? err.message : "Could not render PDF page.";
        if (!msg.toLowerCase().includes("cancel")) {
          setRenderError(msg);
          logImportError({
            bookId,
            title: `${bookTitle || bookId} (p.${pageNumber})`,
            step: "viewer_render_page",
            message: msg,
          });
        }
      } finally {
        if (stage1Canvas) {
          stage1Canvas.width = 0;
          stage1Canvas.height = 0;
        }
        if (offscreen) {
          offscreen.width = 0;
          offscreen.height = 0;
        }
        activePage?.cleanup();
        if (!cancelled && mySeq === renderSeqRef.current) {
          setIsRendering(false);
        }
      }
    };

    void renderPage();

    return () => {
      cancelled = true;
      try {
        activeRenderTask?.cancel();
      } catch {
        // Ignore
      }
    };
    // Deliberately exclude isScanned/ocrWordBoxes/book object so background OCR never flashes preview
  }, [
    bookId,
    bookTitle,
    sourceType,
    sourceUri,
    sourceUriAccess,
    hasFolderOriginal,
    fileSizeBytes,
    sourceVersion,
    originalExt,
    pageNumber,
    zoom,
    containerWidth,
    retryNonce,
    logImportError,
  ]);

  // Unified live highlight overlay: works on native text PDFs (textBoxes) AND scanned pages (ocrWordBoxes)
  const highlightOverlay = useMemo(() => {
    const sourceBoxes: TextBox[] = !isScanned
      ? textBoxes
      : (ocrWordBoxes || []).map((b) => ({
          str: b.text,
          leftPct: b.leftPct,
          topPct: b.topPct,
          widthPct: b.widthPct,
          heightPct: b.heightPct,
        }));
    return computeSentenceHighlightBoxes(
      sourceBoxes,
      activeSentenceText,
      activeWordText
    );
  }, [isScanned, textBoxes, ocrWordBoxes, activeSentenceText, activeWordText]);

  const handleRetryClick = () => {
    paintedPageKeyRef.current = "";
    setRenderError(null);
    if (managedPdfRef.current) {
      void managedPdfRef.current.destroy().catch(() => {});
      managedPdfRef.current = null;
      loadedBookIdRef.current = null;
      loadedSourceVersionRef.current = undefined;
    }
    setRetryNonce((n) => n + 1);
    if (pageNumber === 1) {
      void retryBookPreview(bookId);
    }
  };

  const handleRelinkClick = async () => {
    const ok = await relinkBookFile(bookId);
    if (ok) {
      paintedPageKeyRef.current = "";
      setRenderError(null);
      if (managedPdfRef.current) {
        void managedPdfRef.current.destroy().catch(() => {});
        managedPdfRef.current = null;
        loadedBookIdRef.current = null;
        loadedSourceVersionRef.current = undefined;
      }
      setRetryNonce((n) => n + 1);
    }
  };

  const hasMaskBands = Boolean(maskedBands && maskedBands.length > 0);

  return (
    <div className="space-y-2">
      {/* Compact Sheet Control Strip */}
      <div className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-lg border border-slate-200/90 dark:border-slate-800 bg-white dark:bg-[#141922]">
        <div className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400">
          <span className="font-semibold text-slate-900 dark:text-slate-100 font-mono-tabular">
            Page {pageNumber}
          </span>
          {isScanned && (
            <>
              <span aria-hidden="true">·</span>
              <span>Scanned Sheet</span>
            </>
          )}
          {hasMaskBands && onToggleMaskDebug && (
            <button
              type="button"
              onClick={onToggleMaskDebug}
              className={`min-h-[28px] px-2 rounded-md text-[11px] font-semibold inline-flex items-center gap-1 border transition-colors ${
                showMaskDebugOverlay
                  ? "bg-amber-500/20 text-amber-700 dark:text-amber-300 border-amber-500/50"
                  : "border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300"
              }`}
            >
              <Eye className="w-3 h-3" />
              <span>{t(uiLang, "ocrMaskOverlayShort")}</span>
            </button>
          )}
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() =>
              setZoom((z) => Math.max(0.75, Number((z - 0.15).toFixed(2))))
            }
            aria-label="Zoom out"
            title="Zoom out"
            className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded-md text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
          >
            <ZoomOut className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => setZoom(1)}
            aria-label="Fit width (100%)"
            title="Fit width (100%)"
            className="min-h-[34px] px-2.5 rounded-md text-xs font-mono-tabular text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-1.5 transition-colors whitespace-nowrap"
          >
            <span>{Math.round(zoom * 100)}%</span>
            {zoom !== 1 && <RotateCcw className="w-3 h-3 opacity-60" />}
          </button>
          <button
            type="button"
            onClick={() =>
              setZoom((z) => Math.min(2.0, Number((z + 0.15).toFixed(2))))
            }
            aria-label="Zoom in"
            title="Zoom in"
            className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded-md text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
          >
            <ZoomIn className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Authentic Paper Sheet Frame */}
      <div
        ref={containerRef}
        className="desk-scroll relative w-full min-h-[280px] overflow-x-auto rounded-md border border-slate-300/90 dark:border-slate-700/80 bg-white shadow-[0_2px_16px_rgba(15,23,42,0.09)] dark:shadow-[0_6px_28px_rgba(0,0,0,0.45)]"
      >
        {isRendering && (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-white/85 backdrop-blur-[1px]">
            <Loader2 className="w-6 h-6 animate-spin text-teal-700" />
          </div>
        )}

        {sourceUriAccess === "missing" ? (
          <div className="p-8 text-center space-y-3 bg-white">
            <p className="text-sm text-slate-700 font-medium">
              {t(uiLang, "linkedFileMissingBadge")}
            </p>
            <button
              type="button"
              onClick={() => void relinkBookFile(bookId)}
              className="min-h-[44px] px-4 rounded-xl bg-teal-700 text-white text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <Link2 className="w-4 h-4" />
              <span>{t(uiLang, "tapToRelink")}</span>
            </button>
          </div>
        ) : renderError ? (
          <div className="p-8 text-center space-y-3 bg-white">
            <p className="text-sm text-slate-600">{renderError}</p>
            <div className="flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                onClick={handleRetryClick}
                className="min-h-[44px] px-4 rounded-xl bg-teal-700 text-white text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <RefreshCw className="w-4 h-4" />
                <span>{t(uiLang, "retryPreviewBtn")}</span>
              </button>
              {sourceType !== "image" && (
                <button
                  type="button"
                  onClick={() => void handleRelinkClick()}
                  className="min-h-[44px] px-4 rounded-xl border border-teal-700/40 bg-teal-50 text-teal-800 text-xs font-semibold inline-flex items-center gap-1.5"
                >
                  <Link2 className="w-4 h-4" />
                  <span>{t(uiLang, "relinkFileBtn")}</span>
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="relative inline-block min-w-full bg-white">
            {sourceType === "image" && imageObjectUrl ? (
              <img
                src={imageObjectUrl}
                alt={`Original page ${pageNumber}`}
                referrerPolicy="no-referrer"
                style={{ width: `${Math.round(zoom * 100)}%`, maxWidth: "none" }}
                className="block mx-auto h-auto select-none bg-white"
              />
            ) : (
              <canvas ref={canvasRef} className="block mx-auto bg-white" />
            )}

            {/* Debug Overlay: Visual Masked Watermark Strips (<= 6% edge strips) */}
            {showMaskDebugOverlay &&
              (maskedBands || []).map((band, idx) => (
                <div
                  key={`mask-${idx}`}
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-0 border-2 border-dashed border-amber-600 bg-amber-400/28 flex items-center justify-center"
                  style={{
                    top: `${band.topPct}%`,
                    height: `${Math.max(1.5, band.heightPct)}%`,
                  }}
                >
                  <span className="px-2 py-0.5 rounded bg-amber-900/80 text-white text-[10px] font-mono-tabular">
                    MASKED ({band.role})
                  </span>
                </div>
              ))}

            {highlightOverlay.lineBoxes.map((b, i) => (
              <div
                key={`line-${i}`}
                aria-hidden="true"
                className="pointer-events-none absolute rounded-xs bg-teal-500/14 transition-opacity duration-150"
                style={{
                  left: `${b.leftPct}%`,
                  top: `${b.topPct}%`,
                  width: `${b.widthPct}%`,
                  height: `${b.heightPct}%`,
                }}
              />
            ))}
            {highlightOverlay.wordBoxes.map((b, i) => (
              <div
                key={`word-${i}`}
                aria-hidden="true"
                className="pointer-events-none absolute rounded-xs bg-teal-500/32 ring-1 ring-teal-700/50 transition-all duration-120"
                style={{
                  left: `${b.leftPct}%`,
                  top: `${b.topPct}%`,
                  width: `${b.widthPct}%`,
                  height: `${b.heightPct}%`,
                }}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

export const OriginalPageViewer = React.memo(OriginalPageViewerInner);
