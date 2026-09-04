import { lazy, useEffect, useState } from "react";
import { Layers3, Search } from "lucide-react";
import { NeoButton, NeoCard, NeoInput, NeoLabel } from "../components/neo";
import { WordCardModal, createWordCardPreview } from "../components/WordCardModal";
import { request } from "../api/client";
import type { AppSettings, Item, LookupResult, PracticeMode, Today, View } from "../types";



export const loadPracticePage = () => import("./Practice").then(({ Practice: component }) => ({ default: component }));

export function Dashboard({ setView }: { setView: (view: View) => void }) {
  const [today, setToday] = useState<Today | null>(null);
  const [appSettings, setAppSettings] = useState<AppSettings | null>(null);
  const [lookupText, setLookupText] = useState("");
  const [lookupResult, setLookupResult] = useState<LookupResult | null>(null);
  const [lookupCardItem, setLookupCardItem] = useState<Item | null>(null);
  const [loading, setLoading] = useState(true);
  const [homeError, setHomeError] = useState("");
  const [lookupLoading, setLookupLoading] = useState(false);
  const [startingMode, setStartingMode] = useState<PracticeMode | null>(null);

  async function refreshHomeData() {
    try {
      const [todayData, settingsData] = await Promise.all([
        request<Today>("/practice/today?include_tasks=false"),
        request<AppSettings>("/settings")
      ]);
      setToday(todayData);
      setAppSettings(settingsData);
      setHomeError("");
    } catch (error) {
      setHomeError(error instanceof Error ? error.message : "首页数据加载失败");
    }
  }

  useEffect(() => {
    refreshHomeData()
      .finally(() => setLoading(false));
  }, []);

  async function startPractice(mode: PracticeMode) {
    setStartingMode(mode);
    const practicePage = loadPracticePage();
    try {
      const path = mode === "mixed" ? "/practice/today" : `/practice/today?skill=${mode}`;
      const data = await request<Today>(path);
      await practicePage;
      setView({ name: "practice", tasks: data.tasks });
    } finally {
      setStartingMode(null);
    }
  }

  const modes: Array<{ key: PracticeMode; label: string; caption: string }> = [
    { key: "reading", label: "阅读", caption: "英文识别中文" },
    { key: "listening", label: "听力", caption: "听音识别意思" },
    { key: "spelling", label: "拼写", caption: "中文写英文" },
    { key: "speaking", label: "口语", caption: "中文说英文" },
    { key: "usage", label: "使用", caption: "造句自评" },
    { key: "mixed", label: "混合", caption: "已选一起练" }
  ];
  const visibleModes = modes.filter((mode) => mode.key === "mixed" || !appSettings || appSettings.practice.mixed_skills.includes(mode.key));

  function countForMode(mode: PracticeMode) {
    if (mode === "mixed") return today?.review_count ?? 0;
    return today?.skill_counts?.[mode] ?? 0;
  }

  async function lookupWord() {
    const text = lookupText.trim();
    if (!text || lookupLoading) return;
    setLookupLoading(true);
    setLookupResult(null);
    setLookupCardItem(null);
    try {
      const result = await request<LookupResult>("/lookup", {
        method: "POST",
        timeoutMs: 60_000,
        body: JSON.stringify({ text })
      });
      setLookupResult(result);
      try {
        const item = result.item?.id
          ? await request<Item>(`/items/${result.item.id}`)
          : createWordCardPreview(result.lookup);
        setLookupCardItem(item);
      } catch {
        setLookupCardItem(result.item || createWordCardPreview(result.lookup));
      }
    } finally {
      setLookupLoading(false);
    }
  }

  async function addLookupItem() {
    if (!lookupResult || lookupResult.exists) return;
    const item = await request<Item>("/items", {
      method: "POST",
      body: JSON.stringify({
        text: lookupResult.lookup.text,
        item_type: lookupResult.lookup.item_type,
        meaning_zh: lookupResult.lookup.meaning_zh,
        phonetic: lookupResult.lookup.phonetic || null,
        phonetic_parts: lookupResult.lookup.phonetic_parts || null,
        example_sentence: lookupResult.lookup.example_sentence || null,
        example_translation: lookupResult.lookup.example_translation || null,
        priority: "core",
        note: "由首页查词添加"
      })
    });
    setLookupResult((current) => current ? { ...current, exists: true, item } : current);
    setLookupCardItem(item);
  }

  return (
    <section className="mx-auto flex min-h-[calc(100vh-80px)] max-w-3xl flex-col justify-center gap-6 px-4 py-8">
      {/* Lookup Card */}
      <NeoCard className="p-6">
        <div className="mb-4">
          <NeoLabel className="mb-1 block text-neo-accent">查词</NeoLabel>
          <h1 className="text-2xl font-black uppercase tracking-tight">输入单词或短语</h1>
        </div>
        <div className="flex gap-3">
          <NeoInput
            value={lookupText}
            placeholder="例如：approach / maintain motivation"
            onChange={(event) => setLookupText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") lookupWord();
            }}
          />
          <NeoButton onClick={lookupWord} disabled={!lookupText.trim() || lookupLoading} className="shrink-0">
            <Search size={18} />
            {lookupLoading ? "查询中" : "查询"}
          </NeoButton>
        </div>
      </NeoCard>

      {/* Semantic Training MVP */}
      <NeoCard className="p-6" color="muted">
        <div className="flex flex-col gap-5 md:flex-row md:items-center md:justify-between">
          <div>
            <NeoLabel className="mb-1 block text-neo-accent">新学习方式 · MVP</NeoLabel>
            <h2 className="text-2xl font-black uppercase tracking-tight">语意训练</h2>
            <p className="mt-2 max-w-xl font-bold text-neo-black/70">
              先确认句子里的语意块，再连续 Flash，最后用整句选择题检验理解。
            </p>
          </div>
          <NeoButton onClick={() => setView({ name: "semanticDemo" })} size="lg" className="shrink-0">
            <Layers3 size={19} />
            开始语意训练
          </NeoButton>
        </div>
      </NeoCard>

      {/* Today Card */}
      <NeoCard className="p-6 text-center" color="secondary">
        <NeoLabel className="mb-2 block">今日待复习</NeoLabel>
        <strong className="block text-7xl font-black leading-none">{loading ? "..." : homeError ? "—" : today?.review_count ?? 0}</strong>
        {homeError && <p className="mt-3 font-bold text-neo-accent">数据暂时不可用，请稍后刷新</p>}
        <div className="mt-6 grid grid-cols-2 gap-3">
          {visibleModes.map((mode) => {
            const count = countForMode(mode.key);
            const isMixed = mode.key === "mixed";
            return (
              <button
                key={mode.key}
                onClick={() => startPractice(mode.key)}
                disabled={loading || count === 0 || startingMode !== null}
                className={`relative flex min-h-[92px] flex-col items-start border-4 border-neo-black p-4 text-left shadow-neo-sm transition-all active:translate-x-1 active:translate-y-1 active:shadow-none disabled:opacity-50 ${
                  isMixed ? "bg-neo-accent text-white" : "bg-white text-neo-black hover:bg-neo-muted"
                }`}
              >
                <span className="text-lg font-black uppercase tracking-wide">{mode.label}</span>
                <small className="text-sm font-bold opacity-80">{mode.caption}</small>
                <b className={`absolute right-3 top-3 flex h-7 min-w-[34px] items-center justify-center border-2 border-neo-black px-2 text-sm font-black ${
                  isMixed ? "bg-white text-neo-accent" : "bg-neo-secondary text-neo-black"
                }`}>
                  {startingMode === mode.key ? "..." : count}
                </b>
              </button>
            );
          })}
        </div>
      </NeoCard>
      {lookupCardItem && <WordCardModal
        item={lookupCardItem}
        onClose={() => setLookupCardItem(null)}
        onItemChange={(nextItem) => {
          setLookupCardItem(nextItem);
          setLookupResult((current) => current ? { ...current, exists: Boolean(nextItem.id), item: nextItem.id ? nextItem : current.item } : current);
        }}
        onOpenDetails={lookupCardItem.id ? () => setView({ name: "detail", id: lookupCardItem.id }) : undefined}
        closeLabel="关闭单词卡"
        footer={!lookupCardItem.id ? <div className="grid grid-cols-2 gap-3">
          <NeoButton onClick={() => void addLookupItem()} disabled={!lookupResult}>加入学习</NeoButton>
          <NeoButton variant="outline" onClick={() => setLookupCardItem(null)}>关闭单词卡</NeoButton>
        </div> : undefined}
      />}
    </section>
  );
}
