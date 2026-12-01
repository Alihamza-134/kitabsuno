import React, { useEffect, useState } from "react";
import {
  CheckCircle2,
  Database,
  Download,
  FileText,
  Scale,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";
import type { ReaderSettings } from "../types/book";
import {
  clearOcrCacheForAllBooks,
  eraseAllUserData,
  exportAllUserDataJson,
  getStorageUsageEstimate,
  type StorageUsageSummary,
} from "../lib/storage";

interface ComplianceCenterModalProps {
  isOpen: boolean;
  initialTab?: "privacy" | "accessibility" | "licenses";
  settings: ReaderSettings;
  onUpdateSettings: (next: Partial<ReaderSettings>) => void;
  onAllDataErased: () => void;
  onClose: () => void;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 KB";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const ComplianceCenterModal: React.FC<ComplianceCenterModalProps> = ({
  isOpen,
  initialTab = "privacy",
  settings,
  onUpdateSettings,
  onAllDataErased,
  onClose,
}) => {
  const [tab, setTab] = useState<"privacy" | "accessibility" | "licenses">(
    initialTab
  );
  const [storageInfo, setStorageInfo] = useState<StorageUsageSummary | null>(
    null
  );
  const [confirmErase, setConfirmErase] = useState(false);
  const [erasing, setErasing] = useState(false);
  const [actionMsg, setActionMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setTab(initialTab);
    setConfirmErase(false);
    setActionMsg(null);
    void getStorageUsageEstimate().then(setStorageInfo);
  }, [isOpen, initialTab]);

  if (!isOpen) return null;

  const handleEraseAll = async () => {
    setErasing(true);
    try {
      await eraseAllUserData();
      onAllDataErased();
      onClose();
    } finally {
      setErasing(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-3 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="compliance-center-title"
    >
      <div className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#141922] shadow-2xl flex flex-col">
        <div className="sticky top-0 z-10 px-5 py-4 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-[#141922]/95 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-teal-50 dark:bg-teal-900/30 border border-teal-200 dark:border-teal-800 flex items-center justify-center text-[#0F766E] dark:text-teal-300">
              <ShieldCheck className="w-4 h-4" />
            </div>
            <div>
              <h2
                id="compliance-center-title"
                className="text-sm font-semibold text-slate-900 dark:text-slate-100"
              >
                Privacy, Offline Architecture & Open-Source Licenses
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                100% On-Device · Zero Tracking · Zero Cloud Servers
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close privacy & compliance"
            className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-5 pt-3 border-b border-slate-200 dark:border-slate-800 flex items-center gap-1.5">
          {[
            { id: "privacy" as const, label: "Privacy & Data" },
            { id: "accessibility" as const, label: "Accessibility" },
            { id: "licenses" as const, label: "Open-Source Licenses" },
          ].map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`px-3 py-2 text-xs font-medium border-b-2 transition-colors ${
                tab === item.id
                  ? "border-[#0F766E] text-[#0F766E] dark:text-teal-300"
                  : "border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div className="p-5 space-y-4 text-xs text-slate-700 dark:text-slate-300">
          {tab === "privacy" && (
            <>
              <div className="rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/20 p-4 flex items-start gap-3">
                <CheckCircle2 className="w-5 h-5 text-emerald-700 dark:text-emerald-300 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <p className="font-semibold text-emerald-950 dark:text-emerald-100">
                    Strictly 100% On-Device Offline Processing
                  </p>
                  <p className="leading-relaxed">
                    KitabSuno has no accounts, no analytics, no telemetry, and no backend server. All PDFs, DOCX, EPUB, TXT files, camera scans, Tesseract OCR text, bookmarks, notes, and reading positions stay inside your device&apos;s IndexedDB and local storage.
                  </p>
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 flex items-center justify-between gap-3">
                <div className="flex items-start gap-2.5">
                  <Database className="w-4 h-4 text-slate-500 mt-0.5" />
                  <div>
                    <p className="font-semibold text-slate-900 dark:text-slate-100">
                      Device Storage Summary
                    </p>
                    <p className="text-slate-500 dark:text-slate-400 mt-0.5">
                      {storageInfo
                        ? `${storageInfo.bookCount} book(s) · ${storageInfo.ocrCachedPages} OCR cached page(s) · ${formatBytes(storageInfo.usedBytes)} used`
                        : "Inspecting local storage..."}
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={async () => {
                    const cleared = await clearOcrCacheForAllBooks();
                    setStorageInfo(await getStorageUsageEstimate());
                    setActionMsg(`Cleared cached OCR text from ${cleared} page(s).`);
                  }}
                  className="min-h-[34px] px-3 rounded-lg border border-slate-300 dark:border-slate-700 font-medium"
                >
                  Clear OCR Cache
                </button>
              </div>

              {actionMsg && (
                <p className="text-xs text-[#0F766E] dark:text-teal-300 font-medium">
                  {actionMsg}
                </p>
              )}

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => void exportAllUserDataJson()}
                  className="min-h-[38px] px-3.5 rounded-lg border border-slate-300 dark:border-slate-700 font-medium flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Export JSON Data</span>
                </button>

                {!confirmErase ? (
                  <button
                    type="button"
                    onClick={() => setConfirmErase(true)}
                    className="min-h-[38px] px-3.5 rounded-lg border border-red-200 dark:border-red-900/50 text-red-700 dark:text-red-300 font-medium flex items-center gap-1.5"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Erase All Device Data</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={erasing}
                    onClick={() => void handleEraseAll()}
                    className="min-h-[38px] px-3.5 rounded-lg bg-red-600 text-white font-semibold"
                  >
                    {erasing ? "Erasing..." : "Confirm Erase Everything"}
                  </button>
                )}
              </div>
            </>
          )}

          {tab === "accessibility" && (
            <div className="space-y-3">
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 flex items-center justify-between gap-3">
                <div>
                  <p className="font-semibold text-slate-900 dark:text-slate-100">
                    Dyslexia-Friendly Letter & Word Spacing
                  </p>
                  <p className="text-slate-500 dark:text-slate-400">
                    Widens tracking and word spacing to reduce visual crowding.
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={Boolean(settings.dyslexiaFriendly)}
                  onChange={(e) =>
                    onUpdateSettings({ dyslexiaFriendly: e.target.checked })
                  }
                  className="w-4 h-4 accent-[#0F766E]"
                />
              </div>

              <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 flex items-center justify-between gap-3">
                <div>
                  <p className="font-semibold text-slate-900 dark:text-slate-100">
                    Reduce Motion & Highlight Animations
                  </p>
                  <p className="text-slate-500 dark:text-slate-400">
                    Disables smooth animations for vestibular comfort.
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={Boolean(settings.reduceMotion)}
                  onChange={(e) =>
                    onUpdateSettings({ reduceMotion: e.target.checked })
                  }
                  className="w-4 h-4 accent-[#0F766E]"
                />
              </div>

              <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 flex items-center justify-between gap-3">
                <div>
                  <p className="font-semibold text-slate-900 dark:text-slate-100">
                    Reading Focus Ruler
                  </p>
                  <p className="text-slate-500 dark:text-slate-400">
                    Subtle reading band around the active sentence while listening.
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={Boolean(settings.focusRuler)}
                  onChange={(e) =>
                    onUpdateSettings({ focusRuler: e.target.checked })
                  }
                  className="w-4 h-4 accent-[#0F766E]"
                />
              </div>
            </div>
          )}

          {tab === "licenses" && (
            <div className="space-y-3">
              <div className="flex items-center gap-2 font-semibold text-slate-900 dark:text-slate-100">
                <Scale className="w-4 h-4 text-[#0F766E]" />
                <span>Bundled Permissive Open-Source Software & Fonts</span>
              </div>
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden">
                <table className="w-full text-left text-[11px]">
                  <thead className="bg-slate-50 dark:bg-slate-900/70 text-slate-600 dark:text-slate-400">
                    <tr>
                      <th className="px-3 py-2">Component</th>
                      <th className="px-3 py-2">License</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    <tr>
                      <td className="px-3 py-2 font-medium">React, Tailwind CSS, Lucide Icons</td>
                      <td className="px-3 py-2">MIT / ISC</td>
                    </tr>
                    <tr>
                      <td className="px-3 py-2 font-medium">PDF.js (pdfjs-dist) & Tesseract.js + fast tessdata</td>
                      <td className="px-3 py-2">Apache-2.0</td>
                    </tr>
                    <tr>
                      <td className="px-3 py-2 font-medium">Mammoth (DOCX)</td>
                      <td className="px-3 py-2">BSD-2-Clause</td>
                    </tr>
                    <tr>
                      <td className="px-3 py-2 font-medium">JSZip (EPUB & Backups) & Capacitor</td>
                      <td className="px-3 py-2">MIT</td>
                    </tr>
                    <tr>
                      <td className="px-3 py-2 font-medium">Noto Nastaliq Urdu, Noto Naskh Arabic, Lora, Outfit, JetBrains Mono</td>
                      <td className="px-3 py-2">SIL OFL-1.1</td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                <FileText className="w-3.5 h-3.5 shrink-0" />
                <span>
                  100% free open-source dependencies allowing unrestricted commercial and offline use.
                </span>
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
