import { ProgressMeter } from "../components/progress/ProgressMeter";
import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Check, ChevronDown, ChevronUp, ListOrdered, Play, Save } from "lucide-react";
import { UiButton, UiCard, UiLabel, UiSelect, UiTextarea } from "../components/primitives";
import { request } from "../api/client";
import type { Item, LearningGoal, LearningPlan, LearningSet, LearningSetEntry, LearningSettings, Today, View } from "../types";

type QueueResponse = { queued_count: number; items: LearningPlan["waiting_items"] };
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
  const [learningSets, setLearningSets] = useState<LearningSet[]>([]);
  const [queue, setQueue] = useState<QueueResponse>({ queued_count: 0, items: [] });
  const [plan, setPlan] = useState<LearningPlan | null>(null);
  const [selectedNewIds, setSelectedNewIds] = useState<string[]>([]);
  const [dailyNewLimit, setDailyNewLimit] = useState("10");
  const [dailyReviewLimit, setDailyReviewLimit] = useState("200");
  const [selectedSetIds, setSelectedSetIds] = useState<string[]>([]);
  const [expandedSetId, setExpandedSetId] = useState<string | null>(null);
  const [entriesBySet, setEntriesBySet] = useState<Record<string, LearningSetEntry[]>>({});
  const [entryTotalsBySet, setEntryTotalsBySet] = useState<Record<string, number>>({});
  const entryLoadSequence = useRef<Record<string, number>>({});
  const [entryPageBySet, setEntryPageBySet] = useState<Record<string, number>>({});
  const [loadingEntriesSetId, setLoadingEntriesSetId] = useState<string | null>(null);
  const [sortingEntriesSetId, setSortingEntriesSetId] = useState<string | null>(null);
  const [draftText, setDraftText] = useState("");
  const [batchGoal, setBatchGoal] = useState<LearningGoal>("core");
  const [batchItemType, setBatchItemType] = useState("word");
  const [rowOverrides, setRowOverrides] = useState<Record<string, DraftOverride>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const initialLoadStarted = useRef(false);

  const terms = useMemo(
    () => draftText.split(/[\n,，;；]+/).map((term) => term.trim()).filter(Boolean),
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
    setQueue({ queued_count: nextPlan.waiting_items.length, items: nextPlan.waiting_items });
    setSelectedNewIds(nextPlan.new_items.filter((item) => !item.is_extra).map((item) => item.id));
    setDailyNewLimit(String(settingsData.daily_new_limit));
    setDailyReviewLimit(String(settingsData.daily_review_limit));
    setSelectedSetIds(settingsData.selected_learning_set_ids || []);
  }

  useEffect(() => {
    if (initialLoadStarted.current) return;
    initialLoadStarted.current = true;
    void refresh()
      .catch((error) => flash(error instanceof Error ? error.message : "学习计划加载失败"))
      .finally(() => setLoading(false));
  }, []);

  async function saveSettings() {
    if (saving) return;
    const newLimit = Number(dailyNewLimit);
    const reviewLimit = Number(dailyReviewLimit);
    if (!Number.isInteger(newLimit) || newLimit < 0 || newLimit > 200
      || !Number.isInteger(reviewLimit) || reviewLimit < 0 || reviewLimit > 500) {
      flash("每日新学数量应为 0 到 200，复习数量应为 0 到 500");
      return;
    }
    setSaving(true);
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
      flash("每日数量和学习集选择已保存");
    } catch (error) {
      flash(error instanceof Error ? error.message : "保存失败");
    } finally {
      setSaving(false);
    }
  }

  function toggleLearningSet(setId: string) {
    setSelectedSetIds((current) => current.includes(setId)
      ? current.filter((id) => id !== setId)
      : [...current, setId]);
  }

  function moveLearningSet(setId: string, offset: -1 | 1) {
    setSelectedSetIds((current) => {
      const index = current.indexOf(setId);
      const nextIndex = index + offset;
      if (index < 0 || nextIndex < 0 || nextIndex >= current.length) return current;
      const next = [...current];
      [next[index], next[nextIndex]] = [next[nextIndex], next[index]];
      return next;
    });
  }

  async function loadSetEntries(setId: string, page: number) {
    const sequence = (entryLoadSequence.current[setId] || 0) + 1;
    entryLoadSequence.current[setId] = sequence;
    setLoadingEntriesSetId(setId);
    try {
      const result = await request<{ entries: LearningSetEntry[]; total: number }>(
        `/learning/sets/${encodeURIComponent(setId)}/entries?limit=${entryPageSize}&offset=${page * entryPageSize}`,
      );
      if (entryLoadSequence.current[setId] !== sequence) return;
      setEntriesBySet((current) => ({ ...current, [setId]: result.entries }));
      setEntryTotalsBySet((current) => ({ ...current, [setId]: result.total }));
      setEntryPageBySet((current) => ({ ...current, [setId]: page }));
    } catch (error) {
      flash(error instanceof Error ? error.message : "学习集条目加载失败");
    } finally {
      if (entryLoadSequence.current[setId] === sequence) setLoadingEntriesSetId(null);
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

  async function moveSetEntry(setId: string, localIndex: number, offset: -1 | 1) {
    if (sortingEntriesSetId || loadingEntriesSetId) return;
    const entry = entriesBySet[setId]?.[localIndex];
    if (!entry) return;
    setSortingEntriesSetId(setId);
    try {
      await request(`/learning/sets/${encodeURIComponent(setId)}/entries/move`, {
        method: "PATCH",
        body: JSON.stringify({ text: entry.text, direction: offset, expected_position: entry.position }),
      });
    } catch (error) {
      flash(error instanceof Error ? error.message : "条目顺序保存失败");
    } finally {
      await loadSetEntries(setId, entryPageBySet[setId] || 0);
      setSortingEntriesSetId(null);
    }
  }

  async function addBatch() {
    if (!terms.length || saving) return;
    setSaving(true);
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
        body: JSON.stringify({ goal: batchGoal, source: "manual", items }),
      });
      setDraftText("");
      setRowOverrides({});
      await refresh();
      flash(`新增 ${result.created_count} 条，复用 ${result.reused_count} 条${result.needs_definition_count ? `，${result.needs_definition_count} 条待补释义` : ""}`);
    } catch (error) {
      flash(error instanceof Error ? error.message : "批量输入失败");
    } finally {
      setSaving(false);
    }
  }

  function toggleNewItem(itemId: string) {
    setSelectedNewIds((current) => {
      if (current.includes(itemId)) return current.filter((id) => id !== itemId);
      const cap = Math.max(dailyNewUnitLimit, plan?.new_item_count ?? 0);
      if (selectedNewUnitCount >= cap) {
        flash("今日新学计划最多安排 " + cap + " 个能力单元");
        return current;
      }
      return [...current, itemId];
    });
  }

  async function savePlan() {
    if (saving) return;
    setSaving(true);
    try {
      const nextPlan = await request<LearningPlan>("/learning/plan", {
        method: "PUT",
        body: JSON.stringify({ new_item_ids: selectedNewIds }),
      });
      setPlan(nextPlan);
      setSelectedNewIds(nextPlan.new_items.filter((item) => !item.is_extra).map((item) => item.id));
      setQueue(await request<QueueResponse>("/learning/queue"));
      flash("今日新学计划已更新");
    } catch (error) {
      flash(error instanceof Error ? error.message : "计划保存失败");
    } finally {
      setSaving(false);
    }
  }

  async function addUnscheduledDueReviews() {
    if (saving) return;
    setSaving(true);
    try {
      const result = await request<{ added_review_count: number; plan: LearningPlan }>("/learning/plan/add-unscheduled-reviews", {
        method: "POST",
      });
      setPlan(result.plan);
      setSelectedNewIds(result.plan.new_items.filter((item) => !item.is_extra).map((item) => item.id));
      setQueue(await request<QueueResponse>("/learning/queue"));
      flash(result.added_review_count ? `已把 ${result.added_review_count} 项待安排复习加入今天` : "没有尚未安排的到期复习");
    } catch (error) {
      flash(error instanceof Error ? error.message : "添加复习失败");
    } finally {
      setSaving(false);
    }
  }

  async function startToday() {
    setSaving(true);
    try {
      const today = await request<Today>("/practice/today");
      if (!today.tasks.length) {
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
  const itemProgress = todayItems.total ? Math.min(100, Math.round((todayItems.completed / todayItems.total) * 100)) : 0;
  const promptProgress = todayPrompts.total ? Math.min(100, Math.round((todayPrompts.completed / todayPrompts.total) * 100)) : 0;

  return (
    <main className="studio-learning-page studio-enter-sequence mx-auto max-w-7xl px-4 py-8">
      <div className="studio-learning-heading">
        <div>
          <UiLabel className="mb-1 block text-ui-accent">今日安排</UiLabel>
          <h1 className="text-3xl font-black">安排今天的学习</h1>
          <p>新学与复习都在这份计划里，准备好就开始练习。</p>
        </div>
        <UiButton className="studio-learning-start" onClick={() => void startToday()} disabled={loading || saving}>
          <Play size={17} aria-hidden="true" />开始练习
        </UiButton>
      </div>

      {loading ? <UiCard className="p-6">加载学习计划中…</UiCard> : (
        <>
          <section className="studio-learning-overview mb-5" aria-label="今日学习进度">
            <div className="studio-learning-progress">
              <div className="studio-learning-progress-heading">
                <span>今日能力单元</span>
                <strong><b>{todayItems.completed}</b><small> / {todayItems.total} 项</small></strong>
              </div>
              <ProgressMeter label="今日能力单元完成度" value={todayItems.completed} max={todayItems.total} />
              <div className="studio-learning-progress-foot"><span>{itemProgress}% 完成</span><span>新学与复习</span></div>
            </div>
            <div className="studio-learning-prompts">
              <div className="studio-learning-progress-heading">
                <span>练习提示</span>
                <strong>{todayPrompts.completed}<small> / {todayPrompts.total}</small></strong>
              </div>
              <ProgressMeter label="练习提示完成度" value={todayPrompts.completed} max={todayPrompts.total} variant="segmented" />
              <div className="studio-learning-progress-foot"><span>{promptProgress}% 完成</span><span>按练习步骤统计</span></div>
            </div>
          </section>

          <section className="studio-learning-metrics mb-8" aria-label="学习概况">
            {[
              ["待安排", progress?.queued_items ?? queue.queued_count],
              ["已开始", progress?.started_items ?? 0],
              ["已掌握", progress?.mastered_items ?? 0],
              ["待安排复习", progress?.overdue_review_count ?? 0],
            ].map(([label, value]) => (
              <div key={String(label)} className={label === "待安排复习" && Number(value) > 0 ? "studio-learning-stat is-overdue" : "studio-learning-stat"}>
                <span>{label}</span><strong>{value}</strong>
              </div>
            ))}
          </section>

          <section className="studio-learning-plan mb-6 grid gap-6 lg:grid-cols-2">
            <UiCard className="p-5" hover={false}>
              <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
                <div>
                  <UiLabel className="mb-1 block text-ui-accent">今日新学</UiLabel>
                  <h2 className="text-xl font-black">调整推荐条目</h2>
                  <p className="mt-1 text-sm font-bold text-ui-black/60">已选 {selectedNewUnitCount} 个能力单元；每日上限 {dailyNewUnitLimit} 个。一个单词的不同练习能力分别计数。</p>
                </div>
                <UiButton variant="outline" onClick={() => void savePlan()} disabled={saving}>
                  <Save size={18} />保存计划
                </UiButton>
              </div>
              <div className="max-h-[420px] space-y-2 overflow-y-auto">
                {planCandidates.map((item) => {
                  const selected = selectedNewIds.includes(item.id);
                  return (
                    <label key={item.id} className={`flex cursor-pointer items-start gap-3 border p-3 ${selected ? "border-ui-black bg-ui-secondary" : "border-ui-black/15 bg-white"}`}>
                      <input
                        type="checkbox"
                        checked={selected}
                        disabled={Boolean(item.needs_definition) || (!selected && (!item.new_skills?.length || selectedNewUnitCount >= Math.max(dailyNewUnitLimit, plan?.new_item_count ?? 0)))}
                        onChange={() => toggleNewItem(item.id)}
                        className="mt-1 h-4 w-4 accent-ui-accent"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block font-black">{item.text}</span>
                        <span className="block text-sm font-bold text-ui-black/60">{item.meaning_zh || "待补充释义"}</span>
                        <span className="mt-1 block text-xs font-black text-ui-black/55">新学能力：{item.new_skills?.map((skill) => skillLabels[skill] || skill).join("、") || "暂无可安排能力"}</span>
                      </span>
                      <span className="shrink-0 text-right text-xs font-black text-ui-black/50">
                        {item.started_at ? "已开始" : item.source_type === "wordbook" ? "来自内置词表" : "已收集"}
                        {item.needs_definition && <span className="block text-amber-700">待补释义</span>}
                      </span>
                    </label>
                  );
                })}
                {!planCandidates.length && <p className="py-6 text-center font-bold text-ui-black/50">没有可安排的新学条目</p>}
              </div>
            </UiCard>

            <div className="space-y-6">
              <UiCard className="p-5" hover={false}>
                <UiLabel className="mb-1 block text-ui-accent">今日计划</UiLabel>
                <h2 className="text-xl font-black">已安排</h2>
                <div className="mt-4 grid gap-4 sm:grid-cols-2">
                  <div className="studio-learning-plan-list" tabIndex={0} role="region" aria-label="今日新学列表">
                    <h3 className="mb-2 font-black">新学 · {plan?.new_item_count ?? 0} 个能力单元</h3>
                    {plan?.new_items.map((item) => <p key={item.id} className="border-b border-ui-black/10 py-2 text-sm font-bold">{item.text}<span className="ml-2 text-xs font-bold text-ui-black/55">{item.planned_skills?.map((skill) => skillLabels[skill] || skill).join("、")}</span>{Boolean(item.is_extra) && <span className="ml-2 text-xs font-black text-ui-accent">额外安排</span>}</p>)}
                    {!plan?.new_items.length && <p className="text-sm font-bold text-ui-black/50">暂无新学条目</p>}
                  </div>
                  <div className="studio-learning-plan-list" tabIndex={0} role="region" aria-label="今日复习列表">
                    <h3 className="mb-2 font-black">复习 · {plan?.review_item_count ?? 0} 个能力单元</h3>
                    {plan?.review_items.map((item) => <p key={item.id} className="border-b border-ui-black/10 py-2 text-sm font-bold">{item.text}<span className="ml-2 text-xs font-bold text-ui-black/55">{item.planned_skills?.map((skill) => `${skillLabels[skill] || skill}${item.extra_skills?.includes(skill) && !item.is_extra ? "（补入）" : ""}`).join("、")}</span>{Boolean(item.is_extra) && <span className="ml-2 text-xs font-black text-ui-accent">逾期补入</span>}</p>)}
                    {!plan?.review_items.length && <p className="text-sm font-bold text-ui-black/50">暂无到期复习</p>}
                  </div>
                </div>
                {(plan?.overdue_review_count ?? 0) > 0 && (
                  <div className="studio-warning-callout mt-4 border-l border-amber-600 bg-amber-50 p-3 text-sm font-black text-amber-900">
                    <p>还有 {plan?.overdue_review_count} 个能力单元到期复习尚未安排。</p>
                    <UiButton onClick={() => void addUnscheduledDueReviews()} disabled={saving} className="mt-3">
                      把未安排复习加入今天
                    </UiButton>
                  </div>
                )}
              </UiCard>

              <UiCard className="p-5" hover={false} color="muted">
                <UiLabel className="mb-1 block text-ui-accent">所选学习集</UiLabel>
                <h2 className="text-xl font-black">还有 {queue.queued_count} 条未安排</h2>
                <div className="mt-3 max-h-56 space-y-2 overflow-y-auto" tabIndex={0} role="region" aria-label="未安排学习项列表">
                  {queue.items.map((item) => (
                    <div key={item.id} className="flex items-center justify-between gap-3 border-b border-ui-black/10 py-2">
                      <span className="min-w-0 truncate font-black">{item.text}</span>
                      <span className="shrink-0 text-xs font-bold text-ui-black/55">{item.needs_definition ? "待补释义" : item.priority === "recognize" ? "识别目标" : "核心掌握"}</span>
                    </div>
                  ))}
                  {!queue.items.length && <p className="py-3 text-sm font-bold text-ui-black/50">没有未安排的新学项</p>}
                </div>
              </UiCard>
            </div>
          </section>

          <section className="studio-learning-capture mb-6 grid gap-6 lg:grid-cols-[minmax(0,1.4fr)_minmax(300px,0.8fr)]">
            <UiCard className="p-5" hover={false}>
              <div className="mb-4">
                <UiLabel className="mb-1 block text-ui-accent">批量输入</UiLabel>
                <h2 className="text-xl font-black">添加到我的词汇集</h2>
                <p className="mt-1 text-sm font-bold text-ui-black/60">每行一条，可输入单词、短语、搭配或句型。缺少中文释义时系统会尝试补全。</p>
              </div>
              <UiTextarea
                value={draftText}
                onChange={(event) => setDraftText(event.target.value)}
                placeholder={"例如：\ncarry out\nbe responsible for\nWhat matters is that..."}
                aria-label="批量输入学习条目"
                className="min-h-36"
              />
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <label className="flex flex-col gap-1 text-sm font-black">
                  默认类型
                  <UiSelect value={batchItemType} onChange={(event) => setBatchItemType(event.target.value)}>
                    {Object.entries(itemTypes).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                  </UiSelect>
                </label>
                <label className="flex flex-col gap-1 text-sm font-black">
                  默认目标
                  <UiSelect value={batchGoal} onChange={(event) => setBatchGoal(event.target.value as LearningGoal)}>
                    <option value="core">核心掌握</option>
                    <option value="recognize">识别目标</option>
                  </UiSelect>
                </label>
              </div>
              {terms.length > 0 && <div className="mt-4 max-h-64 space-y-2 overflow-y-auto">
                {terms.map((term, index) => {
                  const override = rowOverrides[term.toLowerCase()];
                  return (
                    <div key={`${index}-${term}`} className="grid grid-cols-[minmax(0,1fr)_minmax(110px,0.55fr)_minmax(120px,0.7fr)] items-center gap-2 border border-ui-black/15 p-2">
                      <span className="truncate font-black" title={term}>{term}</span>
                      <select
                        aria-label={`${term} 的类型`}
                        value={override?.item_type || batchItemType}
                        onChange={(event) => setRowOverrides((current) => ({ ...current, [term.toLowerCase()]: { ...current[term.toLowerCase()], item_type: event.target.value } }))}
                        className="min-w-0 border border-ui-black bg-white px-2 py-2 text-xs font-bold"
                      >
                        {Object.entries(itemTypes).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                      </select>
                      <select
                        aria-label={`${term} 的学习目标`}
                        value={override?.goal || batchGoal}
                        onChange={(event) => setRowOverrides((current) => ({ ...current, [term.toLowerCase()]: { ...current[term.toLowerCase()], goal: event.target.value as LearningGoal } }))}
                        className="min-w-0 border border-ui-black bg-white px-2 py-2 text-xs font-bold"
                      >
                        <option value="core">核心掌握</option>
                        <option value="recognize">识别目标</option>
                      </select>
                    </div>
                  );
                })}
              </div>}
              <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
                <span className="text-xs font-black text-ui-black/50">{terms.length} 条待输入</span>
                <UiButton onClick={() => void addBatch()} disabled={!terms.length || saving}>
                  <Check size={18} />加入我的词汇集
                </UiButton>
              </div>
            </UiCard>

            <UiCard className="p-5" hover={false} color="secondary">
              <UiLabel className="mb-1 block text-ui-accent">每日学习设置</UiLabel>
              <h2 className="text-xl font-black">设置每天学习数量</h2>
              <p className="mt-1 text-sm font-bold text-ui-black/60">新学和复习分别按各自数量安排；候选不足时不凑数。修改后会立即调整今天尚未完成的计划，并用于之后每天。</p>
              <div className="mt-4 space-y-3">
                <label className="flex flex-col gap-1 text-sm font-black">
                  每日新学能力单元
                  <input type="number" min={0} max={200} step={1} value={dailyNewLimit} onChange={(event) => setDailyNewLimit(event.target.value)} className="border border-ui-black bg-white px-3 py-2 text-lg font-black" />
                </label>
                <label className="flex flex-col gap-1 text-sm font-black">
                  每日复习能力单元
                  <input type="number" min={0} max={500} step={1} value={dailyReviewLimit} onChange={(event) => setDailyReviewLimit(event.target.value)} className="border border-ui-black bg-white px-3 py-2 text-lg font-black" />
                </label>
                <label className="flex flex-col gap-1 text-sm font-black">
                  今天学习哪些学习集
                  <span className="text-xs font-bold text-ui-black/55">按所选顺序安排新学；同一单词的不同能力分别占用数量。到期复习从所有学习项中安排。</span>
                </label>
                <div className="max-h-72 space-y-2 overflow-y-auto border border-ui-black/15 bg-white p-2" role="group" aria-label="选择和排序今日学习集">
                  {learningSets.map((set) => {
                    const selectedIndex = selectedSetIds.indexOf(set.id);
                    const selected = selectedIndex >= 0;
                    const expanded = expandedSetId === set.id;
                    const entries = entriesBySet[set.id];
                    const page = entryPageBySet[set.id] || 0;
                    const pageCount = Math.ceil((entryTotalsBySet[set.id] || 0) / entryPageSize);
                    return (
                      <div key={set.id} className={`border ${selected ? "border-ui-black bg-ui-secondary" : "border-ui-black/10 bg-white"}`}>
                        <div className="flex items-center gap-2 p-2">
                          <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                            <input type="checkbox" checked={selected} onChange={() => toggleLearningSet(set.id)} className="h-4 w-4 accent-ui-accent" />
                            <span className="min-w-0">
                              <span className="block truncate text-sm font-black">{set.name}</span>
                              <span className="block text-xs font-bold text-ui-black/50">{set.item_count} 项 · {set.source_kind === "video" ? "视频语境" : set.source_kind === "wordbook" ? "内置词表" : "自定义"}</span>
                              {set.source_kind === "video" && !set.replay_available && <span className="block text-xs font-bold text-amber-800">本地视频已删除，字幕语境保留</span>}
                            </span>
                          </label>
                          {selected && <>
                            <span className="w-5 text-center text-xs font-black text-ui-black/55">{selectedIndex + 1}</span>
                            <button type="button" aria-label={`将${set.name}上移`} title="提高新学优先级" disabled={selectedIndex === 0} onClick={() => moveLearningSet(set.id, -1)} className="rounded border border-ui-black/15 p-1 disabled:opacity-30"><ArrowUp size={14}/></button>
                            <button type="button" aria-label={`将${set.name}下移`} title="降低新学优先级" disabled={selectedIndex === selectedSetIds.length - 1} onClick={() => moveLearningSet(set.id, 1)} className="rounded border border-ui-black/15 p-1 disabled:opacity-30"><ArrowDown size={14}/></button>
                          </>}
                          <button
                            type="button"
                            aria-label={`${expanded ? "收起" : "排序"}${set.name}中的学习项`}
                            aria-expanded={expanded}
                            title="调整集合内的学习项顺序"
                            disabled={loadingEntriesSetId === set.id}
                            onClick={() => void toggleSetEntries(set.id)}
                            className="flex items-center gap-1 rounded border border-ui-black/15 px-2 py-1 text-xs font-bold disabled:opacity-40"
                          >
                            <ListOrdered size={14} />排序{expanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                          </button>
                        </div>
                        {expanded && <div className="border-t border-ui-black/10 p-2">
                          {loadingEntriesSetId === set.id && <p className="py-2 text-xs font-bold text-ui-black/55">加载学习项…</p>}
                          {entries && <>
                            <div className="max-h-56 space-y-1 overflow-y-auto" role="list" aria-label={`${set.name}中的学习项顺序`}>
                              {entries.map((entry, localIndex) => {
                                const index = page * entryPageSize + localIndex;
                                return <div key={`${entry.position}-${entry.text}`} className="flex items-center gap-2 border border-ui-black/10 bg-white px-2 py-1">
                                  <span className="w-8 shrink-0 text-right text-xs font-bold text-ui-black/45">{index + 1}</span>
                                  <span className="min-w-0 flex-1 truncate text-sm font-bold" title={entry.text}>{entry.text}</span>
                                  <button type="button" aria-label={`将${entry.text}上移`} disabled={sortingEntriesSetId !== null || loadingEntriesSetId !== null || index === 0} onClick={() => void moveSetEntry(set.id, localIndex, -1)} className="rounded border border-ui-black/15 p-1 disabled:opacity-30"><ArrowUp size={13}/></button>
                                  <button type="button" aria-label={`将${entry.text}下移`} disabled={sortingEntriesSetId !== null || loadingEntriesSetId !== null || index + 1 >= (entryTotalsBySet[set.id] || 0)} onClick={() => void moveSetEntry(set.id, localIndex, 1)} className="rounded border border-ui-black/15 p-1 disabled:opacity-30"><ArrowDown size={13}/></button>
                                </div>;
                              })}
                              {!entries.length && <p className="py-2 text-xs font-bold text-ui-black/50">这个学习集还没有条目。</p>}
                            </div>
                            {pageCount > 1 && <div className="mt-2 flex items-center justify-between text-xs font-bold">
                              <button type="button" disabled={page === 0 || loadingEntriesSetId !== null || sortingEntriesSetId !== null} onClick={() => void loadSetEntries(set.id, page - 1)} className="rounded border border-ui-black/15 px-2 py-1 disabled:opacity-30">上一页</button>
                              <span>{page + 1} / {pageCount} 页</span>
                              <button type="button" disabled={page + 1 >= pageCount || loadingEntriesSetId !== null || sortingEntriesSetId !== null} onClick={() => void loadSetEntries(set.id, page + 1)} className="rounded border border-ui-black/15 px-2 py-1 disabled:opacity-30">下一页</button>
                            </div>}
                          </>}
                        </div>}
                      </div>
                    );
                  })}
                  {!learningSets.length && <p className="p-3 text-sm font-bold text-ui-black/50">还没有可选学习集。</p>}
                </div>
                <UiButton onClick={() => void saveSettings()} disabled={saving} className="w-full">
                  <Save size={18} />保存设置
                </UiButton>
              </div>
            </UiCard>
          </section>
        </>
      )}
    </main>
  );
}
