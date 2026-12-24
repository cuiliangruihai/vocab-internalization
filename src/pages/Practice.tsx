import { LocalAudio } from "../components/LocalMedia";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Check, CircleAlert, Mic, RotateCcw, Volume2, X } from "lucide-react";
import { motion } from "framer-motion";
import { motionPresets, motionSeconds, type WordCardMotionPhase } from "../motion/presets";
import { motionTokens } from "../motion/tokens";
import { useMotionPreference } from "../motion/useMotionPreference";
import { request } from "../api/client";
import { BackButton } from "../components/ui";
import { UiButton } from "../components/primitives";
import { PracticeProgressFrame } from "../components/progress/PracticeProgressFrame";
import { PracticeGamepadDiagnostics } from "../components/PracticeGamepadDiagnostics";
import { PracticeGamepadStatus, gamepadAnswerKeys, gamepadAnswerPositions } from "../components/PracticeGamepadStatus";
import { WordCardModal } from "../components/WordCardModal";
import { PronunciationWord } from "../components/PronunciationWord";
import { playAudioUrl } from "../lib/audio";
import { splitDictionaryMeanings } from "../lib/senses";
import { skillLabels } from "../constants";
import { AnimatedNumber } from "../motion/AnimatedNumber";
import { useGamepad, type GamepadDiagnosticEntry } from "../lib/useGamepad";
import type { Item, PracticeResult, PracticeTask, PronunciationAudio, PronunciationLookup, View } from "../types";
import "./practice-gamepad.css";
import "./practice-continuity.css";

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

function renderMeaningOrigins(text: string, meaning: string) {
  const terms = Array.from(new Set(splitDictionaryMeanings(meaning))).sort((a, b) => b.length - a.length);
  if (!terms.length) return text;
  const escaped = terms.map(term => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return text.split(new RegExp(`(${escaped.join("|")})`, "g")).map((part, index) =>
    terms.includes(part) ? <span key={index} data-origin-meaning>{part}</span> : part);
}

function goalKey(task: PracticeTask) {
  return `${task.item_id}:${task.skill}`;
}

function matchingSnapshot(task: PracticeTask) {
  const item = task.word_card_item;
  if (!item || item.id !== task.item_id) return undefined;
  if (task.item_text && item.text.trim().toLowerCase() !== task.item_text.trim().toLowerCase()) return undefined;
  return item;
}

function answersMatch(value: string, expected: string) {
  return value.trim().toLowerCase().replace(/\s+/g, " ") === expected.trim().toLowerCase().replace(/\s+/g, " ");
}

function alignWordCardWithTask(item: Item, targetTask: PracticeTask): Item {
  const snapshot = matchingSnapshot(targetTask);
  const expectedText = targetTask.item_text || snapshot?.text || item.text;
  const itemMatchesTask = item.text.trim().toLowerCase() === expectedText.trim().toLowerCase();
  // Keep fresh metadata (including a completed inflection check) when it still
  // describes the prompted word. A stale task snapshot must not undo it.
  const matchingItem = itemMatchesTask ? item : snapshot;
  const meaning = targetTask.item_meaning_zh ?? (
    targetTask.skill === "reading" || targetTask.skill === "listening"
      ? targetTask.correct_answer
      : targetTask.task_type === "spelling_input" || targetTask.task_type === "speaking_self_check"
        ? targetTask.prompt
        : matchingItem?.meaning_zh ?? "待补充释义"
  );
  return {
    ...(matchingItem ?? {
      ...item,
      phonetic: undefined,
      phonetic_parts: undefined,
      senses: [],
      examples: [],
    }),
    id: targetTask.item_id,
    text: expectedText,
    meaning_zh: meaning,
    example_sentence: targetTask.example_sentence ?? matchingItem?.example_sentence,
    example_translation: targetTask.example_translation ?? matchingItem?.example_translation,
  };
}

export function Practice({ view, setView, flash }: { view: Extract<View, { name: "practice" }>; setView: (view: View) => void; flash: (message: string) => void }) {
  const reduce = useMotionPreference();
  const [roundComplete, setRoundComplete] = useState(false);
  const [settledProgress, setSettledProgress] = useState(0);
  const [wordCardPhase, setWordCardPhase] = useState<WordCardMotionPhase | null>(null);
  const [tasks, setTasks] = useState<PracticeTask[]>(view.tasks ?? []);
  const [index, setIndex] = useState(0);
  const [answer, setAnswer] = useState("");
  const [revealed, setRevealed] = useState(false);
  const [taskAudio, setTaskAudio] = useState<PronunciationAudio | null>(null);
  const [audioLoading, setAudioLoading] = useState(false);
  const [audioPlaying, setAudioPlaying] = useState(false);
  const [audioError, setAudioError] = useState("");
  const [resultsByTask, setResultsByTask] = useState<Record<string, PracticeResult>>({});
  const [retypeAnswer, setRetypeAnswer] = useState("");
  const [showSpellingHint, setShowSpellingHint] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [incompleteRoundError, setIncompleteRoundError] = useState("");
  const submittingRef = useRef(false);
  const lastSubmission = useRef<{ taskId: string; payload: { user_answer?: string; self_rating?: string } } | null>(null);
  const pendingWordCardClose = useRef(false);
  const wordCardCloseRef = useRef<(() => void) | null>(null);
  const [taskItem, setTaskItem] = useState<Item | null>(null);
  const submittedItemIds = useRef(new Set<string>());
  const detailRead = useRef<{ taskId: string; response: Promise<Item> } | null>(null);
  const [wordCardForTask, setWordCardForTask] = useState<{ taskId: string; item: Item; originElement?: HTMLElement | null; originMeaningElement?: HTMLElement | null } | null>(null);
  const [submittedAnswersByTask, setSubmittedAnswersByTask] = useState<Record<string, string>>({});
  const [completedGoals, setCompletedGoals] = useState<Set<string>>(() => new Set());
  const [gamepadDiagnostics, setGamepadDiagnostics] = useState<GamepadDiagnosticEntry[]>([]);
  const autoNextTimer = useRef<number | null>(null);
  const audioRequestSeq = useRef(0);
  const audioPlaybackController = useRef<AbortController | null>(null);
  const wordCardRequestSeq = useRef(0);
  const activeTaskId = useRef<string | null>(null);
  const practiceRef = useRef<HTMLElement>(null);
  const sourceAudioRef = useRef<HTMLAudioElement | null>(null);
  const wordCardPronunciationRef = useRef<(() => void) | null>(null);
  const originalGoalKeys = useRef<string[]>([]);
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
  const isReadingChoice = task?.task_type === "reading_choice";
  const wordCardItem = task && wordCardForTask?.taskId === task.id ? wordCardForTask.item : null;
  const wordCardReturning = Boolean(wordCardItem) && wordCardPhase === "returning";
  useEffect(() => {
    if (!wordCardItem) setWordCardPhase(null);
  }, [wordCardItem]);
  useLayoutEffect(() => {
    activeTaskId.current = task?.id ?? null;
    if (detailRead.current?.taskId !== task?.id) detailRead.current = null;
  }, [task?.id]);
  useEffect(() => {
    if (wordCardItem) return;
    const frame = requestAnimationFrame(() => {
      const target = roundComplete
        ? practiceRef.current?.querySelector<HTMLElement>(".practice-completion-return")
        : spellingInputRef.current ?? usageInputRef.current ?? practiceRef.current?.querySelector<HTMLElement>(".practice-prompt, .practice-small-label");
      if (!target) return;
      if (!target.matches("input, textarea, button")) target.tabIndex = -1;
      target.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [task?.id, roundComplete, Boolean(wordCardItem)]);

  const result = task ? resultsByTask[task.id] ?? null : null;
  const goalCount = originalGoalKeys.current.length || tasks.length;
  const completedGoalCount = completedGoals.size;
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
  const spellingPrompt = hasMatchingSpellingExample && task?.example_translation
    ? task.example_translation
    : task?.prompt || "";

  async function playTaskRecording(recording: PronunciationAudio, taskId: string) {
    const controller = audioPlaybackController.current;
    if (!controller || controller.signal.aborted || activeTaskId.current !== taskId) return;
    setAudioError("");
    const isCurrent = () => !controller.signal.aborted && activeTaskId.current === taskId;
    await playAudioUrl(recording.audio_url, {
      signal: controller.signal,
      onPlayingChange: (playing) => { if (isCurrent()) setAudioPlaying(playing); },
      onError: () => { if (isCurrent()) setAudioError("发音播放失败，点击单词重试"); },
    }).catch((error) => { if (isCurrent()) setAudioError(error instanceof Error ? error.message : "发音播放失败，请重试"); });
  }

  function replayTaskAudio() {
    if (audioLoading || submitting || result) return;
    if (taskAudio) void playTaskRecording(taskAudio, task.id);
    else void loadTaskAudio(task);
  }

  async function loadTaskAudio(targetTask: PracticeTask, autoPlay = true) {
    const requestId = audioRequestSeq.current + 1;
    audioRequestSeq.current = requestId;
    setTaskAudio(null);
    setAudioError("");
    setAudioLoading(true);
    const term = targetTask.item_text?.trim()
      || matchingSnapshot(targetTask)?.text.trim()
      || (taskItem?.id === targetTask.item_id ? taskItem.text.trim() : "");
    if (!term) {
      setAudioError("单词信息不可用，无法查询真人发音");
      setAudioLoading(false);
      return;
    }
    try {
      const pronunciation = await request<PronunciationLookup>(`/pronunciation?text=${encodeURIComponent(term)}`, { timeoutMs: 20_000 });
      if (audioRequestSeq.current !== requestId) return;
      const recording = pronunciation.phonetics[0];
      if (!recording) {
        setAudioError("词典中暂无真人发音");
        return;
      }
      setTaskAudio(recording);
      if (autoPlay) void playTaskRecording(recording, targetTask.id);
    } catch (error) {
      if (audioRequestSeq.current !== requestId) return;
      setAudioError(error instanceof Error ? error.message : "真人发音查询失败");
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

  function queueRetryTask(failedTask: PracticeTask, scoreResult: PracticeResult) {
    if (!scoreResult.retry_task_id) return;
    // Submission creates a pending retry with the same prompt and answer.
    // Keep that server task instead of starting another learning unit.
    const retryTask = { ...failedTask, id: scoreResult.retry_task_id };
    setTasks((current) => (
      current.some((item) => item.id === retryTask.id)
        ? current
        : [...current, retryTask]
    ));
  }

  useEffect(() => {
    return () => {
      if (autoNextTimer.current) window.clearTimeout(autoNextTimer.current);
      wordCardRequestSeq.current += 1;
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    audioPlaybackController.current = controller;
    setAudioPlaying(false);
    if (!task || !["reading_choice", "listening_choice"].includes(task.task_type) || (task.task_type === "listening_choice" && task.source_audio_url)) {
      setTaskAudio(null);
      setAudioError("");
      setAudioLoading(false);
    } else {
      void loadTaskAudio(task);
    }
    return () => { audioRequestSeq.current += 1; controller.abort(); };
  }, [task?.id]);

  function readTaskDetail(target: PracticeTask) {
    if (detailRead.current?.taskId === target.id) return detailRead.current.response;
    const response = request<Item>(`/items/${encodeURIComponent(target.item_id)}`).catch(error => {
      if (detailRead.current?.response === response) detailRead.current = null;
      throw error;
    });
    detailRead.current = { taskId: target.id, response };
    return response;
  }

  useEffect(() => {
    setTaskItem(null);
    // The queue includes the card. Re-read if absent, or if an earlier answer
    // in this round may have changed this item's scores (including linked skills).
    if (!task || (matchingSnapshot(task) && !submittedItemIds.current.has(task.item_id))) return;
    let active = true;
    readTaskDetail(task).then(item => {
      if (active && activeTaskId.current === task.id) setTaskItem(item);
    }).catch(() => {});
    return () => { active = false; };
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
    if (!task || !needsForcedRetype || !retypeCompleted || wordCardItem) {
      clearAutoNext();
      return;
    }

    const taskId = task.id;
    const correctAnswer = result?.correct_answer ?? "";
    clearAutoNext();
    autoNextTimer.current = window.setTimeout(() => {
      autoNextTimer.current = null;
      if (activeTaskId.current !== taskId || !answersMatch(spellingInputRef.current?.value ?? "", correctAnswer)) return;
      next();
    }, 600);
    return clearAutoNext;
  }, [task?.id, needsForcedRetype, retypeCompleted, wordCardItem, result?.correct_answer]);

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

  function showTaskWordCard(targetTask: PracticeTask = task, scoreResult: PracticeResult | null = result) {
    function cardItem(item: Item) {
      const aligned = alignWordCardWithTask(item, targetTask);
      return scoreResult ? {
        ...aligned,
        skills: {
          ...aligned.skills,
          [scoreResult.skill]: scoreResult.new_skill_score,
          ...(scoreResult.linked_skill && scoreResult.new_linked_skill_score != null
            ? { [scoreResult.linked_skill]: scoreResult.new_linked_skill_score }
            : {}),
        },
      } : aligned;
    }
    if (!targetTask || activeTaskId.current !== targetTask.id) return;
    const originElement = targetTask.task_type === "reading_choice"
      ? practiceRef.current?.querySelector<HTMLElement>(".practice-prompt .pronunciation-word > span")
      : targetTask.task_type === "spelling_input"
        ? practiceRef.current?.querySelector<HTMLElement>(".cloze-display > span:first-child")
        : targetTask.task_type === "speaking_self_check"
          ? practiceRef.current?.querySelector<HTMLElement>(".practice-speaking-answer > span")
          : null;
    const originMeaningElement = targetTask.task_type === "spelling_input"
      ? practiceRef.current?.querySelector<HTMLElement>(".spelling-prompt h1")
      : targetTask.task_type === "speaking_self_check"
        ? practiceRef.current?.querySelector<HTMLElement>(".practice-speaking-prompt")
        : scoreResult
          ? Array.from(practiceRef.current?.querySelectorAll<HTMLElement>(".practice-answer-meaning") ?? [])
            .find(element => element.textContent === scoreResult.correct_answer)
          : null;
    const available = taskItem?.id === targetTask.item_id ? taskItem : matchingSnapshot(targetTask);
    if (available) {
      setWordCardForTask({
        taskId: targetTask.id,
        item: cardItem(available),
        originElement,
        originMeaningElement,
      });
      return;
    }
    const requestId = wordCardRequestSeq.current + 1;
    wordCardRequestSeq.current = requestId;
    readTaskDetail(targetTask).then((item) => {
      if (wordCardRequestSeq.current !== requestId || activeTaskId.current !== targetTask.id) return;
      setWordCardForTask({ taskId: targetTask.id, item: cardItem(item), originElement, originMeaningElement });
    }).catch(() => {});
  }

  useEffect(() => {
    // The revealed English must be in the DOM before capturing its origin.
    if (task?.task_type === "speaking_self_check" && revealed) showTaskWordCard(task);
  }, [task?.id, revealed]);

  useEffect(() => {
    if (task?.task_type !== "spelling_input" || !needsForcedRetype || wordCardItem) {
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
  }, [task?.id, task?.task_type, needsForcedRetype, wordCardItem]);

  useEffect(() => {
    function handleKey(e: KeyboardEvent) {
      if (wordCardItem) {
        if (task?.task_type === "speaking_self_check" && !result) {
          if (e.key === "1") { e.preventDefault(); e.stopPropagation(); submit({ self_rating: "success" }); return; }
          if (e.key === "2") { e.preventDefault(); e.stopPropagation(); submit({ self_rating: "failed" }); return; }
        }
        if (e.key === "Enter" || e.key === " " || e.code === "Space") {
          // Focused modal controls keep their native keyboard activation.
          if ((e.target as HTMLElement).closest("button, a, input, textarea, select, summary")) return;
          e.preventDefault();
          e.stopPropagation();
          wordCardCloseRef.current?.();
        }
        return;
      }

      const target = e.target as HTMLElement;
      if ((e.key === "Enter" || e.key === " " || e.code === "Space") && target.closest("button, a, summary")) return;
      const tag = target.tagName;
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
          else replayTaskAudio();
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
  }, [task, result, revealed, wordCardItem, taskAudio, audioLoading, submitting, answer, retypeCompleted, needsForcedRetype]);

  async function submit(payload: { user_answer?: string; self_rating?: string }) {
    if (!task || result || submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    setSubmitError("");
    setIncompleteRoundError("");
    lastSubmission.current = { taskId: task.id, payload };
    setShowSpellingHint(false);
    try {
      const data = await request<PracticeResult>(`/practice/${task.id}/submit`, {
        method: "POST",
        body: JSON.stringify(payload),
        offlinePracticeTask: task,
      });
      if (!data.offline_saved) submittedItemIds.current.add(task.item_id);
      if (task.task_type === "reading_choice" || task.task_type === "listening_choice") {
        setSubmittedAnswersByTask((prev) => ({ ...prev, [task.id]: payload.user_answer ?? "" }));
      }
      setResultsByTask((prev) => ({ ...prev, [task.id]: data }));
      if (data.is_correct) {
        setCompletedGoals((prev) => {
          const next = new Set(prev);
          next.add(goalKey(task));
          return next;
        });
      } else if (data.retry_required) {
        queueRetryTask(task, data);
      }
      if (task.task_type !== "speaking_self_check") {
        showTaskWordCard(task, data);
      }
    } catch (error) {
      setSubmitError(error instanceof Error ? error.message : "提交失败，请重试");
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  function closeWordCard() {
    if (submittingRef.current) {
      pendingWordCardClose.current = true;
      return;
    }
    pendingWordCardClose.current = false;
    setWordCardForTask(null);
    if (!result) {
      setRevealed(false);
      return;
    }
    if (needsForcedRetype && !retypeCompleted) return;
    next();
  }

  function next() {
    if (!result || submittingRef.current) return;
    if (index + 1 >= tasks.length && completedGoalCount < goalCount) {
      setIncompleteRoundError("本轮还有未完成的练习，请返回今日任务继续。");
      return;
    }
    setIncompleteRoundError("");
    setSubmitError("");
    clearAutoNext();
    wordCardRequestSeq.current += 1;
    setAnswer("");
    setRevealed(false);
    setRetypeAnswer("");
    setShowSpellingHint(false);
    setWordCardForTask(null);
    setTaskAudio(null);
    setAudioError("");
    setAudioLoading(false);
    if (index + 1 >= tasks.length) {
      setRoundComplete(true);
    } else {
      setIndex((value) => value + 1);
    }
  }

  function previous() {
    clearAutoNext();
    wordCardRequestSeq.current += 1;
    if (index === 0) return;
    setAnswer("");
    setRevealed(false);
    setRetypeAnswer("");
    setShowSpellingHint(false);
    setWordCardForTask(null);
    setTaskAudio(null);
    setAudioError("");
    setAudioLoading(false);
    setIndex((value) => Math.max(0, value - 1));
  }

  useEffect(() => {
    if (!submitting && pendingWordCardClose.current) closeWordCard();
  }, [submitting]);

  const isChoiceTask = task?.task_type === "reading_choice" || task?.task_type === "listening_choice";
  const isSpeakingTask = task?.task_type === "speaking_self_check";
  const supportsGamepad = isChoiceTask || isSpeakingTask;
  const gamepadDiagnosticsEnabled = import.meta.env.DEV && supportsGamepad
    && new URLSearchParams(window.location.search).get("gamepadDebug") === "1";
  const gamepadContextLabel = roundComplete ? "round-complete"
    : wordCardItem ? isSpeakingTask ? result ? "speaking-result-card" : "speaking-rating-card" : "choice-result-card"
      : result ? "answer-result"
        : isSpeakingTask ? revealed ? "speaking-answer" : "speaking-prompt"
          : isChoiceTask ? "choice-question" : "other";
  const gamepadStatus = useGamepad({
    enabled: supportsGamepad,
    contextKey: `${task?.id}:${Boolean(result)}:${Boolean(wordCardItem)}:${submitting}:${roundComplete}:${revealed}`,
    contextLabel: gamepadContextLabel,
    diagnosticsEnabled: gamepadDiagnosticsEnabled,
    onDiagnostic(entry) {
      setGamepadDiagnostics(current => [...current.slice(-119), entry]);
    },
    onPress(control) {
      if (submittingRef.current) return;
      if (roundComplete) {
        if (control === "a") setView(view.itemId ? { name: "detail", id: view.itemId } : { name: "dashboard" });
        return;
      }
      if (wordCardItem) {
        if (control === "lt") { wordCardPronunciationRef.current?.(); return; }
        if (isSpeakingTask && !result) {
          if (control === "x") void submit({ self_rating: "success" });
          if (control === "b") void submit({ self_rating: "failed" });
          return;
        }
        if (result && control === "x") { wordCardCloseRef.current?.(); return; }
        return;
      }
      if (task?.task_type === "listening_choice" && control === "lt") {
        if (task.source_audio_url) playSourceTaskAudio();
        else replayTaskAudio();
        return;
      }
      if (control === "lb") { previous(); return; }
      if (result) {
        if (control === "a") next();
        return;
      }
      if (isSpeakingTask) {
        if (control === "x") setRevealed(true);
        return;
      }
      if (control === "rb") { void submit({ user_answer: "__unknown__" }); return; }
      const optionIndex = ["a", "b", "x", "y"].indexOf(control);
      const option = task?.options?.[optionIndex];
      if (option !== undefined) void submit({ user_answer: option });
    },
  });
  const gamepadDiagnosticsPanel = gamepadDiagnosticsEnabled ? (
    <PracticeGamepadDiagnostics entries={gamepadDiagnostics} onClear={() => setGamepadDiagnostics([])} />
  ) : null;

  if (!task) {
    return (
      <section className="practice-page practice-continuity practice-empty-page">
        <header className="practice-session-header"><BackButton onClick={() => setView({ name: "dashboard" })} /><span>词汇内化 <i>/</i> 今日练习</span></header>
        <motion.div className="practice-paper practice-empty-paper" layoutId="learning-session-paper" transition={{ type: "spring", ...motionTokens.spring.navigation }}>
          <span className="practice-small-label">DAILY SESSION</span><h1>当前没有到期练习</h1><p>回到今日任务，安排下一轮学习。</p>
        </motion.div>
      </section>
    );
  }

  const submittedAnswer = submittedAnswersByTask[task.id];
  const snapshot = matchingSnapshot(task);
  const details = taskItem?.id === task.item_id ? taskItem : null;
  const currentScore = result?.new_skill_score ?? details?.skills?.[task.skill] ?? snapshot?.skills?.[task.skill];
  const currentPhonetic = details?.phonetic ?? snapshot?.phonetic;
  const correctAttempts = Object.values(resultsByTask).filter(attempt => attempt.is_correct).length;
  const attemptCount = Object.keys(resultsByTask).length;
  const taskInstruction = task.task_type === "reading_choice" ? "选择最贴切的中文释义"
    : task.task_type === "listening_choice" ? "听清发音，再辨认词义"
      : task.task_type === "spelling_input" ? "看中文，回想英文"
        : task.task_type === "speaking_self_check" ? "先回想，再开口"
          : "把这个词，用在自己的句子里";
  const finalProgressArrived = reduce || (goalCount > 0 && settledProgress >= goalCount);

  return (
    <section ref={practiceRef} className={`practice-page practice-continuity${roundComplete ? " studio-round-complete" : ""}`} data-card-phase={wordCardPhase ?? "closed"}>
      <header className="practice-session-header"><BackButton onClick={() => setView({ name: "dashboard" })} /><span>词汇内化 <i>/</i> {roundComplete ? "本轮完成" : `${skillLabels[task.skill]}练习`}</span><span className="practice-session-edition">DAILY SESSION</span></header>
      <motion.div layoutId="learning-session-paper" className="practice-panel practice-paper" aria-busy={submitting} transition={{ type: "spring", ...motionTokens.spring.navigation }}>
        <PracticeProgressFrame value={completedGoalCount} max={goalCount} paused={submitting || (Boolean(wordCardItem) && !wordCardReturning)} onSettled={setSettledProgress}>
        <div className="practice-topline">
          <span className="practice-small-label">{roundComplete ? "本轮练习" : taskInstruction}</span>
          <div className="practice-topline-controls">
          {supportsGamepad && <PracticeGamepadStatus status={gamepadStatus} />}
          {!roundComplete && <div className="flex items-center gap-2">
            <UiButton variant="outline" size="sm" onClick={previous} disabled={index === 0 || submitting}>
              <ArrowLeft size={17} />
              {gamepadStatus === "connected" && supportsGamepad && <kbd className="practice-gamepad-key" aria-hidden="true">LB</kbd>}
              {isReadingChoice ? "上一题" : "上一个"}
            </UiButton>
          </div>}
          </div>
        </div>

        <div className="practice-scene-presence">
        {roundComplete ? <motion.div key="round-complete" className="practice-completion-layout" layout="position" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: reduce ? 0 : motionSeconds(motionTokens.duration.content), ease: motionTokens.easing.out }}>
          <div className="practice-completion-copy">
            <p className="studio-section-kicker">本轮完成 · {completedGoalCount} / {goalCount} 项</p>
            <div className="practice-completion-art" aria-hidden="true" data-progress-arrived={finalProgressArrived}>
              {finalProgressArrived && <div className="studio-completion-type" aria-label="YOURS.">{Array.from("YOURS.").map((letter, i) => <motion.span key={i} aria-hidden="true"
                initial={reduce ? false : { y: i % 2 ? -24 : 24, rotate: i % 2 ? -3 : 3, opacity: 0 }} animate={{ y: 0, rotate: 0, opacity: 1 }}
                transition={{ duration: reduce ? 0 : motionSeconds(motionPresets.completion.duration), delay: reduce ? 0 : motionSeconds(i * motionPresets.completion.stagger), ease: motionPresets.completion.ease }}>{letter}</motion.span>)}</div>}
            </div>
            <h1>这一轮，完成了。</h1><p className="practice-completion-description">{completedGoalCount} 项练习，经过了你的回想。<br />认出的词，下一次会更熟悉。</p>
            <UiButton className="practice-completion-return" onClick={() => setView(view.itemId ? { name: "detail", id: view.itemId } : { name: "dashboard" })}>返回{view.itemId ? "学习项" : "今日任务"}<ArrowRight size={17} aria-hidden="true" /></UiButton>
          </div>
          <aside className="practice-session-aside practice-completion-aside"><span className="practice-small-label">本轮完成</span><div className="practice-round-count">{completedGoalCount.toString().padStart(2, "0")}<span>/ {goalCount.toString().padStart(2, "0")}</span></div><p>每一次回想，<br />都留下了一点。</p></aside>
        </motion.div> : <motion.div key={task.id} className="practice-scene-content" layout="position" initial={false}
          animate={{ opacity: wordCardReturning ? 0.5 : 1 }}
          transition={{ duration: reduce ? 0 : motionSeconds(motionTokens.duration.content), ease: motionTokens.easing.out }}>
        <div className="practice-stage-layout"><div className="practice-task-column">

        {submitting && <p className="practice-submit-status" role="status">正在提交…</p>}
        {submitError && <div className="practice-submit-error" role="alert"><span>{submitError}</span>
          <UiButton size="sm" onClick={() => {
            const last = lastSubmission.current;
            if (last?.taskId === task.id) void submit(last.payload);
        }}>重试提交</UiButton>
        </div>}
        {incompleteRoundError && <p className="practice-submit-error" role="alert">{incompleteRoundError}</p>}

        {task.task_type === "reading_choice" && (
          <div key={task.id} className="practice-task-content studio-focus-stage flex flex-col gap-5">
            <PronunciationWord word={task.prompt} playing={audioPlaying} loading={audioLoading}
              disabled={Boolean(result) || submitting} onPlay={replayTaskAudio} />
            {currentPhonetic && <p className="practice-word-phonetic">{currentPhonetic}</p>}
            {taskAudio?.speaker && <p className="practice-audio-meta">发音来源：{taskAudio.speaker}</p>}
            {audioError && <p className="practice-audio-meta" role="status">{audioError}</p>}
            <div className={`practice-options flex flex-col gap-3 ${gamepadStatus === "connected" ? "practice-options--gamepad" : ""}`}>
              {task.options?.map((option, optionIndex) => {
                const isCorrectOption = Boolean(result && option === result.correct_answer);
                const isSelectedWrongOption = Boolean(result && !result.is_correct && option === submittedAnswer);
                const isMutedOption = Boolean(result && !isCorrectOption && !isSelectedWrongOption);
                const stateClass = isCorrectOption ? "is-correct" : isSelectedWrongOption ? "is-incorrect" : isMutedOption ? "is-muted" : "";
                const stateLabel = isCorrectOption ? "正确答案" : isSelectedWrongOption ? "你选的错误答案" : "未选";
                return (
                  <button
                    key={option}
                    type="button"
                    data-gamepad-position={gamepadAnswerPositions[optionIndex]}
                    disabled={Boolean(result) || submitting}
                    aria-label={result ? `${option}，${stateLabel}` : option}
                    onClick={() => submit({ user_answer: option })}
                    className={`practice-answer-option flex items-center gap-3 border border-ui-black bg-white px-4 py-3 text-left font-black shadow-soft-sm motion-interactive   active:shadow-none disabled:opacity-50 ${stateClass}`}
                  >
                    {gamepadStatus === "connected" && gamepadAnswerKeys[optionIndex]
                      ? <kbd className="practice-gamepad-key" aria-label={`手柄 ${gamepadAnswerKeys[optionIndex]}`}>{gamepadAnswerKeys[optionIndex]}</kbd>
                      : <kbd className="border border-ui-black/20 bg-ui-cream px-2 py-0.5 text-xs">{optionIndex + 1}</kbd>}
                    <span className="practice-answer-meaning">{option}</span>
                    {isCorrectOption && <Check size={18} className="ml-auto shrink-0" aria-hidden="true" />}
                    {isSelectedWrongOption && <X size={18} className="ml-auto shrink-0" aria-hidden="true" />}
                  </button>
                );
              })}
            </div>
            <button
              className={`practice-answer-option unknown-choice flex items-center gap-3 border border-ui-black bg-ui-muted px-4 py-3 text-left font-black shadow-soft-sm motion-interactive   active:shadow-none disabled:opacity-50 ${result ? submittedAnswer === "__unknown__" ? result.is_correct ? "is-correct" : "is-incorrect" : "is-muted" : ""}`}
              type="button"
              disabled={Boolean(result) || submitting}
              aria-label={result ? submittedAnswer === "__unknown__" ? "不知道，你选择了不会" : "不知道" : "不知道"}
              onClick={() => submit({ user_answer: "__unknown__" })}
            >
              <kbd className={gamepadStatus === "connected" ? "practice-gamepad-key" : "border border-ui-black/20 px-2 py-0.5 text-xs"} aria-label={gamepadStatus === "connected" ? "手柄 RB" : undefined}>{gamepadStatus === "connected" ? "RB" : "Enter / Space"}</kbd>
              <CircleAlert size={18} />
              不知道
            </button>
          </div>
        )}

        {task.task_type === "listening_choice" && (
          <div key={task.id} className="practice-task-content studio-focus-stage flex flex-col items-center gap-5 text-center">
            {task.source_audio_url ? <div className="w-full border border-ui-black bg-ui-cream p-4 text-left shadow-soft-sm">
              <p className="mb-2 font-black text-ui-black/70">播客原声{task.source_sentence ? " · 当前句" : ""}</p>
              <LocalAudio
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
              {result && task.source_sentence ? <div className="mt-3 border-t border-ui-black/10 pt-3">
                <p className="font-bold text-ui-black/70">原句：{task.source_sentence}</p>
                {task.source_translation ? <p className="mt-1 font-bold text-ui-black/55">{task.source_translation}</p> : null}
              </div> : null}
              <UiButton className="mt-3" size="sm" onClick={playSourceTaskAudio} disabled={Boolean(result) || submitting} aria-label="从当前句播放">{gamepadStatus === "connected" && <kbd className="practice-gamepad-key" aria-hidden="true">LT</kbd>}<Volume2 size={17}/>从当前句播放</UiButton>
            </div> : <>
              <div className="practice-audio-row flex flex-wrap items-center justify-center gap-3">
                <UiButton
                  size="sm"
                  onClick={replayTaskAudio}
                  disabled={Boolean(result) || audioLoading || submitting}
                  aria-label={audioLoading ? "查找中…" : "播放"}
                >
                  {gamepadStatus === "connected" && <kbd className="practice-gamepad-key" aria-hidden="true">LT</kbd>}
                  <Volume2 size={16} />
                  {audioLoading ? "查找中…" : "播放"}
                </UiButton>
              </div>
            </>}
            {audioError && <p className="practice-audio-error practice-audio-meta" role="status">{audioError}</p>}
            {taskAudio?.speaker && <p className="practice-audio-meta">发音来源：{taskAudio.speaker}</p>}
            {audioPlaying && <span className="practice-audio-meta" role="status" aria-live="polite">正在播放发音</span>}
            <div className={`practice-options flex w-full flex-col gap-3 ${gamepadStatus === "connected" ? "practice-options--gamepad" : ""}`}>
              {task.options?.map((option, i) => {
                const isCorrectOption = Boolean(result && option === result.correct_answer);
                const isSelectedWrongOption = Boolean(result && !result.is_correct && option === submittedAnswer);
                const isMutedOption = Boolean(result && !isCorrectOption && !isSelectedWrongOption);
                const stateClass = isCorrectOption ? "is-correct" : isSelectedWrongOption ? "is-incorrect" : isMutedOption ? "is-muted" : "";
                return (
                  <button
                    key={option}
                    type="button"
                    data-gamepad-position={gamepadAnswerPositions[i]}
                    disabled={Boolean(result) || submitting}
                    onClick={() => submit({ user_answer: option })}
                    className={`practice-answer-option flex items-center gap-3 border border-ui-black bg-white px-4 py-3 text-left font-black shadow-soft-sm motion-interactive   active:shadow-none disabled:opacity-50 ${stateClass}`}
                  >
                    {gamepadStatus === "connected" && gamepadAnswerKeys[i]
                      ? <kbd className="practice-gamepad-key" aria-label={`手柄 ${gamepadAnswerKeys[i]}`}>{gamepadAnswerKeys[i]}</kbd>
                      : <kbd className="border border-ui-black/20 bg-ui-cream px-2 py-0.5 text-xs">{i + 1}</kbd>}
                    <span className="practice-answer-meaning">{option}</span>
                    {isCorrectOption && <Check size={18} className="ml-auto shrink-0" aria-hidden="true" />}
                    {isSelectedWrongOption && <X size={18} className="ml-auto shrink-0" aria-hidden="true" />}
                  </button>
                );
              })}
              <button
                type="button"
                className={`practice-answer-option unknown-choice flex items-center gap-3 border border-ui-black bg-ui-muted px-4 py-3 text-left font-black shadow-soft-sm motion-interactive   active:shadow-none disabled:opacity-50 ${result ? submittedAnswer === "__unknown__" ? result.is_correct ? "is-correct" : "is-incorrect" : "is-muted" : ""}`}
                disabled={Boolean(result) || submitting}
                onClick={() => submit({ user_answer: "__unknown__" })}
              >
                <kbd className={gamepadStatus === "connected" ? "practice-gamepad-key" : "border border-ui-black/20 bg-white px-2 py-0.5 text-xs"} aria-label={gamepadStatus === "connected" ? "手柄 RB" : undefined}>{gamepadStatus === "connected" ? "RB" : "Enter / Space"}</kbd>
                <CircleAlert size={18} />
                不知道
              </button>
            </div>
          </div>
        )}

        {task.task_type === "spelling_input" && (
          <div key={task.id} className="practice-task-content studio-focus-stage practice-spelling-task flex flex-col items-center gap-6">
            <div className="spelling-prompt text-center">
              <h1 className="text-2xl font-black md:text-3xl">{renderMeaningOrigins(spellingPrompt,
                task.item_meaning_zh ?? snapshot?.meaning_zh ?? task.prompt)}</h1>
            </div>
            <div className="cloze-sentence" aria-label="英文句子填空">
              {renderSentencePart(spellingCloze?.before ?? "")}
              <span className="cloze-answer-slot cloze-answer-field">
                <span
                  aria-hidden="true"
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
                  <span>{spellingInputValue || "\u00a0"}</span>
                  {spellingHintSuffix && <span className="cloze-ghost">{spellingHintSuffix}</span>}
                </span>
                <input
                  ref={spellingInputRef}
                  autoCapitalize="none"
                  autoCorrect="off"
                  autoComplete="off"
                  spellCheck={false}
                  value={spellingInputValue}
                  onChange={(event) => {
                    if (needsForcedRetype) {
                      const value = event.target.value;
                      setRetypeAnswer(value);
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
                      if (!result) {
                        submit({ user_answer: answer.trim() ? answer : "" });
                      } else if (needsForcedRetype && retypeCompleted) {
                        next();
                      }
                    }
                  }}
                  onKeyUp={(event) => {
                    if (event.key === "Tab") {
                      event.preventDefault();
                      setShowSpellingHint(false);
                    }
                  }}
                  onBlur={() => setShowSpellingHint(false)}
                  disabled={submitting || (Boolean(result) && !needsForcedRetype)}
                  autoFocus
                  size={8}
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
                  <UiButton onClick={() => submit({ user_answer: answer })} disabled={!answer.trim() || submitting}>
                    <Check size={18} />
                    提交
                  </UiButton>
                  <UiButton variant="outline" onClick={() => submit({ user_answer: "" })}>
                    <CircleAlert size={18} />
                    不会
                  </UiButton>
                </>
              ) : (
                <UiButton className="col-span-2" onClick={next} disabled={needsForcedRetype && !retypeCompleted}>
                  <RotateCcw size={18} />
                  {needsForcedRetype ? (retypeCompleted ? "下一题" : "在原位置打一遍正确答案") : "下一题"}
                </UiButton>
              )}
            </div>
          </div>
        )}

        {task.task_type === "speaking_self_check" && (
          <div key={task.id} className="practice-task-content studio-focus-stage flex flex-col items-center gap-5 text-center">
            <div className="practice-speaking-mark" aria-hidden="true">
              <Mic size={26} strokeWidth={1.75} />
            </div>
            <h1 className="practice-speaking-prompt text-2xl font-black md:text-3xl">{renderMeaningOrigins(task.prompt,
              task.item_meaning_zh ?? snapshot?.meaning_zh ?? task.prompt)}</h1>
            <p className="practice-speaking-cue">请先说出英文</p>
            {!revealed ? (
              <UiButton aria-label="显示答案" onClick={() => {
                setRevealed(true);
              }}>{gamepadStatus === "connected" && <kbd className="practice-gamepad-key" aria-hidden="true">X</kbd>}显示答案</UiButton>
            ) : (
              <div className="practice-speaking-answer"><span>{task.correct_answer}</span></div>
            )}
          </div>
        )}

        {task.task_type === "usage_self_check" && (
          <div key={task.id} className="practice-task-content studio-focus-stage flex flex-col gap-5">
            <h1 className="text-2xl font-black md:text-3xl">{task.prompt}</h1>
            <label className="answer-input usage-input flex flex-col gap-2">
              <span className="font-black uppercase tracking-widest text-ui-black/70">请造一个英文句子</span>
              <textarea
                ref={usageInputRef}
                autoCorrect="off"
                spellCheck={false}
                value={answer}
                onChange={(event) => setAnswer(event.target.value)}
                disabled={Boolean(result) || submitting}
                autoFocus
                className="min-h-[120px] w-full border border-ui-black bg-white px-4 py-3 font-bold text-ui-black outline-none focus:bg-ui-secondary focus:shadow-soft-sm"
              />
            </label>
            {!revealed ? (
              <UiButton onClick={() => setRevealed(true)} disabled={!answer.trim() || submitting}>
                <Check size={18} />
                完成造句
              </UiButton>
            ) : (
              <>
                <div className="practice-usage-target">目标表达：<span lang="en">{task.correct_answer}</span></div>
                <div className="practice-usage-ratings">
                  <UiButton disabled={Boolean(result) || submitting} onClick={() => submit({ user_answer: answer, self_rating: "success" })}>
                    <kbd className="practice-kbd">1</kbd>用得自然
                  </UiButton>
                  <UiButton variant="outline" disabled={Boolean(result) || submitting} onClick={() => submit({ user_answer: answer, self_rating: "almost" })}>
                    <kbd className="practice-kbd">2</kbd>基本可用
                  </UiButton>
                  <UiButton variant="outline" disabled={Boolean(result) || submitting} onClick={() => submit({ user_answer: answer, self_rating: "failed" })}>
                    <kbd className="practice-kbd">3</kbd>不会使用
                  </UiButton>
                </div>
              </>
            )}
          </div>
        )}

        </div>
        <aside className="practice-session-aside">
          <span className="practice-small-label">{skillLabels[task.skill]}能力</span>
          <div className="practice-session-score">{currentScore == null ? "—" : <AnimatedNumber value={currentScore} />}<small>/ 100</small></div>
          <div className="practice-aside-divider" />
          <span className="practice-small-label">本轮回想</span>
          <div className="practice-attempts"><span className="practice-attempts-mobile-label">回想</span>{correctAttempts}<small> / {attemptCount}</small></div>
          <p>认出一个词，<br />进度就向前一步。</p>
        </aside>
        </div>
        </motion.div>}
        </div>
        </PracticeProgressFrame>
      </motion.div>

      {wordCardItem && <WordCardModal
        item={wordCardItem}
        setView={setView}
        learningSkill={task.skill}
        originElement={wordCardForTask?.originElement}
        originMeaningElement={wordCardForTask?.originMeaningElement}
        scoreChanges={result && !result.offline_saved ? [
          { id: task.id, skill: result.skill, from: result.new_skill_score - result.score_change, to: result.new_skill_score },
          ...(result.linked_skill && result.new_linked_skill_score != null ? [{
            id: `${task.id}-linked`, skill: result.linked_skill,
            from: result.new_linked_skill_score - (result.linked_score_change ?? 0),
            to: result.new_linked_skill_score,
          }] : []),
        ] : undefined}
        onClose={closeWordCard}
        onMotionPhaseChange={setWordCardPhase}
        restoreFocus={false}
        closeRequestRef={wordCardCloseRef}
        pronunciationRequestRef={wordCardPronunciationRef}
        pronunciationGamepadKey={supportsGamepad && gamepadStatus === "connected" ? "LT" : undefined}
        autoPlayAudio
        onItemChange={(nextItem) => {
          setWordCardForTask((current) => (
            current?.taskId === task.id && current.item.id === nextItem.id
              ? { ...current, item: alignWordCardWithTask(nextItem, task) }
              : current
          ));
          if (activeTaskId.current === task.id && nextItem.id === task.item_id) setTaskItem(nextItem);
        }}
        onPlayVideoContext={(videoContext) => setView({ name: "videos", clipId: videoContext.video_id, startAt: videoContext.start_seconds })}
        closeLabel={supportsGamepad && gamepadStatus === "connected" ? "X · 我记住了，继续" : "我记住了，继续"}
        footer={result?.offline_saved
          ? <div className="grid gap-3">
            <p className="practice-submit-status" role="status">离线结果已保存在这台手机上，联网后会自动提交。</p>
            <UiButton className="w-full" onClick={closeWordCard}>我记住了，继续 <ArrowRight size={17} aria-hidden="true" /></UiButton>
          </div>
          : task?.task_type === "speaking_self_check" && !result ? <div className="grid grid-cols-2 gap-3">
          {submitting && <p className="practice-submit-status col-span-2" role="status">正在提交…</p>}
          {submitError && <p className="practice-submit-error col-span-2" role="alert">{submitError}，可再次选择重试。</p>}
          <UiButton className="gap-2" aria-label="会" disabled={submitting} onClick={() => submit({ self_rating: "success" })}>
            <kbd className={gamepadStatus === "connected" ? "practice-gamepad-key" : "word-card-shortcut-key word-card-shortcut-key--primary"} aria-label={gamepadStatus === "connected" ? "手柄 X" : undefined}>{gamepadStatus === "connected" ? "X" : "1"}</kbd>会
          </UiButton>
          <UiButton className="gap-2" aria-label="不会" variant="outline" disabled={submitting} onClick={() => submit({ self_rating: "failed" })}>
            <kbd className={gamepadStatus === "connected" ? "practice-gamepad-key" : "word-card-shortcut-key word-card-shortcut-key--outline"} aria-label={gamepadStatus === "connected" ? "手柄 B" : undefined}>{gamepadStatus === "connected" ? "B" : "2"}</kbd>不会
          </UiButton>
        </div> : undefined}
      />}
      {gamepadDiagnosticsPanel}
    </section>
  );
}
