import type { MonolingualCode } from "../types/book";

const ADAPTIVE_STORAGE_KEY = "kitabsuno_adaptive_ai_v1";
const TRAINING_PAIRS_STORAGE_KEY = "kitabsuno_training_pairs_v1";

export interface LearnedOcrCorrection {
  id: string;
  wrong: string;
  correct: string;
  bookId?: string;
  hits: number;
  updatedAt: number;
  source: "auto-diff" | "manual";
}

export interface LearnedWordRule {
  id: string;
  word: string;
  cleanKey: string;
  bookId?: string;
  forcedScript?: MonolingualCode;
  spokenAs?: string;
  hits: number;
  updatedAt: number;
}

export interface AdaptiveTrainingPair {
  id: string;
  bookId: string;
  pageNumber: number;
  language?: string;
  engine?: string;
  beforeText: string;
  correctedText: string;
  imageCropDataUrl?: string;
  createdAt: number;
}

export interface AdaptiveLearningStats {
  editsLearned: number;
  autoFixesApplied: number;
  pronunciationsLearned: number;
  offlineRecoveries: number;
}

export interface AdaptiveLearningProfile {
  enabled: boolean;
  autoApplyRepeatedFixes: boolean;
  ocrCorrections: LearnedOcrCorrection[];
  wordRules: LearnedWordRule[];
  timingFactors: Record<MonolingualCode, number>;
  stats: AdaptiveLearningStats;
}

const DEFAULT_PROFILE: AdaptiveLearningProfile = {
  enabled: true,
  autoApplyRepeatedFixes: true,
  ocrCorrections: [],
  wordRules: [],
  timingFactors: {
    ur: 1.0,
    ar: 1.0,
    en: 1.0,
  },
  stats: {
    editsLearned: 0,
    autoFixesApplied: 0,
    pronunciationsLearned: 0,
    offlineRecoveries: 0,
  },
};

export function normalizeWordLookupKey(word: string): string {
  return word
    .trim()
    .replace(/^[\s"'`“”‘’«»()[\]{}.,،۔؟!؛:]+|[\s"'`“”‘’«»()[\]{}.,،۔؟!؛:]+$/g, "")
    .toLowerCase();
}

export function loadAdaptiveProfile(): AdaptiveLearningProfile {
  try {
    const raw = localStorage.getItem(ADAPTIVE_STORAGE_KEY);
    if (!raw) return structuredCloneSafe(DEFAULT_PROFILE);
    const parsed = JSON.parse(raw) as Partial<AdaptiveLearningProfile>;
    return {
      enabled: parsed.enabled !== false,
      autoApplyRepeatedFixes: parsed.autoApplyRepeatedFixes !== false,
      ocrCorrections: Array.isArray(parsed.ocrCorrections)
        ? parsed.ocrCorrections
        : [],
      wordRules: Array.isArray(parsed.wordRules) ? parsed.wordRules : [],
      timingFactors: {
        ...DEFAULT_PROFILE.timingFactors,
        ...(parsed.timingFactors || {}),
      },
      stats: {
        ...DEFAULT_PROFILE.stats,
        ...(parsed.stats || {}),
      },
    };
  } catch {
    return structuredCloneSafe(DEFAULT_PROFILE);
  }
}

function structuredCloneSafe<T>(obj: T): T {
  return JSON.parse(JSON.stringify(obj)) as T;
}

export function saveAdaptiveProfile(profile: AdaptiveLearningProfile): void {
  try {
    const bounded: AdaptiveLearningProfile = {
      ...profile,
      ocrCorrections: [...profile.ocrCorrections]
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, 350),
      wordRules: [...profile.wordRules]
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, 350),
    };
    localStorage.setItem(ADAPTIVE_STORAGE_KEY, JSON.stringify(bounded));
  } catch {
    // Ignore quota limits
  }
}

export function setAdaptiveLearningEnabled(
  enabled: boolean
): AdaptiveLearningProfile {
  const profile = loadAdaptiveProfile();
  profile.enabled = enabled;
  saveAdaptiveProfile(profile);
  return profile;
}

export function setAutoApplyRepeatedFixes(
  enabled: boolean
): AdaptiveLearningProfile {
  const profile = loadAdaptiveProfile();
  profile.autoApplyRepeatedFixes = enabled;
  saveAdaptiveProfile(profile);
  return profile;
}

export function resetAdaptiveLearning(): AdaptiveLearningProfile {
  const fresh = structuredCloneSafe(DEFAULT_PROFILE);
  saveAdaptiveProfile(fresh);
  return fresh;
}

function tokenSimilarity(a: string, b: string): number {
  if (a === b) return 1;
  const maxLen = Math.max(a.length, b.length);
  if (maxLen === 0) return 1;
  if (maxLen > 40) return 0;

  const dp = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j++) dp[j] = j;

  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j];
      if (a[i - 1] === b[j - 1]) {
        dp[j] = prev;
      } else {
        dp[j] = 1 + Math.min(prev, dp[j], dp[j - 1]);
      }
      prev = tmp;
    }
  }
  return 1 - dp[b.length] / maxLen;
}

export function loadTrainingPairs(): AdaptiveTrainingPair[] {
  try {
    const raw = localStorage.getItem(TRAINING_PAIRS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as AdaptiveTrainingPair[]) : [];
  } catch {
    return [];
  }
}

export function recordTrainingSamplePair(input: {
  bookId: string;
  pageNumber: number;
  beforeText: string;
  correctedText: string;
  imageCropDataUrl?: string;
  language?: string;
  engine?: string;
}): void {
  if (!input.correctedText.trim() || input.beforeText.trim() === input.correctedText.trim()) {
    return;
  }
  try {
    const existing = loadTrainingPairs().filter(
      (p) => !(p.bookId === input.bookId && p.pageNumber === input.pageNumber)
    );
    existing.unshift({
      id: `pair_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      bookId: input.bookId,
      pageNumber: input.pageNumber,
      beforeText: input.beforeText.slice(0, 4000),
      correctedText: input.correctedText.slice(0, 4000),
      imageCropDataUrl:
        input.imageCropDataUrl && input.imageCropDataUrl.length <= 160_000
          ? input.imageCropDataUrl
          : undefined,
      language: input.language,
      engine: input.engine,
      createdAt: Date.now(),
    });
    localStorage.setItem(
      TRAINING_PAIRS_STORAGE_KEY,
      JSON.stringify(existing.slice(0, 35))
    );
  } catch {
    // Ignore quota limits cleanly
  }
}

export function clearTrainingPairs(): void {
  try {
    localStorage.removeItem(TRAINING_PAIRS_STORAGE_KEY);
  } catch {
    // Ignore
  }
}

export function exportTrainingPairsBundleJson(): string {
  const profile = loadAdaptiveProfile();
  const pairs = loadTrainingPairs();
  return JSON.stringify(
    {
      schemaVersion: 1,
      exportedAt: Date.now(),
      note: "Offline OCR correction training pairs exported from KitabSuno for external PC/Colab fine-tuning (weights are never trained on-device).",
      pairCount: pairs.length,
      ocrCorrections: profile.ocrCorrections,
      pairs,
    },
    null,
    2
  );
}

export function exportAdaptiveDictionaryJson(): string {
  const profile = loadAdaptiveProfile();
  return JSON.stringify(
    {
      schemaVersion: 1,
      exportedAt: Date.now(),
      ocrCorrections: profile.ocrCorrections,
      wordRules: profile.wordRules,
    },
    null,
    2
  );
}

export function importAdaptiveDictionaryJson(rawJson: string): {
  importedCorrections: number;
  importedWordRules: number;
} {
  const parsed = JSON.parse(rawJson) as {
    ocrCorrections?: Array<Partial<LearnedOcrCorrection>>;
    wordRules?: Array<Partial<LearnedWordRule>>;
  };
  const profile = loadAdaptiveProfile();
  const now = Date.now();
  let importedCorrections = 0;
  let importedWordRules = 0;

  if (Array.isArray(parsed.ocrCorrections)) {
    for (const item of parsed.ocrCorrections) {
      const cleanWrong = normalizeWordLookupKey(item.wrong || "");
      const cleanCorrect = (item.correct || "").trim();
      if (!cleanWrong || !cleanCorrect || cleanWrong === cleanCorrect) continue;
      const existing = profile.ocrCorrections.find(
        (c) => c.wrong === cleanWrong && (c.bookId || "") === (item.bookId || "")
      );
      if (existing) {
        existing.correct = cleanCorrect;
        existing.hits = Math.max(existing.hits, Number(item.hits) || 1);
        existing.updatedAt = now;
      } else {
        profile.ocrCorrections.push({
          id: `ocr_${now}_${Math.random().toString(36).slice(2, 7)}`,
          wrong: cleanWrong,
          correct: cleanCorrect,
          bookId: item.bookId || undefined,
          hits: Number(item.hits) || 1,
          updatedAt: now,
          source: item.source === "auto-diff" ? "auto-diff" : "manual",
        });
        importedCorrections++;
      }
    }
  }

  if (Array.isArray(parsed.wordRules)) {
    for (const item of parsed.wordRules) {
      const cleanKey = normalizeWordLookupKey(item.word || item.cleanKey || "");
      if (!cleanKey) continue;
      const existing = profile.wordRules.find(
        (r) => r.cleanKey === cleanKey && (r.bookId || "") === (item.bookId || "")
      );
      if (existing) {
        if (item.spokenAs) existing.spokenAs = item.spokenAs;
        if (item.forcedScript) existing.forcedScript = item.forcedScript;
        existing.updatedAt = now;
      } else {
        profile.wordRules.push({
          id: `word_${now}_${Math.random().toString(36).slice(2, 7)}`,
          word: (item.word || cleanKey).trim(),
          cleanKey,
          bookId: item.bookId || undefined,
          forcedScript: item.forcedScript,
          spokenAs: item.spokenAs,
          hits: Number(item.hits) || 1,
          updatedAt: now,
        });
        importedWordRules++;
      }
    }
  }

  saveAdaptiveProfile(profile);
  return { importedCorrections, importedWordRules };
}

/**
 * Learns repeatable OCR/spelling corrections whenever the user fixes text
 * in Edit Text & OCR. Aligns tokens per paragraph and extracts high-confidence
 * single-word mistake -> correction pairs, optionally saving per-book rules and
 * anonymized PC training sample pairs.
 */
export function learnFromPageEditDiff(
  beforeText: string,
  afterText: string,
  options?: {
    bookId?: string;
    pageNumber?: number;
    imageCropDataUrl?: string;
    language?: string;
    engine?: string;
  }
): number {
  const profile = loadAdaptiveProfile();
  if (!profile.enabled) return 0;
  if (!beforeText.trim() || !afterText.trim() || beforeText === afterText) {
    return 0;
  }

  if (options?.bookId && options?.pageNumber) {
    recordTrainingSamplePair({
      bookId: options.bookId,
      pageNumber: options.pageNumber,
      beforeText,
      correctedText: afterText,
      imageCropDataUrl: options.imageCropDataUrl,
      language: options.language,
      engine: options.engine,
    });
  }

  const beforeParas = beforeText
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean);
  const afterParas = afterText
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean);

  if (beforeParas.length !== afterParas.length) {
    return 0;
  }

  let learnedNow = 0;
  const now = Date.now();

  for (let p = 0; p < beforeParas.length; p++) {
    const oldTokens = beforeParas[p].split(/\s+/).filter(Boolean);
    const newTokens = afterParas[p].split(/\s+/).filter(Boolean);

    if (oldTokens.length !== newTokens.length) continue;

    for (let i = 0; i < oldTokens.length; i++) {
      const wrong = normalizeWordLookupKey(oldTokens[i]);
      const correct = normalizeWordLookupKey(newTokens[i]);
      if (!wrong || !correct || wrong === correct) continue;
      if (wrong.length < 2 || correct.length < 2) continue;
      if (!/[\p{L}]/u.test(wrong) || !/[\p{L}]/u.test(correct)) continue;

      const sim = tokenSimilarity(wrong, correct);
      if (sim < 0.35) continue;

      const existing = profile.ocrCorrections.find(
        (c) =>
          c.wrong === wrong && (c.bookId || "") === (options?.bookId || "")
      );
      if (existing) {
        existing.correct = correct;
        existing.hits += 1;
        existing.updatedAt = now;
      } else {
        profile.ocrCorrections.push({
          id: `ocr_${now}_${Math.random().toString(36).slice(2, 7)}`,
          wrong,
          correct,
          bookId: options?.bookId || undefined,
          hits: 1,
          updatedAt: now,
          source: "auto-diff",
        });
      }
      learnedNow++;
    }
  }

  if (learnedNow > 0) {
    profile.stats.editsLearned += learnedNow;
    saveAdaptiveProfile(profile);
  }
  return learnedNow;
}

/**
 * Applies learned OCR mistake corrections across extracted text.
 * Supports reversible per-book + global matching.
 */
export function applyLearnedOcrCorrections(
  text: string,
  bookId?: string
): {
  text: string;
  appliedCount: number;
} {
  const profile = loadAdaptiveProfile();
  if (
    !profile.enabled ||
    !profile.autoApplyRepeatedFixes ||
    profile.ocrCorrections.length === 0 ||
    !text
  ) {
    return { text, appliedCount: 0 };
  }

  const correctionMap = new Map<string, string>();
  // Apply global rules first, then override with book-specific rules if present
  for (const rule of profile.ocrCorrections) {
    if (!rule.bookId && rule.wrong && rule.correct && rule.wrong !== rule.correct) {
      correctionMap.set(rule.wrong, rule.correct);
    }
  }
  if (bookId) {
    for (const rule of profile.ocrCorrections) {
      if (
        rule.bookId === bookId &&
        rule.wrong &&
        rule.correct &&
        rule.wrong !== rule.correct
      ) {
        correctionMap.set(rule.wrong, rule.correct);
      }
    }
  }
  if (correctionMap.size === 0) return { text, appliedCount: 0 };

  let appliedCount = 0;
  const updated = text.replace(/(\S+)/g, (token) => {
    const clean = normalizeWordLookupKey(token);
    const fixed = clean ? correctionMap.get(clean) : undefined;
    if (!fixed || clean === fixed) return token;

    const leadingMatch = token.match(/^[\s"'`“”‘’«»()[\]{}.,،۔؟!؛:]+/);
    const trailingMatch = token.match(/[\s"'`“”‘’«»()[\]{}.,،۔؟!؛:]+$/);
    const lead = leadingMatch ? leadingMatch[0] : "";
    const trail = trailingMatch ? trailingMatch[0] : "";
    appliedCount++;
    return `${lead}${fixed}${trail}`;
  });

  if (appliedCount > 0) {
    profile.stats.autoFixesApplied += appliedCount;
    saveAdaptiveProfile(profile);
  }

  return { text: updated, appliedCount };
}

export function learnWordPronunciationRule(input: {
  word: string;
  forcedScript?: MonolingualCode;
  spokenAs?: string;
  bookId?: string;
}): AdaptiveLearningProfile {
  const profile = loadAdaptiveProfile();
  const cleanKey = normalizeWordLookupKey(input.word);
  if (!cleanKey) return profile;

  const trimmedSpoken = input.spokenAs?.trim() || undefined;
  if (!input.forcedScript && !trimmedSpoken) return profile;

  const now = Date.now();
  const existing = profile.wordRules.find(
    (r) => r.cleanKey === cleanKey && (r.bookId || "") === (input.bookId || "")
  );
  if (existing) {
    existing.word = input.word.trim();
    existing.forcedScript = input.forcedScript;
    existing.spokenAs = trimmedSpoken;
    existing.hits += 1;
    existing.updatedAt = now;
  } else {
    profile.wordRules.push({
      id: `word_${now}_${Math.random().toString(36).slice(2, 7)}`,
      word: input.word.trim(),
      cleanKey,
      bookId: input.bookId || undefined,
      forcedScript: input.forcedScript,
      spokenAs: trimmedSpoken,
      hits: 1,
      updatedAt: now,
    });
    profile.stats.pronunciationsLearned += 1;
  }

  saveAdaptiveProfile(profile);
  return profile;
}

export function addManualOcrCorrection(
  wrong: string,
  correct: string,
  bookId?: string
): AdaptiveLearningProfile {
  const profile = loadAdaptiveProfile();
  const cleanWrong = normalizeWordLookupKey(wrong);
  const cleanCorrect = correct.trim();
  if (!cleanWrong || !cleanCorrect || cleanWrong === cleanCorrect) {
    return profile;
  }
  const now = Date.now();
  const existing = profile.ocrCorrections.find(
    (c) => c.wrong === cleanWrong && (c.bookId || "") === (bookId || "")
  );
  if (existing) {
    existing.correct = cleanCorrect;
    existing.hits += 1;
    existing.updatedAt = now;
    existing.source = "manual";
  } else {
    profile.ocrCorrections.push({
      id: `ocr_${now}_${Math.random().toString(36).slice(2, 7)}`,
      wrong: cleanWrong,
      correct: cleanCorrect,
      bookId: bookId || undefined,
      hits: 1,
      updatedAt: now,
      source: "manual",
    });
    profile.stats.editsLearned += 1;
  }
  saveAdaptiveProfile(profile);
  return profile;
}

export function removeOcrCorrection(id: string): AdaptiveLearningProfile {
  const profile = loadAdaptiveProfile();
  profile.ocrCorrections = profile.ocrCorrections.filter((c) => c.id !== id);
  saveAdaptiveProfile(profile);
  return profile;
}

export function removeWordRule(id: string): AdaptiveLearningProfile {
  const profile = loadAdaptiveProfile();
  profile.wordRules = profile.wordRules.filter((w) => w.id !== id);
  saveAdaptiveProfile(profile);
  return profile;
}

export function getLearnedWordRuleMap(bookId?: string): Map<string, LearnedWordRule> {
  const profile = loadAdaptiveProfile();
  const map = new Map<string, LearnedWordRule>();
  if (!profile.enabled) return map;
  for (const rule of profile.wordRules) {
    if (!rule.bookId) map.set(rule.cleanKey, rule);
  }
  if (bookId) {
    for (const rule of profile.wordRules) {
      if (rule.bookId === bookId) map.set(rule.cleanKey, rule);
    }
  }
  return map;
}

export function getLanguageTimingFactor(lang: MonolingualCode): number {
  const profile = loadAdaptiveProfile();
  if (!profile.enabled) return 1.0;
  const val = profile.timingFactors?.[lang];
  return Number.isFinite(val) && val >= 0.65 && val <= 1.5 ? val : 1.0;
}

export function updateLanguageTimingFactor(
  lang: MonolingualCode,
  observedFactor: number
): number {
  const profile = loadAdaptiveProfile();
  if (!profile.enabled) return 1.0;
  const clamped = Math.max(0.65, Math.min(1.5, observedFactor));
  const prev = profile.timingFactors[lang] || 1.0;
  const next = Number((prev * 0.7 + clamped * 0.3).toFixed(3));
  profile.timingFactors[lang] = next;
  saveAdaptiveProfile(profile);
  return next;
}

export function recordMistakeRecovery(): void {
  const profile = loadAdaptiveProfile();
  if (!profile.enabled) return;
  profile.stats.offlineRecoveries += 1;
  saveAdaptiveProfile(profile);
}
