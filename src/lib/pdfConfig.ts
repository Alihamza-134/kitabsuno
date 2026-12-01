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

export class PdfPasswordRequiredError extends Error {
  public readonly incorrectPassword: boolean;
  constructor(incorrectPassword = false) {
    super(
      incorrectPassword
        ? "Incorrect PDF password. Please try again."
        : "This PDF is password-protected. Enter its password to unlock."
    );
    this.name = "PdfPasswordRequiredError";
    this.incorrectPassword = incorrectPassword;
  }
}

export function getPdfDocumentParams(data: ArrayBuffer, password?: string) {
  return {
    data,
    ...(password ? { password } : {}),
    ...PDF_ASSET_PARAMS,
  };
}

export function getPdfDocumentParamsFromUrl(url: string, password?: string) {
  return {
    url,
    ...(password ? { password } : {}),
    ...PDF_ASSET_PARAMS,
  };
}

export interface ManagedPdfDocument {
  pdf: pdfjsLib.PDFDocumentProxy;
  destroy: () => Promise<void>;
}

function classifyPdfOpenError(err: unknown): Error {
  const e = err as { name?: string; code?: number; message?: string };
  if (e?.name === "PasswordException") {
    const wrong = e.code === 2;
    return new PdfPasswordRequiredError(wrong);
  }
  const msg = (e?.message || "").toLowerCase();
  if (msg.includes("password")) {
    return new PdfPasswordRequiredError(msg.includes("incorrect"));
  }
  if (
    msg.includes("invalid pdf") ||
    msg.includes("corrupt") ||
    msg.includes("xref") ||
    msg.includes("missing pdf")
  ) {
    return new Error(
      "This PDF file appears corrupted or incomplete and cannot be opened."
    );
  }
  return err instanceof Error
    ? err
    : new Error("Could not open this PDF document.");
}

/**
 * Opens a PDF from a Blob/File using an Object URL first so PDF.js streams
 * directly from the underlying Blob without duplicating the entire file into
 * multiple JS ArrayBuffers. Falls back cleanly to a single ArrayBuffer if
 * blob URL fetching is blocked in a restricted WebView.
 */
export async function openPdfFromBlob(
  blob: Blob,
  password?: string
): Promise<ManagedPdfDocument> {
  if (typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
    const objectUrl = URL.createObjectURL(blob);
    const loadingTask = pdfjsLib.getDocument(
      getPdfDocumentParamsFromUrl(objectUrl, password)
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
    } catch (err) {
      try {
        await loadingTask.destroy();
      } catch {
        // Ignore
      }
      URL.revokeObjectURL(objectUrl);
      const classified = classifyPdfOpenError(err);
      if (classified instanceof PdfPasswordRequiredError) {
        throw classified;
      }
    }
  }

  try {
    const buffer = await blob.arrayBuffer();
    const loadingTask = pdfjsLib.getDocument(
      getPdfDocumentParams(buffer, password)
    );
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
  } catch (err) {
    throw classifyPdfOpenError(err);
  }
}
