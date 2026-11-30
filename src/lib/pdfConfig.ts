import * as pdfjsLib from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export { pdfjsLib };

const PDF_ASSET_PARAMS = {
  cMapUrl: "/pdfjs/cmaps/",
  cMapPacked: true,
  standardFontDataUrl: "/pdfjs/standard_fonts/",
  iccUrl: "/pdfjs/iccs/",
  wasmUrl: "/pdfjs/wasm/",
};

export function getPdfDocumentParams(data: ArrayBuffer) {
  return {
    data,
    ...PDF_ASSET_PARAMS,
  };
}

export function getPdfDocumentParamsFromUrl(url: string) {
  return {
    url,
    ...PDF_ASSET_PARAMS,
  };
}

export interface ManagedPdfDocument {
  pdf: pdfjsLib.PDFDocumentProxy;
  destroy: () => Promise<void>;
}

/**
 * Opens a PDF from a Blob/File using an Object URL first so PDF.js streams
 * directly from the underlying Blob without duplicating the entire file into
 * multiple JS ArrayBuffers. Falls back cleanly to a single ArrayBuffer if
 * blob URL fetching is blocked in a restricted WebView.
 */
export async function openPdfFromBlob(
  blob: Blob
): Promise<ManagedPdfDocument> {
  if (typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
    const objectUrl = URL.createObjectURL(blob);
    const loadingTask = pdfjsLib.getDocument(
      getPdfDocumentParamsFromUrl(objectUrl)
    );
    try {
      const pdf = await loadingTask.promise;
      let disposed = false;
      return {
        pdf,
        destroy: async () => {
          if (disposed) return;
          disposed = true;
          try {
            await pdf.cleanup(false);
          } catch {
            // Ignore cleanup errors
          }
          try {
            await loadingTask.destroy();
          } catch {
            // Ignore worker destroy errors
          } finally {
            URL.revokeObjectURL(objectUrl);
          }
        },
      };
    } catch {
      try {
        await loadingTask.destroy();
      } catch {
        // Ignore
      }
      URL.revokeObjectURL(objectUrl);
    }
  }

  const buffer = await blob.arrayBuffer();
  const loadingTask = pdfjsLib.getDocument(getPdfDocumentParams(buffer));
  const pdf = await loadingTask.promise;
  let disposed = false;
  return {
    pdf,
    destroy: async () => {
      if (disposed) return;
      disposed = true;
      try {
        await pdf.cleanup(false);
      } catch {
        // Ignore cleanup errors
      }
      try {
        await loadingTask.destroy();
      } catch {
        // Ignore worker destroy errors
      }
    },
  };
}
