import type {
  Book,
  BookPage,
  LanguageCode,
  OcrLanguageOverride,
} from "../types/book";
import { openPdfForBook, type ManagedPdfDocument } from "./pdfConfig";
import {
  OcrAbortedError,
  abortOcrJob,
  getOcrWorkerPoolSize,
  renderPdfPageToDataUrl,
  runOnDeviceTesseractOcr,
  type OcrApiResponse,
} from "./documentExtractor";
import {
  flushIncrementalPageSaves,
  scheduleIncrementalPageSave,
} from "./storage";
import { getPersistedPageImageDataUrl } from "./pageImageCache";
import {
  LowStorageError,
  syncBookPageOcrToFolder,
} from "./folderStorage";
import {
  detectLanguage,
  isLikelyOcrGibberish,
  joinBrokenLines,
} from "./textProcessor";

export interface OcrSchedulerStatus {
  totalPages: number;
  donePages: number;
  pendingPages: number;
  processingPage: number | null;
  processingPages: number[];
  anchorPage: number;
  workerCount: number;
  isPaused: boolean;
  isRunning: boolean;
  cancelled: boolean;
  mode: "local-ocr";
  errorMessage?: string;
}

export interface OcrSchedulerCallbacks {
  onPageUpdated?: (page: BookPage, primaryLanguage: LanguageCode) => void;
  onPagesUpdated?: (pages: BookPage[], primaryLanguage: LanguageCode) => void;
  onStatusChange: (status: OcrSchedulerStatus) => void;
  onError?: (bookId: string, pageNumber: number, message: string) => void;
}

export interface OcrSchedulerOptions {
  workerCount?: number;
  customRenderPage?: (pageNumber: number) => Promise<string | null>;
  customRunOcr?: (
    imageDataUrl: string,
    hint: LanguageCode | OcrLanguageOverride,
    opts: {
      skipWatermarksAndUrls?: boolean;
      bookId?: string;
      jobId?: string;
      signal?: AbortSignal;
      pageNumber: number;
    }
  ) => Promise<OcrApiResponse>;
}

/**
 * 100% On-Device Preemptive Concurrent PDF OCR Scheduler.
 * - Uses bundled local Tesseract WASM & traineddata via Web Worker pool (2 workers on >=4GB RAM / >=4 cores, 1 on low-end)
 * - Unconditionally follows reader page changes (`prioritizePage`)
 * - Immediately preempts any active page > 1 page away from the new anchor and runs anchor -> anchor+3 -> forward -> wrap
 * - Persists completed pages incrementally & debounced per page without rewriting whole books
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
  private options: OcrSchedulerOptions;
  private paused = false;
  private cancelled = false;
  private disposed = false;
  private activeWorkerCount = 0;
  private maxConcurrency: number;
  private activeJobs = new Map<
    number,
    { jobId: string; controller: AbortController }
  >();
  private preemptedPages = new Set<number>();
  private currentAnchorPage = 1;
  private errorMessage: string | undefined;
  private priorityQueue: number[] = [];
  private managedPdf: ManagedPdfDocument | null = null;
  private managedPdfPromise: Promise<ManagedPdfDocument | null> | null = null;

  constructor(
    book: Book,
    speedMode: "fast" | "balanced" | "accurate",
    callbacks: OcrSchedulerCallbacks,
    ocrLanguageOverride: OcrLanguageOverride = "auto",
    autoOcr = true,
    skipWatermarksAndUrls = false,
    options: OcrSchedulerOptions = {}
  ) {
    this.book = book;
    this.bookId = book.id;
    this.originalExt = book.originalExt;
    this.speedMode = speedMode;
    this.ocrLanguageOverride = ocrLanguageOverride;
    this.autoOcr = autoOcr;
    this.skipWatermarksAndUrls = skipWatermarksAndUrls;
    this.callbacks = callbacks;
    this.options = options;
    this.currentPrimaryLang = book.primaryLanguage;
    this.maxConcurrency = Math.max(
      1,
      Math.min(2, options.workerCount ?? getOcrWorkerPoolSize())
    );

    this.pages = book.pages.map((p) =>
      p.isScanned && p.ocrStatus === "processing"
        ? { ...p, ocrStatus: "pending" as const }
        : p
    );

    const anchor = Math.max(1, (book.lastRead?.pageIndex ?? 0) + 1);
    this.currentAnchorPage = anchor;
    this.rebuildPriorityQueue(anchor);
    this.emitStatus();
    if (this.autoOcr && this.getPendingPageNumbers().length > 0) {
      this.ensureWorkersRunning();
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
      this.ensureWorkersRunning();
    }
  }

  public startAllPendingNow(): void {
    if (this.disposed) return;
    this.autoOcr = true;
    this.paused = false;
    this.cancelled = false;
    this.errorMessage = undefined;
    this.rebuildPriorityQueue(this.currentAnchorPage);
    this.emitStatus();
    this.ensureWorkersRunning();
  }

  public syncBookPages(pages: BookPage[], updatedBook?: Book): void {
    if (updatedBook) {
      const sourceChanged =
        updatedBook.sourceUri !== this.book.sourceUri ||
        updatedBook.hasFolderOriginal !== this.book.hasFolderOriginal ||
        (updatedBook.sourceUriAccess !== "missing" &&
          this.book.sourceUriAccess === "missing");
      this.book = updatedBook;
      this.originalExt = updatedBook.originalExt || this.originalExt;
      if (sourceChanged && this.managedPdf) {
        void this.managedPdf.destroy().catch(() => {});
        this.managedPdf = null;
        this.managedPdfPromise = null;
      }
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
        existing.ocrStatus === "error" &&
        inc.ocrStatus === "pending"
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

  public resetPdfSource(updatedBook?: Book): void {
    if (this.disposed) return;
    if (updatedBook) {
      this.book = updatedBook;
      this.originalExt = updatedBook.originalExt || this.originalExt;
    }
    if (this.managedPdf) {
      void this.managedPdf.destroy().catch(() => {});
      this.managedPdf = null;
    }
    this.managedPdfPromise = null;
    this.errorMessage = undefined;
    this.paused = false;
    this.cancelled = false;
    this.pages = this.pages.map((p) =>
      p.isScanned && p.ocrStatus === "error"
        ? { ...p, ocrStatus: "pending" as const }
        : p
    );
    if (updatedBook) {
      this.syncBookPages(updatedBook.pages, updatedBook);
    } else {
      this.emitStatus();
    }
    this.rebuildPriorityQueue(this.currentAnchorPage);
    if (this.autoOcr && this.getPendingPageNumbers().length > 0) {
      this.ensureWorkersRunning();
    }
  }

  public pause(): void {
    this.paused = true;
    this.preemptAllActive("paused");
    this.emitStatus();
  }

  public resume(): void {
    if (this.disposed) return;
    this.paused = false;
    this.cancelled = false;
    this.errorMessage = undefined;
    this.emitStatus();
    this.ensureWorkersRunning();
  }

  public cancel(): void {
    this.cancelled = true;
    this.paused = true;
    this.priorityQueue = [];
    this.errorMessage = undefined;
    this.preemptAllActive("cancelled");
    this.pages = this.pages.map((p) =>
      p.isScanned && p.ocrStatus === "processing"
        ? { ...p, ocrStatus: "pending" as const }
        : p
    );
    this.emitStatus();
    this.callbacks.onPagesUpdated?.(this.pages, this.currentPrimaryLang);
  }

  public prioritizePage(pageNumber: number): void {
    if (this.disposed) return;
    const bounded = Math.max(1, Math.min(this.pages.length || 1, pageNumber));
    this.currentAnchorPage = bounded;
    this.cancelled = false;
    this.paused = false;
    this.errorMessage = undefined;

    // Preempt any running OCR job that is > 1 page away from the new reader anchor
    let preemptedAny = false;
    for (const [runningPage, jobInfo] of this.activeJobs.entries()) {
      if (Math.abs(runningPage - bounded) > 1) {
        preemptedAny = true;
        this.preemptedPages.add(runningPage);
        try {
          abortOcrJob(jobInfo.jobId);
          jobInfo.controller.abort();
        } catch {
          // Preemption must never throw synchronously back to UI navigation handlers
        }
        this.updatePageInMemory(runningPage, { ocrStatus: "pending" });
      }
    }

    this.rebuildPriorityQueue(bounded);
    this.emitStatus();

    if (preemptedAny) {
      // Allow aborted runner cleanup microtask to settle cleanly, then spawn worker immediately
      queueMicrotask(() => {
        if (!this.disposed && !this.paused && !this.cancelled) {
          this.ensureWorkersRunning();
        }
      });
    } else {
      this.ensureWorkersRunning();
    }
  }

  public dispose(): void {
    this.disposed = true;
    this.paused = true;
    this.cancelled = true;
    this.preemptAllActive("disposed");
    void flushIncrementalPageSaves(this.bookId).catch(() => {});
    if (this.managedPdf) {
      void this.managedPdf.destroy().catch(() => {});
      this.managedPdf = null;
    }
  }

  public async renderPagePreview(pageNumber: number): Promise<string | null> {
    if (this.options.customRenderPage) {
      return await this.options.customRenderPage(pageNumber);
    }
    const cachedUrl = await getPersistedPageImageDataUrl(this.bookId, pageNumber, "orig");
    if (cachedUrl) return cachedUrl;
    try {
      const pdf = await this.getPdfDocument();
      if (!pdf) return null;
      const pdfPage = await pdf.getPage(pageNumber);
      try {
        const maxWidth =
          this.speedMode === "accurate"
            ? 2500
            : this.speedMode === "balanced"
              ? 2200
              : 1950;
        return await renderPdfPageToDataUrl(pdfPage, maxWidth);
      } finally {
        pdfPage.cleanup();
      }
    } catch {
      return null;
    }
  }

  private preemptAllActive(_reason: string): void {
    for (const [runningPage, jobInfo] of this.activeJobs.entries()) {
      this.preemptedPages.add(runningPage);
      try {
        abortOcrJob(jobInfo.jobId);
        jobInfo.controller.abort();
      } catch {
        // Ignore synchronous abort errors during pause/cancel/dispose
      }
      this.updatePageInMemory(runningPage, { ocrStatus: "pending" });
    }
  }

  private rebuildPriorityQueue(anchor: number): void {
    const queue: number[] = [];
    for (let offset = 0; offset <= 3; offset++) {
      const pNum = anchor + offset;
      const page = this.pages.find((p) => p.pageNumber === pNum);
      if (
        page &&
        page.isScanned &&
        page.ocrStatus !== "done" &&
        page.ocrStatus !== "low_quality" &&
        !this.activeJobs.has(pNum)
      ) {
        queue.push(pNum);
      }
    }
    this.priorityQueue = queue;
  }

  private async getPdfDocument() {
    if (this.managedPdf) return this.managedPdf.pdf;
    if (!this.managedPdfPromise) {
      this.managedPdfPromise = openPdfForBook(
        this.book,
        this.originalExt || "pdf"
      ).finally(() => {
        this.managedPdfPromise = null;
      });
    }
    const loaded = await this.managedPdfPromise;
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
    // 1. Explicit anchor + lookahead priority queue
    while (this.priorityQueue.length > 0) {
      const num = this.priorityQueue.shift()!;
      if (this.activeJobs.has(num)) continue;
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

    // 2. Prefetch window: anchor .. anchor + 3
    for (let n = this.currentAnchorPage; n <= this.currentAnchorPage + 3; n++) {
      if (this.activeJobs.has(n)) continue;
      const pg = this.pages.find((p) => p.pageNumber === n);
      if (
        pg &&
        pg.isScanned &&
        (pg.ocrStatus === "pending" || pg.ocrStatus === "error")
      ) {
        return pg;
      }
    }

    // 3. Remaining pending pages sorted strictly ascending from anchor forward, then wrap to < anchor
    const pending = this.pages
      .filter(
        (p) =>
          p.isScanned &&
          p.ocrStatus === "pending" &&
          !this.activeJobs.has(p.pageNumber)
      )
      .sort((a, b) => {
        const aAfter = a.pageNumber >= this.currentAnchorPage ? 0 : 1;
        const bAfter = b.pageNumber >= this.currentAnchorPage ? 0 : 1;
        if (aAfter !== bAfter) return aAfter - bAfter;
        return a.pageNumber - b.pageNumber;
      });
    if (pending.length > 0) return pending[0];

    // 4. Previously errored pages as final pass
    const errored = this.pages
      .filter(
        (p) =>
          p.isScanned &&
          p.ocrStatus === "error" &&
          !this.activeJobs.has(p.pageNumber)
      )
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
    const processingPages = Array.from(this.activeJobs.keys()).sort((a, b) => a - b);

    this.callbacks.onStatusChange({
      totalPages,
      donePages,
      pendingPages,
      processingPage: processingPages[0] ?? null,
      processingPages,
      anchorPage: this.currentAnchorPage,
      workerCount: this.maxConcurrency,
      isPaused: this.paused,
      isRunning: this.activeWorkerCount > 0,
      cancelled: this.cancelled,
      mode: "local-ocr",
      errorMessage: this.errorMessage,
    });
  }

  private ensureWorkersRunning(): void {
    if (this.paused || this.cancelled || this.disposed) return;
    while (this.activeWorkerCount < this.maxConcurrency) {
      const next = this.pickNextPage();
      if (!next) break;
      void this.runWorkerSlot(next);
    }
  }

  private async runWorkerSlot(initialPage: BookPage): Promise<void> {
    this.activeWorkerCount++;
    let targetPage: BookPage | null = initialPage;

    try {
      while (targetPage && !this.paused && !this.cancelled && !this.disposed) {
        const pageNum = targetPage.pageNumber;
        const jobId = `sched-${this.bookId}-p${pageNum}-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
        const controller = new AbortController();
        this.activeJobs.set(pageNum, { jobId, controller });
        this.preemptedPages.delete(pageNum);

        this.updatePageInMemory(pageNum, { ocrStatus: "processing" });
        this.emitStatus();

        let renderedUrl: string | undefined;
        try {
          if (this.options.customRenderPage) {
            renderedUrl = (await this.options.customRenderPage(pageNum)) || undefined;
          } else {
            renderedUrl =
              (await getPersistedPageImageDataUrl(
                this.bookId,
                pageNum,
                "orig"
              )) || undefined;
            if (!renderedUrl) {
              const pdf = await this.getPdfDocument();
              if (!pdf) {
                const msg =
                  "Original PDF file is unavailable or its link expired.";
                this.paused = true;
                this.errorMessage = msg;
                const errPage: BookPage = { ...targetPage, ocrStatus: "error" };
                this.updatePageInMemory(pageNum, { ocrStatus: "error" });
                this.activeJobs.delete(pageNum);
                this.preemptedPages.delete(pageNum);
                if (this.callbacks.onPageUpdated) {
                  this.callbacks.onPageUpdated(errPage, this.currentPrimaryLang);
                } else {
                  this.callbacks.onPagesUpdated?.(
                    this.pages,
                    this.currentPrimaryLang
                  );
                }
                this.callbacks.onError?.(this.bookId, pageNum, msg);
                this.emitStatus();
                break;
              }
              const pdfPage = await pdf.getPage(pageNum);
              try {
                const maxWidth =
                  this.speedMode === "accurate"
                    ? 2500
                    : this.speedMode === "balanced"
                      ? 2200
                      : 1950;
                renderedUrl = await renderPdfPageToDataUrl(pdfPage, maxWidth);
              } finally {
                pdfPage.cleanup();
              }
            }
          }

          if (
            this.paused ||
            this.cancelled ||
            this.disposed
          ) {
            this.updatePageInMemory(pageNum, { ocrStatus: "pending" });
            break;
          }

          if (controller.signal.aborted || this.preemptedPages.has(pageNum)) {
            this.updatePageInMemory(pageNum, { ocrStatus: "pending" });
            continue;
          }

          if (!renderedUrl) {
            throw new Error(`Could not render page ${pageNum} for OCR.`);
          }

          const hint = this.getLanguageHintForPage(targetPage);
          const result = this.options.customRunOcr
            ? await this.options.customRunOcr(renderedUrl, hint, {
                skipWatermarksAndUrls: this.skipWatermarksAndUrls,
                bookId: this.bookId,
                jobId,
                signal: controller.signal,
                pageNumber: pageNum,
              })
            : await runOnDeviceTesseractOcr(renderedUrl, hint, {
                skipWatermarksAndUrls: this.skipWatermarksAndUrls,
                bookId: this.bookId,
                jobId,
                signal: controller.signal,
              });

          if (controller.signal.aborted || this.preemptedPages.has(pageNum)) {
            this.updatePageInMemory(pageNum, { ocrStatus: "pending" });
            continue;
          }

          const cleanedText = joinBrokenLines(
            result.paragraphs
              .map((p) => p.text.trim())
              .filter(Boolean)
              .join("\n\n")
          );

          const isUnreadable =
            result.ocrStatus === "low_quality" ||
            !cleanedText ||
            isLikelyOcrGibberish(cleanedText);

          const finalStatus: BookPage["ocrStatus"] = isUnreadable
            ? "low_quality"
            : "done";

          const finalText = cleanedText
            ? cleanedText
            : finalStatus === "low_quality"
              ? ""
              : `[Page ${pageNum}: Scanned visual or blank page — no readable text detected.]`;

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
            ocrVersion: 7,
            ocrDiagnostics: result.diagnostics,
            ocrWordBoxes: result.wordBoxes,
            userEdited: false,
            imageDataUrl: undefined,
          };

          const savedPage: BookPage = {
            ...targetPage,
            ...patch,
          };

          this.updatePageInMemory(pageNum, patch);
          this.recomputePrimaryLanguage();
          this.activeJobs.delete(pageNum);
          this.preemptedPages.delete(pageNum);

          scheduleIncrementalPageSave(
            this.bookId,
            savedPage,
            this.currentPrimaryLang
          );
          void syncBookPageOcrToFolder(
            this.bookId,
            savedPage,
            this.currentPrimaryLang
          ).catch(() => {});

          this.errorMessage = undefined;
          this.emitStatus();
          if (this.callbacks.onPageUpdated) {
            this.callbacks.onPageUpdated(savedPage, this.currentPrimaryLang);
          } else {
            this.callbacks.onPagesUpdated?.(this.pages, this.currentPrimaryLang);
          }
        } catch (err) {
          if (
            err instanceof OcrAbortedError ||
            controller.signal.aborted ||
            this.preemptedPages.has(pageNum)
          ) {
            // Reverted cleanly by preemption — pick next anchor item immediately
            this.updatePageInMemory(pageNum, { ocrStatus: "pending" });
          } else {
            const isLowSpace =
              err instanceof LowStorageError ||
              (err as { code?: string })?.code === "LOW_STORAGE" ||
              /enospc|no space|quota/i.test(
                err instanceof Error ? err.message : ""
              );
            if (isLowSpace) {
              this.paused = true;
              this.updatePageInMemory(pageNum, { ocrStatus: "pending" });
              this.errorMessage =
                err instanceof Error && err.message
                  ? err.message
                  : "Not enough free storage space to save OCR results.";
              break;
            }
            const errPage: BookPage = { ...targetPage, ocrStatus: "error" };
            this.updatePageInMemory(pageNum, { ocrStatus: "error" });
            this.errorMessage =
              err instanceof Error
                ? err.message
                : "On-device OCR could not read this page.";
            if (this.callbacks.onPageUpdated) {
              this.callbacks.onPageUpdated(errPage, this.currentPrimaryLang);
            } else {
              this.callbacks.onPagesUpdated?.(
                this.pages,
                this.currentPrimaryLang
              );
            }
            this.callbacks.onError?.(this.bookId, pageNum, this.errorMessage);
          }
        } finally {
          renderedUrl = undefined;
          this.activeJobs.delete(pageNum);
          this.preemptedPages.delete(pageNum);
          this.emitStatus();
        }

        if (!this.paused && !this.cancelled && !this.disposed) {
          // Minimal micro-yield so UI & TTS remain responsive without slowing jumps
          await new Promise((r) => setTimeout(r, 15));
          targetPage = this.pickNextPage();
        } else {
          targetPage = null;
        }
      }
    } finally {
      this.activeWorkerCount = Math.max(0, this.activeWorkerCount - 1);
      this.emitStatus();
      if (!this.paused && !this.cancelled && !this.disposed && this.priorityQueue.length > 0) {
        queueMicrotask(() => {
          if (!this.paused && !this.cancelled && !this.disposed) {
            this.ensureWorkersRunning();
          }
        });
      }
    }
  }

  private updatePageInMemory(
    pageNumber: number,
    patch: Partial<BookPage>
  ): void {
    const idx = this.pages.findIndex((p) => p.pageNumber === pageNumber);
    if (idx === -1) return;
    const updated = [...this.pages];
    updated[idx] = { ...updated[idx], ...patch };
    this.pages = updated;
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
