import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Link2,
  Loader2,
  RefreshCw,
  RotateCcw,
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
import {
  inspectPdfTextLayerCorruption,
  isCorruptedPdfTextItem,
  type PdfTextItemForCorruptionCheck,
} from "../lib/textProcessor";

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
  onCorruptedTextLayer?: (pageNumber: number) => void;
  zoom?: number;
  onZoomChange?: (nextZoom: number) => void;
}

type TextBox = HighlightTextBox;

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 3.0;
const ZOOM_STEP = 0.25;
const DOUBLE_TAP_ZOOM = 1.75;

function clampZoom(val: number): number {
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Number(val.toFixed(2))));
}

function getQualityTier(zoomVal: number): number {
  if (zoomVal > 2.0) return 2.5;
  if (zoomVal > 1.35) return 1.8;
  return 1.25;
}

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
  activeSentenceText,
  activeWordText,
  onCorruptedTextLayer,
  zoom: controlledZoom,
  onZoomChange,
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
  const onCorruptedTextLayerRef = useRef(onCorruptedTextLayer);
  const reportedCorruptPagesRef = useRef<Set<string>>(new Set());
  const textBoxesLoadedKeyRef = useRef<string>("");

  // Zoom gesture refs (for focal-point scroll preservation)
  const pendingAnchorRef = useRef<{
    rx: number;
    ry: number;
    offsetX: number;
    offsetY: number;
  } | null>(null);
  const pinchStateRef = useRef<{
    startDist: number;
    startZoom: number;
    rx: number;
    ry: number;
    midOffsetX: number;
    midOffsetY: number;
  } | null>(null);
  const lastTapRef = useRef<{ time: number; x: number; y: number } | null>(null);
  const gestureStartZoomRef = useRef<number | null>(null);
  const zoomPillTimerRef = useRef<number | null>(null);
  const controlledZoomRef = useRef(controlledZoom);
  controlledZoomRef.current = controlledZoom;
  const onZoomChangeRef = useRef(onZoomChange);
  onZoomChangeRef.current = onZoomChange;

  useEffect(() => {
    onCorruptedTextLayerRef.current = onCorruptedTextLayer;
  }, [onCorruptedTextLayer]);

  const [internalZoom, setInternalZoom] = useState(1);
  const [zoomPillVisible, setZoomPillVisible] = useState(false);
  const zoom = controlledZoom !== undefined ? clampZoom(controlledZoom) : internalZoom;
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;

  const setZoomRef = useRef<(next: number, clientX?: number, clientY?: number) => void>(
    () => {}
  );
  const flashZoomPillRef = useRef<() => void>(() => {});

  const flashZoomPill = () => {
    setZoomPillVisible(true);
    if (zoomPillTimerRef.current) window.clearTimeout(zoomPillTimerRef.current);
    zoomPillTimerRef.current = window.setTimeout(() => {
      setZoomPillVisible(false);
    }, 1400);
  };
  flashZoomPillRef.current = flashZoomPill;

  useEffect(() => {
    return () => {
      if (zoomPillTimerRef.current) window.clearTimeout(zoomPillTimerRef.current);
    };
  }, []);

  const [debouncedTier, setDebouncedTier] = useState(() => getQualityTier(zoom));
  const [containerWidth, setContainerWidth] = useState(0);
  const [pageAspect, setPageAspect] = useState(1.414);
  const [imageObjectUrl, setImageObjectUrl] = useState<string | null>(null);
  const [isRendering, setIsRendering] = useState(false);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const [textBoxes, setTextBoxes] = useState<TextBox[]>([]);

  const applyZoom = (nextRaw: number, clientX?: number, clientY?: number) => {
    const next = clampZoom(nextRaw);
    const curr = zoomRef.current;
    const el = containerRef.current;
    if (el && next !== curr) {
      const rect = el.getBoundingClientRect();
      const offsetX = clientX !== undefined ? clientX - rect.left : el.clientWidth / 2;
      const offsetY = clientY !== undefined ? clientY - rect.top : el.clientHeight / 2;
      const contentW = Math.max(1, el.scrollWidth);
      const contentH = Math.max(1, el.scrollHeight);
      pendingAnchorRef.current = {
        rx: (el.scrollLeft + offsetX) / contentW,
        ry: (el.scrollTop + offsetY) / contentH,
        offsetX,
        offsetY,
      };
      flashZoomPill();
    }
    if (controlledZoomRef.current === undefined) {
      setInternalZoom(next);
    }
    onZoomChangeRef.current?.(next);
  };
  setZoomRef.current = applyZoom;

  // Debounce resolution tier upgrades so zooming scales instantly at 60fps with no flash
  useEffect(() => {
    const targetTier = getQualityTier(zoom);
    if (targetTier <= debouncedTier) return;
    const id = window.setTimeout(() => {
      setDebouncedTier((prev) => (targetTier > prev ? targetTier : prev));
    }, 220);
    return () => window.clearTimeout(id);
  }, [zoom, debouncedTier]);

  // Reset quality tier when switching page/book
  useEffect(() => {
    setDebouncedTier(getQualityTier(zoomRef.current));
  }, [bookId, pageNumber]);

  // Measure container width smoothly on mount and resize
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const initialW = Math.round(el.clientWidth || 0);
    if (initialW > 0) setContainerWidth(initialW);
    if (typeof ResizeObserver === "undefined") return;
    let timer: number | null = null;
    const ro = new ResizeObserver((entries) => {
      const w = Math.round(entries[0]?.contentRect.width || 0);
      if (w > 0) {
        if (timer !== null) window.clearTimeout(timer);
        timer = window.setTimeout(() => {
          setContainerWidth((prev) => (Math.abs(prev - w) > 8 ? w : prev));
        }, 120);
      }
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      if (timer !== null) window.clearTimeout(timer);
    };
  }, []);

  const availableWidth = Math.max(
    260,
    (containerWidth || containerRef.current?.clientWidth || 640) - 2
  );
  const displayW = Math.round(availableWidth * zoom);
  const displayH = Math.round(displayW * pageAspect);

  // Restore scroll focal point immediately after zoom changes
  useEffect(() => {
    const el = containerRef.current;
    const anchor = pendingAnchorRef.current;
    if (!el || !anchor) return;
    pendingAnchorRef.current = null;
    const raf = window.requestAnimationFrame(() => {
      const nextLeft = anchor.rx * el.scrollWidth - anchor.offsetX;
      const nextTop = anchor.ry * el.scrollHeight - anchor.offsetY;
      el.scrollLeft = Math.max(0, nextLeft);
      el.scrollTop = Math.max(0, nextTop);
    });
    return () => window.cancelAnimationFrame(raf);
  }, [zoom, displayW, displayH]);

  // Native non-passive pinch-to-zoom, iOS gesture fallback, and Ctrl/Meta+wheel zoom listeners
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const restoreTouchAction = () => {
      el.style.touchAction = "pan-x pan-y";
    };

    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      e.stopPropagation();
      const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
      setZoomRef.current(zoomRef.current * factor, e.clientX, e.clientY);
    };

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 2) {
        e.preventDefault();
        e.stopPropagation();
        el.style.touchAction = "none";
        const t0 = e.touches[0];
        const t1 = e.touches[1];
        const dist = Math.hypot(t0.clientX - t1.clientX, t0.clientY - t1.clientY);
        const midX = (t0.clientX + t1.clientX) / 2;
        const midY = (t0.clientY + t1.clientY) / 2;
        const rect = el.getBoundingClientRect();
        const midOffsetX = midX - rect.left;
        const midOffsetY = midY - rect.top;
        pinchStateRef.current = {
          startDist: Math.max(12, dist),
          startZoom: zoomRef.current,
          rx: (el.scrollLeft + midOffsetX) / Math.max(1, el.scrollWidth),
          ry: (el.scrollTop + midOffsetY) / Math.max(1, el.scrollHeight),
          midOffsetX,
          midOffsetY,
        };
        lastTapRef.current = null;
        flashZoomPillRef.current();
      }
    };

    const onTouchMove = (e: TouchEvent) => {
      const state = pinchStateRef.current;
      if (e.touches.length === 2 && state) {
        e.preventDefault();
        e.stopPropagation();
        const t0 = e.touches[0];
        const t1 = e.touches[1];
        const dist = Math.hypot(t0.clientX - t1.clientX, t0.clientY - t1.clientY);
        const nextZoom = clampZoom(state.startZoom * (dist / state.startDist));
        const rect = el.getBoundingClientRect();
        const midOffsetX = (t0.clientX + t1.clientX) / 2 - rect.left;
        const midOffsetY = (t0.clientY + t1.clientY) / 2 - rect.top;
        pendingAnchorRef.current = {
          rx: state.rx,
          ry: state.ry,
          offsetX: midOffsetX,
          offsetY: midOffsetY,
        };
        flashZoomPillRef.current();
        if (controlledZoomRef.current === undefined) {
          setInternalZoom(nextZoom);
        }
        onZoomChangeRef.current?.(nextZoom);
      }
    };

    const onTouchEnd = (e: TouchEvent) => {
      if (pinchStateRef.current && e.touches.length < 2) {
        pinchStateRef.current = null;
        restoreTouchAction();
        return;
      }
      if (e.changedTouches.length === 1 && e.touches.length === 0) {
        restoreTouchAction();
        const touch = e.changedTouches[0];
        const now = Date.now();
        const prev = lastTapRef.current;
        if (
          prev &&
          now - prev.time < 280 &&
          Math.hypot(touch.clientX - prev.x, touch.clientY - prev.y) < 28
        ) {
          e.preventDefault();
          e.stopPropagation();
          lastTapRef.current = null;
          const target = zoomRef.current > 1.15 ? 1 : DOUBLE_TAP_ZOOM;
          setZoomRef.current(target, touch.clientX, touch.clientY);
        } else {
          lastTapRef.current = { time: now, x: touch.clientX, y: touch.clientY };
        }
      }
    };

    // iOS Safari gesture events fallback
    const onGestureStart = (e: Event) => {
      e.preventDefault();
      gestureStartZoomRef.current = zoomRef.current;
      el.style.touchAction = "none";
    };
    const onGestureChange = (e: Event) => {
      const ge = e as Event & { scale?: number; clientX?: number; clientY?: number };
      if (gestureStartZoomRef.current === null || typeof ge.scale !== "number") return;
      e.preventDefault();
      setZoomRef.current(gestureStartZoomRef.current * ge.scale, ge.clientX, ge.clientY);
    };
    const onGestureEnd = () => {
      gestureStartZoomRef.current = null;
      restoreTouchAction();
    };

    restoreTouchAction();
    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("touchstart", onTouchStart, { passive: false });
    el.addEventListener("touchmove", onTouchMove, { passive: false });
    el.addEventListener("touchend", onTouchEnd, { passive: false });
    el.addEventListener("touchcancel", onTouchEnd, { passive: true });
    el.addEventListener("gesturestart", onGestureStart, { passive: false });
    el.addEventListener("gesturechange", onGestureChange, { passive: false });
    el.addEventListener("gestureend", onGestureEnd);
    return () => {
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("touchstart", onTouchStart);
      el.removeEventListener("touchmove", onTouchMove);
      el.removeEventListener("touchend", onTouchEnd);
      el.removeEventListener("touchcancel", onTouchEnd);
      el.removeEventListener("gesturestart", onGestureStart);
      el.removeEventListener("gesturechange", onGestureChange);
      el.removeEventListener("gestureend", onGestureEnd);
    };
  }, []);

  const handleDesktopDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("button")) return;
    e.stopPropagation();
    const target = zoomRef.current > 1.15 ? 1 : DOUBLE_TAP_ZOOM;
    applyZoom(target, e.clientX, e.clientY);
  };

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

  // PDF books: render backing bitmap per discrete quality tier (NOT per raw zoom click!)
  useEffect(() => {
    if (sourceType === "image") return;
    const hasExternalSource = Boolean(
      sourceUri && sourceUriAccess !== "missing"
    );
    const hasAnySource =
      sourceType === "pdf" || Boolean(hasFolderOriginal) || hasExternalSource;
    if (!hasAnySource) return;

    const scaleBucket = `tier_${Math.round(debouncedTier * 100)}`;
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
            const aspect = img.naturalHeight / Math.max(1, img.naturalWidth);
            setPageAspect(aspect);
            canvas.width = img.naturalWidth;
            canvas.height = img.naturalHeight;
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
          const tbKey = `${bookId}:${pageNumber}`;
          if (!isScanned && textBoxesLoadedKeyRef.current !== tbKey) {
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
                  const displayVp = p.getViewport({ scale: 1.0 });
                  const textContent = await p.getTextContent();
                  const rawItems = textContent.items as Array<
                    PdfTextItemForCorruptionCheck & {
                      transform?: number[];
                      width?: number;
                      height?: number;
                    }
                  >;
                  const corruption = inspectPdfTextLayerCorruption(rawItems);
                  if (corruption.isCorrupted) {
                    const key = `${bookId}:${pageNumber}`;
                    if (!reportedCorruptPagesRef.current.has(key)) {
                      reportedCorruptPagesRef.current.add(key);
                      onCorruptedTextLayerRef.current?.(pageNumber);
                    }
                  }
                  const boxes: TextBox[] = [];
                  for (const item of rawItems) {
                    if (!item?.str || !item.str.trim() || !item.transform) continue;
                    if (isCorruptedPdfTextItem(item, corruption)) continue;
                    const tx = pdfjsLib.Util.transform(
                      displayVp.transform,
                      item.transform
                    );
                    const fontHeight =
                      Math.hypot(tx[2], tx[3]) || (item.height || 0) || 12;
                    const itemWidth = Math.max(6, item.width || 10);
                    const left = tx[4];
                    const top = tx[5] - fontHeight * 0.85;
                    boxes.push({
                      str: item.str.trim(),
                      leftPct: (left / Math.max(1, baseVp.width)) * 100,
                      topPct: (top / Math.max(1, baseVp.height)) * 100,
                      widthPct: (itemWidth / Math.max(1, baseVp.width)) * 100,
                      heightPct: ((fontHeight * 1.15) / Math.max(1, baseVp.height)) * 100,
                    });
                  }
                  if (!cancelled && mySeq === renderSeqRef.current) {
                    textBoxesLoadedKeyRef.current = tbKey;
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
        const aspect = baseViewport.height / Math.max(1, baseViewport.width);
        setPageAspect(aspect);

        const measuredWidth = Math.max(
          260,
          (containerWidth || targetContainer.clientWidth || 640) - 2
        );
        const fitScale = measuredWidth / Math.max(1, baseViewport.width);

        // Stage 1: Fast low-res immediate paint when changing pages
        const fastScale = Math.min(fitScale, 0.55);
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

        // Stage 2: Crisp DPR upgrade tied to discrete quality tier
        const desiredDpr = Math.min(2.0, window.devicePixelRatio || 1.5);
        const maxSide = 2600;
        const maxArea = 5_800_000;
        let effectiveScale = fitScale * debouncedTier * desiredDpr;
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

        // Collect text boxes (in normalized percentages, zoom-independent!)
        if (!isScanned && !cancelled && mySeq === renderSeqRef.current) {
          const textContent = await page.getTextContent();
          const rawItems = textContent.items as Array<
            PdfTextItemForCorruptionCheck & {
              transform?: number[];
              width?: number;
              height?: number;
            }
          >;
          const corruption = inspectPdfTextLayerCorruption(rawItems);
          if (corruption.isCorrupted) {
            const key = `${bookId}:${pageNumber}`;
            if (!reportedCorruptPagesRef.current.has(key)) {
              reportedCorruptPagesRef.current.add(key);
              onCorruptedTextLayerRef.current?.(pageNumber);
            }
          }
          const boxes: TextBox[] = [];
          const vpWidth = Math.max(1, baseViewport.width);
          const vpHeight = Math.max(1, baseViewport.height);

          for (const item of rawItems) {
            if (!item?.str || !item.str.trim() || !item.transform) continue;
            if (isCorruptedPdfTextItem(item, corruption)) continue;
            const tx = pdfjsLib.Util.transform(
              baseViewport.transform,
              item.transform
            );
            const fontHeight =
              Math.hypot(tx[2], tx[3]) || (item.height || 0) || 12;
            const itemWidth = Math.max(6, item.width || 10);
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
            textBoxesLoadedKeyRef.current = `${bookId}:${pageNumber}`;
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
    debouncedTier,
    containerWidth,
    retryNonce,
    logImportError,
    isScanned,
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

  const showZoomBadge = zoomPillVisible || Math.abs(zoom - 1) > 0.02;

  return (
    <div className="relative">
      {/* Subtle floating zoom badge — only visible when zoomed or pinching */}
      {showZoomBadge && (
        <button
          type="button"
          onClick={() => applyZoom(1)}
          aria-label={t(uiLang, "readerZoomReset")}
          title={t(uiLang, "readerZoomReset")}
          className="absolute top-2.5 end-2.5 z-20 min-h-[34px] px-2.5 rounded-full bg-slate-900/80 text-white backdrop-blur-xs shadow-md text-[11px] font-mono-tabular font-semibold inline-flex items-center gap-1.5 transition-opacity hover:bg-slate-900"
        >
          <span>{Math.round(zoom * 100)}%</span>
          {Math.abs(zoom - 1) > 0.02 && <RotateCcw className="w-3 h-3 opacity-80" />}
        </button>
      )}

      {/* Authentic Paper Sheet Frame — Unclipped 2D Scrollable Viewport */}
      <div
        ref={containerRef}
        onDoubleClick={handleDesktopDoubleClick}
        className="desk-scroll relative w-full min-h-[280px] max-h-[calc(100dvh-150px)] overflow-auto overscroll-contain rounded-lg border border-slate-300/90 dark:border-slate-700/80 bg-white shadow-[0_2px_16px_rgba(15,23,42,0.09)] dark:shadow-[0_6px_28px_rgba(0,0,0,0.45)]"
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
          <div
            style={{
              width: `${displayW}px`,
              marginInline: displayW <= availableWidth ? "auto" : "0px",
            }}
            className="relative bg-white shrink-0"
          >
            {sourceType === "image" && imageObjectUrl ? (
              <img
                src={imageObjectUrl}
                alt={`Original page ${pageNumber}`}
                referrerPolicy="no-referrer"
                onLoad={(e) => {
                  const img = e.currentTarget;
                  if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                    setPageAspect(img.naturalHeight / img.naturalWidth);
                  }
                }}
                style={{ width: `${displayW}px`, height: "auto", maxWidth: "none" }}
                className="block select-none bg-white"
              />
            ) : (
              <canvas
                ref={canvasRef}
                style={{ width: `${displayW}px`, height: `${displayH}px` }}
                className="block bg-white"
              />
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
