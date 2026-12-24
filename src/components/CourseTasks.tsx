import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { ArrowRight, Check, Plus } from "lucide-react";
import { request } from "../api/client";
import type { TodayCourseTasks, View } from "../types";
import "./course-tasks.css";

export function useTodayCourseTasks() {
  const [data, setData] = useState<TodayCourseTasks | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  async function refresh() {
    setLoading(true);
    setError("");
    try { setData(await request<TodayCourseTasks>("/learning/course-tasks")); }
    catch (error) { setError(error instanceof Error ? error.message : "课程练习加载失败"); }
    finally { setLoading(false); }
  }
  useEffect(() => { void refresh(); }, []);
  async function add(courseId: string, lessonId: string) {
    if (busy || loading) return;
    setBusy(true);
    setError("");
    try {
      await request("/learning/course-tasks", { method: "POST", body: JSON.stringify({ course_id: courseId, lesson_id: lessonId }) });
      setData(await request<TodayCourseTasks>("/learning/course-tasks"));
      return true;
    } catch (error) { setError(error instanceof Error ? error.message : "加入课程练习失败"); return false; }
    finally { setBusy(false); }
  }
  return { data, error, loading, busy, refresh, add };
}

const CourseTasksContext = createContext<ReturnType<typeof useTodayCourseTasks> | null>(null);
export function CourseTasksProvider({ children }: { children: ReactNode }) {
  const state = useTodayCourseTasks();
  return <CourseTasksContext.Provider value={state}>
    {state.error && <div className="course-task-error" role="alert"><span>{state.error}</span><button type="button" disabled={state.loading || state.busy} onClick={() => void state.refresh()}>重试</button></div>}
    {children}
  </CourseTasksContext.Provider>;
}

export function CourseTaskAction({ courseId, lessonId, setView, compact = false }: {
  courseId: string; lessonId: string; setView?: (view: View) => void; compact?: boolean;
}) {
  const state = useContext(CourseTasksContext);
  if (!state) throw new Error("CourseTaskAction requires CourseTasksProvider");
  const task = state.data?.tasks.find(task => task.course_id === courseId && task.lesson_id === lessonId);
  const cardCount = state.data?.lesson_card_counts[courseId]?.[lessonId] ?? 0;
  if (!cardCount) return null;
  return <div className={`course-task-action${compact ? " course-task-action--compact" : ""}`}>
    {!task ? <button type="button" className="course-task-button" disabled={state.loading || state.busy || !state.data} onClick={() => void state.add(courseId, lessonId)}>
      <Plus size={15} aria-hidden="true" />加入今日练习
    </button> : <span className="course-task-status"><Check size={15} aria-hidden="true" />{task.completed_at ? "今日已练完" : "已加入今日练习"}{` · ${task.completed_card_count}/${task.card_count} 张`}</span>}
    {!compact && <p>{cardCount} 张知识卡，用例词检查这个知识点，作答后查看讲解并积累相关例词。</p>}
    {!compact && setView && <button type="button" className="course-task-button course-task-button--primary" disabled={state.loading || state.busy || !state.data} onClick={async () => {
      if (task || await state.add(courseId, lessonId)) setView({ name: "coursePractice", courseId });
    }}>开始课程练习<ArrowRight size={15} aria-hidden="true" /></button>}
  </div>;
}
