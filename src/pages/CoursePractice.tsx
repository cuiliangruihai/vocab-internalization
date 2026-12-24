import { useEffect, useRef, useState } from "react";
import { ArrowRight, BookOpenText, Check, RotateCcw, X } from "lucide-react";
import { request } from "../api/client";
import { BackButton } from "../components/ui";
import { UiButton } from "../components/primitives";
import { ProgressMeter } from "../components/progress/ProgressMeter";
import { getOfflineCoursePracticeCard } from "../lib/offlineCourseCatalog";
import { isPwaRuntimeEnabled, loadOfflineCoursePracticeSnapshot, saveCoursePracticeSnapshot } from "../lib/pwaRuntime";
import { getSyncSession, subscribeSyncSession } from "../lib/syncSession";
import type { CoursePracticeCard, CoursePracticeResult, CoursePracticeSession, CoursePracticeSnapshot, View } from "../types";
import "./course-practice.css";

export function CoursePractice({ view, setView }: { view: Extract<View, { name: "coursePractice" }>; setView: (view: View) => void }) {
  const [session, setSession] = useState<CoursePracticeSession | null>(null);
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
  const loadedAccountId = useRef(getSyncSession()?.user.id ?? null);
  const submitLock = useRef(false);
  const questionRef = useRef<HTMLHeadingElement>(null);
  const task = queue[0];

  async function load(courseId?: string) {
    const sequence = ++loadSequence.current;
    const accountId = getSyncSession()?.user.id ?? null;
    setLoading(true);
    setActiveCourseId(courseId);
    setError("");
    try {
      const data = await request<CoursePracticeSession>("/learning/course-tasks/practice", {
        method: "POST",
        body: JSON.stringify({ course_id: courseId, include_offline_materials: isPwaRuntimeEnabled() }),
      });
      if (sequence !== loadSequence.current) return;
      if ((getSyncSession()?.user.id ?? null) !== accountId) {
        throw new Error("同步账户已切换，请重新载入课程练习");
      }
      loadedAccountId.current = accountId;
      setSession(data);
      setQueue(data.tasks);
      setTotal(data.tasks.length);
      setCompleted(0);
      setResult(null);
      setSelected("");
      setShowHint(false);
    } catch (error) {
      if (sequence !== loadSequence.current) return;
      const snapshot = await loadOfflineCoursePracticeSnapshot(courseId);
      if (sequence !== loadSequence.current) return;
      if (snapshot) {
        loadedAccountId.current = getSyncSession()?.user.id ?? null;
        setSession(snapshot.session);
        setQueue(snapshot.queue);
        setTotal(snapshot.total);
        setCompleted(snapshot.completed);
        setResult(snapshot.result);
        setSelected(snapshot.selected);
        setActiveCourseId(snapshot.activeCourseId);
        setShowHint(false);
        setError("");
      } else {
        setError(error instanceof Error ? error.message : "课程练习加载失败");
      }
    } finally {
      if (sequence === loadSequence.current) setLoading(false);
    }
  }
  useEffect(() => subscribeSyncSession(() => {
    const accountId = getSyncSession()?.user.id ?? null;
    if (accountId === loadedAccountId.current) return;
    loadedAccountId.current = accountId;
    loadSequence.current += 1;
    setSession(null);
    setQueue([]);
    setTotal(0);
    setCompleted(0);
    setResult(null);
    setSelected("");
    setError("同步账户已切换，请重新载入课程练习");
    setLoading(false);
  }), []);
  useEffect(() => { void load(view.courseId); return () => { loadSequence.current += 1; }; }, [view.courseId]);

  async function submit(answer: string) {
    if (!task || result || submitLock.current) return;
    const accountId = loadedAccountId.current;
    if ((getSyncSession()?.user.id ?? null) !== accountId) {
      setError("同步账户已切换，请重新载入课程练习");
      return;
    }
    submitLock.current = true;
    setSaving(true);
    setError("");
    try {
      const snapshot: CoursePracticeSnapshot | null = session ? {
        session,
        queue,
        total,
        completed,
        result,
        selected,
        activeCourseId,
      } : null;
      const offlineCourseTask = getOfflineCoursePracticeCard(task);
      const response = await request<CoursePracticeResult>(`/learning/course-tasks/practice/${task.id}/submit`, {
        method: "POST",
        body: JSON.stringify({ user_answer: answer }),
        ...(offlineCourseTask && snapshot
          ? { offlineCourseTask, offlineCourseSnapshot: snapshot, offlineCourseAccountId: accountId }
          : {}),
      });
      if ((getSyncSession()?.user.id ?? null) !== accountId) {
        throw new Error("同步账户已切换，请重新载入课程练习");
      }
      const nextCompleted = response.correct ? completed + 1 : completed;
      setSelected(answer);
      setResult(response);
      if (response.correct) setCompleted(nextCompleted);
      if (response.offline_saved && snapshot) {
        await saveCoursePracticeSnapshot({ ...snapshot, completed: nextCompleted, result: response, selected: answer });
      }
    } catch (error) { setError(error instanceof Error ? error.message : "答案保存失败，请重试"); }
    finally { submitLock.current = false; setSaving(false); }
  }

  function next() {
    if (!result || !task) return;
    const nextQueue = result.correct ? queue.slice(1) : [...queue.slice(1), task];
    setQueue(nextQueue);
    if (session && result.offline_saved) {
      void saveCoursePracticeSnapshot({ session, queue: nextQueue, total, completed, result: null, selected: "", activeCourseId });
    }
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
    <div className="course-practice-topbar">
      <BackButton onClick={() => setView({ name: "dashboard" })} />
      <span className="course-practice-session-label">COURSE PRACTICE</span>
    </div>
    {error && <div className="course-task-error" role="alert"><span>{error}</span><button type="button" disabled={loading || saving} onClick={() => void load(view.courseId)}>重新载入练习</button></div>}
    {loading ? <p className="course-practice-loading" role="status">正在准备课程知识卡…</p> : task ? <article className="course-memory-card" aria-label="课程知识卡">
      <header><span>{task.course_title} · 选择题</span><span>本轮 {completed} / {total} 张</span></header>
      <ProgressMeter label="课程知识卡完成进度" value={completed} max={total} compact />
      {(task.is_new || showHint) && !result && <section className="course-memory-study" aria-label="本次积累的知识点"><p>{task.is_new ? "新知识点" : "复习提示"}</p><h2>{task.title}</h2><p>{task.study_hint}</p></section>}
      {!task.is_new && !showHint && !result && <button type="button" className="course-task-button course-memory-hint-trigger" onClick={() => setShowHint(true)}>看提示</button>}
      <h1 ref={questionRef} tabIndex={-1}>选出正确答案</h1>
      <p className="course-memory-prompt">{task.prompt}</p>
      <div className="course-memory-options" role="group" aria-label="课程题目选项">
        {task.options.map((option, index) => {
          const isCorrectOption = Boolean(result && option === result.correct_answer);
          const isWrongSelected = Boolean(result && !isCorrectOption && selected === option);
          const isMuted = Boolean(result && !isCorrectOption && !isWrongSelected);
          const stateClass = isCorrectOption ? "is-correct" : isWrongSelected ? "is-incorrect" : isMuted ? "is-muted" : "";
          return <button type="button" key={option} disabled={saving || Boolean(result)}
            className={`practice-answer-option ${stateClass}`.trim()}
            aria-pressed={selected === option} onClick={() => void submit(option)}>
            <span className="course-memory-option-key" aria-hidden="true">{String.fromCharCode(65 + index)}</span>
            <span className="course-memory-option-text">{option}</span>
            {isCorrectOption && <Check className="course-memory-option-mark" size={16} aria-hidden="true" />}
            {isWrongSelected && <X className="course-memory-option-mark" size={16} aria-hidden="true" />}
          </button>;
        })}
      </div>
      {!result && <button type="button" className="course-memory-unknown" disabled={saving} onClick={() => void submit("__unknown__")}>{saving ? "正在保存…" : "不知道"}</button>}
      {result && <section className="course-memory-feedback" aria-label="知识点讲解">
        <p role="status" className={`course-memory-status ${result.correct ? "course-memory-status--correct" : "course-memory-status--incorrect"}`}>
          {result.correct ? <Check size={18} aria-hidden="true" /> : <RotateCcw size={18} aria-hidden="true" />}
          {result.correct ? "答对了" : "再记一遍，这张卡片会再次出现"}{result.offline_saved ? "（已保存在本机，联网后同步）" : ""}
        </p>
        {!result.correct && <p className="course-memory-answer-callout">正确答案：{result.correct_answer}</p>}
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
        <BookOpenText size={22} strokeWidth={1.8} aria-hidden="true" /><span><strong>{course.title}</strong><small>{course.card_count} 张知识卡 · 按课程顺序继续</small></span><ArrowRight size={18} aria-hidden="true" />
      </button>)}</div>
      {session && !total && activeCourseId && <p>当前课程没有待练的新卡片。可以选择其他课程，或从教程目录加入指定内容。</p>}
      <UiButton variant="outline" onClick={() => setView({ name: "courses" })}>从教程目录选择</UiButton>
    </div>}
  </section>;
}
