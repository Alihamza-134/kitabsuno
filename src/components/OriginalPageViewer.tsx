import React, { useEffect, useMemo, useRef, useState } from "react";
import { Link2, Loader2, RotateCcw, ZoomIn, ZoomOut } from "lucide-react";
import type { Book } from "../types/book";
import { useAppStore } from "../store/useAppStore";
import { t } from "../i18n";
import {
  pdfjsLib,
  openPdfForBook,
  type ManagedPdfDocument,
} from "../lib/pdfConfig";

interface OriginalPageViewerProps {
  book?: Book;
  bookId: string;
  hasStoredPdfBlob?: boolean;
  hasFolderOriginal?: boolean;
  originalExt?: string;
  pageNumber: number;
  imageDataUrl?: string;
  isScanned?: boolean;
  activeSentenceText?: string;
  activeWordText?: string;
}

interface TextBox {
  str: string;
  leftPct: number;
  topPct: number;
  widthPct: number;
  heightPct: number;
}

export const OriginalPageViewer: React.FC<OriginalPageViewerProps> = ({
  book,
  bookId,
  hasStoredPdfBlob,
  hasFolderOriginal,
  originalExt,
  pageNumber,
  imageDataUrl,
  isScanned,
  activeSentenceText,
  activeWordText,
}) => {
  const uiLang = useAppStore((s) => s.settings.uiLanguage);
  const relinkBookFile = useAppStore((s) => s.relinkBookFile);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const managedPdfRef = useRef<ManagedPdfDocument | null>(null);
  const loadedBookIdRef = useRef<string | null>(null);
  const renderSeqRef = useRef(0);

  const [zoom, setZoom] = useState(1);
  const [containerWidth, setContainerWidth] = useState(0);
  const [isRendering, setIsRendering] = useState(false);
  const [renderError, setRenderError] = useState<string | null>(null);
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
          setContainerWidth((prev) => (Math.abs(prev - w) > 12 ? w : prev));
        }, 140);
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

  useEffect(() => {
    const hasExternalSource = Boolean(
      book?.sourceUri && book.sourceUriAccess !== "missing"
    );
    if ((!hasStoredPdfBlob && !hasFolderOriginal && !hasExternalSource) || imageDataUrl) {
      return;
    }

    const mySeq = ++renderSeqRef.current;
    let cancelled = false;
    let activeRenderTask: pdfjsLib.RenderTask | null = null;

    const renderPage = async () => {
      setIsRendering(true);
      setRenderError(null);
      setTextBoxes([]);

      let activePage: pdfjsLib.PDFPageProxy | null = null;
      let offscreen: HTMLCanvasElement | null = null;

      try {
        if (!managedPdfRef.current || loadedBookIdRef.current !== bookId) {
          if (managedPdfRef.current) {
            await managedPdfRef.current.destroy().catch(() => {});
            managedPdfRef.current = null;
          }
          const loaded = await openPdfForBook(
            book || bookId,
            originalExt || "pdf"
          );
          if (cancelled || mySeq !== renderSeqRef.current) {
            await loaded?.destroy().catch(() => {});
            return;
          }
          if (!loaded) {
            setRenderError(
              "Original PDF file is unavailable locally. Switch to Text View above to continue reading."
            );
            return;
          }
          managedPdfRef.current = loaded;
          loadedBookIdRef.current = bookId;
        }

        const pdf = managedPdfRef.current?.pdf;
        if (!pdf || cancelled || mySeq !== renderSeqRef.current) return;

        const page = await pdf.getPage(pageNumber);
        activePage = page;
        if (cancelled || mySeq !== renderSeqRef.current) return;

        const canvas = canvasRef.current;
        const container = containerRef.current;
        if (!canvas || !container) return;

        const baseViewport = page.getViewport({ scale: 1.0 });
        const measuredWidth = containerWidth || container.clientWidth || 640;
        const availableWidth = Math.max(280, measuredWidth - 2);
        const cssScale = (availableWidth / Math.max(1, baseViewport.width)) * zoom;

        // Clamp render pixel dimensions to avoid mobile GPU black-canvas overflow
        const desiredDpr = Math.min(2.0, window.devicePixelRatio || 1.5);
        const displayViewport = page.getViewport({ scale: cssScale });
        const maxSide = 2200;
        const maxArea = 4_200_000;
        let effectiveScale = cssScale * desiredDpr;
        const rawW = baseViewport.width * effectiveScale;
        const rawH = baseViewport.height * effectiveScale;
        if (Math.max(rawW, rawH) > maxSide) {
          effectiveScale *= maxSide / Math.max(rawW, rawH);
        }
        if (baseViewport.width * effectiveScale * (baseViewport.height * effectiveScale) > maxArea) {
          effectiveScale *= Math.sqrt(
            maxArea /
              (baseViewport.width *
                effectiveScale *
                (baseViewport.height * effectiveScale))
          );
        }
        const renderViewport = page.getViewport({ scale: effectiveScale });

        // Render onto a fresh offscreen canvas first so visible canvas never flashes black or collides
        offscreen = document.createElement("canvas");
        offscreen.width = Math.max(1, Math.round(renderViewport.width));
        offscreen.height = Math.max(1, Math.round(renderViewport.height));
        const offCtx = offscreen.getContext("2d", { alpha: false });
        if (!offCtx) return;

        offCtx.fillStyle = "#FFFFFF";
        offCtx.fillRect(0, 0, offscreen.width, offscreen.height);

        activeRenderTask = page.render({
          canvasContext: offCtx,
          viewport: renderViewport,
          canvas: offscreen,
          background: "#FFFFFF",
        });
        await activeRenderTask.promise;

        if (cancelled || mySeq !== renderSeqRef.current) return;

        // Composite finished offscreen sheet onto white-backed visible canvas
        canvas.width = offscreen.width;
        canvas.height = offscreen.height;
        canvas.style.width = `${Math.round(displayViewport.width)}px`;
        canvas.style.height = `${Math.round(displayViewport.height)}px`;

        const visibleCtx = canvas.getContext("2d", { alpha: false });
        if (visibleCtx) {
          visibleCtx.fillStyle = "#FFFFFF";
          visibleCtx.fillRect(0, 0, canvas.width, canvas.height);
          visibleCtx.drawImage(offscreen, 0, 0);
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
        const msg = err instanceof Error ? err.message : "";
        if (!msg.toLowerCase().includes("cancel")) {
          setRenderError(
            "Could not render this original PDF page. Switch to Text View above to read."
          );
        }
      } finally {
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
  }, [
    book,
    bookId,
    hasStoredPdfBlob,
    hasFolderOriginal,
    originalExt,
    pageNumber,
    imageDataUrl,
    isScanned,
    zoom,
    containerWidth,
  ]);

  // Group text boxes into lines and locate the active sentence/word accurately
  const highlightOverlay = useMemo(() => {
    if (isScanned || textBoxes.length === 0 || !activeSentenceText) {
      return { lineBoxes: [] as TextBox[], wordBoxes: [] as TextBox[] };
    }

    const cleanSentence = activeSentenceText
      .replace(/[^\p{L}\p{N}\s]/gu, "")
      .toLowerCase()
      .trim();
    const cleanWord = (activeWordText || "")
      .replace(/[^\p{L}\p{N}]/gu, "")
      .toLowerCase()
      .trim();
    const sentenceWords = cleanSentence
      .split(/\s+/)
      .filter((w) => w.length >= 2);

    if (sentenceWords.length === 0) {
      return { lineBoxes: [] as TextBox[], wordBoxes: [] as TextBox[] };
    }

    const lines: Array<{ avgTop: number; boxes: TextBox[]; score: number }> = [];
    for (const box of textBoxes) {
      const existing = lines.find((l) => Math.abs(l.avgTop - box.topPct) < 1.2);
      if (existing) {
        existing.boxes.push(box);
      } else {
        lines.push({ avgTop: box.topPct, boxes: [box], score: 0 });
      }
    }

    for (const line of lines) {
      const lineStr = line.boxes
        .map((b) => b.str)
        .join(" ")
        .replace(/[^\p{L}\p{N}\s]/gu, "")
        .toLowerCase();
      let hits = 0;
      for (const sw of sentenceWords) {
        if (lineStr.includes(sw)) hits++;
      }
      if (cleanWord && cleanWord.length >= 2 && lineStr.includes(cleanWord)) {
        hits += 2;
      }
      line.score = hits;
    }

    const maxScore = Math.max(...lines.map((l) => l.score), 0);
    if (maxScore < 2) {
      return { lineBoxes: [] as TextBox[], wordBoxes: [] as TextBox[] };
    }

    const matchedLines = lines.filter(
      (l) => l.score >= Math.max(2, Math.floor(maxScore * 0.6))
    );
    const lineBoxes = matchedLines.flatMap((l) => l.boxes);
    const wordBoxes = cleanWord
      ? lineBoxes.filter((b) => {
          const cleanBox = b.str
            .replace(/[^\p{L}\p{N}\s]/gu, "")
            .toLowerCase();
          return cleanBox.includes(cleanWord);
        })
      : [];

    return { lineBoxes, wordBoxes };
  }, [isScanned, textBoxes, activeSentenceText, activeWordText]);

  return (
    <div className="space-y-2">
      {/* Compact Adobe/WPS Sheet Control Strip */}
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

        {book?.sourceUriAccess === "missing" ? (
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
          <div className="p-8 text-center text-sm text-slate-600 bg-white">
            {renderError}
          </div>
        ) : imageDataUrl ? (
          <img
            src={imageDataUrl}
            alt={`Original page ${pageNumber}`}
            referrerPolicy="no-referrer"
            style={{ width: `${Math.round(zoom * 100)}%`, maxWidth: "none" }}
            className="block mx-auto h-auto select-none bg-white"
          />
        ) : (
          <div className="relative inline-block min-w-full bg-white">
            <canvas ref={canvasRef} className="block mx-auto bg-white" />
            {highlightOverlay.lineBoxes.map((b, i) => (
              <div
                key={`line-${i}`}
                aria-hidden="true"
                className="pointer-events-none absolute rounded-xs bg-teal-500/12 transition-opacity duration-150"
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
                className="pointer-events-none absolute rounded-xs bg-teal-500/28 ring-1 ring-teal-700/45 transition-all duration-120"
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
