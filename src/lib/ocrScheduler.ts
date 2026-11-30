import {
  pdfjsLib,
  openPdfFromBlob,
  type ManagedPdfDocument,
} from "./pdfConfig";
import type { Book, BookPage, LanguageCode } from "../types/book";
import {
  callGeminiOcr,
  callGeminiOcrBatch,
  findRepeatingWatermarkPageNumbers,
  hasUrlOrDomain,
  isLikelyOcrGibberish,
  isSparseOrWatermarkText,
  pageHasEmbeddedImage,
  renderPdfPageToDataUrl,
  runOnDeviceTesseractOcr,
  stripWatermarksAndUrls,
} from "./documentExtractor";
import {
  isStrictLocalPrivacyEnabled,
  loadBookFileBlob,
  updateBookPagesPatch,
} from "./storage";
import { detectLanguage } from "./textProcessor";
import {
  ApiHtmlFallbackError,
  isNativeCapacitorApp,
  probeBuiltinCloudServer,
} from "./apiClient";

export interface OcrSchedulerCallbacks {
  onPagesUpdated: (updatedMap: Map<number, BookPage>) => void;
  onStatusChange: (status: {
    isRunning: boolean;
    isPaused: boolean;
    completedCount: number;
    totalCount: number;
    errorMessage: string | null;
  }) => void;
}

/**
 * Priority + Parallel Batched Background OCR Scheduler.
 * - Immediately prioritizes whatever page the user jumps to / reads next.
 * - Processes remaining pending pages in parallel batches (3 concurrent requests x 4 pages = 12 pages in flight).
 * - Automatically throttles down if API rate limits (429) occur.
 */
export class PdfOcrScheduler {
  private bookId: string;
  private pages: BookPage[];
  private speedMode: "fast" | "accurate";
  private callbacks: OcrSchedulerCallbacks;

  private managedPdf: ManagedPdfDocument | null = null;
  private pdfLoadPromise: Promise<pdfjsLib.PDFDocumentProxy | null> | null = null;
  private destroyed = false;
  private paused = false;
  private running = false;
  private currentAnchorPage = 1;
  private concurrency = 3;
  private onDeviceBackgroundOnly = false;
  private inFlightPages = new Set<number>();
  private errorMessage: string | null = null;
  private handleOnlineBound = () => {
    if (this.destroyed) return;
    if (this.paused || this.errorMessage) {
      this.paused = false;
      this.errorMessage = null;
      this.emitStatus();
      void this.prioritizePage(this.currentAnchorPage).then(() => {
        if (!this.paused && !this.destroyed) {
          void this.runBackgroundLoop();
        }
      });
    }
  };

  private bookLanguageHint: LanguageCode;

  constructor(
    book: Book,
    speedMode: "fast" | "accurate",
    callbacks: OcrSchedulerCallbacks
  ) {
    this.bookId = book.id;
    // Never infer "en" from a Romanized/English PDF filename on a scanned Urdu/Arabic book
    const titleHasRtl = /[\u0600-\u06FF]/.test(book.title || "");
    const hasCleanDigitalPages = book.pages.some(
      (p) =>
        !p.isScanned &&
        p.ocrStatus === "done" &&
        (p.text || "").trim().length > 80 &&
        !isLikelyOcrGibberish(p.text || "")
    );
    this.bookLanguageHint = titleHasRtl
      ? detectLanguage(book.title, book.primaryLanguage)
      : hasCleanDigitalPages
        ? book.primaryLanguage
        : book.primaryLanguage === "ur" || book.primaryLanguage === "ar"
          ? book.primaryLanguage
          : "mixed";
    this.pages = [...book.pages];
    this.speedMode = speedMode;
    this.callbacks = callbacks;
    if (typeof window !== "undefined") {
      window.addEventListener("online", this.handleOnlineBound);
    }
  }

  private getPreferredOcrLanguage(): LanguageCode {
    const sample = this.pages
      .filter(
        (p) =>
          p.ocrStatus === "done" &&
          p.text &&
          !p.text.startsWith("[") &&
          !isLikelyOcrGibberish(p.text)
      )
      .slice(0, 4)
      .map((p) => p.text)
      .join("\n");
    if (sample.trim().length >= 40) {
      return detectLanguage(sample, this.bookLanguageHint);
    }
    return this.bookLanguageHint;
  }

  public setSpeedMode(mode: "fast" | "accurate"): void {
    this.speedMode = mode;
  }

  public syncPages(pages: BookPage[]): void {
    this.pages = [...pages];
    this.emitStatus();
  }

  public async initAndStart(anchorPageNumber: number): Promise<void> {
    this.currentAnchorPage = anchorPageNumber;
    await this.repairMisclassifiedWatermarkPages();

    const pendingCount = this.pages.filter(
      (p) => p.ocrStatus === "pending" || p.ocrStatus === "error"
    ).length;

    if (pendingCount === 0) {
      this.emitStatus();
      return;
    }

    if (isStrictLocalPrivacyEnabled()) {
      this.paused = true;
      this.errorMessage =
        "Local-Only Privacy Mode active — Cloud OCR paused.";
      this.emitStatus();
      return;
    }

    if (typeof navigator !== "undefined" && !navigator.onLine) {
      this.paused = true;
      this.errorMessage =
        "Offline — background OCR paused and will auto-resume when online.";
      this.emitStatus();
      return;
    }

    try {
      await this.ensurePdfLoaded();
      if (this.destroyed) return;
      await this.prioritizePage(anchorPageNumber);
      if (!this.paused && !this.destroyed) {
        void this.runBackgroundLoop();
      }
    } catch (err) {
      this.errorMessage =
        err instanceof Error ? err.message : "Could not load PDF for OCR.";
      this.emitStatus();
    }
  }

  public pause(): void {
    this.paused = true;
    this.running = false;
    this.emitStatus();
  }

  public resume(): void {
    if (this.destroyed) return;
    this.paused = false;
    this.errorMessage = null;
    this.emitStatus();
    void this.runBackgroundLoop();
  }

  public async renderPagePreview(pageNumber: number): Promise<string | null> {
    try {
      const pdf = await this.ensurePdfLoaded();
      if (!pdf || this.destroyed) return null;
      const pdfPage = await pdf.getPage(pageNumber);
      try {
        return await renderPdfPageToDataUrl(pdfPage);
      } finally {
        pdfPage.cleanup();
      }
    } catch {
      return null;
    }
  }

  public async prioritizePage(pageNumber: number): Promise<void> {
    this.currentAnchorPage = pageNumber;
    const target = this.pages.find((p) => p.pageNumber === pageNumber);
    if (!target || target.ocrStatus === "done") return;
    if (this.inFlightPages.has(pageNumber)) return;
    if (isStrictLocalPrivacyEnabled()) {
      this.paused = true;
      this.errorMessage =
        "Local-Only Privacy Mode active — Cloud OCR paused.";
      this.emitStatus();
      return;
    }

    const pdf = await this.ensurePdfLoaded();
    if (!pdf || this.destroyed) return;

    this.inFlightPages.add(pageNumber);
    const processingPatch = new Map<number, BookPage>([
      [pageNumber, { ...target, ocrStatus: "processing" }],
    ]);
    this.applyLocalPatch(processingPatch);

    try {
      const pdfPage = await pdf.getPage(pageNumber);
      let imageDataUrl: string;
      try {
        imageDataUrl = await renderPdfPageToDataUrl(pdfPage);
      } finally {
        pdfPage.cleanup();
      }
      if (this.destroyed) return;

      const ocr = await callGeminiOcr(
        imageDataUrl,
        `Priority page ${pageNumber}`,
        this.speedMode,
        this.getPreferredOcrLanguage()
      );
      if (this.destroyed) return;

      const text =
        ocr.paragraphs.map((p) => p.text).join("\n\n") ||
        "[No readable text detected on this page]";
      const isReadable =
        !text.startsWith("[") && !isLikelyOcrGibberish(text) && text.trim().length > 0;
      const detectedLang = isReadable ? detectLanguage(text) : undefined;
      if (detectedLang === "ur" || detectedLang === "ar") {
        this.bookLanguageHint = detectedLang;
      }
      const donePage: BookPage = {
        ...target,
        text,
        ocrStatus: "done",
        ocrNotes: ocr.notes,
      };
      const donePatch = new Map<number, BookPage>([[pageNumber, donePage]]);
      this.applyLocalPatch(donePatch);
      await updateBookPagesPatch(this.bookId, donePatch, detectedLang);
      this.errorMessage = ocr.notes ? ocr.notes : null;
    } catch (err) {
      const msg = err instanceof Error ? err.message : "OCR error";
      this.errorMessage = msg;
      const errPatch = new Map<number, BookPage>([
        [pageNumber, { ...target, ocrStatus: "error" }],
      ]);
      this.applyLocalPatch(errPatch);
    } finally {
      this.inFlightPages.delete(pageNumber);
      this.emitStatus();
    }
  }

  public dispose(): void {
    this.destroyed = true;
    this.paused = true;
    this.running = false;
    if (typeof window !== "undefined") {
      window.removeEventListener("online", this.handleOnlineBound);
    }
    if (this.managedPdf) {
      this.managedPdf.destroy().catch(() => {});
      this.managedPdf = null;
    }
    this.pdfLoadPromise = null;
  }

  private async repairMisclassifiedWatermarkPages(): Promise<void> {
    const digitalCandidates = this.pages.filter(
      (p) => !p.isScanned && p.ocrStatus === "done"
    );
    const poisonedScannedCandidates = this.pages.filter(
      (p) =>
        p.isScanned &&
        p.ocrStatus === "done" &&
        Boolean(p.text) &&
        isLikelyOcrGibberish(p.text)
    );
    if (digitalCandidates.length === 0 && poisonedScannedCandidates.length === 0) {
      return;
    }

    const repeatingPages = findRepeatingWatermarkPageNumbers(this.pages);
    const toRepair = new Set<number>();
    const urlCheckCandidates: BookPage[] = [];

    for (const p of poisonedScannedCandidates) {
      toRepair.add(p.pageNumber);
    }

    for (const p of digitalCandidates) {
      if (isSparseOrWatermarkText(p.text) || repeatingPages.has(p.pageNumber)) {
        toRepair.add(p.pageNumber);
      } else if (hasUrlOrDomain(p.text)) {
        const bodyLetters = (
          stripWatermarksAndUrls(p.text).match(/[\p{L}]/gu) || []
        ).length;
        if (bodyLetters < 260) {
          urlCheckCandidates.push(p);
        }
      }
    }

    if (urlCheckCandidates.length > 0) {
      try {
        const pdf = await this.ensurePdfLoaded();
        if (pdf && !this.destroyed) {
          for (const p of urlCheckCandidates) {
            if (this.destroyed) break;
            const pdfPage = await pdf.getPage(p.pageNumber);
            try {
              if (await pageHasEmbeddedImage(pdfPage)) {
                toRepair.add(p.pageNumber);
              }
            } finally {
              pdfPage.cleanup();
            }
          }
        }
      } catch {
        // Ignore PDF inspection failure
      }
    }

    if (toRepair.size === 0 || this.destroyed) return;

    const repairPatch = new Map<number, BookPage>();
    for (const p of this.pages) {
      if (toRepair.has(p.pageNumber)) {
        repairPatch.set(p.pageNumber, {
          ...p,
          text: "",
          isScanned: true,
          ocrStatus: "pending",
        });
      }
    }

    if (poisonedScannedCandidates.length > 0 && this.bookLanguageHint === "en") {
      this.bookLanguageHint = "mixed";
    }

    this.applyLocalPatch(repairPatch);
    try {
      await updateBookPagesPatch(
        this.bookId,
        repairPatch,
        poisonedScannedCandidates.length > 0 ? "mixed" : undefined
      );
    } catch {
      // Non-fatal persistence error
    }
  }

  private async ensurePdfLoaded(): Promise<pdfjsLib.PDFDocumentProxy | null> {
    if (this.managedPdf) return this.managedPdf.pdf;
    if (this.pdfLoadPromise) return this.pdfLoadPromise;

    this.pdfLoadPromise = (async () => {
      const blob = await loadBookFileBlob(this.bookId);
      if (!blob || this.destroyed) return null;
      const managed = await openPdfFromBlob(blob);
      if (this.destroyed) {
        await managed.destroy();
        return null;
      }
      this.managedPdf = managed;
      return managed.pdf;
    })();

    try {
      return await this.pdfLoadPromise;
    } finally {
      this.pdfLoadPromise = null;
    }
  }

  private pickNextBatch(batchSize = 4): BookPage[] {
    // Sort pending pages by distance forward from currentAnchorPage first, then earlier pages
    const candidates = this.pages.filter(
      (p) =>
        (p.ocrStatus === "pending" || p.ocrStatus === "error") &&
        !this.inFlightPages.has(p.pageNumber)
    );
    if (candidates.length === 0) return [];

    candidates.sort((a, b) => {
      const aAhead = a.pageNumber >= this.currentAnchorPage;
      const bAhead = b.pageNumber >= this.currentAnchorPage;
      if (aAhead && !bAhead) return -1;
      if (!aAhead && bAhead) return 1;
      if (aAhead && bAhead) return a.pageNumber - b.pageNumber;
      return b.pageNumber - a.pageNumber;
    });

    return candidates.slice(0, batchSize);
  }

  private async runBackgroundLoop(): Promise<void> {
    if (this.running || this.paused || this.destroyed) return;
    this.running = true;
    this.emitStatus();

    const pdf = await this.ensurePdfLoaded();
    if (!pdf || this.destroyed) {
      this.running = false;
      this.emitStatus();
      return;
    }

    if (isNativeCapacitorApp()) {
      const serverProbe = await probeBuiltinCloudServer();
      if (!serverProbe.connected) {
        this.onDeviceBackgroundOnly = true;
        this.concurrency = 1;
      }
    }

    const processBatchOnDevice = async (
      batch: BookPage[],
      rendered: Array<{ pageNumber: number; imageDataUrl: string }>
    ) => {
      const donePatch = new Map<number, BookPage>();
      let detectedBookLang: LanguageCode | undefined;
      for (const p of batch) {
        if (this.destroyed || this.paused) break;
        const foundImg = rendered.find((r) => r.pageNumber === p.pageNumber);
        if (!foundImg) continue;
        const ocr = await runOnDeviceTesseractOcr(
          foundImg.imageDataUrl,
          this.getPreferredOcrLanguage()
        );
        const text =
          ocr.paragraphs.map((para) => para.text).join("\n\n") ||
          "[No readable text detected on this page]";
        const isReadable =
          !text.startsWith("[") &&
          !isLikelyOcrGibberish(text) &&
          text.trim().length > 0;
        if (isReadable && !detectedBookLang) {
          const lang = detectLanguage(text);
          if (lang === "ur" || lang === "ar") {
            this.bookLanguageHint = lang;
            detectedBookLang = lang;
          }
        }
        donePatch.set(p.pageNumber, {
          ...p,
          text,
          ocrStatus: "done",
          ocrNotes: ocr.notes,
        });
      }
      if (donePatch.size > 0 && !this.destroyed) {
        this.applyLocalPatch(donePatch);
        await updateBookPagesPatch(this.bookId, donePatch, detectedBookLang);
      }
      this.errorMessage = null;
    };

    const worker = async () => {
      while (!this.paused && !this.destroyed) {
        if (isStrictLocalPrivacyEnabled()) {
          this.paused = true;
          this.errorMessage =
            "Local-Only Privacy Mode active — Cloud OCR paused.";
          break;
        }
        if (typeof navigator !== "undefined" && !navigator.onLine) {
          this.onDeviceBackgroundOnly = true;
          this.concurrency = 1;
        }
        const batchSize = this.onDeviceBackgroundOnly ? 1 : 4;
        const batch = this.pickNextBatch(batchSize);
        if (batch.length === 0) break;

        for (const p of batch) {
          this.inFlightPages.add(p.pageNumber);
        }

        const processingPatch = new Map<number, BookPage>();
        for (const p of batch) {
          processingPatch.set(p.pageNumber, { ...p, ocrStatus: "processing" });
        }
        this.applyLocalPatch(processingPatch);

        let rendered: Array<{ pageNumber: number; imageDataUrl: string }> = [];
        try {
          for (const p of batch) {
            if (this.destroyed || this.paused) break;
            const pdfPage = await pdf.getPage(p.pageNumber);
            try {
              const imageDataUrl = await renderPdfPageToDataUrl(pdfPage);
              rendered.push({ pageNumber: p.pageNumber, imageDataUrl });
            } finally {
              pdfPage.cleanup();
            }
          }

          if (this.destroyed || this.paused) {
            const revertPatch = new Map<number, BookPage>();
            for (const p of batch) {
              revertPatch.set(p.pageNumber, { ...p, ocrStatus: "pending" });
            }
            this.applyLocalPatch(revertPatch);
            break;
          }

          if (this.onDeviceBackgroundOnly) {
            await processBatchOnDevice(batch, rendered);
            await new Promise((r) => setTimeout(r, 120));
          } else {
            const resp = await callGeminiOcrBatch(rendered, this.speedMode);
            if (this.destroyed) break;

            const donePatch = new Map<number, BookPage>();
            for (const p of batch) {
              const found = resp.results.find(
                (r) => r.pageNumber === p.pageNumber
              );
              const text =
                found?.paragraphs.map((para) => para.text).join("\n\n") ||
                "[No readable text detected on this page]";
              donePatch.set(p.pageNumber, {
                ...p,
                text,
                ocrStatus: "done",
              });
            }

            this.applyLocalPatch(donePatch);
            await updateBookPagesPatch(this.bookId, donePatch);
            this.errorMessage = null;
          }
        } catch (err) {
          if (err instanceof ApiHtmlFallbackError) {
            this.onDeviceBackgroundOnly = true;
            this.concurrency = 1;
            try {
              await processBatchOnDevice(batch, rendered);
              await new Promise((r) => setTimeout(r, 120));
              continue;
            } catch {
              const revertPatch = new Map<number, BookPage>();
              for (const p of batch) {
                revertPatch.set(p.pageNumber, { ...p, ocrStatus: "pending" });
              }
              this.applyLocalPatch(revertPatch);
              break;
            }
          }

          const rawErr = err as Error & { status?: number; code?: string };
          this.errorMessage = rawErr.message || "Background OCR error";

          const revertPatch = new Map<number, BookPage>();
          for (const p of batch) {
            revertPatch.set(p.pageNumber, {
              ...p,
              ocrStatus: rawErr.status === 429 ? "pending" : "error",
            });
          }
          this.applyLocalPatch(revertPatch);

          // Adaptive rate-limit backoff
          if (rawErr.status === 429) {
            this.concurrency = 1;
            await new Promise((r) => setTimeout(r, 3500));
          } else {
            await new Promise((r) => setTimeout(r, 1200));
          }
        } finally {
          for (const p of batch) {
            this.inFlightPages.delete(p.pageNumber);
          }
          this.emitStatus();
        }
      }
    };

    const workers = Array.from({ length: this.concurrency }, () => worker());
    await Promise.all(workers);

    this.running = false;
    this.emitStatus();
  }

  private applyLocalPatch(patch: Map<number, BookPage>): void {
    this.pages = this.pages.map((p) =>
      patch.has(p.pageNumber) ? { ...p, ...patch.get(p.pageNumber)! } : p
    );
    this.callbacks.onPagesUpdated(patch);
  }

  private emitStatus(): void {
    const totalCount = this.pages.length;
    const completedCount = this.pages.filter(
      (p) => p.ocrStatus === "done"
    ).length;
    this.callbacks.onStatusChange({
      isRunning: this.running,
      isPaused: this.paused,
      completedCount,
      totalCount,
      errorMessage: this.errorMessage,
    });
  }
}
