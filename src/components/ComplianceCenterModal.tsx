import React, { useEffect, useState } from "react";
import {
  Accessibility,
  Check,
  Cpu,
  Download,
  FileCheck2,
  Lock,
  Scale,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";
import type { ReaderSettings, ReadingSurfaceMode } from "../types/book";
import {
  exportAllUserDataJson,
  getStorageUsageEstimate,
  type StorageUsageSummary,
} from "../lib/storage";
import { BrandMark } from "./BrandMark";

export type ComplianceTab = "privacy" | "accessibility" | "standards" | "legal";

interface ComplianceCenterModalProps {
  initialTab?: ComplianceTab;
  settings: ReaderSettings;
  onUpdateSettings: (next: ReaderSettings) => void;
  onEraseAllData?: () => Promise<void>;
  onClose: () => void;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 MB";
  const mb = bytes / (1024 * 1024);
  if (mb < 0.1) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${mb.toFixed(1)} MB`;
}

export const ComplianceCenterModal: React.FC<ComplianceCenterModalProps> = ({
  initialTab = "privacy",
  settings,
  onUpdateSettings,
  onEraseAllData,
  onClose,
}) => {
  const [activeTab, setActiveTab] = useState<ComplianceTab>(initialTab);
  const [storageInfo, setStorageInfo] = useState<StorageUsageSummary | null>(
    null
  );
  const [exportStatus, setExportStatus] = useState<string | null>(null);
  const [confirmErase, setConfirmErase] = useState(false);
  const [isErasing, setIsErasing] = useState(false);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    void getStorageUsageEstimate().then(setStorageInfo);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const handleExportJson = async () => {
    setExportStatus("Preparing portable archive...");
    try {
      await exportAllUserDataJson();
      setExportStatus("Downloaded complete JSON data archive.");
    } catch {
      setExportStatus("Could not generate export archive.");
    }
  };

  const handleConfirmErase = async () => {
    if (!onEraseAllData) return;
    setIsErasing(true);
    try {
      await onEraseAllData();
      setConfirmErase(false);
      const refreshed = await getStorageUsageEstimate();
      setStorageInfo(refreshed);
      setExportStatus("All local user data has been erased.");
    } finally {
      setIsErasing(false);
    }
  };

  const activeSurface: ReadingSurfaceMode = settings.readingSurface || "standard";

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="International Standards, Privacy & Accessibility Compliance"
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/55 backdrop-blur-xs pt-[max(0.75rem,env(safe-area-inset-top,0px))] sm:p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-2xl bg-white dark:bg-[#141922] rounded-t-2xl sm:rounded-xl border border-slate-200 dark:border-slate-800 pb-safe sm:pb-0 max-h-[88dvh] flex flex-col overflow-hidden"
      >
        <div className="w-10 h-1.5 bg-slate-300 dark:bg-slate-700 rounded-full mx-auto mt-2.5 sm:hidden" />

        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <BrandMark size={36} className="rounded-lg shadow-xs" />
            <div className="min-w-0">
              <h2 className="text-base sm:text-lg font-semibold truncate">
                Standards, Privacy &amp; Accessibility
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                KitabSuno · Created by Ali Hamza · WCAG 2.2 AA &amp; GDPR Ready
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close compliance center"
            className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Navigation Tabs */}
        <div
          role="tablist"
          aria-label="Compliance sections"
          className="px-5 py-2.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#10151D] flex items-center gap-1.5 overflow-x-auto desk-scroll shrink-0"
        >
          {(
            [
              { id: "privacy", label: "Privacy & Data Rights", icon: Lock },
              {
                id: "accessibility",
                label: "Accessibility (WCAG 2.2)",
                icon: Accessibility,
              },
              { id: "standards", label: "AI & Open Standards", icon: Cpu },
              { id: "legal", label: "Legal & Attribution", icon: Scale },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                role="tab"
                type="button"
                aria-selected={active}
                onClick={() => setActiveTab(tab.id)}
                className={`min-h-[36px] px-3 rounded-lg text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
                  active
                    ? "bg-white dark:bg-slate-900 text-teal-800 dark:text-teal-300 shadow-xs border border-slate-200 dark:border-slate-700"
                    : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto desk-scroll p-5 space-y-5 text-sm">
          {activeTab === "privacy" && (
            <div className="space-y-5">
              {/* Local-Only Privacy Toggle */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
                <div className="flex items-start justify-between gap-4">
                  <div className="space-y-1">
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                      Local-Only Privacy Mode (Zero External AI Calls)
                    </h3>
                    <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                      When enabled, KitabSuno blocks all Cloud Vision OCR and
                      Cloud TTS requests. Digital PDFs, Word documents,
                      saved pages, cached audio, and OS Device Voices run
                      100% locally on your device.
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={Boolean(settings.strictLocalPrivacy)}
                    onClick={() =>
                      onUpdateSettings({
                        ...settings,
                        strictLocalPrivacy: !settings.strictLocalPrivacy,
                      })
                    }
                    className={`min-h-[38px] px-3.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
                      settings.strictLocalPrivacy
                        ? "bg-teal-700 text-white dark:bg-teal-500 dark:text-slate-950"
                        : "border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                    }`}
                  >
                    {settings.strictLocalPrivacy && (
                      <Check className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {settings.strictLocalPrivacy ? "Enabled" : "Off"}
                    </span>
                  </button>
                </div>
              </div>

              {/* Storage Telemetry (Real Device Data) */}
              <div className="space-y-2.5">
                <h3 className="text-xs font-semibold text-slate-600 dark:text-slate-400">
                  On-Device Storage Usage (Zero Server Database)
                </h3>
                <div className="grid grid-cols-3 gap-2.5">
                  <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0D1117] p-3">
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      Stored Volume
                    </div>
                    <div className="text-sm sm:text-base font-semibold font-mono-tabular mt-0.5">
                      {storageInfo
                        ? formatBytes(storageInfo.usedBytes)
                        : "..."}
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0D1117] p-3">
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      Local Books
                    </div>
                    <div className="text-sm sm:text-base font-semibold font-mono-tabular mt-0.5">
                      {storageInfo ? storageInfo.bookCount : "..."}
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0D1117] p-3">
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      Cached Audio
                    </div>
                    <div className="text-sm sm:text-base font-semibold font-mono-tabular mt-0.5">
                      {storageInfo ? storageInfo.audioClipCount : "..."}
                    </div>
                  </div>
                </div>
              </div>

              {exportStatus && (
                <div
                  role="status"
                  className="rounded-lg border border-teal-300/80 dark:border-teal-800/80 bg-teal-50/80 dark:bg-teal-950/35 px-3.5 py-2.5 text-xs text-teal-900 dark:text-teal-200"
                >
                  {exportStatus}
                </div>
              )}

              {/* GDPR / CCPA Data Portability & Erasure */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                  Data Subject Rights (GDPR Art. 17 &amp; Art. 20 / CCPA)
                </h3>
                <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  KitabSuno stores your documents, bookmarks, and learned
                  rules strictly inside your browser&apos;s IndexedDB and
                  LocalStorage. No tracking cookies or third-party analytics
                  are used.
                </p>

                <div className="flex flex-wrap items-center gap-2.5 pt-1">
                  <button
                    type="button"
                    onClick={handleExportJson}
                    className="min-h-[40px] px-4 rounded-lg bg-slate-900 hover:bg-slate-800 dark:bg-slate-100 dark:hover:bg-white text-white dark:text-slate-950 text-xs font-semibold flex items-center gap-2"
                  >
                    <Download className="w-4 h-4" />
                    <span>Export All Data (JSON)</span>
                  </button>

                  {onEraseAllData && !confirmErase && (
                    <button
                      type="button"
                      onClick={() => setConfirmErase(true)}
                      className="min-h-[40px] px-4 rounded-lg border border-red-300 dark:border-red-900/70 text-red-700 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/40 text-xs font-semibold flex items-center gap-2"
                    >
                      <Trash2 className="w-4 h-4" />
                      <span>Erase All Local Data</span>
                    </button>
                  )}
                </div>

                {onEraseAllData && confirmErase && (
                  <div className="pt-2 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs text-red-700 dark:text-red-300 font-medium">
                      Permanently delete all local books, audio cache, and
                      preferences?
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={isErasing}
                        onClick={handleConfirmErase}
                        className="min-h-[36px] px-3.5 rounded-lg bg-red-600 text-white text-xs font-semibold disabled:opacity-50"
                      >
                        {isErasing ? "Erasing..." : "Confirm Erase"}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmErase(false)}
                        className="min-h-[36px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 text-xs"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {activeTab === "accessibility" && (
            <div className="space-y-5">
              {/* Surface Contrast Mode */}
              <div className="space-y-2">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                  Reading Surface &amp; Contrast (WCAG 2.2 AA/AAA)
                </h3>
                <div className="grid grid-cols-3 gap-2">
                  {(
                    [
                      { id: "standard", label: "Standard Paper" },
                      { id: "sepia", label: "Warm Sepia" },
                      { id: "high-contrast", label: "High Contrast" },
                    ] as const
                  ).map((mode) => (
                    <button
                      key={mode.id}
                      type="button"
                      onClick={() =>
                        onUpdateSettings({
                          ...settings,
                          readingSurface: mode.id,
                        })
                      }
                      className={`min-h-[40px] px-3 rounded-lg border text-xs font-semibold transition-colors ${
                        activeSurface === mode.id
                          ? "border-teal-600 bg-teal-50/80 dark:bg-teal-950/40 text-teal-800 dark:text-teal-300"
                          : "border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
                      }`}
                    >
                      {mode.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Assistive Toggles */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <button
                  type="button"
                  role="switch"
                  aria-checked={Boolean(settings.dyslexiaFriendly)}
                  onClick={() =>
                    onUpdateSettings({
                      ...settings,
                      dyslexiaFriendly: !settings.dyslexiaFriendly,
                    })
                  }
                  className={`min-h-[48px] px-3.5 py-2.5 rounded-xl border text-left transition-colors ${
                    settings.dyslexiaFriendly
                      ? "border-teal-600 bg-teal-50/80 dark:bg-teal-950/35"
                      : "border-slate-200 dark:border-slate-800"
                  }`}
                >
                  <div className="flex items-center justify-between text-xs font-semibold">
                    <span>Dyslexia Spacing</span>
                    {settings.dyslexiaFriendly && (
                      <Check className="w-3.5 h-3.5 text-teal-700 dark:text-teal-400" />
                    )}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                    WCAG 1.4.12 text spacing
                  </div>
                </button>

                <button
                  type="button"
                  role="switch"
                  aria-checked={Boolean(settings.focusRuler)}
                  onClick={() =>
                    onUpdateSettings({
                      ...settings,
                      focusRuler: !settings.focusRuler,
                    })
                  }
                  className={`min-h-[48px] px-3.5 py-2.5 rounded-xl border text-left transition-colors ${
                    settings.focusRuler
                      ? "border-teal-600 bg-teal-50/80 dark:bg-teal-950/35"
                      : "border-slate-200 dark:border-slate-800"
                  }`}
                >
                  <div className="flex items-center justify-between text-xs font-semibold">
                    <span>Focus Reading Guide</span>
                    {settings.focusRuler && (
                      <Check className="w-3.5 h-3.5 text-teal-700 dark:text-teal-400" />
                    )}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                    Dims non-active lines
                  </div>
                </button>

                <button
                  type="button"
                  role="switch"
                  aria-checked={Boolean(settings.reduceMotion)}
                  onClick={() =>
                    onUpdateSettings({
                      ...settings,
                      reduceMotion: !settings.reduceMotion,
                    })
                  }
                  className={`min-h-[48px] px-3.5 py-2.5 rounded-xl border text-left transition-colors ${
                    settings.reduceMotion
                      ? "border-teal-600 bg-teal-50/80 dark:bg-teal-950/35"
                      : "border-slate-200 dark:border-slate-800"
                  }`}
                >
                  <div className="flex items-center justify-between text-xs font-semibold">
                    <span>Reduce Motion</span>
                    {settings.reduceMotion && (
                      <Check className="w-3.5 h-3.5 text-teal-700 dark:text-teal-400" />
                    )}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                    WCAG 2.3.3 motion safety
                  </div>
                </button>
              </div>

              {/* Keyboard Shortcuts Reference */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden">
                <div className="px-4 py-2.5 bg-slate-50 dark:bg-[#10151D] border-b border-slate-200 dark:border-slate-800 text-xs font-semibold">
                  Keyboard Navigation &amp; Screen-Reader Support
                </div>
                <div className="divide-y divide-slate-100 dark:divide-slate-800/80 text-xs">
                  {[
                    { keys: "Space", desc: "Play or pause read-aloud audio" },
                    { keys: "Left / Right", desc: "Move to previous / next page" },
                    { keys: "PageUp / PageDown", desc: "Jump between book pages" },
                    { keys: "B", desc: "Bookmark or unbookmark current page" },
                    { keys: "Esc", desc: "Close open dialogs or side drawers" },
                  ].map((item) => (
                    <div
                      key={item.keys}
                      className="px-4 py-2.5 flex items-center justify-between gap-4"
                    >
                      <span className="text-slate-600 dark:text-slate-300">
                        {item.desc}
                      </span>
                      <kbd className="px-2 py-0.5 rounded-md border border-slate-300 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 font-mono-tabular text-[11px] text-slate-800 dark:text-slate-200 shrink-0">
                        {item.keys}
                      </kbd>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {activeTab === "standards" && (
            <div className="space-y-4 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-2">
                <div className="flex items-center gap-2 font-semibold text-sm text-slate-900 dark:text-white">
                  <FileCheck2 className="w-4 h-4 text-teal-700 dark:text-teal-400" />
                  <span>EU AI Act Transparency Disclosure</span>
                </div>
                <p>
                  KitabSuno clearly separates deterministic local document
                  rendering from optional Cloud AI processing:
                </p>
                <ul className="list-disc pl-5 space-y-1">
                  <li>
                    <strong>On-Device Deterministic:</strong> Digital PDF
                    parsing (ISO 32000), DOCX extraction, Unicode Bidirectional
                    Algorithm (UAX #9) isolation, BCP-47 script tagging (
                    <code>ur</code>, <code>ar</code>, <code>en</code>), local
                    self-learning correction memory, and OS Speech Synthesis.
                  </li>
                  <li>
                    <strong>Optional Cloud AI:</strong> Scanned image/PDF OCR
                    (Gemini Vision) and Cloud Natural / AI Narrator voices only
                    run when needed, when online, and when Local-Only Privacy
                    Mode is turned off. No uploaded files are stored on the
                    relay server.
                  </li>
                </ul>
              </div>

              <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-2">
                <h3 className="font-semibold text-sm text-slate-900 dark:text-white">
                  International Technical Standards Supported
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                  {[
                    "W3C WCAG 2.2 Level AA & EN 301 549",
                    "Unicode UAX #9 BiDi Mixed-Script Isolation",
                    "IETF BCP-47 Multilingual Speech & ARIA Tags",
                    "ISO 32000 PDF Rendering (Local CMap/Wasm)",
                    "W3C Progressive Web App (Offline Service Worker)",
                    "GDPR Art. 17 & 20 / CCPA Local Data Control",
                  ].map((std) => (
                    <div
                      key={std}
                      className="px-3 py-2 rounded-lg bg-slate-50 dark:bg-[#0D1117] border border-slate-200/80 dark:border-slate-800 font-medium text-slate-800 dark:text-slate-200"
                    >
                      {std}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {activeTab === "legal" && (
            <div className="space-y-4 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-1.5">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                  Creator &amp; Ownership
                </h3>
                <p>
                  <strong>KitabSuno</strong> is designed and maintained by{" "}
                  <strong>Ali Hamza</strong> for accessible multilingual study
                  across Urdu Nastaliq, Arabic, and English books, documents,
                  and scanned texts.
                </p>
              </div>

              <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-1.5">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                  Terms of Use &amp; Copyright Compliance
                </h3>
                <p>
                  You retain 100% ownership and legal responsibility for all
                  PDFs, documents, and images you import into KitabSuno. Use
                  this reader only with content you own, hold a license to read,
                  or that qualifies under applicable fair-use and accessibility
                  exemptions (such as the Marrakesh VIP Treaty for print
                  accessibility).
                </p>
              </div>

              <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-1.5">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                  Zero-Retention Privacy Statement
                </h3>
                <p>
                  Documents remain in your browser&apos;s IndexedDB storage on
                  your own device. Optional OCR or Cloud TTS synthesis requests
                  process only the active page/sentence transiently without
                  creating user accounts, tracking profiles, or persistent
                  server databases.
                </p>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
