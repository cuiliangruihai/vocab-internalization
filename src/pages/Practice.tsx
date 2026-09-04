import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, BookOpenCheck, Check, CircleAlert, Mic, RotateCcw, Sparkles, Volume2 } from "lucide-react";
import { request } from "../api/client";
import { BackButton } from "../components/ui";
import { NeoButton } from "../components/neo";
import { WordCardModal } from "../components/WordCardModal";
import { skillLabels } from "../constants";
import { playAudioUrl } from "../lib/audio";
import type { Item, ListeningAudio, PracticeResult, PracticeTask, View } from "../types";

function splitByTarget(sentence: string | null | undefined, target: string) {
  const cleanSentence = (sentence ?? "").trim();
  const cleanTarget = target.trim();
  if (!cleanSentence || !cleanTarget) return null;

  const index = cleanSentence.toLowerCase().indexOf(cleanTarget.toLowerCase());
  if (index < 0) return null;

  return {
    before: cleanSentence.slice(0, index),
    target: cleanSentence.slice(index, index + cleanTarget.length),
    after: cleanSentence.slice(index + cleanTarget.length),
  };
}

function renderSentencePart(text: string) {
  if (!text) return null;
  return text.split(/(\s+)/).map((part, index) => {
    if (!part) return null;
    if (/^\s+$/.test(part)) return <span key={index} className="cloze-space" />;
    return <span key={index} className="cloze-token">{part}</span>;
  });
}

function goalKey(task: PracticeTask) {
  return `${task.item_id}:${task.skill}`;
}

function answersMatch(value: string, expected: string) {
  return value.trim().toLowerCase().replace(/\s+/g, " ") === expected.trim().toLowerCase().replace(/\s+/g, " ");
}

export function Practice({ view, setView, flash }: { view: Extract<View, { name: "practice" }>; setView: (view: View) => void; flash: (message: string) => void }) {
  const [tasks, setTasks] = useState<PracticeTask[]>(view.tasks ?? []);
  const [index, setIndex] = useState(0);
  const [answer, setAnswer] = useState("");
  const [revealed, setRevealed] = useState(false);
  const [taskAudio, setTaskAudio] = useState<ListeningAudio | null>(null);
  const [audioLoading, setAudioLoading] = useState(false);
  const [audioError, setAudioError] = useState("");
  const [resultsByTask, setResultsByTask] = useState<Record<string, PracticeResult>>({});
  const [retypeAnswer, setRetypeAnswer] = useState("");
  const [showSpellingHint, setShowSpellingHint] = useState(false);
  const [taskItem, setTaskItem] = useState<Item | null>(null);
  const [wordCardItem, setWordCardItem] = useState<Item | null>(null);
  const [boostingSkill, setBoostingSkill] = useState<string | null>(null);
  const [completedGoals, setCompletedGoals] = useState<Set<string>>(() => new Set());
  const autoNextTimer = useRef<number | null>(null);
  const audioRequestSeq = useRef(0);
  const sourceAudioRef = useRef<HTMLAudioElement | null>(null);
  const originalGoalKeys = useRef<string[]>([]);
  const retypeCardShown = useRef<string | null>(null);
  const spellingInputRef = useRef<HTMLInputElement>(null);
  const usageInputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!view.tasks && view.itemId) {
      request<{ tasks: PracticeTask[] }>(`/items/${view.itemId}/practice`, { method: "POST" }).then((data) => setTasks(data.tasks));
    }
  }, [view.itemId, view.tasks]);

  useEffect(() => {
    if (!tasks.length || originalGoalKeys.current.length) return;
    originalGoalKeys.current = Array.from(new Set(tasks.map(goalKey)));
  }, [tasks]);

  const task = tasks[index];
  const result = task ? resultsByTask[task.id] ?? null : null;
  const goalCount = originalGoalKeys.current.length || tasks.length;
  const completedGoalCount = completedGoals.size;
  const progress = useMemo(() => (goalCount ? Math.round((completedGoalCount / goalCount) * 100) : 0), [completedGoalCount, goalCount]);
  const spellingExampleSentence = task?.task_type === "spelling_input"
    ? task.example_sentence?.trim() || ""
    : "";
  const spellingExampleCloze = task?.task_type === "spelling_input"
    ? splitByTarget(spellingExampleSentence, task.correct_answer)
    : null;
  const hasMatchingSpellingExample = Boolean(spellingExampleCloze);
  const spellingCloze = task?.task_type === "spelling_input"
    ? spellingExampleCloze ?? { before: "Please spell the word ", target: task.correct_answer, after: "." }
    : null;
  const spellingPromptLabel = hasMatchingSpellingExample && task?.example_translation ? "例句翻译" : "中文释义";
  const spellingPrompt = hasMatchingSpellingExample && task?.example_translation
    ? task.example_translation
    : task?.prompt || "";

  async function loadTaskAudio(targetTask: PracticeTask, autoPlay = true, force = false) {
    const requestId = audioRequestSeq.current + 1;
    audioRequestSeq.current = requestId;
    setTaskAudio(null);
    setAudioError("");
    setAudioLoading(true);
    try {
      const audio = await request<ListeningAudio>(`/items/${targetTask.item_id}/audio/listening${force ? "?force=true" : ""}`, { method: "POST" });
      if (audioRequestSeq.current !== requestId) return;
      setTaskAudio(audio);
      if (autoPlay) window.setTimeout(() => playAudioUrl(audio.audio_url).catch(() => setAudioError("小米 TTS 音频播放失败")), 80);
    } catch (error) {
      if (audioRequestSeq.current !== requestId) return;
      setAudioError(error instanceof Error ? error.message : "小米 TTS 音频生成失败");
    } finally {
      if (audioRequestSeq.current === requestId) setAudioLoading(false);
    }
  }

  function playSourceTaskAudio() {
    const audio = sourceAudioRef.current;
    if (!audio) return;
    const startRatio = task?.source_start_ratio ?? 0;
    if (audio.duration && Number.isFinite(audio.duration)) audio.currentTime = audio.duration * startRatio;
    audio.play().catch(() => setAudioError("播客原声播放失败"));
  }

  function regenerateTaskAudio() {
    if (!task || audioLoading) return;
    loadTaskAudio(task, true, true);
  }

  async function queueRetryTask(failedTask: PracticeTask) {
    try {
      const data = await request<{ tasks: PracticeTask[] }>(`/items/${failedTask.item_id}/practice`, { method: "POST" });
      const retryTask = data.tasks.find((item) => item.skill === failedTask.skill);
      if (!retryTask) return;
      setTasks((current) => (
        current.some((item) => item.id === retryTask.id)
          ? current
          : [...current, retryTask]
      ));
    } catch {
      // If retry task creation fails, keep the current session moving.
    }
  }

  useEffect(() => {
    return () => {
      if (autoNextTimer.current) window.clearTimeout(autoNextTimer.current);
    };
  }, []);

  useEffect(() => {
    if (!task || !["reading_choice", "listening_choice"].includes(task.task_type) || (task.task_type === "listening_choice" && task.source_audio_url)) {
      setTaskAudio(null);
      setAudioError("");
      setAudioLoading(false);
      return;
    }
    if (task.listening_audio) {
      const requestId = audioRequestSeq.current + 1;
      audioRequestSeq.current = requestId;
      setTaskAudio(task.listening_audio);
      setAudioError("");
      setAudioLoading(false);
      const timer = window.setTimeout(() => {
        if (audioRequestSeq.current === requestId) {
          playAudioUrl(task.listening_audio!.audio_url).catch(() => setAudioError("小米 TTS 音频播放失败"));
        }
      }, 0);
      return () => window.clearTimeout(timer);
    }
    loadTaskAudio(task);
  }, [task?.id]);

  useEffect(() => {
    if (!task) {
      setTaskItem(null);
      return;
    }
    setTaskItem(null);
    request<Item>(`/items/${task.item_id}`).then(setTaskItem).catch(() => {});
  }, [task?.id]);

  function clearAutoNext() {
    if (autoNextTimer.current) {
      window.clearTimeout(autoNextTimer.current);
      autoNextTimer.current = null;
    }
  }

  const needsForcedRetype = Boolean(
    result && !result.is_correct && task?.task_type === "spelling_input"
  );
  const retypeCompleted = needsForcedRetype && answersMatch(retypeAnswer, result?.correct_answer ?? "");
  const spellingInputValue = needsForcedRetype ? retypeAnswer : answer;
  const spellingHintSuffix = showSpellingHint
    ? task?.correct_answer.slice(Math.min(spellingInputValue.length, task.correct_answer.length)) ?? "" : "";

  useEffect(() => {
    if (!task) return;
    const input = task.task_type === "spelling_input"
      ? spellingInputRef.current
      : task.task_type === "usage_self_check" && !result
        ? usageInputRef.current
        : null;
    if (!input || input.disabled) return;
    const timer = window.setTimeout(() => {
      input.focus();
      if ("selectionStart" in input && typeof input.value === "string") {
        const end = input.value.length;
        input.setSelectionRange(end, end);
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, [task?.id, task?.task_type, result, needsForcedRetype]);

  function showTaskWordCard(targetTask: PracticeTask = task) {
    if (!targetTask) return;
    request<Item>(`/items/${targetTask.item_id}`).then((item) => setWordCardItem(item)).catch(() => {});
  }

  async function boostCurrentTaskSkill() {
    if (!taskItem || !task || (taskItem.skills?.[task.skill] ?? 0) >= 60 || boostingSkill) return;
    setBoostingSkill(task.skill);
    try {
      const item = await request<Item>(`/items/${taskItem.id}/skills/${task.skill}/boost`, { method: "POST" });
      setTaskItem(item);
      if (wordCardItem?.id === item.id) setWordCardItem(item);
      flash(`${skillLabels[task.skill]} 已提升到 60 分`);
    } catch (error) {
      flash(error instanceof Error ? error.message : "提升失败");
    } finally {
      setBoostingSkill(null);
    }
  }

  useEffect(() => {
    if (!task || !needsForcedRetype || !retypeCompleted || wordCardItem || retypeCardShown.current === task.id) return;
    retypeCardShown.current = task.id;
    showTaskWordCard(task);
  }, [task?.id, needsForcedRetype, retypeCompleted, wordCardItem]);

  useEffect(() => {
    if (task?.task_type !== "spelling_input" || !needsForcedRetype) {
      setShowSpellingHint(false);
      return;
    }

    function handleTabHintDown(event: KeyboardEvent) {
      if (event.key !== "Tab") return;
      event.preventDefault();
      setShowSpellingHint(true);
    }

    function handleTabHintUp(event: KeyboardEvent) {
      if (event.key !== "Tab") return;
      event.preventDefault();
      setShowSpellingHint(false);
    }

    window.addEventListener("keydown", handleTabHintDown, true);
    window.addEventListener("keyup", handleTabHintUp, true);
    return () => {
      window.removeEventListener("keydown", handleTabHintDown, true);
      window.removeEventListener("keyup", handleTabHintUp, true);
    };
  }, [task?.id, task?.task_type, needsForcedRetype]);

  useEffect(() => {
    function handleKey(e: KeyboardEvent) {
      if (wordCardItem) {
        if (task?.task_type === "speaking_self_check" && !result) {
          if (e.key === "1") { e.preventDefault(); e.stopPropagation(); submit({ self_rating: "success" }); return; }
          if (e.key === "2") { e.preventDefault(); e.stopPropagation(); submit({ self_rating: "failed" }); return; }
        }
        if (e.key === "Enter" || e.key === " " || e.code === "Space" || e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          closeWordCard();
        }
        return;
      }

      const tag = (e.target as HTMLElement).tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
        return;
      }

      if (result) {
        if ((e.key === "Enter" || e.key === " ") && !(needsForcedRetype && !retypeCompleted)) {
          e.preventDefault();
          next();
        }
        return;
      }

      if (task.task_type === "reading_choice" || task.task_type === "listening_choice") {
        if (e.key === "r" || e.key === "R") {
          e.preventDefault();
          if (task.source_audio_url) playSourceTaskAudio();
          else if (taskAudio) playAudioUrl(taskAudio.audio_url).catch(() => {});
          else loadTaskAudio(task);
          return;
        }
        const num = parseInt(e.key);
        if (num >= 1 && num <= (task.options?.length ?? 0)) {
          e.preventDefault();
          submit({ user_answer: task.options![num - 1] });
        } else if (e.key === "Enter" || e.key === " " || e.code === "Space") {
          e.preventDefault();
          submit({ user_answer: "__unknown__" });
        }
        return;
      }

      if (task.task_type === "spelling_input") {
        if (e.key === "Enter") {
          e.preventDefault();
          submit({ user_answer: answer.trim() ? answer : "" });
        }
        return;
      }

      if (task.task_type === "speaking_self_check") {
        if (!revealed && (e.key === " " || e.code === "Space" || e.key === "Enter")) {
          e.preventDefault();
          setRevealed(true);
          request<Item>(`/items/${task.item_id}`).then((item) => setWordCardItem(item)).catch(() => {});
          return;
        }
        if (wordCardItem && !result) {
          if (e.key === "1") { e.preventDefault(); submit({ self_rating: "success" }); }
          if (e.key === "2") { e.preventDefault(); submit({ self_rating: "failed" }); }
        }
        return;
      }

      if (task.task_type === "usage_self_check") {
        if (!revealed && e.key === "Enter" && answer.trim()) {
          e.preventDefault();
          setRevealed(true);
          return;
        }
        if (revealed) {
          if (e.key === "1") { e.preventDefault(); submit({ user_answer: answer, self_rating: "success" }); }
          if (e.key === "2") { e.preventDefault(); submit({ user_answer: answer, self_rating: "almost" }); }
          if (e.key === "3") { e.preventDefault(); submit({ user_answer: answer, self_rating: "failed" }); }
        }
        return;
      }
    }

    window.addEventListener("keydown", handleKey, true);
    return () => window.removeEventListener("keydown", handleKey, true);
  }, [task, result, revealed, wordCardItem, taskAudio, answer, retypeCompleted, needsForcedRetype]);

  async function submit(payload: { user_answer?: string; self_rating?: string }) {
    if (!task || result) return;
    setShowSpellingHint(false);
    const data = await request<PracticeResult>(`/practice/${task.id}/submit`, {
      method: "POST",
      body: JSON.stringify(payload)
    });
    setResultsByTask((prev) => ({ ...prev, [task.id]: data }));
    if (data.is_correct) {
      setCompletedGoals((prev) => {
        const next = new Set(prev);
        next.add(goalKey(task));
        return next;
      });
    } else {
      await queueRetryTask(task);
    }
    if (task.task_type !== "speaking_self_check" && !(task.task_type === "spelling_input" && !data.is_correct)) {
      showTaskWordCard(task);
    }
  }

  function needsRememberConfirmation() {
    return Boolean(result && !result.is_correct && result.self_rating !== "almost");
  }

  function closeWordCard() {
    setWordCardItem(null);
    if (needsForcedRetype && !retypeCompleted) return;
    next();
  }

  function next() {
    clearAutoNext();
    retypeCardShown.current = null;
    setAnswer("");
    setRevealed(false);
    setRetypeAnswer("");
    setShowSpellingHint(false);
    setWordCardItem(null);
    setTaskAudio(null);
    setAudioError("");
    setAudioLoading(false);
    if (index + 1 >= tasks.length) {
      flash("本轮练习完成");
      setView(view.itemId ? { name: "detail", id: view.itemId } : { name: "dashboard" });
    } else {
      setIndex((value) => value + 1);
    }
  }

  function previous() {
    clearAutoNext();
    retypeCardShown.current = null;
    if (index === 0) return;
    setAnswer("");
    setRevealed(false);
    setRetypeAnswer("");
    setShowSpellingHint(false);
    setWordCardItem(null);
    setTaskAudio(null);
    setAudioError("");
    setAudioLoading(false);
    setIndex((value) => Math.max(0, value - 1));
  }

  if (!task) {
    return (
      <section className="mx-auto max-w-3xl px-4 py-8">
        <BackButton onClick={() => setView({ name: "dashboard" })} />
        <div className="border-4 border-neo-black bg-white p-8 text-center font-black text-neo-black/60 shadow-neo">当前没有到期练习</div>
      </section>
    );
  }

  return (
    <section className="mx-auto max-w-3xl px-4 py-8">
      <BackButton onClick={() => setView({ name: "dashboard" })} />
      <div className="border-4 border-neo-black bg-white p-4 shadow-neo md:p-6">
        <div className="mb-4 h-4 border-4 border-neo-black bg-white">
          <div className="h-full bg-neo-accent transition-all" style={{ width: `${progress}%` }} />
        </div>
        <div className="mb-6 flex items-center justify-between gap-4">
          <p className="font-black text-neo-black/70">{skillLabels[task.skill]} · 已记住 {completedGoalCount} / {goalCount}</p>
          <div className="flex items-center gap-2">
            {taskItem && (taskItem.skills?.[task.skill] ?? 0) < 60 && (
              <NeoButton
                variant="outline"
                size="sm"
                onClick={boostCurrentTaskSkill}
                disabled={boostingSkill !== null}
                title={`将${skillLabels[task.skill]}提升到 60 分`}
              >
                <Sparkles size={15} />
                {boostingSkill === task.skill ? "处理中" : "当前维度到 60"}
              </NeoButton>
            )}
            <NeoButton variant="outline" size="sm" onClick={previous} disabled={index === 0}>
              <ArrowLeft size={17} />
              上一个
            </NeoButton>
          </div>
        </div>

        {task.task_type === "reading_choice" && (
          <div className="flex flex-col gap-5">
            <h1 className="text-2xl font-black md:text-3xl">{task.prompt}</h1>
            <div className="flex flex-wrap items-center gap-3">
              <NeoButton
                variant="outline"
                size="sm"
                onClick={() => {
                  if (taskAudio) playAudioUrl(taskAudio.audio_url).catch(() => setAudioError("小米 TTS 音频播放失败"));
                  else loadTaskAudio(task);
                }}
                disabled={Boolean(result) || audioLoading}
              >
                <Volume2 size={18} />
                {audioLoading ? "生成小米 TTS 中..." : taskAudio ? "重播" : "重试生成"}
              </NeoButton>
              <NeoButton variant="outline" size="sm" onClick={regenerateTaskAudio} disabled={audioLoading}>
                <RotateCcw size={18} />
                重新生成
              </NeoButton>
              <span className="text-sm font-bold text-neo-black/60">
                {taskAudio
                  ? taskAudio.cached
                    ? "已使用小米 TTS 保存音频"
                    : "已生成并保存小米 TTS 音频"
                  : audioError || "正在检查小米 TTS 音频"}
              </span>
            </div>
            <div className="flex flex-col gap-3">
              {task.options?.map((option, i) => (
                <button
                  key={option}
                  disabled={Boolean(result)}
                  onClick={() => submit({ user_answer: option })}
                  className="flex items-center gap-3 border-4 border-neo-black bg-white px-4 py-3 text-left font-black shadow-neo-sm transition-all active:translate-x-1 active:translate-y-1 active:shadow-none disabled:opacity-50"
                >
                  <kbd className="border-2 border-neo-black/20 bg-neo-cream px-2 py-0.5 text-xs">{i + 1}</kbd>
                  {option}
                </button>
              ))}
              <button
                className="unknown-choice flex items-center gap-3 border-4 border-neo-black bg-neo-muted px-4 py-3 text-left font-black shadow-neo-sm transition-all active:translate-x-1 active:translate-y-1 active:shadow-none disabled:opacity-50"
                disabled={Boolean(result)}
                onClick={() => submit({ user_answer: "__unknown__" })}
              >
                <kbd className="border-2 border-neo-black/20 bg-white px-2 py-0.5 text-xs">Enter / Space</kbd>
                <CircleAlert size={18} />
                不知道
              </button>
            </div>
          </div>
        )}

        {task.task_type === "listening_choice" && (
          <div className="flex flex-col items-center gap-5 text-center">
            <div className="flex h-20 w-20 items-center justify-center border-4 border-neo-black bg-neo-secondary shadow-neo-sm">
              <Volume2 size={34} />
            </div>
            <h1 className="text-2xl font-black md:text-3xl">请选择你听到内容的中文意思</h1>
            {task.source_audio_url ? <div className="w-full border-4 border-neo-black bg-neo-cream p-4 text-left shadow-neo-sm">
              <p className="mb-2 font-black text-neo-black/70">播客原声{task.source_sentence ? " · 当前句" : ""}</p>
              <audio
                ref={sourceAudioRef}
                className="w-full"
                controls
                preload="metadata"
                src={task.source_audio_url}
                onLoadedMetadata={(event) => {
                  const startRatio = task.source_start_ratio ?? 0;
                  if (event.currentTarget.duration && startRatio) event.currentTarget.currentTime = event.currentTarget.duration * startRatio;
                }}
              />
              {result && task.source_sentence ? <div className="mt-3 border-t-2 border-neo-black/10 pt-3">
                <p className="font-bold text-neo-black/70">原句：{task.source_sentence}</p>
                {task.source_translation ? <p className="mt-1 font-bold text-neo-black/55">{task.source_translation}</p> : null}
              </div> : null}
              <NeoButton className="mt-3" size="sm" onClick={playSourceTaskAudio} disabled={Boolean(result)}><Volume2 size={17}/>从当前句播放</NeoButton>
            </div> : <>
              <div className="flex flex-wrap items-center justify-center gap-3">
                <NeoButton
                  onClick={() => {
                    if (taskAudio) playAudioUrl(taskAudio.audio_url).catch(() => setAudioError("小米 TTS 音频播放失败"));
                    else loadTaskAudio(task);
                  }}
                  disabled={Boolean(result) || audioLoading}
                >
                  <Volume2 size={18} />
                  {audioLoading ? "生成音频中..." : taskAudio ? "播放" : "重试生成"}
                </NeoButton>
                <NeoButton variant="outline" onClick={regenerateTaskAudio} disabled={audioLoading}>
                  <RotateCcw size={18} />
                  重新生成
                </NeoButton>
              </div>
              <p className="text-sm font-bold text-neo-black/60">
                {taskAudio
                  ? taskAudio.cached
                    ? "已使用保存音频"
                    : "已生成并保存音频"
                  : audioError || "正在检查小米 TTS 音频缓存"}
              </p>
            </>}
            <div className="flex w-full flex-col gap-3">
              {task.options?.map((option, i) => (
                <button
                  key={option}
                  disabled={Boolean(result)}
                  onClick={() => submit({ user_answer: option })}
                  className="flex items-center gap-3 border-4 border-neo-black bg-white px-4 py-3 text-left font-black shadow-neo-sm transition-all active:translate-x-1 active:translate-y-1 active:shadow-none disabled:opacity-50"
                >
                  <kbd className="border-2 border-neo-black/20 bg-neo-cream px-2 py-0.5 text-xs">{i + 1}</kbd>
                  {option}
                </button>
              ))}
              <button
                className="unknown-choice flex items-center gap-3 border-4 border-neo-black bg-neo-muted px-4 py-3 text-left font-black shadow-neo-sm transition-all active:translate-x-1 active:translate-y-1 active:shadow-none disabled:opacity-50"
                disabled={Boolean(result)}
                onClick={() => submit({ user_answer: "__unknown__" })}
              >
                <kbd className="border-2 border-neo-black/20 bg-white px-2 py-0.5 text-xs">Enter / Space</kbd>
                <CircleAlert size={18} />
                不知道
              </button>
            </div>
          </div>
        )}

        {task.task_type === "spelling_input" && (
          <div className="flex flex-col items-center gap-6">
            <div className="spelling-prompt text-center">
              <span className="mb-2 block font-black uppercase tracking-widest text-neo-black/70">{spellingPromptLabel}</span>
              <h1 className="text-2xl font-black md:text-3xl">{spellingPrompt}</h1>
            </div>
            <div className="cloze-sentence" aria-label="英文句子填空">
              {renderSentencePart(spellingCloze?.before ?? "")}
              <span className="cloze-answer-slot">
                <span
                  className={
                    needsForcedRetype
                      ? retypeCompleted
                        ? "cloze-display cloze-display-ok"
                        : "cloze-display cloze-display-bad"
                      : result
                        ? result.is_correct
                          ? "cloze-display cloze-display-ok"
                          : "cloze-display cloze-display-bad"
                        : "cloze-display"
                  }
                >
                  <span>{spellingInputValue}</span>
                  {spellingHintSuffix && <span className="cloze-ghost">{spellingHintSuffix}</span>}
                </span>
                <input
                  ref={spellingInputRef}
                  value={spellingInputValue}
                  onChange={(event) => {
                    if (needsForcedRetype) {
                      const value = event.target.value;
                      setRetypeAnswer(value);
                      if (answersMatch(value, result?.correct_answer ?? "") && retypeCardShown.current !== task.id) {
                        retypeCardShown.current = task.id;
                        showTaskWordCard(task);
                      }
                    } else {
                      setAnswer(event.target.value);
                    }
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Tab") {
                      event.preventDefault();
                      setShowSpellingHint(needsForcedRetype);
                      return;
                    }
                    if (event.key === "Enter") {
                      event.preventDefault();
                      if (!result) submit({ user_answer: answer.trim() ? answer : "" });
                      if (needsForcedRetype && retypeCompleted) showTaskWordCard(task);
                    }
                  }}
                  onKeyUp={(event) => {
                    if (event.key === "Tab") {
                      event.preventDefault();
                      setShowSpellingHint(false);
                    }
                  }}
                  onBlur={() => setShowSpellingHint(false)}
                  disabled={Boolean(result) && !needsForcedRetype}
                  autoFocus
                  size={Math.max(6, spellingCloze?.target.length ?? task.correct_answer.length)}
                  aria-label="请输入缺失的英文"
                  placeholder=""
                  className={
                    needsForcedRetype
                      ? retypeCompleted
                        ? "cloze-answer-ok"
                        : "cloze-answer-bad"
                      : result
                        ? result.is_correct
                          ? "cloze-answer-ok"
                          : "cloze-answer-bad"
                        : ""
                  }
                />
              </span>
              {renderSentencePart(spellingCloze?.after ?? "")}
            </div>
            <div className="grid w-full max-w-xl grid-cols-2 gap-3">
              {!result ? (
                <>
                  <NeoButton onClick={() => submit({ user_answer: answer })} disabled={!answer.trim()}>
                    <Check size={18} />
                    提交
                  </NeoButton>
                  <NeoButton variant="outline" onClick={() => submit({ user_answer: "" })}>
                    <CircleAlert size={18} />
                    不会
                  </NeoButton>
                </>
              ) : (
                <NeoButton className="col-span-2" onClick={next} disabled={needsForcedRetype && !retypeCompleted}>
                  <RotateCcw size={18} />
                  {needsForcedRetype ? (retypeCompleted ? "下一题" : "在原位置打一遍正确答案") : "下一题"}
                </NeoButton>
              )}
            </div>
          </div>
        )}

        {task.task_type === "speaking_self_check" && (
          <div className="flex flex-col items-center gap-5 text-center">
            <div className="flex h-20 w-20 items-center justify-center border-4 border-neo-black bg-neo-secondary shadow-neo-sm">
              <Mic size={34} />
            </div>
            <h1 className="text-2xl font-black md:text-3xl">{task.prompt}</h1>
            <p className="font-bold text-neo-black/60">请先说出英文</p>
            {!revealed ? (
              <NeoButton onClick={() => {
                setRevealed(true);
                request<Item>(`/items/${task.item_id}`).then((item) => setWordCardItem(item)).catch(() => {});
              }}>显示答案</NeoButton>
            ) : (
              <div className="border-4 border-neo-black bg-neo-secondary p-4 text-2xl font-black shadow-neo-sm">{task.correct_answer}</div>
            )}
          </div>
        )}

        {task.task_type === "usage_self_check" && (
          <div className="flex flex-col gap-5">
            <h1 className="text-2xl font-black md:text-3xl">{task.prompt}</h1>
            <label className="answer-input usage-input flex flex-col gap-2">
              <span className="font-black uppercase tracking-widest text-neo-black/70">请造一个英文句子</span>
              <textarea
                ref={usageInputRef}
                value={answer}
                onChange={(event) => setAnswer(event.target.value)}
                disabled={Boolean(result)}
                autoFocus
                className="min-h-[120px] w-full border-4 border-neo-black bg-white px-4 py-3 font-bold text-neo-black outline-none focus:bg-neo-secondary focus:shadow-neo-sm"
              />
            </label>
            {!revealed ? (
              <NeoButton onClick={() => setRevealed(true)} disabled={!answer.trim()}>
                <Check size={18} />
                完成造句
              </NeoButton>
            ) : (
              <>
                <div className="border-4 border-neo-black bg-neo-secondary p-4 font-black shadow-neo-sm">目标表达：{task.correct_answer}</div>
                <div className="grid grid-cols-3 gap-3">
                  <NeoButton disabled={Boolean(result)} onClick={() => submit({ user_answer: answer, self_rating: "success" })}>
                    <kbd className="border-2 border-neo-black/20 bg-neo-cream px-2 py-0.5 text-xs">1</kbd>用得自然
                  </NeoButton>
                  <NeoButton variant="outline" disabled={Boolean(result)} onClick={() => submit({ user_answer: answer, self_rating: "almost" })}>
                    <kbd className="border-2 border-neo-black/20 bg-neo-cream px-2 py-0.5 text-xs">2</kbd>基本可用
                  </NeoButton>
                  <NeoButton variant="outline" disabled={Boolean(result)} onClick={() => submit({ user_answer: answer, self_rating: "failed" })}>
                    <kbd className="border-2 border-neo-black/20 bg-neo-cream px-2 py-0.5 text-xs">3</kbd>不会使用
                  </NeoButton>
                </div>
              </>
            )}
          </div>
        )}

        {result && task.task_type !== "spelling_input" && (
          <div className={`mt-4 border-4 border-neo-black p-4 shadow-neo-sm ${needsRememberConfirmation() ? "bg-neo-secondary" : "bg-neo-cream"}`}>
            <div className="mb-4 grid gap-4 md:grid-cols-2">
              <div>
                <strong className="mb-1 block text-lg font-black">{result.feedback}</strong>
                <span className="block font-bold text-neo-black/70">答案：{result.correct_answer}</span>
                {needsRememberConfirmation() && !needsForcedRetype && <small className="block font-bold text-neo-black/60">请先看一遍答案，确认这次已经记住，再继续下一题。</small>}
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div className="border-4 border-neo-black bg-white p-2 text-center">
                  <span className="block text-xs font-black uppercase tracking-widest text-neo-black/60">表现分</span>
                  <strong className="text-xl font-black">{result.score_change > 0 ? "+" : ""}{result.score_change}</strong>
                </div>
                <div className="border-4 border-neo-black bg-white p-2 text-center">
                  <span className="block text-xs font-black uppercase tracking-widest text-neo-black/60">稳定度</span>
                  <strong className="text-xl font-black">{result.stability_change > 0 ? "+" : ""}{result.stability_change}</strong>
                </div>
                <div className="border-4 border-neo-black bg-white p-2 text-center">
                  <span className="block text-xs font-black uppercase tracking-widest text-neo-black/60">间隔</span>
                  <strong className="text-xl font-black">{result.interval_qualified ? "有效" : "未到期"}</strong>
                </div>
              </div>
            </div>
            <NeoButton onClick={next} disabled={needsForcedRetype && !retypeCompleted}>
              <RotateCcw size={18} />
              {needsForcedRetype ? (retypeCompleted ? "下一题" : "请先输入正确答案") : needsRememberConfirmation() ? "我记住了，再继续" : "下一题"}
            </NeoButton>
          </div>
        )}

        {task.word_book && !["listening_choice", "spelling_input", "speaking_self_check"].includes(task.task_type) && (
          <div className="mt-5 flex items-center gap-3 border-4 border-neo-black bg-neo-cream p-4 shadow-neo-sm">
            <BookOpenCheck size={18} />
            <div>
              <strong className="block">{task.item_text ?? task.correct_answer}</strong>
              <span className="text-sm font-bold text-neo-black/70">来自 {task.word_book.name}{task.word_book.is_active ? " · 当前词书学习中" : ""}</span>
            </div>
          </div>
        )}
      </div>

      {wordCardItem && <WordCardModal
        item={wordCardItem}
        onClose={closeWordCard}
        onItemChange={(nextItem) => {
          setWordCardItem(nextItem);
          setTaskItem((current) => current?.id === nextItem.id ? nextItem : current);
        }}
        autoPlayAudio
        closeLabel="我记住了，继续"
        footer={task?.task_type === "speaking_self_check" && !result ? <div className="grid grid-cols-2 gap-3">
          <NeoButton onClick={() => submit({ self_rating: "success" })}>
            <kbd className="border-2 border-neo-black/20 bg-neo-cream px-2 py-0.5 text-xs">1</kbd>会
          </NeoButton>
          <NeoButton variant="outline" onClick={() => submit({ self_rating: "failed" })}>
            <kbd className="border-2 border-neo-black/20 bg-neo-cream px-2 py-0.5 text-xs">2</kbd>不会
          </NeoButton>
        </div> : undefined}
      />}
    </section>
  );
}
