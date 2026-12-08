import React, { useEffect, useRef } from "react";
import {
  pdfjsLib,
  openPdfForBook,
  type ManagedPdfDocument,
} from "../lib/pdfConfig";
import type { BookSourceType, SourceUriAccess } from "../types/book";
import {
  getCachedPageEntry,
  getPersistedPageImageObjectUrl,
  putMemoryPageImageBlob,
  viewerProfiler,
} from "../lib/pageImageCache";

interface BackgroundPageCanvasProps {
  bookId: string;
  sourceType: BookSourceType;
  sourceUri?: string;
  sourceUriAccess?: SourceUriAccess;
  hasFolderOriginal?: boolean;
  fileSizeBytes?: number;
  sourceVersion?: number;
  originalExt?: string;
  pageNumber: number;
}

/**
 * Persistent, low-opacity <canvas> background layer rendered behind the text layer
 * so readers retain visual context (margins, layout, illustrations, calligraphy)
 * of the original page while reading or following synchronized audio.
 */
const BackgroundPageCanvasInner: React.FC<BackgroundPageCanvasProps> = ({
  bookId,
  sourceType,
  sourceUri,
  sourceUriAccess,
  hasFolderOriginal,
  fileSizeBytes,
  sourceVersion,
  originalExt,
  pageNumber,
}) => {
  viewerProfiler.recordBackgroundRender();

  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const managedPdfRef = useRef<ManagedPdfDocument | null>(null);
  const loadedBookIdRef = useRef<string | null>(null);
  const loadedSourceVersionRef = useRef<number | undefined>(sourceVersion);
  const renderSeqRef = useRef(0);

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
    const canvas = canvasRef.current;
    const wrapper = wrapperRef.current;
    if (!canvas || !wrapper) return;

    const mySeq = ++renderSeqRef.current;
    let cancelled = false;
    let activeRenderTask: pdfjsLib.RenderTask | null = null;

    const drawImageToCanvas = (src: string) => {
      const img = new Image();
      img.onload = () => {
        if (cancelled || mySeq !== renderSeqRef.current) return;
        const targetWidth = Math.min(
          1100,
          Math.max(360, wrapper.clientWidth || 720)
        );
        const scale = targetWidth / Math.max(1, img.naturalWidth);
        const targetHeight = Math.max(1, Math.round(img.naturalHeight * scale));

        canvas.width = Math.round(targetWidth);
        canvas.height = Math.round(targetHeight);
        canvas.style.width = "100%";
        canvas.style.height = "auto";

        const ctx = canvas.getContext("2d", { alpha: false });
        if (!ctx) return;
        ctx.fillStyle = "#FFFFFF";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        viewerProfiler.recordCanvasRedraw();
      };
      img.src = src;
    };

    if (sourceType === "image") {
      const cached = getCachedPageEntry(bookId, pageNumber, "orig");
      if (cached) {
        drawImageToCanvas(cached.objectUrl);
      } else {
        void getPersistedPageImageObjectUrl(bookId, pageNumber, "orig").then(
          (url) => {
            if (!cancelled && url) drawImageToCanvas(url);
          }
        );
      }
      return () => {
        cancelled = true;
      };
    }

    const hasExternalSource = Boolean(
      sourceUri && sourceUriAccess !== "missing"
    );
    if (sourceType !== "pdf" && !hasFolderOriginal && !hasExternalSource) return;

    const renderPdfPage = async () => {
      const cached =
        getCachedPageEntry(bookId, pageNumber, "100") ||
        getCachedPageEntry(bookId, pageNumber, "bg");
      if (cached) {
        drawImageToCanvas(cached.objectUrl);
        return;
      }

      let activePage: pdfjsLib.PDFPageProxy | null = null;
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
          if (!loaded || cancelled || mySeq !== renderSeqRef.current) {
            await loaded?.destroy().catch(() => {});
            return;
          }
          managedPdfRef.current = loaded;
          loadedBookIdRef.current = bookId;
          loadedSourceVersionRef.current = sourceVersion;
        }

        const pdf = managedPdfRef.current?.pdf;
        if (!pdf || cancelled || mySeq !== renderSeqRef.current) return;

        const page = await pdf.getPage(pageNumber);
        activePage = page;
        if (cancelled || mySeq !== renderSeqRef.current) return;

        const baseViewport = page.getViewport({ scale: 1.0 });
        const targetWidth = Math.min(
          1100,
          Math.max(360, wrapper.clientWidth || 720)
        );
        const renderScale = targetWidth / Math.max(1, baseViewport.width);
        const viewport = page.getViewport({ scale: renderScale });

        offscreen = document.createElement("canvas");
        offscreen.width = Math.max(1, Math.round(viewport.width));
        offscreen.height = Math.max(1, Math.round(viewport.height));
        const offCtx = offscreen.getContext("2d", { alpha: false });
        if (!offCtx) return;

        offCtx.fillStyle = "#FFFFFF";
        offCtx.fillRect(0, 0, offscreen.width, offscreen.height);

        activeRenderTask = page.render({
          canvasContext: offCtx,
          viewport,
          canvas: offscreen,
          background: "#FFFFFF",
        });
        await activeRenderTask.promise;

        if (cancelled || mySeq !== renderSeqRef.current) return;

        canvas.width = offscreen.width;
        canvas.height = offscreen.height;
        canvas.style.width = "100%";
        canvas.style.height = "auto";

        const ctx = canvas.getContext("2d", { alpha: false });
        if (ctx) {
          ctx.fillStyle = "#FFFFFF";
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(offscreen, 0, 0);
        }
        viewerProfiler.recordCanvasRedraw();

        if (typeof offscreen.toBlob === "function") {
          offscreen.toBlob(
            (blob) => {
              if (blob && !cancelled) {
                putMemoryPageImageBlob(bookId, pageNumber, blob, "bg");
              }
            },
            "image/jpeg",
            0.85
          );
        }
      } catch {
        // Ignore cancellation or transient preview failures on background watermark
      } finally {
        if (offscreen) {
          offscreen.width = 0;
          offscreen.height = 0;
        }
        activePage?.cleanup();
      }
    };

    void renderPdfPage();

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
    sourceType,
    sourceUri,
    sourceUriAccess,
    hasFolderOriginal,
    fileSizeBytes,
    sourceVersion,
    originalExt,
    pageNumber,
  ]);

  const hasExternalSource = Boolean(
    sourceUri && sourceUriAccess !== "missing"
  );
  if (
    sourceType !== "image" &&
    sourceType !== "pdf" &&
    !hasFolderOriginal &&
    !hasExternalSource
  ) {
    return null;
  }

  return (
    <div
      ref={wrapperRef}
      aria-hidden="true"
      className="pointer-events-none select-none absolute inset-0 z-0 overflow-clip"
    >
      <div className="sticky top-14 w-full flex justify-center">
        <canvas
          ref={canvasRef}
          className="w-full h-auto opacity-[0.11] dark:invert dark:opacity-[0.11] mix-blend-multiply dark:mix-blend-screen transition-opacity duration-200"
        />
      </div>
    </div>
  );
};

export const BackgroundPageCanvas = React.memo(BackgroundPageCanvasInner);
