import type { View } from "../types";

// Lazy rendering and navigation intent share the same import functions.
export const routeModules = {
  agent: () => import("../pages/AgentChat"),
  settings: () => import("../pages/Settings"),
  wordbook: () => import("../pages/WordBook"),
  learning: () => import("../pages/LearningPlan"),
  items: () => import("../pages/Items"),
  practice: () => import("../pages/Practice"),
  stats: () => import("../pages/StatsBoard"),
  decks: () => import("../pages/Decks"),
  videos: () => import("../pages/VideoLearning"),
  readingArticle: () => import("../pages/Reading"),
  exams: () => import("../pages/Exams"),
  semanticDemo: () => import("../pages/SemanticDemo"),
  courses: () => import("../pages/CourseLearning"),
  coursePractice: () => import("../pages/CoursePractice"),
  notes: () => import("../pages/Notes"),
};

const loaders: Partial<Record<View["name"], () => Promise<unknown>>> = {
  ...routeModules,
  new: routeModules.items,
  detail: routeModules.items,
  reading: routeModules.videos,
  courseLessons: routeModules.courses,
  courseLesson: routeModules.courses,
};

export function preloadView(view: Pick<View, "name">) {
  // Speculative failures must not interrupt the current page. Lazy rendering
  // still owns the destination's normal loading/error behavior.
  void loaders[view.name]?.().catch(() => undefined);
}
