import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  BarChart3,
  ChevronDown,
  ChevronRight,
  Download,
  HardDrive,
  HelpCircle,
  Link2,
  ScanText,
  ShieldCheck,
  StickyNote,
  Trash2,
  Upload,
  Volume2,
} from "lucide-react";
import type {
  ActiveHighlightTheme,
  ThemeMode,
  UiLanguage,
} from "../types/book";
import { useAppStore } from "../store/useAppStore";
import {
  exportLibraryBackupZip,
  getPerBookStorageBreakdown,
  getStorageUsageEstimate,
  importLibraryBackupZip,
  type BookStorageInfo,
} from "../lib/storage";
import { getAppCacheStats } from "../lib/folderStorage";
import { BottomSheet } from "../components/BottomSheet";
import { formatBytes, triggerHaptic } from "../lib/rtl";
import {
  getAppVersionName,
  refreshRuntimeAppInfo,
  subscribeRuntimeAppInfo,
} from "../lib/appVersion";
import { isNativeCapacitorApp } from "../lib/apiClient";
import { t } from "../i18n";

const OSS_LICENSES = [
  { name: "react / react-dom", version: "19.0.1", license: "MIT" },
  { name: "@capacitor/core & android", version: "8.6.2", license: "MIT" },
  { name: "pdfjs-dist", version: "6.5.438", license: "Apache-2.0" },
  { name: "pdf-lib", version: "1.17.1", license: "MIT" },
  { name: "tesseract.js", version: "7.0.0", license: "Apache-2.0" },
  { name: "mammoth", version: "1.13.0", license: "BSD-2-Clause" },
  { name: "docx", version: "9.20.0", license: "MIT" },
  { name: "SheetJS (xlsx)", version: "0.20.3", license: "Apache-2.0" },
  { name: "pptxgenjs", version: "3.12.0", license: "MIT" },
  { name: "docx-preview", version: "0.4.1", license: "Apache-2.0" },
  { name: "jszip", version: "3.10.2", license: "MIT / GPLv3" },
  { name: "zustand", version: "5.1.0", license: "MIT" },
  { name: "lucide-react", version: "0.546.0", license: "ISC" },
  { name: "@fontsource/inter", version: "5.3.0", license: "OFL-1.1" },
  { name: "Noto Nastaliq Urdu / Naskh Arabic", version: "Bundled", license: "OFL-1.1" },
];

export const SettingsScreen: React.FC = () => {
  const books = useAppStore((s) => s.books);
  const settings = useAppStore((s) => s.settings);
  const uiLang = settings.uiLanguage;

  const updateSettings = useAppStore((s) => s.updateSettings);
  const setActiveTab = useAppStore((s) => s.setActiveTab);
  const pushSubScreen = useAppStore((s) => s.pushSubScreen);
  const clearAllOcrCache = useAppStore((s) => s.clearAllOcrCache);
  const reloadBooks = useAppStore((s) => s.reloadBooks);
  const eraseAllData = useAppStore((s) => s.eraseAllData);
  const setLegalRoute = useAppStore((s) => s.setLegalRoute);
  const showToast = useAppStore((s) => s.showToast);
  const clearAppCacheAction = useAppStore((s) => s.clearAppCacheAction);

  const importRef = useRef<HTMLInputElement | null>(null);
  const [totalStorageBytes, setTotalStorageBytes] = useState(0);
  const [perBookStorage, setPerBookStorage] = useState<BookStorageInfo[]>([]);
  const [cacheStats, setCacheStats] = useState<{
    cachePath: string;
    cacheBytes: number;
    fileCount: number;
  }>({ cachePath: "", cacheBytes: 0, fileCount: 0 });
  const [storageOpen, setStorageOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [licensesOpen, setLicensesOpen] = useState(false);
  const [faqOpen, setFaqOpen] = useState<number | null>(null);
  const [eraseSheetOpen, setEraseSheetOpen] = useState(false);
  const [busyBackup, setBusyBackup] = useState(false);
  const [appVersion, setAppVersion] = useState(() => getAppVersionName());

  useEffect(() => {
    const unsub = subscribeRuntimeAppInfo((info) => setAppVersion(info.versionName));
    void refreshRuntimeAppInfo().then((info) => setAppVersion(info.versionName));
    return unsub;
  }, []);

  const refreshStorageStats = useCallback(() => {
    void getStorageUsageEstimate().then((s) => setTotalStorageBytes(s.usedBytes));
    void getPerBookStorageBreakdown(books).then(setPerBookStorage);
    void getAppCacheStats().then(setCacheStats);
  }, [books]);

  useEffect(() => {
    refreshStorageStats();
  }, [refreshStorageStats]);

  const handleExportZip = async () => {
    setBusyBackup(true);
    try {
      await exportLibraryBackupZip(true);
      showToast(t(uiLang, "backupExported"), "success");
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Export failed",
        "error"
      );
    } finally {
      setBusyBackup(false);
    }
  };

  const handleImportZip = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setBusyBackup(true);
    try {
      const res = await importLibraryBackupZip(file);
      await reloadBooks();
      showToast(
        t(uiLang, "backupImported", { count: res.importedBooks }),
        "success"
      );
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Invalid backup archive",
        "error"
      );
    } finally {
      setBusyBackup(false);
    }
  };

  const themeOptions: Array<{
    val: ThemeMode;
    key: "themeSystem" | "themeLight" | "themeDark" | "themeSepia" | "themeAmoled";
  }> = [
    { val: "system", key: "themeSystem" },
    { val: "light", key: "themeLight" },
    { val: "dark", key: "themeDark" },
    { val: "sepia", key: "themeSepia" },
    { val: "amoled", key: "themeAmoled" },
  ];

  const highlightOptions: Array<{
    val: ActiveHighlightTheme;
    key: "colorGold" | "colorTeal" | "colorAmber" | "colorSage";
    dot: string;
  }> = [
    { val: "gold", key: "colorGold", dot: "bg-amber-400" },
    { val: "teal", key: "colorTeal", dot: "bg-teal-600" },
    { val: "amber", key: "colorAmber", dot: "bg-orange-500" },
    { val: "sage", key: "colorSage", dot: "bg-lime-500" },
  ];

  return (
    <div className="min-h-dvh pb-44 min-[900px]:pb-24">
      <header className="sticky top-0 z-20 ks-chrome border-b border-[var(--ks-border)] pt-safe">
        <div className="max-w-2xl mx-auto px-3 h-14 flex items-center gap-1">
          <button
            type="button"
            onClick={() => {
              triggerHaptic("selection");
              setActiveTab("library");
            }}
            aria-label={t(uiLang, "back")}
            className="touch-target flex items-center justify-center rounded-xl text-[var(--ks-text)] hover:bg-[var(--ks-bg-subtle)] transition-colors shrink-0"
          >
            <ArrowLeft className="w-5 h-5 rtl-flip" />
          </button>
          <h1 className="text-base sm:text-lg font-bold tracking-tight truncate">
            {t(uiLang, "settingsTitle")}
          </h1>
        </div>
      </header>

      <div className="max-w-2xl mx-auto px-4 pt-4 space-y-6">

        {/* 1. Reading (Appearance + Reading Preferences + Shortcuts) */}
        <section className="space-y-2">
          <h2 className="text-xs font-bold uppercase tracking-wide text-[var(--ks-text-muted)] px-1">
            {t(uiLang, "settingsGroupReading")}
          </h2>
          <div className="ks-card p-4 space-y-4">
            {/* UI Language */}
            <div className="space-y-2">
              <label className="text-xs font-semibold block">
                {t(uiLang, "uiLanguageLabel")}
              </label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    triggerHaptic("selection");
                    updateSettings({ uiLanguage: "en" as UiLanguage });
                  }}
                  className={`min-h-[48px] px-3 rounded-xl border text-sm font-semibold transition-colors ${
                    uiLang === "en"
                      ? "bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] border-[var(--ks-accent)]"
                      : "border-[var(--ks-border)] text-[var(--ks-text)]"
                  }`}
                >
                  English (LTR)
                </button>
                <button
                  type="button"
                  onClick={() => {
                    triggerHaptic("selection");
                    updateSettings({ uiLanguage: "ur" as UiLanguage });
                  }}
                  className={`min-h-[48px] px-3 rounded-xl border text-sm font-semibold transition-colors ${
                    uiLang === "ur"
                      ? "bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] border-[var(--ks-accent)]"
                      : "border-[var(--ks-border)] text-[var(--ks-text)]"
                  }`}
                >
                  اردو (RTL)
                </button>
              </div>
              <p className="text-[11px] text-[var(--ks-text-muted)] leading-snug">
                {t(uiLang, "upcomingLangNotice")}
              </p>
            </div>

            {/* Theme */}
            <div className="space-y-2">
              <label className="text-xs font-semibold block">
                {t(uiLang, "themeLabel")}
              </label>
              <div className="flex flex-wrap gap-2">
                {themeOptions.map((opt) => {
                  const active = settings.theme === opt.val;
                  return (
                    <button
                      key={opt.val}
                      type="button"
                      onClick={() => {
                        triggerHaptic("selection");
                        updateSettings({ theme: opt.val });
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
            </div>

            {/* Font Scaling up to 200% */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold">{t(uiLang, "fontSize")}</span>
                <span className="font-mono-tabular font-semibold text-[var(--ks-accent)]">
                  {settings.fontScalePct}%
                </span>
              </div>
              <input
                type="range"
                min={80}
                max={200}
                step={10}
                value={settings.fontScalePct}
                onChange={(e) =>
                  updateSettings({ fontScalePct: Number(e.target.value) })
                }
                aria-label={t(uiLang, "fontSize")}
                className="w-full accent-[var(--ks-accent)]"
              />
            </div>

          </div>

          <div className="ks-card p-4 space-y-4">

            <div className="space-y-2">
              <label className="text-xs font-semibold block">
                {t(uiLang, "highlightColor")}
              </label>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {highlightOptions.map((opt) => {
                  const active = settings.highlightColor === opt.val;
                  return (
                    <button
                      key={opt.val}
                      type="button"
                      onClick={() => updateSettings({ highlightColor: opt.val })}
                      className={`min-h-[44px] px-2.5 rounded-xl border text-xs font-medium flex items-center gap-2 ${
                        active
                          ? "border-[var(--ks-accent)] bg-[var(--ks-accent-soft)] font-semibold"
                          : "border-[var(--ks-border)]"
                      }`}
                    >
                      <span className={`w-3.5 h-3.5 rounded-full ${opt.dot}`} />
                      <span>{t(uiLang, opt.key)}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <label className="min-h-[48px] flex items-center justify-between gap-3 cursor-pointer">
              <span className="text-sm font-medium">
                {t(uiLang, "playerAutoContinue")}
              </span>
              <input
                type="checkbox"
                checked={settings.autoContinueNextPage}
                onChange={(e) =>
                  updateSettings({ autoContinueNextPage: e.target.checked })
                }
                className="w-5 h-5 accent-[var(--ks-accent)]"
              />
            </label>

            <label className="min-h-[48px] flex items-center justify-between gap-3 cursor-pointer">
              <span className="text-sm font-medium">
                {t(uiLang, "keepScreenAwake")}
              </span>
              <input
                type="checkbox"
                checked={Boolean(settings.keepScreenAwake)}
                onChange={(e) =>
                  updateSettings({ keepScreenAwake: e.target.checked })
                }
                className="w-5 h-5 accent-[var(--ks-accent)]"
              />
            </label>

            <label className="min-h-[48px] flex items-center justify-between gap-3 cursor-pointer">
              <span className="text-sm font-medium">
                {t(uiLang, "autoOcr")}
              </span>
              <input
                type="checkbox"
                checked={settings.autoOcr}
                onChange={(e) => updateSettings({ autoOcr: e.target.checked })}
                className="w-5 h-5 accent-[var(--ks-accent)]"
              />
            </label>
          </div>

          <div className="ks-card divide-y divide-[var(--ks-border)] overflow-hidden">
            <button
              type="button"
              onClick={() => pushSubScreen({ type: "stats" })}
              className="w-full min-h-[56px] px-4 flex items-center justify-between gap-3 text-start hover:bg-[var(--ks-bg-subtle)]"
            >
              <span className="flex items-center gap-3 text-sm font-medium">
                <BarChart3 className="w-5 h-5 text-[var(--ks-accent)]" />
                {t(uiLang, "statsTitle")}
              </span>
              <ChevronRight className="w-4 h-4 text-[var(--ks-text-muted)] rtl-flip" />
            </button>

            <button
              type="button"
              onClick={() => pushSubScreen({ type: "ocrManager" })}
              className="w-full min-h-[56px] px-4 flex items-center justify-between gap-3 text-start hover:bg-[var(--ks-bg-subtle)]"
            >
              <span className="flex items-center gap-3 text-sm font-medium">
                <ScanText className="w-5 h-5 text-[var(--ks-accent)]" />
                {t(uiLang, "manageOcrLink")}
              </span>
              <ChevronRight className="w-4 h-4 text-[var(--ks-text-muted)] rtl-flip" />
            </button>

            <button
              type="button"
              onClick={() => pushSubScreen({ type: "annotations" })}
              className="w-full min-h-[56px] px-4 flex items-center justify-between gap-3 text-start hover:bg-[var(--ks-bg-subtle)]"
            >
              <span className="flex items-center gap-3 text-sm font-medium">
                <StickyNote className="w-5 h-5 text-[var(--ks-accent)]" />
                {t(uiLang, "manageAnnotationsLink")}
              </span>
              <ChevronRight className="w-4 h-4 text-[var(--ks-text-muted)] rtl-flip" />
            </button>
          </div>
        </section>

        {/* 2. Voice */}
        <section className="space-y-2">
          <h2 className="text-xs font-bold uppercase tracking-wide text-[var(--ks-text-muted)] px-1">
            {t(uiLang, "settingsGroupVoice")}
          </h2>
          <div className="ks-card p-4 space-y-4">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold">{t(uiLang, "playerSpeed")}</span>
                <span className="font-mono-tabular font-semibold text-[var(--ks-accent)]">
                  {settings.playbackRate.toFixed(2)}x
                </span>
              </div>
              <input
                type="range"
                min={0.5}
                max={3.0}
                step={0.05}
                value={settings.playbackRate}
                onChange={(e) =>
                  updateSettings({ playbackRate: Number(e.target.value) })
                }
                aria-label={t(uiLang, "playerSpeed")}
                className="w-full accent-[var(--ks-accent)]"
              />
            </div>

            <button
              type="button"
              onClick={() => pushSubScreen({ type: "voices" })}
              className="w-full min-h-[52px] px-3 rounded-xl border border-[var(--ks-border)] flex items-center justify-between gap-3 text-start hover:bg-[var(--ks-bg-subtle)]"
            >
              <span className="flex items-center gap-2.5 text-sm font-medium">
                <Volume2 className="w-5 h-5 text-[var(--ks-accent)]" />
                {t(uiLang, "manageVoicesLink")}
              </span>
              <ChevronRight className="w-4 h-4 text-[var(--ks-text-muted)] rtl-flip" />
            </button>

            <div className="rounded-xl border border-[var(--ks-border)] bg-[var(--ks-bg-subtle)] px-3.5 py-2.5 text-xs text-[var(--ks-text-secondary)]">
              <span className="font-semibold text-[var(--ks-text)]">
                {t(uiLang, "langUrdu")}:{" "}
              </span>
              {t(uiLang, "comingSoon")} — {t(uiLang, "urduVoiceComingSoonBody")}
            </div>
          </div>
        </section>

        {/* 3. Storage & Backup */}
        <section className="space-y-2">
          <h2 className="text-xs font-bold uppercase tracking-wide text-[var(--ks-text-muted)] px-1">
            {t(uiLang, "settingsGroupStorage")}
          </h2>
          <div className="ks-card p-4 space-y-3">
            <button
              type="button"
              onClick={() => {
                triggerHaptic("selection");
                const okCount = books.filter(
                  (b) => !b.isSample && b.sourceUriAccess !== "missing"
                ).length;
                const missingCount = books.filter(
                  (b) => !b.isSample && b.sourceUriAccess === "missing"
                ).length;
                showToast(
                  t(uiLang, "checkFileLinksSummary", {
                    ok: okCount,
                    missing: missingCount,
                  }),
                  missingCount > 0 ? "error" : "success"
                );
              }}
              className="w-full min-h-[48px] px-3 rounded-xl border border-[var(--ks-border)] text-xs font-semibold flex items-center justify-center gap-2 hover:bg-[var(--ks-bg-subtle)]"
            >
              <Link2 className="w-4 h-4 text-[var(--ks-accent)]" />
              <span>{t(uiLang, "checkFileLinksBtn")}</span>
            </button>
            <button
              type="button"
              onClick={() => setStorageOpen((o) => !o)}
              className="w-full min-h-[48px] flex items-center justify-between gap-2 text-start"
            >
              <span className="flex items-center gap-2.5 text-sm font-semibold">
                <HardDrive className="w-4 h-4 text-[var(--ks-accent)]" />
                {t(uiLang, "storageUsed")}: {formatBytes(totalStorageBytes)}
              </span>
              <ChevronDown
                className={`w-4 h-4 transition-transform ${
                  storageOpen ? "rotate-180" : ""
                }`}
              />
            </button>

            {storageOpen && (
              <div className="space-y-2 pt-1 border-t border-[var(--ks-border)]">
                {perBookStorage.map((b) => (
                  <div
                    key={b.bookId}
                    className="flex items-center justify-between gap-2 text-xs text-[var(--ks-text-secondary)]"
                  >
                    <span className="truncate">{b.title}</span>
                    <span className="font-mono-tabular shrink-0">
                      {formatBytes(b.estimatedBytes)}
                    </span>
                  </div>
                ))}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
              <button
                type="button"
                disabled={busyBackup}
                onClick={() => void handleExportZip()}
                className="min-h-[48px] px-3 rounded-xl border border-[var(--ks-border)] text-xs font-semibold flex items-center justify-center gap-2"
              >
                <Download className="w-4 h-4 text-[var(--ks-accent)]" />
                {t(uiLang, "exportBackup")}
              </button>

              <button
                type="button"
                disabled={busyBackup}
                onClick={() => importRef.current?.click()}
                className="min-h-[48px] px-3 rounded-xl border border-[var(--ks-border)] text-xs font-semibold flex items-center justify-center gap-2"
              >
                <Upload className="w-4 h-4 text-[var(--ks-accent)]" />
                {t(uiLang, "importBackup")}
              </button>
            </div>
            <input
              ref={importRef}
              type="file"
              accept=".zip,application/zip"
              className="hidden"
              onChange={(e) => void handleImportZip(e)}
            />

            <button
              type="button"
              onClick={() => setEraseSheetOpen(true)}
              className="w-full min-h-[48px] rounded-xl border border-[var(--ks-danger)]/35 text-[var(--ks-danger)] text-xs font-semibold flex items-center justify-center gap-2"
            >
              <Trash2 className="w-4 h-4" />
              {t(uiLang, "eraseAllData")}
            </button>
          </div>
        </section>

        {/* 5. Advanced (Collapsed by Default) */}
        <section className="ks-card overflow-hidden">
          <button
            type="button"
            onClick={() => setAdvancedOpen((o) => !o)}
            className="w-full min-h-[58px] px-4 flex items-center justify-between gap-3 text-start hover:bg-[var(--ks-bg-subtle)]"
          >
            <div className="min-w-0">
              <div className="text-sm font-semibold">
                {t(uiLang, "settingsAdvanced")}
              </div>
              <div className="text-[11px] text-[var(--ks-text-muted)] truncate">
                {t(uiLang, "settingsAdvancedHint")}
              </div>
            </div>
            <ChevronDown
              className={`w-4 h-4 shrink-0 text-[var(--ks-text-muted)] transition-transform ${
                advancedOpen ? "rotate-180" : ""
              }`}
            />
          </button>

          {advancedOpen && (
            <div className="px-4 pb-4 pt-2 border-t border-[var(--ks-border)] space-y-4">
              <label className="min-h-[44px] flex items-center justify-between gap-3 cursor-pointer">
                <span className="text-sm font-medium">
                  {t(uiLang, "volumeTurnPage")}
                </span>
                <input
                  type="checkbox"
                  checked={settings.volumeButtonPageTurn}
                  onChange={(e) =>
                    updateSettings({ volumeButtonPageTurn: e.target.checked })
                  }
                  className="w-5 h-5 accent-[var(--ks-accent)]"
                />
              </label>

              <label className="min-h-[44px] flex items-center justify-between gap-3 cursor-pointer">
                <span className="text-sm font-medium">
                  {t(uiLang, "stripDiacritics")}
                </span>
                <input
                  type="checkbox"
                  checked={settings.stripDiacriticsForSpeech}
                  onChange={(e) =>
                    updateSettings({
                      stripDiacriticsForSpeech: e.target.checked,
                    })
                  }
                  className="w-5 h-5 accent-[var(--ks-accent)]"
                />
              </label>

              <label className="min-h-[44px] flex items-center justify-between gap-3 cursor-pointer">
                <span className="text-sm font-medium">
                  {t(uiLang, "reduceMotion")}
                </span>
                <input
                  type="checkbox"
                  checked={Boolean(settings.reduceMotion)}
                  onChange={(e) =>
                    updateSettings({ reduceMotion: e.target.checked })
                  }
                  className="w-5 h-5 accent-[var(--ks-accent)]"
                />
              </label>

              <label className="min-h-[48px] flex items-start justify-between gap-3 cursor-pointer">
                <div className="min-w-0">
                  <div className="text-sm font-medium">
                    {t(uiLang, "skipWatermarksLabel")}
                  </div>
                  <div className="text-xs text-[var(--ks-text-muted)] leading-snug mt-0.5">
                    {t(uiLang, "skipWatermarksHint")}
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={Boolean(settings.skipWatermarksAndUrls)}
                  onChange={(e) =>
                    updateSettings({ skipWatermarksAndUrls: e.target.checked })
                  }
                  className="w-5 h-5 mt-1 shrink-0 accent-[var(--ks-accent)]"
                />
              </label>

              {!isNativeCapacitorApp() && (
                <label className="min-h-[48px] flex items-start justify-between gap-3 cursor-pointer">
                  <div className="min-w-0">
                    <div className="text-sm font-medium">
                      {t(uiLang, "strictLocalPrivacyLabel")}
                    </div>
                    <div className="text-xs text-[var(--ks-text-muted)] leading-snug mt-0.5">
                      {t(uiLang, "strictLocalPrivacyHint")}
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={Boolean(settings.strictLocalPrivacy)}
                    onChange={(e) =>
                      updateSettings({ strictLocalPrivacy: e.target.checked })
                    }
                    className="w-5 h-5 mt-1 shrink-0 accent-[var(--ks-accent)]"
                  />
                </label>
              )}

              <label className="min-h-[48px] flex items-start justify-between gap-3 cursor-pointer">
                <div className="min-w-0">
                  <div className="text-sm font-medium">
                    {t(uiLang, "keepSharedIntentCopyLabel")}
                  </div>
                  <div className="text-[11px] text-[var(--ks-text-muted)] leading-snug mt-0.5">
                    {t(uiLang, "keepSharedIntentCopyHint")}
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={Boolean(settings.keepSharedIntentCopy)}
                  onChange={(e) =>
                    updateSettings({ keepSharedIntentCopy: e.target.checked })
                  }
                  className="w-5 h-5 mt-1 shrink-0 accent-[var(--ks-accent)]"
                />
              </label>

              <div className="rounded-xl border border-[var(--ks-border)] bg-[var(--ks-bg-subtle)] p-3 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-xs font-semibold">
                      {t(uiLang, "cacheSectionLabel")}
                    </div>
                    <div className="text-[11px] font-mono-tabular text-[var(--ks-text-muted)] truncate">
                      {formatBytes(cacheStats.cacheBytes)} · {cacheStats.fileCount} files
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      triggerHaptic("light");
                      await clearAppCacheAction();
                      refreshStorageStats();
                    }}
                    className="min-h-[38px] px-3 rounded-xl border border-[var(--ks-border-strong)] bg-[var(--ks-bg-elevated)] text-xs font-semibold shrink-0"
                  >
                    {t(uiLang, "clearCacheBtn")}
                  </button>
                </div>

                <div className="grid grid-cols-4 gap-1.5">
                  {[100, 250, 500, 1000].map((mb) => {
                    const active = (settings.cacheMaxMb || 250) === mb;
                    return (
                      <button
                        key={mb}
                        type="button"
                        onClick={() => {
                          triggerHaptic("selection");
                          updateSettings({ cacheMaxMb: mb });
                        }}
                        className={`min-h-[36px] rounded-lg border text-xs font-mono-tabular font-semibold ${
                          active
                            ? "bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] border-[var(--ks-accent)]"
                            : "border-[var(--ks-border)] bg-[var(--ks-bg-elevated)]"
                        }`}
                      >
                        {mb} MB
                      </button>
                    );
                  })}
                </div>
              </div>

              <button
                type="button"
                onClick={async () => {
                  const count = await clearAllOcrCache();
                  refreshStorageStats();
                  showToast(
                    t(uiLang, "ocrCacheClearedCount", { count }),
                    "info"
                  );
                }}
                className="w-full min-h-[44px] rounded-xl border border-[var(--ks-border)] text-xs font-semibold text-[var(--ks-text-secondary)]"
              >
                {t(uiLang, "clearOcrAllBooks")}
              </button>
            </div>
          )}
        </section>

        {/* 4. Help (FAQ, About, Licenses & Advanced) */}
        <section className="space-y-2">
          <h2 className="text-xs font-bold uppercase tracking-wide text-[var(--ks-text-muted)] px-1">
            {t(uiLang, "settingsGroupHelp")}
          </h2>
          <div className="ks-card p-4 space-y-3">
            <div className="space-y-1.5">
              <div className="text-sm font-semibold flex items-center gap-2">
                <HelpCircle className="w-4 h-4 text-[var(--ks-accent)]" />
                {t(uiLang, "urduVoiceComingSoonTitle")}
              </div>
              <p className="text-xs text-[var(--ks-text-secondary)] leading-relaxed">
                {t(uiLang, "urduVoiceComingSoonBody")}
              </p>
            </div>

            <div className="border-t border-[var(--ks-border)] pt-2 space-y-2">
              {[
                { q: t(uiLang, "faq1Q"), a: t(uiLang, "faq1A") },
                { q: t(uiLang, "faq2Q"), a: t(uiLang, "faq2A") },
              ].map((item, idx) => (
                <div key={idx} className="space-y-1">
                  <button
                    type="button"
                    onClick={() => setFaqOpen(faqOpen === idx ? null : idx)}
                    className="w-full min-h-[44px] flex items-center justify-between gap-2 text-start text-xs font-semibold"
                  >
                    <span>{item.q}</span>
                    <ChevronDown
                      className={`w-4 h-4 shrink-0 transition-transform ${
                        faqOpen === idx ? "rotate-180" : ""
                      }`}
                    />
                  </button>
                  {faqOpen === idx && (
                    <p className="text-xs text-[var(--ks-text-muted)] leading-relaxed pb-2">
                      {item.a}
                    </p>
                  )}
                </div>
              ))}
            </div>
          </div>
          <div className="ks-card p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-bold flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-[var(--ks-accent)]" />
                {t(uiLang, "appTitle")}
              </span>
              <span className="text-xs text-[var(--ks-text-muted)]">
                {t(uiLang, "appVersionLabel", { version: appVersion })}
              </span>
            </div>
            <div className="rounded-xl border border-[var(--ks-accent)]/35 bg-[var(--ks-accent-soft)] p-3 space-y-1">
              <div className="text-xs font-bold text-[var(--ks-accent)] flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 shrink-0" />
                <span>{t(uiLang, "aboutPrivacyBadgeTitle")}</span>
              </div>
              <p className="text-xs text-[var(--ks-text-secondary)] leading-relaxed">
                {t(uiLang, "aboutPrivacyBadgeBody")}
              </p>
            </div>

            <p className="text-xs text-[var(--ks-text-secondary)] leading-relaxed">
              {t(uiLang, "aboutPrivacyStatement")}
            </p>

            <div className="flex items-center gap-3 pt-1">
              <button
                type="button"
                onClick={() => setLegalRoute("privacy")}
                className="text-xs font-semibold text-[var(--ks-accent)] min-h-[40px]"
              >
                {t(uiLang, "privacyPolicy")}
              </button>
              <span aria-hidden="true" className="text-[var(--ks-text-muted)]">
                ·
              </span>
              <button
                type="button"
                onClick={() => setLegalRoute("terms")}
                className="text-xs font-semibold text-[var(--ks-accent)] min-h-[40px]"
              >
                {t(uiLang, "termsOfUse")}
              </button>
            </div>

            <button
              type="button"
              onClick={() => setLicensesOpen((o) => !o)}
              className="w-full min-h-[44px] border-t border-[var(--ks-border)] pt-2 flex items-center justify-between text-xs font-semibold"
            >
              <span>{t(uiLang, "aboutLicensesTitle")}</span>
              <ChevronDown
                className={`w-4 h-4 transition-transform ${
                  licensesOpen ? "rotate-180" : ""
                }`}
              />
            </button>

            {licensesOpen && (
              <div className="space-y-1.5 text-xs">
                {OSS_LICENSES.map((dep) => (
                  <div
                    key={dep.name}
                    className="flex items-center justify-between gap-2 text-[var(--ks-text-secondary)]"
                  >
                    <span className="truncate font-medium">{dep.name}</span>
                    <span className="font-mono-tabular shrink-0 text-[var(--ks-text-muted)]">
                      {dep.version} · {dep.license}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      </div>

      {/* Confirm Erase Bottom Sheet */}
      <BottomSheet
        isOpen={eraseSheetOpen}
        onClose={() => setEraseSheetOpen(false)}
        title={t(uiLang, "eraseAllData")}
        closeLabel={t(uiLang, "close")}
      >
        <div className="space-y-4">
          <p className="text-sm text-[var(--ks-text-secondary)]">
            {t(uiLang, "eraseConfirm")}
          </p>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setEraseSheetOpen(false)}
              className="min-h-[48px] rounded-xl border border-[var(--ks-border)] text-sm font-semibold"
            >
              {t(uiLang, "cancel")}
            </button>
            <button
              type="button"
              onClick={async () => {
                setEraseSheetOpen(false);
                await eraseAllData();
                showToast(t(uiLang, "dataErased"), "info");
              }}
              className="min-h-[48px] rounded-xl bg-[var(--ks-danger)] text-white text-sm font-semibold"
            >
              {t(uiLang, "delete")}
            </button>
          </div>
        </div>
      </BottomSheet>
    </div>
  );
};
