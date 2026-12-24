import type {
  DeviceVoiceStatus,
  MonolingualCode,
  SentenceChunk,
  UnifiedVoiceOption,
} from "../types/book";
import {
  buildDeviceTtsSegments,
  type DeviceTtsSegment,
} from "./textProcessor";

export interface TtsStateSnapshot {
  isPlaying: boolean;
  isBuffering: boolean;
  activeSentenceIdx: number;
  activeWordIdx: number;
  activeEngineLabel: string;
  activeVoiceLanguage?: MonolingualCode;
  fallbackNotice?: string;
  missingVoiceLanguage?: MonolingualCode;
  errorRequiresVoiceInstall?: boolean;
}

export interface HybridTtsConfig {
  playbackRate: number;
  pitch: number;
  volume: number;
  stripDiacriticsForSpeech: boolean;
  preferredVoices: {
    ur?: string;
    ar?: string;
    en?: string;
  };
}

export type MediaPlaybackAction = "play" | "pause" | "next" | "prev" | "stop";

interface NativeAndroidTtsBridge {
  isSupported?: () => boolean;
  getStatusJson?: () => string;
  getVoicesJson?: () => string;
  hasLanguage?: (langTag: string) => boolean;
  openTtsSettings?: () => boolean;
  setVolumeButtonNavigationEnabled?: (enabled: boolean) => void;
  speak?: (
    utteranceId: string,
    text: string,
    langTag: string,
    voiceName: string,
    rate: number,
    pitch: number,
    volume: number,
    queueMode: number
  ) => boolean;
  stop?: () => void;
}

interface NativeTtsEventDetail {
  id: string;
  type: "start" | "range" | "done" | "error";
  start?: number;
  end?: number;
  code?: number;
}

function getNativeTtsBridge(): NativeAndroidTtsBridge | null {
  if (typeof window === "undefined") return null;
  const win = window as unknown as {
    KitabSunoNativeTts?: NativeAndroidTtsBridge;
  };
  return win.KitabSunoNativeTts ?? null;
}

export function hasNativeAndroidTts(): boolean {
  const bridge = getNativeTtsBridge();
  if (!bridge) return false;
  try {
    return typeof bridge.isSupported === "function" ? bridge.isSupported() : true;
  } catch {
    return false;
  }
}

export function openDeviceTtsSettings(): boolean {
  const bridge = getNativeTtsBridge();
  if (bridge && typeof bridge.openTtsSettings === "function") {
    try {
      return Boolean(bridge.openTtsSettings());
    } catch {
      return false;
    }
  }
  return false;
}

export function setVolumeButtonNavigationEnabled(enabled: boolean): void {
  const bridge = getNativeTtsBridge();
  if (bridge && typeof bridge.setVolumeButtonNavigationEnabled === "function") {
    try {
      bridge.setVolumeButtonNavigationEnabled(enabled);
    } catch {
      // Ignore bridge error
    }
  }
}

export function updateNativeMediaState(
  title: string,
  subtitle: string,
  isPlaying: boolean
): void {
  if (typeof window === "undefined") return;
  const mediaBridge = (
    window as unknown as {
      KitabSunoMedia?: {
        updateState?: (t: string, s: string, p: boolean) => void;
        clearNotification?: () => void;
      };
    }
  ).KitabSunoMedia;
  if (mediaBridge && typeof mediaBridge.updateState === "function") {
    try {
      mediaBridge.updateState(title, subtitle, isPlaying);
    } catch {
      // Ignore media bridge errors
    }
  }
}

export function clearNativeMediaNotification(): void {
  if (typeof window === "undefined") return;
  const mediaBridge = (
    window as unknown as {
      KitabSunoMedia?: {
        clearNotification?: () => void;
      };
    }
  ).KitabSunoMedia;
  if (mediaBridge && typeof mediaBridge.clearNotification === "function") {
    try {
      mediaBridge.clearNotification();
    } catch {
      // Ignore media bridge errors
    }
  }
}

export function registerMediaActionHandler(
  handler: (action: MediaPlaybackAction) => void
): () => void {
  if (typeof window === "undefined") return () => {};
  const win = window as unknown as {
    __kitabsunoMediaAction?: (action: string) => void;
  };
  const listener = (action: string) => {
    if (
      action === "play" ||
      action === "pause" ||
      action === "next" ||
      action === "prev" ||
      action === "stop"
    ) {
      handler(action);
    }
  };
  win.__kitabsunoMediaAction = listener;
  return () => {
    if (win.__kitabsunoMediaAction === listener) {
      delete win.__kitabsunoMediaAction;
    }
  };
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

function classifyVoiceLanguage(langTag: string): MonolingualCode | "other" {
  const norm = (langTag || "").toLowerCase().replace(/_/g, "-");
  if (norm === "ur" || norm.startsWith("ur-")) return "ur";
  if (norm === "ar" || norm.startsWith("ar-")) return "ar";
  if (norm === "en" || norm.startsWith("en-")) return "en";
  return "other";
}

function sortVoicesUrduFirst(list: UnifiedVoiceOption[]): UnifiedVoiceOption[] {
  const rank = (v: UnifiedVoiceOption): number => {
    const norm = v.lang.toLowerCase().replace(/_/g, "-");
    if (norm === "ur-pk") return 0;
    if (v.languageCode === "ur") return 1;
    if (norm === "ar-sa") return 2;
    if (v.languageCode === "ar") return 3;
    if (norm === "en-us" || norm === "en-gb") return 4;
    if (v.languageCode === "en") return 5;
    return 6;
  };
  return [...list].sort((a, b) => {
    const rDiff = rank(a) - rank(b);
    if (rDiff !== 0) return rDiff;
    if (a.isLocal !== b.isLocal) return a.isLocal ? -1 : 1;
    const qDiff = (b.quality ?? 0) - (a.quality ?? 0);
    if (qDiff !== 0) return qDiff;
    return a.name.localeCompare(b.name);
  });
}

function readNativeAndroidVoices(): {
  voices: UnifiedVoiceOption[];
  engineName: string;
} {
  const bridge = getNativeTtsBridge();
  if (!bridge || typeof bridge.getVoicesJson !== "function") {
    return { voices: [], engineName: "" };
  }
  try {
    const raw = bridge.getVoicesJson();
    const parsed = JSON.parse(raw || "[]") as Array<{
      name?: string;
      lang?: string;
      isLocal?: boolean;
      quality?: number;
      engine?: string;
    }>;
    if (!Array.isArray(parsed)) return { voices: [], engineName: "" };
    const seen = new Set<string>();
    const out: UnifiedVoiceOption[] = [];
    let engineName = "";
    for (const item of parsed) {
      if (!item?.name || seen.has(item.name)) continue;
      seen.add(item.name);
      if (!engineName && item.engine) engineName = item.engine;
      const lang = item.lang || "en-US";
      out.push({
        name: item.name,
        lang,
        languageCode: classifyVoiceLanguage(lang),
        isLocal: Boolean(item.isLocal ?? true),
        isNativeAndroid: true,
        quality: typeof item.quality === "number" ? item.quality : undefined,
        label: item.name,
      });
    }
    return { voices: out, engineName };
  } catch {
    return { voices: [], engineName: "" };
  }
}

export function inspectDeviceVoices(): DeviceVoiceStatus {
  const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
  const isAndroid = /Android/i.test(ua);
  const isIOS = /iPhone|iPad|iPod/i.test(ua);

  const browserVoices =
    typeof window !== "undefined" && "speechSynthesis" in window
      ? window.speechSynthesis.getVoices()
      : [];

  const nativeData = readNativeAndroidVoices();
  const unified: UnifiedVoiceOption[] = [...nativeData.voices];

  if (unified.length === 0) {
    for (const v of browserVoices) {
      unified.push({
        name: v.name,
        lang: v.lang || "en-US",
        languageCode: classifyVoiceLanguage(v.lang || ""),
        isLocal: Boolean(v.localService),
        isNativeAndroid: false,
        label: v.name,
      });
    }
  }

  const sorted = sortVoicesUrduFirst(unified);
  const urVoices = sorted.filter((v) => v.languageCode === "ur");
  const arVoices = sorted.filter((v) => v.languageCode === "ar");
  const enVoices = sorted.filter((v) => v.languageCode === "en");
  const otherVoices = sorted.filter((v) => v.languageCode === "other");

  const bridge = getNativeTtsBridge();
  let nativeUrdu = false;
  let nativeArabic = false;
  let nativeEnglish = false;
  if (bridge && typeof bridge.hasLanguage === "function") {
    try {
      nativeUrdu = Boolean(bridge.hasLanguage("ur-PK") || bridge.hasLanguage("ur"));
      nativeArabic = Boolean(bridge.hasLanguage("ar-SA") || bridge.hasLanguage("ar"));
      nativeEnglish = Boolean(bridge.hasLanguage("en-US") || bridge.hasLanguage("en"));
    } catch {
      // Ignore bridge inspection failures
    }
  }

  return {
    voices: sorted,
    urVoices,
    arVoices,
    enVoices,
    otherVoices,
    browserVoices,
    hasUrduVoice: urVoices.length > 0 || nativeUrdu,
    hasArabicVoice: arVoices.length > 0 || nativeArabic,
    hasEnglishVoice: enVoices.length > 0 || nativeEnglish,
    isAndroid,
    isIOS,
    nativeEngineName:
      nativeData.engineName || (hasNativeAndroidTts() ? "Android TextToSpeech" : "Browser SpeechSynthesis"),
  };
}

export async function inspectDeviceVoicesAsync(
  timeoutMs = 1500
): Promise<DeviceVoiceStatus> {
  const initial = inspectDeviceVoices();
  if (initial.voices.length > 0 || typeof window === "undefined") {
    return initial;
  }
  if (!("speechSynthesis" in window)) return initial;

  return await new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      window.speechSynthesis.removeEventListener?.("voiceschanged", onVoices);
      resolve(inspectDeviceVoices());
    };
    const onVoices = () => finish();
    window.speechSynthesis.addEventListener?.("voiceschanged", onVoices);
    window.setTimeout(finish, timeoutMs);
  });
}

export function pickVoiceForLanguage(
  lang: MonolingualCode,
  status: DeviceVoiceStatus,
  preferredMap?: { ur?: string; ar?: string; en?: string }
): UnifiedVoiceOption | null {
  const preferredName = preferredMap?.[lang];
  if (preferredName) {
    const exact = status.voices.find((v) => v.name === preferredName);
    if (exact) return exact;
  }

  const pool =
    lang === "ur"
      ? status.urVoices
      : lang === "ar"
        ? status.arVoices
        : status.enVoices;

  if (pool.length === 0) return null;

  if (lang === "ur") {
    const localUrPk = pool.find(
      (v) => v.isLocal && v.lang.toLowerCase().replace("_", "-") === "ur-pk"
    );
    if (localUrPk) return localUrPk;
    const urPk = pool.find(
      (v) => v.lang.toLowerCase().replace("_", "-") === "ur-pk"
    );
    if (urPk) return urPk;
  }
  if (lang === "ar") {
    const localArSa = pool.find(
      (v) => v.isLocal && v.lang.toLowerCase().replace("_", "-") === "ar-sa"
    );
    if (localArSa) return localArSa;
    const arSa = pool.find(
      (v) => v.lang.toLowerCase().replace("_", "-") === "ar-sa"
    );
    if (arSa) return arSa;
  }
  if (lang === "en") {
    const scoreEnglishVoice = (v: UnifiedVoiceOption): number => {
      const name = v.name.toLowerCase();
      const normLang = v.lang.toLowerCase().replace("_", "-");
      let score = 0;
      if (/(natural|neural|enhanced|premium|studio|wavenet|siri)/i.test(name)) score += 60;
      if (/(samantha|daniel|karen|moira|aria|jenny|guy|allison|ava|nicky|google us english|google uk english)/i.test(name)) score += 35;
      if (/(zarvox|trinoids|boing|bubbles|bells|cellos|whisper|bad news|good news|jester|albert|organ|superstar|wobble|bahh|deranged|hysterical|pipe)/i.test(name)) score -= 80;
      if (normLang === "en-us" || normLang === "en-gb") score += 15;
      if (v.isLocal) score += 12;
      if (typeof v.quality === "number") score += Math.min(20, Math.round(v.quality / 25));
      return score;
    };
    const ranked = [...pool].sort((a, b) => scoreEnglishVoice(b) - scoreEnglishVoice(a));
    return ranked[0];
  }
  return pool.find((v) => v.isLocal) || pool[0];
}

interface QueuedNativeSentence {
  sentenceIdx: number;
  startWordIdx: number;
  segments: DeviceTtsSegment[];
  uttIds: string[];
  dispatched: boolean;
}

/**
 * 100% On-Device Native Android + Web Speech TTS Controller.
 * - Zero cloud servers, zero API calls, zero paid voices
 * - Uses gapless QUEUE_ADD pre-queuing for seamless sentence transitions on Android
 * - Genuine highlighting ONLY: wordIndex starts at -1 for every sentence and ONLY
 *   updates when real OS events (Android `onRangeStart` or Web `onboundary`) fire.
 */
export class HybridTtsController {
  private sentences: SentenceChunk[] = [];
  private config: HybridTtsConfig;
  private onStateChange: (snapshot: TtsStateSnapshot) => void;
  private onFinishAll: () => void;

  private isPlaying = false;
  private isBuffering = false;
  private activeSentenceIdx = 0;
  private activeWordIdx = -1;
  private activeEngineLabel = "On-Device TTS";
  private activeVoiceLanguage: MonolingualCode | undefined;
  private fallbackNotice: string | undefined;
  private missingVoiceLanguage: MonolingualCode | undefined;
  private errorRequiresVoiceInstall = false;

  private playSessionId = 0;
  private uttCounter = 0;
  private nativeUtteranceMap = new Map<
    string,
    { sentenceIdx: number; segment: DeviceTtsSegment }
  >();
  private queuedSentenceCache = new Map<number, QueuedNativeSentence>();
  private nativeEventHandler: ((ev: Event) => void) | null = null;
  private currentWebUtterance: SpeechSynthesisUtterance | null = null;
  private voiceStatus: DeviceVoiceStatus = inspectDeviceVoices();

  constructor(
    sentences: SentenceChunk[],
    config: HybridTtsConfig,
    onStateChange: (snapshot: TtsStateSnapshot) => void,
    onFinishAll: () => void
  ) {
    this.sentences = sentences;
    this.config = config;
    this.onStateChange = onStateChange;
    this.onFinishAll = onFinishAll;
    this.attachNativeListener();
  }

  public setSentences(
    sentences: SentenceChunk[],
    resetCursor = false
  ): void {
    this.sentences = sentences;
    if (resetCursor) {
      this.stopEngineOnly();
      this.isPlaying = false;
      this.activeSentenceIdx = 0;
      this.activeWordIdx = -1;
      this.emitState();
    }
  }

  public setCursorSilently(sentenceIdx: number, wordIdx = -1): void {
    if (this.sentences.length === 0) return;
    this.activeSentenceIdx = Math.max(
      0,
      Math.min(sentenceIdx, this.sentences.length - 1)
    );
    this.activeWordIdx = wordIdx;
    this.emitState();
  }

  public updateConfig(next: Partial<HybridTtsConfig>): void {
    const needsRestart =
      this.isPlaying &&
      ((next.playbackRate !== undefined &&
        next.playbackRate !== this.config.playbackRate) ||
        (next.pitch !== undefined && next.pitch !== this.config.pitch) ||
        (next.volume !== undefined && next.volume !== this.config.volume) ||
        (next.stripDiacriticsForSpeech !== undefined &&
          next.stripDiacriticsForSpeech !==
            this.config.stripDiacriticsForSpeech) ||
        (next.preferredVoices !== undefined &&
          JSON.stringify(next.preferredVoices) !==
            JSON.stringify(this.config.preferredVoices)));

    this.config = {
      ...this.config,
      ...next,
      preferredVoices: next.preferredVoices ?? this.config.preferredVoices,
    };

    if (needsRestart) {
      this.playFrom(
        this.activeSentenceIdx,
        this.activeWordIdx >= 0 ? this.activeWordIdx : 0
      );
    }
  }

  public refreshVoices(): DeviceVoiceStatus {
    this.voiceStatus = inspectDeviceVoices();
    return this.voiceStatus;
  }

  public togglePlayPause(): void {
    if (this.isPlaying) {
      this.pause();
    } else {
      this.playFrom(
        this.activeSentenceIdx,
        this.activeWordIdx >= 0 ? this.activeWordIdx : 0
      );
    }
  }

  public pause(): void {
    this.playSessionId++;
    this.stopEngineOnly();
    this.isPlaying = false;
    this.isBuffering = false;
    this.emitState();
  }

  public stop(): void {
    this.playSessionId++;
    this.stopEngineOnly();
    this.isPlaying = false;
    this.isBuffering = false;
    this.activeWordIdx = -1;
    this.fallbackNotice = undefined;
    this.missingVoiceLanguage = undefined;
    this.errorRequiresVoiceInstall = false;
    this.emitState();
  }

  public nextSentence(): void {
    if (this.sentences.length === 0) return;
    if (this.activeSentenceIdx >= this.sentences.length - 1) {
      this.stop();
      this.onFinishAll();
      return;
    }
    const target = this.activeSentenceIdx + 1;
    if (this.isPlaying) {
      this.playFrom(target, 0);
    } else {
      this.setCursorSilently(target, -1);
    }
  }

  public prevSentence(): void {
    if (this.sentences.length === 0) return;
    const target = Math.max(0, this.activeSentenceIdx - 1);
    if (this.isPlaying) {
      this.playFrom(target, 0);
    } else {
      this.setCursorSilently(target, -1);
    }
  }

  public skipSeconds(deltaSec: number): void {
    if (deltaSec >= 0) {
      this.nextSentence();
    } else {
      this.prevSentence();
    }
  }

  public playFrom(sentenceIdx: number, wordIdx = 0): void {
    if (this.sentences.length === 0) return;
    const boundedSentence = Math.max(
      0,
      Math.min(sentenceIdx, this.sentences.length - 1)
    );
    const sentence = this.sentences[boundedSentence];
    const startWord = Math.max(
      0,
      Math.min(wordIdx, Math.max(0, sentence.words.length - 1))
    );

    this.playSessionId++;
    const session = this.playSessionId;
    this.stopEngineOnly();

    this.voiceStatus = inspectDeviceVoices();
    this.activeSentenceIdx = boundedSentence;
    // Start sentence cleanly with -1 unless user tapped inside a mid-sentence word
    this.activeWordIdx = startWord > 0 ? startWord : -1;
    this.isPlaying = true;
    this.isBuffering = false;
    this.fallbackNotice = undefined;
    this.missingVoiceLanguage = undefined;
    this.errorRequiresVoiceInstall = false;
    this.emitState();

    // If the target sentence language has zero installed voices and we're running on a device
    // with no fallback English voice either, pause immediately at current position instead of skipping.
    const targetSentence = this.sentences[boundedSentence];
    if (targetSentence.language === "ur") {
      this.isPlaying = false;
      this.isBuffering = false;
      this.activeWordIdx = startWord > 0 ? startWord : -1;
      this.missingVoiceLanguage = "ur";
      this.errorRequiresVoiceInstall = false;
      this.fallbackNotice =
        "Urdu audio (voice) is coming soon. Urdu reading, text display, and OCR stay active.";
      this.emitState();
      return;
    }

    const hasAnyActiveVoice =
      this.voiceStatus.hasEnglishVoice || this.voiceStatus.hasArabicVoice;
    const isTargetMissingVoice =
      (targetSentence.language === "ar" && !this.voiceStatus.hasArabicVoice) ||
      (targetSentence.language === "en" && !this.voiceStatus.hasEnglishVoice);

    if (!hasAnyActiveVoice || (isTargetMissingVoice && hasNativeAndroidTts())) {
      this.isPlaying = false;
      this.isBuffering = false;
      this.activeWordIdx = startWord > 0 ? startWord : -1;
      this.missingVoiceLanguage = targetSentence.language;
      this.errorRequiresVoiceInstall = true;
      this.fallbackNotice =
        targetSentence.language === "ar"
          ? "Arabic voice is not installed yet. Tap Install voice to download it in device Text-to-Speech settings."
          : "No English speech voice is installed on this device. Tap Install voice to check Text-to-Speech settings.";
      this.emitState();
      return;
    }

    if (hasNativeAndroidTts()) {
      this.startNativeAndroidQueue(session, boundedSentence, startWord);
    } else {
      void this.speakWithWebSpeech(session, boundedSentence, startWord);
    }
  }

  public dispose(): void {
    this.stop();
    if (this.nativeEventHandler && typeof window !== "undefined") {
      window.removeEventListener("kitabsunoNativeTts", this.nativeEventHandler);
      this.nativeEventHandler = null;
    }
  }

  private attachNativeListener(): void {
    if (typeof window === "undefined" || this.nativeEventHandler) return;
    const handler = (ev: Event) => {
      const detail = (ev as CustomEvent<NativeTtsEventDetail>).detail;
      if (!detail || !detail.id) return;
      const meta = this.nativeUtteranceMap.get(detail.id);
      if (!meta || !this.isPlaying) return;

      const { sentenceIdx, segment } = meta;

      if (detail.type === "start") {
        this.activeSentenceIdx = sentenceIdx;
        this.activeVoiceLanguage = segment.language;
        if (segment.startWordIndex > 0) {
          this.activeWordIdx = segment.startWordIndex;
        } else {
          // Wait for genuine onRangeStart before highlighting individual words
          this.activeWordIdx = -1;
        }
        this.isBuffering = false;
        this.emitState();

        // Pre-queue sentence + 1 seamlessly while this sentence starts
        this.enqueueNextNativeSentence(this.playSessionId, sentenceIdx + 1);
        return;
      }

      if (detail.type === "range" && typeof detail.start === "number") {
        const mappedWord = this.mapCharOffsetToWord(segment, detail.start);
        if (mappedWord >= 0 && mappedWord !== this.activeWordIdx) {
          this.activeSentenceIdx = sentenceIdx;
          this.activeWordIdx = mappedWord;
          this.emitState();
        }
        return;
      }

      if (detail.type === "error") {
        // On any native TTS error: stop playback immediately, KEEP exact reading position,
        // never skip ahead and never mark the book finished.
        this.nativeUtteranceMap.delete(detail.id);
        this.queuedSentenceCache.delete(sentenceIdx);
        this.playSessionId++;
        this.stopEngineOnly();
        this.isPlaying = false;
        this.isBuffering = false;
        this.activeSentenceIdx = sentenceIdx;
        this.activeWordIdx = segment.startWordIndex > 0 ? segment.startWordIndex : -1;
        this.missingVoiceLanguage = segment.language;
        this.errorRequiresVoiceInstall = segment.language !== "ur";
        this.fallbackNotice =
          segment.language === "ur"
            ? "Urdu audio (voice) is coming soon. Urdu reading, text display, and OCR stay active."
            : segment.language === "ar"
              ? "Arabic voice could not play. Check or install an Arabic voice in Text-to-Speech settings."
              : "Playback paused because the device voice encountered an error. Tap Install voice to check your speech engine.";
        this.emitState();
        return;
      }

      if (detail.type === "done") {
        this.nativeUtteranceMap.delete(detail.id);
        const queued = this.queuedSentenceCache.get(sentenceIdx);
        const lastUttId = queued?.uttIds[queued.uttIds.length - 1];
        if (lastUttId === detail.id) {
          this.queuedSentenceCache.delete(sentenceIdx);
          // Advance if no next sentence was already queued on Android native queue
          const nextIdx = sentenceIdx + 1;
          if (nextIdx >= this.sentences.length) {
            this.isPlaying = false;
            this.activeWordIdx = -1;
            this.emitState();
            this.onFinishAll();
          } else {
            const nextQueued = this.queuedSentenceCache.get(nextIdx);
            if (!nextQueued || !nextQueued.dispatched) {
              this.startNativeAndroidQueue(this.playSessionId, nextIdx, 0);
            }
          }
        }
      }
    };

    this.nativeEventHandler = handler;
    window.addEventListener("kitabsunoNativeTts", handler);
  }

  private mapCharOffsetToWord(
    segment: DeviceTtsSegment,
    charOffset: number
  ): number {
    for (const span of segment.wordSpans) {
      if (charOffset >= span.charStart && charOffset <= span.charEnd) {
        return span.wordIndexInSentence;
      }
    }
    for (const span of segment.wordSpans) {
      if (charOffset >= span.charStart - 1 && charOffset <= span.charEnd + 2) {
        return span.wordIndexInSentence;
      }
    }
    let nearestIdx = -1;
    let bestDist = Infinity;
    for (const span of segment.wordSpans) {
      const dist =
        charOffset < span.charStart
          ? span.charStart - charOffset
          : charOffset > span.charEnd
            ? charOffset - span.charEnd
            : 0;
      if (dist <= 4 && dist < bestDist) {
        bestDist = dist;
        nearestIdx = span.wordIndexInSentence;
      }
    }
    return nearestIdx;
  }

  private enqueueNativeSentence(
    session: number,
    sentenceIdx: number,
    startWordIdx: number,
    flushFirstSegment: boolean
  ): boolean {
    if (
      session !== this.playSessionId ||
      sentenceIdx < 0 ||
      sentenceIdx >= this.sentences.length
    ) {
      return false;
    }
    const existing = this.queuedSentenceCache.get(sentenceIdx);
    if (existing?.dispatched) return true;

    const bridge = getNativeTtsBridge();
    if (!bridge || typeof bridge.speak !== "function") return false;

    const sentence = this.sentences[sentenceIdx];
    const segments = buildDeviceTtsSegments(sentence, startWordIdx, {
      hasArabicVoice: this.voiceStatus.hasArabicVoice,
      hasUrduVoice: this.voiceStatus.hasUrduVoice,
      stripDiacritics: this.config.stripDiacriticsForSpeech,
    });

    if (segments.length === 0) {
      return false;
    }

    const uttIds: string[] = [];
    let dispatchedCount = 0;
    for (let segIdx = 0; segIdx < segments.length; segIdx++) {
      const seg = segments[segIdx];
      const voice = pickVoiceForLanguage(
        seg.language,
        this.voiceStatus,
        this.config.preferredVoices
      );
      const bcp47 = voice?.lang || getBcp47ForLanguage(seg.language);
      const voiceName = voice?.name || "";
      const uttId = `ks_${session}_${++this.uttCounter}`;
      this.nativeUtteranceMap.set(uttId, { sentenceIdx, segment: seg });

      const queueMode = flushFirstSegment && dispatchedCount === 0 ? 0 : 1;
      let ok = bridge.speak!(
        uttId,
        seg.text,
        bcp47,
        voiceName,
        this.config.playbackRate,
        this.config.pitch,
        this.config.volume,
        queueMode
      );
      if (!ok && voiceName) {
        // Retry once letting Android pick its default locale voice in case saved voiceName became unavailable
        ok = bridge.speak!(
          uttId,
          seg.text,
          bcp47,
          "",
          this.config.playbackRate,
          this.config.pitch,
          this.config.volume,
          queueMode
        );
      }
      if (!ok) {
        this.nativeUtteranceMap.delete(uttId);
        continue;
      }

      uttIds.push(uttId);
      dispatchedCount++;

      if (seg.language === "ur") {
        this.fallbackNotice =
          "Urdu audio (voice) is coming soon. Urdu reading, text display, and OCR stay active.";
      } else if (seg.language === "ar" && !this.voiceStatus.hasArabicVoice) {
        this.fallbackNotice =
          "Arabic voice is not installed in Android TextToSpeech. Tap Install voice to download it.";
      }
    }

    if (dispatchedCount === 0) {
      return false;
    }

    this.queuedSentenceCache.set(sentenceIdx, {
      sentenceIdx,
      startWordIdx,
      segments,
      uttIds,
      dispatched: true,
    });
    return true;
  }

  private enqueueNextNativeSentence(session: number, nextIdx: number): void {
    if (session !== this.playSessionId || nextIdx >= this.sentences.length) {
      return;
    }
    let idx = nextIdx;
    while (idx < this.sentences.length) {
      if (this.enqueueNativeSentence(session, idx, 0, false)) {
        return;
      }
      idx++;
    }
  }

  private startNativeAndroidQueue(
    session: number,
    startSentenceIdx: number,
    startWordIdx: number
  ): void {
    this.activeEngineLabel = this.voiceStatus.nativeEngineName || "Android TTS";

    const currentSentence = this.sentences[startSentenceIdx];
    const queuedCurrent = currentSentence
      ? this.enqueueNativeSentence(session, startSentenceIdx, startWordIdx, true)
      : false;

    if (queuedCurrent) {
      this.activeSentenceIdx = startSentenceIdx;
      this.activeVoiceLanguage = currentSentence.language;
      this.emitState();
      // Pre-queue the next 2 sentences immediately so transitions have zero gap
      this.enqueueNextNativeSentence(session, startSentenceIdx + 1);
      this.enqueueNextNativeSentence(session, startSentenceIdx + 2);
      return;
    }

    if (session === this.playSessionId) {
      // Never skip sentences or silently fall through to finish the book on native failure.
      this.isPlaying = false;
      this.isBuffering = false;
      this.activeSentenceIdx = startSentenceIdx;
      this.activeWordIdx = startWordIdx > 0 ? startWordIdx : -1;
      const lang = currentSentence?.language || "en";
      this.missingVoiceLanguage = lang;
      this.errorRequiresVoiceInstall = lang !== "ur";
      this.fallbackNotice =
        lang === "ur"
          ? "Urdu audio (voice) is coming soon. Urdu reading, text display, and OCR stay active."
          : lang === "ar"
            ? "No Arabic voice is available. Tap Install voice to set it up in device Text-to-Speech settings."
            : "Android Text-to-Speech could not start playback. Tap Install voice to check your speech engine.";
      this.emitState();
    }
  }

  private async speakWithWebSpeech(
    session: number,
    sentenceIdx: number,
    startWordIdx: number
  ): Promise<void> {
    if (
      typeof window === "undefined" ||
      !("speechSynthesis" in window)
    ) {
      this.isPlaying = false;
      this.fallbackNotice =
        "Speech synthesis is unavailable in this browser.";
      this.emitState();
      return;
    }

    this.activeEngineLabel = "Browser Speech";
    const synth = window.speechSynthesis;

    let idx = sentenceIdx;
    let firstWord = startWordIdx;

    while (idx < this.sentences.length && session === this.playSessionId) {
      const sentence = this.sentences[idx];
      const segments = buildDeviceTtsSegments(sentence, firstWord, {
        hasArabicVoice: this.voiceStatus.hasArabicVoice,
        hasUrduVoice: this.voiceStatus.hasUrduVoice,
        stripDiacritics: this.config.stripDiacriticsForSpeech,
      });
      firstWord = 0;

      if (segments.length === 0) {
        idx++;
        continue;
      }

      this.activeSentenceIdx = idx;
      this.activeVoiceLanguage = sentence.language;
      this.activeWordIdx = -1;
      this.emitState();

      for (const seg of segments) {
        if (session !== this.playSessionId) return;
        const outcome = await this.speakSingleWebSegment(synth, session, idx, seg);
        if (outcome === "error") {
          if (session !== this.playSessionId) return;
          this.isPlaying = false;
          this.isBuffering = false;
          this.activeSentenceIdx = idx;
          this.activeWordIdx = seg.startWordIndex > 0 ? seg.startWordIndex : -1;
          this.missingVoiceLanguage = seg.language;
          this.errorRequiresVoiceInstall = seg.language !== "ur";
          this.fallbackNotice =
            seg.language === "ur"
              ? "Urdu audio (voice) is coming soon. Urdu reading, text display, and OCR stay active."
              : seg.language === "ar"
                ? "Arabic voice is unavailable or failed. Install an Arabic voice in your device speech settings."
                : "Speech playback paused due to a voice error. Install or check a voice in device speech settings.";
          this.emitState();
          return;
        }
        if (outcome === "cancelled") {
          return;
        }
      }

      idx++;
    }

    if (session === this.playSessionId) {
      this.isPlaying = false;
      this.activeWordIdx = -1;
      this.emitState();
      this.onFinishAll();
    }
  }

  private speakSingleWebSegment(
    synth: SpeechSynthesis,
    session: number,
    sentenceIdx: number,
    seg: DeviceTtsSegment
  ): Promise<"done" | "error" | "cancelled"> {
    return new Promise((resolve) => {
      if (session !== this.playSessionId) {
        resolve("cancelled");
        return;
      }

      const utt = new SpeechSynthesisUtterance(seg.text);
      const picked = pickVoiceForLanguage(
        seg.language,
        this.voiceStatus,
        this.config.preferredVoices
      );
      const browserVoice = picked
        ? this.voiceStatus.browserVoices.find((bv) => bv.name === picked.name)
        : undefined;

      if (browserVoice) {
        utt.voice = browserVoice;
        utt.lang = browserVoice.lang;
      } else {
        utt.lang = getBcp47ForLanguage(seg.language);
      }

      utt.rate = Math.max(0.5, Math.min(3.0, this.config.playbackRate));
      utt.pitch = Math.max(0.5, Math.min(2.0, this.config.pitch));
      utt.volume = Math.max(0, Math.min(1, this.config.volume));

      utt.onstart = () => {
        if (session !== this.playSessionId) return;
        this.activeSentenceIdx = sentenceIdx;
        this.activeVoiceLanguage = seg.language;
        if (seg.startWordIndex > 0) {
          this.activeWordIdx = seg.startWordIndex;
        } else {
          this.activeWordIdx = -1;
        }
        this.emitState();
      };

      utt.onboundary = (event) => {
        if (session !== this.playSessionId) return;
        if (typeof event.charIndex === "number") {
          const mapped = this.mapCharOffsetToWord(seg, event.charIndex);
          if (mapped >= 0 && mapped !== this.activeWordIdx) {
            this.activeWordIdx = mapped;
            this.emitState();
          }
        }
      };

      utt.onend = () => {
        this.currentWebUtterance = null;
        resolve(session === this.playSessionId ? "done" : "cancelled");
      };
      utt.onerror = (ev) => {
        this.currentWebUtterance = null;
        const errCode = (ev as SpeechSynthesisErrorEvent | undefined)?.error;
        if (session !== this.playSessionId || errCode === "canceled" || errCode === "interrupted") {
          resolve("cancelled");
          return;
        }
        resolve("error");
      };

      this.currentWebUtterance = utt;
      try {
        synth.speak(utt);
      } catch {
        this.currentWebUtterance = null;
        resolve("error");
      }
    });
  }

  private stopEngineOnly(): void {
    this.nativeUtteranceMap.clear();
    this.queuedSentenceCache.clear();
    const bridge = getNativeTtsBridge();
    if (bridge && typeof bridge.stop === "function") {
      try {
        bridge.stop();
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
    this.currentWebUtterance = null;
    void this.currentWebUtterance;
  }

  private emitState(): void {
    this.onStateChange({
      isPlaying: this.isPlaying,
      isBuffering: this.isBuffering,
      activeSentenceIdx: this.activeSentenceIdx,
      activeWordIdx: this.activeWordIdx,
      activeEngineLabel: this.activeEngineLabel,
      activeVoiceLanguage: this.activeVoiceLanguage,
      fallbackNotice: this.fallbackNotice,
      missingVoiceLanguage: this.missingVoiceLanguage,
      errorRequiresVoiceInstall: this.errorRequiresVoiceInstall,
    });
  }
}
