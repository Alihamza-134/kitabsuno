import * as pdfjsLib from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import type { Book } from "../types/book";
import {
  fetchBookStreamArrayBuffer,
  getBookOriginalRelPath,
  getBookStreamUrl,
  getOriginalBookInfoFromFolder,
  inferOriginalExtension,
  isNativeAndroidPlatform,
  readOriginalBookBlobFromFolder,
  readOriginalBookSliceFromFolder,
  registerBookUriNative,
} from "./folderStorage";

// Single shared worker setup: Vite bundles the exact matching pdfjs-dist worker
// with a content hash into dist/assets/pdf.worker.min-<hash>.mjs.
if (typeof window !== "undefined" && pdfWorkerUrl) {
  pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
}

export async function ensurePdfWorker(): Promise<void> {
  if (typeof window === "undefined") return;
  if (!pdfjsLib.GlobalWorkerOptions.workerSrc && pdfWorkerUrl) {
    pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
  }
}

export { pdfjsLib, pdfWorkerUrl };

const RANGE_CHUNK_BYTES = 64 * 1024;
const DIRECT_BUFFER_THRESHOLD_BYTES = 4 * 1024 * 1024;
export const PDF_OPEN_TIMEOUT_MS = 18_000;
export const PDF_PAGE_OP_TIMEOUT_MS = 12_000;

const sessionFileBlobs = new Map<string, Blob>();

export function registerSessionFileBlob(bookId: string, blob: Blob): void {
  sessionFileBlobs.set(bookId, blob);
}

export function unregisterSessionFileBlob(bookId: string): void {
  sessionFileBlobs.delete(bookId);
}

export async function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  stepLabel: string
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`Timed out during ${stepLabel} (${Math.round(ms / 1000)}s)`));
        }, ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export function getPdfAssetParams() {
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
    useSystemFonts: true,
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
    rangeChunkSize: RANGE_CHUNK_BYTES,
    disableAutoFetch: true,
    disableStream: false,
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

function wrapManagedPdf(
  pdf: pdfjsLib.PDFDocumentProxy,
  loadingTask: pdfjsLib.PDFDocumentLoadingTask,
  onAbort?: () => void
): ManagedPdfDocument {
  let disposed = false;
  return {
    pdf,
    destroy: async () => {
      if (disposed) return;
      disposed = true;
      onAbort?.();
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
  await ensurePdfWorker();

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
      disableAutoFetch: true,
      disableStream: false,
      ...(password ? { password } : {}),
      ...getPdfAssetParams(),
    });
    try {
      const pdf = await withTimeout(
        loadingTask.promise,
        PDF_OPEN_TIMEOUT_MS,
        "PDF range open"
      );
      return wrapManagedPdf(pdf, loadingTask, () => transport.abort());
    } catch (err) {
      transport.abort();
      await loadingTask.destroy().catch(() => {});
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
    const pdf = await withTimeout(
      loadingTask.promise,
      PDF_OPEN_TIMEOUT_MS,
      "PDF open"
    );
    return wrapManagedPdf(pdf, loadingTask);
  } catch (err) {
    throw classifyPdfOpenError(err);
  }
}

class FolderDataRangeTransport extends pdfjsLib.PDFDataRangeTransport {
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
  const info = await getOriginalBookInfoFromFolder(bookId, ext);
  if (!info.exists || info.size <= 0) return null;
  await ensurePdfWorker();

  if (
    info.size > DIRECT_BUFFER_THRESHOLD_BYTES &&
    typeof pdfjsLib.PDFDataRangeTransport === "function"
  ) {
    const initialSlice = await readOriginalBookSliceFromFolder(
      bookId,
      getBookOriginalRelPath(bookId, ext).split(".").pop() || ext,
      0,
      Math.min(info.size, RANGE_CHUNK_BYTES)
    );
    const transport = new FolderDataRangeTransport(
      bookId,
      ext,
      info.size,
      initialSlice
    );
    const loadingTask = pdfjsLib.getDocument({
      range: transport,
      rangeChunkSize: RANGE_CHUNK_BYTES,
      disableAutoFetch: true,
      disableStream: false,
      ...(password ? { password } : {}),
      ...getPdfAssetParams(),
    });
    try {
      const pdf = await withTimeout(
        loadingTask.promise,
        PDF_OPEN_TIMEOUT_MS,
        "PDF cache range open"
      );
      return wrapManagedPdf(pdf, loadingTask, () => transport.abort());
    } catch (err) {
      transport.abort();
      await loadingTask.destroy().catch(() => {});
      const classified = classifyPdfOpenError(err);
      if (classified instanceof PdfPasswordRequiredError) {
        throw classified;
      }
    }
  }

  const blob = await readOriginalBookBlobFromFolder(bookId, ext, "application/pdf");
  if (!blob || blob.size === 0) return null;
  return await openPdfFromBlob(blob, password);
}

/**
 * Zero-copy native Android HTTP Range opener:
 * Registers the content:// URI with BookStreamServer and points pdf.js at
 * `https://localhost/__book/<id>`, allowing pdf.js's worker to issue native HTTP Range
 * (206 Partial Content) requests with zero Base64 transfer or file copying.
 */
export async function openPdfFromExternalUri(
  uri: string,
  _knownSize = 0,
  password?: string,
  bookIdHint?: string
): Promise<ManagedPdfDocument | null> {
  if (!uri) return null;
  await ensurePdfWorker();

  const streamBookId =
    bookIdHint || `tmp_${Math.abs(hashString(uri)).toString(36)}`;

  if (isNativeAndroidPlatform()) {
    const registered = await registerBookUriNative(streamBookId, uri);
    if (registered) {
      const streamUrl = getBookStreamUrl(streamBookId);
      const loadingTask = pdfjsLib.getDocument(
        getPdfDocumentParamsFromUrl(streamUrl, password)
      );
      try {
        const pdf = await withTimeout(
          loadingTask.promise,
          PDF_OPEN_TIMEOUT_MS,
          "PDF native Range stream"
        );
        return wrapManagedPdf(pdf, loadingTask);
      } catch (err) {
        await loadingTask.destroy().catch(() => {});
        const classified = classifyPdfOpenError(err);
        if (classified instanceof PdfPasswordRequiredError) {
          throw classified;
        }
        // Fallback: direct stream GET (e.g. non-seekable provider returning 200 OK)
        try {
          const buf = await fetchBookStreamArrayBuffer(streamBookId, uri, PDF_OPEN_TIMEOUT_MS);
          if (buf && buf.byteLength > 0) {
            return await openPdfFromBlob(
              new Blob([buf], { type: "application/pdf" }),
              password
            );
          }
        } catch (fallbackErr) {
          const fallbackClassified = classifyPdfOpenError(fallbackErr);
          if (fallbackClassified instanceof PdfPasswordRequiredError) {
            throw fallbackClassified;
          }
        }
      }
    }
  }

  return null;
}

function hashString(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h | 0;
}

export function hasSessionFileBlob(bookId: string): boolean {
  const blob = sessionFileBlobs.get(bookId);
  return Boolean(blob && blob.size > 0);
}

/**
 * Opens a PDF cleanly from:
 * 1) Native Android HTTP Range stream (`https://localhost/__book/<id>`)
 * 2) In-memory session File/Blob (current import session)
 * 3) Persistent folder / cache fallback (range-read or blob)
 */
export async function openPdfForBook(
  bookOrId: Book | string,
  ext = "pdf",
  password?: string
): Promise<ManagedPdfDocument | null> {
  const bookObj = typeof bookOrId === "string" ? null : bookOrId;
  const bookId = typeof bookOrId === "string" ? bookOrId : bookOrId.id;
  const resolvedExt = bookObj ? inferOriginalExtension(bookObj) : ext;

  if (bookObj?.sourceUri && bookObj.sourceUriAccess !== "missing") {
    try {
      const uriDoc = await openPdfFromExternalUri(
        bookObj.sourceUri,
        bookObj.fileSizeBytes || 0,
        password,
        bookId
      );
      if (uriDoc) return uriDoc;
    } catch (err) {
      if (err instanceof PdfPasswordRequiredError) {
        throw err;
      }
      // Fall through to session blob / folder cache if available
    }
  }

  const sessionBlob = sessionFileBlobs.get(bookId);
  if (sessionBlob && sessionBlob.size > 0) {
    return await openPdfFromBlob(sessionBlob, password);
  }

  return await openPdfFromFolder(bookId, resolvedExt, password);
}
