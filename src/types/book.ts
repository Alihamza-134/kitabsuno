export type LanguageCode = "ur" | "ar" | "en" | "mixed";
export type MonolingualCode = "ur" | "ar" | "en";
export type BookSourceType = "pdf" | "docx" | "image" | "text";

export interface WordToken {
  id: string;
  text: string;
  cleanText: string;
  isSpeakable: boolean;
  isLatin: boolean;
  scriptTag?: MonolingualCode;
  charStart: number;
  charEnd: number;
  weight: number;
  cumWeightStart: number;
  cumWeightEnd: number;
  paragraphIndex: number;
  sentenceIndex: number;
  wordIndexInSentence: number;
  globalWordIndex: number;
}

export interface TtsScriptSegment {
  language: MonolingualCode;
  text: string;
  startWordIndex: number;
  endWordIndex: number;
}

export interface SentenceChunk {
  id: string;
  paragraphIndex: number;
  sentenceIndex: number;
  text: string;
  language: MonolingualCode;
  dir: "rtl" | "ltr";
  words: WordToken[];
  ttsSegments?: TtsScriptSegment[];
  totalWeight: number;
  estimatedDurationSec: number;
}

export interface ParagraphBlock {
  id: string;
  index: number;
  text: string;
  language: LanguageCode;
  dir: "rtl" | "ltr";
  sentences: SentenceChunk[];
}

export interface ParsedDocument {
  paragraphs: ParagraphBlock[];
  sentences: SentenceChunk[];
  totalWords: number;
  primaryLanguage: LanguageCode;
}

export interface BookPage {
  pageNumber: number;
  text: string;
  isScanned?: boolean;
  ocrStatus?: "done" | "pending" | "processing" | "error";
  imageDataUrl?: string;
  ocrNotes?: string;
}

export interface ReadingProgress {
  pageIndex?: number;
  sentenceIndex: number;
  wordIndexInSentence: number;
  progressPct: number;
  updatedAt: number;
}

export interface PageBookmark {
  pageNumber: number;
  label?: string;
  excerpt?: string;
  createdAt: number;
}

export interface Book {
  id: string;
  title: string;
  sourceType: BookSourceType;
  primaryLanguage: LanguageCode;
  createdAt: number;
  updatedAt: number;
  pages: BookPage[];
  rawText: string;
  lastRead: ReadingProgress;
  bookmarks?: number[];
  bookmarkItems?: PageBookmark[];
  isSample?: boolean;
  hasStoredPdfBlob?: boolean;
  coverDataUrl?: string;
}

export type CloudTtsProvider = "auto" | "google_cloud" | "gemini" | "neural";
export type ReadingSurfaceMode = "standard" | "sepia" | "high-contrast";
export type LineSpacingMode = "compact" | "comfortable" | "relaxed";
export type PageWidthMode = "narrow" | "standard" | "wide";

export interface ReaderSettings {
  theme: "light" | "dark";
  readingSurface?: ReadingSurfaceMode;
  fontSize: number;
  lineSpacing?: LineSpacingMode;
  pageWidth?: PageWidthMode;
  dyslexiaFriendly?: boolean;
  focusRuler?: boolean;
  reduceMotion?: boolean;
  strictLocalPrivacy?: boolean;
  urduFont: "nastaliq" | "naskh";
  playbackRate: number;
  voiceMode: "device" | "studio";
  cloudTtsProvider?: CloudTtsProvider;
  studioVoice: string;
  preferredAiVoices?: {
    ur?: string;
    ar?: string;
    en?: string;
  };
  ocrSpeedMode: "fast" | "accurate";
  preferredViewMode: "original" | "text" | "split";
  autoScroll: boolean;
  keepScreenAwake?: boolean;
  notifyOcrComplete?: boolean;
  preferredVoices: {
    ur?: string;
    ar?: string;
    en?: string;
  };
}

export interface DeviceVoiceStatus {
  urVoices: SpeechSynthesisVoice[];
  arVoices: SpeechSynthesisVoice[];
  enVoices: SpeechSynthesisVoice[];
  allVoices: SpeechSynthesisVoice[];
  hasUrduVoice: boolean;
  hasArabicVoice: boolean;
  hasEnglishVoice: boolean;
  isAndroid: boolean;
  isIOS: boolean;
}
