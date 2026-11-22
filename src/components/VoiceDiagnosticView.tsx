import React, { useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  Check,
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  Search,
  Square,
  Volume2,
} from "lucide-react";
import type { DeviceVoiceStatus, ReaderSettings } from "../types/book";
import { inspectDeviceVoices, previewAiVoice } from "../lib/ttsEngine";

interface VoiceDiagnosticViewProps {
  settings: ReaderSettings;
  onUpdateSettings: (next: ReaderSettings) => void;
  onBack: () => void;
}

type LangFilter = "all" | "ur" | "ar" | "en";

const SAMPLE_PHRASES: Record<Exclude<LangFilter, "all">, string> = {
  ur: "کتابوں سے دوستی انسان کے ذہن کو روشن کرتی ہے۔",
  ar: "القراءة نافذةٌ واسعةٌ يطلُّ منها الإنسان على الحكمة.",
  en: "KitabSuno reads multilingual books with clear pronunciation.",
};

export const VoiceDiagnosticView: React.FC<VoiceDiagnosticViewProps> = ({
  settings,
  onUpdateSettings,
  onBack,
}) => {
  const [voiceStatus, setVoiceStatus] = useState<DeviceVoiceStatus>(() =>
    inspectDeviceVoices()
  );
  const [langFilter, setLangFilter] = useState<LangFilter>("all");
  const [search, setSearch] = useState("");
  const [testPhrase, setTestPhrase] = useState(SAMPLE_PHRASES.ur);
  const [speakingVoiceName, setSpeakingVoiceName] = useState<string | null>(
    null
  );
  const [boundarySupportMap, setBoundarySupportMap] = useState<
    Record<string, boolean>
  >({});
  const [diagMessage, setDiagMessage] = useState<string | null>(null);
  const [testingCloudUrdu, setTestingCloudUrdu] = useState(false);

  const refreshVoices = () => {
    setVoiceStatus(inspectDeviceVoices());
  };

  useEffect(() => {
    refreshVoices();
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.addEventListener("voiceschanged", refreshVoices);
      return () => {
        window.speechSynthesis.removeEventListener(
          "voiceschanged",
          refreshVoices
        );
        try {
          window.speechSynthesis.cancel();
        } catch {
          // Ignore
        }
      };
    }
  }, []);

  const googleUrduVoices = useMemo(
    () =>
      voiceStatus.urVoices.filter(
        (v) =>
          v.name.toLowerCase().includes("google") ||
          v.voiceURI.toLowerCase().includes("google")
      ),
    [voiceStatus.urVoices]
  );

  const primaryUrduVoice = googleUrduVoices[0] || voiceStatus.urVoices[0] || null;

  const filteredVoices = useMemo(() => {
    let list = voiceStatus.allVoices;
    if (langFilter !== "all") {
      list = list.filter((v) =>
        v.lang.toLowerCase().startsWith(langFilter)
      );
    }
    if (search.trim()) {
      const q = search.toLowerCase();
      list = list.filter(
        (v) =>
          v.name.toLowerCase().includes(q) || v.lang.toLowerCase().includes(q)
      );
    }
    // Put Urdu and Arabic voices near top when viewing All
    return [...list].sort((a, b) => {
      const rank = (lang: string) => {
        const l = lang.toLowerCase();
        if (l.startsWith("ur")) return 0;
        if (l.startsWith("ar")) return 1;
        if (l.startsWith("en")) return 2;
        return 3;
      };
      return rank(a.lang) - rank(b.lang) || a.name.localeCompare(b.name);
    });
  }, [voiceStatus.allVoices, langFilter, search]);

  const stopSystemSpeech = () => {
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore
      }
    }
    setSpeakingVoiceName(null);
  };

  const handleTestSystemVoice = (
    voice: SpeechSynthesisVoice,
    overrideText?: string
  ) => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) {
      setDiagMessage("Web Speech API is not supported in this browser.");
      return;
    }

    if (speakingVoiceName === voice.name) {
      stopSystemSpeech();
      return;
    }

    setDiagMessage(null);
    const synth = window.speechSynthesis;
    try {
      synth.cancel();
    } catch {
      // Ignore
    }

    const langPrefix = voice.lang.slice(0, 2).toLowerCase();
    const defaultText =
      langPrefix === "ur"
        ? SAMPLE_PHRASES.ur
        : langPrefix === "ar"
          ? SAMPLE_PHRASES.ar
          : SAMPLE_PHRASES.en;
    const textToSpeak = (overrideText ?? testPhrase).trim() || defaultText;

    const utterance = new SpeechSynthesisUtterance(textToSpeak);
    utterance.voice = voice;
    utterance.lang = voice.lang;
    utterance.rate = settings.playbackRate || 1.0;

    let sawBoundary = false;
    utterance.onboundary = (e) => {
      if (!e.name || e.name === "word") {
        sawBoundary = true;
        setBoundarySupportMap((prev) => ({ ...prev, [voice.name]: true }));
      }
    };
    utterance.onend = () => {
      if (!sawBoundary) {
        setBoundarySupportMap((prev) => ({
          ...prev,
          [voice.name]: prev[voice.name] ?? false,
        }));
      }
      setSpeakingVoiceName((curr) => (curr === voice.name ? null : curr));
    };
    utterance.onerror = (ev) => {
      setSpeakingVoiceName((curr) => (curr === voice.name ? null : curr));
      if (ev.error !== "canceled" && ev.error !== "interrupted") {
        setDiagMessage(`Voice "${voice.name}" reported error: ${ev.error}`);
      }
    };

    setSpeakingVoiceName(voice.name);
    window.setTimeout(() => synth.speak(utterance), 35);
  };

  const handleTestCloudUrdu = async () => {
    setDiagMessage(null);
    setTestingCloudUrdu(true);
    try {
      await previewAiVoice(
        settings.preferredAiVoices?.ur || settings.studioVoice,
        settings.cloudTtsProvider || "auto",
        SAMPLE_PHRASES.ur
      );
    } catch (err) {
      setDiagMessage(
        err instanceof Error ? err.message : "Cloud Urdu voice test failed."
      );
    } finally {
      setTestingCloudUrdu(false);
    }
  };

  const isPreferredVoice = (v: SpeechSynthesisVoice): boolean => {
    const l = v.lang.toLowerCase();
    if (l.startsWith("ur")) return settings.preferredVoices.ur === v.name;
    if (l.startsWith("ar")) return settings.preferredVoices.ar === v.name;
    if (l.startsWith("en")) return settings.preferredVoices.en === v.name;
    return false;
  };

  const handleSetDefaultVoice = (v: SpeechSynthesisVoice) => {
    const l = v.lang.toLowerCase();
    const key = l.startsWith("ur")
      ? "ur"
      : l.startsWith("ar")
        ? "ar"
        : l.startsWith("en")
          ? "en"
          : null;
    if (!key) return;
    onUpdateSettings({
      ...settings,
      preferredVoices: {
        ...settings.preferredVoices,
        [key]: v.name,
      },
    });
  };

  return (
    <div className="space-y-5">
      {/* Sub-page Header */}
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => {
            stopSystemSpeech();
            onBack();
          }}
          className="min-h-[44px] px-2 -ml-2 rounded-xl flex items-center gap-1.5 text-sm font-medium text-zinc-700 dark:text-slate-300 hover:bg-zinc-100 dark:hover:bg-slate-800"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Back to Settings</span>
        </button>

        <button
          type="button"
          onClick={refreshVoices}
          className="min-h-[40px] px-3 rounded-xl border border-zinc-200 dark:border-slate-700 text-xs font-medium flex items-center gap-1.5 hover:bg-zinc-100 dark:hover:bg-slate-800"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>Refresh</span>
        </button>
      </div>

      <div>
        <h3 className="text-base font-semibold">Voice Diagnostic</h3>
        <p className="text-xs text-zinc-500 dark:text-slate-400">
          Verify Google Urdu TTS installation and test available system voices.
        </p>
      </div>

      {/* Google Urdu TTS Verification Card */}
      <section className="rounded-2xl border border-zinc-200 dark:border-slate-800 bg-zinc-50/70 dark:bg-[#0C0F12] p-4 space-y-3">
        <div className="flex items-start gap-3">
          {googleUrduVoices.length > 0 || voiceStatus.hasUrduVoice ? (
            <CheckCircle2 className="w-5 h-5 text-teal-700 dark:text-teal-400 shrink-0 mt-0.5" />
          ) : (
            <AlertTriangle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
          )}
          <div className="space-y-1 flex-1 min-w-0">
            <div className="text-sm font-semibold">
              {googleUrduVoices.length > 0
                ? "Google Urdu TTS Installed"
                : voiceStatus.hasUrduVoice
                  ? "System Urdu Voice Detected"
                  : "Google Urdu TTS Not Installed on Device"}
            </div>
            <p className="text-xs text-zinc-600 dark:text-slate-400 leading-relaxed">
              {primaryUrduVoice
                ? `Detected: ${primaryUrduVoice.name} (${primaryUrduVoice.lang}). Tap below to verify pronunciation.`
                : "No offline Urdu voice was reported by this device's Speech Synthesis engine. KitabSuno's built-in Cloud Natural Voice handles Urdu automatically, or you can install Google Urdu TTS on Android."}
            </p>
          </div>
        </div>

        {/* Summary Counters */}
        <div className="grid grid-cols-3 gap-2 pt-2 border-t border-zinc-200/80 dark:border-slate-800 text-xs">
          <div>
            <div className="text-zinc-500 dark:text-slate-400">Urdu OS</div>
            <div className="font-semibold font-mono-tabular">
              {voiceStatus.urVoices.length}
            </div>
          </div>
          <div>
            <div className="text-zinc-500 dark:text-slate-400">Arabic OS</div>
            <div className="font-semibold font-mono-tabular">
              {voiceStatus.arVoices.length}
            </div>
          </div>
          <div>
            <div className="text-zinc-500 dark:text-slate-400">Total OS</div>
            <div className="font-semibold font-mono-tabular">
              {voiceStatus.allVoices.length}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 pt-1">
          {primaryUrduVoice && (
            <button
              type="button"
              onClick={() =>
                handleTestSystemVoice(primaryUrduVoice, SAMPLE_PHRASES.ur)
              }
              className="min-h-[40px] px-3.5 rounded-xl bg-teal-700 hover:bg-teal-800 dark:bg-teal-400 dark:text-zinc-950 text-white text-xs font-semibold flex items-center gap-1.5"
            >
              {speakingVoiceName === primaryUrduVoice.name ? (
                <Square className="w-3.5 h-3.5 fill-current" />
              ) : (
                <Volume2 className="w-3.5 h-3.5" />
              )}
              <span>
                {speakingVoiceName === primaryUrduVoice.name
                  ? "Stop Urdu Test"
                  : "Test Google Urdu TTS"}
              </span>
            </button>
          )}

          <button
            type="button"
            disabled={testingCloudUrdu}
            onClick={handleTestCloudUrdu}
            className="min-h-[40px] px-3.5 rounded-xl border border-zinc-300 dark:border-slate-700 bg-white dark:bg-[#151A20] text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50"
          >
            <Volume2 className="w-3.5 h-3.5 text-teal-700 dark:text-teal-400" />
            <span>
              {testingCloudUrdu
                ? "Testing Cloud Urdu..."
                : "Test Built-in Cloud Urdu"}
            </span>
          </button>
        </div>

        {!voiceStatus.hasUrduVoice && (
          <div className="pt-2 border-t border-zinc-200/80 dark:border-slate-800 text-[11px] text-zinc-600 dark:text-slate-400 space-y-1">
            <div className="font-semibold text-zinc-700 dark:text-slate-300">
              How to install offline Google Urdu TTS (Android):
            </div>
            <p>
              1. Open Android <strong>Settings → System / Accessibility → Text-to-speech output</strong>
            </p>
            <p>
              2. Select <strong>Speech Services by Google</strong> → tap the gear icon → <strong>Install voice data</strong>
            </p>
            <p>
              3. Download <strong>Urdu (Pakistan)</strong> or <strong>Urdu (India)</strong>, then tap <strong>Refresh</strong> above.
            </p>
          </div>
        )}
      </section>

      {diagMessage && (
        <div className="p-3 rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 text-xs text-amber-900 dark:text-amber-200">
          {diagMessage}
        </div>
      )}

      {/* System Voice Tester */}
      <section className="space-y-3">
        <div className="space-y-1.5">
          <label className="block text-xs font-medium text-zinc-600 dark:text-slate-400">
            Test Sentence
          </label>
          <input
            type="text"
            dir="auto"
            value={testPhrase}
            onChange={(e) => setTestPhrase(e.target.value)}
            className="w-full min-h-[42px] px-3 rounded-xl border border-zinc-200 dark:border-slate-700 bg-zinc-50 dark:bg-[#0C0F12] text-xs sm:text-sm"
          />
        </div>

        <div className="flex flex-col sm:flex-row gap-2">
          <div className="grid grid-cols-4 gap-1 p-1 rounded-xl bg-zinc-100 dark:bg-slate-800/80">
            {(
              [
                { id: "all", label: "All" },
                { id: "ur", label: "Urdu" },
                { id: "ar", label: "Arabic" },
                { id: "en", label: "English" },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  setLangFilter(tab.id);
                  if (tab.id !== "all") {
                    setTestPhrase(SAMPLE_PHRASES[tab.id]);
                  }
                }}
                className={`min-h-[36px] px-2.5 rounded-lg text-xs font-medium transition-colors ${
                  langFilter === tab.id
                    ? "bg-white dark:bg-slate-900 shadow-xs text-zinc-900 dark:text-white"
                    : "text-zinc-600 dark:text-slate-400"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="relative flex-1">
            <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter voices..."
              className="w-full min-h-[42px] pl-8 pr-3 rounded-xl border border-zinc-200 dark:border-slate-700 bg-zinc-50 dark:bg-[#0C0F12] text-xs"
            />
          </div>
        </div>

        {filteredVoices.length === 0 ? (
          <div className="rounded-xl border border-dashed border-zinc-300 dark:border-slate-800 p-6 text-center text-xs text-zinc-500 dark:text-slate-400">
            No matching system voices found on this device.
          </div>
        ) : (
          <div className="space-y-1.5 max-h-64 overflow-y-auto pr-0.5">
            {filteredVoices.map((v) => {
              const isSpeaking = speakingVoiceName === v.name;
              const isDefault = isPreferredVoice(v);
              const l = v.lang.toLowerCase();
              const canSetDefault =
                l.startsWith("ur") || l.startsWith("ar") || l.startsWith("en");
              const boundaryInfo = boundarySupportMap[v.name];

              return (
                <div
                  key={`${v.name}-${v.lang}`}
                  className="rounded-xl border border-zinc-200 dark:border-slate-800 bg-white dark:bg-[#0C0F12] px-3 py-2.5 flex items-center justify-between gap-2"
                >
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-semibold truncate">
                      {v.name}
                    </div>
                    <div className="text-[11px] text-zinc-500 dark:text-slate-400 flex flex-wrap items-center gap-1.5">
                      <span className="font-mono-tabular">{v.lang}</span>
                      <span aria-hidden="true">·</span>
                      <span>{v.localService ? "Offline" : "Network"}</span>
                      {boundaryInfo !== undefined && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>
                            {boundaryInfo ? "Word-sync OK" : "Timed sync"}
                          </span>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {canSetDefault && (
                      <button
                        type="button"
                        onClick={() => handleSetDefaultVoice(v)}
                        className={`min-h-[36px] px-2.5 rounded-lg text-[11px] font-medium flex items-center gap-1 border transition-colors ${
                          isDefault
                            ? "border-teal-600 bg-teal-50 dark:bg-teal-950/35 text-teal-800 dark:text-teal-300"
                            : "border-zinc-200 dark:border-slate-700 text-zinc-600 dark:text-slate-300 hover:bg-zinc-100 dark:hover:bg-slate-800"
                        }`}
                      >
                        {isDefault && <Check className="w-3 h-3" />}
                        <span>{isDefault ? "Default" : "Use"}</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => handleTestSystemVoice(v)}
                      aria-label={`Test ${v.name}`}
                      className={`min-h-[36px] px-3 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors ${
                        isSpeaking
                          ? "bg-zinc-900 text-white dark:bg-slate-100 dark:text-zinc-950"
                          : "bg-teal-700 hover:bg-teal-800 text-white dark:bg-teal-400 dark:text-zinc-950"
                      }`}
                    >
                      {isSpeaking ? (
                        <Square className="w-3 h-3 fill-current" />
                      ) : (
                        <Volume2 className="w-3.5 h-3.5" />
                      )}
                      <span>{isSpeaking ? "Stop" : "Test"}</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
};
