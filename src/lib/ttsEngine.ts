import type {
  DeviceVoiceStatus,
  MonolingualCode,
  ReaderSettings,
  SentenceChunk,
  TtsScriptSegment,
} from "../types/book";
import {
  buildDeviceTtsSegments,
  sliceTtsSegmentsFromWord,
} from "./textProcessor";
import {
  isStrictLocalPrivacyEnabled,
  loadCachedTtsAudio,
  saveCachedTtsAudio,
} from "./storage";
import {
  getLanguageTimingFactor,
  recordMistakeRecovery,
  updateLanguageTimingFactor,
} from "./adaptiveLearning";
import {
  ApiHtmlFallbackError,
  isNativeCapacitorApp,
  parseJsonResponseSafely,
  probeBuiltinCloudServer,
  resolveApiUrl,
} from "./apiClient";

interface NativeAndroidTtsBridge {
  isSupported?: () => boolean;
  hasLanguage?: (langTag: string) => boolean;
  getStatusJson?: () => string;
  speak?: (
    utteranceId: string,
    text: string,
    langTag: string,
    rate: number
  ) => boolean;
  stop?: () => void;
}

interface NativeTtsEventPayload {
  type?: "start" | "range" | "done" | "error";
  utteranceId?: string;
  start?: number;
  end?: number;
  message?: string;
}

let failedTtsApiUrl: string | null = null;
let nativeTtsActiveListener: ((ev: NativeTtsEventPayload) => void) | null =
  null;

export function resetServerTtsFallbackCache(): void {
  failedTtsApiUrl = null;
}

function getNativeAndroidTtsBridge(): NativeAndroidTtsBridge | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    KitabSunoNativeTts?: NativeAndroidTtsBridge;
    __kitabsunoNativeTtsEvent?: (ev: NativeTtsEventPayload) => void;
  };
  if (w.KitabSunoNativeTts && !w.__kitabsunoNativeTtsEvent) {
    w.__kitabsunoNativeTtsEvent = (ev: NativeTtsEventPayload) => {
      nativeTtsActiveListener?.(ev);
    };
  }
  return w.KitabSunoNativeTts || null;
}

export function isNativeAndroidTtsAvailable(): boolean {
  const bridge = getNativeAndroidTtsBridge();
  if (!bridge) return false;
  try {
    return typeof bridge.isSupported === "function"
      ? Boolean(bridge.isSupported())
      : true;
  } catch {
    return false;
  }
}

export function getNativeAndroidTtsStatus(): {
  ready: boolean;
  engine: string;
  languages: string[];
} {
  const bridge = getNativeAndroidTtsBridge();
  if (!bridge) return { ready: false, engine: "", languages: [] };
  try {
    if (typeof bridge.getStatusJson === "function") {
      const parsed = JSON.parse(bridge.getStatusJson() || "{}") as {
        ready?: boolean;
        engine?: string;
        languages?: string[];
      };
      return {
        ready: Boolean(parsed.ready),
        engine: String(parsed.engine || ""),
        languages: Array.isArray(parsed.languages) ? parsed.languages : [],
      };
    }
    return {
      ready: Boolean(bridge.isSupported?.()),
      engine: "Android TextToSpeech",
      languages: [],
    };
  } catch {
    return { ready: false, engine: "", languages: [] };
  }
}

export function hasNativeAndroidTtsLanguage(lang: MonolingualCode): boolean {
  const bridge = getNativeAndroidTtsBridge();
  if (!bridge || !isNativeAndroidTtsAvailable()) return false;
  try {
    if (typeof bridge.hasLanguage === "function") {
      return Boolean(bridge.hasLanguage(getBcp47ForLanguage(lang)));
    }
    return true;
  } catch {
    return false;
  }
}

// 44-byte silent WAV data URL used to synchronously unlock HTMLAudioElement on mobile taps
const SILENT_WAV_DATA_URL =
  "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA";

let sharedAudioContext: AudioContext | null = null;

function getOrCreateAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  if (sharedAudioContext && sharedAudioContext.state !== "closed") {
    return sharedAudioContext;
  }
  const Ctx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!Ctx) return null;
  try {
    sharedAudioContext = new Ctx();
    return sharedAudioContext;
  } catch {
    return null;
  }
}

export function unlockSharedAudioContextSync(): AudioContext | null {
  const ctx = getOrCreateAudioContext();
  if (!ctx) return null;
  try {
    if (ctx.state === "suspended") {
      void ctx.resume().catch(() => {});
    }
    const buf = ctx.createBuffer(1, 1, 22050);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(ctx.destination);
    src.start(0);
  } catch {
    // Non-fatal if AudioContext unlock fails
  }
  return ctx;
}

export function inspectDeviceVoices(): DeviceVoiceStatus {
  const synth =
    typeof window !== "undefined" && "speechSynthesis" in window
      ? window.speechSynthesis
      : null;
  let allVoices: SpeechSynthesisVoice[] = [];
  if (synth) {
    try {
      allVoices = synth.getVoices() || [];
    } catch {
      allVoices = [];
    }
  }

  const urVoices = allVoices.filter((v) =>
    v.lang.toLowerCase().startsWith("ur")
  );
  const arVoices = allVoices.filter((v) =>
    v.lang.toLowerCase().startsWith("ar")
  );
  const enVoices = allVoices.filter((v) =>
    v.lang.toLowerCase().startsWith("en")
  );

  const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
  const isAndroid = /Android/i.test(ua);
  const isIOS = /iPhone|iPad|iPod/i.test(ua);

  const nativeStatus = getNativeAndroidTtsStatus();
  const nativeHasUr =
    nativeStatus.ready &&
    (nativeStatus.languages.some((l) => l.toLowerCase().startsWith("ur")) ||
      hasNativeAndroidTtsLanguage("ur"));
  const nativeHasAr =
    nativeStatus.ready &&
    (nativeStatus.languages.some((l) => l.toLowerCase().startsWith("ar")) ||
      hasNativeAndroidTtsLanguage("ar"));
  const nativeHasEn =
    nativeStatus.ready &&
    (nativeStatus.languages.some((l) => l.toLowerCase().startsWith("en")) ||
      hasNativeAndroidTtsLanguage("en"));

  return {
    urVoices,
    arVoices,
    enVoices,
    allVoices,
    hasUrduVoice: urVoices.length > 0 || nativeHasUr,
    hasArabicVoice: arVoices.length > 0 || nativeHasAr,
    hasEnglishVoice: enVoices.length > 0 || nativeHasEn,
    isAndroid,
    isIOS,
  };
}

/**
 * Mobile browsers (especially Android Chrome / PWA) often return an empty array on the first
 * synchronous getVoices() call and populate voices asynchronously without always firing voiceschanged.
 */
export async function inspectDeviceVoicesAsync(
  timeoutMs = 1100
): Promise<DeviceVoiceStatus> {
  const initial = inspectDeviceVoices();
  if (
    initial.allVoices.length > 0 ||
    typeof window === "undefined" ||
    !("speechSynthesis" in window)
  ) {
    return initial;
  }

  return await new Promise<DeviceVoiceStatus>((resolve) => {
    let settled = false;
    const synth = window.speechSynthesis;

    const finish = () => {
      if (settled) return;
      settled = true;
      try {
        synth.removeEventListener("voiceschanged", onVoicesChanged);
      } catch {
        // Ignore
      }
      window.clearInterval(pollId);
      window.clearTimeout(timerId);
      resolve(inspectDeviceVoices());
    };

    const onVoicesChanged = () => {
      if (inspectDeviceVoices().allVoices.length > 0) {
        finish();
      }
    };

    try {
      synth.addEventListener("voiceschanged", onVoicesChanged);
    } catch {
      // Ignore
    }

    const pollId = window.setInterval(() => {
      if (inspectDeviceVoices().allVoices.length > 0) {
        finish();
      }
    }, 150);

    const timerId = window.setTimeout(finish, timeoutMs);
  });
}

export function pickVoiceForLanguage(
  lang: MonolingualCode,
  status: DeviceVoiceStatus,
  preferredMap: ReaderSettings["preferredVoices"]
): SpeechSynthesisVoice | null {
  const preferredName = preferredMap[lang];
  if (preferredName) {
    const found = status.allVoices.find((v) => v.name === preferredName);
    if (found) return found;
  }

  if (lang === "ur") {
    return (
      status.urVoices.find((v) => v.lang.toLowerCase().includes("pk")) ||
      status.urVoices[0] ||
      null
    );
  }
  if (lang === "ar") {
    return (
      status.arVoices.find((v) => v.lang.toLowerCase().includes("sa")) ||
      status.arVoices[0] ||
      null
    );
  }
  return (
    status.enVoices.find((v) => v.default) ||
    status.enVoices.find((v) => v.lang.toLowerCase() === "en-us") ||
    status.enVoices[0] ||
    null
  );
}

export function getBcp47ForLanguage(lang: MonolingualCode): string {
  switch (lang) {
    case "ur":
      return "ur-PK";
    case "ar":
      return "ar-SA";
    case "en":
      return "en-US";
  }
}

function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function fetchTtsAudioPayload(body: Record<string, unknown>): Promise<{
  bytes: Uint8Array;
  mimeType: string;
  provider?: string;
}> {
  if (isNativeCapacitorApp()) {
    const serverProbe = await probeBuiltinCloudServer();
    if (!serverProbe.connected) {
      throw new ApiHtmlFallbackError(
        "Using your Android phone's built-in Text-to-Speech offline."
      );
    }
  }
  const apiUrl = resolveApiUrl("/api/tts");
  const isCrossOrigin = apiUrl.startsWith("http");
  const controller = new AbortController();
  const timerId = window.setTimeout(() => controller.abort(), 16000);
  try {
    const response = await fetch(apiUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: isCrossOrigin ? "omit" : "same-origin",
      signal: controller.signal,
      body: JSON.stringify(body),
    });

    const data = await parseJsonResponseSafely<{
      audioBase64?: string;
      mimeType?: string;
      provider?: string;
      error?: string;
    }>(response, "App Voice");

    if (!response.ok || !data.audioBase64) {
      throw new Error(data?.error || `App Voice failed (${response.status}).`);
    }

    failedTtsApiUrl = null;
    return {
      bytes: base64ToUint8Array(data.audioBase64),
      mimeType: data.mimeType || "audio/mpeg",
      provider: data.provider,
    };
  } catch (err) {
    if (err instanceof ApiHtmlFallbackError) {
      failedTtsApiUrl = apiUrl;
    }
    throw err;
  } finally {
    window.clearTimeout(timerId);
  }
}

export interface TtsCallbacks {
  onPositionChange: (sentenceIndex: number, wordIndexInSentence: number) => void;
  onPlayStateChange: (isPlaying: boolean) => void;
  onLoadingAudioChange: (isLoading: boolean) => void;
  onNotice: (notice: string | null) => void;
  onFallbackToDevice?: (reason: string) => void;
  onFinishedBook: () => void;
}

interface CachedAudioEntry {
  bytes: ArrayBuffer;
  mimeType: string;
  objectUrl?: string;
}

export class HybridTtsController {
  private sentences: SentenceChunk[] = [];
  private settings: ReaderSettings;
  private callbacks: TtsCallbacks;

  private isPlaying = false;
  private currentSentenceIdx = 0;
  private currentWordIdx = 0;
  private runToken = 0;

  // Device speech state
  private boundaryObserved = false;
  private fallbackTimer: number | null = null;
  private calibrationFactor = 1.0;

  // App Built-in Audio playback state (single pre-unlocked AudioContext + HTMLAudioElement)
  private sharedAudio: HTMLAudioElement | null = null;
  private sharedAudioUnlocked = false;
  private activeSourceNode: AudioBufferSourceNode | null = null;
  private rafId: number | null = null;
  private audioCache = new Map<string, CachedAudioEntry>();
  private pendingFetches = new Map<string, Promise<CachedAudioEntry>>();
  private activeNativeUtteranceId: string | null = null;

  constructor(settings: ReaderSettings, callbacks: TtsCallbacks) {
    this.settings = settings;
    this.callbacks = callbacks;
  }

  /**
   * Must be called synchronously inside a user tap/click handler so mobile browsers
   * (Android Chrome, iOS Safari, PWAs) never block playback after async network fetches.
   */
  public unlockAudioFromGesture(): void {
    unlockSharedAudioContextSync();

    if (typeof window !== "undefined" && !this.sharedAudio) {
      try {
        const el = new Audio();
        el.setAttribute("playsinline", "true");
        el.preload = "auto";
        this.sharedAudio = el;
      } catch {
        // Ignore
      }
    }

    if (this.sharedAudio && !this.sharedAudioUnlocked) {
      try {
        this.sharedAudio.muted = true;
        this.sharedAudio.src = SILENT_WAV_DATA_URL;
        const p = this.sharedAudio.play();
        if (p && typeof p.then === "function") {
          p.then(() => {
            if (this.sharedAudio) {
              this.sharedAudio.pause();
              this.sharedAudio.currentTime = 0;
              this.sharedAudio.muted = false;
              this.sharedAudioUnlocked = true;
            }
          }).catch(() => {
            if (this.sharedAudio) {
              this.sharedAudio.muted = false;
            }
          });
        } else {
          this.sharedAudio.muted = false;
          this.sharedAudioUnlocked = true;
        }
      } catch {
        if (this.sharedAudio) {
          this.sharedAudio.muted = false;
        }
      }
    }
  }

  private cacheMemoryAudio(key: string, entry: CachedAudioEntry): void {
    if (this.audioCache.size >= 60 && !this.audioCache.has(key)) {
      const oldestKey = this.audioCache.keys().next().value;
      if (oldestKey) {
        const oldest = this.audioCache.get(oldestKey);
        this.audioCache.delete(oldestKey);
        if (oldest?.objectUrl) URL.revokeObjectURL(oldest.objectUrl);
      }
    }
    this.audioCache.set(key, entry);
  }

  public setSentences(sentences: SentenceChunk[]): void {
    this.sentences = sentences;
  }

  public updateSettings(next: ReaderSettings): void {
    const rateChanged = next.playbackRate !== this.settings.playbackRate;
    const modeChanged = next.voiceMode !== this.settings.voiceMode;
    const providerChanged =
      (next.cloudTtsProvider || "auto") !==
      (this.settings.cloudTtsProvider || "auto");
    const voiceChanged =
      next.studioVoice !== this.settings.studioVoice ||
      JSON.stringify(next.preferredAiVoices) !==
        JSON.stringify(this.settings.preferredAiVoices) ||
      JSON.stringify(next.preferredVoices) !==
        JSON.stringify(this.settings.preferredVoices);

    this.settings = next;

    if (this.sharedAudio && !this.sharedAudio.paused) {
      this.sharedAudio.playbackRate = next.playbackRate;
    }

    if (
      this.isPlaying &&
      (rateChanged || modeChanged || providerChanged || voiceChanged)
    ) {
      const sIdx = this.currentSentenceIdx;
      const wIdx = this.currentWordIdx;
      this.playFrom(sIdx, wIdx);
    }
  }

  public getPosition(): { sentenceIndex: number; wordIndexInSentence: number } {
    return {
      sentenceIndex: this.currentSentenceIdx,
      wordIndexInSentence: this.currentWordIdx,
    };
  }

  public setCursorSilently(
    sentenceIndex: number,
    wordIndexInSentence: number
  ): void {
    this.currentSentenceIdx = Math.max(
      0,
      Math.min(sentenceIndex, Math.max(0, this.sentences.length - 1))
    );
    const sentence = this.sentences[this.currentSentenceIdx];
    this.currentWordIdx = sentence
      ? Math.max(
          0,
          Math.min(wordIndexInSentence, Math.max(0, sentence.words.length - 1))
        )
      : 0;
    this.callbacks.onPositionChange(
      this.currentSentenceIdx,
      this.currentWordIdx
    );
  }

  public playFrom(sentenceIndex: number, wordIndexInSentence = 0): void {
    if (this.sentences.length === 0) return;

    this.unlockAudioFromGesture();
    this.stopInternal(false);
    this.runToken++;
    const activeToken = this.runToken;

    this.currentSentenceIdx = Math.max(
      0,
      Math.min(sentenceIndex, this.sentences.length - 1)
    );
    const sentence = this.sentences[this.currentSentenceIdx];
    this.currentWordIdx = Math.max(
      0,
      Math.min(wordIndexInSentence, Math.max(0, sentence.words.length - 1))
    );

    this.isPlaying = true;
    this.callbacks.onPlayStateChange(true);
    this.callbacks.onNotice(null);
    this.callbacks.onPositionChange(
      this.currentSentenceIdx,
      this.currentWordIdx
    );

    this.speakCurrentSentence(activeToken);
  }

  public togglePlayPause(): void {
    if (this.isPlaying) {
      this.pause();
    } else {
      this.unlockAudioFromGesture();
      this.playFrom(this.currentSentenceIdx, this.currentWordIdx);
    }
  }

  public pause(): void {
    this.stopInternal(true);
  }

  public stop(): void {
    this.stopInternal(true);
  }

  public async prefetchSentences(
    sentences: SentenceChunk[],
    onProgress?: (done: number, total: number) => void
  ): Promise<{ cached: number; total: number }> {
    const valid = sentences.filter((s) => s.text.trim().length > 0);
    let done = 0;
    let cached = 0;
    for (const s of valid) {
      try {
        const segs = sliceTtsSegmentsFromWord(s, 0);
        await this.getStudioAudioEntry(s.text, s.language, segs);
        cached++;
      } catch {
        // Continue caching remaining sentences
      } finally {
        done++;
        onProgress?.(done, valid.length);
      }
    }
    return { cached, total: valid.length };
  }

  public skipSeconds(deltaSeconds: number): void {
    if (this.sentences.length === 0) return;

    const wasPlaying = this.isPlaying;
    if (wasPlaying) {
      this.unlockAudioFromGesture();
    }
    const rate = this.settings.playbackRate || 1;
    let remainingDelta = deltaSeconds * rate;

    let sIdx = this.currentSentenceIdx;
    let wIdx = this.currentWordIdx;

    if (remainingDelta > 0) {
      while (remainingDelta > 0 && sIdx < this.sentences.length) {
        const sent = this.sentences[sIdx];
        const word = sent.words[wIdx];
        const startWeight = word ? word.cumWeightStart : 0;
        const secPerWeight = sent.estimatedDurationSec / sent.totalWeight;
        const remainingInSentence =
          (sent.totalWeight - startWeight) * secPerWeight;

        if (remainingDelta < remainingInSentence) {
          const targetWeight = startWeight + remainingDelta / secPerWeight;
          const foundIdx = sent.words.findIndex(
            (w) => w.cumWeightEnd >= targetWeight
          );
          wIdx = foundIdx >= 0 ? foundIdx : sent.words.length - 1;
          remainingDelta = 0;
        } else {
          remainingDelta -= remainingInSentence;
          if (sIdx + 1 < this.sentences.length) {
            sIdx++;
            wIdx = 0;
          } else {
            wIdx = sent.words.length - 1;
            remainingDelta = 0;
          }
        }
      }
    } else {
      let backDelta = Math.abs(remainingDelta);
      while (backDelta > 0 && sIdx >= 0) {
        const sent = this.sentences[sIdx];
        const word = sent.words[wIdx];
        const currentWeight = word ? word.cumWeightStart : sent.totalWeight;
        const secPerWeight = sent.estimatedDurationSec / sent.totalWeight;
        const elapsedInSentence = currentWeight * secPerWeight;

        if (backDelta <= elapsedInSentence) {
          const targetWeight = Math.max(
            0,
            currentWeight - backDelta / secPerWeight
          );
          const foundIdx = sent.words.findIndex(
            (w) => w.cumWeightEnd >= targetWeight
          );
          wIdx = foundIdx >= 0 ? foundIdx : 0;
          backDelta = 0;
        } else {
          backDelta -= elapsedInSentence;
          if (sIdx > 0) {
            sIdx--;
            wIdx = Math.max(0, this.sentences[sIdx].words.length - 1);
          } else {
            wIdx = 0;
            backDelta = 0;
          }
        }
      }
    }

    if (wasPlaying) {
      this.playFrom(sIdx, wIdx);
    } else {
      this.setCursorSilently(sIdx, wIdx);
    }
  }

  public dispose(): void {
    this.stopInternal(true);
    for (const entry of this.audioCache.values()) {
      if (entry.objectUrl) URL.revokeObjectURL(entry.objectUrl);
    }
    this.audioCache.clear();
    this.sharedAudio = null;
  }

  private stopInternal(emitState: boolean): void {
    this.runToken++;
    this.isPlaying = false;
    this.clearTimers();

    if (this.activeNativeUtteranceId) {
      this.activeNativeUtteranceId = null;
      nativeTtsActiveListener = null;
      try {
        getNativeAndroidTtsBridge()?.stop?.();
      } catch {
        // Ignore
      }
    }

    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore
      }
    }

    if (this.activeSourceNode) {
      try {
        this.activeSourceNode.onended = null;
        this.activeSourceNode.stop();
        this.activeSourceNode.disconnect();
      } catch {
        // Ignore
      }
      this.activeSourceNode = null;
    }

    if (this.sharedAudio) {
      try {
        this.sharedAudio.onended = null;
        this.sharedAudio.onerror = null;
        this.sharedAudio.pause();
      } catch {
        // Ignore
      }
    }

    this.callbacks.onLoadingAudioChange(false);
    if (emitState) {
      this.callbacks.onPlayStateChange(false);
    }
  }

  private clearTimers(): void {
    if (this.fallbackTimer !== null) {
      window.clearInterval(this.fallbackTimer);
      this.fallbackTimer = null;
    }
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  private speakCurrentSentence(activeToken: number): void {
    if (activeToken !== this.runToken || !this.isPlaying) return;

    const sentence = this.sentences[this.currentSentenceIdx];
    if (!sentence) {
      this.stopInternal(true);
      this.callbacks.onFinishedBook();
      return;
    }

    const startWord = sentence.words[this.currentWordIdx] || sentence.words[0];
    if (!startWord) {
      this.advanceToNextSentence(activeToken);
      return;
    }

    const spokenText = sentence.text.slice(startWord.charStart).trim();
    if (!spokenText) {
      this.advanceToNextSentence(activeToken);
      return;
    }

    this.calibrationFactor = getLanguageTimingFactor(sentence.language);

    if (this.settings.voiceMode === "studio") {
      void this.speakWithStudioAi(
        sentence,
        startWord.wordIndexInSentence,
        spokenText,
        activeToken
      );
    } else {
      this.speakWithDeviceVoice(
        sentence,
        startWord.wordIndexInSentence,
        spokenText,
        activeToken,
        true
      );
    }
  }

  private advanceToNextSentence(activeToken: number): void {
    if (activeToken !== this.runToken || !this.isPlaying) return;
    if (this.currentSentenceIdx + 1 < this.sentences.length) {
      this.currentSentenceIdx++;
      this.currentWordIdx = 0;
      this.callbacks.onPositionChange(this.currentSentenceIdx, 0);
      this.speakCurrentSentence(activeToken);
    } else {
      this.stopInternal(true);
      this.callbacks.onFinishedBook();
    }
  }

  private speakWithDeviceVoice(
    sentence: SentenceChunk,
    startWordIdx: number,
    spokenText: string,
    activeToken: number,
    allowCloudFallback = true
  ): void {
    const localOnly =
      Boolean(this.settings.strictLocalPrivacy) ||
      isStrictLocalPrivacyEnabled();

    const browserVoicesNow = inspectDeviceVoices();
    const shouldPreferNativeAndroid =
      isNativeAndroidTtsAvailable() &&
      (typeof window === "undefined" ||
        !("speechSynthesis" in window) ||
        (isNativeCapacitorApp() && browserVoicesNow.allVoices.length === 0));

    if (shouldPreferNativeAndroid) {
      this.speakWithNativeAndroidTts(
        sentence,
        startWordIdx,
        activeToken
      );
      return;
    }

    if (typeof window === "undefined" || !("speechSynthesis" in window)) {
      if (allowCloudFallback && !localOnly) {
        void this.speakWithStudioAi(
          sentence,
          startWordIdx,
          spokenText,
          activeToken
        );
        return;
      }
      this.callbacks.onNotice(
        "Device speech synthesis is not supported in this browser. Switch to App Voice (Built-in) in Tools."
      );
      this.stopInternal(true);
      return;
    }

    const synth = window.speechSynthesis;
    try {
      synth.cancel();
    } catch {
      // Ignore
    }

    const voiceStatus = inspectDeviceVoices();
    const deviceSegments = buildDeviceTtsSegments(sentence, startWordIdx, {
      hasArabicVoice: voiceStatus.hasArabicVoice,
    });
    if (deviceSegments.length === 0) {
      this.advanceToNextSentence(activeToken);
      return;
    }

    // If any Urdu/Arabic segment has no listed OS voice and built-in app voice fallback is allowed,
    // seamlessly use App Built-in Voice when available, otherwise STILL try OS speechSynthesis with lang tag!
    const hasMissingUrduArabic = deviceSegments.some(
      (seg) =>
        (seg.language === "ur" || seg.language === "ar") &&
        !pickVoiceForLanguage(
          seg.language,
          voiceStatus,
          this.settings.preferredVoices
        )
    );
    if (
      hasMissingUrduArabic &&
      allowCloudFallback &&
      !localOnly &&
      typeof navigator !== "undefined" &&
      navigator.onLine !== false
    ) {
      void this.speakWithStudioAi(
        sentence,
        startWordIdx,
        spokenText,
        activeToken
      );
      return;
    }

    // Multi-script sentence: speak each coalesced segment sequentially with its native OS lang/voice
    if (deviceSegments.length > 1) {
      const speakSegmentAt = (segIdx: number) => {
        if (activeToken !== this.runToken || !this.isPlaying) return;
        const seg = deviceSegments[segIdx];
        if (!seg) {
          this.advanceToNextSentence(activeToken);
          return;
        }

        const segVoice = pickVoiceForLanguage(
          seg.language,
          voiceStatus,
          this.settings.preferredVoices
        );
        const utterance = new SpeechSynthesisUtterance(seg.text);
        utterance.lang = segVoice?.lang || getBcp47ForLanguage(seg.language);
        if (segVoice) {
          utterance.voice = segVoice;
        }
        utterance.rate = this.settings.playbackRate;

        const segWords = sentence.words.slice(
          seg.startWordIndex,
          seg.endWordIndex + 1
        );
        const firstSegWord = segWords[0];
        const lastSegWord = segWords[segWords.length - 1];
        const segWeightStart = firstSegWord ? firstSegWord.cumWeightStart : 0;
        const segWeightEnd = lastSegWord
          ? lastSegWord.cumWeightEnd
          : segWeightStart + 1;
        const segTotalWeight = Math.max(0.5, segWeightEnd - segWeightStart);
        const segExpectedSec =
          ((sentence.estimatedDurationSec *
            (segTotalWeight / sentence.totalWeight)) /
            this.settings.playbackRate) *
          this.calibrationFactor;

        if (firstSegWord) {
          this.currentWordIdx = firstSegWord.wordIndexInSentence;
          this.callbacks.onPositionChange(
            this.currentSentenceIdx,
            this.currentWordIdx
          );
        }

        let segBoundarySeen = false;
        const segStartedAt = performance.now();

        this.clearTimers();
        this.fallbackTimer = window.setInterval(() => {
          if (
            activeToken !== this.runToken ||
            !this.isPlaying ||
            segBoundarySeen
          ) {
            return;
          }
          const elapsedSec = (performance.now() - segStartedAt) / 1000;
          const ratio = Math.min(
            0.98,
            elapsedSec / Math.max(0.3, segExpectedSec)
          );
          const targetWeight = segWeightStart + ratio * segTotalWeight;
          const matched = segWords.find((w) => w.cumWeightEnd >= targetWeight);
          if (matched && matched.wordIndexInSentence !== this.currentWordIdx) {
            this.currentWordIdx = matched.wordIndexInSentence;
            this.callbacks.onPositionChange(
              this.currentSentenceIdx,
              this.currentWordIdx
            );
          }
        }, 65);

        utterance.onboundary = (event) => {
          if (activeToken !== this.runToken || !this.isPlaying) return;
          if (event.name && event.name !== "word") return;
          const charPos = Math.max(0, event.charIndex || 0);
          const spanMatch =
            seg.wordSpans.find(
              (sp) => charPos >= sp.charStart && charPos <= sp.charEnd + 1
            ) || seg.wordSpans.find((sp) => sp.charStart >= charPos);
          if (spanMatch) {
            segBoundarySeen = true;
            if (spanMatch.wordIndexInSentence !== this.currentWordIdx) {
              this.currentWordIdx = spanMatch.wordIndexInSentence;
              this.callbacks.onPositionChange(
                this.currentSentenceIdx,
                this.currentWordIdx
              );
            }
          }
        };

        utterance.onend = () => {
          if (activeToken !== this.runToken || !this.isPlaying) return;
          this.clearTimers();
          speakSegmentAt(segIdx + 1);
        };

        utterance.onerror = (ev) => {
          if (activeToken !== this.runToken) return;
          this.clearTimers();
          if (ev.error === "interrupted" || ev.error === "canceled") return;
          if (allowCloudFallback && !localOnly) {
            void this.speakWithStudioAi(
              sentence,
              startWordIdx,
              spokenText,
              activeToken
            );
            return;
          }
          this.callbacks.onNotice(
            `Device voice error (${ev.error}). Switch to App Voice (Built-in) in Tools.`
          );
          this.stopInternal(true);
        };

        window.setTimeout(() => {
          if (activeToken !== this.runToken || !this.isPlaying) return;
          if (synth.paused) {
            try {
              synth.resume();
            } catch {
              // Ignore
            }
          }
          synth.speak(utterance);
        }, 25);
      };

      speakSegmentAt(0);
      return;
    }

    const singleSeg = deviceSegments[0];
    const activeLang = singleSeg.language;
    const chosenVoice = pickVoiceForLanguage(
      activeLang,
      voiceStatus,
      this.settings.preferredVoices
    );

    const utteranceText = singleSeg.text;

    const utterance = new SpeechSynthesisUtterance(utteranceText);
    utterance.lang = chosenVoice?.lang || getBcp47ForLanguage(activeLang);
    if (chosenVoice) {
      utterance.voice = chosenVoice;
    }
    utterance.rate = this.settings.playbackRate;

    const startWord = sentence.words[startWordIdx];
    const baseWeightOffset = startWord ? startWord.cumWeightStart : 0;
    const remainingWeight = Math.max(
      0.5,
      sentence.totalWeight - baseWeightOffset
    );
    const totalExpectedSec =
      ((sentence.estimatedDurationSec *
        (remainingWeight / sentence.totalWeight)) /
        this.settings.playbackRate) *
      this.calibrationFactor;

    this.boundaryObserved = false;
    const startedAt = performance.now();

    this.clearTimers();
    this.fallbackTimer = window.setInterval(() => {
      if (
        activeToken !== this.runToken ||
        !this.isPlaying ||
        this.boundaryObserved
      ) {
        return;
      }
      const elapsedSec = (performance.now() - startedAt) / 1000;
      const ratio = Math.min(
        0.98,
        elapsedSec / Math.max(0.35, totalExpectedSec)
      );
      const targetWeight = baseWeightOffset + ratio * remainingWeight;

      const matched = sentence.words.find(
        (w) =>
          w.wordIndexInSentence >= startWordIdx &&
          w.cumWeightEnd >= targetWeight
      );
      if (matched && matched.wordIndexInSentence !== this.currentWordIdx) {
        this.currentWordIdx = matched.wordIndexInSentence;
        this.callbacks.onPositionChange(
          this.currentSentenceIdx,
          this.currentWordIdx
        );
      }
    }, 65);

    utterance.onboundary = (event) => {
      if (activeToken !== this.runToken || !this.isPlaying) return;
      if (event.name && event.name !== "word") return;

      const charPos = Math.max(0, event.charIndex || 0);
      const spanMatch =
        singleSeg.wordSpans.find(
          (sp) => charPos >= sp.charStart && charPos <= sp.charEnd + 1
        ) || singleSeg.wordSpans.find((sp) => sp.charStart >= charPos);

      const matched = spanMatch
        ? sentence.words[spanMatch.wordIndexInSentence]
        : undefined;

      if (matched) {
        this.boundaryObserved = true;
        this.currentWordIdx = matched.wordIndexInSentence;
        this.callbacks.onPositionChange(
          this.currentSentenceIdx,
          this.currentWordIdx
        );

        const elapsedSec = (performance.now() - startedAt) / 1000;
        const doneWeight = matched.cumWeightStart - baseWeightOffset;
        if (elapsedSec > 0.4 && doneWeight > 4) {
          const expectedSoFar =
            (sentence.estimatedDurationSec *
              (doneWeight / sentence.totalWeight)) /
            this.settings.playbackRate;
          if (expectedSoFar > 0.2) {
            const observedFactor = Math.max(
              0.65,
              Math.min(1.5, elapsedSec / expectedSoFar)
            );
            this.calibrationFactor = updateLanguageTimingFactor(
              activeLang,
              observedFactor
            );
          }
        }
      }
    };

    utterance.onend = () => {
      if (activeToken !== this.runToken || !this.isPlaying) return;
      this.clearTimers();
      this.advanceToNextSentence(activeToken);
    };

    utterance.onerror = (ev) => {
      if (activeToken !== this.runToken) return;
      this.clearTimers();
      if (ev.error === "interrupted" || ev.error === "canceled") return;
      if (allowCloudFallback && !localOnly) {
        void this.speakWithStudioAi(
          sentence,
          startWordIdx,
          spokenText,
          activeToken
        );
        return;
      }
      this.callbacks.onNotice(
        `Device voice unavailable (${ev.error}). Use App Voice (Built-in) in Tools.`
      );
      this.stopInternal(true);
    };

    window.setTimeout(() => {
      if (activeToken !== this.runToken || !this.isPlaying) return;
      if (synth.paused) {
        try {
          synth.resume();
        } catch {
          // Ignore
        }
      }
      synth.speak(utterance);
    }, 35);
  }

  private async getStudioAudioEntry(
    text: string,
    language: MonolingualCode,
    segments?: TtsScriptSegment[]
  ): Promise<CachedAudioEntry> {
    const selectedVoice =
      this.settings.preferredAiVoices?.[language] ||
      this.settings.studioVoice ||
      "Kore";
    const provider = this.settings.cloudTtsProvider || "auto";
    const payloadSegments =
      segments && segments.length > 0
        ? segments.map((s) => ({ language: s.language, text: s.text }))
        : undefined;
    const segKey = payloadSegments
      ? payloadSegments.map((s) => `${s.language}:${s.text}`).join("|")
      : text;
    const key = `v3:${provider}:${selectedVoice}:${language}:${segKey}`;
    const cached = this.audioCache.get(key);
    if (cached) return cached;

    const pending = this.pendingFetches.get(key);
    if (pending) return pending;

    const fetchPromise = (async () => {
      // 1. Check persistent IndexedDB audio cache first (works 100% offline)
      const persisted = await loadCachedTtsAudio(key);
      if (persisted) {
        const buf = await persisted.blob.arrayBuffer();
        const entry: CachedAudioEntry = {
          bytes: buf,
          mimeType: persisted.mimeType,
        };
        this.cacheMemoryAudio(key, entry);
        return entry;
      }

      // 2. Prevent external calls when Local-Only Privacy Mode is enabled
      if (this.settings.strictLocalPrivacy || isStrictLocalPrivacyEnabled()) {
        throw new Error("LOCAL_PRIVACY_NO_CLOUD");
      }

      if (isNativeCapacitorApp()) {
        const serverProbe = await probeBuiltinCloudServer();
        if (!serverProbe.connected) {
          throw new ApiHtmlFallbackError(
            "Using your Android phone's built-in Text-to-Speech offline."
          );
        }
      }

      const targetApiUrl = resolveApiUrl("/api/tts");
      if (failedTtsApiUrl && failedTtsApiUrl === targetApiUrl) {
        throw new ApiHtmlFallbackError(
          isNativeCapacitorApp()
            ? "Using your Android phone's built-in Text-to-Speech offline."
            : "Built-in voice endpoint is unavailable here."
        );
      }

      try {
        const { bytes, mimeType } = await fetchTtsAudioPayload({
          text,
          language,
          voiceName: selectedVoice,
          provider,
          segments: payloadSegments,
        });

        const arrayBuffer = bytes.buffer.slice(
          bytes.byteOffset,
          bytes.byteOffset + bytes.byteLength
        ) as ArrayBuffer;
        const entry: CachedAudioEntry = { bytes: arrayBuffer, mimeType };
        this.cacheMemoryAudio(key, entry);
        void saveCachedTtsAudio(key, mimeType, arrayBuffer.slice(0));
        return entry;
      } catch (err) {
        if (typeof navigator !== "undefined" && !navigator.onLine) {
          throw new Error("OFFLINE_NO_CACHED_AUDIO");
        }
        throw err;
      }
    })().finally(() => {
      this.pendingFetches.delete(key);
    });

    this.pendingFetches.set(key, fetchPromise);
    return fetchPromise;
  }

  private async playAudioEntry(
    entry: CachedAudioEntry,
    sentence: SentenceChunk,
    startWordIdx: number,
    activeToken: number
  ): Promise<void> {
    const startWord = sentence.words[startWordIdx];
    const baseWeightOffset = startWord ? startWord.cumWeightStart : 0;
    const remainingWeight = Math.max(
      0.5,
      sentence.totalWeight - baseWeightOffset
    );
    const playbackRate = this.settings.playbackRate || 1.0;

    const onFinishedSuccess = (actualDurationSec: number) => {
      if (activeToken !== this.runToken || !this.isPlaying) return;
      if (Number.isFinite(actualDurationSec) && actualDurationSec > 0.6) {
        const expectedAt1x =
          sentence.estimatedDurationSec *
          (remainingWeight / sentence.totalWeight);
        if (expectedAt1x > 0.4) {
          const observedFactor =
            (actualDurationSec * playbackRate) / expectedAt1x;
          this.calibrationFactor = updateLanguageTimingFactor(
            sentence.language,
            observedFactor
          );
        }
      }
      this.clearTimers();
      this.advanceToNextSentence(activeToken);
    };

    const updateProgressRatio = (progress: number) => {
      const clamped = Math.max(0, Math.min(0.999, progress));
      const targetWeight = baseWeightOffset + clamped * remainingWeight;
      const matched = sentence.words.find(
        (w) =>
          w.wordIndexInSentence >= startWordIdx &&
          w.cumWeightEnd >= targetWeight
      );
      if (matched && matched.wordIndexInSentence !== this.currentWordIdx) {
        this.currentWordIdx = matched.wordIndexInSentence;
        this.callbacks.onPositionChange(
          this.currentSentenceIdx,
          this.currentWordIdx
        );
      }
    };

    // Primary Mobile-Safe Path: Web Audio API (immune to async user-gesture expiry across sentences)
    const ctx = getOrCreateAudioContext();
    if (ctx) {
      try {
        if (ctx.state === "suspended") {
          await ctx.resume();
        }
        const decoded = await ctx.decodeAudioData(entry.bytes.slice(0));
        if (activeToken !== this.runToken || !this.isPlaying) return;

        const source = ctx.createBufferSource();
        source.buffer = decoded;
        source.playbackRate.value = playbackRate;
        source.connect(ctx.destination);
        this.activeSourceNode = source;

        const startedCtxTime = ctx.currentTime;
        const duration = decoded.duration;

        const syncWebAudio = () => {
          if (
            activeToken !== this.runToken ||
            !this.isPlaying ||
            this.activeSourceNode !== source
          ) {
            return;
          }
          const elapsedAudioSec =
            (ctx.currentTime - startedCtxTime) * playbackRate;
          if (duration > 0) {
            updateProgressRatio(elapsedAudioSec / duration);
          }
          this.rafId = window.requestAnimationFrame(syncWebAudio);
        };

        source.onended = () => {
          if (this.activeSourceNode === source) {
            this.activeSourceNode = null;
          }
          if (activeToken !== this.runToken || !this.isPlaying) return;
          onFinishedSuccess(duration / playbackRate);
        };

        source.start(0);
        this.rafId = window.requestAnimationFrame(syncWebAudio);
        return;
      } catch {
        // Fall through cleanly to single pre-unlocked HTMLAudioElement
      }
    }

    // Fallback Path: Single Pre-Unlocked HTMLAudioElement
    if (!entry.objectUrl) {
      const blob = new Blob([entry.bytes], { type: entry.mimeType });
      entry.objectUrl = URL.createObjectURL(blob);
    }

    const audio = this.sharedAudio || new Audio();
    this.sharedAudio = audio;
    audio.onended = null;
    audio.onerror = null;
    audio.src = entry.objectUrl;
    audio.playbackRate = playbackRate;

    const syncHtmlAudio = () => {
      if (activeToken !== this.runToken || !this.isPlaying) return;
      const dur = audio.duration;
      if (Number.isFinite(dur) && dur > 0) {
        updateProgressRatio(audio.currentTime / dur);
      }
      this.rafId = window.requestAnimationFrame(syncHtmlAudio);
    };

    audio.onended = () => {
      if (activeToken !== this.runToken || !this.isPlaying) return;
      const dur = audio.duration;
      onFinishedSuccess(
        Number.isFinite(dur) ? dur / playbackRate : 0
      );
    };

    audio.onerror = () => {
      if (activeToken !== this.runToken || !this.isPlaying) return;
      this.clearTimers();
      this.fallbackToDeviceVoice(
        sentence,
        startWordIdx,
        sentence.text,
        activeToken,
        "App audio playback failed on this device — trying Device OS Voice."
      );
    };

    await audio.play();
    if (activeToken !== this.runToken || !this.isPlaying) return;
    this.rafId = window.requestAnimationFrame(syncHtmlAudio);
  }

  private async speakWithStudioAi(
    sentence: SentenceChunk,
    startWordIdx: number,
    spokenText: string,
    activeToken: number
  ): Promise<void> {
    this.callbacks.onLoadingAudioChange(true);
    try {
      const activeSegments = sliceTtsSegmentsFromWord(sentence, startWordIdx);
      const entry = await this.getStudioAudioEntry(
        spokenText,
        sentence.language,
        activeSegments
      );
      if (activeToken !== this.runToken || !this.isPlaying) return;

      this.callbacks.onLoadingAudioChange(false);

      // Prefetch next 2 sentences in background for gapless mobile playback & offline caching
      for (let offset = 1; offset <= 2; offset++) {
        const nextSentence = this.sentences[this.currentSentenceIdx + offset];
        if (nextSentence && nextSentence.text.trim()) {
          const nextSegments = sliceTtsSegmentsFromWord(nextSentence, 0);
          this.getStudioAudioEntry(
            nextSentence.text,
            nextSentence.language,
            nextSegments
          ).catch(() => {});
        }
      }

      await this.playAudioEntry(entry, sentence, startWordIdx, activeToken);
    } catch (err) {
      if (activeToken !== this.runToken || !this.isPlaying) return;
      this.callbacks.onLoadingAudioChange(false);
      const isHtmlFallback = err instanceof ApiHtmlFallbackError;
      const msg =
        err instanceof Error ? err.message : "Built-in App Voice unavailable.";
      this.fallbackToDeviceVoice(
        sentence,
        startWordIdx,
        spokenText,
        activeToken,
        msg === "OFFLINE_NO_CACHED_AUDIO" || msg === "LOCAL_PRIVACY_NO_CLOUD"
          ? msg
          : isHtmlFallback
            ? "API_HTML_FALLBACK"
            : `App Voice unavailable (${msg}) — switched automatically to Device Voice.`
      );
    }
  }

  private speakWithNativeAndroidTts(
    sentence: SentenceChunk,
    startWordIdx: number,
    activeToken: number
  ): void {
    const bridge = getNativeAndroidTtsBridge();
    if (!bridge || typeof bridge.speak !== "function" || !isNativeAndroidTtsAvailable()) {
      this.callbacks.onNotice(
        "Android speech engine is still initializing or disabled. Enable Google Speech Recognition & Synthesis in Android Settings."
      );
      this.stopInternal(true);
      return;
    }

    const deviceSegments = buildDeviceTtsSegments(sentence, startWordIdx, {
      hasArabicVoice: hasNativeAndroidTtsLanguage("ar"),
    });
    if (deviceSegments.length === 0) {
      this.advanceToNextSentence(activeToken);
      return;
    }

    const speakSegmentAt = (segIdx: number) => {
      if (activeToken !== this.runToken || !this.isPlaying) return;
      const seg = deviceSegments[segIdx];
      if (!seg) {
        this.advanceToNextSentence(activeToken);
        return;
      }

      const utterId = `ks_${activeToken}_${this.currentSentenceIdx}_${segIdx}_${Date.now()}`;
      this.activeNativeUtteranceId = utterId;
      const spokenSegText = seg.text;

      const segWords = sentence.words.slice(
        seg.startWordIndex,
        seg.endWordIndex + 1
      );
      const firstSegWord = segWords[0];
      const lastSegWord = segWords[segWords.length - 1];
      const segWeightStart = firstSegWord ? firstSegWord.cumWeightStart : 0;
      const segWeightEnd = lastSegWord
        ? lastSegWord.cumWeightEnd
        : segWeightStart + 1;
      const segTotalWeight = Math.max(0.5, segWeightEnd - segWeightStart);
      const segExpectedSec =
        ((sentence.estimatedDurationSec *
          (segTotalWeight / sentence.totalWeight)) /
          (this.settings.playbackRate || 1)) *
        this.calibrationFactor;

      if (firstSegWord) {
        this.currentWordIdx = firstSegWord.wordIndexInSentence;
        this.callbacks.onPositionChange(
          this.currentSentenceIdx,
          this.currentWordIdx
        );
      }

      let rangeSeen = false;
      const segStartedAt = performance.now();

      this.clearTimers();
      this.fallbackTimer = window.setInterval(() => {
        if (
          activeToken !== this.runToken ||
          !this.isPlaying ||
          rangeSeen
        ) {
          return;
        }
        const elapsedSec = (performance.now() - segStartedAt) / 1000;
        const ratio = Math.min(
          0.98,
          elapsedSec / Math.max(0.35, segExpectedSec)
        );
        const targetWeight = segWeightStart + ratio * segTotalWeight;
        const matched = segWords.find((w) => w.cumWeightEnd >= targetWeight);
        if (matched && matched.wordIndexInSentence !== this.currentWordIdx) {
          this.currentWordIdx = matched.wordIndexInSentence;
          this.callbacks.onPositionChange(
            this.currentSentenceIdx,
            this.currentWordIdx
          );
        }
      }, 65);

      nativeTtsActiveListener = (ev) => {
        if (
          activeToken !== this.runToken ||
          !this.isPlaying ||
          ev.utteranceId !== utterId
        ) {
          return;
        }

        if (ev.type === "range") {
          const charPos = Math.max(0, Number(ev.start || 0));
          const spanMatch =
            seg.wordSpans.find(
              (sp) => charPos >= sp.charStart && charPos <= sp.charEnd + 1
            ) || seg.wordSpans.find((sp) => sp.charStart >= charPos);
          if (spanMatch) {
            rangeSeen = true;
            if (spanMatch.wordIndexInSentence !== this.currentWordIdx) {
              this.currentWordIdx = spanMatch.wordIndexInSentence;
              this.callbacks.onPositionChange(
                this.currentSentenceIdx,
                this.currentWordIdx
              );
            }
          }
        } else if (ev.type === "done") {
          this.clearTimers();
          if (this.activeNativeUtteranceId === utterId) {
            this.activeNativeUtteranceId = null;
          }
          // Brief 25ms pause allows Android audio buffer drain before next utterance
          window.setTimeout(() => {
            speakSegmentAt(segIdx + 1);
          }, 25);
        } else if (ev.type === "error") {
          this.clearTimers();
          if (this.activeNativeUtteranceId === utterId) {
            this.activeNativeUtteranceId = null;
          }
          const langLabel =
            seg.language === "ur"
              ? "Urdu"
              : seg.language === "ar"
                ? "Arabic"
                : "English";
          this.callbacks.onNotice(
            `Android TTS could not speak ${langLabel}. Install ${langLabel} voice data in Android Settings -> Text-to-speech output.`
          );
          this.stopInternal(true);
        }
      };

      const ok = bridge.speak?.(
        utterId,
        spokenSegText,
        getBcp47ForLanguage(seg.language),
        this.settings.playbackRate || 1.0
      );

      if (!ok) {
        this.clearTimers();
        nativeTtsActiveListener = null;
        this.activeNativeUtteranceId = null;
        this.callbacks.onNotice(
          "Could not start Android Text-to-Speech. Check Android Settings -> Language & input -> Text-to-speech output."
        );
        this.stopInternal(true);
      }
    };

    speakSegmentAt(0);
  }

  private fallbackToDeviceVoice(
    sentence: SentenceChunk,
    startWordIdx: number,
    spokenText: string,
    activeToken: number,
    reason: string
  ): void {
    const hasSpeechApi =
      typeof window !== "undefined" && "speechSynthesis" in window;
    const hasNativeAndroid = isNativeAndroidTtsAvailable();

    if (hasSpeechApi || hasNativeAndroid) {
      recordMistakeRecovery();
      const voiceStatus = inspectDeviceVoices();
      const hasExplicitOsVoice = Boolean(
        pickVoiceForLanguage(
          sentence.language,
          voiceStatus,
          this.settings.preferredVoices
        ) ||
          (hasNativeAndroid && hasNativeAndroidTtsLanguage(sentence.language))
      );
      this.callbacks.onNotice(
        reason === "LOCAL_PRIVACY_NO_CLOUD"
          ? "Local-Only Privacy Mode: playing with your on-device voice."
          : reason === "API_HTML_FALLBACK"
            ? isNativeCapacitorApp() && hasNativeAndroid
              ? "Playing with your Android phone's built-in Google Text-to-Speech."
              : isNativeCapacitorApp()
                ? "Playing in standalone on-device voice mode."
                : "Built-in voice server unavailable on this static host — switched automatically to Device Voice."
            : reason === "OFFLINE_NO_CACHED_AUDIO"
              ? hasExplicitOsVoice
                ? "Offline mode: switched automatically to your local Device Voice."
                : "Offline mode: attempting on-device speech synthesis (use 'Save Page Offline' when online for built-in voice offline)."
              : `${reason} Using on-device speech.`
      );
      this.speakWithDeviceVoice(
        sentence,
        startWordIdx,
        spokenText,
        activeToken,
        false
      );
    } else {
      const langLabel =
        sentence.language === "ur"
          ? "Urdu"
          : sentence.language === "ar"
            ? "Arabic"
            : "English";
      this.callbacks.onNotice(
        reason === "LOCAL_PRIVACY_NO_CLOUD"
          ? `Local-Only Privacy Mode: App voice is paused and this browser has no local ${langLabel} speech engine.`
          : reason === "API_HTML_FALLBACK"
            ? `App Voice server is unavailable in this standalone build and no local ${langLabel} speech engine was detected.`
            : reason === "OFFLINE_NO_CACHED_AUDIO"
              ? `Offline mode: no cached audio for this line yet. Connect once and tap 'Save Page Offline' to listen offline.`
              : reason
      );
      this.stopInternal(true);
    }
  }
}

export async function previewAiVoice(
  voiceName: string,
  provider: ReaderSettings["cloudTtsProvider"] = "auto",
  sampleText = "کتابوں سے دوستی انسان کے ذہن کو روشن کرتی ہے۔ Welcome to KitabSuno."
): Promise<{ stop: () => void }> {
  // Synchronously unlock audio on the user's tap BEFORE the async fetch
  const ctx = unlockSharedAudioContextSync();
  const fallbackAudio = new Audio();
  fallbackAudio.setAttribute("playsinline", "true");
  try {
    fallbackAudio.muted = true;
    fallbackAudio.src = SILENT_WAV_DATA_URL;
    await fallbackAudio.play().catch(() => {});
    fallbackAudio.pause();
    fallbackAudio.muted = false;
  } catch {
    fallbackAudio.muted = false;
  }

  if (isStrictLocalPrivacyEnabled()) {
    throw new Error(
      "Local-Only Privacy Mode is active. Disable it in Compliance & Privacy settings to preview built-in App voices."
    );
  }

  const { bytes, mimeType } = await fetchTtsAudioPayload({
    text: sampleText,
    voiceName,
    provider,
  });

  if (ctx) {
    try {
      if (ctx.state === "suspended") await ctx.resume();
      const bufCopy = bytes.buffer.slice(
        bytes.byteOffset,
        bytes.byteOffset + bytes.byteLength
      ) as ArrayBuffer;
      const decoded = await ctx.decodeAudioData(bufCopy);
      const src = ctx.createBufferSource();
      src.buffer = decoded;
      src.connect(ctx.destination);
      src.start(0);
      return {
        stop: () => {
          try {
            src.stop();
            src.disconnect();
          } catch {
            // Ignore
          }
        },
      };
    } catch {
      // Fall through to unlocked HTMLAudioElement
    }
  }

  const blob = new Blob([bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer], {
    type: mimeType,
  });
  const url = URL.createObjectURL(blob);
  fallbackAudio.src = url;
  fallbackAudio.onended = () => URL.revokeObjectURL(url);
  await fallbackAudio.play();
  return {
    stop: () => {
      try {
        fallbackAudio.pause();
        URL.revokeObjectURL(url);
      } catch {
        // Ignore
      }
    },
  };
}
