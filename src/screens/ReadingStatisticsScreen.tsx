import React, { useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  BookOpen,
  Check,
  Download,
  Search,
  X,
} from "lucide-react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { useAppStore } from "../store/useAppStore";
import { loadAdaptiveProfile } from "../lib/adaptiveLearning";
import {
  formatMinutesLabel,
  loadReadingTimerStats,
  setDailyReadingGoal,
  subscribeReadingTimerStats,
} from "../lib/readingTimer";
import {
  buildReadingStatisticsCsv,
  computeReadingStatisticsDashboard,
  type StatsTimeframe,
} from "../lib/readingStatistics";
import { saveBlobAsFile } from "../lib/storage";
import { triggerHaptic } from "../lib/rtl";
import { t } from "../i18n";

const TIMEFRAMES: Array<{ id: StatsTimeframe; labelEn: string; labelUr: string }> = [
  { id: "7d", labelEn: "7D", labelUr: "7 دن" },
  { id: "30d", labelEn: "30D", labelUr: "30 دن" },
  { id: "90d", labelEn: "90D", labelUr: "90 دن" },
  { id: "all", labelEn: "All", labelUr: "کل" },
];

const GOAL_PRESETS = [15, 30, 45, 60];

export const ReadingStatisticsScreen: React.FC = () => {
  const books = useAppStore((s) => s.books);
  const uiLang = useAppStore((s) => s.settings.uiLanguage);
  const popSubScreen = useAppStore((s) => s.popSubScreen);
  const setActiveTab = useAppStore((s) => s.setActiveTab);
  const openBookInReader = useAppStore((s) => s.openBookInReader);
  const toggleBookFinished = useAppStore((s) => s.toggleBookFinished);
  const pushSubScreen = useAppStore((s) => s.pushSubScreen);
  const showToast = useAppStore((s) => s.showToast);

  const [timeframe, setTimeframe] = useState<StatsTimeframe>("30d");
  const [vocabMode, setVocabMode] = useState<"total" | "byScript">("total");
  const [booksChartMode, setBooksChartMode] = useState<"language" | "timeline">(
    "language"
  );
  const [bookFilter, setBookFilter] = useState<"all" | "completed" | "reading">(
    "all"
  );
  const [bookQuery, setBookQuery] = useState("");
  const [timerStats, setTimerStats] = useState(() => loadReadingTimerStats());

  useEffect(() => {
    setTimerStats(loadReadingTimerStats());
    return subscribeReadingTimerStats(setTimerStats);
  }, []);

  const adaptiveProfile = useMemo(() => loadAdaptiveProfile(), [books]);

  const data = useMemo(
    () =>
      computeReadingStatisticsDashboard({
        books,
        timerStats,
        adaptiveProfile,
        timeframe,
        uiLang,
      }),
    [books, timerStats, adaptiveProfile, timeframe, uiLang]
  );

  const filteredBookRows = useMemo(() => {
    const q = bookQuery.trim().toLowerCase();
    return data.bookRows.filter((row) => {
      if (bookFilter === "completed" && !row.isFinished) return false;
      if (bookFilter === "reading" && (row.isFinished || row.progressPct <= 0)) {
        return false;
      }
      if (!q) return true;
      return (
        row.title.toLowerCase().includes(q) ||
        row.author.toLowerCase().includes(q)
      );
    });
  }, [data.bookRows, bookFilter, bookQuery]);

  const handleExportCsv = async () => {
    triggerHaptic("light");
    const csv = buildReadingStatisticsCsv(data);
    const stamp = new Date().toISOString().slice(0, 10);
    const blob = new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" });
    await saveBlobAsFile(`kitabsuno-reading-stats-${stamp}.csv`, blob);
    showToast(t(uiLang, "statsCsvExported"), "success");
  };

  const tooltipStyle: React.CSSProperties = {
    backgroundColor: "var(--ks-bg-elevated)",
    borderColor: "var(--ks-border-strong)",
    borderWidth: "1px",
    borderRadius: "10px",
    color: "var(--ks-text)",
    fontSize: "12px",
    boxShadow: "var(--ks-shadow-float)",
  };

  const xInterval =
    data.readingTimeSeries.length > 45
      ? 10
      : data.readingTimeSeries.length > 16
        ? 4
        : 0;

  return (
    <div className="min-h-dvh pb-36 min-[900px]:pb-24">
      {/* Top Bar */}
      <header className="sticky top-0 z-30 ks-chrome border-b border-[var(--ks-border)] pt-safe">
        <div className="max-w-6xl mx-auto px-3 sm:px-6 py-2 sm:h-14 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 sm:gap-4">
          <div className="flex items-center justify-between gap-2 min-w-0">
            <div className="flex items-center gap-1.5 min-w-0">
              <button
                type="button"
                onClick={popSubScreen}
                aria-label={t(uiLang, "back")}
                className="touch-target flex items-center justify-center rounded-xl hover:bg-[var(--ks-bg-subtle)] shrink-0"
              >
                <ArrowLeft className="w-5 h-5 rtl-flip" />
              </button>
              <h1 className="text-base sm:text-lg font-bold tracking-tight leading-snug">
                {t(uiLang, "statsTitle")}
              </h1>
            </div>

            <button
              type="button"
              onClick={() => void handleExportCsv()}
              aria-label={t(uiLang, "statsExportCsv")}
              className="sm:hidden min-h-[40px] px-3 rounded-lg border border-[var(--ks-border-strong)] bg-[var(--ks-bg-elevated)] text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 hover:bg-[var(--ks-bg-subtle)] transition-colors"
            >
              <Download className="w-3.5 h-3.5 text-[var(--ks-accent)]" />
              <span>CSV</span>
            </button>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <div
              role="group"
              aria-label={t(uiLang, "statsTimeframeLabel")}
              className="flex-1 sm:flex-none grid grid-cols-4 sm:flex items-center gap-0.5 p-1 rounded-lg bg-[var(--ks-bg-subtle)] border border-[var(--ks-border)]"
            >
              {TIMEFRAMES.map((tf) => {
                const active = timeframe === tf.id;
                return (
                  <button
                    key={tf.id}
                    type="button"
                    onClick={() => {
                      triggerHaptic("selection");
                      setTimeframe(tf.id);
                    }}
                    className={`min-h-[34px] sm:min-h-[32px] px-2.5 rounded-md text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
                      active
                        ? "bg-[var(--ks-bg-elevated)] text-[var(--ks-text)] shadow-xs"
                        : "text-[var(--ks-text-muted)] hover:text-[var(--ks-text)]"
                    }`}
                  >
                    {uiLang === "ur" ? tf.labelUr : tf.labelEn}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={() => void handleExportCsv()}
              className="hidden sm:inline-flex min-h-[40px] px-3 rounded-lg border border-[var(--ks-border-strong)] bg-[var(--ks-bg-elevated)] text-xs font-semibold items-center gap-1.5 whitespace-nowrap shrink-0 hover:bg-[var(--ks-bg-subtle)] transition-colors"
            >
              <Download className="w-3.5 h-3.5 text-[var(--ks-accent)]" />
              <span>{t(uiLang, "statsExportCsv")}</span>
            </button>
          </div>
        </div>
      </header>

      <div className="max-w-6xl mx-auto px-4 sm:px-6 pt-5 space-y-6">
        {/* KPI Strip */}
        <section
          aria-label={t(uiLang, "statsSummaryHeading")}
          className="grid grid-cols-2 lg:grid-cols-4 gap-3"
        >
          <div className="rounded-[14px] border border-[var(--ks-border)] bg-[var(--ks-bg-elevated)] p-4 space-y-1.5">
            <div className="text-xs font-medium text-[var(--ks-text-muted)]">
              {t(uiLang, "statsTodayReading")}
            </div>
            <div className="text-2xl font-bold font-mono-tabular tracking-tight">
              {formatMinutesLabel(data.todaySeconds)}
            </div>
            <div className="text-xs text-[var(--ks-text-secondary)] font-mono-tabular flex items-center gap-1.5 flex-wrap">
              <span>
                {t(uiLang, "statsGoalRatio", {
                  pct: data.todayGoalPct,
                  goal: data.dailyGoalMinutes,
                })}
              </span>
              <span aria-hidden="true">·</span>
              <span>
                {t(uiLang, "statsStreakDays", { days: data.streakDays })}
              </span>
            </div>
          </div>

          <div className="rounded-[14px] border border-[var(--ks-border)] bg-[var(--ks-bg-elevated)] p-4 space-y-1.5">
            <div className="text-xs font-medium text-[var(--ks-text-muted)]">
              {t(uiLang, "statsTotalReading")}
            </div>
            <div className="text-2xl font-bold font-mono-tabular tracking-tight">
              {formatMinutesLabel(data.totalSeconds)}
            </div>
            <div className="text-xs text-[var(--ks-text-secondary)] font-mono-tabular flex items-center gap-1.5 flex-wrap">
              <span>
                {t(uiLang, "statsAvgPerDay", {
                  min: data.avgMinutesPerActiveDay,
                })}
              </span>
              <span aria-hidden="true">·</span>
              <span>
                {t(uiLang, "statsActiveDays", {
                  days: data.activeDaysInWindow,
                })}
              </span>
            </div>
          </div>

          <div className="rounded-[14px] border border-[var(--ks-border)] bg-[var(--ks-bg-elevated)] p-4 space-y-1.5">
            <div className="text-xs font-medium text-[var(--ks-text-muted)]">
              {t(uiLang, "statsCompletedBooks")}
            </div>
            <div className="text-2xl font-bold font-mono-tabular tracking-tight">
              {data.completedBooks}
              <span className="text-sm font-normal text-[var(--ks-text-muted)]">
                {" "}
                / {data.totalBooks}
              </span>
            </div>
            <div className="text-xs text-[var(--ks-text-secondary)] font-mono-tabular flex items-center gap-1.5 flex-wrap">
              <span>{data.completionRatePct}%</span>
              <span aria-hidden="true">·</span>
              <span>
                {t(uiLang, "statsInProgressCount", {
                  count: data.inProgressBooks,
                })}
              </span>
            </div>
            {data.completedWithoutTime && (
              <div className="text-[11px] font-medium text-[var(--ks-warning)]">
                {t(uiLang, "statsCompletedZeroTimeNote")}
              </div>
            )}
          </div>

          <div className="rounded-[14px] border border-[var(--ks-border)] bg-[var(--ks-bg-elevated)] p-4 space-y-1.5">
            <div className="text-xs font-medium text-[var(--ks-text-muted)]">
              {t(uiLang, "statsVocabTracked")}
            </div>
            <div className="text-2xl font-bold font-mono-tabular tracking-tight">
              {data.totalTrackedVocab.toLocaleString()}
            </div>
            <div className="text-xs text-[var(--ks-text-secondary)] font-mono-tabular flex items-center gap-1.5 flex-wrap">
              <span>{t(uiLang, "langUrdu")} {data.urVocabCount.toLocaleString()}</span>
              <span aria-hidden="true">·</span>
              <span>{t(uiLang, "langArabic")} {data.arVocabCount.toLocaleString()}</span>
              <span aria-hidden="true">·</span>
              <span>{t(uiLang, "langEnglish")} {data.enVocabCount.toLocaleString()}</span>
            </div>
          </div>
        </section>

        {/* Primary Charts Row */}
        <section className="grid grid-cols-1 xl:grid-cols-2 gap-4">
          {/* Chart 1: Daily Reading Time */}
          <div className="rounded-[16px] border border-[var(--ks-border)] bg-[var(--ks-bg-elevated)] p-4 sm:p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <h2 className="text-sm font-bold">{t(uiLang, "statsDailyTimeChartTitle")}</h2>
                <p className="text-xs text-[var(--ks-text-muted)] font-mono-tabular">
                  {t(uiLang, "statsWindowTimeTotal", {
                    time: formatMinutesLabel(data.windowSeconds),
                    goal: data.dailyGoalMinutes,
                  })}
                </p>
              </div>

              <div className="flex items-center gap-1 shrink-0">
                <span className="text-[11px] text-[var(--ks-text-muted)] me-1 whitespace-nowrap">
                  {t(uiLang, "statsDailyGoalLabel")}
                </span>
                {GOAL_PRESETS.map((mins) => {
                  const active = data.dailyGoalMinutes === mins;
                  return (
                    <button
                      key={mins}
                      type="button"
                      onClick={() => {
                        triggerHaptic("selection");
                        setTimerStats(setDailyReadingGoal(mins));
                      }}
                      className={`min-h-[32px] px-2 rounded-md border text-[11px] font-mono-tabular font-semibold whitespace-nowrap shrink-0 transition-colors ${
                        active
                          ? "bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] border-[var(--ks-accent)]"
                          : "border-[var(--ks-border)] text-[var(--ks-text-secondary)] hover:bg-[var(--ks-bg-subtle)]"
                      }`}
                    >
                      {mins}m
                    </button>
                  );
                })}
              </div>
            </div>

            {data.windowSeconds === 0 ? (
              <div className="h-[250px] flex flex-col items-center justify-center text-center gap-3 border border-dashed border-[var(--ks-border)] rounded-xl px-4">
                <p className="text-xs text-[var(--ks-text-secondary)] max-w-xs leading-relaxed">
                  {t(uiLang, "statsEmptyReadingTime")}
                </p>
                <button
                  type="button"
                  onClick={() => setActiveTab("library")}
                  className="min-h-[40px] px-4 rounded-lg bg-[var(--ks-accent)] text-[var(--ks-accent-fg)] text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  <BookOpen className="w-3.5 h-3.5" />
                  <span>{t(uiLang, "nowPlayingBrowse")}</span>
                </button>
              </div>
            ) : (
              <div dir="ltr" className="h-[250px] w-full min-w-0">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={data.readingTimeSeries}
                    margin={{ top: 12, right: 10, left: -16, bottom: 2 }}
                  >
                    <CartesianGrid
                      strokeDasharray="3 3"
                      vertical={false}
                      stroke="var(--ks-border)"
                    />
                    <XAxis
                      dataKey="label"
                      interval={xInterval}
                      tick={{ fontSize: 11, fill: "var(--ks-text-muted)" }}
                      axisLine={false}
                      tickLine={false}
                    />
                    <YAxis
                      tick={{ fontSize: 11, fill: "var(--ks-text-muted)" }}
                      axisLine={false}
                      tickLine={false}
                      unit="m"
                    />
                    <Tooltip
                      contentStyle={tooltipStyle}
                      cursor={{ fill: "var(--ks-bg-subtle)", opacity: 0.45 }}
                      formatter={(value) => [
                        `${Number(value || 0).toFixed(1)} min`,
                        t(uiLang, "statsReadingMinutesCol"),
                      ]}
                    />
                    <ReferenceLine
                      y={data.dailyGoalMinutes}
                      stroke="#D97706"
                      strokeDasharray="4 4"
                      strokeWidth={1.5}
                    />
                    <Bar
                      dataKey="minutes"
                      radius={[5, 5, 0, 0]}
                      maxBarSize={34}
                    >
                      {data.readingTimeSeries.map((entry) => (
                        <Cell
                          key={entry.dateKey}
                          fill={
                            entry.goalMet
                              ? "#047857"
                              : "var(--ks-accent)"
                          }
                        />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </div>

          {/* Chart 2: Vocabulary Growth */}
          <div className="rounded-[16px] border border-[var(--ks-border)] bg-[var(--ks-bg-elevated)] p-4 sm:p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <h2 className="text-sm font-bold">{t(uiLang, "statsVocabGrowthChartTitle")}</h2>
                <p className="text-xs text-[var(--ks-text-muted)] font-mono-tabular">
                  {t(uiLang, "statsVocabSubline", {
                    library: data.libraryTotalUniqueWords.toLocaleString(),
                    rules: data.savedPronunciationWords + data.learnedOcrTerms,
                    highlights: data.highlightedPassages,
                  })}
                </p>
              </div>

              <div className="flex items-center gap-1 p-0.5 rounded-lg bg-[var(--ks-bg-subtle)] border border-[var(--ks-border)] shrink-0">
                <button
                  type="button"
                  onClick={() => setVocabMode("total")}
                  className={`min-h-[30px] px-2.5 rounded-md text-[11px] font-semibold whitespace-nowrap ${
                    vocabMode === "total"
                      ? "bg-[var(--ks-bg-elevated)] text-[var(--ks-text)] shadow-xs"
                      : "text-[var(--ks-text-muted)]"
                  }`}
                >
                  {t(uiLang, "statsVocabTotalMode")}
                </button>
                <button
                  type="button"
                  onClick={() => setVocabMode("byScript")}
                  className={`min-h-[30px] px-2.5 rounded-md text-[11px] font-semibold whitespace-nowrap ${
                    vocabMode === "byScript"
                      ? "bg-[var(--ks-bg-elevated)] text-[var(--ks-text)] shadow-xs"
                      : "text-[var(--ks-text-muted)]"
                  }`}
                >
                  {t(uiLang, "statsVocabScriptMode")}
                </button>
              </div>
            </div>

            {data.totalTrackedVocab === 0 ? (
              <div className="h-[250px] flex flex-col items-center justify-center text-center gap-3 border border-dashed border-[var(--ks-border)] rounded-xl px-4">
                <p className="text-xs text-[var(--ks-text-secondary)] max-w-xs leading-relaxed">
                  {t(uiLang, "statsEmptyVocab")}
                </p>
                <button
                  type="button"
                  onClick={() => pushSubScreen({ type: "voices" })}
                  className="min-h-[40px] px-4 rounded-lg border border-[var(--ks-border-strong)] bg-[var(--ks-bg-subtle)] text-xs font-semibold whitespace-nowrap"
                >
                  {t(uiLang, "manageVoicesLink")}
                </button>
              </div>
            ) : (
              <div dir="ltr" className="h-[250px] w-full min-w-0">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart
                    data={data.vocabularySeries}
                    margin={{ top: 12, right: 10, left: -10, bottom: 2 }}
                  >
                    <defs>
                      <linearGradient id="ksVocabTotalFill" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#0F766E" stopOpacity={0.28} />
                        <stop offset="95%" stopColor="#0F766E" stopOpacity={0.02} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid
                      strokeDasharray="3 3"
                      vertical={false}
                      stroke="var(--ks-border)"
                    />
                    <XAxis
                      dataKey="label"
                      interval={xInterval}
                      tick={{ fontSize: 11, fill: "var(--ks-text-muted)" }}
                      axisLine={false}
                      tickLine={false}
                    />
                    <YAxis
                      tick={{ fontSize: 11, fill: "var(--ks-text-muted)" }}
                      axisLine={false}
                      tickLine={false}
                    />
                    <Tooltip contentStyle={tooltipStyle} />
                    {vocabMode === "total" ? (
                      <Area
                        type="monotone"
                        dataKey="totalCumulative"
                        name={t(uiLang, "statsVocabTracked")}
                        stroke="#0F766E"
                        strokeWidth={2.2}
                        fill="url(#ksVocabTotalFill)"
                      />
                    ) : (
                      <>
                        <Area
                          type="monotone"
                          dataKey="urCumulative"
                          name={t(uiLang, "langUrdu")}
                          stackId="1"
                          stroke="#0F766E"
                          fill="#0F766E"
                          fillOpacity={0.24}
                        />
                        <Area
                          type="monotone"
                          dataKey="arCumulative"
                          name={t(uiLang, "langArabic")}
                          stackId="1"
                          stroke="#D97706"
                          fill="#D97706"
                          fillOpacity={0.22}
                        />
                        <Area
                          type="monotone"
                          dataKey="enCumulative"
                          name={t(uiLang, "langEnglish")}
                          stackId="1"
                          stroke="#2563EB"
                          fill="#2563EB"
                          fillOpacity={0.2}
                        />
                      </>
                    )}
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            )}
          </div>
        </section>

        {/* Secondary Analytics Row: Completed Books Chart + Library Breakdown Table */}
        <section className="grid grid-cols-1 xl:grid-cols-2 gap-4 items-stretch">
          {/* Chart 3: Completed Books Breakdown */}
          <div className="rounded-[16px] border border-[var(--ks-border)] bg-[var(--ks-bg-elevated)] p-4 sm:p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <h2 className="text-sm font-bold">{t(uiLang, "statsBooksChartTitle")}</h2>
                <p className="text-xs text-[var(--ks-text-muted)] font-mono-tabular">
                  {t(uiLang, "statsBooksSubline", {
                    completed: data.completedBooks,
                    reading: data.inProgressBooks,
                    unread: data.unreadBooks,
                  })}
                </p>
              </div>

              <div className="flex items-center gap-1 p-0.5 rounded-lg bg-[var(--ks-bg-subtle)] border border-[var(--ks-border)] shrink-0">
                <button
                  type="button"
                  onClick={() => setBooksChartMode("language")}
                  className={`min-h-[30px] px-2.5 rounded-md text-[11px] font-semibold whitespace-nowrap ${
                    booksChartMode === "language"
                      ? "bg-[var(--ks-bg-elevated)] text-[var(--ks-text)] shadow-xs"
                      : "text-[var(--ks-text-muted)]"
                  }`}
                >
                  {t(uiLang, "statsByLanguageTab")}
                </button>
                <button
                  type="button"
                  onClick={() => setBooksChartMode("timeline")}
                  className={`min-h-[30px] px-2.5 rounded-md text-[11px] font-semibold whitespace-nowrap ${
                    booksChartMode === "timeline"
                      ? "bg-[var(--ks-bg-elevated)] text-[var(--ks-text)] shadow-xs"
                      : "text-[var(--ks-text-muted)]"
                  }`}
                >
                  {t(uiLang, "statsTimelineTab")}
                </button>
              </div>
            </div>

            <div dir="ltr" className="h-[240px] w-full min-w-0">
              <ResponsiveContainer width="100%" height="100%">
                {booksChartMode === "language" ? (
                  <BarChart
                    data={data.booksByLanguage}
                    margin={{ top: 12, right: 10, left: -18, bottom: 2 }}
                  >
                    <CartesianGrid
                      strokeDasharray="3 3"
                      vertical={false}
                      stroke="var(--ks-border)"
                    />
                    <XAxis
                      dataKey="label"
                      tick={{ fontSize: 12, fill: "var(--ks-text-muted)" }}
                      axisLine={false}
                      tickLine={false}
                    />
                    <YAxis
                      allowDecimals={false}
                      tick={{ fontSize: 11, fill: "var(--ks-text-muted)" }}
                      axisLine={false}
                      tickLine={false}
                    />
                    <Tooltip
                      contentStyle={tooltipStyle}
                      cursor={{ fill: "var(--ks-bg-subtle)", opacity: 0.45 }}
                    />
                    <Bar
                      dataKey="completed"
                      name={t(uiLang, "filterFinished")}
                      stackId="books"
                      fill="#047857"
                      maxBarSize={44}
                    />
                    <Bar
                      dataKey="inProgress"
                      name={t(uiLang, "filterReading")}
                      stackId="books"
                      fill="#0F766E"
                      maxBarSize={44}
                    />
                    <Bar
                      dataKey="unread"
                      name={t(uiLang, "statsUnreadLabel")}
                      stackId="books"
                      fill="#94A3B8"
                      radius={[5, 5, 0, 0]}
                      maxBarSize={44}
                    />
                  </BarChart>
                ) : (
                  <AreaChart
                    data={data.completionTimeline}
                    margin={{ top: 12, right: 10, left: -18, bottom: 2 }}
                  >
                    <CartesianGrid
                      strokeDasharray="3 3"
                      vertical={false}
                      stroke="var(--ks-border)"
                    />
                    <XAxis
                      dataKey="label"
                      interval={xInterval}
                      tick={{ fontSize: 11, fill: "var(--ks-text-muted)" }}
                      axisLine={false}
                      tickLine={false}
                    />
                    <YAxis
                      allowDecimals={false}
                      tick={{ fontSize: 11, fill: "var(--ks-text-muted)" }}
                      axisLine={false}
                      tickLine={false}
                    />
                    <Tooltip contentStyle={tooltipStyle} />
                    <Area
                      type="stepAfter"
                      dataKey="cumulativeCompleted"
                      name={t(uiLang, "statsCompletedBooks")}
                      stroke="#047857"
                      strokeWidth={2.2}
                      fill="#047857"
                      fillOpacity={0.18}
                    />
                  </AreaChart>
                )}
              </ResponsiveContainer>
            </div>

            {booksChartMode === "language" && (
              <div className="flex flex-wrap items-center gap-4 text-xs text-[var(--ks-text-secondary)] pt-1 border-t border-[var(--ks-border)]">
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-xs bg-[#047857]" />
                  {t(uiLang, "filterFinished")}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-xs bg-[#0F766E]" />
                  {t(uiLang, "filterReading")}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-xs bg-[#94A3B8]" />
                  {t(uiLang, "statsUnreadLabel")}
                </span>
              </div>
            )}
          </div>

          {/* Book Progress & Vocabulary Table */}
          <div className="rounded-[16px] border border-[var(--ks-border)] bg-[var(--ks-bg-elevated)] p-4 sm:p-5 flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-bold">{t(uiLang, "statsBookProgressTableTitle")}</h2>

              <div className="flex items-center gap-1 p-0.5 rounded-lg bg-[var(--ks-bg-subtle)] border border-[var(--ks-border)] shrink-0">
                {(
                  [
                    ["all", "filterAll"],
                    ["completed", "filterFinished"],
                    ["reading", "filterReading"],
                  ] as const
                ).map(([fId, key]) => (
                  <button
                    key={fId}
                    type="button"
                    onClick={() => setBookFilter(fId)}
                    className={`min-h-[30px] px-2.5 rounded-md text-[11px] font-semibold whitespace-nowrap ${
                      bookFilter === fId
                        ? "bg-[var(--ks-bg-elevated)] text-[var(--ks-text)] shadow-xs"
                        : "text-[var(--ks-text-muted)]"
                    }`}
                  >
                    {t(uiLang, key)}
                  </button>
                ))}
              </div>
            </div>

            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[var(--ks-text-muted)] absolute top-1/2 -translate-y-1/2 start-3 pointer-events-none" />
              <input
                type="text"
                inputMode="search"
                value={bookQuery}
                onChange={(e) => setBookQuery(e.target.value)}
                placeholder={t(uiLang, "statsSearchBooksPlaceholder")}
                className="w-full min-h-[40px] ps-8 pe-9 rounded-lg border border-[var(--ks-border)] bg-[var(--ks-bg-subtle)] text-xs focus:outline-none focus:border-[var(--ks-accent)]"
              />
              {bookQuery && (
                <button
                  type="button"
                  onClick={() => setBookQuery("")}
                  aria-label={t(uiLang, "close")}
                  className="w-8 h-8 absolute top-1/2 -translate-y-1/2 end-1 flex items-center justify-center rounded-md text-[var(--ks-text-muted)] hover:text-[var(--ks-text)]"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {filteredBookRows.length === 0 ? (
              <div className="flex-1 min-h-[170px] flex items-center justify-center text-xs text-[var(--ks-text-muted)]">
                {t(uiLang, "noFilterMatch")}
              </div>
            ) : (
              <div className="overflow-x-auto max-h-[240px] overflow-y-auto desk-scroll border-t border-[var(--ks-border)]">
                <table className="w-full text-xs border-collapse">
                  <thead className="sticky top-0 bg-[var(--ks-bg-elevated)] border-b border-[var(--ks-border)] text-[var(--ks-text-muted)]">
                    <tr>
                      <th className="py-2 text-start font-semibold">
                        {t(uiLang, "statsColBook")}
                      </th>
                      <th className="py-2 px-2 text-end font-semibold whitespace-nowrap">
                        {t(uiLang, "statsColWords")}
                      </th>
                      <th className="py-2 px-2 text-end font-semibold whitespace-nowrap">
                        {t(uiLang, "sortProgress")}
                      </th>
                      <th className="py-2 ps-2 text-end font-semibold whitespace-nowrap">
                        {t(uiLang, "statsColStatus")}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--ks-border)]">
                    {filteredBookRows.map((row) => (
                      <tr
                        key={row.id}
                        className="hover:bg-[var(--ks-bg-subtle)]/60 transition-colors"
                      >
                        <td className="py-2 pe-2 max-w-[190px]">
                          <button
                            type="button"
                            onClick={() => openBookInReader(row.id)}
                            className="text-start font-medium text-[var(--ks-text)] hover:text-[var(--ks-accent)] truncate block w-full"
                          >
                            {row.title}
                          </button>
                          {row.noReadingTimeLogged && (
                            <span className="text-[10px] text-[var(--ks-warning)] block truncate">
                              {t(uiLang, "statsMarkedFinishedNoTime")}
                            </span>
                          )}
                        </td>
                        <td className="py-2 px-2 text-end font-mono-tabular text-[var(--ks-text-secondary)]">
                          {row.uniqueVocabCount.toLocaleString()}
                        </td>
                        <td className="py-2 px-2 text-end font-mono-tabular">
                          {row.progressPct}%
                        </td>
                        <td className="py-2 ps-2 text-end whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => void toggleBookFinished(row.id)}
                            className={`min-h-[30px] px-2.5 rounded-md border text-[11px] font-semibold inline-flex items-center gap-1 whitespace-nowrap ${
                              row.isFinished
                                ? "border-[var(--ks-success)]/40 bg-[var(--ks-success-soft)] text-[var(--ks-success)]"
                                : "border-[var(--ks-border-strong)] text-[var(--ks-text-secondary)] hover:bg-[var(--ks-bg-subtle)]"
                            }`}
                          >
                            {row.isFinished && <Check className="w-3 h-3" />}
                            <span>
                              {row.isFinished
                                ? t(uiLang, "finishedBadge")
                                : t(uiLang, "markFinished")}
                            </span>
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>

        {/* Recent Study Vocabulary & Learned Corrections (when present) */}
        {data.recentVocabulary.length > 0 && (
          <section className="rounded-[16px] border border-[var(--ks-border)] bg-[var(--ks-bg-elevated)] p-4 sm:p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-bold">{t(uiLang, "statsRecentVocabTitle")}</h2>
              <button
                type="button"
                onClick={() => pushSubScreen({ type: "voices" })}
                className="text-xs font-semibold text-[var(--ks-accent)] hover:underline whitespace-nowrap shrink-0"
              >
                {t(uiLang, "manageVoicesLink")}
              </button>
            </div>
            <div className="divide-y divide-[var(--ks-border)]">
              {data.recentVocabulary.slice(0, 6).map((item) => (
                <div
                  key={item.id}
                  className="py-2.5 flex items-center justify-between gap-3 text-xs"
                >
                  <div className="min-w-0 flex items-center gap-2">
                    <span className="font-semibold text-[var(--ks-text)] truncate">
                      {item.term}
                    </span>
                    <span aria-hidden="true" className="text-[var(--ks-text-muted)]">
                      ·
                    </span>
                    <span className="text-[var(--ks-text-muted)] truncate">
                      {item.detail}
                    </span>
                  </div>
                  <span className="text-[11px] font-mono-tabular text-[var(--ks-text-muted)] shrink-0">
                    {new Date(item.updatedAt).toLocaleDateString(
                      uiLang === "ur" ? "ur-PK" : "en-US",
                      { month: "short", day: "numeric" }
                    )}
                  </span>
                </div>
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );
};
