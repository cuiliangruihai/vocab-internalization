import { StrictMode, Suspense, lazy, useState } from "react";
import { createRoot } from "react-dom/client";
import { UiPage } from "./components/primitives";
import { AppShell } from "./components/AppShell";
import { Dashboard } from "./pages/Dashboard";
import { WordBookRecognitionPrototype } from "./pages/WordBookRecognition.prototype";
import { startWebVitals } from "./lib/webVitals";
import { MotionPage } from "./motion/MotionPage";
import { MotionSystemProvider } from "./motion/MotionSystemProvider";
import { applyInterfaceTheme, getInterfaceTheme } from "./lib/interfaceTheme";
import type { View } from "./types";
import "./styles.css";
import "./studio.css";
import "./neumorphic-theme.css";
import "./motion/motion.css";

import "./studio-controls.css";
import "./editorial-studio.css";



const SEMANTIC_ACTIVE_STORAGE_KEY = "semantic-demo-active-v1";

applyInterfaceTheme(getInterfaceTheme());

function routeMotionKey(view: View) {
  switch (view.name) {
    case "detail":
      return `${view.name}:${view.id}`;
    case "readingArticle":
      return `${view.name}:${view.id}`;
    case "courseLessons":
      return `${view.name}:${view.courseId}`;
    case "courseLesson":
      return `${view.name}:${view.courseId}:${view.lessonId}`;
    case "wordbook":
      return `${view.name}:${view.bookId ?? "default"}`;
    case "practice":
      return `${view.name}:${view.itemId ?? ""}:${view.tasks?.map((task) => task.id).join("|") ?? ""}`;
    default:
      return view.name;
  }
}

function usesSequencedEntry(view: View) {
  return ["dashboard", "learning", "stats", "reading", "videos", "exams"].includes(view.name);
}

const LazyAgentChat = lazy(() => import("./pages/AgentChat").then((module) => ({ default: module.AgentChat })));
const LazySettingsPage = lazy(() => import("./pages/Settings").then((module) => ({ default: module.SettingsPage })));
const LazyWordBookPage = lazy(() => import("./pages/WordBook").then((module) => ({ default: module.WordBookPage })));
const LazyLearningPlanPage = lazy(() => import("./pages/LearningPlan").then((module) => ({ default: module.LearningPlanPage })));
const LazyItemDetail = lazy(() => import("./pages/Items").then((module) => ({ default: module.ItemDetail })));
const LazyItemsList = lazy(() => import("./pages/Items").then((module) => ({ default: module.ItemsList })));
const LazyNewItem = lazy(() => import("./pages/Items").then((module) => ({ default: module.NewItem })));

const LazyPractice = lazy(() => import("./pages/Practice").then(({ Practice: component }) => ({ default: component })));

const LazyStatsBoard = lazy(() => import("./pages/StatsBoard").then(({ StatsBoard: component }) => ({ default: component })));

const LazyDecksPage = lazy(() => import("./pages/Decks").then(({ DecksPage: component }) => ({ default: component })));

const LazyVideoLearningPage = lazy(() => import("./pages/VideoLearning").then(({ VideoLearningPage: component }) => ({ default: component })));

const LazyReadingArticlePage = lazy(() => import("./pages/Reading").then(({ ReadingArticlePage: component }) => ({ default: component })));

const LazyExamsPage = lazy(() => import("./pages/Exams").then(({ ExamsPage: component }) => ({ default: component })));

const LazySemanticDemoPage = lazy(() => import("./pages/SemanticDemo").then(({ SemanticDemo: component }) => ({ default: component })));

const LazyCourseLearningPage = lazy(() => import("./pages/CourseLearning").then(({ CourseLearning: component }) => ({ default: component })));

const LazyNotesPage = lazy(() => import("./pages/Notes").then(({ NotesPage: component }) => ({ default: component })));

function RouteLoading() {
  return (
    <div className="studio-loading" role="status">页面加载中…</div>
  );
}

function App() {
  const [wordBookRecognitionPrototype, setWordBookRecognitionPrototype] = useState(() =>
    import.meta.env.DEV
      && typeof window !== "undefined"
      && new URLSearchParams(window.location.search).get("prototype") === "wordbook-recognition"
  );
  const [view, setViewState] = useState<View>(() => (
    wordBookRecognitionPrototype
      ? { name: "wordbook", bookId: "cet4-6" }
      : typeof window !== "undefined" && window.localStorage.getItem(SEMANTIC_ACTIVE_STORAGE_KEY) === "true"
        ? { name: "semanticDemo" }
        : { name: "dashboard" }
  ));
  const [toast, setToast] = useState("");

  function setView(nextView: View) {
    if (wordBookRecognitionPrototype && nextView.name !== "wordbook") {
      setWordBookRecognitionPrototype(false);
      const url = new URL(window.location.href);
      url.searchParams.delete("prototype");
      url.searchParams.delete("variant");
      window.history.replaceState({}, "", url);
    }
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
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  function flash(message: string) {
    setToast(message);
    window.setTimeout(() => setToast(""), 2200);
  }

  return (
    <UiPage className="studio-root">
      <AppShell view={view} setView={setView} toast={toast}>
        <MotionPage
          pageKey={routeMotionKey(view)}
          preset={usesSequencedEntry(view) ? "sequence" : view.name === "practice" || view.name === "semanticDemo" ? "focused" : "route"}
          className="studio-route"
          dataView={view.name}
        >
          <Suspense fallback={<RouteLoading />}>
            {view.name === "dashboard" && <Dashboard setView={setView} />}
            {view.name === "learning" && <LazyLearningPlanPage setView={setView} flash={flash} />}
            {view.name === "agent" && <LazyAgentChat setView={setView} />}
            {view.name === "settings" && <LazySettingsPage setView={setView} flash={flash} />}
            {view.name === "stats" && <LazyStatsBoard setView={setView} />}
            {view.name === "wordbook" && (import.meta.env.DEV && wordBookRecognitionPrototype
              ? <WordBookRecognitionPrototype />
              : <LazyWordBookPage bookId={view.bookId} setView={setView} flash={flash} />)}
            {view.name === "decks" && <LazyDecksPage setView={setView} flash={flash} />}
            {(view.name === "videos" || view.name === "reading") && <LazyVideoLearningPage view={view.name === "videos" ? view : { name: "videos" }} setView={setView} flash={flash} />}
            {view.name === "readingArticle" && <LazyReadingArticlePage id={view.id} setView={setView} flash={flash} />}
            {view.name === "exams" && <LazyExamsPage flash={flash} setView={setView} paperId={view.paperId} sourceRequestKey={view.sourceRequestKey} />}
            {view.name === "notes" && <LazyNotesPage />}
            {view.name === "semanticDemo" && <LazySemanticDemoPage setView={setView} />}
            {(view.name === "courses" || view.name === "courseLessons" || view.name === "courseLesson") && <LazyCourseLearningPage view={view} setView={setView} />}
            {view.name === "new" && <LazyNewItem setView={setView} flash={flash} />}
            {view.name === "items" && <LazyItemsList setView={setView} flash={flash} />}
            {view.name === "detail" && <LazyItemDetail id={view.id} setView={setView} flash={flash} />}
            {view.name === "practice" && <LazyPractice view={view} setView={setView} flash={flash} />}
          </Suspense>
        </MotionPage>
      </AppShell>
    </UiPage>
  );
}

startWebVitals();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <MotionSystemProvider>
      <App />
    </MotionSystemProvider>
  </StrictMode>
);
