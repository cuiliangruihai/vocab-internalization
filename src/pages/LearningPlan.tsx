import { useEffect, useMemo, useState } from "react";
import { Check, Play, Save } from "lucide-react";
import { NeoButton, NeoCard, NeoLabel, NeoSelect, NeoTextarea } from "../components/neo";
import { request } from "../api/client";
import type { Item, LearningGoal, LearningPlan, LearningSettings, Today, View } from "../types";

type BookOption = { id: string; name: string };
type QueueResponse = { queued_count: number; items: Item[] };
type DraftOverride = { item_type?: string; goal?: LearningGoal };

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
  const [books, setBooks] = useState<BookOption[]>([]);
  const [queue, setQueue] = useState<QueueResponse>({ queued_count: 0, items: [] });
  const [plan, setPlan] = useState<LearningPlan | null>(null);
  const [selectedNewIds, setSelectedNewIds] = useState<string[]>([]);
  const [dailyNewLimit, setDailyNewLimit] = useState("10");
  const [dailyReviewLimit, setDailyReviewLimit] = useState("20");
  const [selectedBookId, setSelectedBookId] = useState("");
  const [draftText, setDraftText] = useState("");
  const [batchGoal, setBatchGoal] = useState<LearningGoal>("core");
  const [batchItemType, setBatchItemType] = useState("word");
  const [rowOverrides, setRowOverrides] = useState<Record<string, DraftOverride>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const terms = useMemo(
    () => draftText.split(/[\n,，;；]+/).map((term) => term.trim()).filter(Boolean),
    [draftText],
  );

  async function refresh() {
    const [settingsData, bookData] = await Promise.all([
      request<LearningSettings>("/learning/settings"),
      request<{ word_books: BookOption[] }>("/wordbook/catalog"),
    ]);
    const storedBookId = window.localStorage.getItem("selected-word-book");
    const preferredBookId = storedBookId === "__none__" ? "" : storedBookId;
    const nextBookId = settingsData.selected_book_id || preferredBookId || (storedBookId === "__none__" ? "" : bookData.word_books[0]?.id || "");
    const nextSettings = (settingsData.selected_book_id || "") === nextBookId
      ? settingsData
      : await request<LearningSettings>("/learning/settings", {
          method: "PUT",
          body: JSON.stringify({ selected_book_id: nextBookId || null }),
        });
    if (nextBookId) window.localStorage.setItem("selected-word-book", nextBookId);
    const nextPlan = await request<LearningPlan>("/learning/plan");
    const nextQueue = await request<QueueResponse>("/learning/queue");
    setSettings(nextSettings);
    setBooks(bookData.word_books);
    setPlan(nextPlan);
    setQueue(nextQueue);
    setSelectedNewIds(nextPlan.new_items.map((item) => item.id));
    setDailyNewLimit(String(nextSettings.daily_new_limit));
    setDailyReviewLimit(String(nextSettings.daily_review_limit));
    setSelectedBookId(nextSettings.selected_book_id || "");
  }

  useEffect(() => {
    refresh()
      .catch((error) => flash(error instanceof Error ? error.message : "学习计划加载失败"))
      .finally(() => setLoading(false));
  }, []);

  async function saveSettings() {
    if (saving) return;
    setSaving(true);
    try {
      const updated = await request<LearningSettings>("/learning/settings", {
        method: "PUT",
        body: JSON.stringify({
          daily_new_limit: Number(dailyNewLimit),
          daily_review_limit: Number(dailyReviewLimit),
          selected_book_id: selectedBookId || null,
        }),
      });
      setSettings(updated);
      window.localStorage.setItem("selected-word-book", selectedBookId || "__none__");
      await refresh();
      flash("每日学习上限已保存");
    } catch (error) {
      flash(error instanceof Error ? error.message : "保存失败");
    } finally {
      setSaving(false);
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
      const cap = Number(dailyNewLimit);
      if (current.length >= cap) {
        flash(`今日新学计划最多选择 ${cap} 条`);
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
      setSelectedNewIds(nextPlan.new_items.map((item) => item.id));
      setQueue(await request<QueueResponse>("/learning/queue"));
      flash("今日新学计划已更新");
    } catch (error) {
      flash(error instanceof Error ? error.message : "计划保存失败");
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

  return (
    <main className="studio-learning-page mx-auto max-w-7xl px-4 py-8">
      <div className="mb-6 flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
        <div>
          <NeoLabel className="mb-1 block text-neo-accent">学习管理</NeoLabel>
          <h1 className="text-3xl font-black">学习队列与今日计划</h1>
          <p className="mt-2 font-bold text-neo-black/60">先收集，系统按你设置的数量安排当天的新学和复习。</p>
        </div>
        <NeoButton onClick={() => void startToday()} disabled={loading || saving}>
          <Play size={18} />开始今日练习
        </NeoButton>
      </div>

      {loading ? <NeoCard className="p-6">加载学习计划中…</NeoCard> : (
        <>
          <section className="studio-learning-metrics mb-6 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
            {[
              ["等待队列", progress?.queued_items ?? queue.queued_count],
              ["已开始学习", progress?.started_items ?? 0],
              ["完全掌握", progress?.mastered_items ?? 0],
              ["今日条目", `${progress?.today_items.completed ?? 0} / ${progress?.today_items.total ?? 0}`],
              ["今日练习提示", `${progress?.today_prompts.completed ?? 0} / ${progress?.today_prompts.total ?? 0}`],
              ["逾期复习", progress?.overdue_review_count ?? 0],
            ].map(([label, value]) => (
              <NeoCard key={String(label)} className="studio-learning-metric p-4" hover={false} color="secondary">
                <p className="text-xs font-black uppercase tracking-widest text-neo-black/60">{label}</p>
                <p className="mt-2 text-2xl font-black">{value}</p>
              </NeoCard>
            ))}
          </section>

          <section className="studio-learning-plan mb-6 grid gap-6 lg:grid-cols-2">
            <NeoCard className="p-5" hover={false}>
              <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
                <div>
                  <NeoLabel className="mb-1 block text-neo-accent">今日新学</NeoLabel>
                  <h2 className="text-xl font-black">调整推荐条目</h2>
                  <p className="mt-1 text-sm font-bold text-neo-black/60">最多选择 {settings?.daily_new_limit ?? dailyNewLimit} 条；待补释义的条目需补全后才能练习。</p>
                </div>
                <NeoButton variant="outline" onClick={() => void savePlan()} disabled={saving}>
                  <Save size={18} />保存计划
                </NeoButton>
              </div>
              <div className="max-h-[420px] space-y-2 overflow-y-auto">
                {planCandidates.map((item) => {
                  const selected = selectedNewIds.includes(item.id);
                  return (
                    <label key={item.id} className={`flex cursor-pointer items-start gap-3 border-2 p-3 ${selected ? "border-neo-black bg-neo-secondary" : "border-neo-black/15 bg-white"}`}>
                      <input
                        type="checkbox"
                        checked={selected}
                        disabled={Boolean(item.needs_definition) || (!selected && selectedNewIds.length >= Number(dailyNewLimit))}
                        onChange={() => toggleNewItem(item.id)}
                        className="mt-1 h-4 w-4 accent-neo-accent"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block font-black">{item.text}</span>
                        <span className="block text-sm font-bold text-neo-black/60">{item.meaning_zh || "待补充释义"}</span>
                      </span>
                      <span className="shrink-0 text-right text-xs font-black text-neo-black/50">
                        {item.started_at ? "已开始" : item.source_type === "wordbook" ? "单词书" : "已收集"}
                        {item.needs_definition && <span className="block text-amber-700">待补释义</span>}
                      </span>
                    </label>
                  );
                })}
                {!planCandidates.length && <p className="py-6 text-center font-bold text-neo-black/50">没有可安排的新学条目</p>}
              </div>
            </NeoCard>

            <div className="space-y-6">
              <NeoCard className="p-5" hover={false}>
                <NeoLabel className="mb-1 block text-neo-accent">今日计划</NeoLabel>
                <h2 className="text-xl font-black">已安排</h2>
                <div className="mt-4 grid gap-4 sm:grid-cols-2">
                  <div>
                    <h3 className="mb-2 font-black">新学 · {plan?.new_items.length ?? 0}</h3>
                    {plan?.new_items.map((item) => <p key={item.id} className="border-b border-neo-black/10 py-2 text-sm font-bold">{item.text}</p>)}
                    {!plan?.new_items.length && <p className="text-sm font-bold text-neo-black/50">暂无新学条目</p>}
                  </div>
                  <div>
                    <h3 className="mb-2 font-black">复习 · {plan?.review_items.length ?? 0}</h3>
                    {plan?.review_items.map((item) => <p key={item.id} className="border-b border-neo-black/10 py-2 text-sm font-bold">{item.text}</p>)}
                    {!plan?.review_items.length && <p className="text-sm font-bold text-neo-black/50">暂无到期复习</p>}
                  </div>
                </div>
                {(plan?.overdue_review_count ?? 0) > 0 && <p className="mt-4 border-l-4 border-amber-600 bg-amber-50 p-3 text-sm font-black text-amber-900">另有 {plan?.overdue_review_count} 条复习超过今日上限，仍保留为逾期。</p>}
              </NeoCard>

              <NeoCard className="p-5" hover={false} color="muted">
                <NeoLabel className="mb-1 block text-neo-accent">等待队列</NeoLabel>
                <h2 className="text-xl font-black">还有 {queue.queued_count} 条未安排</h2>
                <div className="mt-3 max-h-56 space-y-2 overflow-y-auto">
                  {queue.items.map((item) => (
                    <div key={item.id} className="flex items-center justify-between gap-3 border-b border-neo-black/10 py-2">
                      <span className="min-w-0 truncate font-black">{item.text}</span>
                      <span className="shrink-0 text-xs font-bold text-neo-black/55">{item.needs_definition ? "待补释义" : item.priority === "recognize" ? "识别目标" : "核心掌握"}</span>
                    </div>
                  ))}
                  {!queue.items.length && <p className="py-3 text-sm font-bold text-neo-black/50">等待队列为空</p>}
                </div>
              </NeoCard>
            </div>
          </section>

          <section className="studio-learning-capture mb-6 grid gap-6 lg:grid-cols-[minmax(0,1.4fr)_minmax(300px,0.8fr)]">
            <NeoCard className="p-5" hover={false}>
              <div className="mb-4">
                <NeoLabel className="mb-1 block text-neo-accent">批量输入</NeoLabel>
                <h2 className="text-xl font-black">把想学的条目放进队列</h2>
                <p className="mt-1 text-sm font-bold text-neo-black/60">每行一条，可输入单词、短语、搭配或句型。缺少中文释义时系统会尝试补全。</p>
              </div>
              <NeoTextarea
                value={draftText}
                onChange={(event) => setDraftText(event.target.value)}
                placeholder={"例如：\ncarry out\nbe responsible for\nWhat matters is that..."}
                aria-label="批量输入学习条目"
                className="min-h-36"
              />
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <label className="flex flex-col gap-1 text-sm font-black">
                  默认类型
                  <NeoSelect value={batchItemType} onChange={(event) => setBatchItemType(event.target.value)}>
                    {Object.entries(itemTypes).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                  </NeoSelect>
                </label>
                <label className="flex flex-col gap-1 text-sm font-black">
                  默认目标
                  <NeoSelect value={batchGoal} onChange={(event) => setBatchGoal(event.target.value as LearningGoal)}>
                    <option value="core">核心掌握</option>
                    <option value="recognize">识别目标</option>
                  </NeoSelect>
                </label>
              </div>
              {terms.length > 0 && <div className="mt-4 max-h-64 space-y-2 overflow-y-auto">
                {terms.map((term, index) => {
                  const override = rowOverrides[term.toLowerCase()];
                  return (
                    <div key={`${index}-${term}`} className="grid grid-cols-[minmax(0,1fr)_minmax(110px,0.55fr)_minmax(120px,0.7fr)] items-center gap-2 border-2 border-neo-black/15 p-2">
                      <span className="truncate font-black" title={term}>{term}</span>
                      <select
                        aria-label={`${term} 的类型`}
                        value={override?.item_type || batchItemType}
                        onChange={(event) => setRowOverrides((current) => ({ ...current, [term.toLowerCase()]: { ...current[term.toLowerCase()], item_type: event.target.value } }))}
                        className="min-w-0 border-2 border-neo-black bg-white px-2 py-2 text-xs font-bold"
                      >
                        {Object.entries(itemTypes).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                      </select>
                      <select
                        aria-label={`${term} 的学习目标`}
                        value={override?.goal || batchGoal}
                        onChange={(event) => setRowOverrides((current) => ({ ...current, [term.toLowerCase()]: { ...current[term.toLowerCase()], goal: event.target.value as LearningGoal } }))}
                        className="min-w-0 border-2 border-neo-black bg-white px-2 py-2 text-xs font-bold"
                      >
                        <option value="core">核心掌握</option>
                        <option value="recognize">识别目标</option>
                      </select>
                    </div>
                  );
                })}
              </div>}
              <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
                <span className="text-xs font-black text-neo-black/50">{terms.length} 条待输入</span>
                <NeoButton onClick={() => void addBatch()} disabled={!terms.length || saving}>
                  <Check size={18} />加入等待队列
                </NeoButton>
              </div>
            </NeoCard>

            <NeoCard className="p-5" hover={false} color="secondary">
              <NeoLabel className="mb-1 block text-neo-accent">每日学习负荷</NeoLabel>
              <h2 className="text-xl font-black">设置每天的数量上限</h2>
              <p className="mt-1 text-sm font-bold text-neo-black/60">新学和复习分别计数，适用于所有输入来源。系统不会自动修改你的设置。</p>
              <div className="mt-4 space-y-3">
                <label className="flex flex-col gap-1 text-sm font-black">
                  每日新学条目
                  <input type="number" min={0} max={200} value={dailyNewLimit} onChange={(event) => setDailyNewLimit(event.target.value)} className="border-4 border-neo-black bg-white px-3 py-2 text-lg font-black" />
                </label>
                <label className="flex flex-col gap-1 text-sm font-black">
                  每日复习条目
                  <input type="number" min={0} max={500} value={dailyReviewLimit} onChange={(event) => setDailyReviewLimit(event.target.value)} className="border-4 border-neo-black bg-white px-3 py-2 text-lg font-black" />
                </label>
                <label className="flex flex-col gap-1 text-sm font-black">
                  推荐单词书
                  <NeoSelect value={selectedBookId} onChange={(event) => setSelectedBookId(event.target.value)}>
                    <option value="">暂不推荐单词书</option>
                    {books.map((book) => <option key={book.id} value={book.id}>{book.name}</option>)}
                  </NeoSelect>
                </label>
                <NeoButton onClick={() => void saveSettings()} disabled={saving} className="w-full">
                  <Save size={18} />保存设置
                </NeoButton>
              </div>
            </NeoCard>
          </section>
        </>
      )}
    </main>
  );
}
