import { ProgressMeter } from "../components/progress/ProgressMeter";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronUp,
  Headphones,
  Layers3,
  ListOrdered,
  Mic,
  Play,
  Save,
  SlidersHorizontal,
} from "lucide-react";
import {
  UiButton,
  UiCard,
  UiLabel,
  UiSelect,
  UiTextarea,
} from "../components/primitives";
import { LearningDialog, LearningTabs } from "../components/LearningWorkbench";
import "./learning-workbench.css";
import { request } from "../api/client";
import { useTodayCourseTasks } from "../components/CourseTasks";
import type {
  Item,
  LearningGoal,
  LearningPlan,
  LearningSet,
  LearningSetEntry,
  LearningSettings,
  Today,
  View,
} from "../types";

type QueueResponse = {
  queued_count: number;
  items: LearningPlan["waiting_items"];
};
type DraftOverride = { item_type?: string; goal?: LearningGoal };
const entryPageSize = 40;
const skillLabels: Record<string, string> = {
  reading: "阅读",
  listening: "听力",
  spelling: "拼写",
  speaking: "口语",
  usage: "使用",
};

const itemTypes: Record<string, string> = {
  word: "单词",
  phrase: "短语",
  collocation: "搭配",
  sentence_pattern: "句型",
};

export function LearningPlanPage({
  setView,
  flash,
}: {
  setView: (view: View) => void;
  flash: (message: string) => void;
}) {
  const [settings, setSettings] = useState<LearningSettings | null>(null);
  const courseTasks = useTodayCourseTasks();
  const [learningSets, setLearningSets] = useState<LearningSet[]>([]);
  const [queue, setQueue] = useState<QueueResponse>({
    queued_count: 0,
    items: [],
  });
  const [plan, setPlan] = useState<LearningPlan | null>(null);
  const [selectedNewIds, setSelectedNewIds] = useState<string[]>([]);
  const [dailyNewLimit, setDailyNewLimit] = useState("10");
  const [dailyReviewLimit, setDailyReviewLimit] = useState("200");
  const [selectedSetIds, setSelectedSetIds] = useState<string[]>([]);
  const [expandedSetId, setExpandedSetId] = useState<string | null>(null);
  const [entriesBySet, setEntriesBySet] = useState<
    Record<string, LearningSetEntry[]>
  >({});
  const [entryTotalsBySet, setEntryTotalsBySet] = useState<
    Record<string, number>
  >({});
  const entryLoadSequence = useRef<Record<string, number>>({});
  const [entryPageBySet, setEntryPageBySet] = useState<Record<string, number>>(
    {},
  );
  const [loadingEntriesSetId, setLoadingEntriesSetId] = useState<string | null>(
    null,
  );
  const [sortingEntriesSetId, setSortingEntriesSetId] = useState<string | null>(
    null,
  );
  const [draftText, setDraftText] = useState("");
  const [batchGoal, setBatchGoal] = useState<LearningGoal>("core");
  const [batchItemType, setBatchItemType] = useState("word");
  const [rowOverrides, setRowOverrides] = useState<
    Record<string, DraftOverride>
  >({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [panel, setPanel] = useState<
    "new" | "settings" | "batch" | "queue" | null
  >(null);
  const [panelError, setPanelError] = useState("");
  const panelGeneration = useRef(0);
  const [loadError, setLoadError] = useState("");
  const [planTab, setPlanTab] = useState<"new" | "review">("new");
  const [planPage, setPlanPage] = useState(0);
  const initialLoadStarted = useRef(false);

  const terms = useMemo(
    () =>
      draftText
        .split(/[\n,，;；]+/)
        .map((term) => term.trim())
        .filter(Boolean),
    [draftText],
  );

  async function refresh() {
    const [nextPlan, setData] = await Promise.all([
      request<LearningPlan>("/learning/plan"),
      request<{ learning_sets: LearningSet[] }>("/learning/sets"),
    ]);
    const settingsData = nextPlan.settings;
    setSettings(settingsData);
    setLearningSets(setData.learning_sets);
    setPlan(nextPlan);
    setQueue({
      queued_count: nextPlan.waiting_items.length,
      items: nextPlan.waiting_items,
    });
    setSelectedNewIds(
      nextPlan.new_items
        .filter((item) => !item.is_extra)
        .map((item) => item.id),
    );
    setDailyNewLimit(String(settingsData.daily_new_limit));
    setDailyReviewLimit(String(settingsData.daily_review_limit));
    setSelectedSetIds(settingsData.selected_learning_set_ids || []);
  }

  useEffect(() => {
    if (initialLoadStarted.current) return;
    initialLoadStarted.current = true;
    void loadPlan();
  }, []);

  async function loadPlan() {
    setLoading(true);
    setLoadError("");
    try {
      await refresh();
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : "学习计划加载失败");
    } finally {
      setLoading(false);
    }
  }

  function openPanel(next: "new" | "settings" | "batch" | "queue") {
    panelGeneration.current += 1;
    setPanelError("");
    if (next === "new")
      setSelectedNewIds(
        plan?.new_items
          .filter((item) => !item.is_extra)
          .map((item) => item.id) ?? [],
      );
    if (next === "settings" && settings) {
      setDailyNewLimit(String(settings.daily_new_limit));
      setDailyReviewLimit(String(settings.daily_review_limit));
      setSelectedSetIds(settings.selected_learning_set_ids || []);
    }
    setPanel(next);
  }

  async function saveSettings() {
    if (saving) return;
    const newLimit = Number(dailyNewLimit);
    const reviewLimit = Number(dailyReviewLimit);
    if (
      !Number.isInteger(newLimit) ||
      newLimit < 0 ||
      newLimit > 200 ||
      !Number.isInteger(reviewLimit) ||
      reviewLimit < 0 ||
      reviewLimit > 500
    ) {
      setPanelError("每日新学数量应为 0 到 200，复习数量应为 0 到 500");
      return;
    }
    setSaving(true);
    setPanelError("");
    try {
      const updated = await request<LearningSettings>("/learning/settings", {
        method: "PUT",
        body: JSON.stringify({
          daily_new_limit: newLimit,
          daily_review_limit: reviewLimit,
          selected_learning_set_ids: selectedSetIds,
        }),
      });
      setSettings(updated);
      await refresh();
      setPanel(null);
      flash("每日数量和学习集选择已保存");
    } catch (error) {
      setPanelError(error instanceof Error ? error.message : "保存失败");
    } finally {
      setSaving(false);
    }
  }

  function toggleLearningSet(setId: string) {
    setSelectedSetIds((current) =>
      current.includes(setId)
        ? current.filter((id) => id !== setId)
        : [...current, setId],
    );
  }

  function moveLearningSet(setId: string, offset: -1 | 1) {
    setSelectedSetIds((current) => {
      const index = current.indexOf(setId);
      const nextIndex = index + offset;
      if (index < 0 || nextIndex < 0 || nextIndex >= current.length)
        return current;
      const next = [...current];
      [next[index], next[nextIndex]] = [next[nextIndex], next[index]];
      return next;
    });
  }

  async function loadSetEntries(
    setId: string,
    page: number,
    generation = panelGeneration.current,
  ) {
    const sequence = (entryLoadSequence.current[setId] || 0) + 1;
    entryLoadSequence.current[setId] = sequence;
    setLoadingEntriesSetId(setId);
    try {
      const result = await request<{
        entries: LearningSetEntry[];
        total: number;
      }>(
        `/learning/sets/${encodeURIComponent(setId)}/entries?limit=${entryPageSize}&offset=${page * entryPageSize}`,
      );
      if (entryLoadSequence.current[setId] !== sequence) return;
      setEntriesBySet((current) => ({ ...current, [setId]: result.entries }));
      setEntryTotalsBySet((current) => ({ ...current, [setId]: result.total }));
      setEntryPageBySet((current) => ({ ...current, [setId]: page }));
    } catch (error) {
      if (
        generation === panelGeneration.current &&
        entryLoadSequence.current[setId] === sequence
      ) {
        setPanelError(
          error instanceof Error ? error.message : "学习集条目加载失败",
        );
      }
    } finally {
      if (entryLoadSequence.current[setId] === sequence)
        setLoadingEntriesSetId(null);
    }
  }

  async function toggleSetEntries(setId: string) {
    if (expandedSetId === setId) {
      setExpandedSetId(null);
      return;
    }
    setExpandedSetId(setId);
    await loadSetEntries(setId, entryPageBySet[setId] || 0);
  }

  async function moveSetEntry(
    setId: string,
    localIndex: number,
    offset: -1 | 1,
  ) {
    if (sortingEntriesSetId || loadingEntriesSetId) return;
    const entry = entriesBySet[setId]?.[localIndex];
    if (!entry) return;
    const generation = panelGeneration.current;
    setSortingEntriesSetId(setId);
    try {
      await request(
        `/learning/sets/${encodeURIComponent(setId)}/entries/move`,
        {
          method: "PATCH",
          body: JSON.stringify({
            text: entry.text,
            direction: offset,
            expected_position: entry.position,
          }),
        },
      );
    } catch (error) {
      if (generation === panelGeneration.current) {
        setPanelError(
          error instanceof Error ? error.message : "条目顺序保存失败",
        );
      }
    } finally {
      await loadSetEntries(setId, entryPageBySet[setId] || 0, generation);
      setSortingEntriesSetId(null);
    }
  }

  async function addBatch() {
    if (!terms.length || saving) return;
    setSaving(true);
    setPanelError("");
    try {
      const items = terms.map((text) => {
        const override = rowOverrides[text.toLowerCase()];
        return {
          text,
          item_type: override?.item_type || batchItemType,
          ...(override?.goal ? { goal: override.goal } : {}),
        };
      });
      const result = await request<{
        created_count: number;
        reused_count: number;
        needs_definition_count: number;
      }>("/learning/batch", {
        method: "POST",
        timeoutMs: Math.max(70_000, items.length * 70_000),
        body: JSON.stringify({ goal: batchGoal, source: "manual", items }),
      });
      setDraftText("");
      setRowOverrides({});
      await refresh();
      setPanel(null);
      flash(
        `新增 ${result.created_count} 条，复用 ${result.reused_count} 条${result.needs_definition_count ? `，${result.needs_definition_count} 条待补释义` : ""}`,
      );
    } catch (error) {
      setPanelError(error instanceof Error ? error.message : "批量输入失败");
    } finally {
      setSaving(false);
    }
  }

  function toggleNewItem(itemId: string) {
    setSelectedNewIds((current) => {
      if (current.includes(itemId))
        return current.filter((id) => id !== itemId);
      const cap = Math.max(dailyNewUnitLimit, plan?.new_item_count ?? 0);
      if (selectedNewUnitCount >= cap) {
        setPanelError("今日新学计划最多安排 " + cap + " 个能力单元");
        return current;
      }
      return [...current, itemId];
    });
  }

  async function savePlan() {
    if (saving) return;
    setSaving(true);
    setPanelError("");
    try {
      const nextPlan = await request<LearningPlan>("/learning/plan", {
        method: "PUT",
        body: JSON.stringify({ new_item_ids: selectedNewIds }),
      });
      setPlan(nextPlan);
      setSelectedNewIds(
        nextPlan.new_items
          .filter((item) => !item.is_extra)
          .map((item) => item.id),
      );
      setQueue(await request<QueueResponse>("/learning/queue"));
      setPanel(null);
      setPlanPage(0);
      flash("今日新学计划已更新");
    } catch (error) {
      setPanelError(error instanceof Error ? error.message : "计划保存失败");
    } finally {
      setSaving(false);
    }
  }

  async function addUnscheduledDueReviews() {
    if (saving) return;
    setSaving(true);
    setPanelError("");
    try {
      const result = await request<{
        added_review_count: number;
        plan: LearningPlan;
      }>("/learning/plan/add-unscheduled-reviews", {
        method: "POST",
      });
      setPlan(result.plan);
      setSelectedNewIds(
        result.plan.new_items
          .filter((item) => !item.is_extra)
          .map((item) => item.id),
      );
      setQueue(await request<QueueResponse>("/learning/queue"));
      flash(
        result.added_review_count
          ? `已把 ${result.added_review_count} 项待安排复习加入今天`
          : "没有尚未安排的到期复习",
      );
    } catch (error) {
      flash(error instanceof Error ? error.message : "添加复习失败");
    } finally {
      setSaving(false);
    }
  }

  async function startToday() {
    if (saving || loading) return;
    setSaving(true);
    setPanelError("");
    try {
      const today = await request<Today>("/practice/today");
      if (!today.tasks.length) {
        if (today.course_tasks?.pending_card_count) {
          setView({ name: "coursePractice" });
          return;
        }
        flash("今日计划里没有可练习的条目");
        return;
      }
      setView({ name: "practice", tasks: today.tasks });
    } catch (error) {
      flash(error instanceof Error ? error.message : "今日练习加载失败");
    } finally {
      setSaving(false);
    }
  }

  const progress = plan?.progress;
  const planCandidates = plan?.new_candidates || [];
  const dailyNewUnitLimit = settings?.daily_new_limit ?? 10;
  const selectedNewUnitCount = useMemo(() => {
    const cap = Math.max(dailyNewUnitLimit, plan?.new_item_count ?? 0);
    let remaining = cap;
    let count = 0;
    for (const id of selectedNewIds) {
      const candidate = planCandidates.find((item) => item.id === id);
      const available = candidate?.new_skills?.length ?? 1;
      const selected = Math.min(available, remaining);
      count += selected;
      remaining -= selected;
    }
    return count;
  }, [dailyNewUnitLimit, plan?.new_item_count, planCandidates, selectedNewIds]);
  const todayItems = progress?.today_items ?? { completed: 0, total: 0 };
  const todayPrompts = progress?.today_prompts ?? { completed: 0, total: 0 };
  const pendingCourses = courseTasks.data?.pending_card_count ?? 0;
  const itemProgress = todayItems.total
    ? Math.min(100, Math.round((todayItems.completed / todayItems.total) * 100))
    : 0;

  const plannedItems =
    planTab === "new" ? (plan?.new_items ?? []) : (plan?.review_items ?? []);
  const pageSize = 12;
  const pageCount = Math.max(1, Math.ceil(plannedItems.length / pageSize));
  const currentPage = Math.min(planPage, pageCount - 1);
  const visibleItems = plannedItems.slice(
    currentPage * pageSize,
    (currentPage + 1) * pageSize,
  );
  const selectedSets = (settings?.selected_learning_set_ids ?? [])
    .map((id) => learningSets.find((set) => set.id === id))
    .filter((set): set is LearningSet => Boolean(set));
  const panelTitle =
    panel === "new"
      ? "调整今日新学"
      : panel === "settings"
        ? "每日安排"
        : panel === "batch"
          ? "批量添加"
          : "未安排的学习项";

  return (
    <section className="lp-page studio-learning-page studio-enter-sequence">
      <header className="lp-page-heading">
        <div>
          <p className="lp-eyebrow">
            TODAY'S PLAN <span>01</span>
          </p>
          <h1>今天的学习</h1>
        </div>
        <button
          type="button"
          className="lp-text-button"
          disabled={loading || Boolean(loadError)}
          onClick={() => openPanel("settings")}
        >
          <SlidersHorizontal size={15} aria-hidden="true" />
          每日设置
        </button>
      </header>
      {loading ? (
        <p className="lp-empty" role="status">
          加载学习计划中…
        </p>
      ) : loadError ? (
        <div className="lp-load-error" role="alert">
          <p>{loadError}</p>
          <button
            type="button"
            className="lp-button"
            onClick={() => void loadPlan()}
          >
            重试
          </button>
        </div>
      ) : (
        <>
          {courseTasks.error && <div className="course-task-error" role="alert"><span>{courseTasks.error}</span><button type="button" disabled={courseTasks.loading} onClick={() => void courseTasks.refresh()}>重试</button></div>}
          <section
            className="lp-plan-hero studio-learning-overview"
            aria-label="今日学习进度"
          >
            <div className="lp-plan-total">
              <span className="lp-kicker">今天已安排</span>
              <div className="lp-big-number">
                {todayItems.total}
                <span>个能力单元</span>
              </div>
              <p className="lp-plan-breakdown">
                <span>
                  <i aria-hidden="true" />
                  新学 <b>{plan?.new_item_count ?? 0}</b>
                </span>
                <span>
                  <i aria-hidden="true" />
                  复习 <b>{plan?.review_item_count ?? 0}</b>
                </span>
              </p>
            </div>
            <div className="lp-plan-action">
              <p>
                {pendingCourses
                  ? `还有 ${pendingCourses} 张课程知识卡待练习。`
                  : todayItems.total && todayItems.completed >= todayItems.total
                  ? "今天的计划已完成。"
                  : todayItems.total
                    ? "准备好就开始。"
                    : "今天还没有学习安排。"}
              </p>
              <button
                type="button"
                className="lp-button lp-button--primary"
                disabled={
                  saving ||
                  ((!todayItems.total || todayItems.completed >= todayItems.total) && !pendingCourses)
                }
                onClick={() => void startToday()}
              >
                <Play size={16} aria-hidden="true" />
                {saving
                  ? "加载中…"
                  : todayItems.completed
                    ? "继续练习"
                    : "开始练习"}
                <ArrowRight size={18} aria-hidden="true" />
              </button>
            </div>
            <div className="lp-today-progress">
              <div>
                <span>今日完成</span>
                <strong>
                  {todayItems.total ? itemProgress : "—"}
                  <small>{todayItems.total ? "%" : ""}</small>
                </strong>
                <span>
                  {todayItems.completed} / {todayItems.total} 个能力单元
                </span>
              </div>
              <ProgressMeter
                label="今日能力单元完成度"
                value={todayItems.completed}
                max={todayItems.total}
                compact
              />
              <details className="lp-step-detail">
                <summary>
                  练习步骤 {todayPrompts.completed} / {todayPrompts.total}
                  <ChevronDown size={12} aria-hidden="true" />
                </summary>
                <p>
                  能力单元按“学习项 ×
                  能力”计数。一个能力单元可以包含多个练习步骤，步骤完成度单独统计。
                </p>
                <ProgressMeter
                  label="练习提示完成度"
                  value={todayPrompts.completed}
                  max={todayPrompts.total}
                  compact
                />
              </details>
            </div>
          </section>
          {(plan?.overdue_review_count ?? 0) > 0 && (
            <div className="lp-overdue" role="note">
              <p>
                还有 {plan?.overdue_review_count} 个到期复习能力单元未安排。
              </p>
              <button
                type="button"
                className="lp-button"
                disabled={saving}
                onClick={() => void addUnscheduledDueReviews()}
              >
                把未安排复习加入今天
                <ArrowRight size={14} aria-hidden="true" />
              </button>
            </div>
          )}
          <div className="lp-plan-layout">
            <section
              className="lp-today-list"
              aria-labelledby="learning-plan-title"
            >
              <div className="lp-section-heading">
                <h2 id="learning-plan-title">今日计划</h2>
                <button
                  type="button"
                  className="lp-text-button"
                  onClick={() => openPanel("new")}
                >
                  调整新学
                  <ArrowUpRight size={15} aria-hidden="true" />
                </button>
              </div>
              <LearningTabs
                id="learning-plan-type"
                label="今日计划类型"
                value={planTab}
                onChange={(tab) => {
                  setPlanTab(tab);
                  setPlanPage(0);
                }}
                tabs={[
                  {
                    value: "new",
                    label: (
                      <>
                        新学<span>{plan?.new_item_count ?? 0}</span>
                      </>
                    ),
                  },
                  {
                    value: "review",
                    label: (
                      <>
                        复习<span>{plan?.review_item_count ?? 0}</span>
                      </>
                    ),
                  },
                ]}
              />
              <div
                id="learning-plan-type-panel"
                role="tabpanel"
                aria-labelledby={`learning-plan-type-${planTab}`}
              >
                <div className="lp-list-caption">
                  <span>
                    {plannedItems.length} 个学习项 ·{" "}
                    {planTab === "new"
                      ? (plan?.new_item_count ?? 0)
                      : (plan?.review_item_count ?? 0)}{" "}
                    个能力单元
                  </span>
                  <span>练习能力</span>
                </div>
                <div
                  className="studio-learning-plan-list"
                  role="region"
                  tabIndex={0}
                  aria-label={
                    planTab === "new" ? "今日新学列表" : "今日复习列表"
                  }
                >
                  {visibleItems.map((item, index) => (
                    <p key={item.id} className="lp-word-row">
                      <span className="lp-row-index">
                        {String(currentPage * pageSize + index + 1).padStart(
                          2,
                          "0",
                        )}
                      </span>
                      <span className="lp-word">
                        <strong>{item.text}</strong>
                        <span>{item.meaning_zh || "暂无释义"}</span>
                        {Boolean(item.is_extra) && (
                          <small className="lp-extra">
                            {planTab === "new" ? "额外安排" : "逾期补入"}
                          </small>
                        )}
                      </span>
                      <span className="lp-skill-tags">
                        {item.planned_skills?.map((skill) => (
                          <span key={skill}>
                            {skill === "listening" ? (
                              <Headphones size={12} aria-hidden="true" />
                            ) : skill === "speaking" ? (
                              <Mic size={12} aria-hidden="true" />
                            ) : null}
                            {skillLabels[skill] || skill}
                            {item.extra_skills?.includes(skill) &&
                            !item.is_extra
                              ? "（补入）"
                              : ""}
                          </span>
                        ))}
                      </span>
                    </p>
                  ))}
                  {!plannedItems.length && (
                    <p className="lp-empty">
                      {planTab === "new"
                        ? "暂无新学条目，可以调整新学或每日安排。"
                        : "暂无到期复习。"}
                    </p>
                  )}
                </div>
                {pageCount > 1 && (
                  <nav className="lp-pagination" aria-label="今日计划分页">
                    <button
                      type="button"
                      disabled={currentPage === 0}
                      onClick={() => setPlanPage(currentPage - 1)}
                    >
                      上一页
                    </button>
                    <span>
                      {currentPage + 1} / {pageCount} 页
                    </span>
                    <button
                      type="button"
                      disabled={currentPage + 1 >= pageCount}
                      onClick={() => setPlanPage(currentPage + 1)}
                    >
                      下一页
                    </button>
                  </nav>
                )}
              </div>
              <p className="lp-list-note">
                同一学习项的不同能力分别计数。到期复习从全部学习项中安排。
              </p>
            </section>
            <aside className="lp-plan-aside" aria-label="每日安排摘要">
              <div className="lp-aside-heading">
                <span className="lp-eyebrow">DAILY ROUTINE</span>
                <SlidersHorizontal size={15} aria-hidden="true" />
              </div>
              <h2>每日安排</h2>
              <p>每天的数量，也用于之后的计划。</p>
              <div className="lp-routine-numbers">
                <div>
                  <span>每日新学</span>
                  <strong>
                    {settings?.daily_new_limit ?? 0}
                    <small> 单元</small>
                  </strong>
                </div>
                <div>
                  <span>每日复习</span>
                  <strong>
                    {settings?.daily_review_limit ?? 0}
                    <small> 单元</small>
                  </strong>
                </div>
              </div>
              <div className="lp-source">
                <Layers3 size={17} aria-hidden="true" />
                <div>
                  <span>新学来源</span>
                  <strong>
                    {selectedSets.length
                      ? selectedSets.map((set) => set.name).join("、")
                      : "尚未选择学习集"}
                  </strong>
                </div>
              </div>
              <button
                type="button"
                className="lp-text-button"
                onClick={() => openPanel("settings")}
              >
                调整每日安排
                <ArrowRight size={15} aria-hidden="true" />
              </button>
            </aside>
          </div>
          <section className="lp-plan-library" aria-label="学习项管理">
            <div>
              <span>未安排的新学</span>
              <strong>{queue.queued_count}</strong>
              <button
                type="button"
                className="lp-text-button"
                onClick={() => openPanel("queue")}
              >
                查看条目
                <ArrowUpRight size={14} aria-hidden="true" />
              </button>
            </div>
            <div>
              <span>已开始</span>
              <strong>{progress?.started_items ?? 0}</strong>
            </div>
            <div>
              <span>阅读掌握</span>
              <strong>{progress?.mastered_items ?? 0}</strong>
            </div>
            <button
              type="button"
              className="lp-text-button"
              onClick={() => openPanel("batch")}
            >
              批量添加
              <ArrowUpRight size={14} aria-hidden="true" />
            </button>
          </section>
        </>
      )}
      <LearningDialog
        title={panelTitle}
        open={panel !== null}
        busy={saving}
        onClose={() => {
          if (!saving) setPanel(null);
        }}
      >
        {panelError && (
          <p className="lp-panel-error" role="alert">
            {panelError}
          </p>
        )}
        {panel === "new" && (
          <>
            <p className="lp-dialog-description">
              每个学习项的不同能力分别计数。剩余配额不足时，只安排可容纳的能力。
            </p>
            <div className="lp-editor-count">
              <strong>已选 {selectedNewUnitCount}</strong>
              <span>/ 每日上限 {dailyNewUnitLimit} 个能力单元</span>
            </div>
            <fieldset disabled={saving} className="lp-choice-list">
              {planCandidates.map((item) => {
                const selected = selectedNewIds.includes(item.id);
                return (
                  <label key={item.id}>
                    <input
                      type="checkbox"
                      checked={selected}
                      disabled={
                        Boolean(item.needs_definition) ||
                        (!selected &&
                          (!item.new_skills?.length ||
                            selectedNewUnitCount >=
                              Math.max(
                                dailyNewUnitLimit,
                                plan?.new_item_count ?? 0,
                              )))
                      }
                      onChange={() => toggleNewItem(item.id)}
                    />
                    <span>
                      <strong>{item.text}</strong>
                      <small>{item.meaning_zh || "待补充释义"}</small>
                      <small>
                        新学能力：
                        {item.new_skills
                          ?.map((skill) => skillLabels[skill] || skill)
                          .join("、") || "暂无可安排能力"}
                      </small>
                    </span>
                    <span className="lp-choice-unit">
                      {item.needs_definition
                        ? "待补释义"
                        : item.started_at
                          ? "已开始"
                          : item.source_type === "wordbook"
                            ? "内置词表"
                            : "已收集"}
                    </span>
                  </label>
                );
              })}
              {!planCandidates.length && (
                <p className="lp-empty">没有可安排的新学条目</p>
              )}
            </fieldset>
            <div className="lp-dialog-footer">
              <button
                type="button"
                className="lp-button"
                disabled={saving}
                onClick={() => setPanel(null)}
              >
                取消
              </button>
              <button
                type="button"
                className="lp-button lp-button--primary"
                disabled={saving}
                onClick={() => void savePlan()}
              >
                {saving ? "保存中…" : "保存计划"}
                <Check size={16} aria-hidden="true" />
              </button>
            </div>
          </>
        )}
        {panel === "settings" && (
          <fieldset disabled={saving}>
            <div className="lp-settings-content">
              <p className="mt-1 text-sm font-bold text-ui-black/60">
                新学和复习分别安排。修改会调整今天尚未完成的计划，并用于之后每天。
              </p>
              <div className="mt-4 space-y-3">
                <label className="flex flex-col gap-1 text-sm font-black">
                  每日新学能力单元
                  <input
                    type="number"
                    min={0}
                    max={200}
                    step={1}
                    value={dailyNewLimit}
                    onChange={(event) => setDailyNewLimit(event.target.value)}
                    className="border border-ui-black bg-white px-3 py-2 text-lg font-black"
                  />
                </label>
                <label className="flex flex-col gap-1 text-sm font-black">
                  每日复习能力单元
                  <input
                    type="number"
                    min={0}
                    max={500}
                    step={1}
                    value={dailyReviewLimit}
                    onChange={(event) =>
                      setDailyReviewLimit(event.target.value)
                    }
                    className="border border-ui-black bg-white px-3 py-2 text-lg font-black"
                  />
                </label>
                <label className="flex flex-col gap-1 text-sm font-black">
                  今天学习哪些学习集
                  <span className="text-xs font-bold text-ui-black/55">
                    按所选顺序安排新学；同一单词的不同能力分别占用数量。到期复习从所有学习项中安排。
                  </span>
                </label>
                <div
                  className="max-h-72 space-y-2 overflow-y-auto border border-ui-black/15 bg-white p-2"
                  role="group"
                  aria-label="选择和排序今日学习集"
                >
                  {learningSets.map((set) => {
                    const selectedIndex = selectedSetIds.indexOf(set.id);
                    const selected = selectedIndex >= 0;
                    const expanded = expandedSetId === set.id;
                    const entries = entriesBySet[set.id];
                    const page = entryPageBySet[set.id] || 0;
                    const pageCount = Math.ceil(
                      (entryTotalsBySet[set.id] || 0) / entryPageSize,
                    );
                    return (
                      <div
                        key={set.id}
                        className={`border ${selected ? "border-ui-black bg-ui-secondary" : "border-ui-black/10 bg-white"}`}
                      >
                        <div className="flex items-center gap-2 p-2">
                          <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                            <input
                              type="checkbox"
                              checked={selected}
                              onChange={() => toggleLearningSet(set.id)}
                              className="h-4 w-4 accent-ui-accent"
                            />
                            <span className="min-w-0">
                              <span className="block truncate text-sm font-black">
                                {set.name}
                              </span>
                              <span className="block text-xs font-bold text-ui-black/50">
                                {set.item_count} 项 ·{" "}
                                {set.source_kind === "video"
                                  ? "视频语境"
                                  : set.source_kind === "wordbook"
                                    ? "内置词表"
                                    : "自定义"}
                              </span>
                              {set.source_kind === "video" &&
                                !set.replay_available && (
                                  <span className="block text-xs font-bold text-amber-800">
                                    本地视频已删除，字幕语境保留
                                  </span>
                                )}
                            </span>
                          </label>
                          {selected && (
                            <>
                              <span className="w-5 text-center text-xs font-black text-ui-black/55">
                                {selectedIndex + 1}
                              </span>
                              <button
                                type="button"
                                aria-label={`将${set.name}上移`}
                                title="提高新学优先级"
                                disabled={selectedIndex === 0}
                                onClick={() => moveLearningSet(set.id, -1)}
                                className="rounded border border-ui-black/15 p-1 disabled:opacity-30"
                              >
                                <ArrowUp size={14} />
                              </button>
                              <button
                                type="button"
                                aria-label={`将${set.name}下移`}
                                title="降低新学优先级"
                                disabled={
                                  selectedIndex === selectedSetIds.length - 1
                                }
                                onClick={() => moveLearningSet(set.id, 1)}
                                className="rounded border border-ui-black/15 p-1 disabled:opacity-30"
                              >
                                <ArrowDown size={14} />
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            aria-label={`${expanded ? "收起" : "排序"}${set.name}中的学习项`}
                            aria-expanded={expanded}
                            title="调整集合内的学习项顺序"
                            disabled={loadingEntriesSetId === set.id}
                            onClick={() => void toggleSetEntries(set.id)}
                            className="flex items-center gap-1 rounded border border-ui-black/15 px-2 py-1 text-xs font-bold disabled:opacity-40"
                          >
                            <ListOrdered size={14} />
                            排序
                            {expanded ? (
                              <ChevronUp size={13} />
                            ) : (
                              <ChevronDown size={13} />
                            )}
                          </button>
                        </div>
                        {expanded && (
                          <div className="border-t border-ui-black/10 p-2">
                            {loadingEntriesSetId === set.id && (
                              <p className="py-2 text-xs font-bold text-ui-black/55">
                                加载学习项…
                              </p>
                            )}
                            {entries && (
                              <>
                                <div
                                  className="max-h-56 space-y-1 overflow-y-auto"
                                  role="list"
                                  aria-label={`${set.name}中的学习项顺序`}
                                >
                                  {entries.map((entry, localIndex) => {
                                    const index =
                                      page * entryPageSize + localIndex;
                                    return (
                                      <div
                                        key={`${entry.position}-${entry.text}`}
                                        className="flex items-center gap-2 border border-ui-black/10 bg-white px-2 py-1"
                                      >
                                        <span className="w-8 shrink-0 text-right text-xs font-bold text-ui-black/45">
                                          {index + 1}
                                        </span>
                                        <span
                                          className="min-w-0 flex-1 truncate text-sm font-bold"
                                          title={entry.text}
                                        >
                                          {entry.text}
                                        </span>
                                        <button
                                          type="button"
                                          aria-label={`将${entry.text}上移`}
                                          disabled={
                                            sortingEntriesSetId !== null ||
                                            loadingEntriesSetId !== null ||
                                            index === 0
                                          }
                                          onClick={() =>
                                            void moveSetEntry(
                                              set.id,
                                              localIndex,
                                              -1,
                                            )
                                          }
                                          className="rounded border border-ui-black/15 p-1 disabled:opacity-30"
                                        >
                                          <ArrowUp size={13} />
                                        </button>
                                        <button
                                          type="button"
                                          aria-label={`将${entry.text}下移`}
                                          disabled={
                                            sortingEntriesSetId !== null ||
                                            loadingEntriesSetId !== null ||
                                            index + 1 >=
                                              (entryTotalsBySet[set.id] || 0)
                                          }
                                          onClick={() =>
                                            void moveSetEntry(
                                              set.id,
                                              localIndex,
                                              1,
                                            )
                                          }
                                          className="rounded border border-ui-black/15 p-1 disabled:opacity-30"
                                        >
                                          <ArrowDown size={13} />
                                        </button>
                                      </div>
                                    );
                                  })}
                                  {!entries.length && (
                                    <p className="py-2 text-xs font-bold text-ui-black/50">
                                      这个学习集还没有条目。
                                    </p>
                                  )}
                                </div>
                                {pageCount > 1 && (
                                  <div className="mt-2 flex items-center justify-between text-xs font-bold">
                                    <button
                                      type="button"
                                      disabled={
                                        page === 0 ||
                                        loadingEntriesSetId !== null ||
                                        sortingEntriesSetId !== null
                                      }
                                      onClick={() =>
                                        void loadSetEntries(set.id, page - 1)
                                      }
                                      className="rounded border border-ui-black/15 px-2 py-1 disabled:opacity-30"
                                    >
                                      上一页
                                    </button>
                                    <span>
                                      {page + 1} / {pageCount} 页
                                    </span>
                                    <button
                                      type="button"
                                      disabled={
                                        page + 1 >= pageCount ||
                                        loadingEntriesSetId !== null ||
                                        sortingEntriesSetId !== null
                                      }
                                      onClick={() =>
                                        void loadSetEntries(set.id, page + 1)
                                      }
                                      className="rounded border border-ui-black/15 px-2 py-1 disabled:opacity-30"
                                    >
                                      下一页
                                    </button>
                                  </div>
                                )}
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                  {!learningSets.length && (
                    <p className="p-3 text-sm font-bold text-ui-black/50">
                      还没有可选学习集。
                    </p>
                  )}
                </div>
                <UiButton
                  onClick={() => void saveSettings()}
                  disabled={saving}
                  className="w-full"
                >
                  <Save size={18} />
                  保存设置
                </UiButton>
              </div>
            </div>
          </fieldset>
        )}
        {panel === "batch" && (
          <fieldset disabled={saving}>
            <div className="lp-batch-content">
              <div className="mb-4">
                <UiLabel className="mb-1 block text-ui-accent">
                  批量输入
                </UiLabel>
                <h2 className="text-xl font-black">添加到我的词汇集</h2>
                <p className="mt-1 text-sm font-bold text-ui-black/60">
                  每行一条，可输入单词、短语、搭配或句型。缺少中文释义时系统会尝试补全。
                </p>
              </div>
              <UiTextarea
                value={draftText}
                onChange={(event) => setDraftText(event.target.value)}
                placeholder={
                  "例如：\ncarry out\nbe responsible for\nWhat matters is that..."
                }
                aria-label="批量输入学习条目"
                className="min-h-36"
              />
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <label className="flex flex-col gap-1 text-sm font-black">
                  默认类型
                  <UiSelect
                    value={batchItemType}
                    onChange={(event) => setBatchItemType(event.target.value)}
                  >
                    {Object.entries(itemTypes).map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </UiSelect>
                </label>
                <label className="flex flex-col gap-1 text-sm font-black">
                  默认目标
                  <UiSelect
                    value={batchGoal}
                    onChange={(event) =>
                      setBatchGoal(event.target.value as LearningGoal)
                    }
                  >
                    <option value="core">核心掌握</option>
                    <option value="recognize">识别目标</option>
                  </UiSelect>
                </label>
              </div>
              {terms.length > 0 && (
                <div className="mt-4 max-h-64 space-y-2 overflow-y-auto">
                  {terms.map((term, index) => {
                    const override = rowOverrides[term.toLowerCase()];
                    return (
                      <div
                        key={`${index}-${term}`}
                        className="grid grid-cols-[minmax(0,1fr)_minmax(110px,0.55fr)_minmax(120px,0.7fr)] items-center gap-2 border border-ui-black/15 p-2"
                      >
                        <span className="truncate font-black" title={term}>
                          {term}
                        </span>
                        <select
                          aria-label={`${term} 的类型`}
                          value={override?.item_type || batchItemType}
                          onChange={(event) =>
                            setRowOverrides((current) => ({
                              ...current,
                              [term.toLowerCase()]: {
                                ...current[term.toLowerCase()],
                                item_type: event.target.value,
                              },
                            }))
                          }
                          className="min-w-0 border border-ui-black bg-white px-2 py-2 text-xs font-bold"
                        >
                          {Object.entries(itemTypes).map(([value, label]) => (
                            <option key={value} value={value}>
                              {label}
                            </option>
                          ))}
                        </select>
                        <select
                          aria-label={`${term} 的学习目标`}
                          value={override?.goal || batchGoal}
                          onChange={(event) =>
                            setRowOverrides((current) => ({
                              ...current,
                              [term.toLowerCase()]: {
                                ...current[term.toLowerCase()],
                                goal: event.target.value as LearningGoal,
                              },
                            }))
                          }
                          className="min-w-0 border border-ui-black bg-white px-2 py-2 text-xs font-bold"
                        >
                          <option value="core">核心掌握</option>
                          <option value="recognize">识别目标</option>
                        </select>
                      </div>
                    );
                  })}
                </div>
              )}
              <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
                <span className="text-xs font-black text-ui-black/50">
                  {terms.length} 条待输入
                </span>
                <UiButton
                  onClick={() => void addBatch()}
                  disabled={!terms.length || saving}
                >
                  <Check size={18} />
                  加入我的词汇集
                </UiButton>
              </div>
            </div>
          </fieldset>
        )}
        {panel === "queue" && (
          <>
            <p className="lp-dialog-description">
              所选学习集中尚未开始、也没有排入今天的新学条目。
            </p>
            <div
              className="lp-queue"
              tabIndex={0}
              role="region"
              aria-label="未安排学习项列表"
            >
              {queue.items.map((item) => (
                <div key={item.id}>
                  <strong>{item.text}</strong>
                  <span>
                    {item.needs_definition
                      ? "待补释义"
                      : item.priority === "recognize"
                        ? "识别目标"
                        : "核心掌握"}
                  </span>
                </div>
              ))}
              {!queue.items.length && (
                <p className="lp-empty">没有未安排的新学项</p>
              )}
            </div>
          </>
        )}
      </LearningDialog>
    </section>
  );
}
