import type { CoursePracticeCard, OfflineCoursePracticeCard } from "../types";

export function getOfflineCoursePracticeCard(task: CoursePracticeCard): OfflineCoursePracticeCard | null {
  const content = task as CoursePracticeCard & Partial<OfflineCoursePracticeCard>;
  if (typeof content.correct_answer !== "string"
    || typeof content.explanation !== "string"
    || !Array.isArray(content.examples)) return null;
  return {
    ...task,
    correct_answer: content.correct_answer,
    explanation: content.explanation,
    examples: content.examples,
  };
}
