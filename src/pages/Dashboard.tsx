import { ProgressMeter } from "../components/progress/ProgressMeter";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { motion, useIsPresent } from "framer-motion";
import { motionTokens } from "../motion/tokens";
import { ArrowRight, BookOpenCheck, Layers3, Search } from "lucide-react";
import { AnimatedNumber } from "../motion/AnimatedNumber";
import { StudyHero } from "../components/StudyHero";
import { PracticeModeGraphic } from "../components/PracticeModeGraphic";
import { UiButton } from "../components/primitives";
import { request } from "../api/client";
import "../components/course-tasks.css";
import "./learning-continuity.css";
import type { AppSettings, Item, LookupResult, PracticeMode, Today, View } from "../types";

type DashboardData = { today: Today; appSettings: AppSettings };

const loadWordCard = () => import("../components/WordCardModal");
const LazyWordCardModal = lazy(() => loadWordCard().then(({ WordCardModal }) => ({ default: WordCardModal })));

let dashboardDataCache: DashboardData | null = null;
let dashboardDataRequest: Promise<DashboardData> | null = null;

function loadDashboardData(): Promise<DashboardData> {
  dashboardDataRequest ??= Promise.all([
    request<Today>("/practice/today?include_tasks=false", { timeoutMs: 60_000 }),
    request<AppSettings>("/settings", { timeoutMs: 60_000 })
  ]).then(([today, appSettings]) => {
    dashboardDataCache = { today, appSettings };
    return dashboardDataCache;
  });
  return dashboardDataRequest;
}


export const loadPracticePage = () => import("./Practice").then(({ Practice: component }) => ({ default: component }));

export function Dashboard({ setView, embeddedLookup }: {
  setView?: (view: View) => void;
  embeddedLookup?: { word: string; meaning?: string };
}) {
  const present = useIsPresent();
  const [today, setToday] = useState<Today | null>(() => dashboardDataCache?.today ?? null);
  const [appSettings, setAppSettings] = useState<AppSettings | null>(() => dashboardDataCache?.appSettings ?? null);
  const [lookupText, setLookupText] = useState(embeddedLookup?.word ?? "");
  const [lookupResult, setLookupResult] = useState<LookupResult | null>(null);
  const [lookupCardItem, setLookupCardItem] = useState<Item | null>(null);
  const [loading, setLoading] = useState(() => dashboardDataCache === null);
  const [refreshing, setRefreshing] = useState(() => dashboardDataCache !== null);
  const [homeError, setHomeError] = useState("");
  const [lookupLoading, setLookupLoading] = useState(false);
  const [lookupError, setLookupError] = useState("");
  const [lookupSaving, setLookupSaving] = useState(false);
  const [lookupSaveError, setLookupSaveError] = useState("");
  const [startingMode, setStartingMode] = useState<PracticeMode | null>(null);
  const homeRefreshSequence = useRef(0);

  async function refreshHomeData() {
    const requestSequence = ++homeRefreshSequence.current;
    const hasCachedData = dashboardDataCache !== null;
    const pendingRequest = loadDashboardData();
    setLoading(!hasCachedData);
    setRefreshing(hasCachedData);
    try {
      const data = await pendingRequest;
      if (requestSequence === homeRefreshSequence.current) {
        setToday(data.today);
        setAppSettings(data.appSettings);
        setHomeError("");
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "首页数据加载失败";
      if (requestSequence === homeRefreshSequence.current) {
        setHomeError(hasCachedData ? `${message}，当前显示上次数据` : message);
      }
    } finally {
      if (dashboardDataRequest === pendingRequest) dashboardDataRequest = null;
      if (requestSequence === homeRefreshSequence.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }

  useEffect(() => {
    // AnimatePresence can restore this same instance before its exit finishes.
    // Every return to the page needs a fresh summary, including saved course tasks.
    if (!present || embeddedLookup) return;
    void refreshHomeData();
  }, [present]);

  async function startPractice(mode: PracticeMode) {
    if (!setView) return;
    setStartingMode(mode);
    try {
      const path = mode === "mixed" ? "/practice/today" : `/practice/today?skill=${mode}`;
      const data = await request<Today>(path);
      if (!data.tasks.length && mode === "mixed" && data.course_tasks?.pending_card_count) {
        setView({ name: "coursePractice" });
        return;
      }
      await loadPracticePage();
      setView({ name: "practice", tasks: data.tasks });
    } catch (error) {
      setHomeError(error instanceof Error ? error.message : "今日练习加载失败");
    } finally {
      setStartingMode(null);
    }
  }

  const modes: Array<{ key: PracticeMode; label: string; caption: string }> = [
    { key: "reading", label: "阅读", caption: "读懂词义" },
    { key: "listening", label: "听力", caption: "听音辨义" },
    { key: "spelling", label: "拼写", caption: "中译英" },
    { key: "speaking", label: "口语", caption: "开口表达" },
    { key: "usage", label: "使用", caption: "用词造句" },
    { key: "mixed", label: "混合", caption: "综合练习" }
  ];
  const visibleModes = modes.filter((mode) => mode.key === "mixed" || !appSettings || appSettings.practice.mixed_skills.includes(mode.key));

  function countForMode(mode: PracticeMode) {
    if (mode === "mixed") return (today?.review_count ?? 0) + (today?.course_tasks?.pending_card_count ?? 0);
    return today?.skill_counts?.[mode] ?? 0;
  }

  async function lookupWord() {
    const text = lookupText.trim();
    if (!text || lookupLoading) return;
    setLookupLoading(true);
    setLookupError("");
    setLookupSaveError("");
    setLookupResult(null);
    setLookupCardItem(null);
    try {
      const [result, { createWordCardPreview }] = await Promise.all([request<LookupResult>("/lookup", {
        method: "POST",
        timeoutMs: 60_000,
        body: JSON.stringify({ text })
      }), loadWordCard()]);
      setLookupResult(result);
      try {
        const item = result.item?.id
          ? await request<Item>(`/items/${result.item.id}`)
          : createWordCardPreview(result.lookup);
        setLookupCardItem(item);
      } catch {
        setLookupCardItem(result.item || createWordCardPreview(result.lookup));
      }
    } catch (error) {
      setLookupError(error instanceof Error ? error.message : "查询失败，请稍后重试");
    } finally {
      setLookupLoading(false);
    }
  }

  const startedEmbeddedLookup = useRef(false);
  useEffect(() => {
    if (!embeddedLookup || startedEmbeddedLookup.current) return;
    startedEmbeddedLookup.current = true;
    window.parent.postMessage("vocab-word-card:ready", "*");
    void lookupWord();
  }, [embeddedLookup]);

  async function addLookupItem() {
    if (!lookupResult || lookupResult.exists || lookupSaving) return;
    const preview = lookupCardItem;
    const lookup = lookupResult;
    setLookupSaving(true);
    setLookupSaveError("");
    try {
      const item = await request<Item>("/items", {
        method: "POST",
        body: JSON.stringify({
          text: lookup.lookup.text,
          item_type: lookup.lookup.item_type,
          meaning_zh: lookup.lookup.meaning_zh,
          phonetic: lookup.lookup.phonetic || null,
          phonetic_parts: lookup.lookup.phonetic_parts || null,
          example_sentence: lookup.lookup.example_sentence || null,
          example_translation: lookup.lookup.example_translation || null,
          priority: "core",
          note: "由首页查词添加"
        })
      });
      setLookupResult(current => current === lookup ? { ...current, exists: true, item } : current);
      setLookupCardItem(current => current === preview ? item : current);
      if (!embeddedLookup) await refreshHomeData();
    } catch (error) {
      setLookupSaveError(error instanceof Error ? error.message : "保存失败，请重试");
    } finally {
      setLookupSaving(false);
    }
  }

  const pendingCourses = today?.course_tasks?.pending_card_count ?? 0;
  const dueCount = (today?.review_count ?? 0) + pendingCourses;
  const hasDailyTasks = dueCount > 0;
  const skillCounts = [...visibleModes.filter((mode) => mode.key !== "mixed").map((mode) => countForMode(mode.key)),
    ...(today?.course_tasks?.total_card_count ? [today.course_tasks.total_card_count] : [])];
  const planProgress = today?.plan_progress?.today_prompts;
  const completedPrompts = (planProgress?.completed ?? 0) + (today?.course_tasks?.completed_card_count ?? 0);
  const totalPrompts = (planProgress?.total ?? 0) + (today?.course_tasks?.total_card_count ?? 0);
  const todayTitle = loading ? "正在整理今日任务" : homeError && !today ? "今日任务暂不可用"
    : dueCount ? `还有 ${dueCount} 道练习提示` : totalPrompts ? "今日任务已完成" : "还没有安排今日任务";
  const hasTodayData = today !== null && !loading;
  const homeUnavailable = Boolean(homeError && !today);
  const homeActionsDisabled = loading || refreshing || Boolean(homeError) || startingMode !== null;
  const todayActionDisabled = loading || refreshing || startingMode !== null || (Boolean(homeError) && dueCount > 0);

  function closeWordCard() {
    setLookupCardItem(null);
    if (embeddedLookup) window.parent.postMessage("vocab-word-card:close", "*");
  }

  const wordCard = lookupCardItem && <Suspense fallback={null}><LazyWordCardModal
    item={lookupCardItem}
    setView={setView}
    context={embeddedLookup?.meaning ? { meaning: embeddedLookup.meaning } : undefined}
    onClose={closeWordCard}
    onItemChange={(nextItem) => {
      setLookupCardItem(nextItem);
      setLookupResult((current) => current ? { ...current, exists: Boolean(nextItem.id), item: nextItem.id ? nextItem : current.item } : current);
    }}
    onOpenDetails={lookupCardItem.id && setView ? () => setView({ name: "detail", id: lookupCardItem.id }) : undefined}
    onPlayVideoContext={setView ? (videoContext) => setView({ name: "videos", clipId: videoContext.video_id, startAt: videoContext.start_seconds }) : undefined}
    closeLabel="关闭单词卡"
    footer={!lookupCardItem.id ? <div className="grid grid-cols-2 gap-3">
      <UiButton onClick={() => void addLookupItem()} disabled={!lookupResult || lookupSaving}>{lookupSaving ? "正在保存…" : "加入学习"}</UiButton>
      <UiButton variant="outline" onClick={closeWordCard}>关闭单词卡</UiButton>
      {lookupSaveError && <p className="col-span-2 text-sm font-bold text-red-700" role="alert">{lookupSaveError}</p>}
    </div> : undefined}
  /></Suspense>;

  if (embeddedLookup) {
    return wordCard || <div className="studio-loading" role={lookupError ? "alert" : "status"}>
      <p>{lookupError || "正在打开单词卡…"}</p>
      {lookupError && <UiButton onClick={() => void lookupWord()}>重试</UiButton>}
    </div>;
  }
  if (!setView) return null;

  return (
    <section className="studio-home studio-enter-sequence learning-continuity">
      <StudyHero onPlan={() => setView({ name: "learning" })} />

      <div className="studio-home-grid">
        <motion.section layoutId="learning-session-paper" transition={{ type: "spring", ...motionTokens.spring.surface }} className="studio-today-panel" aria-label="今日学习" aria-busy={loading || refreshing}>
          <div className="studio-today-overline"><span><span className="studio-live-dot" /> 今日学习</span><span>YOUR DAILY SESSION</span></div>
          <div className="studio-today-main">
            <div className="studio-today-copy">
              <h2 id="studio-today-title" aria-label={todayTitle}>{!loading && !homeUnavailable && dueCount ? <span className="studio-due-number"><AnimatedNumber value={dueCount} /></span> : todayTitle}</h2>
              <div className="studio-today-actions">
                <button type="button" className="studio-primary-action" disabled={todayActionDisabled}
                  onClick={() => hasDailyTasks ? void startPractice("mixed") : setView({ name: "learning" })}>
                  <BookOpenCheck size={19} aria-hidden="true" />
                  {startingMode === "mixed" ? "正在准备练习…" : hasDailyTasks ? "开始今日练习" : "安排学习计划"}
                  <ArrowRight size={18} aria-hidden="true" />
                </button>
              </div>
              {homeError && <div className="studio-home-error" role="alert">
                <span>{homeError}</span>
                <button type="button" disabled={loading || refreshing} onClick={() => void refreshHomeData()}>重试</button>
              </div>}
            </div>

          </div>
          <div className="studio-today-completion">
            <div><span>今日练习提示</span><strong>{hasTodayData ? completedPrompts : "—"}<small> / {hasTodayData ? totalPrompts : "—"}</small></strong></div>
            <ProgressMeter label="今日练习提示完成进度" value={completedPrompts} max={totalPrompts} scaleSegments={skillCounts} indeterminate={loading || refreshing} compact />
          </div>
          <div className="studio-today-metrics">
            <div><span>今日新学</span><strong>{hasTodayData ? <AnimatedNumber value={today?.new_item_count ?? 0} /> : "—"}<small>单元</small></strong></div>
            <div><span>今日复习</span><strong>{hasTodayData ? <AnimatedNumber value={today?.review_item_count ?? 0} /> : "—"}<small>单元</small></strong></div>
            <div><span>逾期复习</span><strong>{hasTodayData ? <AnimatedNumber value={today?.overdue_review_count ?? 0} /> : "—"}<small>单元</small></strong></div>
          </div>
        </motion.section>

        <section className="studio-lookup-panel" aria-labelledby="studio-lookup-title">
          <span className="studio-lookup-letter" aria-hidden="true">Aa<span>↗</span></span>
          <div className="studio-lookup-icon"><Search size={23} aria-hidden="true" /></div>
          <h2 id="studio-lookup-title">查词</h2>
          <form className="studio-lookup-form" onSubmit={(event) => { event.preventDefault(); void lookupWord(); }}>
            <label htmlFor="studio-lookup-input" className="sr-only">输入单词或短语</label>
            <input id="studio-lookup-input" value={lookupText} placeholder="例如 approach"
              autoCapitalize="none" autoCorrect="off" spellCheck={false}
              onChange={(event) => setLookupText(event.target.value)} />
            <button type="submit" aria-label="查询单词或短语" disabled={!lookupText.trim() || lookupLoading}>
              {lookupLoading ? "…" : <ArrowRight size={20} aria-hidden="true" />}
            </button>
          </form>
          {lookupError && <span className="studio-lookup-error" role="alert">{lookupError}</span>}
          <span className="studio-lookup-hint">支持短语和句型</span>
        </section>
      </div>

      <section className="studio-modes" aria-labelledby="studio-modes-title">
        <div className="studio-section-heading"><div><h2 id="studio-modes-title">按技能练一练</h2></div></div>
        <div className="studio-modes-grid">
          {visibleModes.map((mode) => {
            const count = countForMode(mode.key);
            return <button type="button" key={mode.key} className={`studio-mode-card${mode.key === "mixed" ? " studio-mode-card--mixed" : ""}`}
              aria-label={`${mode.label}练习，${count} 道练习提示`} title={`${mode.label} · ${mode.caption}`} aria-busy={startingMode === mode.key}
              onClick={() => void startPractice(mode.key)} disabled={homeActionsDisabled || count === 0}>
              <PracticeModeGraphic mode={mode.key} />
              <span className="studio-mode-count" aria-hidden="true">{startingMode === mode.key ? "…" : count}</span>
              <span className="studio-mode-meta" aria-hidden="true">
                <strong>{mode.label}</strong>
                <small>{mode.caption}</small>
              </span>
            </button>;
          })}
          <button type="button" className="studio-mode-card studio-mode-card--course"
            aria-label={`课程练习，${pendingCourses} 张知识卡`} title="课程 · 分段记忆与选择题"
            disabled={homeActionsDisabled} onClick={() => setView({ name: "coursePractice" })}>
            <PracticeModeGraphic mode="course" />
            <span className="studio-mode-count" aria-hidden="true">{pendingCourses}</span>
            <span className="studio-mode-meta" aria-hidden="true">
              <strong className="studio-course-mode-label">课程</strong>
              <small>分段知识卡</small>
            </span>
          </button>
        </div>
      </section>

      <section className="studio-explore-panel">
        <div className="studio-explore-mark"><Layers3 size={25} aria-hidden="true" /></div>
        <div><h2>在句子里理解词意</h2></div>
        <button type="button" onClick={() => setView({ name: "semanticDemo" })}>进入训练 <ArrowRight size={18} aria-hidden="true" /></button>
      </section>
      {wordCard}
    </section>
  );
}
