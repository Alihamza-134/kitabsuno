import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Capacitor } from "@capacitor/core";
import {
  ChevronDown,
  ChevronRight,
  Download,
  ExternalLink,
  FolderOpen,
  HardDrive,
  HelpCircle,
  Link2,
  RefreshCw,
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
import {
  getAppCacheStats,
  getFolderStorageSummary,
  type FolderBookStorageBreakdown,
} from "../lib/folderStorage";
import { BottomSheet } from "../components/BottomSheet";
import { formatBytes, triggerHaptic } from "../lib/rtl";
import { t } from "../i18n";

const OSS_LICENSES = [
  { name: "react / react-dom", version: "19.0.1", license: "MIT" },
  { name: "@capacitor/core & android", version: "8.6.2", license: "MIT" },
  { name: "pdfjs-dist", version: "6.5.438", license: "Apache-2.0" },
  { name: "tesseract.js", version: "7.0.0", license: "Apache-2.0" },
  { name: "mammoth", version: "1.13.0", license: "BSD-2-Clause" },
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

  const folderConfig = useAppStore((s) => s.folderConfig);
  const migrationState = useAppStore((s) => s.migrationState);
  const linkedFolders = useAppStore((s) => s.linkedFolders);
  const folderScanState = useAppStore((s) => s.folderScanState);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const pushSubScreen = useAppStore((s) => s.pushSubScreen);
  const clearAllOcrCache = useAppStore((s) => s.clearAllOcrCache);
  const reloadBooks = useAppStore((s) => s.reloadBooks);
  const eraseAllData = useAppStore((s) => s.eraseAllData);
  const setLegalRoute = useAppStore((s) => s.setLegalRoute);
  const showToast = useAppStore((s) => s.showToast);
  const rebuildFolderIndexAction = useAppStore(
    (s) => s.rebuildFolderIndexAction
  );
  const openPersistentFolderAction = useAppStore(
    (s) => s.openPersistentFolderAction
  );
  const clearAppCacheAction = useAppStore((s) => s.clearAppCacheAction);
  const refreshLinkedFolder = useAppStore((s) => s.refreshLinkedFolder);
  const removeLinkedFolder = useAppStore((s) => s.removeLinkedFolder);
  const relinkAllMissingBooks = useAppStore((s) => s.relinkAllMissingBooks);

  const importRef = useRef<HTMLInputElement | null>(null);
  const [totalStorageBytes, setTotalStorageBytes] = useState(0);
  const [perBookStorage, setPerBookStorage] = useState<BookStorageInfo[]>([]);
  const [folderSummary, setFolderSummary] = useState<{
    configured: boolean;
    displayName: string;
    availableBytes: number;
    totalUsedBytes: number;
    perBook: FolderBookStorageBreakdown[];
  } | null>(null);
  const [cacheStats, setCacheStats] = useState<{
    cachePath: string;
    cacheBytes: number;
    fileCount: number;
  }>({ cachePath: "", cacheBytes: 0, fileCount: 0 });
  const [storageOpen, setStorageOpen] = useState(false);
  const [licensesOpen, setLicensesOpen] = useState(false);
  const [faqOpen, setFaqOpen] = useState<number | null>(0);
  const [eraseSheetOpen, setEraseSheetOpen] = useState(false);
  const [busyBackup, setBusyBackup] = useState(false);

  const isNative =
    typeof window !== "undefined" && Capacitor.isNativePlatform();
  const missingLinkedCount = useMemo(
    () => books.filter((b) => b.sourceUriAccess === "missing").length,
    [books]
  );

  const refreshStorageStats = useCallback(() => {
    void getStorageUsageEstimate().then((s) => setTotalStorageBytes(s.usedBytes));
    void getPerBookStorageBreakdown(books).then(setPerBookStorage);
    void getFolderStorageSummary(books).then(setFolderSummary);
    void getAppCacheStats().then(setCacheStats);
  }, [books]);

  useEffect(() => {
    refreshStorageStats();
  }, [refreshStorageStats, folderConfig]);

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
    <div className="min-h-dvh pb-44 px-4 pt-safe">
      <div className="max-w-2xl mx-auto pt-4 space-y-6">
        <h1 className="text-xl font-bold">{t(uiLang, "settingsTitle")}</h1>

        {/* 1. Appearance */}
        <section className="space-y-2">
          <h2 className="text-xs font-bold uppercase tracking-wide text-[var(--ks-text-muted)] px-1">
            {t(uiLang, "settingsAppearance")}
          </h2>
          <div className="ks-card p-4 space-y-4">
            {/* UI Language */}
            <div className="space-y-2">
              <label className="text-xs font-semibold block">
                {t(uiLang, "uiLanguageLabel")}
              </label>
              <div className="grid grid-cols-2 gap-2">
                {(
                  [
                    ["ur", "اردو (RTL)"],
                    ["en", "English (LTR)"],
                  ] as Array<[UiLanguage, string]>
                ).map(([lang, label]) => {
                  const active = settings.uiLanguage === lang;
                  return (
                    <button
                      key={lang}
                      type="button"
                      onClick={() => {
                        triggerHaptic("selection");
                        updateSettings({ uiLanguage: lang });
                      }}
                      className={`min-h-[48px] rounded-xl border text-sm font-semibold ${
                        active
                          ? "bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] border-[var(--ks-accent)]"
                          : "border-[var(--ks-border)]"
                      }`}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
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

            {/* Urdu Font */}
            <div className="space-y-2">
              <label className="text-xs font-semibold block">
                {t(uiLang, "urduFontLabel")}
              </label>
              <div className="grid grid-cols-2 gap-2">
                {(["nastaliq", "naskh"] as const).map((font) => {
                  const active = settings.urduFont === font;
                  return (
                    <button
                      key={font}
                      type="button"
                      onClick={() => updateSettings({ urduFont: font })}
                      className={`min-h-[46px] px-3 rounded-xl border text-xs font-semibold ${
                        active
                          ? "bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] border-[var(--ks-accent)]"
                          : "border-[var(--ks-border)]"
                      }`}
                    >
                      {font === "nastaliq"
                        ? t(uiLang, "fontNastaliq")
                        : t(uiLang, "fontNaskh")}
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

            {/* Reduce Motion */}
            <label className="min-h-[48px] flex items-center justify-between gap-3 cursor-pointer">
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
          </div>
        </section>

        {/* 2. Reading & Playback */}
        <section className="space-y-2">
          <h2 className="text-xs font-bold uppercase tracking-wide text-[var(--ks-text-muted)] px-1">
            {t(uiLang, "settingsReading")}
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

            <label className="min-h-[48px] flex items-center justify-between gap-3 cursor-pointer">
              <span className="text-sm font-medium">
                {t(uiLang, "stripDiacritics")}
              </span>
              <input
                type="checkbox"
                checked={settings.stripDiacriticsForSpeech}
                onChange={(e) =>
                  updateSettings({ stripDiacriticsForSpeech: e.target.checked })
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

            <label className="min-h-[52px] flex items-start justify-between gap-3 cursor-pointer pt-1">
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
                checked={settings.skipWatermarksAndUrls !== false}
                onChange={(e) =>
                  updateSettings({ skipWatermarksAndUrls: e.target.checked })
                }
                className="w-5 h-5 mt-1 shrink-0 accent-[var(--ks-accent)]"
              />
            </label>
          </div>
        </section>

        {/* 3. Tools Navigation Links (Voices, OCR Manager, Annotations) */}
        <section className="ks-card divide-y divide-[var(--ks-border)] overflow-hidden">
          <button
            type="button"
            onClick={() => pushSubScreen({ type: "voices" })}
            className="w-full min-h-[56px] px-4 flex items-center justify-between gap-3 text-start hover:bg-[var(--ks-bg-subtle)]"
          >
            <span className="flex items-center gap-3 text-sm font-medium">
              <Volume2 className="w-5 h-5 text-[var(--ks-accent)]" />
              {t(uiLang, "manageVoicesLink")}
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
        </section>

        {/* 4. Storage & Backup */}
        <section className="space-y-2">
          <h2 className="text-xs font-bold uppercase tracking-wide text-[var(--ks-text-muted)] px-1">
            {t(uiLang, "settingsStorage")} · {t(uiLang, "settingsBackup")}
          </h2>
          <div className="ks-card p-4 space-y-3">
            {/* Two-Tier Persistent Folder Info (Android/media + Rebuild + Open) */}
            <div className="rounded-xl border border-[var(--ks-border)] bg-[var(--ks-bg-subtle)] p-3 space-y-2">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--ks-text-muted)]">
                    {t(uiLang, "persistentFolderPathLabel")}
                  </div>
                  <div className="text-xs font-mono-tabular font-bold break-all mt-0.5">
                    {folderConfig?.path ||
                      folderSummary?.displayName ||
                      folderConfig?.displayName ||
                      "Android/media/com.kitabsuno.app/KitabSuno"}
                  </div>
                  <div className="text-[11px] text-[var(--ks-text-secondary)] mt-1 leading-snug">
                    {t(uiLang, "persistentFolderHint")}
                  </div>
                </div>
                {folderSummary?.configured && folderSummary.availableBytes >= 0 && (
                  <span className="text-[11px] font-mono-tabular text-[var(--ks-text-secondary)] shrink-0">
                    {t(uiLang, "folderFreeSpace")}:{" "}
                    {formatBytes(folderSummary.availableBytes)}
                  </span>
                )}
              </div>

              {folderSummary?.configured && (
                <div className="text-[11px] text-[var(--ks-text-muted)] font-mono-tabular">
                  {t(uiLang, "folderTotalSize")}:{" "}
                  {formatBytes(folderSummary.totalUsedBytes)}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                {isNative && (
                  <button
                    type="button"
                    onClick={() => void openPersistentFolderAction()}
                    className="min-h-[44px] px-3 rounded-xl border border-[var(--ks-border-strong)] bg-[var(--ks-bg-elevated)] text-xs font-semibold flex items-center justify-center gap-1.5"
                  >
                    <ExternalLink className="w-3.5 h-3.5 text-[var(--ks-accent)]" />
                    <span>{t(uiLang, "openLibraryFolderBtn")}</span>
                  </button>
                )}
                <button
                  type="button"
                  disabled={!folderConfig || Boolean(migrationState?.active)}
                  onClick={() => void rebuildFolderIndexAction()}
                  className="min-h-[44px] px-3 rounded-xl border border-[var(--ks-border-strong)] bg-[var(--ks-bg-elevated)] text-xs font-semibold flex items-center justify-center gap-1.5 disabled:opacity-45"
                >
                  <RefreshCw className="w-3.5 h-3.5 text-[var(--ks-accent)]" />
                  <span>{t(uiLang, "folderRebuildIndexBtn")}</span>
                </button>
              </div>
            </div>

            {/* App Cache LRU Tier */}
            <div className="rounded-xl border border-[var(--ks-border)] bg-[var(--ks-bg-subtle)] p-3 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-xs font-semibold">
                    {t(uiLang, "cacheSectionLabel")}
                  </div>
                  <div className="text-[11px] font-mono-tabular text-[var(--ks-text-muted)] truncate">
                    {formatBytes(cacheStats.cacheBytes)} · {cacheStats.fileCount} files
                    {cacheStats.cachePath ? ` · ${cacheStats.cachePath}` : ""}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    triggerHaptic("light");
                    await clearAppCacheAction();
                    refreshStorageStats();
                  }}
                  className="min-h-[40px] px-3 rounded-xl border border-[var(--ks-border-strong)] bg-[var(--ks-bg-elevated)] text-xs font-semibold shrink-0"
                >
                  {t(uiLang, "clearCacheBtn")}
                </button>
              </div>

              <div className="space-y-1">
                <div className="text-[11px] font-semibold text-[var(--ks-text-secondary)]">
                  {t(uiLang, "cacheMaxLimitLabel")}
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
                        className={`min-h-[38px] rounded-lg border text-xs font-mono-tabular font-semibold ${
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
            </div>

            {/* Linked External Source Folders (Add-on F) */}
            <div className="rounded-xl border border-[var(--ks-border)] bg-[var(--ks-bg-subtle)] p-3 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="text-xs font-bold flex items-center gap-1.5">
                  <FolderOpen className="w-4 h-4 text-[var(--ks-accent)]" />
                  <span>{t(uiLang, "linkedFoldersTitle")}</span>
                </div>
                {missingLinkedCount > 0 && (
                  <button
                    type="button"
                    onClick={() => void relinkAllMissingBooks()}
                    className="min-h-[36px] px-2.5 rounded-lg bg-[var(--ks-warning-soft)] text-[var(--ks-warning)] text-xs font-semibold flex items-center gap-1"
                  >
                    <Link2 className="w-3.5 h-3.5" />
                    <span>{t(uiLang, "relinkAllBtn")}</span>
                  </button>
                )}
              </div>

              {linkedFolders.length === 0 ? (
                <p className="text-[11px] text-[var(--ks-text-muted)] leading-snug">
                  {t(uiLang, "linkedFoldersEmpty")}
                </p>
              ) : (
                <div className="space-y-2">
                  {linkedFolders.map((folder) => (
                    <div
                      key={folder.id}
                      className="rounded-xl border border-[var(--ks-border)] bg-[var(--ks-bg-elevated)] p-2.5 flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-bold truncate">
                          {folder.displayName}
                        </div>
                        <div className="text-[11px] font-mono-tabular text-[var(--ks-text-muted)]">
                          {folder.bookCount} files
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          disabled={Boolean(folderScanState?.active)}
                          onClick={() => void refreshLinkedFolder(folder.id)}
                          className="min-h-[38px] px-2.5 rounded-lg border border-[var(--ks-border)] text-xs font-semibold flex items-center gap-1 disabled:opacity-45"
                        >
                          <RefreshCw className="w-3.5 h-3.5 text-[var(--ks-accent)]" />
                          <span>{t(uiLang, "linkedFolderRefreshBtn")}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void removeLinkedFolder(folder.id)}
                          aria-label={t(uiLang, "delete")}
                          className="min-h-[38px] min-w-[38px] rounded-lg border border-[var(--ks-border)] text-[var(--ks-text-muted)] hover:text-[var(--ks-danger)] flex items-center justify-center"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <label className="min-h-[48px] flex items-start justify-between gap-3 cursor-pointer pt-1 border-t border-[var(--ks-border)]">
                <div className="min-w-0">
                  <div className="text-xs font-semibold">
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
            </div>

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
                {(folderSummary?.configured && folderSummary.perBook.length > 0
                  ? folderSummary.perBook.map((b) => (
                      <div
                        key={b.bookId}
                        className="flex items-center justify-between gap-2 text-xs text-[var(--ks-text-secondary)]"
                      >
                        <span className="truncate">{b.title}</span>
                        <span className="font-mono-tabular shrink-0 text-[11px]">
                          {t(uiLang, "folderOriginalBytes")}{" "}
                          {formatBytes(b.originalBytes)} +{" "}
                          {t(uiLang, "folderOcrBytes")} {formatBytes(b.ocrBytes)}
                        </span>
                      </div>
                    ))
                  : perBookStorage.map((b) => (
                      <div
                        key={b.bookId}
                        className="flex items-center justify-between gap-2 text-xs text-[var(--ks-text-secondary)]"
                      >
                        <span className="truncate">{b.title}</span>
                        <span className="font-mono-tabular shrink-0">
                          {formatBytes(b.estimatedBytes)}
                        </span>
                      </div>
                    )))}
                <button
                  type="button"
                  onClick={async () => {
                    const count = await clearAllOcrCache();
                    showToast(
                      t(uiLang, "ocrCacheClearedCount", { count }),
                      "info"
                    );
                  }}
                  className="w-full min-h-[44px] rounded-xl border border-[var(--ks-border)] text-xs font-semibold text-[var(--ks-text-secondary)] mt-2"
                >
                  {t(uiLang, "clearOcrAllBooks")}
                </button>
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

        {/* 5. Help & FAQ */}
        <section className="space-y-2">
          <h2 className="text-xs font-bold uppercase tracking-wide text-[var(--ks-text-muted)] px-1">
            {t(uiLang, "settingsHelp")}
          </h2>
          <div className="ks-card p-4 space-y-3">
            <div className="space-y-1.5">
              <div className="text-sm font-semibold flex items-center gap-2">
                <HelpCircle className="w-4 h-4 text-[var(--ks-accent)]" />
                {t(uiLang, "helpUrduVoiceTitle")}
              </div>
              <p className="text-xs text-[var(--ks-text-secondary)] whitespace-pre-line leading-relaxed">
                {t(uiLang, "urduVoiceMissingSteps")}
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
        </section>

        {/* 6. About & Open-Source Licenses */}
        <section className="space-y-2">
          <h2 className="text-xs font-bold uppercase tracking-wide text-[var(--ks-text-muted)] px-1">
            {t(uiLang, "settingsAbout")}
          </h2>
          <div className="ks-card p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-bold flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-[var(--ks-accent)]" />
                {t(uiLang, "appTitle")}
              </span>
              <span className="text-xs text-[var(--ks-text-muted)]">
                {t(uiLang, "appVersionLabel")}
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
