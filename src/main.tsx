import { StrictMode, Suspense, lazy, useEffect, useRef, useState } from "react";
import { LayoutGroup } from "framer-motion";
import { createRoot } from "react-dom/client";
import { UiPage } from "./components/primitives";
import { AppShell } from "./components/AppShell";
import { HostedBoundary } from "./components/HostedBoundary";
import { DesktopRuntime } from "./components/desktop/DesktopRuntime";
import { Dashboard } from "./pages/Dashboard";
import { startWebVitals } from "./lib/webVitals";
import { MotionPage } from "./motion/MotionPage";
import { MotionSystemProvider } from "./motion/MotionSystemProvider";
import { applyInterfaceTheme, getInterfaceTheme } from "./lib/interfaceTheme";
import { startSyncRuntime } from "./lib/syncRuntime";
import { registerSW } from "virtual:pwa-register";
import { startPwaRuntime, warmPwaPracticeCache } from "./lib/pwaRuntime";
import { preloadView, routeModules } from "./lib/routeModules";
import { bindHostedFetch, isHosted, learnerStorage } from "./lib/hostedMode";
import type { View } from "./types";
import "./styles.css";
import "./studio.css";
import "./neumorphic-theme.css";
import "./motion/motion.css";

import "./studio-controls.css";
import "./editorial-studio.css";



const SEMANTIC_ACTIVE_STORAGE_KEY = "semantic-demo-active-v1";

bindHostedFetch();
if (!isHosted) applyInterfaceTheme(getInterfaceTheme());

if (!window.vocabDesktop && startPwaRuntime()) {
  registerSW({ immediate: true });
  void navigator.serviceWorker.ready.then(async () => {
    if (!navigator.serviceWorker.controller) {
      await new Promise<void>((resolve) => {
        const timeoutId = window.setTimeout(resolve, 3_000);
        navigator.serviceWorker.addEventListener("controllerchange", () => {
          window.clearTimeout(timeoutId);
          resolve();
        }, { once: true });
      });
    }
    void warmPwaPracticeCache();
  });
}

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
    case "coursePractice":
      return `${view.name}:${view.courseId ?? "all"}`;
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

const LazyAgentChat = lazy(() => routeModules.agent().then((module) => ({ default: module.AgentChat })));
const LazySettingsPage = lazy(() => routeModules.settings().then((module) => ({ default: module.SettingsPage })));
const LazyWordBookPage = lazy(() => routeModules.wordbook().then((module) => ({ default: module.WordBookPage })));
const LazyLearningPlanPage = lazy(() => routeModules.learning().then((module) => ({ default: module.LearningPlanPage })));
const LazyItemDetail = lazy(() => routeModules.items().then((module) => ({ default: module.ItemDetail })));
const LazyItemsList = lazy(() => routeModules.items().then((module) => ({ default: module.ItemsList })));
const LazyNewItem = lazy(() => routeModules.items().then((module) => ({ default: module.NewItem })));

const LazyPractice = lazy(() => routeModules.practice().then(({ Practice: component }) => ({ default: component })));

const LazyStatsBoard = lazy(() => routeModules.stats().then(({ StatsBoard: component }) => ({ default: component })));

const LazyDecksPage = lazy(() => routeModules.decks().then(({ DecksPage: component }) => ({ default: component })));

const LazyVideoLearningPage = lazy(() => routeModules.videos().then(({ VideoLearningPage: component }) => ({ default: component })));

const LazyReadingArticlePage = lazy(() => routeModules.readingArticle().then(({ ReadingArticlePage: component }) => ({ default: component })));

const LazyExamsPage = lazy(() => routeModules.exams().then(({ ExamsPage: component }) => ({ default: component })));

const LazySemanticDemoPage = lazy(() => routeModules.semanticDemo().then(({ SemanticDemo: component }) => ({ default: component })));

const LazyCourseLearningPage = lazy(() => routeModules.courses().then(({ CourseLearning: component }) => ({ default: component })));
const LazyCoursePractice = lazy(() => routeModules.coursePractice().then(({ CoursePractice: component }) => ({ default: component })));

const LazyNotesPage = lazy(() => routeModules.notes().then(({ NotesPage: component }) => ({ default: component })));
const LazyWordBookRecognitionPrototype = lazy(() =>
  import("./pages/WordBookRecognition.prototype").then(({ WordBookRecognitionPrototype: component }) => ({ default: component }))
);

function RouteLoading() {
  return (
    <div className="studio-loading" role="status">页面加载中…</div>
  );
}

function App() {
  useEffect(() => isHosted ? undefined : startSyncRuntime(), []);
  const [wordBookRecognitionPrototype, setWordBookRecognitionPrototype] = useState(() =>
    import.meta.env.DEV
      && typeof window !== "undefined"
      && new URLSearchParams(window.location.search).get("prototype") === "wordbook-recognition"
  );
  const [view, setViewState] = useState<View>(() => (
    wordBookRecognitionPrototype
      ? { name: "wordbook", bookId: "cet4-6" }
      : learnerStorage.getItem(SEMANTIC_ACTIVE_STORAGE_KEY) === "true"
        ? { name: "semanticDemo" }
        : { name: "dashboard" }
  ));
  const [toast, setToast] = useState("");
  const mobileHistory = useRef<View[]>([]);

  useEffect(() => {
    if (!window.vocabMobile) return;
    const onBack = (event: Event) => {
      if (event.defaultPrevented) return;
      const modal = [...document.querySelectorAll<HTMLElement>('dialog[open], [role="dialog"][aria-modal="true"]')]
        .filter(element => element.getClientRects().length && !element.closest('[data-page-presence="exiting"]')).at(-1);
      if (modal) {
        event.preventDefault();
        if (modal instanceof HTMLDialogElement) {
          const cancel = new Event("cancel", { cancelable: true });
          if (modal.dispatchEvent(cancel)) modal.close();
        } else {
          document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
        }
        return;
      }
      const previous = mobileHistory.current.pop();
      if (!previous) return;
      event.preventDefault();
      setViewState(previous);
      window.scrollTo({ top: 0, behavior: "instant" });
    };
    window.addEventListener("vocab-mobile-back", onBack);
    return () => window.removeEventListener("vocab-mobile-back", onBack);
  }, []);

  function setView(nextView: View) {
    if (isHosted && nextView.name === "agent") return;
    if (window.vocabMobile && routeMotionKey(view) !== routeMotionKey(nextView)) mobileHistory.current.push(view);
    preloadView(nextView);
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
          learnerStorage.setItem(SEMANTIC_ACTIVE_STORAGE_KEY, "true");
        } else if (currentView.name === "semanticDemo") {
          learnerStorage.removeItem(SEMANTIC_ACTIVE_STORAGE_KEY);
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
      <LayoutGroup id="learning-continuity">
      <AppShell view={view} setView={setView} preloadView={preloadView} toast={toast}>
        <MotionPage
          pageKey={routeMotionKey(view)}
          preset={usesSequencedEntry(view) ? "sequence" : view.name === "practice" || view.name === "coursePractice" || view.name === "semanticDemo" ? "focused" : "route"}
          className="studio-route"
          dataView={view.name}
        >
          <Suspense fallback={<RouteLoading />}>
            {view.name === "dashboard" && <Dashboard setView={setView} />}
            {view.name === "learning" && <LazyLearningPlanPage setView={setView} flash={flash} />}
            {!isHosted && view.name === "agent" && <LazyAgentChat setView={setView} />}
            {view.name === "settings" && <LazySettingsPage setView={setView} flash={flash} />}
            {view.name === "stats" && <LazyStatsBoard setView={setView} />}
            {view.name === "wordbook" && (import.meta.env.DEV && wordBookRecognitionPrototype
              ? <LazyWordBookRecognitionPrototype />
              : <LazyWordBookPage bookId={view.bookId} setView={setView} flash={flash} />)}
            {view.name === "decks" && <LazyDecksPage setView={setView} flash={flash} />}
            {(view.name === "videos" || view.name === "reading") && <LazyVideoLearningPage view={view.name === "videos" ? view : { name: "videos" }} setView={setView} flash={flash} />}
            {view.name === "readingArticle" && <LazyReadingArticlePage id={view.id} setView={setView} flash={flash} />}
            {view.name === "exams" && <LazyExamsPage flash={flash} setView={setView} paperId={view.paperId} sourceRequestKey={view.sourceRequestKey} />}
            {view.name === "notes" && <LazyNotesPage />}
            {view.name === "semanticDemo" && <LazySemanticDemoPage setView={setView} />}
            {(view.name === "courses" || view.name === "courseLessons" || view.name === "courseLesson") && <LazyCourseLearningPage view={view} setView={setView} />}
            {view.name === "coursePractice" && <LazyCoursePractice view={view} setView={setView} />}
            {view.name === "new" && <LazyNewItem setView={setView} flash={flash} />}
            {view.name === "items" && <LazyItemsList setView={setView} flash={flash} />}
            {view.name === "detail" && <LazyItemDetail id={view.id} setView={setView} flash={flash} />}
            {view.name === "practice" && <LazyPractice view={view} setView={setView} flash={flash} />}
          </Suspense>
        </MotionPage>
      </AppShell>
      </LayoutGroup>
    </UiPage>
  );
}

startWebVitals();

const embedParams = new URLSearchParams(window.location.search);
const embedWord = window.parent !== window ? embedParams.get("wordCard") : null;
const embeddedWord = embedWord && embedWord.length <= 100 && /^[a-z]+(?:[ -][a-z]+)*$/.test(embedWord) ? embedWord : null;
const embeddedMeaning = embedParams.get("meaning")?.slice(0, 120);
if (embeddedWord && embedParams.get("appearance") === "obsidian") {
  const root = document.documentElement;
  root.dataset.obsidianWordCard = embedParams.get("scheme") === "dark" ? "dark" : "light";
  for (const key of ["surface", "raised", "ink", "muted", "line", "accent", "onAccent"]) {
    const color = embedParams.get(key);
    if (color && color.length <= 100 && CSS.supports("color", color)) {
      root.style.setProperty(`--obsidian-word-card-${key}`, color);
    }
  }
}

const app = <MotionSystemProvider>
  {!isHosted && embeddedWord
    ? <Dashboard embeddedLookup={{ word: embeddedWord, meaning: embeddedMeaning }} />
    : <App />}
</MotionSystemProvider>;

createRoot(document.getElementById("root")!).render(isHosted
  ? <HostedBoundary><StrictMode>{app}</StrictMode></HostedBoundary>
  : <StrictMode><DesktopRuntime>{app}</DesktopRuntime></StrictMode>);
