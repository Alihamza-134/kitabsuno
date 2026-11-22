export interface ReadingTimerStats {
  dateKey: string;
  todaySeconds: number;
  totalSeconds: number;
  dailyGoalMinutes: number;
  streakDays: number;
  lastActiveDate: string;
}

const STATS_KEY = "kitabsuno_reading_stats_v1";
const LISTENER_EVENT = "kitabsuno_reading_stats_updated";

export function getLocalDateKey(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function getPreviousDateKey(dateKey: string): string {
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
  };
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

    if (parsed.dateKey !== today) {
      todaySeconds = 0;
      const yesterday = getPreviousDateKey(today);
      if (lastActiveDate !== today && lastActiveDate !== yesterday) {
        streakDays = 0;
      }
    }

    return {
      dateKey: today,
      todaySeconds,
      totalSeconds,
      dailyGoalMinutes: goal,
      streakDays,
      lastActiveDate,
    };
  } catch {
    return defaultStats(today);
  }
}

function saveStats(stats: ReadingTimerStats): void {
  try {
    localStorage.setItem(STATS_KEY, JSON.stringify(stats));
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent(LISTENER_EVENT, { detail: stats }));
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

  const next: ReadingTimerStats = {
    ...current,
    dateKey: today,
    todaySeconds: current.todaySeconds + addSec,
    totalSeconds: current.totalSeconds + addSec,
    streakDays,
    lastActiveDate: today,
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
