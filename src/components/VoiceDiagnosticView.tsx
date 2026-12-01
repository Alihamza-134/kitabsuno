import React, { useEffect, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ExternalLink,
  RefreshCw,
  Volume2,
  Wrench,
} from "lucide-react";
import type {
  DeviceVoiceStatus,
  MonolingualCode,
  ReaderSettings,
  UnifiedVoiceOption,
} from "../types/book";
import {
  hasNativeAndroidTts,
  inspectDeviceVoicesAsync,
  openDeviceTtsSettings,
} from "../lib/ttsEngine";

interface VoiceDiagnosticViewProps {
  settings: ReaderSettings;
  onUpdateSettings: (next: Partial<ReaderSettings>) => void;
  onBack: () => void;
  onOpenDeviceSetup?: () => void;
}

const DIAGNOSTIC_PHRASES: Record<MonolingualCode, string> = {
  ur: "یہ کتاب سنو کی خالص آف لائن اردو آواز کا ٹیسٹ ہے۔",
  ar: "هذا اختبار لصوت العربية المدمج على جهازك بدون إنترنت.",
  en: "This is an offline on-device English voice check for KitabSuno.",
};

export const VoiceDiagnosticView: React.FC<VoiceDiagnosticViewProps> = ({
  settings,
  onUpdateSettings,
  onBack,
  onOpenDeviceSetup,
}) => {
  const [voiceStatus, setVoiceStatus] = useState<DeviceVoiceStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [speakingVoice, setSpeakingVoice] = useState<string | null>(null);

  const loadVoices = async () => {
    setLoading(true);
    try {
      const status = await inspectDeviceVoicesAsync(1400);
      setVoiceStatus(status);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadVoices();
    const onResume = () => void loadVoices();
    window.addEventListener("kitabsunoResume", onResume);
    return () => {
      window.removeEventListener("kitabsunoResume", onResume);
    };
  }, []);

  const testVoice = (voice: UnifiedVoiceOption) => {
    const langCode: MonolingualCode =
      voice.languageCode === "ur" ||
      voice.languageCode === "ar" ||
      voice.languageCode === "en"
        ? voice.languageCode
        : "en";
    const phrase = DIAGNOSTIC_PHRASES[langCode];
    setSpeakingVoice(voice.name);

    const nativeBridge = (
      window as unknown as {
        KitabSunoNativeTts?: {
          speak?: (
            id: string,
            text: string,
            lang: string,
            voiceName: string,
            rate: number,
            pitch: number,
            volume: number,
            queueMode: number
          ) => boolean;
          stop?: () => void;
        };
      }
    ).KitabSunoNativeTts;

    if (hasNativeAndroidTts() && nativeBridge?.speak) {
      nativeBridge.stop?.();
      nativeBridge.speak(
        `diag_${Date.now()}`,
        phrase,
        voice.lang,
        voice.name,
        settings.playbackRate,
        settings.pitch,
        settings.volume,
        0
      );
      window.setTimeout(() => setSpeakingVoice(null), 2500);
      return;
    }

    if ("speechSynthesis" in window) {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(phrase);
      u.lang = voice.lang;
      u.rate = settings.playbackRate;
      u.pitch = settings.pitch;
      u.volume = settings.volume;
      const bv = voiceStatus?.browserVoices.find((v) => v.name === voice.name);
      if (bv) u.voice = bv;
      u.onend = () => setSpeakingVoice(null);
      u.onerror = () => setSpeakingVoice(null);
      window.speechSynthesis.speak(u);
    } else {
      setSpeakingVoice(null);
    }
  };

  const renderGroup = (
    title: string,
    code: MonolingualCode | null,
    voices: UnifiedVoiceOption[]
  ) => {
    if (voices.length === 0) return null;
    const selectedName = code ? settings.preferredVoices[code] : undefined;

    return (
      <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#141922] p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            {title} ({voices.length})
          </h3>
          {code && (
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              Tap Select to use for {code.toUpperCase()} speech
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          {voices.map((v) => {
            const isSelected = selectedName === v.name;
            return (
              <div
                key={`${v.name}-${v.lang}`}
                className={`rounded-xl border p-3 flex items-center justify-between gap-2 ${
                  isSelected
                    ? "border-teal-600 bg-teal-50/70 dark:bg-teal-950/30"
                    : "border-slate-200 dark:border-slate-800"
                }`}
              >
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                    {v.name}
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    {v.lang} · {v.isLocal ? "Offline" : "System"}
                  </p>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {code && (
                    <button
                      type="button"
                      onClick={() =>
                        onUpdateSettings({
                          preferredVoices: {
                            ...settings.preferredVoices,
                            [code]: v.name,
                          },
                        })
                      }
                      className={`min-h-[32px] px-2.5 rounded-lg text-[11px] font-medium ${
                        isSelected
                          ? "bg-[#0F766E] text-white"
                          : "border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300"
                      }`}
                    >
                      {isSelected ? "Active" : "Select"}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => testVoice(v)}
                    aria-label={`Test ${v.name}`}
                    className="min-h-[32px] min-w-[32px] flex items-center justify-center rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300"
                  >
                    <Volume2
                      className={`w-3.5 h-3.5 ${
                        speakingVoice === v.name
                          ? "text-[#0F766E] animate-pulse"
                          : ""
                      }`}
                    />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </section>
    );
  };

  return (
    <div className="min-h-screen app-ambient-canvas text-slate-900 dark:text-slate-100">
      <header className="sticky top-0 z-20 border-b border-slate-200/80 dark:border-slate-800 bg-white/85 dark:bg-[#141922]/90 backdrop-blur-md pt-safe">
        <div className="max-w-4xl mx-auto px-4 py-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={onBack}
              className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800"
              aria-label="Back to library"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
            <div>
              <h1 className="text-base font-semibold">
                Device Voices & TTS Diagnostics
              </h1>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                100% Free On-Device Speech ·{" "}
                {voiceStatus?.nativeEngineName || "Detecting..."}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {onOpenDeviceSetup && (
              <button
                type="button"
                onClick={onOpenDeviceSetup}
                className="min-h-[38px] px-3 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-medium flex items-center gap-1.5"
              >
                <Wrench className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Device Setup</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => openDeviceTtsSettings()}
              className="min-h-[38px] px-3 rounded-xl bg-[#0F766E] text-white text-xs font-medium flex items-center gap-1.5"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              <span>Android TTS Settings</span>
            </button>
            <button
              type="button"
              onClick={() => void loadVoices()}
              disabled={loading}
              aria-label="Refresh voices"
              className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-xl border border-slate-300 dark:border-slate-700"
            >
              <RefreshCw
                className={`w-4 h-4 ${loading ? "animate-spin" : ""}`}
              />
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-4xl mx-auto px-4 py-6 space-y-5">
        {voiceStatus && !voiceStatus.hasUrduVoice && (
          <div className="rounded-2xl border border-amber-200 dark:border-amber-800 bg-amber-50/90 dark:bg-amber-950/30 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-amber-700 dark:text-amber-300 shrink-0 mt-0.5" />
              <div className="text-xs space-y-1">
                <p className="font-semibold text-amber-950 dark:text-amber-100">
                  Urdu (ur-PK) Voice Data Not Installed Yet
                </p>
                <p className="text-amber-900/90 dark:text-amber-200">
                  Open Android TTS Settings → Speech Services by Google → Install voice data → Urdu (Pakistan) to speak Urdu offline.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => openDeviceTtsSettings()}
              className="shrink-0 min-h-[38px] px-4 rounded-xl bg-amber-700 hover:bg-amber-800 text-white text-xs font-semibold"
            >
              Open TTS Settings
            </button>
          </div>
        )}

        {voiceStatus && (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {[
              {
                label: "Urdu (ur)",
                ok: voiceStatus.hasUrduVoice,
                count: voiceStatus.urVoices.length,
              },
              {
                label: "Arabic (ar)",
                ok: voiceStatus.hasArabicVoice,
                count: voiceStatus.arVoices.length,
              },
              {
                label: "English (en)",
                ok: voiceStatus.hasEnglishVoice,
                count: voiceStatus.enVoices.length,
              },
            ].map((item) => (
              <div
                key={item.label}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#141922] p-3.5 flex items-center justify-between"
              >
                <div>
                  <p className="text-xs font-semibold">{item.label}</p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    {item.count} installed voice(s)
                  </p>
                </div>
                {item.ok ? (
                  <CheckCircle2 className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
                ) : (
                  <AlertTriangle className="w-5 h-5 text-amber-600 dark:text-amber-400" />
                )}
              </div>
            ))}
          </div>
        )}

        {voiceStatus &&
          renderGroup("Urdu Voices (Priority)", "ur", voiceStatus.urVoices)}
        {voiceStatus &&
          renderGroup("Arabic Voices", "ar", voiceStatus.arVoices)}
        {voiceStatus &&
          renderGroup("English Voices", "en", voiceStatus.enVoices)}
        {voiceStatus &&
          renderGroup("Other Installed Voices", null, voiceStatus.otherVoices)}
      </main>
    </div>
  );
};
