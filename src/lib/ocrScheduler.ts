import type {
  Book,
  BookPage,
  LanguageCode,
  OcrLanguageOverride,
} from "../types/book";
import { openPdfForBook, type ManagedPdfDocument } from "./pdfConfig";
import {
  renderPdfPageToDataUrl,
  runOnDeviceTesseractOcr,
} from "./documentExtractor";
import { updateBookPagesPatch } from "./storage";
import {
  LowStorageError,
  syncBookPageOcrToFolder,
} from "./folderStorage";
import {
  detectLanguage,
  isLikelyOcrGibberish,
  isSparseOrWatermarkText,
  joinBrokenLines,
} from "./textProcessor";

export interface OcrSchedulerStatus {
  totalPages: number;
  donePages: number;
  pendingPages: number;
  processingPage: number | null;
  isPaused: boolean;
  isRunning: boolean;
  cancelled: boolean;
  mode: "local-ocr";
  errorMessage?: string;
}

export interface OcrSchedulerCallbacks {
  onPagesUpdated: (pages: BookPage[], primaryLanguage: LanguageCode) => void;
  onStatusChange: (status: OcrSchedulerStatus) => void;
  onError?: (bookId: string, pageNumber: number, message: string) => void;
}

/**
 * 100% On-Device Sequential PDF OCR Scheduler.
 * - Uses bundled local Tesseract WASM & fast traineddata (urd, ara, eng) via Web Worker
 * - Never calls remote/cloud APIs and never requires internet connectivity
 * - Prefetches the next 2–3 pages ahead of the reader cursor
 * - Caches completed pages permanently in IndexedDB so no page is OCR'd twice
 * - Releases PDF pages and image strings immediately to handle 500+ page PDFs smoothly
 */
export class PdfOcrScheduler {
  private book: Book;
  private bookId: string;
  private originalExt?: string;
  private pages: BookPage[];
  private currentPrimaryLang: LanguageCode;
  private speedMode: "fast" | "balanced" | "accurate";
  private ocrLanguageOverride: OcrLanguageOverride;
  private autoOcr: boolean;
  private skipWatermarksAndUrls: boolean;
  private callbacks: OcrSchedulerCallbacks;
  private paused = false;
  private cancelled = false;
  private disposed = false;
  private running = false;
  private currentProcessingPage: number | null = null;
  private currentAnchorPage = 1;
  private errorMessage: string | undefined;
  private priorityQueue: number[] = [];
  private activePromise: Promise<void> | null = null;
  private managedPdf: ManagedPdfDocument | null = null;

  constructor(
    book: Book,
    speedMode: "fast" | "balanced" | "accurate",
    callbacks: OcrSchedulerCallbacks,
    ocrLanguageOverride: OcrLanguageOverride = "auto",
    autoOcr = true,
    skipWatermarksAndUrls = false
  ) {
    this.book = book;
    this.bookId = book.id;
    this.originalExt = book.originalExt;
    this.speedMode = speedMode;
    this.ocrLanguageOverride = ocrLanguageOverride;
    this.autoOcr = autoOcr;
    this.skipWatermarksAndUrls = skipWatermarksAndUrls;
    this.callbacks = callbacks;
    this.currentPrimaryLang = book.primaryLanguage;

    // Normalize stale "processing" statuses from interrupted sessions
    this.pages = book.pages.map((p) =>
      p.isScanned && p.ocrStatus === "processing"
        ? { ...p, ocrStatus: "pending" as const }
        : p
    );

    const anchor = Math.max(1, (book.lastRead?.pageIndex ?? 0) + 1);
    this.currentAnchorPage = anchor;
    this.emitStatus();
    if (this.autoOcr && this.getPendingPageNumbers().length > 0) {
      this.ensureRunning();
    }
  }

  public setSpeedMode(mode: "fast" | "balanced" | "accurate"): void {
    this.speedMode = mode;
  }

  public setOcrLanguageOverride(override: OcrLanguageOverride): void {
    this.ocrLanguageOverride = override;
  }

  public setSkipWatermarksAndUrls(skip: boolean): void {
    this.skipWatermarksAndUrls = skip;
  }

  public setAutoOcr(enabled: boolean): void {
    this.autoOcr = enabled;
    if (enabled && !this.paused && !this.cancelled && !this.disposed) {
      this.ensureRunning();
    }
  }

  public startAllPendingNow(): void {
    if (this.disposed) return;
    this.autoOcr = true;
    this.paused = false;
    this.cancelled = false;
    this.errorMessage = undefined;
    this.emitStatus();
    this.ensureRunning();
  }

  public syncBookPages(pages: BookPage[], updatedBook?: Book): void {
    if (updatedBook) {
      this.book = updatedBook;
    }
    const incomingByNum = new Map(pages.map((p) => [p.pageNumber, p]));
    this.pages = this.pages.map((existing) => {
      const inc = incomingByNum.get(existing.pageNumber);
      if (!inc) return existing;
      if (
        !existing.userEdited &&
        (inc.ocrStatus === "done" || inc.ocrStatus === "low_quality") &&
        existing.ocrStatus !== "done"
      ) {
        return inc;
      }
      if (
        !existing.userEdited &&
        existing.ocrStatus === "pending" &&
        inc.isScanned === false &&
        inc.text.trim().length > 0
      ) {
        return inc;
      }
      return existing;
    });
    this.emitStatus();
  }

  public pause(): void {
    this.paused = true;
    this.emitStatus();
  }

  public resume(): void {
    if (this.disposed) return;
    this.paused = false;
    this.cancelled = false;
    this.errorMessage = undefined;
    this.emitStatus();
    this.ensureRunning();
  }

  public cancel(): void {
    this.cancelled = true;
    this.paused = true;
    this.priorityQueue = [];
    this.errorMessage = undefined;
    this.pages = this.pages.map((p) =>
      p.isScanned && p.ocrStatus === "processing"
        ? { ...p, ocrStatus: "pending" as const }
        : p
    );
    this.currentProcessingPage = null;
    this.emitStatus();
    this.callbacks.onPagesUpdated(this.pages, this.currentPrimaryLang);
  }

  public prioritizePage(pageNumber: number): void {
    if (this.disposed) return;
    this.currentAnchorPage = pageNumber;
    this.cancelled = false;
    this.paused = false;
    this.errorMessage = undefined;

    const target = this.pages.find((p) => p.pageNumber === pageNumber);
    if (
      target &&
      target.isScanned &&
      target.ocrStatus !== "done" &&
      target.ocrStatus !== "low_quality" &&
      !this.priorityQueue.includes(pageNumber)
    ) {
      this.priorityQueue.unshift(pageNumber);
    }

    // Also pre-queue next 2–3 pages ahead of the current reading page
    for (let offset = 1; offset <= 3; offset++) {
      const ahead = this.pages.find((p) => p.pageNumber === pageNumber + offset);
      if (
        ahead &&
        ahead.isScanned &&
        ahead.ocrStatus !== "done" &&
        ahead.ocrStatus !== "low_quality" &&
        !this.priorityQueue.includes(ahead.pageNumber)
      ) {
        this.priorityQueue.push(ahead.pageNumber);
      }
    }

    this.ensureRunning();
  }

  public dispose(): void {
    this.disposed = true;
    this.paused = true;
    this.cancelled = true;
    if (this.managedPdf) {
      void this.managedPdf.destroy().catch(() => {});
      this.managedPdf = null;
    }
  }

  public async renderPagePreview(pageNumber: number): Promise<string | null> {
    const existing = this.pages.find((p) => p.pageNumber === pageNumber);
    if (existing?.imageDataUrl) return existing.imageDataUrl;
    try {
      const pdf = await this.getPdfDocument();
      if (!pdf) return null;
      const pdfPage = await pdf.getPage(pageNumber);
      try {
        const maxWidth =
          this.speedMode === "accurate"
            ? 2350
            : this.speedMode === "balanced"
              ? 2100
              : 1850;
        return await renderPdfPageToDataUrl(pdfPage, maxWidth);
      } finally {
        pdfPage.cleanup();
      }
    } catch {
      return null;
    }
  }

  private async getPdfDocument() {
    if (this.managedPdf) return this.managedPdf.pdf;
    const loaded = await openPdfForBook(this.book, this.originalExt || "pdf");
    if (!loaded) return null;
    this.managedPdf = loaded;
    return loaded.pdf;
  }

  private getPendingPageNumbers(): number[] {
    return this.pages
      .filter(
        (p) =>
          p.isScanned &&
          (p.ocrStatus === "pending" ||
            p.ocrStatus === "error" ||
            p.ocrStatus === "processing")
      )
      .map((p) => p.pageNumber);
  }

  private pickNextPage(): BookPage | null {
    while (this.priorityQueue.length > 0) {
      const num = this.priorityQueue.shift()!;
      const p = this.pages.find((pg) => pg.pageNumber === num);
      if (
        p &&
        p.isScanned &&
        p.ocrStatus !== "done" &&
        p.ocrStatus !== "low_quality"
      ) {
        return p;
      }
    }

    if (!this.autoOcr) return null;

    // 1. Prefetch window: anchor .. anchor + 3
    for (
      let n = this.currentAnchorPage;
      n <= this.currentAnchorPage + 3;
      n++
    ) {
      const pg = this.pages.find((p) => p.pageNumber === n);
      if (
        pg &&
        pg.isScanned &&
        (pg.ocrStatus === "pending" || pg.ocrStatus === "processing")
      ) {
        return pg;
      }
    }

    // 2. Remaining pending pages sorted forward from anchor
    const pending = this.pages
      .filter(
        (p) =>
          p.isScanned &&
          (p.ocrStatus === "pending" || p.ocrStatus === "processing")
      )
      .sort((a, b) => {
        const aAfter = a.pageNumber >= this.currentAnchorPage ? 0 : 1;
        const bAfter = b.pageNumber >= this.currentAnchorPage ? 0 : 1;
        if (aAfter !== bAfter) return aAfter - bAfter;
        return a.pageNumber - b.pageNumber;
      });
    if (pending.length > 0) return pending[0];

    // 3. Previously errored pages as a last pass
    const errored = this.pages
      .filter((p) => p.isScanned && p.ocrStatus === "error")
      .sort((a, b) => a.pageNumber - b.pageNumber);
    return errored[0] || null;
  }

  private getLanguageHintForPage(page: BookPage): LanguageCode | OcrLanguageOverride {
    if (this.ocrLanguageOverride && this.ocrLanguageOverride !== "auto") {
      return this.ocrLanguageOverride;
    }
    const prevReady = this.pages.find(
      (p) =>
        p.pageNumber === page.pageNumber - 1 &&
        p.ocrStatus !== "low_quality" &&
        p.text.trim().length > 40
    );
    if (prevReady) {
      return detectLanguage(prevReady.text, this.currentPrimaryLang);
    }
    return this.currentPrimaryLang;
  }

  private emitStatus(): void {
    const totalPages = this.pages.length;
    const donePages = this.pages.filter(
      (p) =>
        !p.isScanned || p.ocrStatus === "done" || p.ocrStatus === "low_quality"
    ).length;
    const pendingPages = Math.max(0, totalPages - donePages);

    this.callbacks.onStatusChange({
      totalPages,
      donePages,
      pendingPages,
      processingPage: this.currentProcessingPage,
      isPaused: this.paused,
      isRunning: this.running,
      cancelled: this.cancelled,
      mode: "local-ocr",
      errorMessage: this.errorMessage,
    });
  }

  private ensureRunning(): void {
    if (this.running || this.paused || this.cancelled || this.disposed) return;
    this.activePromise = this.runLoop();
  }

  private async runLoop(): Promise<void> {
    this.running = true;
    this.emitStatus();

    try {
      while (!this.paused && !this.cancelled && !this.disposed) {
        const targetPage = this.pickNextPage();
        if (!targetPage) break;

        this.currentProcessingPage = targetPage.pageNumber;
        this.updatePageInMemory(targetPage.pageNumber, {
          ocrStatus: "processing",
        });
        this.emitStatus();

        let renderedUrl: string | undefined = targetPage.imageDataUrl;
        try {
          if (!renderedUrl) {
            const pdf = await this.getPdfDocument();
            if (!pdf) {
              this.errorMessage =
                "Original PDF file is unavailable or its link expired.";
              this.updatePageInMemory(targetPage.pageNumber, {
                ocrStatus: "error",
              });
              break;
            }
            const pdfPage = await pdf.getPage(targetPage.pageNumber);
            try {
              const maxWidth =
                this.speedMode === "accurate"
                  ? 2350
                  : this.speedMode === "balanced"
                    ? 2100
                    : 1850;
              renderedUrl = await renderPdfPageToDataUrl(pdfPage, maxWidth);
            } finally {
              pdfPage.cleanup();
            }
          }

          if (this.paused || this.cancelled || this.disposed) {
            this.updatePageInMemory(targetPage.pageNumber, {
              ocrStatus: "pending",
            });
            break;
          }

          const hint = this.getLanguageHintForPage(targetPage);
          const result = await runOnDeviceTesseractOcr(renderedUrl, hint, {
            skipWatermarksAndUrls: this.skipWatermarksAndUrls,
            bookId: this.bookId,
          });
          const cleanedText = joinBrokenLines(
            result.paragraphs
              .map((p) => p.text.trim())
              .filter(Boolean)
              .join("\n\n")
          );

          const isUnreadable =
            result.ocrStatus === "low_quality" ||
            !cleanedText ||
            isLikelyOcrGibberish(cleanedText) ||
            isSparseOrWatermarkText(cleanedText);

          const finalStatus: BookPage["ocrStatus"] =
            result.ocrStatus === "low_quality"
              ? "low_quality"
              : isUnreadable && !cleanedText
                ? "low_quality"
                : "done";

          const finalText = cleanedText
            ? cleanedText
            : finalStatus === "low_quality"
              ? ""
              : `[Page ${targetPage.pageNumber}: Scanned visual or blank page — no readable text detected.]`;

          const ocrNotes = result.notes
            ? result.notes
            : isUnreadable && cleanedText
              ? "Low-clarity scan — review text or retry OCR."
              : undefined;

          const patch: Partial<BookPage> = {
            text: finalText,
            ocrStatus: finalStatus,
            ocrNotes,
            ocrConfidence: result.confidence,
            ocrEngine: result.engine || "tesseract-wasm-v7",
            ocrVersion: 2,
            ocrDiagnostics: result.diagnostics,
            ocrWordBoxes: result.wordBoxes,
            userEdited: false,
            // Drop per-page dataURL on PDFs once OCR completes to keep memory minimal on 500+ page books
            imageDataUrl: undefined,
          };

          const savedPage: BookPage = {
            ...targetPage,
            ...patch,
          };

          this.updatePageInMemory(targetPage.pageNumber, patch);
          this.recomputePrimaryLanguage();

          await updateBookPagesPatch(
            this.bookId,
            new Map([[targetPage.pageNumber, savedPage]]),
            this.currentPrimaryLang
          );
          await syncBookPageOcrToFolder(
            this.bookId,
            savedPage,
            this.currentPrimaryLang
          );

          this.errorMessage = undefined;
          this.callbacks.onPagesUpdated(this.pages, this.currentPrimaryLang);
        } catch (err) {
          const isLowSpace =
            err instanceof LowStorageError ||
            (err as { code?: string })?.code === "LOW_STORAGE" ||
            /enospc|no space|quota/i.test(err instanceof Error ? err.message : "");
          if (isLowSpace) {
            this.paused = true;
            this.updatePageInMemory(targetPage.pageNumber, {
              ocrStatus: "pending",
            });
            this.errorMessage =
              err instanceof Error && err.message
                ? err.message
                : "Not enough free storage space to save OCR results.";
            break;
          }
          this.updatePageInMemory(targetPage.pageNumber, {
            ocrStatus: "error",
          });
          this.errorMessage =
            err instanceof Error
              ? err.message
              : "On-device OCR could not read this page.";
          this.callbacks.onError?.(
            this.bookId,
            targetPage.pageNumber,
            this.errorMessage
          );
        } finally {
          // Allow GC of temporary base64 page render immediately
          renderedUrl = undefined;
          this.currentProcessingPage = null;
          this.emitStatus();
        }

        // Yield between pages so UI scrolling & TTS playback stay 60fps
        await new Promise((r) => window.setTimeout(r, 90));
      }
    } finally {
      this.running = false;
      this.currentProcessingPage = null;
      this.emitStatus();
      void this.activePromise;
    }
  }

  private updatePageInMemory(
    pageNumber: number,
    patch: Partial<BookPage>
  ): void {
    this.pages = this.pages.map((p) =>
      p.pageNumber === pageNumber ? { ...p, ...patch } : p
    );
  }

  private recomputePrimaryLanguage(): void {
    const sample = this.pages
      .filter((p) => !p.isScanned || p.ocrStatus === "done")
      .slice(0, 6)
      .map((p) => p.text)
      .join("\n\n");
    if (sample.trim().length > 20) {
      this.currentPrimaryLang = detectLanguage(sample, this.currentPrimaryLang);
    }
  }
}
