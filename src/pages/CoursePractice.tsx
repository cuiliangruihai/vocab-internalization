import { useEffect, useRef, useState } from "react";
import { ArrowRight, BookOpenText, Check, RotateCcw } from "lucide-react";
import { request } from "../api/client";
import { BackButton } from "../components/ui";
import { UiButton } from "../components/primitives";
import { ProgressMeter } from "../components/progress/ProgressMeter";
import type { CoursePracticeCard, CoursePracticeResult, TodayCourseTasks, View } from "../types";
import "./course-practice.css";

type Session = {
  tasks: CoursePracticeCard[];
  courses: { id: string; title: string; card_count: number }[];
  progress: TodayCourseTasks;
};

export function CoursePractice({ view, setView }: { view: Extract<View, { name: "coursePractice" }>; setView: (view: View) => void }) {
  const [session, setSession] = useState<Session | null>(null);
  const [queue, setQueue] = useState<CoursePracticeCard[]>([]);
  const [total, setTotal] = useState(0);
  const [completed, setCompleted] = useState(0);
  const [result, setResult] = useState<CoursePracticeResult | null>(null);
  const [selected, setSelected] = useState("");
  const [showHint, setShowHint] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [activeCourseId, setActiveCourseId] = useState<string | undefined>(view.courseId);
  const [error, setError] = useState("");
  const loadSequence = useRef(0);
  const submitLock = useRef(false);
  const questionRef = useRef<HTMLHeadingElement>(null);
  const task = queue[0];

  async function load(courseId?: string) {
    const sequence = ++loadSequence.current;
    setLoading(true);
    setActiveCourseId(courseId);
    setError("");
    try {
      const data = await request<Session>("/learning/course-tasks/practice", { method: "POST", body: JSON.stringify({ course_id: courseId }) });
      if (sequence !== loadSequence.current) return;
      setSession(data);
      setQueue(data.tasks);
      setTotal(data.tasks.length);
      setCompleted(0);
      setResult(null);
      setSelected("");
      setShowHint(false);
    } catch (error) {
      if (sequence === loadSequence.current) setError(error instanceof Error ? error.message : "课程练习加载失败");
    } finally {
      if (sequence === loadSequence.current) setLoading(false);
    }
  }
  useEffect(() => { void load(view.courseId); return () => { loadSequence.current += 1; }; }, [view.courseId]);

  async function submit(answer: string) {
    if (!task || result || submitLock.current) return;
    submitLock.current = true;
    setSaving(true);
    setError("");
    try {
      const response = await request<CoursePracticeResult>(`/learning/course-tasks/practice/${task.id}/submit`, { method: "POST", body: JSON.stringify({ user_answer: answer }) });
      setSelected(answer);
      setResult(response);
      if (response.correct) setCompleted(value => value + 1);
    } catch (error) { setError(error instanceof Error ? error.message : "答案保存失败，请重试"); }
    finally { submitLock.current = false; setSaving(false); }
  }

  function next() {
    if (!result || !task) return;
    setQueue(current => result.correct ? current.slice(1) : [...current.slice(1), task]);
    setResult(null);
    setSelected("");
    setShowHint(false);
    window.requestAnimationFrame(() => questionRef.current?.focus());
  }

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.target instanceof HTMLButtonElement || event.target instanceof HTMLInputElement) return;
      if (result && event.key === "Enter") { event.preventDefault(); next(); }
      else if (!result && task && /^[1-4]$/.test(event.key)) {
        const option = task.options[Number(event.key) - 1];
        if (option) { event.preventDefault(); void submit(option); }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [task, result]);

  return <section className="course-practice-page">
    <BackButton onClick={() => setView({ name: "dashboard" })} />
    {error && <div className="course-task-error" role="alert"><span>{error}</span><button type="button" disabled={loading || saving} onClick={() => void load(view.courseId)}>重新载入练习</button></div>}
    {loading ? <p role="status">正在准备课程知识卡…</p> : task ? <article className="course-memory-card" aria-label="课程知识卡">
      <header><span>{task.course_title} · 选择题</span><span>本轮 {completed} / {total} 张</span></header>
      <ProgressMeter label="课程知识卡完成进度" value={completed} max={total} compact />
      {(task.is_new || showHint) && !result && <section className="course-memory-study" aria-label="本次积累的知识点"><p>{task.is_new ? "新知识点" : "复习提示"}</p><h2>{task.title}</h2><p>{task.study_hint}</p></section>}
      {!task.is_new && !showHint && !result && <button type="button" className="course-task-button" onClick={() => setShowHint(true)}>看提示</button>}
      <h1 ref={questionRef} tabIndex={-1}>选出正确答案</h1>
      <p className="course-memory-prompt">{task.prompt}</p>
      <div className="course-memory-options" role="group" aria-label="课程题目选项">
        {task.options.map((option, index) => <button type="button" key={option} disabled={saving || Boolean(result)}
          className={`practice-answer-option ${result && option === result.correct_answer ? "is-correct" : result && selected === option ? "is-incorrect" : ""}`}
          aria-pressed={selected === option} onClick={() => void submit(option)}>
          <span aria-hidden="true">{String.fromCharCode(65 + index)}</span><span>{option}</span>
        </button>)}
      </div>
      {!result && <button type="button" className="course-memory-unknown" disabled={saving} onClick={() => void submit("__unknown__")}>{saving ? "正在保存…" : "不知道"}</button>}
      {result && <section className="course-memory-feedback" aria-label="知识点讲解">
        <p role="status">{result.correct ? <Check size={18} aria-hidden="true" /> : <RotateCcw size={18} aria-hidden="true" />}{result.correct ? "答对了" : "再记一遍，这张卡片会再次出现"}</p>
        {!result.correct && <p>正确答案：{result.correct_answer}</p>}
        <h2>{result.title}</h2>
        <p className="course-memory-explanation">{result.explanation}</p>
        <ul>{result.examples.map((example, index) => <li key={index}>{example}</li>)}</ul>
        <div className="course-memory-actions">
          <UiButton onClick={next}>继续<ArrowRight size={17} aria-hidden="true" /></UiButton>
          <button type="button" className="course-task-button" onClick={() => setView({ name: "courseLesson", courseId: task.course_id, lessonId: task.lesson_id })}>查看原教程</button>
        </div>
      </section>}
    </article> : <div className="course-memory-card course-memory-picker">
      <p className="course-eyebrow">词根词缀 · 拼读规律</p>
      <h1>{total ? "本轮知识卡已完成" : "选择课程开始练习"}</h1>
      <p>{total ? `已答对 ${completed} 张知识卡，进度已保存。` : "每次积累一个词缀、词根或音形规律，用具体例词检查理解，再通过复习巩固。"}</p>
      <div className="course-memory-course-list">{session?.courses.map(course => <button type="button" key={course.id} onClick={() => void load(course.id)}>
        <BookOpenText size={24} aria-hidden="true" /><span><strong>{course.title}</strong><small>{course.card_count} 张知识卡 · 按课程顺序继续</small></span><ArrowRight size={18} aria-hidden="true" />
      </button>)}</div>
      {session && !total && activeCourseId && <p>当前课程没有待练的新卡片。可以选择其他课程，或从教程目录加入指定内容。</p>}
      <UiButton variant="outline" onClick={() => setView({ name: "courses" })}>从教程目录选择</UiButton>
    </div>}
  </section>;
}
