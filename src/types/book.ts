export type LanguageCode = "ur" | "ar" | "en" | "mixed";
export type MonolingualCode = "ur" | "ar" | "en";
export type BookSourceType = "pdf" | "docx" | "epub" | "image" | "text";
export type OcrLanguageOverride = "auto" | "ur" | "ar" | "en" | "mixed";
export type UiLanguage = "en" | "ur";
export type HighlightColor = "yellow" | "green" | "blue" | "pink";
export type ActiveHighlightTheme = "gold" | "teal" | "amber" | "sage";
export type ThemeMode = "system" | "light" | "dark" | "sepia" | "amoled";
export type OcrQualityMode = "fast" | "balanced" | "accurate";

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

export type OcrEngineId =
  | "auto"
  | "tesseract-urdu-nastaliq"
  | "tesseract-arabic-naskh"
  | "tesseract-per-line"
  | "onnx-ppocrv5"
  | "tesseract-eng";

export interface OcrAttemptDiagnostic {
  engine: string;
  model: string;
  language: string;
  psm?: number;
  qualityScore: number;
  meanConfidence: number;
  dictionaryMatchRatio: number;
  scriptConsistency: number;
  charPlausibility: number;
  passed: boolean;
  failureReasons: string[];
  preview?: string;
}

export interface OcrDiagnostics {
  detectedImageScript: "arabic_script" | "latin" | "mixed" | "unknown";
  imageScriptScores?: {
    arabic: number;
    latin: number;
    dotShare: number;
    wideLigatureShare: number;
  };
  chosenEngine: string;
  chosenModel: string;
  chosenLanguage: string;
  qualityScore: number;
  meanConfidence: number;
  dictionaryMatchRatio: number;
  scriptConsistency: number;
  charPlausibility: number;
  passedGate: boolean;
  watermarkMasked: boolean;
  maskedBands?: Array<{
    role: string;
    topPct: number;
    heightPct: number;
    reason: string;
  }>;
  skippedLines?: string[];
  attemptHistory?: OcrAttemptDiagnostic[];
  failureReason?: string;
  timestamp: number;
}

export interface BookPage {
  pageNumber: number;
  text: string;
  chapterTitle?: string;
  isScanned?: boolean;
  ocrStatus?: "done" | "pending" | "processing" | "error" | "low_quality";
  imageDataUrl?: string;
  ocrNotes?: string;
  ocrConfidence?: number;
  ocrEngine?: string;
  ocrVersion?: number;
  ocrDiagnostics?: OcrDiagnostics;
  userEdited?: boolean;
  ocrWordBoxes?: Array<{
    text: string;
    leftPct: number;
    topPct: number;
    widthPct: number;
    heightPct: number;
  }>;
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

export interface BookNote {
  id: string;
  pageNumber: number;
  text: string;
  excerpt?: string;
  createdAt: number;
  updatedAt: number;
}

export interface BookHighlight {
  id: string;
  pageNumber: number;
  sentenceIndex: number;
  wordIndex?: number;
  text: string;
  color: HighlightColor;
  note?: string;
  createdAt: number;
}

export type SourceUriAccess = "persisted" | "temporary" | "missing" | "cache-copy";

export interface LinkedFolder {
  id: string;
  uri: string;
  displayName: string;
  addedAt: number;
  lastScannedAt: number;
  bookCount: number;
  valid?: boolean;
}

export interface Book {
  id: string;
  title: string;
  author?: string;
  sourceType: BookSourceType;
  primaryLanguage: LanguageCode;
  createdAt: number;
  updatedAt: number;
  pages: BookPage[];
  rawText: string;
  lastRead: ReadingProgress;
  isFinished?: boolean;
  bookmarks?: number[];
  bookmarkItems?: PageBookmark[];
  notes?: BookNote[];
  highlights?: BookHighlight[];
  chapters?: Array<{ title: string; pageNumber: number }>;
  isSample?: boolean;
  hasStoredPdfBlob?: boolean;
  hasFolderOriginal?: boolean;
  sourceUri?: string;
  sourceUriPersisted?: boolean;
  sourceUriAccess?: SourceUriAccess;
  linkedFolderId?: string;
  linkedFolderName?: string;
  fingerprint?: string;
  lastModified?: number;
  canDeleteOriginal?: boolean;
  coverDataUrl?: string;
  contentHash?: string;
  fileSizeBytes?: number;
  originalFileName?: string;
  originalExt?: string;
}

export type ReadingSurfaceMode = "standard" | "sepia" | "high-contrast";
export type LineSpacingMode = "compact" | "comfortable" | "relaxed";
export type PageWidthMode = "narrow" | "standard" | "wide";

export interface ReaderSettings {
  theme: ThemeMode;
  readingSurface?: ReadingSurfaceMode;
  fontSize: number; // 14..40 (up to 200%)
  fontScalePct: number; // 80..200
  lineSpacing?: LineSpacingMode;
  pageWidth?: PageWidthMode;
  dyslexiaFriendly?: boolean;
  focusRuler?: boolean;
  reduceMotion?: boolean;
  strictLocalPrivacy?: boolean;
  uiLanguage: UiLanguage;
  urduFont: "nastaliq" | "naskh";
  playbackRate: number;
  pitch: number;
  volume: number;
  voiceMode: "device";
  ocrLanguageOverride: OcrLanguageOverride;
  stripDiacriticsForSpeech: boolean;
  skipWatermarksAndUrls: boolean;
  autoOcr: boolean;
  autoContinueNextPage: boolean;
  volumeButtonPageTurn: boolean;
  highlightColor: ActiveHighlightTheme;
  ocrSpeedMode: "fast" | "accurate";
  ocrQuality: OcrQualityMode;
  preferredViewMode: "original" | "text" | "split";
  autoScroll: boolean;
  keepScreenAwake?: boolean;
  notifyOcrComplete?: boolean;
  onboardingCompleted: boolean;
  cacheMaxMb?: number;
  keepSharedIntentCopy?: boolean;
  preferredVoices: {
    ur?: string;
    ar?: string;
    en?: string;
  };
}

export interface UnifiedVoiceOption {
  name: string;
  lang: string;
  languageCode: MonolingualCode | "other";
  isLocal: boolean;
  isNativeAndroid: boolean;
  label?: string;
}

export interface DeviceVoiceStatus {
  voices: UnifiedVoiceOption[];
  urVoices: UnifiedVoiceOption[];
  arVoices: UnifiedVoiceOption[];
  enVoices: UnifiedVoiceOption[];
  otherVoices: UnifiedVoiceOption[];
  browserVoices: SpeechSynthesisVoice[];
  hasUrduVoice: boolean;
  hasArabicVoice: boolean;
  hasEnglishVoice: boolean;
  isAndroid: boolean;
  isIOS: boolean;
  nativeEngineName: string;
}

export interface ImportPreviewDraft {
  id: string;
  fileName: string;
  fileSizeBytes: number;
  title: string;
  author: string;
  sourceType: BookSourceType;
  pageCount: number;
  detectedLanguage: LanguageCode;
  isScannedDoc: boolean;
  autoRunOcr: boolean;
  languageOverride: OcrLanguageOverride;
  sampleLines: string[];
  hasGarbledText: boolean;
  coverDataUrl?: string;
  pages: BookPage[];
  chapters?: Array<{ title: string; pageNumber: number }>;
  sourceFile?: File;
  sourceContentUri?: string;
  sourceUri?: string;
  sourceUriPersisted?: boolean;
  sourceUriAccess?: SourceUriAccess;
  linkedFolderId?: string;
  linkedFolderName?: string;
  fingerprint?: string;
  lastModified?: number;
  canDeleteOriginal?: boolean;
  contentHash?: string;
  originalExt?: string;
}

export type LibraryFolderBackend =
  | "android-media"
  | "android-saf"
  | "web-fsa"
  | "opfs"
  | "none";

export interface LibraryFolderConfig {
  backend: LibraryFolderBackend;
  uri?: string;
  path?: string;
  cachePath?: string;
  rootSubdir?: string;
  displayName: string;
  configuredAt: number;
}

export type DeleteBookMode = "appOnly" | "deleteFiles";

export interface DeleteFailureDetail {
  bookId: string;
  title: string;
  mode: DeleteBookMode;
  failedSteps: string[];
  errors: string[];
}

export interface PendingDeleteBatch {
  batchId: string;
  bookIds: string[];
  mode: DeleteBookMode;
  createdAt: number;
  expiresAt: number;
  snapshots: Book[];
}


