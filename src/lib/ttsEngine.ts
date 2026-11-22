import type {
  DeviceVoiceStatus,
  MonolingualCode,
  ReaderSettings,
  SentenceChunk,
  TtsScriptSegment,
} from "../types/book";
import { sliceTtsSegmentsFromWord } from "./textProcessor";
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

export function inspectDeviceVoices(): DeviceVoiceStatus {
  const synth =
    typeof window !== "undefined" && "speechSynthesis" in window
      ? window.speechSynthesis
      : null;
  const allVoices = synth ? synth.getVoices() : [];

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

  return {
    urVoices,
    arVoices,
    enVoices,
    allVoices,
    hasUrduVoice: urVoices.length > 0,
    hasArabicVoice: arVoices.length > 0,
    hasEnglishVoice: enVoices.length > 0,
    isAndroid,
    isIOS,
  };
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

export interface TtsCallbacks {
  onPositionChange: (sentenceIndex: number, wordIndexInSentence: number) => void;
  onPlayStateChange: (isPlaying: boolean) => void;
  onLoadingAudioChange: (isLoading: boolean) => void;
  onNotice: (notice: string | null) => void;
  onFallbackToDevice?: (reason: string) => void;
  onFinishedBook: () => void;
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

  // Studio AI audio state
  private audioEl: HTMLAudioElement | null = null;
  private rafId: number | null = null;
  private audioCache = new Map<string, string>(); // key -> objectUrl
  private pendingFetches = new Map<string, Promise<string>>();

  private cacheMemoryAudioUrl(key: string, url: string): void {
    if (this.audioCache.size >= 60 && !this.audioCache.has(key)) {
      const oldestKey = this.audioCache.keys().next().value;
      if (oldestKey) {
        const oldestUrl = this.audioCache.get(oldestKey);
        this.audioCache.delete(oldestKey);
        if (oldestUrl) URL.revokeObjectURL(oldestUrl);
      }
    }
    this.audioCache.set(key, url);
  }

  constructor(settings: ReaderSettings, callbacks: TtsCallbacks) {
    this.settings = settings;
    this.callbacks = callbacks;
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

    if (this.audioEl) {
      this.audioEl.playbackRate = next.playbackRate;
    }

    if (
      this.isPlaying &&
      (rateChanged || modeChanged || providerChanged || voiceChanged)
    ) {
      // Restart seamlessly from exact current word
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

  public setCursorSilently(sentenceIndex: number, wordIndexInSentence: number): void {
    this.currentSentenceIdx = Math.max(
      0,
      Math.min(sentenceIndex, Math.max(0, this.sentences.length - 1))
    );
    const sentence = this.sentences[this.currentSentenceIdx];
    this.currentWordIdx = sentence
      ? Math.max(0, Math.min(wordIndexInSentence, Math.max(0, sentence.words.length - 1)))
      : 0;
    this.callbacks.onPositionChange(this.currentSentenceIdx, this.currentWordIdx);
  }

  public playFrom(sentenceIndex: number, wordIndexInSentence = 0): void {
    if (this.sentences.length === 0) return;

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
    this.callbacks.onPositionChange(this.currentSentenceIdx, this.currentWordIdx);

    this.speakCurrentSentence(activeToken);
  }

  public togglePlayPause(): void {
    if (this.isPlaying) {
      this.pause();
    } else {
      this.playFrom(this.currentSentenceIdx, this.currentWordIdx);
    }
  }

  public pause(): void {
    this.stopInternal(true);
  }

  public stop(): void {
    this.stopInternal(true);
  }

  public skipSeconds(deltaSeconds: number): void {
    if (this.sentences.length === 0) return;

    const wasPlaying = this.isPlaying;
    const rate = this.settings.playbackRate || 1;
    let remainingDelta = deltaSeconds * rate; // convert playback seconds to 1.0x content seconds

    let sIdx = this.currentSentenceIdx;
    let wIdx = this.currentWordIdx;

    if (remainingDelta > 0) {
      while (remainingDelta > 0 && sIdx < this.sentences.length) {
        const sent = this.sentences[sIdx];
        const word = sent.words[wIdx];
        const startWeight = word ? word.cumWeightStart : 0;
        const secPerWeight = sent.estimatedDurationSec / sent.totalWeight;
        const remainingInSentence = (sent.totalWeight - startWeight) * secPerWeight;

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
          const targetWeight = Math.max(0, currentWeight - backDelta / secPerWeight);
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
    for (const url of this.audioCache.values()) {
      URL.revokeObjectURL(url);
    }
    this.audioCache.clear();
  }

  private stopInternal(emitState: boolean): void {
    this.runToken++;
    this.isPlaying = false;
    this.clearTimers();

    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore
      }
    }

    if (this.audioEl) {
      try {
        this.audioEl.pause();
        this.audioEl.onended = null;
        this.audioEl.onerror = null;
      } catch {
        // Ignore
      }
      this.audioEl = null;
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
      this.speakWithStudioAi(sentence, startWord.wordIndexInSentence, spokenText, activeToken);
    } else {
      this.speakWithDeviceVoice(sentence, startWord.wordIndexInSentence, spokenText, activeToken, true);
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
    if (typeof window === "undefined" || !("speechSynthesis" in window)) {
      this.callbacks.onNotice(
        "Device speech synthesis is not supported in this browser. Switch to Studio AI Voice in Voice Settings."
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

    const isOnline = typeof navigator === "undefined" ? true : navigator.onLine;
    const localOnly =
      Boolean(this.settings.strictLocalPrivacy) ||
      isStrictLocalPrivacyEnabled();
    const voiceStatus = inspectDeviceVoices();
    const taggedSegments = sliceTtsSegmentsFromWord(sentence, startWordIdx);

    // If any Arabic/Urdu segment lacks a matching OS voice on this device and cloud fallback is permitted & online, use Studio AI Voice seamlessly
    const needsCloudFallback = taggedSegments.some(
      (seg) =>
        (seg.language === "ur" || seg.language === "ar") &&
        !pickVoiceForLanguage(
          seg.language,
          voiceStatus,
          this.settings.preferredVoices
        )
    );
    if (needsCloudFallback && allowCloudFallback && isOnline && !localOnly) {
      void this.speakWithStudioAi(sentence, startWordIdx, spokenText, activeToken);
      return;
    }

    // Multi-script sentence: speak each tagged segment sequentially with its native OS voice
    if (taggedSegments.length > 1) {
      const speakSegmentAt = (segIdx: number) => {
        if (activeToken !== this.runToken || !this.isPlaying) return;
        const seg = taggedSegments[segIdx];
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
          const ratio = Math.min(
            1,
            (event.charIndex || 0) / Math.max(1, seg.text.length)
          );
          const targetWeight = segWeightStart + ratio * segTotalWeight;
          const matched = segWords.find((w) => w.cumWeightEnd >= targetWeight);
          if (matched) {
            segBoundarySeen = true;
            this.currentWordIdx = matched.wordIndexInSentence;
            this.callbacks.onPositionChange(
              this.currentSentenceIdx,
              this.currentWordIdx
            );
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
          this.callbacks.onNotice(
            `Device voice error (${ev.error}). Try switching to Studio AI Voice in Voice Settings.`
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

    const activeLang = taggedSegments[0]?.language || sentence.language;
    const chosenVoice = pickVoiceForLanguage(
      activeLang,
      voiceStatus,
      this.settings.preferredVoices
    );

    if (
      !chosenVoice &&
      (activeLang === "ur" || activeLang === "ar") &&
      allowCloudFallback &&
      isOnline &&
      !localOnly
    ) {
      // Seamlessly use Built-in Natural Voice when device lacks an OS Urdu/Arabic voice
      void this.speakWithStudioAi(sentence, startWordIdx, spokenText, activeToken);
      return;
    }

    if (
      !chosenVoice &&
      (activeLang === "ur" || activeLang === "ar") &&
      (!isOnline || localOnly)
    ) {
      this.callbacks.onNotice(
        localOnly
          ? `Local-Only Privacy Mode is active and no local ${activeLang === "ur" ? "Urdu" : "Arabic"} OS voice is installed.`
          : `Offline mode: no offline ${activeLang === "ur" ? "Urdu" : "Arabic"} device voice is installed and this sentence isn't cached yet. Install an OS voice or play cached lines.`
      );
      this.stopInternal(true);
      return;
    }

    const utteranceText =
      activeLang === "ar"
        ? spokenText
            .replace(/\u06A9/g, "\u0643")
            .replace(/[\u06C1\u06BE]/g, "\u0647")
            .replace(/\u06C3/g, "\u0629")
            .replace(/[\u06CC\u06D2]/g, "\u064A")
            .replace(/\u06D4/g, ".")
        : spokenText;

    const utterance = new SpeechSynthesisUtterance(utteranceText);
    utterance.lang = chosenVoice?.lang || getBcp47ForLanguage(activeLang);
    if (chosenVoice) {
      utterance.voice = chosenVoice;
    }
    utterance.rate = this.settings.playbackRate;

    const startWord = sentence.words[startWordIdx];
    const baseCharOffset = startWord ? startWord.charStart : 0;
    const baseWeightOffset = startWord ? startWord.cumWeightStart : 0;
    const remainingWeight = Math.max(0.5, sentence.totalWeight - baseWeightOffset);
    const totalExpectedSec =
      ((sentence.estimatedDurationSec * (remainingWeight / sentence.totalWeight)) /
        this.settings.playbackRate) *
      this.calibrationFactor;

    this.boundaryObserved = false;
    const startedAt = performance.now();

    // Start smooth weighted fallback timer (critical for Android & Urdu voices where onboundary rarely fires)
    this.clearTimers();
    this.fallbackTimer = window.setInterval(() => {
      if (activeToken !== this.runToken || !this.isPlaying || this.boundaryObserved) {
        return;
      }
      const elapsedSec = (performance.now() - startedAt) / 1000;
      const ratio = Math.min(0.98, elapsedSec / Math.max(0.35, totalExpectedSec));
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

      const globalChar = baseCharOffset + (event.charIndex || 0);
      const matched =
        sentence.words.find(
          (w) =>
            w.wordIndexInSentence >= startWordIdx &&
            globalChar >= w.charStart &&
            globalChar <= w.charEnd + 1
        ) ||
        sentence.words.find(
          (w) =>
            w.wordIndexInSentence >= startWordIdx && w.charStart >= globalChar
        );

      if (matched) {
        this.boundaryObserved = true;
        this.currentWordIdx = matched.wordIndexInSentence;
        this.callbacks.onPositionChange(
          this.currentSentenceIdx,
          this.currentWordIdx
        );

        // Adaptive calibration from real boundary timing
        const elapsedSec = (performance.now() - startedAt) / 1000;
        const doneWeight = matched.cumWeightStart - baseWeightOffset;
        if (elapsedSec > 0.4 && doneWeight > 4) {
          const expectedSoFar =
            (sentence.estimatedDurationSec * (doneWeight / sentence.totalWeight)) /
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
      // 'interrupted' or 'canceled' are normal when seeking/pausing
      if (ev.error === "interrupted" || ev.error === "canceled") return;
      this.callbacks.onNotice(
        `Device voice error (${ev.error}). Try switching to Studio AI Voice in Voice Settings.`
      );
      this.stopInternal(true);
    };

    // Tiny delay after cancel() avoids Chrome/Android WebView swallowing the next utterance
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

  private async getStudioAudioUrl(
    text: string,
    language: MonolingualCode,
    segments?: TtsScriptSegment[]
  ): Promise<string> {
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
        const offlineUrl = URL.createObjectURL(persisted.blob);
        this.cacheMemoryAudioUrl(key, offlineUrl);
        return offlineUrl;
      }

      // 2. Prevent external cloud calls when Local-Only Privacy Mode or Offline
      if (this.settings.strictLocalPrivacy || isStrictLocalPrivacyEnabled()) {
        throw new Error("LOCAL_PRIVACY_NO_CLOUD");
      }
      if (typeof navigator !== "undefined" && !navigator.onLine) {
        throw new Error("OFFLINE_NO_CACHED_AUDIO");
      }

      const response = await fetch("/api/tts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text,
          language,
          voiceName: selectedVoice,
          provider,
          segments: payloadSegments,
        }),
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data?.error || "Studio AI Voice failed.");
      }
      const binary = atob(data.audioBase64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      const mimeType = data.mimeType || "audio/mpeg";
      const blob = new Blob([bytes], { type: mimeType });
      const url = URL.createObjectURL(blob);
      this.cacheMemoryAudioUrl(key, url);
      void saveCachedTtsAudio(key, mimeType, bytes.buffer.slice(0));
      return url;
    })().finally(() => {
      this.pendingFetches.delete(key);
    });

    this.pendingFetches.set(key, fetchPromise);
    return fetchPromise;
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
      const url = await this.getStudioAudioUrl(
        spokenText,
        sentence.language,
        activeSegments
      );
      if (activeToken !== this.runToken || !this.isPlaying) return;

      this.callbacks.onLoadingAudioChange(false);

      // Prefetch next sentence in background for gapless online & future offline reading
      const isOnline = typeof navigator === "undefined" ? true : navigator.onLine;
      const nextSentence = this.sentences[this.currentSentenceIdx + 1];
      if (isOnline && nextSentence && nextSentence.text.trim()) {
        const nextSegments = sliceTtsSegmentsFromWord(nextSentence, 0);
        this.getStudioAudioUrl(
          nextSentence.text,
          nextSentence.language,
          nextSegments
        ).catch(() => {});
      }

      const audio = new Audio(url);
      audio.playbackRate = this.settings.playbackRate;
      this.audioEl = audio;

      const startWord = sentence.words[startWordIdx];
      const baseWeightOffset = startWord ? startWord.cumWeightStart : 0;
      const remainingWeight = Math.max(0.5, sentence.totalWeight - baseWeightOffset);

      const syncLoop = () => {
        if (activeToken !== this.runToken || !this.isPlaying || !this.audioEl) {
          return;
        }
        const dur = audio.duration;
        if (Number.isFinite(dur) && dur > 0) {
          const progress = Math.min(0.999, audio.currentTime / dur);
          const targetWeight = baseWeightOffset + progress * remainingWeight;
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
        }
        this.rafId = window.requestAnimationFrame(syncLoop);
      };

      audio.onended = () => {
        if (activeToken !== this.runToken || !this.isPlaying) return;
        const dur = audio.duration;
        if (Number.isFinite(dur) && dur > 0.6) {
          const expectedAt1x =
            sentence.estimatedDurationSec * (remainingWeight / sentence.totalWeight);
          if (expectedAt1x > 0.4) {
            const observedFactor = (dur * (this.settings.playbackRate || 1)) / expectedAt1x;
            this.calibrationFactor = updateLanguageTimingFactor(
              sentence.language,
              observedFactor
            );
          }
        }
        this.clearTimers();
        this.advanceToNextSentence(activeToken);
      };

      audio.onerror = () => {
        if (activeToken !== this.runToken || !this.isPlaying) return;
        this.clearTimers();
        this.fallbackToDeviceVoice(
          sentence,
          startWordIdx,
          spokenText,
          activeToken,
          "Cloud audio playback failed — switched automatically to Device Voice."
        );
      };

      await audio.play();
      if (activeToken !== this.runToken || !this.isPlaying) return;
      this.rafId = window.requestAnimationFrame(syncLoop);
    } catch (err) {
      if (activeToken !== this.runToken || !this.isPlaying) return;
      this.callbacks.onLoadingAudioChange(false);
      const msg =
        err instanceof Error ? err.message : "Cloud Natural Voice unavailable.";
      this.fallbackToDeviceVoice(
        sentence,
        startWordIdx,
        spokenText,
        activeToken,
        msg === "OFFLINE_NO_CACHED_AUDIO" || msg === "LOCAL_PRIVACY_NO_CLOUD"
          ? msg
          : `Cloud Voice unavailable (${msg}) — switched automatically to Device Voice.`
      );
    }
  }

  private fallbackToDeviceVoice(
    sentence: SentenceChunk,
    startWordIdx: number,
    spokenText: string,
    activeToken: number,
    reason: string
  ): void {
    const voiceStatus = inspectDeviceVoices();
    const hasOsVoice = Boolean(
      pickVoiceForLanguage(
        sentence.language,
        voiceStatus,
        this.settings.preferredVoices
      )
    );
    if (hasOsVoice) {
      recordMistakeRecovery();
      this.callbacks.onNotice(
        reason === "LOCAL_PRIVACY_NO_CLOUD"
          ? "Local-Only Privacy Mode: playing with your on-device voice."
          : reason === "OFFLINE_NO_CACHED_AUDIO"
            ? "Offline mode: switched automatically to your local Device Voice."
            : `${reason} Using local device voice.`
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
          ? `Local-Only Privacy Mode: Cloud TTS is blocked and no local ${langLabel} OS voice is installed.`
          : reason === "OFFLINE_NO_CACHED_AUDIO"
            ? `Offline mode: no cached audio for this sentence yet and no offline ${langLabel} device voice is installed. Previously cached lines still play offline.`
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
): Promise<HTMLAudioElement> {
  if (isStrictLocalPrivacyEnabled()) {
    throw new Error(
      "Local-Only Privacy Mode is active. Disable it in Compliance & Privacy settings to preview Cloud voices."
    );
  }
  if (typeof navigator !== "undefined" && !navigator.onLine) {
    throw new Error(
      "You are offline. Reconnect to preview Cloud voices, or test offline Device Voices below."
    );
  }
  const response = await fetch("/api/tts", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      text: sampleText,
      voiceName,
      provider,
    }),
  });
  const data = await response.json();
  if (!response.ok) {
    throw new Error(data?.error || "Could not preview AI voice.");
  }
  const binary = atob(data.audioBase64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const blob = new Blob([bytes], { type: data.mimeType || "audio/wav" });
  const url = URL.createObjectURL(blob);
  const audio = new Audio(url);
  audio.onended = () => URL.revokeObjectURL(url);
  await audio.play();
  return audio;
}

