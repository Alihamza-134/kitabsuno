import React from "react";
import { ArrowLeft, BookOpenCheck, Lock, ShieldCheck } from "lucide-react";

interface PublicLegalPageProps {
  mode: "privacy" | "terms";
  onBack: () => void;
  onSwitchMode: (next: "privacy" | "terms") => void;
}

export const PublicLegalPage: React.FC<PublicLegalPageProps> = ({
  mode,
  onBack,
  onSwitchMode,
}) => {
  const isPrivacy = mode === "privacy";

  return (
    <div className="min-h-screen app-ambient-canvas text-slate-900 dark:text-slate-100">
      <header className="sticky top-0 z-20 border-b border-slate-200/80 dark:border-slate-800 bg-white/85 dark:bg-[#141922]/90 backdrop-blur-md">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={onBack}
            className="min-h-[38px] px-3 rounded-lg text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-1.5"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Back to KitabSuno</span>
          </button>

          <div className="flex items-center gap-1.5 bg-slate-100 dark:bg-slate-800/80 p-1 rounded-lg text-xs">
            <button
              type="button"
              onClick={() => onSwitchMode("privacy")}
              className={`px-2.5 py-1 rounded-md font-medium transition-colors ${
                isPrivacy
                  ? "bg-white dark:bg-[#141922] text-[#0F766E] dark:text-[#E5F463] shadow-xs"
                  : "text-slate-600 dark:text-slate-300"
              }`}
            >
              Privacy Policy
            </button>
            <button
              type="button"
              onClick={() => onSwitchMode("terms")}
              className={`px-2.5 py-1 rounded-md font-medium transition-colors ${
                !isPrivacy
                  ? "bg-white dark:bg-[#141922] text-[#0F766E] dark:text-[#E5F463] shadow-xs"
                  : "text-slate-600 dark:text-slate-300"
              }`}
            >
              Terms of Use
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-3xl mx-auto px-4 sm:px-6 py-8">
        <article className="rounded-2xl border border-slate-200/90 dark:border-slate-800 bg-white/95 dark:bg-[#141922] p-6 sm:p-8 space-y-6 shadow-sm">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-teal-50 dark:bg-teal-900/30 border border-teal-200 dark:border-teal-800 flex items-center justify-center text-[#0F766E] dark:text-teal-300 shrink-0">
              {isPrivacy ? (
                <Lock className="w-5 h-5" />
              ) : (
                <BookOpenCheck className="w-5 h-5" />
              )}
            </div>
            <div>
              <h1 className="text-xl font-semibold text-slate-900 dark:text-slate-100">
                {isPrivacy
                  ? "KitabSuno Privacy Policy"
                  : "KitabSuno Terms of Use"}
              </h1>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Offline-First Book Reader (Android & Web)
              </p>
            </div>
          </div>

          {isPrivacy ? (
            <div className="space-y-4 text-sm leading-relaxed text-slate-700 dark:text-slate-300">
              <section className="space-y-1.5">
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4 text-[#0F766E]" />
                  <span>1. Zero Tracking & 100% On-Device Processing</span>
                </h2>
                <p>
                  KitabSuno requires no account, requests zero unnecessary permissions, collects no analytics or crash telemetry, displays no ads, contains zero third-party tracking SDKs, and makes zero server or cloud network requests. All documents, OCR results, pronunciation rules, bookmarks, and notes reside strictly on your device.
                </p>
              </section>

              <section className="space-y-1.5">
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  2. In-Place Storage & Reinstall Resilience
                </h2>
                <p>
                  PDF, DOCX, EPUB, TXT, and folder collections opened via Android&apos;s system picker are read directly in place without duplicating your book files. Your reading state, OCR pages (`ocr.jsonl`), and notes persist automatically inside the app&apos;s shared folder (`Android/media/com.kitabsuno.app/KitabSuno/`). Deleting a book removes only KitabSuno data by default unless you explicitly opt to delete an editable file.
                </p>
              </section>

              <section className="space-y-1.5">
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  3. On-Device OCR, Built-In Speech & Full Removal
                </h2>
                <p>
                  Scanned PDF and image recognition runs locally using bundled Tesseract WASM models with zero external downloads. Speech runs using Android&apos;s built-in TextToSpeech engine. You can export your entire library as a local `.zip` archive or erase all local data at any time in Settings.
                </p>
              </section>
            </div>
          ) : (
            <div className="space-y-4 text-sm leading-relaxed text-slate-700 dark:text-slate-300">
              <section className="space-y-1.5">
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  1. Personal & Accessible Reading Use
                </h2>
                <p>
                  KitabSuno is an open-source, offline book reader and read-aloud tool. You retain full responsibility for any documents or images you open in the application.
                </p>
              </section>

              <section className="space-y-1.5">
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  2. Open-Source Libraries
                </h2>
                <p>
                  All bundled PDF, DOCX, EPUB, ZIP, font, and OCR components are licensed under permissive open-source licenses (MIT, ISC, Apache-2.0, BSD-2-Clause, SIL OFL-1.1).
                </p>
              </section>
            </div>
          )}
        </article>
      </main>
    </div>
  );
};
