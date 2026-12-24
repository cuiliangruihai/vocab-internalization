import { useEffect, useMemo, useRef, useState, type InputHTMLAttributes, type KeyboardEvent, type ReactNode } from "react";
import { ArrowLeft } from "lucide-react";
import { motion } from "framer-motion";
import { motionTokens } from "../motion/tokens";
import { useMotionPreference } from "../motion/useMotionPreference";
import { ProgressMeter } from "./progress/ProgressMeter";
import { ScoreRuler, type ScoreChange } from "./editorial/EditorialProgress";
import { AnimatedNumber } from "../motion/AnimatedNumber";

export function ScoreBar({ label, score = 0, change, changeDelay, changeReady }: { label: string; score?: number; change?: ScoreChange; changeDelay?: number; changeReady?: boolean }) {
  return <ScoreRuler label={label} value={score} change={change} changeDelay={changeDelay} changeReady={changeReady} compact />;
}

export function StatsPanel({
  title,
  eyebrow,
  className = "",
  children
}: {
  title: string;
  eyebrow?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section className={`ui-card border border-ui-black bg-white p-6 shadow-soft ${className}`.trim()}>
      <div className="mb-4">
        {eyebrow && <p className="mb-1 font-semibold text-[11px] tracking-[0.1em] text-ui-black/70">{eyebrow}</p>}
        <h2 className="font-semibold text-xl tracking-tight">{title}</h2>
      </div>
      {children}
    </section>
  );
}

export function Metric({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="ui-card border border-ui-black bg-white p-5 shadow-soft motion-surface">
      <span className="mb-2 block font-semibold text-[11px] tracking-[0.08em] text-ui-black/70">{label}</span>
      <strong className="block font-semibold text-3xl tracking-tight tabular-nums">{value}</strong>
    </div>
  );
}

export function BackButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="ui-button ui-button--outline mb-3 inline-flex min-h-[36px] items-center gap-1.5 border border-ui-black bg-white px-3 py-1.5 text-sm font-medium shadow-soft-sm motion-interactive active:shadow-none"
    >
      <ArrowLeft size={16} strokeWidth={2} aria-hidden="true" />
      返回
    </button>
  );
}

export function Field({
  label,
  value,
  onChange,
  required,
  placeholder,
  wide,
  textarea,
  autoCapitalize,
  autoCorrect,
  spellCheck
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  required?: boolean;
  placeholder?: string;
  wide?: boolean;
  textarea?: boolean;
} & Pick<InputHTMLAttributes<HTMLInputElement>, "autoCapitalize" | "autoCorrect" | "spellCheck">) {
  const inputClasses = "ui-input w-full min-h-[42px] border border-ui-black bg-white px-3.5 py-2.5 font-medium text-ui-black placeholder:text-ui-black/50 outline-none focus:bg-ui-secondary focus:shadow-soft-sm motion-interactive";
  return (
    <label className={`block ${wide ? "md:col-span-2" : ""}`}>
      <span className="mb-1.5 block font-semibold text-xs tracking-wide text-ui-black/70">
        {label}{required && <b className="text-ui-accent ml-1">*</b>}
      </span>
      {textarea ? (
        <textarea
          autoCapitalize={autoCapitalize}
          autoCorrect={autoCorrect}
          spellCheck={spellCheck}
          value={value}
          placeholder={placeholder}
          onChange={(event) => onChange(event.target.value)}
          className={`${inputClasses} min-h-[120px]`}
        />
      ) : (
        <input
          autoCapitalize={autoCapitalize}
          autoCorrect={autoCorrect}
          spellCheck={spellCheck}
          value={value}
          placeholder={placeholder}
          onChange={(event) => onChange(event.target.value)}
          className={inputClasses}
        />
      )}
    </label>
  );
}

export function SelectField({
  label,
  value,
  onChange,
  options
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: Record<string, string>;
}) {
  return (
    <label className="block">
      <span className="mb-1.5 block font-semibold text-xs tracking-wide text-ui-black/70">{label}</span>
      <select
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="ui-input w-full min-h-[42px] border border-ui-black bg-white px-3.5 py-2.5 font-medium text-ui-black outline-none focus:bg-ui-secondary focus:shadow-soft-sm motion-interactive"
      >
        {Object.entries(options).map(([key, option]) => (
          <option key={key} value={key}>{option}</option>
        ))}
      </select>
    </label>
  );
}

type ActivityDay = { date: string; count: number; correct: number };
type WeeklyActivity = ActivityDay & { periodStart: string; periodEnd: string };
type HeatmapMode = "daily" | "weekly" | "cumulative";
type DailyChartMode = "daily" | "movingAverage";
const WEEKDAY_LABELS = ["日", "一", "二", "三", "四", "五", "六"];

function activityDate(value: string) {
  return new Date(`${value}T00:00:00Z`);
}

function dateKey(value: Date) {
  return value.toISOString().slice(0, 10);
}

function buildActivityWeeks(data: ActivityDay[]) {
  const first = activityDate(data[0].date);
  const last = activityDate(data[data.length - 1].date);
  const start = new Date(first);
  start.setUTCDate(start.getUTCDate() - start.getUTCDay());
  const end = new Date(last);
  end.setUTCDate(end.getUTCDate() + (6 - end.getUTCDay()));
  const byDate = new Map(data.map((day) => [day.date, day]));
  const weeks: Array<Array<ActivityDay | null>> = [];
  for (let weekIndex = 0; ; weekIndex += 1) {
    const weekStart = new Date(start);
    weekStart.setUTCDate(start.getUTCDate() + weekIndex * 7);
    if (weekStart > end) break;
    weeks.push(Array.from({ length: 7 }, (_, dayIndex) => {
      const date = new Date(weekStart);
      date.setUTCDate(weekStart.getUTCDate() + dayIndex);
      return byDate.get(dateKey(date)) || null;
    }));
  }
  return weeks;
}

function weeklyActivity(weeks: Array<Array<ActivityDay | null>>): WeeklyActivity[] {
  return weeks.map((week) => {
    const days = week.filter((day): day is ActivityDay => Boolean(day));
    return {
      date: days[0]?.date || "",
      count: days.reduce((sum, day) => sum + day.count, 0),
      correct: days.reduce((sum, day) => sum + day.correct, 0),
      periodStart: days[0]?.date || "",
      periodEnd: days[days.length - 1]?.date || "",
    };
  }).filter((week) => week.date);
}

function activityLevel(count: number) {
  if (count === 0) return 0;
  if (count < 20) return 1;
  if (count < 60) return 2;
  if (count < 120) return 3;
  return 4;
}

function activityDateLabel(value: string) {
  const date = activityDate(value);
  return `${date.getUTCMonth() + 1}月${date.getUTCDate()}日`;
}

function activityCountLabel(count: number) {
  return count >= 1000 ? `${(count / 1000).toFixed(1)}k` : count.toLocaleString("zh-CN");
}

function exactActivityCountLabel(count: number) {
  return count.toLocaleString("zh-CN");
}

function practiceValueLabel(value: number) {
  return Number.isInteger(value) ? activityCountLabel(value) : value.toFixed(1);
}

function chartMaxValue(value: number) {
  if (value <= 4) return 4;
  const step = 10 ** Math.max(0, Math.floor(Math.log10(value)) - 1);
  return Math.ceil(value / step) * step;
}

function fullActivityDateLabel(value: string) {
  const date = activityDate(value);
  return `${date.getUTCFullYear()}年${date.getUTCMonth() + 1}月${date.getUTCDate()}日`;
}

export function DailyPracticeChart({ data }: { data: ActivityDay[] }) {
  const reducedMotion = useMotionPreference();
  const recentData = data.slice(-7);
  const recentStartIndex = Math.max(data.length - recentData.length, 0);
  const [selectedDate, setSelectedDate] = useState(recentData[recentData.length - 1]?.date || "");
  const [mode, setMode] = useState<DailyChartMode>("daily");
  const modeTabRefs = useRef<Partial<Record<DailyChartMode, HTMLButtonElement>>>({});
  if (!recentData.length) return <p className="text-ui-black/60 font-medium">暂无练习数据</p>;

  const selectedIndex = Math.max(0, recentData.findIndex((day) => day.date === selectedDate));
  const selected = recentData[selectedIndex] || recentData[recentData.length - 1];
  const chartData = recentData.map((day, index) => {
    const dataIndex = recentStartIndex + index;
    const windowStart = Math.max(0, dataIndex - 4);
    const window = data.slice(windowStart, dataIndex + 1);
    const movingAverage = window.reduce((sum, item) => sum + item.count, 0) / Math.max(window.length, 1);
    return { day, value: mode === "movingAverage" ? movingAverage : day.count };
  });
  const selectedValue = chartData[selectedIndex]?.value ?? selected.count;
  const maxCount = Math.max(...recentData.map((day) => day.count), ...chartData.map((point) => point.value), 1);
  const yMax = chartMaxValue(maxCount);
  const width = 960;
  const height = 300;
  const plotLeft = 58;
  const plotRight = 20;
  const plotTop = 20;
  const plotBottom = 238;
  const plotWidth = width - plotLeft - plotRight;
  const plotHeight = plotBottom - plotTop;
  const xFor = (index: number) => plotLeft + (index / Math.max(recentData.length - 1, 1)) * plotWidth;
  const yFor = (count: number) => plotBottom - (count / yMax) * plotHeight;
  const points = chartData.map((point, index) => ({ ...point, x: xFor(index), y: yFor(point.value) }));
  const hitBounds = (index: number) => ({
    left: index === 0 ? plotLeft : (points[index - 1].x + points[index].x) / 2,
    right: index === points.length - 1 ? width - plotRight : (points[index].x + points[index + 1].x) / 2,
  });
  const linePath = points.map((point, index) => `${index === 0 ? "M" : "L"} ${point.x.toFixed(2)} ${point.y.toFixed(2)}`).join(" ");
  const yTicks = Array.from({ length: 5 }, (_, index) => Math.round((yMax / 4) * index));
  const dateMarkers = recentData.map((day, index) => ({ index, label: activityDateLabel(day.date) }));
  const barWidth = Math.min(72, (plotWidth / Math.max(recentData.length, 1)) * 0.58);
  const activate = (day: ActivityDay) => setSelectedDate(day.date);
  const modeLabels: Array<{ key: DailyChartMode; label: string }> = [
    { key: "daily", label: "每日" },
    { key: "movingAverage", label: "5日均线" },
  ];
  const selectMode = (nextMode: DailyChartMode) => {
    setMode(nextMode);
    requestAnimationFrame(() => modeTabRefs.current[nextMode]?.focus());
  };
  const onModeKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const direction = event.key === "ArrowRight" ? 1 : -1;
    const next = modeLabels[(index + direction + modeLabels.length) % modeLabels.length];
    selectMode(next.key);
  };

  return (
    <div className="daily-practice-chart">
      <div className="daily-chart-summary" aria-live="polite">
        <div className="daily-chart-tooltip">
          <strong>{fullActivityDateLabel(selected.date)}</strong>
          <span>{mode === "movingAverage" ? `5日均线 ${practiceValueLabel(selectedValue)} 次` : `练习 ${activityCountLabel(selected.count)} 次`}</span>
        </div>
        <div className="daily-chart-controls">
          <span className="daily-chart-hint">点击或触摸节点查看当天数据</span>
          <div className="daily-chart-mode-tabs" role="tablist" aria-label="练习量图表模式">
            {modeLabels.map((item, index) => (
              <button
                key={item.key}
                ref={(element) => {
                  if (element) modeTabRefs.current[item.key] = element;
                  else delete modeTabRefs.current[item.key];
                }}
                type="button"
                role="tab"
                aria-selected={mode === item.key}
                tabIndex={mode === item.key ? 0 : -1}
                className={mode === item.key ? "active" : ""}
                onClick={() => setMode(item.key)}
                onKeyDown={(event) => onModeKeyDown(event, index)}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>
      </div>
      <div className="daily-chart-legend" aria-label="图表说明">
        <span><i className="daily-chart-bar-swatch" />每日练习量</span>
        <span><i className="daily-chart-line-swatch" />{mode === "movingAverage" ? "5日均线" : "每日练习折线"}</span>
      </div>
      <div className="daily-chart-scroll">
        <svg
          className="daily-chart-svg"
          viewBox={`0 0 ${width} ${height}`}
          role="group"
          aria-label={`最近7天每日练习柱状图与${mode === "movingAverage" ? "5日均线" : "每日练习折线"}二维坐标图`}
        >
          <title>最近7天每日练习柱状图与{mode === "movingAverage" ? "5日均线" : "每日练习折线"}</title>
          {yTicks.map((tick) => {
            const y = yFor(tick);
            return (
              <g key={tick}>
                <line className="daily-chart-grid-line" x1={plotLeft} x2={width - plotRight} y1={y} y2={y} />
                <text className="daily-chart-y-label" x={plotLeft - 12} y={y + 4} textAnchor="end">{tick}</text>
              </g>
            );
          })}
          <line className="daily-chart-axis" x1={plotLeft} x2={plotLeft} y1={plotTop} y2={plotBottom} />
          <line className="daily-chart-axis" x1={plotLeft} x2={width - plotRight} y1={plotBottom} y2={plotBottom} />
          {dateMarkers.map((marker) => (
            <text key={`${marker.label}-${marker.index}`} className="daily-chart-x-label" x={xFor(marker.index)} y={plotBottom + 30} textAnchor="middle">{marker.label}</text>
          ))}
          {points.map((point, index) => {
            const barY = yFor(point.day.count);
            return <rect key={point.day.date} className={`daily-chart-bar ${index === selectedIndex ? "selected" : ""}`} x={point.x - barWidth / 2} y={barY} width={barWidth} height={Math.max(2, plotBottom - barY)} rx="4" />;
          })}
          {selected && <line className="daily-chart-selection" x1={xFor(selectedIndex)} x2={xFor(selectedIndex)} y1={plotTop} y2={plotBottom} />}
          <motion.path className="daily-chart-line" d={linePath} initial={false} animate={{ d: linePath }}
            transition={{ duration: reducedMotion ? 0 : motionTokens.duration.slow / 1000, ease: [...motionTokens.easing.out] }} />
          {points.map((point, index) => (
            <g key={point.day.date}>
              <rect
                className="daily-chart-hit-target"
                x={hitBounds(index).left}
                y={plotTop}
                width={hitBounds(index).right - hitBounds(index).left}
                height={plotHeight}
                role="button"
                tabIndex={0}
                aria-label={`${point.day.date}: ${mode === "movingAverage" ? `5日均线 ${practiceValueLabel(point.value)} 次` : `${point.day.count} 次练习`}`}
                onClick={() => activate(point.day)}
                onPointerDown={() => activate(point.day)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    activate(point.day);
                  }
                }}
              />
              <circle className={`daily-chart-point ${index === selectedIndex ? "selected" : ""}`} cx={point.x} cy={point.y} r={index === selectedIndex ? 5 : 3} />
            </g>
          ))}
          <text className="daily-chart-axis-title" x={plotLeft} y={height - 5}>{mode === "movingAverage" ? "平均练习次数" : "练习次数"}</text>
          <text className="daily-chart-axis-title" x={width - plotRight} y={height - 5} textAnchor="end">日期</text>
        </svg>
      </div>
    </div>
  );
}

export function Heatmap({ data }: { data: ActivityDay[] }) {
  const visibleData = useMemo(() => data.slice(-183), [data]);
  const [mode, setMode] = useState<HeatmapMode>("daily");
  const [selectedDate, setSelectedDate] = useState(visibleData[visibleData.length - 1]?.date || "");
  const modeTabRefs = useRef<Partial<Record<HeatmapMode, HTMLButtonElement>>>({});
  const calendarScrollRef = useRef<HTMLDivElement>(null);
  const weeks = useMemo(() => visibleData.length ? buildActivityWeeks(visibleData) : [], [visibleData]);
  const weekly = useMemo(() => weeklyActivity(weeks), [weeks]);
  useEffect(() => {
    if (mode !== "cumulative" && calendarScrollRef.current) {
      calendarScrollRef.current.scrollLeft = calendarScrollRef.current.scrollWidth;
    }
  }, [mode, visibleData]);
  if (!visibleData.length) return <p className="text-ui-black/60 font-bold">暂无练习数据</p>;

  const selected = visibleData.find((day) => day.date === selectedDate) || visibleData[visibleData.length - 1];
  const selectedWeekIndex = weeks.findIndex((week) => week.some((day) => day?.date === selected.date));
  const selectedWeekly = weekly[selectedWeekIndex] || weekly[weekly.length - 1];
  const maxWeekly = Math.max(...weekly.map((day) => day.count), 1);
  const totalPractice = visibleData.reduce((sum, day) => sum + day.count, 0);
  const activeDays = visibleData.filter((day) => day.count > 0).length;
  const bestDay = visibleData.reduce((best, day) => day.count > best.count ? day : best, visibleData[0]);
  const monthLabels = weeks.map(() => "");
  visibleData.forEach((day, index) => {
    const month = day.date.slice(0, 7);
    const previousMonth = visibleData[index - 1]?.date.slice(0, 7);
    if (month === previousMonth) return;
    const weekIndex = weeks.findIndex((week) => week.some((candidate) => candidate?.date === day.date));
    if (weekIndex >= 0) monthLabels[weekIndex] = `${Number(month.slice(5, 7))}月`;
  });
  const modeLabels: Array<{ key: HeatmapMode; label: string }> = [
    { key: "daily", label: "每日" },
    { key: "weekly", label: "每周" },
    { key: "cumulative", label: "累计" },
  ];
  const selectedAccuracy = selected.count ? Math.round((selected.correct / selected.count) * 100) : null;
  const weeklyAccuracy = selectedWeekly.count ? Math.round((selectedWeekly.correct / selectedWeekly.count) * 100) : null;
  const selectedWeek = weeks[selectedWeekIndex] || [];
  const selectedWeekActiveDays = selectedWeek.filter((day) => day && day.count > 0).length;
  const selectedWeekLabel = selectedWeekly.periodStart === selectedWeekly.periodEnd
    ? activityDateLabel(selectedWeekly.periodStart)
    : `${activityDateLabel(selectedWeekly.periodStart)}–${activityDateLabel(selectedWeekly.periodEnd)}`;
  const selectMode = (nextMode: HeatmapMode) => {
    setMode(nextMode);
    requestAnimationFrame(() => modeTabRefs.current[nextMode]?.focus());
  };
  const onModeKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const direction = event.key === "ArrowRight" ? 1 : -1;
    const next = modeLabels[(index + direction + modeLabels.length) % modeLabels.length];
    selectMode(next.key);
  };
  const focusDay = (index: number) => {
    const next = visibleData[Math.max(0, Math.min(index, visibleData.length - 1))];
    setSelectedDate(next.date);
    requestAnimationFrame(() => document.querySelector<HTMLButtonElement>(`[data-heatmap-date="${next.date}"]`)?.focus());
  };
  const dayCell = (day: ActivityDay) => {
    const accuracy = day.count ? Math.round((day.correct / day.count) * 100) : null;
    const selectedDay = day.date === selected.date;
    const dayIndex = visibleData.findIndex((item) => item.date === day.date);
    const label = `${fullActivityDateLabel(day.date)}：${day.count} 次练习，${accuracy === null ? "当天暂无练习" : `正确率 ${accuracy}%`}`;
    return (
      <button
        key={day.date}
        type="button"
        data-heatmap-date={day.date}
        data-level={activityLevel(day.count)}
        aria-label={label}
        aria-pressed={selectedDay}
        tabIndex={selectedDay ? 0 : -1}
        title={label}
        className={`heatmap-cell${selectedDay ? " selected" : ""}`}
        onClick={() => setSelectedDate(day.date)}
        onKeyDown={(event) => {
          const step = event.key === "ArrowLeft" ? -7
            : event.key === "ArrowRight" ? 7
              : event.key === "ArrowUp" ? -1
                : event.key === "ArrowDown" ? 1
                  : 0;
          if (step) {
            event.preventDefault();
            focusDay(dayIndex + step);
          }
        }}
      />
    );
  };

  return (
    <div className="heatmap-surface">
      <div className="heatmap-heading">
        <p className="heatmap-description">
          {mode === "daily" ? "每天完成的练习次数" : mode === "weekly" ? "每周练习总量 · 选择某周查看正确率" : "最近半年练习概览"}
        </p>
        <div className="heatmap-mode-tabs" role="tablist" aria-label="练习活动统计周期">
          {modeLabels.map((item, index) => (
            <button
              key={item.key}
              ref={(element) => {
                if (element) modeTabRefs.current[item.key] = element;
                else delete modeTabRefs.current[item.key];
              }}
              type="button"
              role="tab"
              id={`heatmap-tab-${item.key}`}
              aria-controls="heatmap-panel"
              aria-selected={mode === item.key}
              tabIndex={mode === item.key ? 0 : -1}
              className={mode === item.key ? "active" : ""}
              onClick={() => setMode(item.key)}
              onKeyDown={(event) => onModeKeyDown(event, index)}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      <div id="heatmap-panel" role="tabpanel" aria-labelledby={`heatmap-tab-${mode}`} className="heatmap-panel">
        {mode === "daily" && (
          <div className="heatmap-calendar-scroll" ref={calendarScrollRef}>
            <div className="heatmap-calendar">
              <div className="heatmap-calendar-body">
                <div className="heatmap-weekdays" aria-hidden="true">
                  {WEEKDAY_LABELS.map((label) => <span key={label}>{label}</span>)}
                </div>
                <div className="heatmap-grid" role="group" aria-label="最近半年每日练习次数">
                  {weeks.flatMap((week, weekIndex) => week.map((day, dayIndex) => day
                    ? dayCell(day)
                    : <span key={`${weekIndex}-${dayIndex}`} className="heatmap-empty-cell" aria-hidden="true" />))}
                </div>
              </div>
              <div className="heatmap-months heatmap-months-bottom" style={{ gridTemplateColumns: `repeat(${weeks.length}, 14px)` }} aria-hidden="true">
                {monthLabels.map((label, index) => <span key={index}>{label}</span>)}
              </div>
            </div>
          </div>
        )}

        {mode === "weekly" && (
          <div className="heatmap-calendar-scroll" ref={calendarScrollRef}>
            <div className="heatmap-calendar">
              <div className="heatmap-week-bars" role="group" aria-label="最近半年每周练习次数">
                {weekly.map((period, index) => {
                  const label = `${activityDateLabel(period.periodStart)}至${activityDateLabel(period.periodEnd)}：${period.count} 次练习`;
                  const selectedPeriod = index === selectedWeekIndex;
                  return (
                    <button
                      key={period.periodStart}
                      type="button"
                      className={`heatmap-week-bar${selectedPeriod ? " selected" : ""}`}
                      data-level={activityLevel(period.count)}
                      aria-label={label}
                      aria-pressed={selectedPeriod}
                      style={{ height: `${Math.max(4, (period.count / maxWeekly) * 88)}px` }}
                      onClick={() => setSelectedDate(period.date)}
                    />
                  );
                })}
              </div>
              <div className="heatmap-months heatmap-months-bottom" style={{ gridTemplateColumns: `repeat(${weekly.length}, 14px)` }} aria-hidden="true">
                {monthLabels.map((label, index) => <span key={index}>{label}</span>)}
              </div>
            </div>
          </div>
        )}

        {mode === "cumulative" && (
          <div className="heatmap-cumulative-grid" role="group" aria-label="最近半年累计练习数据">
            <div><span>练习次数</span><strong>{exactActivityCountLabel(totalPractice)}</strong></div>
            <div><span>有练习的天数</span><strong>{activeDays}</strong><small> / {visibleData.length} 天</small></div>
            <div><span>单日最多</span><strong>{bestDay.count}</strong><small>次 · {activityDateLabel(bestDay.date)}</small></div>
          </div>
        )}

        {mode !== "cumulative" && (
          <aside className="heatmap-detail" aria-live="polite">
            <span className="heatmap-detail-label">{mode === "weekly" ? "所选周" : "所选日期"}</span>
            <strong>{mode === "weekly" ? selectedWeekLabel : fullActivityDateLabel(selected.date)}</strong>
            <p className="heatmap-detail-count">
              {exactActivityCountLabel(mode === "weekly" ? selectedWeekly.count : selected.count)}<span> 次练习</span>
            </p>
            <dl>
              <div><dt>正确率</dt><dd>{mode === "weekly" ? (weeklyAccuracy === null ? "—" : `${weeklyAccuracy}%`) : (selectedAccuracy === null ? "—" : `${selectedAccuracy}%`)}</dd></div>
              {mode === "weekly" && <div><dt>练习日</dt><dd>{selectedWeekActiveDays} 天</dd></div>}
            </dl>
            {mode === "daily" && selected.count === 0 && <p className="heatmap-detail-empty">当天暂无练习</p>}
            {mode === "weekly" && selectedWeekly.count === 0 && <p className="heatmap-detail-empty">这周暂无练习</p>}
          </aside>
        )}
      </div>

      {mode !== "cumulative" && (
        <div className="heatmap-legend" role="group" aria-label="颜色对应的练习次数">
          <span className="heatmap-legend-label">{mode === "weekly" ? "每周练习次数" : "每日练习次数"}</span>
          {["0", "1–19", "20–59", "60–119", "120+"].map((label, index) => (
            <span className="heatmap-legend-item" key={label}>
              <i className="heatmap-legend-cell" data-level={index} />{label}
            </span>
          ))}
          <span className="heatmap-legend-unit">次</span>
        </div>
      )}
    </div>
  );
}

export function MiniTrend({ data }: { data: Array<{ date: string; accuracy: number; total: number }> }) {
  if (!data.length) return <p className="text-ui-black/60 font-medium">暂无趋势数据</p>;
  const maxTotal = Math.max(...data.map((d) => d.total), 1);
  return (
    <div className="ui-card flex h-40 items-end gap-2 border border-ui-black bg-white p-4 shadow-soft tabular-nums">
      {data.map((d) => (
        <div key={d.date} className="flex flex-1 flex-col items-center gap-1" title={`${d.date}: ${d.accuracy}% 正确 (${d.total} 次)`}>
          <div className="relative w-full flex-1 border-x border-ui-black/10 bg-ui-muted/30">
            <div
              className="absolute bottom-0 w-full bg-ui-accent border-t border-ui-black"
              style={{ height: `${Math.max(4, (d.total / maxTotal) * 100)}%` }}
            />
          </div>
          <span className="text-[11px] font-medium text-ui-black/70">{d.date.slice(8)}</span>
        </div>
      ))}
    </div>
  );
}
