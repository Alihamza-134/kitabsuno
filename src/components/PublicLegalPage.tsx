import React from "react";
import { ArrowLeft, Lock, Scale, ShieldCheck } from "lucide-react";
import { BrandMark } from "./BrandMark";

interface PublicLegalPageProps {
  mode: "privacy" | "terms";
  onNavigateHome: () => void;
  onSwitchMode: (mode: "privacy" | "terms") => void;
}

export const PublicLegalPage: React.FC<PublicLegalPageProps> = ({
  mode,
  onNavigateHome,
  onSwitchMode,
}) => {
  return (
    <div className="min-h-dvh w-full max-w-full overflow-x-clip app-ambient-canvas text-[#14171A] dark:text-slate-100">
      <header className="sticky top-0 z-20 pt-safe px-safe border-b border-[#E5E0D5]/90 dark:border-slate-800 bg-[#FAF8F2]/92 dark:bg-[#13171C]/92 backdrop-blur-md">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 h-15 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <BrandMark size={28} className="rounded-lg shadow-xs" />
            <span className="text-base font-bold tracking-tight">KitabSuno</span>
          </div>

          <button
            type="button"
            onClick={onNavigateHome}
            className="min-h-[38px] px-3.5 rounded-full bg-[#14171A] hover:bg-[#262B30] dark:bg-[#E5F463] dark:text-[#14171A] text-white text-xs font-semibold flex items-center gap-1.5 transition-colors"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Open App</span>
          </button>
        </div>
      </header>

      <main className="max-w-3xl mx-auto px-4 sm:px-6 py-8 pb-[calc(2rem+env(safe-area-inset-bottom,0px))] space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold tracking-tight">
              {mode === "privacy"
                ? "KitabSuno Privacy Policy"
                : "Terms of Use & Standards"}
            </h1>
            <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
              Last updated: November 2026 · Creator: Ali Hamza
            </p>
          </div>

          <div className="flex items-center gap-1.5 p-1 rounded-full border border-[#E2DDD0] dark:border-slate-800 bg-white/90 dark:bg-[#151A20]">
            <button
              type="button"
              onClick={() => onSwitchMode("privacy")}
              className={`min-h-[34px] px-3.5 rounded-full text-xs font-semibold flex items-center gap-1.5 transition-colors ${
                mode === "privacy"
                  ? "bg-[#14171A] text-white dark:bg-[#E5F463] dark:text-[#14171A]"
                  : "text-slate-600 dark:text-slate-400"
              }`}
            >
              <Lock className="w-3.5 h-3.5" />
              <span>Privacy Policy</span>
            </button>
            <button
              type="button"
              onClick={() => onSwitchMode("terms")}
              className={`min-h-[34px] px-3.5 rounded-full text-xs font-semibold flex items-center gap-1.5 transition-colors ${
                mode === "terms"
                  ? "bg-[#14171A] text-white dark:bg-[#E5F463] dark:text-[#14171A]"
                  : "text-slate-600 dark:text-slate-400"
              }`}
            >
              <Scale className="w-3.5 h-3.5" />
              <span>Terms</span>
            </button>
          </div>
        </div>

        {mode === "privacy" ? (
          <div className="space-y-4 text-sm text-slate-700 dark:text-slate-300 leading-relaxed">
            <section className="rounded-2xl border border-[#E5E0D5] dark:border-slate-800 bg-white/95 dark:bg-[#151A20] p-5 space-y-2">
              <h2 className="text-base font-semibold text-[#14171A] dark:text-white flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-teal-700 dark:text-[#E5F463]" />
                <span>1. Local-First Data Storage (No User Accounts)</span>
              </h2>
              <p>
                KitabSuno does not require user registration, login, advertising
                identifiers, or third-party analytics trackers. All imported
                books, PDFs, DOCX files, reading progress, bookmarks, and
                learned pronunciation rules are stored strictly on your own
                device in browser IndexedDB and LocalStorage.
              </p>
            </section>

            <section className="rounded-2xl border border-[#E5E0D5] dark:border-slate-800 bg-white/95 dark:bg-[#151A20] p-5 space-y-2">
              <h2 className="text-base font-semibold text-[#14171A] dark:text-white">
                2. Camera &amp; File Access
              </h2>
              <p>
                Camera access is optional and used solely when you tap{" "}
                <strong>Scan Book Page</strong> to capture a photograph of a
                book page for OCR text extraction. Captured images remain on
                your device unless you run Cloud OCR.
              </p>
            </section>

            <section className="rounded-2xl border border-[#E5E0D5] dark:border-slate-800 bg-white/95 dark:bg-[#151A20] p-5 space-y-2">
              <h2 className="text-base font-semibold text-[#14171A] dark:text-white">
                3. Optional Cloud OCR &amp; Voice Synthesis
              </h2>
              <p>
                When you import scanned image pages or choose Cloud Natural /
                Studio AI voices while online (and when{" "}
                <strong>Local-Only Privacy Mode</strong> is disabled), only the
                active page image or current sentence text is sent transiently
                to our API relay for OCR or audio synthesis. Nothing is stored
                in a server database or used to build user profiles.
              </p>
              <p>
                You can enable <strong>Local-Only Privacy Mode</strong> at any
                time inside <em>Tools &rarr; Standards &amp; Privacy</em> to
                block all external AI requests.
              </p>
            </section>

            <section className="rounded-2xl border border-[#E5E0D5] dark:border-slate-800 bg-white/95 dark:bg-[#151A20] p-5 space-y-2">
              <h2 className="text-base font-semibold text-[#14171A] dark:text-white">
                4. Data Export &amp; Deletion Rights
              </h2>
              <p>
                You can export all stored books and settings as JSON or erase
                all local app data permanently at any time from{" "}
                <em>Tools &rarr; Standards &amp; Privacy</em>.
              </p>
            </section>
          </div>
        ) : (
          <div className="space-y-4 text-sm text-slate-700 dark:text-slate-300 leading-relaxed">
            <section className="rounded-2xl border border-[#E5E0D5] dark:border-slate-800 bg-white/95 dark:bg-[#151A20] p-5 space-y-2">
              <h2 className="text-base font-semibold text-[#14171A] dark:text-white">
                1. Purpose &amp; Ownership
              </h2>
              <p>
                KitabSuno is an accessible multilingual document reader and
                read-aloud tool created by <strong>Ali Hamza</strong> for Urdu
                Nastaliq, Arabic, and English books and documents.
              </p>
            </section>

            <section className="rounded-2xl border border-[#E5E0D5] dark:border-slate-800 bg-white/95 dark:bg-[#151A20] p-5 space-y-2">
              <h2 className="text-base font-semibold text-[#14171A] dark:text-white">
                2. User Content &amp; Copyright
              </h2>
              <p>
                You retain full ownership and responsibility for all documents,
                PDFs, and images you open in KitabSuno. Please use the app only
                with materials you own, have permission to read, or that qualify
                under applicable accessibility or fair-use laws.
              </p>
            </section>

            <section className="rounded-2xl border border-[#E5E0D5] dark:border-slate-800 bg-white/95 dark:bg-[#151A20] p-5 space-y-2">
              <h2 className="text-base font-semibold text-[#14171A] dark:text-white">
                3. Accessibility &amp; Technical Standards
              </h2>
              <p>
                KitabSuno follows W3C WCAG 2.2 AA guidelines, Unicode UAX #9
                bidirectional text isolation, IETF BCP-47 speech tagging, and
                offline Progressive Web App standards.
              </p>
            </section>
          </div>
        )}
      </main>
    </div>
  );
};
