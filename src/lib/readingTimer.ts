import type { LanguageCode, MonolingualCode } from "../types/book";

export interface DailyVocabCount {
  ur: number;
  ar: number;
  en: number;
}

export interface ReadingTimerStats {
  dateKey: string;
  todaySeconds: number;
  totalSeconds: number;
  dailyGoalMinutes: number;
  streakDays: number;
  lastActiveDate: string;
  dailyHistory: Record<string, number>;
  dailyVocabHistory: Record<string, DailyVocabCount>;
}

const STATS_KEY = "kitabsuno_reading_stats_v1";
const VOCAB_SEEN_KEY = "kitabsuno_vocab_seen_v1";
const LISTENER_EVENT = "kitabsuno_reading_stats_updated";
const MAX_HISTORY_DAYS = 365;
const MAX_SEEN_WORDS = 12000;

export function getLocalDateKey(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function getPreviousDateKey(dateKey: string): string {
  const [y, m, d] = dateKey.split("-").map(Number);
  const dt = new Date(y, (m || 1) - 1, d || 1);
  dt.setDate(dt.getDate() - 1);
  return getLocalDateKey(dt);
}

function defaultStats(today = getLocalDateKey()): ReadingTimerStats {
  return {
    dateKey: today,
    todaySeconds: 0,
    totalSeconds: 0,
    dailyGoalMinutes: 30,
    streakDays: 0,
    lastActiveDate: "",
    dailyHistory: {},
    dailyVocabHistory: {},
  };
}

function pruneDailyHistory(
  raw: Record<string, number> | undefined
): Record<string, number> {
  if (!raw || typeof raw !== "object") return {};
  const entries = Object.entries(raw)
    .filter(
      ([k, v]) => /^\d{4}-\d{2}-\d{2}$/.test(k) && typeof v === "number" && v > 0
    )
    .sort(([a], [b]) => a.localeCompare(b));
  const sliced = entries.slice(-MAX_HISTORY_DAYS);
  return Object.fromEntries(sliced.map(([k, v]) => [k, Math.round(v)]));
}

function pruneVocabHistory(
  raw: Record<string, DailyVocabCount> | undefined
): Record<string, DailyVocabCount> {
  if (!raw || typeof raw !== "object") return {};
  const entries = Object.entries(raw)
    .filter(([k, v]) => /^\d{4}-\d{2}-\d{2}$/.test(k) && v && typeof v === "object")
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(-MAX_HISTORY_DAYS);
  const out: Record<string, DailyVocabCount> = {};
  for (const [k, v] of entries) {
    const ur = Math.max(0, Math.round(Number(v.ur) || 0));
    const ar = Math.max(0, Math.round(Number(v.ar) || 0));
    const en = Math.max(0, Math.round(Number(v.en) || 0));
    if (ur + ar + en > 0) {
      out[k] = { ur, ar, en };
    }
  }
  return out;
}

export function loadReadingTimerStats(): ReadingTimerStats {
  const today = getLocalDateKey();
  try {
    const raw = localStorage.getItem(STATS_KEY);
    if (!raw) return defaultStats(today);
    const parsed = JSON.parse(raw) as Partial<ReadingTimerStats>;
    const goal =
      typeof parsed.dailyGoalMinutes === "number" &&
      parsed.dailyGoalMinutes >= 5 &&
      parsed.dailyGoalMinutes <= 240
        ? parsed.dailyGoalMinutes
        : 30;
    const totalSeconds = Math.max(0, Number(parsed.totalSeconds) || 0);
    const lastActiveDate = parsed.lastActiveDate || "";
    let streakDays = Math.max(0, Number(parsed.streakDays) || 0);
    let todaySeconds = Math.max(0, Number(parsed.todaySeconds) || 0);

    const dailyHistory = pruneDailyHistory(parsed.dailyHistory);
    if (
      parsed.dateKey &&
      /^\d{4}-\d{2}-\d{2}$/.test(parsed.dateKey) &&
      todaySeconds > 0 &&
      !dailyHistory[parsed.dateKey]
    ) {
      dailyHistory[parsed.dateKey] = Math.round(todaySeconds);
    }

    if (parsed.dateKey !== today) {
      todaySeconds = dailyHistory[today] || 0;
      const yesterday = getPreviousDateKey(today);
      if (lastActiveDate !== today && lastActiveDate !== yesterday) {
        streakDays = 0;
      }
    }

    const dailyVocabHistory = pruneVocabHistory(parsed.dailyVocabHistory);

    return {
      dateKey: today,
      todaySeconds,
      totalSeconds,
      dailyGoalMinutes: goal,
      streakDays,
      lastActiveDate,
      dailyHistory,
      dailyVocabHistory,
    };
  } catch {
    return defaultStats(today);
  }
}

function saveStats(stats: ReadingTimerStats): void {
  try {
    const clean: ReadingTimerStats = {
      ...stats,
      dailyHistory: pruneDailyHistory(stats.dailyHistory),
      dailyVocabHistory: pruneVocabHistory(stats.dailyVocabHistory),
    };
    localStorage.setItem(STATS_KEY, JSON.stringify(clean));
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent(LISTENER_EVENT, { detail: clean }));
    }
  } catch {
    // Ignore storage quota issues
  }
}

export function recordReadingSeconds(deltaSeconds: number): ReadingTimerStats {
  const current = loadReadingTimerStats();
  if (!Number.isFinite(deltaSeconds) || deltaSeconds <= 0) return current;

  const today = getLocalDateKey();
  const yesterday = getPreviousDateKey(today);
  const addSec = Math.round(deltaSeconds);

  let streakDays = current.streakDays;
  if (current.lastActiveDate !== today) {
    if (current.lastActiveDate === yesterday) {
      streakDays = Math.max(1, streakDays + 1);
    } else {
      streakDays = 1;
    }
  }

  const nextToday = current.todaySeconds + addSec;
  const dailyHistory = {
    ...current.dailyHistory,
    [today]: (current.dailyHistory[today] || 0) + addSec,
  };

  const next: ReadingTimerStats = {
    ...current,
    dateKey: today,
    todaySeconds: nextToday,
    totalSeconds: current.totalSeconds + addSec,
    streakDays,
    lastActiveDate: today,
    dailyHistory,
  };
  saveStats(next);
  return next;
}

export function setDailyReadingGoal(minutes: number): ReadingTimerStats {
  const current = loadReadingTimerStats();
  const clamped = Math.max(5, Math.min(240, Math.round(minutes)));
  const next: ReadingTimerStats = {
    ...current,
    dailyGoalMinutes: clamped,
  };
  saveStats(next);
  return next;
}

function classifyWordScript(
  token: string,
  hint?: LanguageCode
): MonolingualCode | null {
  const hasArabicBlock = /[\u0600-\u06FF\u0750-\u077F]/.test(token);
  if (hasArabicBlock) {
    // Urdu-specific characters: ٹ ڈ ڑ ں ہ ھ ی ے پ چ ژ گ ک
    if (/[\u0679\u0688\u0691\u06BA\u06C1\u06BE\u06CC\u06D2\u067E\u0686\u0698\u06AF\u06A9]/.test(token)) {
      return "ur";
    }
    if (hint === "ar") return "ar";
    if (hint === "ur") return "ur";
    return "ar";
  }
  if (/^[A-Za-z][A-Za-z'-]{1,}$/.test(token)) {
    return "en";
  }
  return null;
}

export function extractMeaningfulWordsFromText(
  text: string,
  hint?: LanguageCode
): Array<{ key: string; script: MonolingualCode }> {
  if (!text) return [];
  const rawTokens = text
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
    .split(/[\s.,،۔؟!؛:()"'«»[\]{}<>/\\|+*_~`@#&^%$0-9\u0660-\u0669\u06F0-\u06F9\-–—]+/)
    .filter(Boolean);

  const seen = new Set<string>();
  const out: Array<{ key: string; script: MonolingualCode }> = [];
  for (const tok of rawTokens) {
    const normalized = tok.trim().toLowerCase();
    if (normalized.length < 2 || normalized.length > 36) continue;
    const script = classifyWordScript(normalized, hint);
    if (!script) continue;
    const key = `${script}:${normalized}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ key, script });
  }
  return out;
}

function loadSeenVocabSet(): Set<string> {
  try {
    const raw = localStorage.getItem(VOCAB_SEEN_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((item): item is string => typeof item === "string"));
  } catch {
    return new Set();
  }
}

function saveSeenVocabSet(set: Set<string>): void {
  try {
    const arr = Array.from(set);
    const bounded = arr.length > MAX_SEEN_WORDS ? arr.slice(-MAX_SEEN_WORDS) : arr;
    localStorage.setItem(VOCAB_SEEN_KEY, JSON.stringify(bounded));
  } catch {
    // Ignore quota issues
  }
}

export function getRecordedSeenVocabCounts(): DailyVocabCount & { total: number } {
  const set = loadSeenVocabSet();
  let ur = 0;
  let ar = 0;
  let en = 0;
  for (const key of set) {
    if (key.startsWith("ur:")) ur++;
    else if (key.startsWith("ar:")) ar++;
    else if (key.startsWith("en:")) en++;
  }
  return { ur, ar, en, total: ur + ar + en };
}

export function recordEncounteredVocabulary(
  text: string,
  languageHint?: LanguageCode,
  dateKey = getLocalDateKey()
): number {
  const words = extractMeaningfulWordsFromText(text, languageHint);
  if (words.length === 0) return 0;

  const seenSet = loadSeenVocabSet();
  let addedUr = 0;
  let addedAr = 0;
  let addedEn = 0;

  for (const w of words) {
    if (seenSet.has(w.key)) continue;
    seenSet.add(w.key);
    if (w.script === "ur") addedUr++;
    else if (w.script === "ar") addedAr++;
    else addedEn++;
  }

  const totalAdded = addedUr + addedAr + addedEn;
  if (totalAdded === 0) return 0;

  saveSeenVocabSet(seenSet);
  const current = loadReadingTimerStats();
  const prevDay = current.dailyVocabHistory[dateKey] || { ur: 0, ar: 0, en: 0 };
  const next: ReadingTimerStats = {
    ...current,
    dailyVocabHistory: {
      ...current.dailyVocabHistory,
      [dateKey]: {
        ur: prevDay.ur + addedUr,
        ar: prevDay.ar + addedAr,
        en: prevDay.en + addedEn,
      },
    },
  };
  saveStats(next);
  return totalAdded;
}

export function subscribeReadingTimerStats(
  cb: (stats: ReadingTimerStats) => void
): () => void {
  if (typeof window === "undefined") return () => {};
  const handler = () => cb(loadReadingTimerStats());
  window.addEventListener(LISTENER_EVENT, handler);
  window.addEventListener("storage", handler);
  return () => {
    window.removeEventListener(LISTENER_EVENT, handler);
    window.removeEventListener("storage", handler);
  };
}

export function formatDurationClock(totalSec: number): string {
  const safe = Math.max(0, Math.floor(totalSec));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  const mm = String(mins).padStart(2, "0");
  const ss = String(secs).padStart(2, "0");
  return hrs > 0 ? `${hrs}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function formatMinutesLabel(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  if (safe === 0) return "0m";
  if (safe < 60) return `${safe}s`;
  const mins = Math.floor(safe / 60);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem > 0 ? `${hrs}h ${rem}m` : `${hrs}h`;
}
