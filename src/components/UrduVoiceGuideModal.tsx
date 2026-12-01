import React, { useEffect, useState } from "react";
import {
  CheckCircle2,
  ExternalLink,
  RefreshCw,
  Volume2,
  X,
} from "lucide-react";
import type { UiLanguage } from "../types/book";
import { t } from "../lib/i18n";
import {
  inspectDeviceVoicesAsync,
  openDeviceTtsSettings,
} from "../lib/ttsEngine";

interface UrduVoiceGuideModalProps {
  isOpen: boolean;
  uiLanguage: UiLanguage;
  onVoicesUpdated: () => void;
  onClose: () => void;
}

export const UrduVoiceGuideModal: React.FC<UrduVoiceGuideModalProps> = ({
  isOpen,
  uiLanguage,
  onVoicesUpdated,
  onClose,
}) => {
  const [checking, setChecking] = useState(false);
  const [foundUrdu, setFoundUrdu] = useState(false);
  const [settingsOpened, setSettingsOpened] = useState(false);

  const recheckVoices = async () => {
    setChecking(true);
    try {
      const status = await inspectDeviceVoicesAsync(1200);
      setFoundUrdu(status.hasUrduVoice);
      if (status.hasUrduVoice) {
        onVoicesUpdated();
      }
    } finally {
      setChecking(false);
    }
  };

  useEffect(() => {
    if (!isOpen) return;
    void recheckVoices();

    const onResume = () => {
      void recheckVoices();
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        void recheckVoices();
      }
    };

    window.addEventListener("kitabsunoResume", onResume);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("kitabsunoResume", onResume);
      document.removeEventListener("visibilitychange", onVisibility);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="urdu-voice-guide-title"
    >
      <div className="w-full max-w-lg rounded-2xl bg-white dark:bg-[#141922] border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-lg bg-amber-50 dark:bg-amber-900/30 border border-amber-200 dark:border-amber-800 flex items-center justify-center text-amber-700 dark:text-amber-300">
              <Volume2 className="w-4 h-4" />
            </div>
            <h2
              id="urdu-voice-guide-title"
              className="text-sm font-semibold text-slate-900 dark:text-slate-100"
            >
              {t(uiLanguage, "urduVoiceMissingTitle")}
            </h2>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label={t(uiLanguage, "cancel")}
            className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 max-h-[75vh] overflow-y-auto">
          {foundUrdu ? (
            <div className="rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/30 p-3.5 flex items-center gap-3">
              <CheckCircle2 className="w-5 h-5 text-emerald-700 dark:text-emerald-300 shrink-0" />
              <div className="text-xs text-emerald-900 dark:text-emerald-100">
                <p className="font-semibold">
                  Urdu voice detected on your device!
                </p>
                <p className="mt-0.5 font-urdu-nastaliq text-sm leading-loose" dir="rtl">
                  فون میں اردو آواز انسٹال ہو چکی ہے اور آف لائن دستیاب ہے۔
                </p>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <div
                dir="rtl"
                className="rounded-xl border border-amber-200 dark:border-amber-800/70 bg-amber-50/70 dark:bg-amber-950/20 p-3.5 text-right"
              >
                <p className="font-urdu-nastaliq text-base leading-[2.2] text-slate-900 dark:text-slate-100">
                  آف لائن اردو پڑھوانے کے لیے فون میں مفت{" "}
                  <strong>Google Text-to-Speech</strong> کی اردو آواز انسٹال کریں:
                </p>
                <ol className="mt-2 space-y-1.5 text-xs text-slate-700 dark:text-slate-300 font-urdu-nastaliq leading-[2]">
                  <li>۱۔ نیچے بٹن سے <strong>Android TTS Settings</strong> کھولیں۔</li>
                  <li>
                    ۲۔ <strong>Speech Services by Google</strong> کے ساتھ سیٹنگز آئیکون پر ٹیپ کریں۔
                  </li>
                  <li>
                    ۳۔ <strong>Install voice data → Urdu (Pakistan)</strong> ڈاؤن لوڈ کریں۔
                  </li>
                  <li>
                    ۴۔ کتاب سنو میں واپس آئیں — آواز خودکار طور پر چیک ہو جائے گی۔
                  </li>
                </ol>
              </div>

              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 p-3.5 text-xs text-slate-700 dark:text-slate-300 space-y-1.5">
                <p className="font-semibold text-slate-900 dark:text-slate-100">
                  English Steps (100% Free Built-in Android Voice):
                </p>
                <ol className="list-decimal list-inside space-y-1">
                  <li>Tap <strong>Open Android TTS Settings</strong> below.</li>
                  <li>Tap the gear icon next to <strong>Preferred engine (Speech Services by Google)</strong>.</li>
                  <li>Open <strong>Install voice data</strong> and download <strong>Urdu (Pakistan)</strong>.</li>
                  <li>Return to KitabSuno — voices re-check automatically.</li>
                </ol>
              </div>
            </div>
          )}

          {settingsOpened && (
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              After installing Urdu voice data in Android settings, switch back to KitabSuno or tap Re-check Voices.
            </p>
          )}
        </div>

        <div className="px-5 py-3.5 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            disabled={checking}
            onClick={() => void recheckVoices()}
            className="min-h-[40px] px-3.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 flex items-center gap-1.5"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${checking ? "animate-spin" : ""}`}
            />
            <span>Re-check Voices</span>
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                const opened = openDeviceTtsSettings();
                setSettingsOpened(opened || true);
              }}
              className="min-h-[40px] px-4 rounded-lg bg-[#0F766E] hover:bg-[#0D625B] text-white text-xs font-semibold flex items-center gap-1.5"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              <span>{t(uiLanguage, "urduVoiceGuideBtn")}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="min-h-[40px] px-3.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300"
            >
              Done
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
