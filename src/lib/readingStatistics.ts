import type { AdaptiveLearningProfile } from "./adaptiveLearning";
import type { Book, LanguageCode, UiLanguage } from "../types/book";
import {
  extractMeaningfulWordsFromText,
  getLocalDateKey,
  getPreviousDateKey,
  type ReadingTimerStats,
} from "./readingTimer";

export type StatsTimeframe = "7d" | "30d" | "90d" | "all";

export interface DailyReadingChartPoint {
  dateKey: string;
  label: string;
  minutes: number;
  goalMinutes: number;
  seconds: number;
  goalMet: boolean;
}

export interface VocabularyGrowthPoint {
  dateKey: string;
  label: string;
  dailyNew: number;
  totalCumulative: number;
  urCumulative: number;
  arCumulative: number;
  enCumulative: number;
  studyTermsCumulative: number;
}

export interface BooksLanguagePoint {
  language: LanguageCode;
  label: string;
  completed: number;
  inProgress: number;
  unread: number;
  total: number;
}

export interface BookCompletionTimelinePoint {
  dateKey: string;
  label: string;
  completedOnDay: number;
  cumulativeCompleted: number;
}

export interface DashboardBookRow {
  id: string;
  title: string;
  author: string;
  primaryLanguage: LanguageCode;
  pageCount: number;
  progressPct: number;
  isFinished: boolean;
  lastActivityAt: number;
  uniqueVocabCount: number;
  highlightsCount: number;
  notesCount: number;
  noReadingTimeLogged: boolean;
}

export interface RecentVocabularyItem {
  id: string;
  term: string;
  detail: string;
  kind: "pronunciation" | "ocr" | "highlight";
  updatedAt: number;
}

export interface ReadingDashboardData {
  timeframe: StatsTimeframe;
  todaySeconds: number;
  totalSeconds: number;
  windowSeconds: number;
  activeDaysInWindow: number;
  avgMinutesPerActiveDay: number;
  dailyGoalMinutes: number;
  todayGoalPct: number;
  streakDays: number;
  completedBooks: number;
  completedWithoutTime: boolean;
  inProgressBooks: number;
  unreadBooks: number;
  totalBooks: number;
  completionRatePct: number;
  totalTrackedVocab: number;
  libraryTotalUniqueWords: number;
  urVocabCount: number;
  arVocabCount: number;
  enVocabCount: number;
  savedPronunciationWords: number;
  learnedOcrTerms: number;
  highlightedPassages: number;
  readingTimeSeries: DailyReadingChartPoint[];
  vocabularySeries: VocabularyGrowthPoint[];
  booksByLanguage: BooksLanguagePoint[];
  completionTimeline: BookCompletionTimelinePoint[];
  bookRows: DashboardBookRow[];
  recentVocabulary: RecentVocabularyItem[];
}

function formatAxisDateLabel(dateKey: string, uiLang: UiLanguage): string {
  const [y, m, d] = dateKey.split("-").map(Number);
  if (!y || !m || !d) return dateKey;
  const dt = new Date(y, m - 1, d);
  try {
    return dt.toLocaleDateString(uiLang === "ur" ? "ur-PK" : "en-US", {
      month: "short",
      day: "numeric",
    });
  } catch {
    return `${m}/${d}`;
  }
}

function buildDateWindowKeys(
  timeframe: StatsTimeframe,
  earliestDateKey: string | null,
  todayKey: string
): string[] {
  let daysCount = 7;
  if (timeframe === "30d") daysCount = 30;
  else if (timeframe === "90d") daysCount = 90;
  else if (timeframe === "all") {
    if (earliestDateKey && earliestDateKey < todayKey) {
      const [y1, m1, d1] = earliestDateKey.split("-").map(Number);
      const [y2, m2, d2] = todayKey.split("-").map(Number);
      const start = new Date(y1, (m1 || 1) - 1, d1 || 1).getTime();
      const end = new Date(y2, (m2 || 1) - 1, d2 || 1).getTime();
      const diffDays = Math.round((end - start) / 86_400_000) + 1;
      daysCount = Math.max(14, Math.min(180, diffDays));
    } else {
      daysCount = 14;
    }
  }

  const keys: string[] = [];
  let cursor = todayKey;
  for (let i = 0; i < daysCount; i++) {
    keys.push(cursor);
    cursor = getPreviousDateKey(cursor);
  }
  return keys.reverse();
}

export function computeReadingStatisticsDashboard(params: {
  books: Book[];
  timerStats: ReadingTimerStats;
  adaptiveProfile: AdaptiveLearningProfile;
  timeframe: StatsTimeframe;
  uiLang: UiLanguage;
}): ReadingDashboardData {
  const { books, timerStats, adaptiveProfile, timeframe, uiLang } = params;
  const todayKey = getLocalDateKey();

  // Collect all candidate earliest date keys from user activity
  const candidateDates: string[] = [
    ...Object.keys(timerStats.dailyHistory || {}),
    ...Object.keys(timerStats.dailyVocabHistory || {}),
  ];

  // Book metrics + baseline vocab across read pages vs entire library
  const libraryWordSet = new Set<string>();
  const baselineReadWords = {
    ur: new Set<string>(),
    ar: new Set<string>(),
    en: new Set<string>(),
  };

  let completedBooks = 0;
  let inProgressBooks = 0;
  let unreadBooks = 0;
  let highlightedPassages = 0;

  const completedByDate = new Map<string, number>();
  const langBuckets: Record<
    LanguageCode,
    { completed: number; inProgress: number; unread: number }
  > = {
    ur: { completed: 0, inProgress: 0, unread: 0 },
    ar: { completed: 0, inProgress: 0, unread: 0 },
    en: { completed: 0, inProgress: 0, unread: 0 },
    mixed: { completed: 0, inProgress: 0, unread: 0 },
  };

  const studyEventsByDate = new Map<
    string,
    { ur: number; ar: number; en: number; studyTerms: number }
  >();
  const bumpStudyEvent = (
    ts: number | undefined,
    script: "ur" | "ar" | "en",
    isStudyTerm: boolean
  ) => {
    const dtKey = ts && ts > 0 ? getLocalDateKey(new Date(ts)) : todayKey;
    candidateDates.push(dtKey);
    const prev = studyEventsByDate.get(dtKey) || {
      ur: 0,
      ar: 0,
      en: 0,
      studyTerms: 0,
    };
    prev[script] += 1;
    if (isStudyTerm) prev.studyTerms += 1;
    studyEventsByDate.set(dtKey, prev);
  };

  const recentVocabulary: RecentVocabularyItem[] = [];
  const bookRows: DashboardBookRow[] = [];

  for (const book of books) {
    const progressPct = Math.max(
      0,
      Math.min(100, Math.round(book.isFinished ? 100 : book.lastRead?.progressPct || 0))
    );
    const isFinished = Boolean(book.isFinished || progressPct >= 100);
    const isReading = !isFinished && progressPct > 0;
    const langKey: LanguageCode =
      book.primaryLanguage === "ur" ||
      book.primaryLanguage === "ar" ||
      book.primaryLanguage === "en"
        ? book.primaryLanguage
        : "mixed";

    if (isFinished) {
      completedBooks++;
      langBuckets[langKey].completed++;
      const doneTs = book.finishedAt || book.lastRead?.updatedAt || book.updatedAt;
      const doneKey = doneTs ? getLocalDateKey(new Date(doneTs)) : todayKey;
      candidateDates.push(doneKey);
      completedByDate.set(doneKey, (completedByDate.get(doneKey) || 0) + 1);
    } else if (isReading) {
      inProgressBooks++;
      langBuckets[langKey].inProgress++;
    } else {
      unreadBooks++;
      langBuckets[langKey].unread++;
    }

    const bookWordsSet = new Set<string>();
    const lastPageIdx = book.lastRead?.pageIndex ?? 0;
    const pagesToCountAsRead = isFinished
      ? book.pages.length
      : isReading
        ? Math.max(1, lastPageIdx + 1)
        : 0;

    for (let i = 0; i < book.pages.length; i++) {
      const pageText = book.pages[i]?.text || "";
      if (!pageText.trim()) continue;
      const tokens = extractMeaningfulWordsFromText(pageText, book.primaryLanguage);
      for (const tok of tokens) {
        libraryWordSet.add(tok.key);
        bookWordsSet.add(tok.key);
        if (i < pagesToCountAsRead) {
          baselineReadWords[tok.script].add(tok.key);
        }
      }
    }

    for (const hl of book.highlights || []) {
      highlightedPassages++;
      const tokens = extractMeaningfulWordsFromText(hl.text, book.primaryLanguage);
      const firstScript = tokens[0]?.script || (langKey === "ar" ? "ar" : langKey === "en" ? "en" : "ur");
      bumpStudyEvent(hl.createdAt, firstScript, true);
      if (hl.text.trim()) {
        recentVocabulary.push({
          id: `hl-${hl.id}`,
          term: hl.text.trim().slice(0, 48),
          detail: book.title,
          kind: "highlight",
          updatedAt: hl.createdAt || book.updatedAt,
        });
      }
    }

    bookRows.push({
      id: book.id,
      title: book.title,
      author: book.author || "",
      primaryLanguage: langKey,
      pageCount: book.pages.length,
      progressPct,
      isFinished,
      lastActivityAt: book.finishedAt || book.lastRead?.updatedAt || book.updatedAt,
      uniqueVocabCount: bookWordsSet.size,
      highlightsCount: book.highlights?.length || 0,
      notesCount: book.notes?.length || 0,
      noReadingTimeLogged: false,
    });
  }

  bookRows.sort((a, b) => {
    if (a.isFinished !== b.isFinished) return a.isFinished ? -1 : 1;
    if (a.progressPct !== b.progressPct) return b.progressPct - a.progressPct;
    return b.lastActivityAt - a.lastActivityAt;
  });

  // Learned word pronunciation rules & OCR corrections
  for (const wr of adaptiveProfile.wordRules || []) {
    const tokens = extractMeaningfulWordsFromText(wr.word, wr.forcedScript);
    const script = wr.forcedScript || tokens[0]?.script || "ur";
    bumpStudyEvent(wr.updatedAt, script, true);
    recentVocabulary.push({
      id: `wr-${wr.id}`,
      term: wr.word,
      detail: wr.spokenAs || (wr.forcedScript ? wr.forcedScript.toUpperCase() : "Voice rule"),
      kind: "pronunciation",
      updatedAt: wr.updatedAt,
    });
  }

  for (const corr of adaptiveProfile.ocrCorrections || []) {
    const tokens = extractMeaningfulWordsFromText(corr.correct);
    const script = tokens[0]?.script || "ur";
    bumpStudyEvent(corr.updatedAt, script, true);
    recentVocabulary.push({
      id: `ocr-${corr.id}`,
      term: corr.correct,
      detail: corr.wrong,
      kind: "ocr",
      updatedAt: corr.updatedAt,
    });
  }

  recentVocabulary.sort((a, b) => b.updatedAt - a.updatedAt);

  const validDates = candidateDates.filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
  const earliestDateKey = validDates.length > 0 ? validDates[0] : null;
  const dateKeys = buildDateWindowKeys(timeframe, earliestDateKey, todayKey);
  const firstWindowKey = dateKeys[0];

  // Reading time series
  let windowSeconds = 0;
  let activeDaysInWindow = 0;
  const readingTimeSeries: DailyReadingChartPoint[] = dateKeys.map((dk) => {
    const rawSec =
      dk === timerStats.dateKey
        ? Math.max(timerStats.todaySeconds, timerStats.dailyHistory?.[dk] || 0)
        : timerStats.dailyHistory?.[dk] || 0;
    if (rawSec > 0) {
      windowSeconds += rawSec;
      activeDaysInWindow += 1;
    }
    const minutes = Math.round((rawSec / 60) * 10) / 10;
    return {
      dateKey: dk,
      label: formatAxisDateLabel(dk, uiLang),
      minutes,
      goalMinutes: timerStats.dailyGoalMinutes,
      seconds: rawSec,
      goalMet: rawSec >= timerStats.dailyGoalMinutes * 60,
    };
  });

  // Vocabulary totals & cumulative growth across window
  const recordedDailyVocab = timerStats.dailyVocabHistory || {};
  let recordedUrSum = 0;
  let recordedArSum = 0;
  let recordedEnSum = 0;
  for (const counts of Object.values(recordedDailyVocab)) {
    recordedUrSum += counts.ur || 0;
    recordedArSum += counts.ar || 0;
    recordedEnSum += counts.en || 0;
  }

  // If books were already marked read/finished before live vocab tracking started,
  // carry the gap cleanly as pre-window baseline so total words reflect actual progress.
  const baselineUrGap = Math.max(0, baselineReadWords.ur.size - recordedUrSum);
  const baselineArGap = Math.max(0, baselineReadWords.ar.size - recordedArSum);
  const baselineEnGap = Math.max(0, baselineReadWords.en.size - recordedEnSum);

  let cumUr = baselineUrGap;
  let cumAr = baselineArGap;
  let cumEn = baselineEnGap;
  let cumStudy = 0;

  // Accumulate recorded history before window start
  const allVocabDates = new Set<string>([
    ...Object.keys(recordedDailyVocab),
    ...Array.from(studyEventsByDate.keys()),
  ]);
  for (const dk of Array.from(allVocabDates).sort()) {
    if (dk >= firstWindowKey) break;
    const rec = recordedDailyVocab[dk];
    const study = studyEventsByDate.get(dk);
    if (rec) {
      cumUr += rec.ur || 0;
      cumAr += rec.ar || 0;
      cumEn += rec.en || 0;
    }
    if (study) {
      cumUr += study.ur;
      cumAr += study.ar;
      cumEn += study.en;
      cumStudy += study.studyTerms;
    }
  }

  const vocabularySeries: VocabularyGrowthPoint[] = dateKeys.map((dk) => {
    const rec = recordedDailyVocab[dk] || { ur: 0, ar: 0, en: 0 };
    const study = studyEventsByDate.get(dk) || {
      ur: 0,
      ar: 0,
      en: 0,
      studyTerms: 0,
    };
    const dailyNew = rec.ur + rec.ar + rec.en + study.studyTerms;
    cumUr += rec.ur + study.ur;
    cumAr += rec.ar + study.ar;
    cumEn += rec.en + study.en;
    cumStudy += study.studyTerms;
    return {
      dateKey: dk,
      label: formatAxisDateLabel(dk, uiLang),
      dailyNew,
      totalCumulative: cumUr + cumAr + cumEn,
      urCumulative: cumUr,
      arCumulative: cumAr,
      enCumulative: cumEn,
      studyTermsCumulative: cumStudy,
    };
  });

  // Completion timeline
  let cumDone = 0;
  for (const [dk, count] of completedByDate.entries()) {
    if (dk < firstWindowKey) {
      cumDone += count;
    }
  }
  const completionTimeline: BookCompletionTimelinePoint[] = dateKeys.map((dk) => {
    const onDay = completedByDate.get(dk) || 0;
    cumDone += onDay;
    return {
      dateKey: dk,
      label: formatAxisDateLabel(dk, uiLang),
      completedOnDay: onDay,
      cumulativeCompleted: cumDone,
    };
  });

  const langLabel = (lang: LanguageCode): string => {
    if (lang === "ur") return uiLang === "ur" ? "اردو" : "Urdu";
    if (lang === "ar") return uiLang === "ur" ? "عربی" : "Arabic";
    if (lang === "en") return uiLang === "ur" ? "انگریزی" : "English";
    return uiLang === "ur" ? "مخلوط" : "Mixed";
  };

  const booksByLanguage: BooksLanguagePoint[] = (
    ["ur", "ar", "en", "mixed"] as LanguageCode[]
  ).map((lang) => {
    const bucket = langBuckets[lang];
    return {
      language: lang,
      label: langLabel(lang),
      completed: bucket.completed,
      inProgress: bucket.inProgress,
      unread: bucket.unread,
      total: bucket.completed + bucket.inProgress + bucket.unread,
    };
  });

  const avgMinutesPerActiveDay =
    activeDaysInWindow > 0
      ? Math.round((windowSeconds / 60 / activeDaysInWindow) * 10) / 10
      : 0;
  const todayGoalPct = Math.min(
    100,
    Math.round(
      (timerStats.todaySeconds / Math.max(1, timerStats.dailyGoalMinutes * 60)) *
        100
    )
  );
  const totalBooks = books.length;
  const completionRatePct =
    totalBooks > 0 ? Math.round((completedBooks / totalBooks) * 100) : 0;

  const totalTrackedSeconds = Math.max(timerStats.totalSeconds, windowSeconds);
  const completedWithoutTime = completedBooks > 0 && totalTrackedSeconds === 0;
  for (const row of bookRows) {
    row.noReadingTimeLogged = row.isFinished && totalTrackedSeconds === 0;
  }

  return {
    timeframe,
    todaySeconds: timerStats.todaySeconds,
    totalSeconds: totalTrackedSeconds,
    windowSeconds,
    activeDaysInWindow,
    avgMinutesPerActiveDay,
    dailyGoalMinutes: timerStats.dailyGoalMinutes,
    todayGoalPct,
    streakDays: timerStats.streakDays,
    completedBooks,
    completedWithoutTime,
    inProgressBooks,
    unreadBooks,
    totalBooks,
    completionRatePct,
    totalTrackedVocab: cumUr + cumAr + cumEn,
    libraryTotalUniqueWords: libraryWordSet.size,
    urVocabCount: cumUr,
    arVocabCount: cumAr,
    enVocabCount: cumEn,
    savedPronunciationWords: (adaptiveProfile.wordRules || []).length,
    learnedOcrTerms: (adaptiveProfile.ocrCorrections || []).length,
    highlightedPassages,
    readingTimeSeries,
    vocabularySeries,
    booksByLanguage,
    completionTimeline,
    bookRows,
    recentVocabulary: recentVocabulary.slice(0, 12),
  };
}

export function buildReadingStatisticsCsv(data: ReadingDashboardData): string {
  const lines: string[] = [
    "Date,Reading Minutes,Goal Minutes,New Vocab Words,Cumulative Vocabulary,Urdu Vocab,Arabic Vocab,English Vocab,Books Completed On Day,Cumulative Completed Books",
  ];
  for (let i = 0; i < data.readingTimeSeries.length; i++) {
    const r = data.readingTimeSeries[i];
    const v = data.vocabularySeries[i];
    const c = data.completionTimeline[i];
    lines.push(
      [
        r.dateKey,
        r.minutes,
        r.goalMinutes,
        v?.dailyNew ?? 0,
        v?.totalCumulative ?? 0,
        v?.urCumulative ?? 0,
        v?.arCumulative ?? 0,
        v?.enCumulative ?? 0,
        c?.completedOnDay ?? 0,
        c?.cumulativeCompleted ?? 0,
      ].join(",")
    );
  }
  return lines.join("\n");
}
