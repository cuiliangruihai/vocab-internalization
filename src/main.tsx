import { StrictMode, Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  ArrowLeft,
  ArrowRight,
  BarChart3,
  Bot,
  BookOpenCheck,
  Check,
  ClipboardList,
  PenLine,
  Pause,
  Plus,
  Search,
  Send,
  Settings,
  Trash2,
  GripVertical,
  Layers3,
  BookText,
  FileQuestion,
  X,
  Zap
} from "lucide-react";
import { NeoButton, NeoPage, NeoCard, NeoInput, NeoSelect, NeoTextarea, NeoBadge, NeoLabel } from "./components/neo";
import { WordCardModal, createWordCardPreview } from "./components/WordCardModal";
import { ThemeProvider, useTheme } from "./components/theme";
import { request } from "./api/client";
import { BackButton, Field, Metric, MiniTrend, ScoreBar, SelectField } from "./components/ui";
import { skillLabels, statusLabels, typeLabels } from "./constants";
import { fmtDate } from "./lib/format";
import { parseWordListInput } from "./lib/wordInput";
import { startWebVitals } from "./lib/webVitals";
import type {
  AgentChatResponse,
  AppSettings,
  Item,
  LookupResult,
  PracticeMode,
  PracticeTask,
  SkillName,
  Today,
  UnlockRule,
  View,
  WordBook,
  WordBookEntry,
  WordBookEnrichmentStatus
} from "./types";
import "./styles.css";

const WORD_BOOK_STORAGE_KEY = "selected-word-book";
const DEFAULT_WORD_BOOK_ID = "cet4-6";
const SEMANTIC_ACTIVE_STORAGE_KEY = "semantic-demo-active-v1";

function parseWordBookPhoneticParts(value?: string | null): Item["phonetic_parts"] {
  if (!value) return undefined;
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

const loadPracticePage = () => import("./pages/Practice").then(({ Practice: component }) => ({ default: component }));
const LazyPractice = lazy(loadPracticePage);
const LazyStatsBoard = lazy(() => import("./pages/StatsBoard").then(({ StatsBoard: component }) => ({ default: component })));
const LazyDecksPage = lazy(() => import("./pages/Decks").then(({ DecksPage: component }) => ({ default: component })));
const LazyReadingPage = lazy(() => import("./pages/Reading").then(({ ReadingPage: component }) => ({ default: component })));
const LazyReadingArticlePage = lazy(() => import("./pages/Reading").then(({ ReadingArticlePage: component }) => ({ default: component })));
const LazyExamsPage = lazy(() => import("./pages/Exams").then(({ ExamsPage: component }) => ({ default: component })));
const LazySemanticDemoPage = lazy(() => import("./pages/SemanticDemo").then(({ SemanticDemo: component }) => ({ default: component })));

function storedWordBookId() {
  return window.localStorage.getItem(WORD_BOOK_STORAGE_KEY) || DEFAULT_WORD_BOOK_ID;
}

function RouteLoading() {
  return (
    <section className="page narrow">
      <div className="empty">页面加载中...</div>
    </section>
  );
}

function App() {
  const [view, setViewState] = useState<View>(() => (
    typeof window !== "undefined" && window.localStorage.getItem(SEMANTIC_ACTIVE_STORAGE_KEY) === "true"
      ? { name: "semanticDemo" }
      : { name: "dashboard" }
  ));
  const [toast, setToast] = useState("");

  function setView(nextView: View) {
    setViewState((currentView) => {
      if (typeof window !== "undefined") {
        if (nextView.name === "semanticDemo") {
          window.localStorage.setItem(SEMANTIC_ACTIVE_STORAGE_KEY, "true");
        } else if (currentView.name === "semanticDemo") {
          window.localStorage.removeItem(SEMANTIC_ACTIVE_STORAGE_KEY);
        }
      }
      return nextView;
    });
  }

  function flash(message: string) {
    setToast(message);
    window.setTimeout(() => setToast(""), 2200);
  }

  const navItems = [
    { key: "dashboard", label: "今日任务", icon: ClipboardList },
    { key: "stats", label: "数据看板", icon: BarChart3 },
    { key: "decks", label: "卡组", icon: Layers3 },
    { key: "reading", label: "阅读", icon: BookText },
    { key: "exams", label: "试卷", icon: FileQuestion },
    { key: "agent", label: "助手", icon: Bot },
    { key: "settings", label: "设置", icon: Settings },
  ];

  const isActive = (name: string) =>
    name === "items"
      ? view.name === "items" || view.name === "detail"
      : view.name === name;

  return (
    <NeoPage>
      <header className="sticky top-0 z-50 border-b-4 border-neo-black bg-neo-cream/95 px-4 py-3 backdrop-blur-sm">
        <div className="mx-auto flex max-w-7xl items-center justify-between">
          <button
            onClick={() => setView({ name: "dashboard" })}
            className="flex items-center gap-2 border-4 border-neo-black bg-neo-accent px-3 py-2 font-black uppercase tracking-wide text-white shadow-neo-sm transition-transform active:translate-x-1 active:translate-y-1 active:shadow-none"
          >
            <BookOpenCheck size={20} />
            <span>词汇内化</span>
          </button>
          <nav className="hidden items-center gap-2 md:flex">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = isActive(item.key);
              return (
                <button
                  key={item.key}
                  onClick={() => setView({ name: item.key } as View)}
                  className={`flex items-center gap-1 border-4 px-3 py-2 font-black uppercase tracking-wide shadow-neo-sm transition-all active:translate-x-1 active:translate-y-1 active:shadow-none ${
                    active
                      ? "border-neo-black bg-neo-secondary text-neo-black"
                      : "border-neo-black bg-white text-neo-black hover:bg-neo-muted"
                  }`}
                >
                  <Icon size={18} strokeWidth={2.5} />
                  <span className="hidden lg:inline">{item.label}</span>
                </button>
              );
            })}
            <NeoButton onClick={() => setView({ name: "new" })} size="md">
              <Plus size={18} />
              添加
            </NeoButton>
          </nav>
          <nav className="flex items-center gap-2 overflow-x-auto md:hidden">
            {navItems.map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.key}
                  onClick={() => setView({ name: item.key } as View)}
                  aria-label={item.label}
                  title={item.label}
                  className={`flex h-10 w-10 items-center justify-center border-4 border-neo-black shadow-neo-sm ${
                    isActive(item.key) ? "bg-neo-secondary" : "bg-white" }`}
                >
                  <Icon size={18} strokeWidth={2.5} />
                </button>
              );
            })}
            <NeoButton onClick={() => setView({ name: "new" })} size="sm">
              <Plus size={18} />
            </NeoButton>
          </nav>
        </div>
      </header>

      <Suspense fallback={<RouteLoading />}>
        {view.name === "dashboard" && <Dashboard setView={setView} />}
        {view.name === "agent" && <AgentChat setView={setView} />}
        {view.name === "settings" && <SettingsPage setView={setView} flash={flash} />}
        {view.name === "stats" && <LazyStatsBoard setView={setView} />}
        {view.name === "wordbook" && <WordBookPage bookId={view.bookId} setView={setView} flash={flash} />}
        {view.name === "decks" && <LazyDecksPage setView={setView} flash={flash} />}
        {view.name === "reading" && <LazyReadingPage setView={setView} flash={flash} />}
        {view.name === "readingArticle" && <LazyReadingArticlePage id={view.id} setView={setView} flash={flash} />}
        {view.name === "exams" && <LazyExamsPage setView={setView} flash={flash} />}
        {view.name === "semanticDemo" && <LazySemanticDemoPage setView={setView} />}
        {view.name === "new" && <NewItem setView={setView} flash={flash} />}
        {view.name === "items" && <ItemsList setView={setView} flash={flash} />}
        {view.name === "detail" && <ItemDetail id={view.id} setView={setView} flash={flash} />}
        {view.name === "practice" && <LazyPractice view={view} setView={setView} flash={flash} />}
      </Suspense>
      {toast && (
        <div className="fixed bottom-6 left-1/2 z-50 -translate-x-1/2 border-4 border-neo-black bg-neo-secondary px-6 py-3 font-black uppercase tracking-wide text-neo-black shadow-neo">
          {toast}
        </div>
      )}
    </NeoPage>
  );
}

function Dashboard({ setView }: { setView: (view: View) => void }) {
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

function AgentChat({ setView }: { setView: (view: View) => void }) {
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [wordCardItem, setWordCardItem] = useState<Item | null>(null);
  const [messages, setMessages] = useState<Array<{ role: "user" | "agent"; text: string; items?: Item[]; provider?: string }>>([
    {
      role: "agent",
      text: "告诉我你想学习哪些单词或短语。例如：学习 apple，banana。"
    }
  ]);

  async function openWordCard(item: Item) {
    try {
      setWordCardItem(item.id ? await request<Item>(`/items/${item.id}`) : item);
    } catch {
      setWordCardItem(item);
    }
  }

  async function send() {
    const message = input.trim();
    if (!message || loading) return;
    setInput("");
    setMessages((prev) => [...prev, { role: "user", text: message }]);
    setLoading(true);
    try {
      const response = await request<AgentChatResponse>("/agent/chat", {
        method: "POST",
        timeoutMs: 60_000,
        body: JSON.stringify({ message })
      });
      setMessages((prev) => [
        ...prev,
        {
          role: "agent",
          text: response.reply,
          provider: response.provider,
          items: [...response.created_items, ...response.existing_items]
        }
      ]);
    } catch (error) {
      setMessages((prev) => [
        ...prev,
        { role: "agent", text: error instanceof Error ? error.message : "学习助手暂时不可用" }
      ]);
    } finally {
      setLoading(false);
    }
  }

  return (
    <section className="mx-auto max-w-3xl px-4 py-8">
      <BackButton onClick={() => setView({ name: "dashboard" })} />
      <NeoCard className="p-6">
        <div className="mb-6 flex items-center gap-4 border-b-4 border-neo-black pb-4">
          <div className="flex h-12 w-12 items-center justify-center border-4 border-neo-black bg-neo-secondary shadow-neo-sm">
            <Bot size={24} />
          </div>
          <div>
            <NeoLabel className="mb-1 block text-neo-accent">内置 AI Agent v1</NeoLabel>
            <h1 className="text-2xl font-black uppercase tracking-tight">学习助手</h1>
          </div>
        </div>
        <div className="mb-4 flex h-[360px] flex-col gap-3 overflow-auto border-4 border-neo-black bg-neo-cream p-4">
          {messages.map((message, index) => (
            <div key={`${message.role}-${index}`} className={`max-w-[80%] border-4 border-neo-black p-3 shadow-neo-sm ${message.role === "user" ? "self-end bg-neo-accent text-white" : "self-start bg-white"}`}>
              <p className="font-bold">{message.text}</p>
              {message.items?.length ? (
                <div className="mt-2 flex flex-col gap-2">
                  {message.items.map((item) => (
                    <button key={item.id} type="button" onClick={() => void openWordCard(item)} className="border-4 border-neo-black bg-neo-cream p-2 text-left shadow-neo-sm transition-transform active:translate-x-1 active:translate-y-1 active:shadow-none">
                      <strong className="block">{item.text}</strong>
                      <span className="text-sm text-neo-black/70">{item.meaning_zh}</span>
                    </button>
                  ))}
                </div>
              ) : null}
              {message.provider && <small className="mt-1 block text-xs font-black opacity-70">{agentProviderLabel(message.provider)}</small>}
            </div>
          ))}
        </div>
        <div className="flex gap-2">
          <NeoInput
            value={input}
            placeholder="例如：学习 apple，banana"
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") send();
            }}
          />
          <NeoButton onClick={send} disabled={!input.trim() || loading}>
            <Send size={18} />
            发送
          </NeoButton>
        </div>
      </NeoCard>
      {wordCardItem && <WordCardModal
        item={wordCardItem}
        onClose={() => setWordCardItem(null)}
        onItemChange={setWordCardItem}
        onOpenDetails={wordCardItem.id ? () => setView({ name: "detail", id: wordCardItem.id }) : undefined}
        closeLabel="关闭单词卡"
      />}
    </section>
  );
}

function agentProviderLabel(provider: string) {
  return {
    sensenova: "Sensenova 大模型解析",
    dictionary_parser: "词典文本解析",
    local_fallback: "本地规则兜底解析",
    local: "本地规则解析",
    disabled: "模型解析已关闭",
    not_configured: "模型未配置"
  }[provider] ?? provider;
}

function lookupSourceLabel(source: string) {
  return {
    local: "本地学习项",
    sensenova: "Sensenova 查词",
    local_fallback: "本地兜底",
    disabled: "模型已关闭",
    not_configured: "模型未配置"
  }[source] ?? source;
}




/* ─── Skill Flow Editor (DAG) ─── */
function SkillFlowEditor({ rules, labels, onUpdate, onAdd, onRemove }: {
  rules: UnlockRule[];
  labels: Record<SkillName, string>;
  onUpdate: (id: string, patch: Partial<UnlockRule>) => void;
  onAdd: (from: SkillName, to: SkillName) => void;
  onRemove: (id: string) => void;
}) {
  const allSkills = Object.keys(labels) as SkillName[];
  const targetSkills = new Set(rules.map((r) => r.target_skill));
  const freeSkills = allSkills.filter((s) => !targetSkills.has(s));

  // Layered layout
  const initialLayout = useMemo(() => {
    const layers: SkillName[][] = [freeSkills];
    const placed = new Set(freeSkills);
    let safety = 10;
    while (placed.size < allSkills.length && safety-- > 0) {
      const layer: SkillName[] = [];
      for (const skill of allSkills) {
        if (placed.has(skill)) continue;
        const prereqs = rules.filter((r) => r.target_skill === skill).map((r) => r.from_skill);
        if (prereqs.every((p) => placed.has(p))) layer.push(skill);
      }
      if (!layer.length) { for (const s of allSkills) if (!placed.has(s)) { layer.push(s); break; } }
      layer.forEach((s) => placed.add(s));
      layers.push(layer);
    }
    const pos: Record<string, { x: number; y: number }> = {};
    const W = 640, NH = 52, LG = 92, PT = 34;
    layers.forEach((layer, li) => {
      const tw = layer.length * 188 - 38;
      const sx = (W - tw) / 2;
      layer.forEach((skill, si) => {
        pos[skill] = { x: sx + si * 188 + 62, y: PT + li * (NH + LG) + NH / 2 };
      });
    });
    return pos;
  }, [rules]);

  const [positions, setPositions] = useState(initialLayout);
  const [dragging, setDragging] = useState<string | null>(null);
  const [dragOffset, setDragOffset] = useState({ x: 0, y: 0 });
  const [editingEdge, setEditingEdge] = useState<string | null>(null);
  const [editingValue, setEditingValue] = useState("");
  const [addingFrom, setAddingFrom] = useState<string | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);

  useEffect(() => { setPositions(initialLayout); }, [initialLayout]);

  const NH = 52;
  const allY = Object.values(positions).map((p) => p.y);
  const H = Math.max(240, (allY.length ? Math.max(...allY) : 200) + 44);
  const canvasW = Math.max(520, Math.max(...Object.values(positions).map((p) => p.x)) + 80);

  function svgPt(e: React.MouseEvent | React.TouchEvent) {
    const svg = svgRef.current;
    if (!svg) return { x: 0, y: 0 };
    const r = svg.getBoundingClientRect();
    const cx = "touches" in e ? e.touches[0].clientX : e.clientX;
    const cy = "touches" in e ? e.touches[0].clientY : e.clientY;
    return { x: ((cx - r.left) / r.width) * canvasW, y: ((cy - r.top) / r.height) * H };
  }

  function startDrag(skill: string, e: React.MouseEvent) {
    e.preventDefault(); e.stopPropagation();
    const pt = svgPt(e);
    setDragging(skill);
    setDragOffset({ x: pt.x - positions[skill].x, y: pt.y - positions[skill].y });
    setAddingFrom(null); setEditingEdge(null);
  }

  function onMove(e: React.MouseEvent) {
    if (!dragging) return;
    const pt = svgPt(e);
    setPositions((prev) => ({
      ...prev,
      [dragging]: { x: Math.max(54, Math.min(canvasW - 54, pt.x - dragOffset.x)), y: Math.max(22, Math.min(H - 22, pt.y - dragOffset.y)) },
    }));
  }

  function commitEdit() {
    if (editingEdge) {
      const v = Math.max(0, Math.min(100, parseInt(editingValue) || 60));
      onUpdate(editingEdge, { min_score: v });
    }
    setEditingEdge(null);
  }

  return (
    <div className="skill-flow-editor">
      <div className="flow-editor-head">
        <div>
          <span className="flow-editor-kicker">能力解锁图</span>
          <strong>你的学习路径</strong>
        </div>
        <div className="flow-editor-summary">
          <span><b>{rules.length}</b> 条规则</span>
          <span><b>{freeSkills.length}</b> 个开放维度</span>
        </div>
      </div>
      <div className="flow-editor-help">
        <span className="flow-help-dot" /> 拖动节点调整布局
        <span className="flow-help-dot flow-help-dot-accent" /> 点击条件修改分数
        <span className="flow-help-plus">+</span> 从节点添加解锁关系
      </div>
      <svg ref={svgRef} viewBox={`0 0 ${canvasW} ${H}`} preserveAspectRatio="xMidYMid meet"
        onMouseMove={onMove} onMouseUp={() => setDragging(null)} onMouseLeave={() => setDragging(null)}
        style={{ cursor: dragging ? "grabbing" : "default" }}>
        <defs>
          <marker id="fa" viewBox="0 0 10 6" refX="9" refY="3" markerWidth="8" markerHeight="6" orient="auto-start-reverse">
            <path d="M0,0 L10,3 L0,6 Z" fill="#b0b0b0" />
          </marker>
        </defs>
        {/* Edges */}
        {rules.map((rule) => {
          const from = positions[rule.from_skill], to = positions[rule.target_skill];
          if (!from || !to) return null;
          const fy = from.y + NH / 2, ty = to.y - NH / 2;
          const my = (fy + ty) / 2, mx = (from.x + to.x) / 2;
          const isEditing = editingEdge === rule.id;
          return (
            <g key={rule.id}>
              <path d={`M${from.x},${fy} C${from.x},${my} ${to.x},${my} ${to.x},${ty}`}
                fill="none" stroke="#c0c0c0" strokeWidth="2" markerEnd="url(#fa)" />
              {/* Hit area */}
              <path d={`M${from.x},${fy} C${from.x},${my} ${to.x},${my} ${to.x},${ty}`}
                fill="none" stroke="transparent" strokeWidth="14" style={{ cursor: "pointer" }}
                onClick={(e) => { e.stopPropagation(); setEditingEdge(rule.id); setEditingValue(String(rule.min_score)); setAddingFrom(null); }} />
              {/* Threshold label */}
              {!isEditing && (
                <g onClick={(e) => { e.stopPropagation(); setEditingEdge(rule.id); setEditingValue(String(rule.min_score)); setAddingFrom(null); }}
                  style={{ cursor: "pointer" }}>
                  <rect x={mx - 26} y={my - 14} width="52" height="28" rx="14" fill="#fff" stroke="#b9ddd3" />
                  <text x={mx} y={my + 4} textAnchor="middle" fontSize="12" fill="#126b5f" fontWeight="700">
                    {">"}{rule.min_score}
                  </text>
                </g>
              )}
              {/* Inline edit */}
              {isEditing && (
                <foreignObject x={mx - 30} y={my - 16} width="60" height="32">
                  <input type="number" value={editingValue} min={0} max={100}
                    onChange={(e) => setEditingValue(e.target.value)}
                    onBlur={commitEdit}
                    onKeyDown={(e) => { if (e.key === "Enter") commitEdit(); if (e.key === "Escape") setEditingEdge(null); }}
                    autoFocus
                    style={{ width: "100%", height: "100%", boxSizing: "border-box", textAlign: "center", borderRadius: 14, border: "none", fontSize: 13, fontWeight: 700, outline: "none", background: "#fff", color: "#126b5f", padding: 0, appearance: "textfield", boxShadow: "none" }}
                  />
                </foreignObject>
              )}
              {/* Delete button — hidden while editing this edge */}
              {!isEditing && (
                <g onClick={(e) => { e.stopPropagation(); onRemove(rule.id); }} style={{ cursor: "pointer" }}>
                  <circle cx={mx + 40} cy={my} r="10" fill="#fff" stroke="#edc2bd" />
                  <text x={mx + 40} y={my + 4} textAnchor="middle" fontSize="12" fill="#b44a42">×</text>
                </g>
              )}
            </g>
          );
        })}
        {/* Nodes */}
        {allSkills.map((skill) => {
          const p = positions[skill];
          if (!p) return null;
          const free = freeSkills.includes(skill);
          return (
            <g key={skill} onMouseDown={(e) => startDrag(skill, e)} style={{ cursor: dragging === skill ? "grabbing" : "grab" }}>
              <rect x={p.x - 62} y={p.y - NH / 2} width="124" height={NH} rx="12"
                fill={free ? "#eef9f5" : "#fff8ed"} stroke={free ? "#42aa92" : "#d9bd72"} strokeWidth="1.5" />
              <text x={p.x} y={p.y + 5} textAnchor="middle" fontSize="14" fill="#18212f" fontWeight="700"
                style={{ pointerEvents: "none" }}>{labels[skill]}</text>
              {/* + button to add rule from this node */}
              <g onClick={(e) => { e.stopPropagation(); setAddingFrom(addingFrom === skill ? null : skill); setEditingEdge(null); }}>
                <circle cx={p.x + 52} cy={p.y + 17} r="11" fill="#fff" stroke="#b9cfd8" strokeWidth="1.5" />
                <text x={p.x + 52} y={p.y + 21} textAnchor="middle" fontSize="16" fill="#126b5f" fontWeight="700">+</text>
              </g>
            </g>
          );
        })}
        {/* Add-rule dropdown */}
        {addingFrom && (() => {
          const p = positions[addingFrom];
          if (!p) return null;
          const targets = allSkills.filter((s) => s !== addingFrom && !rules.some((r) => r.from_skill === addingFrom && r.target_skill === s));
          const bh = targets.length * 26 + 6;
          const bx = p.x + 54 + 90 > canvasW ? p.x - 144 : p.x + 54, by = p.y - NH / 2;
          return (
            <g>
              <rect x={bx} y={by} width="90" height={bh} rx="6" fill="#fff" stroke="#ddd" />
              {targets.map((t, i) => (
                <g key={t} onClick={(e) => { e.stopPropagation(); onAdd(addingFrom as SkillName, t); setAddingFrom(null); }}>
                  <rect x={bx + 3} y={by + 3 + i * 26} width="84" height="24" rx="4" fill="transparent" />
                  <text x={bx + 10} y={by + 18 + i * 26} fontSize="11" fill="#333">{labels[t]}</text>
                </g>
              ))}
              {targets.length === 0 && (
                <text x={bx + 10} y={by + 18} fontSize="10" fill="#aaa">已全部连接</text>
              )}
            </g>
          );
        })()}
      </svg>
      <div className="flow-editor-legend">
        <span className="flow-legend-free" /> 始终开放
        <span className="flow-legend-gated" /> 需要解锁
        <span style={{ marginLeft: "auto", fontSize: 11, color: "#aaa" }}>拖动节点 · 点箭头编辑分数</span>
      </div>
    </div>
  );
}

function SettingsPage({ setView, flash }: { setView: (view: View) => void; flash: (message: string) => void }) {
  const { theme, setTheme } = useTheme();
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [agentKeys, setAgentKeys] = useState("");
  const [ttsKey, setTtsKey] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    request<AppSettings>("/settings").then(setSettings);
  }, []);

  function updateAgent<K extends keyof AppSettings["agent"]>(key: K, value: AppSettings["agent"][K]) {
    setSettings((prev) => (prev ? { ...prev, agent: { ...prev.agent, [key]: value } } : prev));
  }

  function updateTts<K extends keyof AppSettings["tts"]>(key: K, value: AppSettings["tts"][K]) {
    setSettings((prev) => (prev ? { ...prev, tts: { ...prev.tts, [key]: value } } : prev));
  }

  function toggleMixedSkill(skill: SkillName) {
    setSettings((prev) => {
      if (!prev) return prev;
      const current = prev.practice.mixed_skills;
      const next = current.includes(skill) ? current.filter((item) => item !== skill) : [...current, skill];
      if (!next.length) return prev;
      return { ...prev, practice: { ...prev.practice, mixed_skills: next } };
    });
  }

  function updatePracticeScope(scope: AppSettings["practice"]["item_scope"]) {
    setSettings((prev) => (prev ? { ...prev, practice: { ...prev.practice, item_scope: scope } } : prev));
  }

  function updatePractice<K extends keyof AppSettings["practice"]>(key: K, value: AppSettings["practice"][K]) {
    setSettings((prev) => (prev ? { ...prev, practice: { ...prev.practice, [key]: value } } : prev));
  }

  function updateUnlockRule(id: string, patch: Partial<AppSettings["practice"]["unlock_rules"][number]>) {
    setSettings((prev) => {
      if (!prev) return prev;
      const skills = Object.keys(skillLabels) as SkillName[];
      return {
        ...prev,
        practice: {
          ...prev.practice,
          unlock_rules: prev.practice.unlock_rules.map((rule) => {
            if (rule.id !== id) return rule;
            const next = { ...rule, ...patch };
            if (next.from_skill === next.target_skill) {
              next.target_skill = skills.find((skill) => skill !== next.from_skill) ?? "spelling";
            }
            return next;
          }),
        },
      };
    });
  }

  function addUnlockRule() {
    setSettings((prev) => {
      if (!prev) return prev;
      const id = `rule-${Date.now()}`;
      return {
        ...prev,
        practice: {
          ...prev.practice,
          unlock_rules: [
            ...prev.practice.unlock_rules,
            { id, from_skill: "reading", target_skill: "spelling", min_score: 60 },
          ],
        },
      };
    });
  }

  function removeUnlockRule(id: string) {
    setSettings((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        practice: {
          ...prev.practice,
          unlock_rules: prev.practice.unlock_rules.filter((rule) => rule.id !== id),
        },
      };
    });
  }

  function moveUnlockRule(fromId: string, toId: string) {
    if (fromId === toId) return;
    setSettings((prev) => {
      if (!prev) return prev;
      const rules = [...prev.practice.unlock_rules];
      const fromIndex = rules.findIndex((rule) => rule.id === fromId);
      const toIndex = rules.findIndex((rule) => rule.id === toId);
      if (fromIndex < 0 || toIndex < 0) return prev;
      const [moved] = rules.splice(fromIndex, 1);
      rules.splice(toIndex, 0, moved);
      return { ...prev, practice: { ...prev.practice, unlock_rules: rules } };
    });
  }

  async function save() {
    if (!settings) return;
    setSaving(true);
    try {
      const updated = await request<AppSettings>("/settings", {
        method: "PUT",
        body: JSON.stringify({
          agent: {
            enabled: settings.agent.enabled,
            api_url: settings.agent.api_url,
            model: settings.agent.model,
            api_key: null,
            api_keys: agentKeys.trim() ? agentKeys.split(/[\n,]/).map((key) => key.trim()).filter(Boolean) : null,
          },
          tts: {
            enabled: settings.tts.enabled,
            base_url: settings.tts.base_url,
            model: settings.tts.model,
            voice: settings.tts.voice,
            api_key: ttsKey.trim() || null
          },
          practice: {
            mixed_skills: settings.practice.mixed_skills,
            item_scope: settings.practice.item_scope,
            progressive_enabled: settings.practice.progressive_enabled,
            unlock_rules: settings.practice.unlock_rules
          }
        })
      });
      setSettings(updated);
      setAgentKeys("");
      setTtsKey("");
      flash("设置已保存");
    } finally {
      setSaving(false);
    }
  }

  const practiceSettingsRef = useRef<string | null>(null);
  useEffect(() => {
    if (!settings) return;
    const nextSignature = JSON.stringify(settings.practice);
    if (practiceSettingsRef.current === null) {
      practiceSettingsRef.current = nextSignature;
      return;
    }
    if (practiceSettingsRef.current === nextSignature) return;
    practiceSettingsRef.current = nextSignature;
    const timer = window.setTimeout(() => {
      request("/settings", {
        method: "PUT",
        body: JSON.stringify({
          agent: {
            enabled: settings.agent.enabled,
            api_url: settings.agent.api_url,
            model: settings.agent.model,
            api_key: null,
            api_keys: null,
          },
          tts: {
            enabled: settings.tts.enabled,
            base_url: settings.tts.base_url,
            model: settings.tts.model,
            voice: settings.tts.voice,
            api_key: null,
          },
          practice: settings.practice,
        }),
      }).catch(() => flash("设置未保存，请重试"));
    }, 500);
    return () => window.clearTimeout(timer);
  }, [settings, flash]);


  if (!settings) {
    return (
      <section className="page narrow">
        <BackButton onClick={() => setView({ name: "dashboard" })} />
        <div className="empty">设置加载中...</div>
      </section>
    );
  }

  return (
    <section className="mx-auto max-w-5xl px-4 py-8">
      <BackButton onClick={() => setView({ name: "dashboard" })} />
      <div className="mb-6">
        <NeoLabel className="mb-1 block text-neo-accent">系统配置</NeoLabel>
        <h1 className="text-3xl font-black uppercase tracking-tight">设置</h1>
      </div>

      <div className="grid grid-cols-1 gap-6">
        {/* Agent */}
        <NeoCard className="p-6">
          <div className="mb-4 flex items-start justify-between gap-4">
            <div>
              <h2 className="text-xl font-black uppercase tracking-tight">学习助手大模型</h2>
              <p className="text-sm font-bold text-neo-black/70">Sensenova 用于从对话中提取学习项和释义。</p>
            </div>
            <label className="flex cursor-pointer items-center gap-2 border-4 border-neo-black bg-white px-3 py-2 shadow-neo-sm">
              <input type="checkbox" checked={settings.agent.enabled} onChange={(event) => updateAgent("enabled", event.target.checked)} className="h-5 w-5 accent-neo-accent" />
              <span className="text-sm font-black">{settings.agent.enabled ? "已启用" : "已关闭"}</span>
            </label>
          </div>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <Field label="请求地址" value={settings.agent.api_url} onChange={(value) => updateAgent("api_url", value)} wide />
            <label className="block">
              <span className="mb-1 block font-black text-xs uppercase tracking-widest text-neo-black/70">模型 ID</span>
              <NeoSelect value={settings.agent.model} onChange={(event) => updateAgent("model", event.target.value)}>
                {!settings.agent.model_options.includes(settings.agent.model) && (
                  <option value={settings.agent.model}>{settings.agent.model}（当前配置）</option>
                )}
                {settings.agent.model_options.map((model) => (
                  <option key={model} value={model}>{model}</option>
                ))}
              </NeoSelect>
            </label>
            <label className="md:col-span-2">
              <span className="mb-1 block text-xs font-black uppercase tracking-widest text-neo-black/70">API Keys（每行一个，并行轮询）</span>
              <NeoTextarea
                value={agentKeys}
                placeholder={settings.agent.api_keys.length ? `已配置 ${settings.agent.api_keys.length} 个 Key，输入后替换，留空不修改` : "未配置，输入后保存；每行一个 Key"}
                onChange={(event) => setAgentKeys(event.target.value)}
              />
              {settings.agent.api_keys.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-2 text-xs font-black text-neo-black/70">
                  {settings.agent.api_keys.map((key, index) => (
                    <span key={`${key.preview}-${index}`} className="border-2 border-neo-black bg-white px-2 py-1">Key {index + 1} {key.preview}</span>
                  ))}
                </div>
              )}
            </label>
          </div>
        </NeoCard>

        {/* TTS */}
        <NeoCard className="p-6">
          <div className="mb-4 flex items-start justify-between gap-4">
            <div>
              <h2 className="text-xl font-black uppercase tracking-tight">听力 TTS</h2>
              <p className="text-sm font-bold text-neo-black/70">MiMo TTS 用于首次进入听力题时生成并保存音频。</p>
            </div>
            <label className="flex cursor-pointer items-center gap-2 border-4 border-neo-black bg-white px-3 py-2 shadow-neo-sm">
              <input type="checkbox" checked={settings.tts.enabled} onChange={(event) => updateTts("enabled", event.target.checked)} className="h-5 w-5 accent-neo-accent" />
              <span className="text-sm font-black">{settings.tts.enabled ? "已启用" : "已关闭"}</span>
            </label>
          </div>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <Field label="Base URL" value={settings.tts.base_url} onChange={(value) => updateTts("base_url", value)} wide />
            <Field label="模型 ID" value={settings.tts.model} onChange={(value) => updateTts("model", value)} />
            <Field label="音色" value={settings.tts.voice} onChange={(value) => updateTts("voice", value)} />
            <label>
              <span className="mb-1 block text-xs font-black uppercase tracking-widest text-neo-black/70">API Key</span>
              <NeoInput
                type="password"
                value={ttsKey}
                placeholder={settings.tts.api_key.configured ? `已配置 ${settings.tts.api_key.preview}，留空不修改` : "未配置，输入后保存"}
                onChange={(event) => setTtsKey(event.target.value)}
              />
            </label>
          </div>
        </NeoCard>

        {/* Mixed skills */}
        <NeoCard className="p-6">
          <div className="mb-4">
            <h2 className="text-xl font-black uppercase tracking-tight">混合练习范围</h2>
            <p className="text-sm font-bold text-neo-black/70">关闭某个维度后，首页不会再显示这种题型，混合练习也不会包含它。</p>
          </div>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
            {(Object.keys(skillLabels) as SkillName[]).map((skill) => (
              <label key={skill} className={`flex cursor-pointer items-center gap-3 border-4 border-neo-black p-3 shadow-neo-sm ${settings.practice.mixed_skills.includes(skill) ? "bg-neo-secondary" : "bg-white"}`}>
                <input
                  type="checkbox"
                  checked={settings.practice.mixed_skills.includes(skill)}
                  onChange={() => toggleMixedSkill(skill)}
                  disabled={settings.practice.mixed_skills.length === 1 && settings.practice.mixed_skills.includes(skill)}
                  className="h-5 w-5 accent-neo-accent"
                />
                <span className="font-black">{skillLabels[skill]}</span>
              </label>
            ))}
          </div>
        </NeoCard>

        {/* Progressive / DAG */}
        <NeoCard className="p-6">
          <div className="mb-4 flex items-start justify-between gap-4">
            <div>
              <h2 className="text-xl font-black uppercase tracking-tight">循序渐进模式</h2>
              <p className="text-sm font-bold text-neo-black/70">在流程图中直接操作：拖动节点调整布局，点击箭头编辑分数，点 + 添加规则。</p>
            </div>
            <label className="flex cursor-pointer items-center gap-2 border-4 border-neo-black bg-white px-3 py-2 shadow-neo-sm">
              <input
                type="checkbox"
                checked={settings.practice.progressive_enabled}
                onChange={(event) => updatePractice("progressive_enabled", event.target.checked)}
                className="h-5 w-5 accent-neo-accent"
              />
              <span className="text-sm font-black">{settings.practice.progressive_enabled ? "已启用" : "已关闭"}</span>
            </label>
          </div>
          <SkillFlowEditor
            rules={settings.practice.unlock_rules}
            labels={skillLabels}
            onUpdate={(id, patch) => updateUnlockRule(id, patch)}
            onAdd={(from, to) => {
              const id = `rule-${Date.now()}`;
              setSettings((prev) => {
                if (!prev) return prev;
                return { ...prev, practice: { ...prev.practice, unlock_rules: [...prev.practice.unlock_rules, { id, from_skill: from, target_skill: to, min_score: 60 }] } };
              });
            }}
            onRemove={(id) => removeUnlockRule(id)}
          />
        </NeoCard>

        {/* Scope */}
        <NeoCard className="p-6">
          <div className="mb-4">
            <h2 className="text-xl font-black uppercase tracking-tight">背诵词汇范围</h2>
            <p className="text-sm font-bold text-neo-black/70">控制首页开始练习时从哪些学习项里出题。</p>
          </div>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <label className={`flex cursor-pointer gap-3 border-4 border-neo-black p-4 shadow-neo-sm ${settings.practice.item_scope === "all" ? "bg-neo-secondary" : "bg-white"}`}>
              <input
                type="radio"
                name="practice-item-scope"
                checked={settings.practice.item_scope === "all"}
                onChange={() => updatePracticeScope("all")}
                className="h-5 w-5 accent-neo-accent"
              />
              <span>
                <strong className="block font-black">全部学习项</strong>
                <small className="text-sm font-bold text-neo-black/70">手动添加和词书词汇都会进入今日练习。</small>
              </span>
            </label>
            <label className={`flex cursor-pointer gap-3 border-4 border-neo-black p-4 shadow-neo-sm ${settings.practice.item_scope === "cet4_6_only" ? "bg-neo-secondary" : "bg-white"}`}>
              <input
                type="radio"
                name="practice-item-scope"
                checked={settings.practice.item_scope === "cet4_6_only"}
                onChange={() => updatePracticeScope("cet4_6_only")}
                className="h-5 w-5 accent-neo-accent"
              />
              <span>
                <strong className="block font-black">只背 CET4/6 词汇</strong>
                <small className="text-sm font-bold text-neo-black/70">首页今日练习只出 CET4/6 词汇表中的学习项。</small>
              </span>
            </label>
          </div>
        </NeoCard>
      </div>

      <NeoCard className="p-6">
        <div className="mb-4">
          <h2 className="text-xl font-black uppercase tracking-tight">界面主题</h2>
          <p className="text-sm font-bold text-neo-black/70">选择你喜欢的视觉风格。</p>
        </div>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <label className={`flex cursor-pointer gap-3 border-4 border-neo-black p-4 shadow-neo-sm ${theme === "neo" ? "bg-neo-secondary" : "bg-white"}`}>
            <input
              type="radio"
              name="app-theme"
              checked={theme === "neo"}
              onChange={() => setTheme("neo")}
              className="h-5 w-5 accent-neo-accent"
            />
            <span>
              <strong className="block font-black">Neo-brutalism</strong>
              <small className="text-sm font-bold text-neo-black/70">粗黑边框、硬阴影、高饱和强调色。</small>
            </span>
          </label>
          <label className={`flex cursor-pointer gap-3 border-4 border-neo-black p-4 shadow-neo-sm ${theme === "classic" ? "bg-neo-secondary" : "bg-white"}`}>
            <input
              type="radio"
              name="app-theme"
              checked={theme === "classic"}
              onChange={() => setTheme("classic")}
              className="h-5 w-5 accent-neo-accent"
            />
            <span>
              <strong className="block font-black">Classic</strong>
              <small className="text-sm font-bold text-neo-black/70">柔和圆角、浅灰边框、经典 teal 主色。</small>
            </span>
          </label>
        </div>
      </NeoCard>

      <div className="mt-6 flex flex-wrap gap-3">
        <NeoButton onClick={save} disabled={saving}>
          <Check size={18} />
          保存设置
        </NeoButton>
        <NeoButton variant="outline" onClick={() => setView({ name: "dashboard" })}>
          <ArrowLeft size={18} />
          返回首页
        </NeoButton>
      </div>
    </section>
  );
}

function WordBookPage({ bookId: initialBookId, setView, flash }: { bookId?: string; setView: (view: View) => void; flash: (message: string) => void }) {
  const [bookId, setBookId] = useState(() => initialBookId || storedWordBookId());
  const [wordBook, setWordBook] = useState<WordBook | null>(null);
  const [wordBooks, setWordBooks] = useState<WordBook[]>([]);
  const [entries, setEntries] = useState<WordBookEntry[]>([]);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState(1);
  const [total, setTotal] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [skills, setSkills] = useState<Set<SkillName>>(new Set(["reading"]));
  const [recognizedWords, setRecognizedWords] = useState("");
  const [recognizing, setRecognizing] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [wordCardItem, setWordCardItem] = useState<Item | null>(null);
  const [wordCardLoading, setWordCardLoading] = useState(false);
  const [wordCardSaving, setWordCardSaving] = useState(false);
  const [enrichment, setEnrichment] = useState<WordBookEnrichmentStatus | null>(null);
  const silentRefreshInFlight = useRef(false);

  async function loadEntries(nextPage = page, nextSearch = search, clearSelection = true, showLoading = true, nextBookId = bookId) {
    if (showLoading) setLoading(true);
    try {
      const query = new URLSearchParams({ page: String(nextPage), limit: "50" });
      query.set("book_id", nextBookId);
      if (nextSearch.trim()) query.set("search", nextSearch.trim());
      const data = await request<{ entries: WordBookEntry[]; total: number; pages: number }>(`/wordbook/entries?${query}`);
      setEntries(data.entries);
      setTotal(data.total);
      setPages(data.pages);
      if (clearSelection) setSelected(new Set());
    } finally {
      if (showLoading) setLoading(false);
    }
  }

  useEffect(() => {
    request<{ word_book: WordBook; word_books: WordBook[] }>(`/wordbook?book_id=${encodeURIComponent(bookId)}`).then((data) => {
      setWordBook(data.word_book);
      setWordBooks(data.word_books ?? [data.word_book]);
    });
    loadEntries(1, "", true, true, bookId);
  }, [bookId]);

  function changeWordBook(nextBookId: string) {
    window.localStorage.setItem(WORD_BOOK_STORAGE_KEY, nextBookId);
    setBookId(nextBookId);
    setSearch("");
    setPage(1);
    setEnrichment(null);
    setWordCardItem(null);
  }

  useEffect(() => {
    let active = true;
    const poll = async () => {
      const status = await request<WordBookEnrichmentStatus>(`/wordbook/enrich/status?book_id=${encodeURIComponent(bookId)}`);
      if (active) setEnrichment(status);
      if (active && status.status === "running" && !silentRefreshInFlight.current) {
        silentRefreshInFlight.current = true;
        try {
          await loadEntries(page, search, false, false);
        } finally {
          silentRefreshInFlight.current = false;
        }
      }
    };
    poll();
    const timer = window.setInterval(poll, 1800);
    return () => { active = false; window.clearInterval(timer); };
  }, [bookId, page, search]);

  async function enrichWordBook() {
    if (enrichment?.status === "running" || enrichment?.status === "pausing") return;
    setEnrichment(await request<WordBookEnrichmentStatus>("/wordbook/enrich", {
      method: "POST",
      body: JSON.stringify({ batch_size: 20, book_id: bookId })
    }));
  }

  async function pauseWordBookEnrichment() {
    if (enrichment?.status !== "running") return;
    setEnrichment(await request<WordBookEnrichmentStatus>(`/wordbook/enrich/pause?book_id=${encodeURIComponent(bookId)}`, { method: "POST" }));
  }

  function toggleSkill(skill: SkillName) {
    setSkills((current) => {
      const next = new Set(current);
      if (next.has(skill)) next.delete(skill);
      else next.add(skill);
      return next;
    });
  }

  function toggleEntry(itemId: string) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(itemId)) next.delete(itemId);
      else next.add(itemId);
      return next;
    });
  }

  async function openWordBookEntry(entry: WordBookEntry) {
    if (wordCardLoading) return;
    setWordCardLoading(true);
    try {
      const nextItem = entry.item_id
        ? await request<Item>(`/items/${entry.item_id}`)
        : createWordCardPreview({
            text: entry.text,
            meaning_zh: entry.meaning_zh || undefined,
            phonetic: entry.phonetic || undefined,
            phonetic_parts: parseWordBookPhoneticParts(entry.phonetic_parts),
            example_sentence: entry.example_sentence || undefined,
            example_translation: entry.example_translation || undefined,
            note: `来自 ${wordBook?.name || "词书"}`,
          });
      setWordCardItem(nextItem);
    } catch {
      setWordCardItem(createWordCardPreview({ text: entry.text, meaning_zh: entry.meaning_zh || undefined }));
    } finally {
      setWordCardLoading(false);
    }
  }

  async function addWordBookEntryToLearning() {
    if (!wordCardItem || wordCardItem.id || wordCardSaving) return;
    setWordCardSaving(true);
    try {
      const created = await request<Item>("/items", {
        method: "POST",
        body: JSON.stringify({
          text: wordCardItem.text,
          item_type: ["word", "phrase", "collocation", "sentence_pattern"].includes(wordCardItem.item_type) ? wordCardItem.item_type : "word",
          meaning_zh: wordCardItem.meaning_zh || "待补充释义",
          phonetic: wordCardItem.phonetic || null,
          phonetic_parts: wordCardItem.phonetic_parts || null,
          example_sentence: wordCardItem.example_sentence || null,
          example_translation: wordCardItem.example_translation || null,
          priority: "core",
          note: wordCardItem.note || `由 ${wordBook?.name || "词书"} 添加`,
        }),
      });
      setWordCardItem(created);
      await loadEntries(page, search, false, false);
      flash("已加入学习");
    } finally {
      setWordCardSaving(false);
    }
  }

  async function boostSelected() {
       if (!selected.size || !skills.size || saving) return;
       setSaving(true);
       try {
         const selectedEntries = entries.filter((entry) => selected.has(entry.text));
         const data = await request<{ updated_items: number; enrolled_items: number; skipped_texts: string[] }>("/wordbook/boost", {
           method: "POST",
           body: JSON.stringify({
             item_ids: selectedEntries.flatMap((entry) => entry.item_id ? [entry.item_id] : []),
             entry_texts: selectedEntries.filter((entry) => !entry.item_id).map((entry) => entry.text),
             skills: Array.from(skills),
             book_id: bookId,
           })
         });
         const skipped = data.skipped_texts?.length ? `，${data.skipped_texts.length} 个词因释义未准备好而跳过` : "";
         flash(`已处理 ${data.updated_items} 个词的${Array.from(skills).map((skill) => skillLabels[skill]).join("、")}，并提升到 60 分${skipped}`);
      await loadEntries(page, search);
    } finally {
      setSaving(false);
    }
  }

  async function recognizePastedWords() {
    const entryTexts = parseWordListInput(recognizedWords);
    if (!entryTexts.length || recognizing) {
      if (!entryTexts.length) flash("请先粘贴要标记的单词");
      return;
    }
    setRecognizing(true);
    try {
      const data = await request<{
        recognized_count: number;
        created_count: number;
        already_enrolled_count: number;
        not_found_texts: string[];
        incomplete_texts: string[];
        skipped_texts: string[];
      }>("/wordbook/recognize", {
        method: "POST",
        body: JSON.stringify({ entry_texts: entryTexts, book_id: bookId }),
      });
      const missed = data.not_found_texts.length + data.incomplete_texts.length + data.skipped_texts.length;
      flash(`已标记 ${data.recognized_count} 个词，阅读已到 60 分${missed ? `，${missed} 个未处理` : ""}`);
      setRecognizedWords("");
      const refreshed = await request<{ word_book: WordBook }>(`/wordbook?book_id=${encodeURIComponent(bookId)}`);
      setWordBook(refreshed.word_book);
      await loadEntries(page, search, false, false);
    } finally {
      setRecognizing(false);
    }
  }

     const selectable = entries.map((entry) => entry.text);
     const allSelected = selectable.length > 0 && selectable.every((text) => selected.has(text));

  return (
    <section className="mx-auto max-w-7xl px-4 py-8">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <BackButton onClick={() => setView({ name: "dashboard" })} />
        <NeoBadge color="secondary">{total.toLocaleString()} 个词条</NeoBadge>
      </div>
      <NeoCard className="mb-6 p-6" color="white">
        <NeoLabel className="mb-1 block text-neo-accent">词书选择</NeoLabel>
        <h1 className="text-3xl font-black uppercase tracking-tight">全部词汇</h1>
        <p className="mt-2 font-bold text-neo-black/60">浏览词书，选择词条后纳入学习，并把指定能力提升到 60 分。</p>
        <div className="mt-5 flex flex-wrap items-end gap-3">
          <label className="w-full max-w-xs">
            <span className="mb-1 block text-xs font-black uppercase tracking-widest text-neo-black/70">当前词书</span>
            <NeoSelect aria-label="选择词书" value={bookId} onChange={(event) => changeWordBook(event.target.value)}>
              {wordBooks.map((book) => <option key={book.id} value={book.id}>{book.name}</option>)}
            </NeoSelect>
          </label>
          <NeoInput
            value={search}
            placeholder="搜索单词"
            onChange={(event) => setSearch(event.target.value)}
            onKeyDown={(event) => { if (event.key === "Enter") { setPage(1); loadEntries(1, search); } }}
            className="min-w-[240px] flex-1"
          />
          <NeoButton variant="outline" onClick={() => { setPage(1); loadEntries(1, search); }}>
            搜索
          </NeoButton>
          <NeoButton
            variant={enrichment?.status === "running" || enrichment?.status === "pausing" ? "outline" : "secondary"}
            onClick={enrichment?.status === "running" ? pauseWordBookEnrichment : enrichWordBook}
            disabled={enrichment?.status === "pausing" || enrichment?.pending_total === 0}
          >
            {enrichment?.status === "running" || enrichment?.status === "pausing" ? <Pause size={18} /> : <Bot size={18} />}
            {enrichment?.status === "running"
              ? `暂停补全 · 累计 ${enrichment.completed_total}/${enrichment.total || "..."}`
              : enrichment?.status === "pausing"
                ? "正在暂停..."
                : enrichment?.pending_total
                  ? "继续补全词书信息"
                  : "词书信息已补全"}
          </NeoButton>
        </div>
        {wordBook && <p className="mt-3 text-sm font-black text-neo-black/60">{wordBook.name} · 共 {wordBook.total_words.toLocaleString()} 个词条</p>}
        {enrichment && enrichment.total > 0 && (
          <div className="mt-4 border-4 border-neo-black bg-neo-muted/30 p-3 text-sm font-black">
            {enrichment.status === "completed"
              ? `累计已补全 ${enrichment.completed_total} / ${enrichment.total}${enrichment.failed_total ? `，失败 ${enrichment.failed_total} 个` : ""}`
              : enrichment.status === "failed"
                ? `补全失败：${enrichment.last_error || "请稍后重试"}`
                : enrichment.status === "running" || enrichment.status === "pausing"
                  ? `本次已补 ${enrichment.completed} 个；累计已补全 ${enrichment.completed_total} / ${enrichment.total || "..."}，待补 ${enrichment.pending_total}${enrichment.failed_total ? `，失败 ${enrichment.failed_total} 个` : ""}`
                  : enrichment.status === "paused"
                    ? `已暂停；累计已补全 ${enrichment.completed_total} / ${enrichment.total}，待补 ${enrichment.pending_total}${enrichment.failed_total ? `，失败 ${enrichment.failed_total} 个` : ""}`
                    : `累计已补全 ${enrichment.completed_total} / ${enrichment.total}，待补 ${enrichment.pending_total}${enrichment.failed_total ? `，失败 ${enrichment.failed_total} 个` : ""}`}
          </div>
        )}
      </NeoCard>

      <NeoCard className="mb-6 p-5" color="secondary">
        <div className="mb-4 border-b-4 border-neo-black/15 pb-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <strong className="text-lg font-black">快速标记我认识的词</strong>
            <span className="text-sm font-bold text-neo-black/60">不调用模型，不重复创建</span>
          </div>
          <p className="mt-1 text-sm font-bold text-neo-black/60">粘贴你已经会的单词，用空格、换行或逗号分隔；仅处理当前词书中的词，并把阅读识别提升到至少 60 分。</p>
          <div className="mt-3 flex flex-col gap-3 md:flex-row md:items-end">
            <NeoTextarea
              value={recognizedWords}
              placeholder="例如：abandon abnormal absence"
              onChange={(event) => setRecognizedWords(event.target.value)}
              className="min-h-[96px] flex-1"
              aria-label="粘贴已认识的单词"
            />
            <NeoButton onClick={() => { void recognizePastedWords(); }} disabled={recognizing}>
              {recognizing ? "处理中..." : "标记认识并到 60"}
            </NeoButton>
          </div>
          <p className="mt-2 text-xs font-black text-neo-black/50">已识别 {parseWordListInput(recognizedWords).length} 个词</p>
        </div>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <strong className="text-lg font-black">批量提升到 60 分</strong>
          <span className="text-sm font-bold text-neo-black/60">已选择 {selected.size} 个词条</span>
        </div>
        <div className="flex flex-wrap gap-2">
          {(["reading", "listening", "spelling", "speaking", "usage"] as SkillName[]).map((skill) => (
            <button
              key={skill}
              type="button"
              onClick={() => toggleSkill(skill)}
              className={`border-4 border-neo-black px-3 py-2 font-black shadow-neo-sm ${skills.has(skill) ? "bg-neo-accent text-white" : "bg-white"}`}
            >
              {skillLabels[skill]}
            </button>
          ))}
          <NeoButton onClick={boostSelected} disabled={!selected.size || !skills.size || saving}>
            {saving ? "处理中..." : "纳入并提升所选词"}
          </NeoButton>
        </div>
      </NeoCard>

      <NeoCard className="overflow-hidden p-0" color="white">
        <div className="flex items-center justify-between border-b-4 border-neo-black px-5 py-4">
          <label className="flex items-center gap-2 font-black">
            <input type="checkbox" checked={allSelected} onChange={() => setSelected(allSelected ? new Set() : new Set(selectable))} />
               全选本页词汇
          </label>
          <span className="text-sm font-bold text-neo-black/60">第 {page} / {pages} 页</span>
        </div>
        {loading ? <p className="p-6 font-bold">加载中...</p> : (
          <div className="divide-y-2 divide-neo-black/10">
            {entries.map((entry) => {
              const isSelected = selected.has(entry.text);
              return (
                <div
                  key={entry.text}
                  className={`flex w-full items-stretch transition-colors ${isSelected ? "bg-neo-secondary" : "bg-white"}`}
                >
                  <button
                    type="button"
                    aria-label={`${isSelected ? "取消选择" : "选择"} ${entry.text}`}
                    aria-pressed={isSelected}
                    onClick={() => toggleEntry(entry.text)}
                    className="flex shrink-0 items-center px-5 transition-colors hover:bg-neo-muted/50 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-inset focus-visible:ring-neo-accent/40"
                  >
                    <span
                      aria-hidden="true"
                      className={`flex h-5 w-5 items-center justify-center border-2 border-neo-black text-xs font-black ${isSelected ? "bg-neo-accent text-white" : "bg-white text-transparent"}`}
                    >
                      ✓
                    </span>
                  </button>
                  <button
                    type="button"
                    aria-label={`打开 ${entry.text} 单词卡`}
                    disabled={wordCardLoading}
                    onClick={() => { void openWordBookEntry(entry); }}
                    className="flex min-w-0 flex-1 items-center gap-4 py-4 pr-5 text-left transition-colors enabled:cursor-pointer enabled:hover:bg-neo-muted/50 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-inset focus-visible:ring-neo-accent/40 disabled:cursor-wait disabled:opacity-70"
                  >
                    <span className="w-12 shrink-0 text-sm font-black text-neo-black/50">{entry.position}</span>
                    <span className="min-w-0 flex-1">
                      <strong className="block text-left text-lg font-black">{entry.text}</strong>
                      <span className="block text-left text-sm font-bold text-neo-black/60">{entry.meaning_zh || "未纳入学习"}</span>
                    </span>
                    <span className="shrink-0 text-right text-xs font-black">
                      <span className={entry.item_id ? "block text-neo-accent" : "block text-neo-black/40"}>{entry.item_id ? "已纳入学习" : "未纳入"}</span>
                      <span className={entry.enrichment_status === "completed" ? "block text-neo-accent/70" : "block text-neo-black/40"}>
                        {entry.enrichment_status === "completed" ? "资料已补全" : entry.enrichment_status === "failed" ? "补全失败" : "待补全资料"}
                      </span>
                    </span>
                  </button>
                </div>
              );
            })}
          </div>
        )}
        <div className="flex items-center justify-between border-t-4 border-neo-black px-5 py-4">
          <NeoButton variant="outline" disabled={page <= 1 || loading} onClick={() => { const next = page - 1; setPage(next); loadEntries(next, search); }}>上一页</NeoButton>
          <span className="text-sm font-bold">共 {total.toLocaleString()} 个词条</span>
          <NeoButton variant="outline" disabled={page >= pages || loading} onClick={() => { const next = page + 1; setPage(next); loadEntries(next, search); }}>下一页</NeoButton>
        </div>
      </NeoCard>
      {wordCardItem && <WordCardModal
        item={wordCardItem}
        onClose={() => setWordCardItem(null)}
        onItemChange={setWordCardItem}
        onOpenDetails={wordCardItem.id ? () => setView({ name: "detail", id: wordCardItem.id }) : undefined}
        closeLabel="关闭单词卡"
        footer={!wordCardItem.id ? <div className="grid grid-cols-2 gap-3">
          <NeoButton onClick={() => void addWordBookEntryToLearning()} disabled={wordCardSaving}>{wordCardSaving ? "加入中…" : "加入学习"}</NeoButton>
          <NeoButton variant="outline" onClick={() => setWordCardItem(null)}>关闭单词卡</NeoButton>
        </div> : undefined}
      />}
    </section>
  );
}

function NewItem({ setView, flash }: { setView: (view: View) => void; flash: (message: string) => void }) {
  const [form, setForm] = useState({
    text: "",
    meaning_zh: "",
    item_type: "word",
    phonetic: "",
    example_sentence: "",
    example_translation: "",
    priority: "core",
    note: ""
  });
  const [saving, setSaving] = useState(false);

  function update(name: string, value: string | number) {
    setForm((prev) => ({ ...prev, [name]: value }));
  }

  async function save(startPractice: boolean) {
    setSaving(true);
    try {
      const item = await request<Item>("/items", { method: "POST", body: JSON.stringify(form) });
      flash("学习项已保存");
      if (startPractice) {
        const result = await request<{ tasks: PracticeTask[] }>(`/items/${item.id}/practice`, { method: "POST" });
        setView({ name: "practice", tasks: result.tasks, itemId: item.id });
      } else {
        setView({ name: "detail", id: item.id });
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="mx-auto max-w-3xl px-4 py-8">
      <BackButton onClick={() => setView({ name: "dashboard" })} />
      <div className="mb-6">
        <NeoLabel className="mb-1 block text-neo-accent">新建</NeoLabel>
        <h1 className="text-3xl font-black uppercase tracking-tight">添加学习项</h1>
      </div>
      <NeoCard className="p-6">
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <Field label="英文内容" required value={form.text} onChange={(value) => update("text", value)} />
          <Field label="中文意思" required value={form.meaning_zh} onChange={(value) => update("meaning_zh", value)} />
          <SelectField label="类型" value={form.item_type} onChange={(value) => update("item_type", value)} options={typeLabels} />
          <Field label="音标" value={form.phonetic} onChange={(value) => update("phonetic", value)} placeholder="/əˈproʊtʃ/" />
          <Field label="例句" value={form.example_sentence} onChange={(value) => update("example_sentence", value)} wide />
          <Field label="例句翻译" value={form.example_translation} onChange={(value) => update("example_translation", value)} wide />
          <SelectField label="优先级" value={form.priority} onChange={(value) => update("priority", value)} options={{ core: "核心掌握", recognize: "认识即可" }} />
          <Field label="备注" value={form.note} onChange={(value) => update("note", value)} wide textarea />
        </div>
        <div className="mt-6 flex flex-wrap gap-3">
          <NeoButton disabled={saving || !form.text || !form.meaning_zh} onClick={() => save(false)}>
            <Check size={18} />
            保存
          </NeoButton>
          <NeoButton variant="outline" disabled={saving || !form.text || !form.meaning_zh} onClick={() => save(true)}>
            <PenLine size={18} />
            保存并练习
          </NeoButton>
        </div>
      </NeoCard>
    </section>
  );
}

function ItemsList({ setView, flash }: { setView: (view: View) => void; flash: (message: string) => void }) {
  const [items, setItems] = useState<Item[]>([]);
  const [filter, setFilter] = useState("");
  const [sort, setSort] = useState("recent");
  const [wordCardItem, setWordCardItem] = useState<Item | null>(null);

  useEffect(() => {
    const qs = new URLSearchParams();
    if (["learning", "recognized", "active", "internalized"].includes(filter)) qs.set("status", filter);
    if (["core", "recognize"].includes(filter)) qs.set("priority", filter);
    if (filter === "mistakes") qs.set("filter", "mistakes");
    qs.set("sort", sort);
    request<{ items: Item[] }>(`/items?${qs.toString()}`).then((data) => setItems(data.items));
  }, [filter, sort]);

  async function remove(id: string) {
    await request(`/items/${id}`, { method: "DELETE" });
    setItems((prev) => prev.filter((item) => item.id !== id));
    flash("已删除学习项");
  }

  async function openItemCard(item: Item) {
    try {
      setWordCardItem(await request<Item>(`/items/${item.id}`));
    } catch {
      setWordCardItem(item);
    }
  }

  return (
    <section className="mx-auto max-w-7xl px-4 py-8">
      <div className="mb-6 flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
        <div>
          <BackButton onClick={() => setView({ name: "dashboard" })} />
          <NeoLabel className="mb-1 block text-neo-accent">浏览</NeoLabel>
          <h1 className="text-3xl font-black uppercase tracking-tight">学习项列表</h1>
        </div>
        <div className="flex gap-3">
          <NeoSelect value={filter} onChange={(event) => setFilter(event.target.value)}>
            <option value="">全部</option>
            <option value="learning">学习中</option>
            <option value="recognized">已认识</option>
            <option value="active">可输出</option>
            <option value="internalized">已内化</option>
            <option value="mistakes">错误较多</option>
            <option value="core">核心掌握</option>
            <option value="recognize">认识即可</option>
          </NeoSelect>
          <NeoSelect value={sort} onChange={(event) => setSort(event.target.value)}>
            <option value="recent">最近添加</option>
            <option value="next_review">下次复习时间</option>
            <option value="lowest_score">掌握度最低</option>
            <option value="mistakes">错误最多</option>
          </NeoSelect>
        </div>
      </div>

      <NeoCard className="overflow-hidden p-0">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[900px] border-collapse">
            <thead>
              <tr className="border-b-4 border-neo-black bg-neo-secondary">
                <th className="px-4 py-3 text-left text-xs font-black uppercase tracking-widest">英文内容</th>
                <th className="px-4 py-3 text-left text-xs font-black uppercase tracking-widest">中文意思</th>
                <th className="px-4 py-3 text-left text-xs font-black uppercase tracking-widest">类型</th>
                <th className="px-4 py-3 text-left text-xs font-black uppercase tracking-widest">优先级</th>
                <th className="px-4 py-3 text-left text-xs font-black uppercase tracking-widest">状态</th>
                <th className="px-4 py-3 text-left text-xs font-black uppercase tracking-widest">阅读</th>
                <th className="px-4 py-3 text-left text-xs font-black uppercase tracking-widest">听力</th>
                <th className="px-4 py-3 text-left text-xs font-black uppercase tracking-widest">拼写</th>
                <th className="px-4 py-3 text-left text-xs font-black uppercase tracking-widest">口语</th>
                <th className="px-4 py-3 text-left text-xs font-black uppercase tracking-widest">使用</th>
                <th className="px-4 py-3 text-left text-xs font-black uppercase tracking-widest">下次复习</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.id} onClick={() => { void openItemCard(item); }} className="cursor-pointer border-b-2 border-neo-black/10 hover:bg-neo-muted/30">
                  <td className="px-4 py-3 font-black">{item.text}</td>
                  <td className="px-4 py-3 text-sm font-bold text-neo-black/80">{item.meaning_zh}</td>
                  <td className="px-4 py-3 text-sm font-bold">{typeLabels[item.item_type]}</td>
                  <td className="px-4 py-3 text-sm font-bold">{item.priority === "core" ? "核心" : "认识"}</td>
                  <td className="px-4 py-3 text-sm font-bold">{statusLabels[item.status]}</td>
                  <td className="px-4 py-3 text-sm font-bold">{item.skills.reading ?? 0}</td>
                  <td className="px-4 py-3 text-sm font-bold">{item.skills.listening ?? 0}</td>
                  <td className="px-4 py-3 text-sm font-bold">{item.skills.spelling ?? 0}</td>
                  <td className="px-4 py-3 text-sm font-bold">{item.skills.speaking ?? 0}</td>
                  <td className="px-4 py-3 text-sm font-bold">{item.skills.usage ?? 0}</td>
                  <td className="px-4 py-3 text-sm font-bold">{fmtDate(item.next_review_at)}</td>
                  <td className="px-4 py-3">
                    <button
                      title="删除"
                      className="flex h-10 w-10 items-center justify-center border-4 border-neo-black bg-white text-neo-accent shadow-neo-sm transition-all active:translate-x-1 active:translate-y-1 active:shadow-none"
                      onClick={(event) => {
                        event.stopPropagation();
                        remove(item.id);
                      }}
                    >
                      <Trash2 size={17} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!items.length && <div className="p-8 text-center font-bold text-neo-black/60">还没有学习项</div>}
      </NeoCard>
      {wordCardItem && <WordCardModal
        item={wordCardItem}
        onClose={() => setWordCardItem(null)}
        onItemChange={(nextItem) => {
          setWordCardItem(nextItem);
          setItems((current) => current.map((currentItem) => currentItem.id === nextItem.id ? nextItem : currentItem));
        }}
        onOpenDetails={() => setView({ name: "detail", id: wordCardItem.id })}
        closeLabel="关闭单词卡"
      />}
    </section>
  );
}

function ItemDetail({ id, setView, flash }: { id: string; setView: (view: View) => void; flash: (message: string) => void }) {
  const [item, setItem] = useState<Item | null>(null);
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState<Record<string, string | number>>({});
  const [completingMeaning, setCompletingMeaning] = useState(false);

  useEffect(() => {
    request<Item>(`/items/${id}`).then((data) => {
      setItem(data);
      setForm(itemToForm(data));
    });
  }, [id]);

  async function practice() {
    const result = await request<{ tasks: PracticeTask[] }>(`/items/${id}/practice`, { method: "POST" });
    setView({ name: "practice", tasks: result.tasks, itemId: id });
  }

  async function remove() {
    await request(`/items/${id}`, { method: "DELETE" });
    flash("已删除学习项");
    setView({ name: "dashboard" });
  }

  async function saveEdit() {
    const updated = await request<Item>(`/items/${id}`, {
      method: "PUT",
      body: JSON.stringify(form)
    });
    setItem(updated);
    setForm(itemToForm(updated));
    setEditing(false);
    flash("学习项已更新");
  }

  async function completeMeaning() {
    if (!item || completingMeaning) return;
    setCompletingMeaning(true);
    try {
      const result = await request<LookupResult>("/lookup", {
        method: "POST",
        timeoutMs: 60_000,
        body: JSON.stringify({ text: item.text, force_ai: true })
      });
      const lookup = result.lookup;
      if (lookup.meaning_zh === "待补充释义" && !lookup.example_sentence) {
        flash("AI 暂时没有补全成功");
        return;
      }
      const updated = await request<Item>(`/items/${id}`, {
        method: "PUT",
        body: JSON.stringify({
          meaning_zh: lookup.meaning_zh,
          phonetic: lookup.phonetic || item.phonetic || null,
          phonetic_parts: lookup.phonetic_parts || item.phonetic_parts || null,
          example_sentence: lookup.example_sentence || item.example_sentence || null,
          example_translation: lookup.example_translation || item.example_translation || null,
          item_type: lookup.item_type || item.item_type
        })
      });
      setItem(updated);
      setForm(itemToForm(updated));
      flash("AI 已补全释义");
    } finally {
      setCompletingMeaning(false);
    }
  }

  if (!item) return <section className="page">加载中...</section>;

  return (
    <section className="mx-auto max-w-6xl px-4 py-8">
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <NeoCard className="p-6 lg:col-span-2">
          <BackButton onClick={() => setView({ name: "dashboard" })} />
          <div className="mb-6 flex items-start justify-between gap-4">
            <div>
              <NeoLabel className="mb-1 block text-neo-accent">{typeLabels[item.item_type]} · {item.priority === "core" ? "核心掌握" : "认识即可"}</NeoLabel>
              <h1 className="text-3xl font-black uppercase tracking-tight">{item.text}</h1>
              {item.phonetic_parts && item.phonetic_parts.length > 0 ? (
                <div className="syllables-inline mt-2">
                  <div className="syllable-text">
                    {item.phonetic_parts.map((p, i) => (
                      <span key={i}>{i > 0 && <span className="syllable-dot"> · </span>}{p.syllable}</span>
                    ))}
                  </div>
                  <div className="syllable-phonetic">
                    {item.phonetic_parts.map((p, i) => (
                      <span key={i}>{p.phonetic}</span>
                    ))}
                  </div>
                </div>
              ) : item.phonetic ? (
                <p className="mt-2 text-lg font-bold text-neo-black/70">{item.phonetic}</p>
              ) : null}
            </div>
            <NeoBadge color="white">{statusLabels[item.status]}</NeoBadge>
          </div>

          {editing ? (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <Field label="英文内容" required value={String(form.text ?? "")} onChange={(value) => setForm((prev) => ({ ...prev, text: value }))} />
              <Field label="中文意思" required value={String(form.meaning_zh ?? "")} onChange={(value) => setForm((prev) => ({ ...prev, meaning_zh: value }))} />
              <SelectField label="类型" value={String(form.item_type ?? "word")} onChange={(value) => setForm((prev) => ({ ...prev, item_type: value }))} options={typeLabels} />
              <Field label="音标" value={String(form.phonetic ?? "")} onChange={(value) => setForm((prev) => ({ ...prev, phonetic: value }))} />
              <Field label="例句" value={String(form.example_sentence ?? "")} onChange={(value) => setForm((prev) => ({ ...prev, example_sentence: value }))} wide />
              <Field label="例句翻译" value={String(form.example_translation ?? "")} onChange={(value) => setForm((prev) => ({ ...prev, example_translation: value }))} wide />
              <SelectField label="优先级" value={String(form.priority ?? "core")} onChange={(value) => setForm((prev) => ({ ...prev, priority: value }))} options={{ core: "核心掌握", recognize: "认识即可" }} />
              <Field label="备注" value={String(form.note ?? "")} onChange={(value) => setForm((prev) => ({ ...prev, note: value }))} wide textarea />
            </div>
          ) : (
            <>
              <div className="mb-6 text-2xl font-black">{item.meaning_zh}</div>
              {item.example_sentence && (
                <div className="mb-6 border-l-4 border-neo-accent bg-white p-4 shadow-neo-sm">
                  <p className="mb-1 text-lg font-bold">{item.example_sentence}</p>
                  <span className="text-sm font-bold text-neo-black/70">{item.example_translation}</span>
                </div>
              )}
              {item.note && <p className="mb-6 font-bold text-neo-black/80">{item.note}</p>}
              {item.word_book && (
                <div className="mb-6 flex items-center gap-3 border-4 border-neo-black bg-neo-secondary/20 p-4">
                  <BookOpenCheck size={18} />
                  <div>
                    <strong className="block">{item.word_book.name}</strong>
                    <span className="text-sm font-bold text-neo-black/70">{item.word_book.is_active ? "当前词书学习中" : "已命中内置词表"}</span>
                  </div>
                </div>
              )}
            </>
          )}
          <div className="mt-6 flex flex-wrap gap-3">
            {editing ? (
              <>
                <NeoButton onClick={saveEdit} disabled={!form.text || !form.meaning_zh}>
                  <Check size={18} />
                  保存修改
                </NeoButton>
                <NeoButton variant="outline" onClick={() => { setForm(itemToForm(item)); setEditing(false); }}>
                  <X size={18} />
                  取消
                </NeoButton>
              </>
            ) : (
              <>
                <NeoButton onClick={practice}>
                  <PenLine size={18} />
                  练习这个词
                </NeoButton>
                <NeoButton variant={item.meaning_zh === "待补充释义" ? "primary" : "outline"} onClick={completeMeaning} disabled={completingMeaning}>
                  <Bot size={18} />
                  {completingMeaning ? "补全中" : "AI 补全释义"}
                </NeoButton>
                <NeoButton variant="outline" onClick={() => setEditing(true)}>
                  <PenLine size={18} />
                  编辑
                </NeoButton>
                <NeoButton variant="outline" className="text-neo-accent" onClick={remove}>
                  <Trash2 size={18} />
                  删除
                </NeoButton>
              </>
            )}
          </div>
        </NeoCard>
        <NeoCard className="h-fit p-6">
          <h2 className="mb-4 text-xl font-black uppercase tracking-tight">掌握度</h2>
          <div className="flex flex-col gap-3">
            <ScoreBar label="reading" score={item.skills.reading} />
            <ScoreBar label="listening" score={item.skills.listening} />
            <ScoreBar label="spelling" score={item.skills.spelling} />
            <ScoreBar label="speaking" score={item.skills.speaking} />
            <ScoreBar label="usage" score={item.skills.usage} />
          </div>
        </NeoCard>
      </div>
    </section>
  );
}

function itemToForm(item: Item) {
  return {
    text: item.text ?? "",
    meaning_zh: item.meaning_zh ?? "",
    item_type: item.item_type ?? "word",
    phonetic: item.phonetic ?? "",
    example_sentence: item.example_sentence ?? "",
    example_translation: item.example_translation ?? "",
    priority: item.priority ?? "core",
    note: item.note ?? ""
  };
}

startWebVitals();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ThemeProvider>
      <App />
    </ThemeProvider>
  </StrictMode>
);
