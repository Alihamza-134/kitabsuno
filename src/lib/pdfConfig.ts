import * as pdfjsLib from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import type { Book } from "../types/book";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export { pdfjsLib };

const RANGE_CHUNK_BYTES = 64 * 1024;
const DIRECT_BUFFER_THRESHOLD_BYTES = 4 * 1024 * 1024;

function getPdfAssetParams() {
  const originPrefix =
    typeof window !== "undefined" &&
    window.location?.origin &&
    /^https?:/i.test(window.location.origin)
      ? window.location.origin
      : "";
  return {
    cMapUrl: `${originPrefix}/pdfjs/cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${originPrefix}/pdfjs/standard_fonts/`,
    iccUrl: `${originPrefix}/pdfjs/iccs/`,
    wasmUrl: `${originPrefix}/pdfjs/wasm/`,
  };
}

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
    ...getPdfAssetParams(),
  };
}

export function getPdfDocumentParamsFromUrl(url: string, password?: string) {
  return {
    url,
    ...(password ? { password } : {}),
    ...getPdfAssetParams(),
  };
}

class BlobDataRangeTransport extends pdfjsLib.PDFDataRangeTransport {
  private readonly blob: Blob;
  private aborted = false;

  constructor(blob: Blob, initialData: Uint8Array) {
    super(blob.size, initialData, false);
    this.blob = blob;
  }

  override async requestDataRange(begin: number, end: number): Promise<void> {
    if (this.aborted) return;
    try {
      const clampedBegin = Math.max(0, begin);
      const clampedEnd = Math.min(this.blob.size, end);
      const buf = await this.blob.slice(clampedBegin, clampedEnd).arrayBuffer();
      if (!this.aborted) {
        this.onDataRange(clampedBegin, new Uint8Array(buf));
      }
    } catch {
      this.onDataRange(begin, null);
    }
  }

  override abort(): void {
    this.aborted = true;
  }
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
 * Opens a PDF from a Blob/File using Blob.slice().arrayBuffer() range streaming
 * for large PDFs (no ObjectURL XHR and no full-file memory duplication), with a
 * direct single-buffer path for small PDFs (<= 4 MB).
 */
export async function openPdfFromBlob(
  blob: Blob,
  password?: string
): Promise<ManagedPdfDocument> {
  if (!blob || blob.size === 0) {
    throw new Error(
      "This PDF file appears corrupted or incomplete and cannot be opened."
    );
  }

  if (
    blob.size > DIRECT_BUFFER_THRESHOLD_BYTES &&
    typeof pdfjsLib.PDFDataRangeTransport === "function"
  ) {
    const initialSlice = await blob
      .slice(0, Math.min(blob.size, RANGE_CHUNK_BYTES))
      .arrayBuffer();
    const transport = new BlobDataRangeTransport(
      blob,
      new Uint8Array(initialSlice)
    );
    const loadingTask = pdfjsLib.getDocument({
      range: transport,
      rangeChunkSize: RANGE_CHUNK_BYTES,
      ...(password ? { password } : {}),
      ...getPdfAssetParams(),
    });
    try {
      const pdf = await loadingTask.promise;
      let disposed = false;
      return {
        pdf,
        destroy: async () => {
          if (disposed) return;
          disposed = true;
          transport.abort();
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
      transport.abort();
      try {
        await loadingTask.destroy();
      } catch {
        // Ignore
      }
      const classified = classifyPdfOpenError(err);
      if (classified instanceof PdfPasswordRequiredError) {
        throw classified;
      }
      // Fall through to full-buffer retry if the PDF lacked linearized/tail range metadata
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

class SafDataRangeTransport extends pdfjsLib.PDFDataRangeTransport {
  private readonly bookId: string;
  private readonly ext: string;
  private readonly totalLength: number;
  private aborted = false;

  constructor(
    bookId: string,
    ext: string,
    totalLength: number,
    initialData: Uint8Array
  ) {
    super(totalLength, initialData, false);
    this.bookId = bookId;
    this.ext = ext;
    this.totalLength = totalLength;
  }

  override async requestDataRange(begin: number, end: number): Promise<void> {
    if (this.aborted) return;
    try {
      const { readOriginalBookSliceFromFolder } = await import("./folderStorage");
      const clampedBegin = Math.max(0, begin);
      const clampedEnd = Math.min(this.totalLength, end);
      const len = Math.max(0, clampedEnd - clampedBegin);
      const slice = await readOriginalBookSliceFromFolder(
        this.bookId,
        this.ext,
        clampedBegin,
        len
      );
      if (!this.aborted) {
        this.onDataRange(clampedBegin, slice);
      }
    } catch {
      this.onDataRange(begin, null);
    }
  }

  override abort(): void {
    this.aborted = true;
  }
}

export async function openPdfFromFolder(
  bookId: string,
  ext = "pdf",
  password?: string
): Promise<ManagedPdfDocument | null> {
  const {
    getOriginalBookInfoFromFolder,
    readOriginalBookSliceFromFolder,
  } = await import("./folderStorage");

  const info = await getOriginalBookInfoFromFolder(bookId, ext);
  if (!info.exists || info.size <= 0) return null;

  if (
    info.size > DIRECT_BUFFER_THRESHOLD_BYTES &&
    typeof pdfjsLib.PDFDataRangeTransport === "function"
  ) {
    const initialSlice = await readOriginalBookSliceFromFolder(
      bookId,
      ext,
      0,
      Math.min(info.size, RANGE_CHUNK_BYTES)
    );
    const transport = new SafDataRangeTransport(
      bookId,
      ext,
      info.size,
      initialSlice
    );
    const loadingTask = pdfjsLib.getDocument({
      range: transport,
      rangeChunkSize: RANGE_CHUNK_BYTES,
      ...(password ? { password } : {}),
      ...getPdfAssetParams(),
    });
    try {
      const pdf = await loadingTask.promise;
      let disposed = false;
      return {
        pdf,
        destroy: async () => {
          if (disposed) return;
          disposed = true;
          transport.abort();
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
      transport.abort();
      try {
        await loadingTask.destroy();
      } catch {
        // Ignore
      }
      const classified = classifyPdfOpenError(err);
      if (classified instanceof PdfPasswordRequiredError) {
        throw classified;
      }
    }
  }

  const { readOriginalBookBlobFromFolder } = await import("./folderStorage");
  const blob = await readOriginalBookBlobFromFolder(bookId, ext, "application/pdf");
  if (!blob || blob.size === 0) return null;
  return await openPdfFromBlob(blob, password);
}

class ExternalUriDataRangeTransport extends pdfjsLib.PDFDataRangeTransport {
  private readonly uri: string;
  private readonly totalLength: number;
  private aborted = false;

  constructor(uri: string, totalLength: number, initialData: Uint8Array) {
    super(totalLength, initialData, false);
    this.uri = uri;
    this.totalLength = totalLength;
  }

  override async requestDataRange(begin: number, end: number): Promise<void> {
    if (this.aborted) return;
    try {
      const { readExternalUriSliceNative } = await import("./folderStorage");
      const clampedBegin = Math.max(0, begin);
      const clampedEnd = Math.min(this.totalLength, end);
      const len = Math.max(0, clampedEnd - clampedBegin);
      const slice = await readExternalUriSliceNative(this.uri, clampedBegin, len);
      if (!this.aborted) {
        this.onDataRange(clampedBegin, slice);
      }
    } catch {
      this.onDataRange(begin, null);
    }
  }

  override abort(): void {
    this.aborted = true;
  }
}

export async function openPdfFromExternalUri(
  uri: string,
  knownSize = 0,
  password?: string
): Promise<ManagedPdfDocument | null> {
  if (!uri) return null;
  const {
    checkExternalUriStatusNative,
    readExternalUriSliceNative,
    readExternalUriBlobNative,
  } = await import("./folderStorage");

  let totalSize = knownSize;
  if (totalSize <= 0) {
    const status = await checkExternalUriStatusNative(uri);
    if (!status.readable) return null;
    totalSize = status.size || 0;
  }

  if (
    totalSize > DIRECT_BUFFER_THRESHOLD_BYTES &&
    typeof pdfjsLib.PDFDataRangeTransport === "function"
  ) {
    const initialSlice = await readExternalUriSliceNative(
      uri,
      0,
      Math.min(totalSize, RANGE_CHUNK_BYTES)
    );
    const transport = new ExternalUriDataRangeTransport(
      uri,
      totalSize,
      initialSlice
    );
    const loadingTask = pdfjsLib.getDocument({
      range: transport,
      rangeChunkSize: RANGE_CHUNK_BYTES,
      ...(password ? { password } : {}),
      ...getPdfAssetParams(),
    });
    try {
      const pdf = await loadingTask.promise;
      let disposed = false;
      return {
        pdf,
        destroy: async () => {
          if (disposed) return;
          disposed = true;
          transport.abort();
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
      transport.abort();
      try {
        await loadingTask.destroy();
      } catch {
        // Ignore
      }
      const classified = classifyPdfOpenError(err);
      if (classified instanceof PdfPasswordRequiredError) {
        throw classified;
      }
    }
  }

  const blob = await readExternalUriBlobNative(
    uri,
    "application/pdf",
    48 * 1024 * 1024
  );
  if (!blob || blob.size === 0) return null;
  return await openPdfFromBlob(blob, password);
}

/**
 * Opens a PDF cleanly from:
 * 1) In-place external SAF URI (Add-on F, zero copy, supports >1 GB PDFs)
 * 2) IndexedDB temp/small cache blob (if cached)
 * 3) Persistent library folder fallback
 */
export async function openPdfForBook(
  bookOrId: Book | string,
  ext = "pdf",
  password?: string
): Promise<ManagedPdfDocument | null> {
  const bookObj = typeof bookOrId === "string" ? null : bookOrId;
  const bookId = typeof bookOrId === "string" ? bookOrId : bookOrId.id;
  const resolvedExt = bookObj?.originalExt || ext;

  if (bookObj?.sourceUri && bookObj.sourceUriAccess !== "missing") {
    try {
      const uriDoc = await openPdfFromExternalUri(
        bookObj.sourceUri,
        bookObj.fileSizeBytes || 0,
        password
      );
      if (uriDoc) return uriDoc;
    } catch (err) {
      if (err instanceof PdfPasswordRequiredError) {
        throw err;
      }
      // Fall through to cached blob / folder copy if available
    }
  }

  const { loadBookFileBlob } = await import("./storage");
  const blob = await loadBookFileBlob(bookId);
  if (blob && blob.size > 0) {
    return await openPdfFromBlob(blob, password);
  }
  return await openPdfFromFolder(bookId, resolvedExt, password);
}


