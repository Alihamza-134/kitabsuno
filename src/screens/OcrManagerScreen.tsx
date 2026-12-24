import React, { useEffect, useMemo, useState } from "react";
import {
  Activity,
  ArrowLeft,
  CheckCircle2,
  Eye,
  FlaskConical,
  Loader2,
  Pause,
  Play,
  ScanText,
  Square,
  Trash2,
  XCircle,
} from "lucide-react";
import type { OcrLanguageOverride, OcrQualityMode } from "../types/book";
import { useAppStore } from "../store/useAppStore";
import { OcrReviewModal } from "../components/OcrReviewModal";
import { runOnDeviceTesseractOcr } from "../lib/documentExtractor";
import { formatBytes, triggerHaptic } from "../lib/rtl";
import { t } from "../i18n";

interface OcrManagerScreenProps {
  bookId?: string;
}

interface SelfTestCaseResult {
  name: string;
  reference: string;
  recognized: string;
  chosenEngine: string;
  detectedScript: string;
  cerPct: number;
  werPct: number;
  passed: boolean;
  watermarkMasked?: boolean;
}

function editDistance(a: string[], b: string[]): number {
  const n = a.length;
  const m = b.length;
  const dp = new Array<number>(m + 1);
  for (let j = 0; j <= m; j++) dp[j] = j;
  for (let i = 1; i <= n; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= m; j++) {
      const tmp = dp[j];
      if (a[i - 1] === b[j - 1]) {
        dp[j] = prev;
      } else {
        dp[j] = 1 + Math.min(prev, dp[j], dp[j - 1]);
      }
      prev = tmp;
    }
  }
  return dp[m];
}

function computeCerWer(reference: string, hypothesis: string) {
  const refClean = reference.trim().replace(/\s+/g, " ");
  const hypClean = hypothesis.trim().replace(/\s+/g, " ");
  const refChars = Array.from(refClean);
  const hypChars = Array.from(hypClean);
  const cerPct =
    refChars.length > 0
      ? Number(
          Math.min(
            100,
            (editDistance(refChars, hypChars) / refChars.length) * 100
          ).toFixed(1)
        )
      : 0;
  const refWords = refClean.split(/\s+/).filter(Boolean);
  const hypWords = hypClean.split(/\s+/).filter(Boolean);
  const werPct =
    refWords.length > 0
      ? Number(
          Math.min(
            100,
            (editDistance(refWords, hypWords) / refWords.length) * 100
          ).toFixed(1)
        )
      : 0;
  return { cerPct, werPct };
}

function renderSyntheticOcrSample(options: {
  text: string;
  rtl: boolean;
  font: string;
  watermarkFooter?: string;
}): string {
  const canvas = document.createElement("canvas");
  canvas.width = 1100;
  canvas.height = 420;
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) return "";
  ctx.fillStyle = "#FFFFFF";
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  ctx.fillStyle = "#111827";
  ctx.font = options.font;
  ctx.textBaseline = "middle";
  ctx.direction = options.rtl ? "rtl" : "ltr";
  ctx.textAlign = "center";
  ctx.fillText(options.text, canvas.width / 2, 190);

  if (options.watermarkFooter) {
    ctx.fillStyle = "#B91C1C";
    ctx.fillRect(0, 355, canvas.width, 65);
    ctx.fillStyle = "#FFFFFF";
    ctx.font = "bold 24px sans-serif";
    ctx.direction = "ltr";
    ctx.fillText(options.watermarkFooter, canvas.width / 2, 388);
  }

  const url = canvas.toDataURL("image/png");
  canvas.width = 0;
  canvas.height = 0;
  return url;
}

export const OcrManagerScreen: React.FC<OcrManagerScreenProps> = ({
  bookId,
}) => {
  const books = useAppStore((s) => s.books);
  const ocrStatuses = useAppStore((s) => s.ocrStatuses);
  const settings = useAppStore((s) => s.settings);
  const importErrorLogs = useAppStore((s) => s.importErrorLogs);
  const uiLang = settings.uiLanguage;

  const popSubScreen = useAppStore((s) => s.popSubScreen);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const ocrAllPagesNow = useAppStore((s) => s.ocrAllPagesNow);
  const pauseOcr = useAppStore((s) => s.pauseOcr);
  const resumeOcr = useAppStore((s) => s.resumeOcr);
  const cancelOcr = useAppStore((s) => s.cancelOcr);
  const clearBookOcrCache = useAppStore((s) => s.clearBookOcrCache);
  const updatePageText = useAppStore((s) => s.updatePageText);
  const clearImportErrorLogsAction = useAppStore(
    (s) => s.clearImportErrorLogsAction
  );
  const showToast = useAppStore((s) => s.showToast);

  const [selectedDiagBookId, setSelectedDiagBookId] = useState<string>(
    bookId || ""
  );
  const [selectedDiagPageNum, setSelectedDiagPageNum] = useState<number>(1);
  const [reviewTarget, setReviewTarget] = useState<{
    bookId: string;
    pageNumber: number;
  } | null>(null);
  const [selfTestRunning, setSelfTestRunning] = useState(false);
  const [selfTestResults, setSelfTestResults] = useState<SelfTestCaseResult[] | null>(
    null
  );

  const scannedBooks = useMemo(() => {
    const list = books.filter(
      (b) =>
        b.sourceType === "pdf" ||
        b.sourceType === "image" ||
        b.pages.some((p) => p.isScanned || p.ocrDiagnostics)
    );
    if (bookId) {
      return [...list].sort((a, b) =>
        a.id === bookId ? -1 : b.id === bookId ? 1 : 0
      );
    }
    return list;
  }, [books, bookId]);

  const booksWithDiagnostics = useMemo(
    () =>
      books.filter((b) => b.pages.some((p) => Boolean(p.ocrDiagnostics))),
    [books]
  );

  useEffect(() => {
    if (!selectedDiagBookId && booksWithDiagnostics.length > 0) {
      const preferred =
        booksWithDiagnostics.find((b) => b.id === bookId) ||
        booksWithDiagnostics[0];
      setSelectedDiagBookId(preferred.id);
      const firstDiagPage = preferred.pages.find((p) => p.ocrDiagnostics);
      if (firstDiagPage) setSelectedDiagPageNum(firstDiagPage.pageNumber);
    }
  }, [booksWithDiagnostics, selectedDiagBookId, bookId]);

  const activeDiagBook = useMemo(
    () =>
      booksWithDiagnostics.find((b) => b.id === selectedDiagBookId) ||
      booksWithDiagnostics[0] ||
      null,
    [booksWithDiagnostics, selectedDiagBookId]
  );

  const activeDiagPages = useMemo(
    () =>
      activeDiagBook
        ? activeDiagBook.pages.filter((p) => Boolean(p.ocrDiagnostics))
        : [],
    [activeDiagBook]
  );

  const activeDiagPage = useMemo(
    () =>
      activeDiagPages.find((p) => p.pageNumber === selectedDiagPageNum) ||
      activeDiagPages[0] ||
      null,
    [activeDiagPages, selectedDiagPageNum]
  );

  const handleRunSelfTest = async () => {
    if (selfTestRunning) return;
    triggerHaptic("medium");
    setSelfTestRunning(true);
    try {
      const cases = [
        {
          name: "Urdu (Auto Route)",
          text: "کتاب سنو آف لائن مطالعہ کے لیے ہے",
          rtl: true,
          font: "38px 'Noto Naskh Arabic', serif",
          expectedRtl: true,
        },
        {
          name: "Arabic Naskh (Auto Route)",
          text: "القراءة نافذة واسعة إلى المعرفة",
          rtl: true,
          font: "40px 'Noto Naskh Arabic', serif",
          expectedRtl: true,
        },
        {
          name: "English (Auto Route)",
          text: "Offline reading keeps every book completely private.",
          rtl: false,
          font: "34px 'Inter', sans-serif",
          expectedRtl: false,
        },
        {
          name: "Watermark Strip Masking",
          text: "Hello world offline book test.",
          rtl: false,
          font: "34px 'Inter', sans-serif",
          watermarkFooter: "https://archive.org/download/freebooks.pk",
          expectedRtl: false,
        },
      ];

      const out: SelfTestCaseResult[] = [];
      for (const item of cases) {
        const imgUrl = renderSyntheticOcrSample({
          text: item.text,
          rtl: item.rtl,
          font: item.font,
          watermarkFooter: item.watermarkFooter,
        });
        const res = await runOnDeviceTesseractOcr(imgUrl, "auto", {
          skipWatermarksAndUrls: true,
          preferOfflineOnly: true,
        });
        const recognized = res.paragraphs.map((p) => p.text).join(" ").trim();
        const { cerPct, werPct } = computeCerWer(item.text, recognized);
        const engine = res.diagnostics?.chosenEngine || res.engine || "auto";
        const routeValid = item.expectedRtl
          ? engine !== "tesseract-eng"
          : engine === "tesseract-eng" || res.detectedPrimaryLanguage === "en";
        const urlLeaked = item.watermarkFooter
          ? /archive\.org|freebooks\.pk|https?:/i.test(recognized)
          : false;

        out.push({
          name: item.name,
          reference: item.text,
          recognized,
          chosenEngine: engine,
          detectedScript: res.diagnostics?.detectedImageScript || "unknown",
          cerPct,
          werPct,
          watermarkMasked: item.watermarkFooter
            ? Boolean(res.diagnostics?.watermarkMasked) && !urlLeaked
            : undefined,
          passed: routeValid && !urlLeaked && recognized.length > 0,
        });
      }
      setSelfTestResults(out);
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "OCR self-test failed",
        "error"
      );
    } finally {
      setSelfTestRunning(false);
    }
  };

  const qualityOptions: Array<{
    val: OcrQualityMode;
    key: "ocrQualityFast" | "ocrQualityBalanced" | "ocrQualityAccurate";
  }> = [
    { val: "fast", key: "ocrQualityFast" },
    { val: "balanced", key: "ocrQualityBalanced" },
    { val: "accurate", key: "ocrQualityAccurate" },
  ];

  const langOptions: Array<{
    val: OcrLanguageOverride;
    key: "langAuto" | "langUrdu" | "langArabic" | "langEnglish" | "langMixed";
  }> = [
    { val: "auto", key: "langAuto" },
    { val: "en", key: "langEnglish" },
    { val: "ur", key: "langUrdu" },
    { val: "ar", key: "langArabic" },
    { val: "mixed", key: "langMixed" },
  ];

  const avgSelfTestCer =
    selfTestResults && selfTestResults.length > 0
      ? (
          selfTestResults.reduce((sum, r) => sum + r.cerPct, 0) /
          selfTestResults.length
        ).toFixed(1)
      : null;
  const avgSelfTestWer =
    selfTestResults && selfTestResults.length > 0
      ? (
          selfTestResults.reduce((sum, r) => sum + r.werPct, 0) /
          selfTestResults.length
        ).toFixed(1)
      : null;

  return (
    <div className="min-h-dvh pb-36">
      <header className="sticky top-0 z-20 ks-chrome border-b border-[var(--ks-border)] pt-safe px-3 py-2 flex items-center gap-1">
        <button
          type="button"
          onClick={() => popSubScreen()}
          aria-label={t(uiLang, "back")}
          className="touch-target flex items-center justify-center rounded-xl text-[var(--ks-text)] hover:bg-[var(--ks-bg-subtle)]"
        >
          <ArrowLeft className="w-5 h-5 rtl-flip" />
        </button>
        <h1 className="text-base font-bold truncate">
          {t(uiLang, "ocrManagerTitle")}
        </h1>
      </header>

      <div className="max-w-3xl mx-auto px-4 pt-4 space-y-5">
        {/* Global OCR Quality & Language */}
        <section className="ks-card p-4 space-y-4">
          <div className="space-y-2">
            <label className="text-xs font-semibold block">
              {t(uiLang, "ocrQuality")}
            </label>
            <div className="grid grid-cols-3 gap-2">
              {qualityOptions.map((opt) => {
                const active = settings.ocrQuality === opt.val;
                return (
                  <button
                    key={opt.val}
                    type="button"
                    onClick={() => {
                      triggerHaptic("selection");
                      updateSettings({ ocrQuality: opt.val });
                    }}
                    className={`min-h-[46px] rounded-xl border text-xs font-semibold ${
                      active
                        ? "bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] border-[var(--ks-accent)]"
                        : "border-[var(--ks-border)]"
                    }`}
                  >
                    {t(uiLang, opt.key)}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-2">
            <label className="text-xs font-semibold block">
              {t(uiLang, "ocrLanguage")}
            </label>
            <div className="flex flex-wrap gap-2">
              {langOptions.map((opt) => {
                const active = settings.ocrLanguageOverride === opt.val;
                return (
                  <button
                    key={opt.val}
                    type="button"
                    onClick={() => {
                      triggerHaptic("selection");
                      updateSettings({ ocrLanguageOverride: opt.val });
                    }}
                    className={`min-h-[44px] px-3.5 rounded-xl border text-xs font-semibold ${
                      active
                        ? "bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] border-[var(--ks-accent)]"
                        : "border-[var(--ks-border)]"
                    }`}
                  >
                    {t(uiLang, opt.key)}
                  </button>
                );
              })}
            </div>
            <p className="text-[11px] text-[var(--ks-text-muted)] leading-snug">
              {t(uiLang, "ocrLanguageHonestNotice")}
            </p>
          </div>
        </section>

        {/* Per-Book OCR Queue & Cache */}
        {scannedBooks.length === 0 ? (
          <div className="ks-card p-8 text-center text-sm text-[var(--ks-text-muted)]">
            {t(uiLang, "ocrNoScannedBooks")}
          </div>
        ) : (
          <div className="space-y-3">
            {scannedBooks.map((book) => {
              const scannedPages = book.pages.filter((p) => p.isScanned);
              const donePages = scannedPages.filter(
                (p) => p.ocrStatus === "done"
              ).length;
              const total = scannedPages.length || book.pages.length;
              const pct = total > 0 ? Math.round((donePages / total) * 100) : 0;
              const status = ocrStatuses[book.id];
              const isRunning = Boolean(status?.isRunning);
              const isPaused = Boolean(status?.isPaused);

              const estimatedTextBytes = scannedPages.reduce(
                (acc, p) => acc + (p.text?.length || 0) * 2,
                0
              );

              return (
                <div key={book.id} className="ks-card p-4 space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h2 className="text-sm font-bold truncate">
                        {book.title}
                      </h2>
                      <p className="text-xs text-[var(--ks-text-muted)]">
                        {t(uiLang, "ocrProgressSummary", {
                          done: donePages,
                          total,
                        })}{" "}
                        · {t(uiLang, "ocrStorageUsed")}:{" "}
                        {formatBytes(estimatedTextBytes)}
                      </p>
                    </div>
                    <span className="text-xs font-mono-tabular font-bold text-[var(--ks-accent)]">
                      {pct}%
                    </span>
                  </div>

                  <div className="h-2 rounded-full bg-[var(--ks-bg-subtle)] overflow-hidden">
                    <div
                      className="h-full bg-[var(--ks-accent)] transition-all duration-300"
                      style={{ width: `${pct}%` }}
                    />
                  </div>

                  {status?.errorMessage && (
                    <div className="rounded-xl border border-[var(--ks-warning)]/40 bg-[var(--ks-warning-soft)] px-3 py-2 text-xs text-[var(--ks-warning)] font-medium">
                      {status.errorMessage}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    {donePages < total && (
                      <>
                        {isRunning && !isPaused ? (
                          <button
                            type="button"
                            onClick={() => pauseOcr(book.id)}
                            className="min-h-[44px] px-3.5 rounded-xl border border-[var(--ks-border)] text-xs font-semibold flex items-center gap-1.5"
                          >
                            <Pause className="w-3.5 h-3.5" />
                            {t(uiLang, "ocrPause")}
                          </button>
                        ) : isPaused ? (
                          <button
                            type="button"
                            onClick={() => resumeOcr(book.id)}
                            className="min-h-[44px] px-3.5 rounded-xl bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] text-xs font-semibold flex items-center gap-1.5"
                          >
                            <Play className="w-3.5 h-3.5 fill-current" />
                            {t(uiLang, "ocrResume")}
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              triggerHaptic("medium");
                              ocrAllPagesNow(book.id);
                            }}
                            className="min-h-[44px] px-3.5 rounded-xl bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] text-xs font-semibold flex items-center gap-1.5"
                          >
                            <ScanText className="w-3.5 h-3.5" />
                            {t(uiLang, "ocrAllPagesNow")}
                          </button>
                        )}

                        {isRunning && (
                          <button
                            type="button"
                            onClick={() => cancelOcr(book.id)}
                            className="min-h-[44px] px-3 rounded-xl border border-[var(--ks-border)] text-xs font-semibold flex items-center gap-1.5 text-[var(--ks-danger)]"
                          >
                            <Square className="w-3.5 h-3.5" />
                            {t(uiLang, "ocrCancel")}
                          </button>
                        )}
                      </>
                    )}

                    {donePages > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          const firstReady =
                            scannedPages.find((p) => p.ocrStatus === "done") ||
                            scannedPages[0];
                          if (firstReady) {
                            setReviewTarget({
                              bookId: book.id,
                              pageNumber: firstReady.pageNumber,
                            });
                          }
                        }}
                        className="min-h-[48px] px-3.5 rounded-xl border border-[var(--ks-border-strong)] text-xs font-semibold flex items-center gap-1.5 text-[var(--ks-accent)]"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        <span>{t(uiLang, "ocrReviewOpenBtn")}</span>
                      </button>
                    )}

                    {donePages > 0 && (
                      <button
                        type="button"
                        onClick={async () => {
                          const cleared = await clearBookOcrCache(book.id);
                          showToast(
                            t(uiLang, "ocrCacheClearedCount", {
                              count: cleared,
                            }),
                            "info"
                          );
                        }}
                        className="min-h-[44px] px-3 rounded-xl border border-[var(--ks-border)] text-xs font-semibold flex items-center gap-1.5 text-[var(--ks-text-secondary)] ms-auto"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        {t(uiLang, "clearOcrCache")}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Add-on E: OCR Diagnostics Inspector */}
        <section className="ks-card p-4 space-y-3">
          <div className="flex items-center gap-2 text-sm font-bold">
            <Activity className="w-4 h-4 text-[var(--ks-accent)]" />
            <span>{t(uiLang, "ocrDiagnosticsHeading")}</span>
          </div>

          {booksWithDiagnostics.length === 0 || !activeDiagPage?.ocrDiagnostics ? (
            <p className="text-xs text-[var(--ks-text-muted)]">
              {t(uiLang, "ocrDebugNoData")}
            </p>
          ) : (
            <div className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <select
                  aria-label={t(uiLang, "ocrDiagnosticsSelectBook")}
                  value={activeDiagBook?.id || ""}
                  onChange={(e) => {
                    const nextBook = booksWithDiagnostics.find(
                      (b) => b.id === e.target.value
                    );
                    setSelectedDiagBookId(e.target.value);
                    const firstP = nextBook?.pages.find((p) => p.ocrDiagnostics);
                    if (firstP) setSelectedDiagPageNum(firstP.pageNumber);
                  }}
                  className="min-h-[42px] px-3 rounded-xl border border-[var(--ks-border)] bg-[var(--ks-bg)] text-xs font-medium"
                >
                  {booksWithDiagnostics.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.title}
                    </option>
                  ))}
                </select>

                <select
                  aria-label="Page"
                  value={activeDiagPage.pageNumber}
                  onChange={(e) => setSelectedDiagPageNum(Number(e.target.value))}
                  className="min-h-[42px] px-3 rounded-xl border border-[var(--ks-border)] bg-[var(--ks-bg)] text-xs font-mono-tabular"
                >
                  {activeDiagPages.map((p) => (
                    <option key={p.pageNumber} value={p.pageNumber}>
                      p. {p.pageNumber} ({p.ocrStatus})
                    </option>
                  ))}
                </select>
              </div>

              {(() => {
                const diag = activeDiagPage.ocrDiagnostics!;
                return (
                  <div className="rounded-xl border border-[var(--ks-border)] bg-[var(--ks-bg-subtle)] p-3 space-y-2 text-xs">
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <span className="text-[var(--ks-text-muted)]">
                          {t(uiLang, "ocrDebugScript")}:{" "}
                        </span>
                        <span className="font-mono-tabular font-semibold">
                          {diag.detectedImageScript}
                        </span>
                      </div>
                      <div>
                        <span className="text-[var(--ks-text-muted)]">
                          {t(uiLang, "ocrDebugEngine")}:{" "}
                        </span>
                        <span className="font-mono-tabular font-semibold">
                          {diag.chosenEngine}
                        </span>
                      </div>
                      <div>
                        <span className="text-[var(--ks-text-muted)]">
                          {t(uiLang, "ocrDebugModel")}:{" "}
                        </span>
                        <span className="font-mono-tabular font-semibold">
                          {diag.chosenModel}
                        </span>
                      </div>
                      <div>
                        <span className="text-[var(--ks-text-muted)]">
                          {t(uiLang, "ocrDebugScore")}:{" "}
                        </span>
                        <span className="font-mono-tabular font-semibold">
                          {diag.qualityScore} / 100
                        </span>
                      </div>
                      <div>
                        <span className="text-[var(--ks-text-muted)]">
                          {t(uiLang, "ocrDebugDictMatch")}:{" "}
                        </span>
                        <span className="font-mono-tabular font-semibold">
                          {Math.round(diag.dictionaryMatchRatio * 100)}%
                        </span>
                      </div>
                      <div>
                        <span className="text-[var(--ks-text-muted)]">
                          {t(uiLang, "ocrDebugConfidence")}:{" "}
                        </span>
                        <span className="font-mono-tabular font-semibold">
                          {Math.round(diag.meanConfidence <= 1 ? diag.meanConfidence * 100 : diag.meanConfidence)}%
                        </span>
                      </div>
                      <div>
                        <span className="text-[var(--ks-text-muted)]">
                          {t(uiLang, "ocrDebugLanguage")}:{" "}
                        </span>
                        <span className="font-mono-tabular font-semibold">
                          {diag.chosenLanguage || "auto"}
                        </span>
                      </div>
                      <div>
                        <span className="text-[var(--ks-text-muted)]">
                          {t(uiLang, "ocrDebugElapsed")}:{" "}
                        </span>
                        <span className="font-mono-tabular font-semibold">
                          {diag.elapsedMs ? `${diag.elapsedMs} ms` : "—"}
                          {diag.pageWidthPx && diag.pageHeightPx
                            ? ` (${diag.pageWidthPx}×${diag.pageHeightPx})`
                            : ""}
                        </span>
                      </div>
                      <div>
                        <span className="text-[var(--ks-text-muted)]">
                          {t(uiLang, "ocrDebugCoverage")}:{" "}
                        </span>
                        <span className="font-mono-tabular font-semibold">
                          {diag.coverageRatio !== undefined
                            ? `${Math.round(diag.coverageRatio * 100)}% (${diag.recognizedLines ?? 0}/${diag.expectedLineBands ?? 0})`
                            : "—"}
                          {diag.possiblyIncomplete ? " · incomplete" : ""}
                        </span>
                      </div>
                      <div>
                        <span className="text-[var(--ks-text-muted)]">
                          {t(uiLang, "ocrDebugSettings")}:{" "}
                        </span>
                        <span className="font-mono-tabular font-semibold">
                          PSM {diag.psm || "auto"} · {diag.enhanceMode || "natural"}
                          {diag.workerSlots ? ` · ${diag.workerSlots}w` : ""}
                        </span>
                      </div>
                      {(diag.layoutMode ||
                        diag.footnoteDetected ||
                        (diag.arabicRegionCount ?? 0) > 0 ||
                        (diag.postCorrectionsApplied ?? 0) > 0) && (
                        <div className="col-span-2">
                          <span className="text-[var(--ks-text-muted)]">
                            {t(uiLang, "ocrDebugLayout")}:{" "}
                          </span>
                          <span className="font-mono-tabular font-semibold">
                            {diag.layoutMode === "two_column"
                              ? t(uiLang, "ocrLayoutTwoColumn")
                              : diag.layoutMode === "mixed_script_regions"
                                ? t(uiLang, "ocrLayoutMixedRegions")
                                : t(uiLang, "ocrLayoutSingleColumn")}
                            {diag.arabicRegionCount
                              ? ` · ${diag.arabicRegionCount} Arabic`
                              : ""}
                            {diag.footnoteDetected ? " · Footnote" : ""}
                            {diag.postCorrectionsApplied
                              ? ` · ${diag.postCorrectionsApplied} fixes`
                              : ""}
                          </span>
                        </div>
                      )}
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-1 border-t border-[var(--ks-border)]">
                      <span className="text-[11px] text-[var(--ks-text-secondary)]">
                        {(diag.maskedBands || []).length > 0
                          ? `${t(uiLang, "ocrDebugWatermarksMasked")}: ${(diag.maskedBands || [])
                              .map(
                                (b) =>
                                  `${b.role} (${b.topPct.toFixed(1)}%+${b.heightPct.toFixed(1)}%, ${b.reason})`
                              )
                              .join(", ")}`
                          : `${t(uiLang, "ocrDebugWatermarksMasked")}: 0`}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          updateSettings({
                            showMaskDebugOverlay: !settings.showMaskDebugOverlay,
                          })
                        }
                        className={`min-h-[32px] px-2.5 rounded-lg border text-[11px] font-semibold shrink-0 ${
                          settings.showMaskDebugOverlay
                            ? "bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] border-[var(--ks-accent)]"
                            : "border-[var(--ks-border-strong)] bg-[var(--ks-bg-elevated)]"
                        }`}
                      >
                        {t(uiLang, "ocrDebugOverlayToggle")}:{" "}
                        {settings.showMaskDebugOverlay ? "ON" : "OFF"}
                      </button>
                    </div>

                    {diag.failureReason && (
                      <div className="text-[11px] font-medium text-[var(--ks-warning)]">
                        {t(uiLang, "ocrDiagnosticsFailure")}: {diag.failureReason}
                      </div>
                    )}

                    {(diag.droppedOrFlaggedItems || []).length > 0 && (
                      <div className="pt-2 border-t border-[var(--ks-border)] space-y-1">
                        <div className="text-[11px] font-bold text-[var(--ks-text-muted)]">
                          {t(uiLang, "ocrDebugDropped")} ({(diag.droppedOrFlaggedItems || []).length})
                        </div>
                        <div className="max-h-24 overflow-y-auto space-y-1">
                          {(diag.droppedOrFlaggedItems || []).map((item, idx) => (
                            <div
                              key={idx}
                              className="text-[11px] flex items-center justify-between gap-2"
                            >
                              <span dir="auto" className="truncate">
                                [{item.stage}] {item.text}
                              </span>
                              <span className="shrink-0 font-mono-tabular text-[var(--ks-text-muted)]">
                                {item.retained ? "kept" : "dropped"} · {item.reason}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {(diag.rawOcrText !== undefined ||
                      diag.finalText !== undefined) && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-2 border-t border-[var(--ks-border)]">
                        <div className="space-y-1">
                          <div className="text-[11px] font-bold text-[var(--ks-text-muted)]">
                            {t(uiLang, "ocrDebugRawText")}
                          </div>
                          <pre
                            dir="auto"
                            className="max-h-28 overflow-y-auto rounded-lg border border-[var(--ks-border)] bg-[var(--ks-bg)] p-2 text-[11px] whitespace-pre-wrap break-words font-sans"
                          >
                            {diag.rawOcrText || "—"}
                          </pre>
                        </div>
                        <div className="space-y-1">
                          <div className="text-[11px] font-bold text-[var(--ks-text-muted)]">
                            {t(uiLang, "ocrDebugFinalText")}
                          </div>
                          <pre
                            dir="auto"
                            className="max-h-28 overflow-y-auto rounded-lg border border-[var(--ks-border)] bg-[var(--ks-bg)] p-2 text-[11px] whitespace-pre-wrap break-words font-sans"
                          >
                            {diag.finalText || activeDiagPage.text || "—"}
                          </pre>
                        </div>
                      </div>
                    )}

                    {(diag.attemptHistory || []).length > 0 && (
                      <div className="pt-2 border-t border-[var(--ks-border)] space-y-1">
                        <div className="text-[11px] font-bold text-[var(--ks-text-muted)]">
                          {t(uiLang, "ocrDebugAttempts", {
                            count: (diag.attemptHistory || []).length,
                          })}
                        </div>
                        {(diag.attemptHistory || []).map((att, idx) => (
                          <div
                            key={idx}
                            className="text-[11px] font-mono-tabular text-[var(--ks-text-secondary)] flex items-center justify-between gap-2"
                          >
                            <span className="truncate">
                              #{idx + 1} {att.engine} ({att.language})
                            </span>
                            <span className="shrink-0">
                              score {att.qualityScore} · conf{" "}
                              {Math.round(att.meanConfidence <= 1 ? att.meanConfidence * 100 : att.meanConfidence)}%
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })()}
            </div>
          )}
        </section>

        {/* Import, Render & OCR Failure Logs */}
        <section className="ks-card p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="text-sm font-bold">
              {t(uiLang, "importErrorLogTitle")}
            </div>
            {importErrorLogs.length > 0 && (
              <button
                type="button"
                onClick={() => clearImportErrorLogsAction()}
                className="min-h-[34px] px-2.5 rounded-lg border border-[var(--ks-border)] text-xs font-semibold text-[var(--ks-text-secondary)]"
              >
                {t(uiLang, "clearLogsBtn")}
              </button>
            )}
          </div>
          {importErrorLogs.length === 0 ? (
            <p className="text-xs text-[var(--ks-text-muted)]">
              {t(uiLang, "importErrorLogEmpty")}
            </p>
          ) : (
            <div className="space-y-2 max-h-60 overflow-y-auto">
              {importErrorLogs.map((entry) => (
                <div
                  key={entry.id}
                  className="rounded-xl border border-[var(--ks-border)] bg-[var(--ks-bg-subtle)] p-2.5 text-xs space-y-0.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold truncate">{entry.title}</span>
                    <span className="text-[10px] font-mono-tabular text-[var(--ks-text-muted)] shrink-0">
                      {entry.step} · {new Date(entry.timestamp).toLocaleTimeString()}
                    </span>
                  </div>
                  <div className="text-[11px] text-[var(--ks-danger)] break-words">
                    {entry.message}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Add-on E: Interactive On-Device OCR Self-Test (CER / WER) */}
        <section className="ks-card p-4 space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1">
              <div className="text-sm font-bold flex items-center gap-2">
                <FlaskConical className="w-4 h-4 text-[var(--ks-accent)]" />
                <span>{t(uiLang, "ocrSelfTestTitle")}</span>
              </div>
              <p className="text-xs text-[var(--ks-text-secondary)] leading-relaxed">
                {t(uiLang, "ocrSelfTestDesc")}
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={selfTestRunning}
            onClick={() => void handleRunSelfTest()}
            className="min-h-[46px] px-4 rounded-xl bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] text-xs font-semibold inline-flex items-center gap-2 disabled:opacity-55"
          >
            {selfTestRunning ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <FlaskConical className="w-4 h-4" />
            )}
            <span>
              {selfTestRunning
                ? t(uiLang, "ocrSelfTestRunning")
                : t(uiLang, "ocrSelfTestRunBtn")}
            </span>
          </button>

          {selfTestResults && avgSelfTestCer !== null && avgSelfTestWer !== null && (
            <div className="space-y-2.5 pt-1">
              <div className="rounded-xl border border-[var(--ks-accent)]/35 bg-[var(--ks-accent-soft)] px-3 py-2 text-xs font-mono-tabular font-bold text-[var(--ks-accent)]">
                {t(uiLang, "ocrSelfTestSummary", {
                  cer: avgSelfTestCer,
                  wer: avgSelfTestWer,
                  wm: selfTestResults.some((r) => r.watermarkMasked)
                    ? "OK"
                    : "Check",
                })}
              </div>

              <div className="space-y-2">
                {selfTestResults.map((res) => (
                  <div
                    key={res.name}
                    className="rounded-xl border border-[var(--ks-border)] bg-[var(--ks-bg-subtle)] p-3 space-y-1 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold flex items-center gap-1.5">
                        {res.passed ? (
                          <CheckCircle2 className="w-4 h-4 text-[var(--ks-success)]" />
                        ) : (
                          <XCircle className="w-4 h-4 text-[var(--ks-danger)]" />
                        )}
                        {res.name}
                      </span>
                      <span className="font-mono-tabular text-[11px] text-[var(--ks-text-secondary)]">
                        CER {res.cerPct}% · WER {res.werPct}%
                      </span>
                    </div>
                    <div className="text-[11px] text-[var(--ks-text-muted)] font-mono-tabular">
                      script={res.detectedScript} · engine={res.chosenEngine}
                      {res.watermarkMasked !== undefined
                        ? ` · watermarkMasked=${String(res.watermarkMasked)}`
                        : ""}
                    </div>
                    <div
                      dir="auto"
                      className="text-xs text-[var(--ks-text)] truncate"
                    >
                      {res.recognized || "(empty)"}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
      </div>

      {reviewTarget && (() => {
        const rb = books.find((b) => b.id === reviewTarget.bookId);
        const rp = rb?.pages.find((p) => p.pageNumber === reviewTarget.pageNumber);
        if (!rb || !rp) return null;
        return (
          <OcrReviewModal
            isOpen={true}
            bookId={rb.id}
            bookTitle={rb.title}
            pageNumber={rp.pageNumber}
            initialText={rp.text || ""}
            diagnostics={rp.ocrDiagnostics}
            isRtlScript={
              rb.primaryLanguage === "ur" ||
              rb.primaryLanguage === "ar" ||
              /[\u0600-\u06FF]/.test(rp.text || "")
            }
            uiLanguage={uiLang}
            onSave={async (reviewedText) => {
              await updatePageText(rb.id, rp.pageNumber, reviewedText);
              setReviewTarget(null);
              showToast(t(uiLang, "readerPageTextSaved"), "success");
            }}
            onClose={() => setReviewTarget(null)}
          />
        );
      })()}
    </div>
  );
};

