import type { MonolingualCode } from "../types/book";

const ADAPTIVE_STORAGE_KEY = "kitabsuno_adaptive_ai_v1";

export interface LearnedOcrCorrection {
  id: string;
  wrong: string;
  correct: string;
  hits: number;
  updatedAt: number;
  source: "auto-diff" | "manual";
}

export interface LearnedWordRule {
  id: string;
  word: string;
  cleanKey: string;
  forcedScript?: MonolingualCode;
  spokenAs?: string;
  hits: number;
  updatedAt: number;
}

export interface AdaptiveLearningStats {
  editsLearned: number;
  autoFixesApplied: number;
  pronunciationsLearned: number;
  offlineRecoveries: number;
}

export interface AdaptiveLearningProfile {
  enabled: boolean;
  ocrCorrections: LearnedOcrCorrection[];
  wordRules: LearnedWordRule[];
  timingFactors: Record<MonolingualCode, number>;
  stats: AdaptiveLearningStats;
}

const DEFAULT_PROFILE: AdaptiveLearningProfile = {
  enabled: true,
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
    // Cap stored rules cleanly so localStorage stays lean
    const bounded: AdaptiveLearningProfile = {
      ...profile,
      ocrCorrections: [...profile.ocrCorrections]
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, 250),
      wordRules: [...profile.wordRules]
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, 250),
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

export function resetAdaptiveLearning(): AdaptiveLearningProfile {
  const fresh = structuredCloneSafe(DEFAULT_PROFILE);
  saveAdaptiveProfile(fresh);
  return fresh;
}

/**
 * Computes word-level similarity (0..1) using normalized Levenshtein distance
 * so we only auto-learn plausible OCR typo fixes rather than unrelated rewrites.
 */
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

/**
 * Learns repeatable OCR/spelling corrections whenever the user fixes text
 * in Edit Text & OCR. Aligns tokens per paragraph and extracts high-confidence
 * single-word mistake -> correction pairs.
 */
export function learnFromPageEditDiff(
  beforeText: string,
  afterText: string
): number {
  const profile = loadAdaptiveProfile();
  if (!profile.enabled) return 0;
  if (!beforeText.trim() || !afterText.trim() || beforeText === afterText) {
    return 0;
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

    // Same token count alignment gives clean 1-to-1 OCR typo pairs
    if (oldTokens.length !== newTokens.length) continue;

    for (let i = 0; i < oldTokens.length; i++) {
      const wrong = normalizeWordLookupKey(oldTokens[i]);
      const correct = normalizeWordLookupKey(newTokens[i]);
      if (!wrong || !correct || wrong === correct) continue;
      if (wrong.length < 2 || correct.length < 2) continue;
      if (!/[\p{L}]/u.test(wrong) || !/[\p{L}]/u.test(correct)) continue;

      const sim = tokenSimilarity(wrong, correct);
      if (sim < 0.35) continue;

      const existing = profile.ocrCorrections.find((c) => c.wrong === wrong);
      if (existing) {
        existing.correct = correct;
        existing.hits += 1;
        existing.updatedAt = now;
      } else {
        profile.ocrCorrections.push({
          id: `ocr_${now}_${Math.random().toString(36).slice(2, 7)}`,
          wrong,
          correct,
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
 */
export function applyLearnedOcrCorrections(text: string): {
  text: string;
  appliedCount: number;
} {
  const profile = loadAdaptiveProfile();
  if (!profile.enabled || profile.ocrCorrections.length === 0 || !text) {
    return { text, appliedCount: 0 };
  }

  const correctionMap = new Map<string, string>();
  for (const rule of profile.ocrCorrections) {
    if (rule.wrong && rule.correct && rule.wrong !== rule.correct) {
      correctionMap.set(rule.wrong, rule.correct);
    }
  }
  if (correctionMap.size === 0) return { text, appliedCount: 0 };

  let appliedCount = 0;
  const updated = text.replace(/(\S+)/g, (token) => {
    const clean = normalizeWordLookupKey(token);
    const fixed = clean ? correctionMap.get(clean) : undefined;
    if (!fixed || clean === fixed) return token;

    // Preserve surrounding punctuation cleanly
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
}): AdaptiveLearningProfile {
  const profile = loadAdaptiveProfile();
  const cleanKey = normalizeWordLookupKey(input.word);
  if (!cleanKey) return profile;

  const trimmedSpoken = input.spokenAs?.trim() || undefined;
  if (!input.forcedScript && !trimmedSpoken) return profile;

  const now = Date.now();
  const existing = profile.wordRules.find((r) => r.cleanKey === cleanKey);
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
  correct: string
): AdaptiveLearningProfile {
  const profile = loadAdaptiveProfile();
  const cleanWrong = normalizeWordLookupKey(wrong);
  const cleanCorrect = correct.trim();
  if (!cleanWrong || !cleanCorrect || cleanWrong === cleanCorrect) {
    return profile;
  }
  const now = Date.now();
  const existing = profile.ocrCorrections.find((c) => c.wrong === cleanWrong);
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

export function getLearnedWordRuleMap(): Map<string, LearnedWordRule> {
  const profile = loadAdaptiveProfile();
  const map = new Map<string, LearnedWordRule>();
  if (!profile.enabled) return map;
  for (const rule of profile.wordRules) {
    map.set(rule.cleanKey, rule);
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
