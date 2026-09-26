import { StrictMode, Suspense, lazy, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  BarChart3,
  BookOpenCheck,
  BookText,
  Bot,
  ClipboardList,
  FileQuestion,
  Layers3,
  Plus,
  Settings
} from "lucide-react";
import { NeoButton, NeoPage } from "./components/neo";
import { ThemeProvider } from "./components/theme";
import { Dashboard } from "./pages/Dashboard";
import { AgentChat } from "./pages/AgentChat";
import { SettingsPage } from "./pages/Settings";
import { WordBookPage } from "./pages/WordBook";
import { LearningPlanPage } from "./pages/LearningPlan";
import { ItemDetail, ItemsList, NewItem } from "./pages/Items";
import { startWebVitals } from "./lib/webVitals";
import type { View } from "./types";
import "./styles.css";



const SEMANTIC_ACTIVE_STORAGE_KEY = "semantic-demo-active-v1";

const LazyPractice = lazy(() => import("./pages/Practice").then(({ Practice: component }) => ({ default: component })));

const LazyStatsBoard = lazy(() => import("./pages/StatsBoard").then(({ StatsBoard: component }) => ({ default: component })));

const LazyDecksPage = lazy(() => import("./pages/Decks").then(({ DecksPage: component }) => ({ default: component })));

const LazyReadingPage = lazy(() => import("./pages/Reading").then(({ ReadingPage: component }) => ({ default: component })));

const LazyReadingArticlePage = lazy(() => import("./pages/Reading").then(({ ReadingArticlePage: component }) => ({ default: component })));

const LazyExamsPage = lazy(() => import("./pages/Exams").then(({ ExamsPage: component }) => ({ default: component })));

const LazySemanticDemoPage = lazy(() => import("./pages/SemanticDemo").then(({ SemanticDemo: component }) => ({ default: component })));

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
    { key: "learning", label: "学习计划", icon: BookOpenCheck },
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
        {view.name === "learning" && <LearningPlanPage setView={setView} flash={flash} />}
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

startWebVitals();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ThemeProvider>
      <App />
    </ThemeProvider>
  </StrictMode>
);
