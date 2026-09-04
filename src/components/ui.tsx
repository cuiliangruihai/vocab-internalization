import { useMemo, useState, type KeyboardEvent, type ReactNode } from "react";
import { ArrowLeft } from "lucide-react";

export function ScoreBar({ label, score = 0 }: { label: string; score?: number }) {
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between font-black text-sm uppercase tracking-wide">
        <span>{label}</span>
        <strong>{score}</strong>
      </div>
      <div className="h-4 w-full border-4 border-neo-black bg-white">
        <span
          className="block h-full bg-neo-accent shadow-[2px_0_0_0_#000]"
          style={{ width: `${score}%` }}
        />
      </div>
    </div>
  );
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
    <section className={`border-4 border-neo-black bg-white p-6 shadow-neo ${className}`.trim()}>
      <div className="mb-4">
        {eyebrow && <p className="mb-1 font-black text-xs uppercase tracking-widest text-neo-accent">{eyebrow}</p>}
        <h2 className="font-black text-2xl uppercase tracking-tight">{title}</h2>
      </div>
      {children}
    </section>
  );
}

export function Metric({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="border-4 border-neo-black bg-white p-5 shadow-neo transition-transform duration-200 hover:-translate-y-1">
      <span className="mb-2 block font-black text-xs uppercase tracking-widest text-neo-black/70">{label}</span>
      <strong className="block font-black text-3xl uppercase tracking-tight">{value}</strong>
    </div>
  );
}

export function BackButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className="inline-flex items-center gap-1 border-4 border-neo-black bg-white px-3 py-2 font-black uppercase tracking-wide shadow-neo-sm transition-all active:translate-x-1 active:translate-y-1 active:shadow-none"
    >
      <ArrowLeft size={17} strokeWidth={3} />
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
  textarea
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  required?: boolean;
  placeholder?: string;
  wide?: boolean;
  textarea?: boolean;
}) {
  const inputClasses = "w-full border-4 border-neo-black bg-white px-4 py-3 font-bold text-neo-black placeholder:text-neo-black/40 outline-none focus:bg-neo-secondary focus:shadow-neo-sm transition-all";
  return (
    <label className={`block ${wide ? "md:col-span-2" : ""}`}>
      <span className="mb-1 block font-black text-xs uppercase tracking-widest text-neo-black/70">
        {label}{required && <b className="text-neo-accent ml-1">*</b>}
      </span>
      {textarea ? (
        <textarea
          value={value}
          placeholder={placeholder}
          onChange={(event) => onChange(event.target.value)}
          className={`${inputClasses} min-h-[120px]`}
        />
      ) : (
        <input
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
      <span className="mb-1 block font-black text-xs uppercase tracking-widest text-neo-black/70">{label}</span>
      <select
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="w-full border-4 border-neo-black bg-white px-4 py-3 font-bold text-neo-black outline-none focus:bg-neo-secondary focus:shadow-neo-sm transition-all appearance-none"
      >
        {Object.entries(options).map(([key, option]) => (
          <option key={key} value={key}>{option}</option>
        ))}
      </select>
    </label>
  );
}

type ActivityDay = { date: string; count: number; correct: number };
type WeeklyActivity = ActivityDay & { periodStart: string };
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
    const firstDate = activityDate(days[0]?.date || "1970-01-01");
    firstDate.setUTCDate(firstDate.getUTCDate() - firstDate.getUTCDay());
    return {
      date: days[0]?.date || "",
      count: days.reduce((sum, day) => sum + day.count, 0),
      correct: days.reduce((sum, day) => sum + day.correct, 0),
      periodStart: dateKey(firstDate),
    };
  }).filter((week) => week.date);
}

function activityLevel(count: number, max: number) {
  return count === 0 ? 0 : Math.max(1, Math.min(4, Math.ceil((count / max) * 4)));
}

function activityDateLabel(value: string) {
  const date = activityDate(value);
  return `${date.getUTCMonth() + 1}月${date.getUTCDate()}日`;
}

function activityCountLabel(count: number) {
  return count >= 1000 ? `${(count / 1000).toFixed(1)}k` : count.toLocaleString("zh-CN");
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
  const recentData = data.slice(-7);
  const recentStartIndex = Math.max(data.length - recentData.length, 0);
  const [selectedDate, setSelectedDate] = useState(recentData[recentData.length - 1]?.date || "");
  const [mode, setMode] = useState<DailyChartMode>("daily");
  if (!recentData.length) return <p className="text-neo-black/60 font-bold">暂无练习数据</p>;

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
            {modeLabels.map((item) => (
              <button
                key={item.key}
                type="button"
                role="tab"
                aria-selected={mode === item.key}
                className={mode === item.key ? "active" : ""}
                onClick={() => setMode(item.key)}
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
          role="img"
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
          <path className="daily-chart-line" d={linePath} />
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
  const [tooltipVisible, setTooltipVisible] = useState(false);
  const weeks = useMemo(() => visibleData.length ? buildActivityWeeks(visibleData) : [], [visibleData]);
  const weekly = useMemo(() => weeklyActivity(weeks), [weeks]);
  if (!visibleData.length) return <p className="text-neo-black/60 font-bold">暂无练习数据</p>;

  const selected = visibleData.find((day) => day.date === selectedDate) || visibleData[visibleData.length - 1];
  const selectedWeekIndex = weeks.findIndex((week) => week.some((day) => day?.date === selectedDate));
  const selectedWeekly = weekly[selectedWeekIndex] || weekly[weekly.length - 1];
  const maxDaily = Math.max(...visibleData.map((day) => day.count), 1);
  const maxWeekly = Math.max(...weekly.map((day) => day.count), 1);
  const totalPractice = data.reduce((sum, day) => sum + day.count, 0);
  const activeDays = data.filter((day) => day.count > 0).length;
  const bestDay = data.reduce((best, day) => day.count > best.count ? day : best, data[0]);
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
  const cell = (
    day: ActivityDay,
    max: number,
    key: string,
    options: { selected?: boolean; label?: string } = {},
  ) => {
    const accuracy = day.count ? Math.round((day.correct / day.count) * 100) : 0;
    const activate = () => {
      setSelectedDate(day.date);
      setTooltipVisible(true);
    };
    const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        activate();
      }
    };
    return (
      <div
        key={key}
        role="button"
        tabIndex={0}
        aria-pressed={options.selected ?? day.date === selected.date}
        aria-label={options.label || `${day.date}: ${day.count} 次练习, ${accuracy}% 正确`}
        className={`heatmap-cell ${(options.selected ?? day.date === selected.date) ? "selected" : ""}`}
        data-level={activityLevel(day.count, max)}
        title={options.label || `${day.date}: ${day.count} 次练习, ${accuracy}% 正确`}
        onClick={activate}
        onKeyDown={onKeyDown}
      />
    );
  };

  return (
    <div className="heatmap-surface">
      <div className="mb-5 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h3 className="text-2xl font-black text-white">练习活动</h3>
          <p className="mt-1 text-sm font-bold text-white/55">
            {mode === "weekly" ? "最近半年每周汇总的练习次数" : "最近半年每天完成的练习次数"}
          </p>
        </div>
        <div className="heatmap-mode-tabs" role="tablist" aria-label="练习活动统计周期">
          {modeLabels.map((item) => (
            <button
              key={item.key}
              type="button"
              role="tab"
              aria-selected={mode === item.key}
              className={mode === item.key ? "active" : ""}
              onClick={() => setMode(item.key)}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      <div className="heatmap-tooltip-row" aria-live="polite">
        <div className={`heatmap-tooltip ${tooltipVisible ? "" : "is-hidden"}`} role="status">
          <strong>{mode === "weekly" ? `${activityDateLabel(selectedWeekly.periodStart)}当周` : activityDateLabel(selected.date)}</strong>
          <span>练习了 {activityCountLabel(mode === "weekly" ? selectedWeekly.count : selected.count)} 次</span>
          <small>
            {mode === "weekly"
              ? `${selectedWeekly.count ? Math.round((selectedWeekly.correct / selectedWeekly.count) * 100) : 0}% 正确`
              : `${selected.count ? Math.round((selected.correct / selected.count) * 100) : 0}% 正确`}
          </small>
        </div>
      </div>

      {mode === "daily" && <div className="heatmap-calendar-scroll">
        <div className="heatmap-calendar">
          <div className="heatmap-calendar-body">
            <div className="heatmap-weekdays">
              {WEEKDAY_LABELS.map((label) => <span key={label}>{label}</span>)}
            </div>
            <div className="heatmap-grid">
              {weeks.flatMap((week, weekIndex) => week.map((day, dayIndex) => day
                ? cell(day, maxDaily, `${weekIndex}-${day.date}`)
                : <span key={`${weekIndex}-${dayIndex}`} className="heatmap-empty-cell" />))}
            </div>
          </div>
          <div className="heatmap-months heatmap-months-bottom" style={{ gridTemplateColumns: `repeat(${weeks.length}, 14px)` }}>
            {monthLabels.map((label, index) => <span key={index}>{label}</span>)}
          </div>
        </div>
      </div>}

      {mode === "weekly" && <div className="heatmap-calendar-scroll">
        <div className="heatmap-calendar">
          <div className="heatmap-calendar-body">
            <div className="heatmap-weekdays">
              {WEEKDAY_LABELS.map((label) => <span key={label}>{label}</span>)}
            </div>
            <div className="heatmap-grid">
              {weeks.flatMap((week, weekIndex) => {
                const period = weekly[weekIndex];
                return Array.from({ length: 7 }, (_, dayIndex) => period
                  ? cell(
                    period,
                    maxWeekly,
                    `week-${weekIndex}-${dayIndex}`,
                    {
                      selected: dayIndex === 0 && period.date === selectedWeekly.date,
                      label: `${activityDateLabel(period.periodStart)}当周: ${period.count} 次练习`,
                    },
                  )
                  : <span key={`week-${weekIndex}-${dayIndex}`} className="heatmap-empty-cell" />);
              })}
            </div>
          </div>
          <div className="heatmap-months heatmap-months-bottom" style={{ gridTemplateColumns: `repeat(${weeks.length}, 14px)` }}>
            {monthLabels.map((label, index) => <span key={index}>{label}</span>)}
          </div>
        </div>
        <div className="mt-3 text-xs font-bold text-white/55">每个竖列代表一周，颜色越深表示这一周练习次数越多</div>
      </div>}

      {mode === "cumulative" && <div className="heatmap-cumulative-grid">
        <div><span>累计练习</span><strong>{totalPractice}</strong><small>次</small></div>
        <div><span>练习日</span><strong>{activeDays}</strong><small>天</small></div>
        <div><span>单日最多</span><strong>{bestDay.count}</strong><small>次 · {bestDay.date}</small></div>
      </div>}

      <div className="mt-5 flex flex-wrap items-center justify-between gap-3 text-xs font-black text-white/80">
        <span>
          {mode === "weekly" ? `${activityDateLabel(selectedWeekly.periodStart)}当周` : selected.date}
          {" · "}{mode === "weekly" ? selectedWeekly.count : selected.count} 次练习 · {mode === "weekly"
            ? `${selectedWeekly.count ? Math.round((selectedWeekly.correct / selectedWeekly.count) * 100) : 0}% 正确`
            : selected.count ? `${Math.round((selected.correct / selected.count) * 100)}% 正确` : "当天暂无练习"}
        </span>
        <div className="flex items-center gap-2"><span>少</span>{[0, 1, 2, 3, 4].map((level) => <i key={level} className="heatmap-legend-cell" data-level={level} />)}<span>多</span></div>
      </div>
    </div>
  );
}

export function MiniTrend({ data }: { data: Array<{ date: string; accuracy: number; total: number }> }) {
  if (!data.length) return <p className="text-neo-black/60 font-bold">暂无趋势数据</p>;
  const maxTotal = Math.max(...data.map((d) => d.total), 1);
  return (
    <div className="flex h-40 items-end gap-2 border-4 border-neo-black bg-white p-4 shadow-neo">
      {data.map((d) => (
        <div key={d.date} className="flex flex-1 flex-col items-center gap-1" title={`${d.date}: ${d.accuracy}% 正确 (${d.total} 次)`}>
          <div className="relative w-full flex-1 border-x-2 border-neo-black/10 bg-neo-muted/30">
            <div
              className="absolute bottom-0 w-full bg-neo-accent border-t-4 border-neo-black"
              style={{ height: `${Math.max(4, (d.total / maxTotal) * 100)}%` }}
            />
          </div>
          <span className="text-[10px] font-black -rotate-2">{d.date.slice(8)}</span>
        </div>
      ))}
    </div>
  );
}
