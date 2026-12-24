import { learnerStorage } from "../lib/hostedMode";
import { ProgressMeter } from "../components/progress/ProgressMeter";
import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, Check, ChevronRight, Pause, Play, RotateCcw, SkipForward, Trophy } from "lucide-react";
import { UiBadge, UiButton, UiCard, UiLabel } from "../components/primitives";
import { BackButton } from "../components/ui";
import type { View } from "../types";

type SemanticChunk = {
  id: string;
  text: string;
  meaning: string;
  options: string[];
  explanation: string;
};

type SemanticSentence = {
  id: string;
  text: string;
  chunks: SemanticChunk[];
  question: {
    prompt: string;
    options: string[];
    correctIndex: number;
    explanation: string;
  };
};

type SemanticPhase = "segmentation" | "chunkPractice" | "sentenceQuestion" | "complete";

type SemanticSession = {
  version: 3;
  sentenceIndex: number;
  chunkIndex: number;
  flashIndex: number;
  phase: SemanticPhase;
  correctCount: number;
  answeredCount: number;
  answers: Record<string, number>;
};

const STORAGE_KEY = "semantic-demo-session-v3";
const FLASH_DURATION_MS = 1600;
const FLASH_SLOT_WIDTH_PERCENT = 72;
const FLASH_SLOT_GAP_PX = 16;
const FLASH_TRACK_OFFSET_PERCENT = (100 - FLASH_SLOT_WIDTH_PERCENT) / 2;

const SEMANTIC_SENTENCES: SemanticSentence[] = [
  {
    id: "production-demand",
    text: "The company decided to reduce production because demand was falling.",
    chunks: [
      {
        id: "production-1",
        text: "The company",
        meaning: "这家公司",
        options: ["这家公司", "这个工厂的产品", "公司的客户", "这项生产计划"],
        explanation: "The company 指“这家公司”，是句子的主语。",
      },
      {
        id: "production-2",
        text: "decided to reduce production",
        meaning: "决定减少生产",
        options: ["开始扩大生产", "决定减少生产", "暂时停止销售", "计划更换产品"],
        explanation: "decided to reduce production 表示“决定减少生产”。",
      },
      {
        id: "production-3",
        text: "because demand was falling.",
        meaning: "因为需求正在下降",
        options: ["因为需求正在下降", "尽管市场需求很高", "为了提高产品价格", "当生产效率提升时"],
        explanation: "because 引导原因，demand was falling 表示“需求正在下降”。",
      },
    ],
    question: {
      prompt: "这句话表达的因果关系是什么？",
      options: [
        "因为需求下降，公司决定减少生产。",
        "公司提高了产量，以满足不断增长的需求。",
        "公司正在寻找新的生产设备。",
        "需求上升导致公司停止生产。",
      ],
      correctIndex: 0,
      explanation: "because 引导原因：需求正在下降，所以公司决定减少生产。",
    },
  },
  {
    id: "expensive-plan",
    text: "Although the plan looked expensive, the team approved it because it would save time later.",
    chunks: [
      {
        id: "plan-1",
        text: "Although the plan looked expensive,",
        meaning: "虽然这个计划看起来很昂贵",
        options: ["虽然这个计划看起来很昂贵", "因为这个计划已经完成", "如果这个计划成本很低", "这个计划马上就会失败"],
        explanation: "Although 表示让步，looked expensive 表示“看起来很昂贵”。",
      },
      {
        id: "plan-2",
        text: "the team approved it",
        meaning: "团队批准了它",
        options: ["团队拒绝了它", "团队批准了它", "团队重新设计了它", "团队忘记了它"],
        explanation: "approved it 表示“批准了它”，it 指前面的计划。",
      },
      {
        id: "plan-3",
        text: "because it would save time later.",
        meaning: "因为它之后可以节省时间",
        options: ["因为它之后可以节省时间", "因为它今天马上能赚钱", "因为它不需要任何成本", "因为它能减少团队人数"],
        explanation: "because 表示原因，save time later 表示“之后节省时间”。",
      },
    ],
    question: {
      prompt: "团队为什么批准这个看起来昂贵的计划？",
      options: [
        "因为这个计划今天就能赚到更多钱。",
        "因为这个计划之后可以节省时间。",
        "因为团队没有认真看过这个计划。",
        "因为这个计划实际上并不昂贵。",
      ],
      correctIndex: 1,
      explanation: "Although 表示让步，because 表示原因：虽然计划看起来昂贵，但之后能节省时间。",
    },
  },
  {
    id: "personal-experiences",
    text: "Researchers found that students remember more when they connect new words with personal experiences.",
    chunks: [
      {
        id: "research-1",
        text: "Researchers found that",
        meaning: "研究人员发现",
        options: ["研究人员发现", "学生们否认", "老师们要求", "研究人员忘记"],
        explanation: "Researchers found that 是主句的引导部分，表示“研究人员发现”。",
      },
      {
        id: "research-2",
        text: "students remember more",
        meaning: "学生能记住更多",
        options: ["学生能记住更多", "学生更容易忘记", "学生不再学习", "学生只记住一个词"],
        explanation: "remember more 表示“记住更多”。",
      },
      {
        id: "research-3",
        text: "when they connect new words",
        meaning: "当他们把新词联系起来时",
        options: ["当他们把新词联系起来时", "在他们停止阅读以后", "因为他们不认识新词", "尽管他们没有学习"],
        explanation: "when 引导条件，connect new words 表示“把新词联系起来”。",
      },
      {
        id: "research-4",
        text: "with personal experiences.",
        meaning: "和个人经历联系起来",
        options: ["和个人经历联系起来", "和考试时间分开", "与其他研究人员争论", "从课本中删除"],
        explanation: "connect A with B 表示“把 A 和 B 联系起来”。",
      },
    ],
    question: {
      prompt: "研究发现，学生怎样才能记住更多新词？",
      options: [
        "只在考试前重复阅读单词。",
        "把新词和个人经历联系起来。",
        "把所有新词按字母顺序排列。",
        "避免在真实句子中使用新词。",
      ],
      correctIndex: 1,
      explanation: "when 引导条件：当学生把新词与个人经历联系起来时，他们能记住更多。",
    },
  },
];

const TOTAL_EXERCISES = SEMANTIC_SENTENCES.reduce((total, sentence) => total + sentence.chunks.length + 1, 0);

function initialSession(): SemanticSession {
  return {
    version: 3,
    sentenceIndex: 0,
    chunkIndex: 0,
    flashIndex: 0,
    phase: "segmentation",
    correctCount: 0,
    answeredCount: 0,
    answers: {},
  };
}

function allAnswerTargets() {
  return SEMANTIC_SENTENCES.flatMap((sentence) => [
    ...sentence.chunks.map((chunk) => ({ id: chunk.id, correctIndex: chunk.options.indexOf(chunk.meaning) })),
    { id: sentence.id, correctIndex: sentence.question.correctIndex },
  ]);
}

function readSession(): SemanticSession {
  if (typeof window === "undefined") return initialSession();
  try {
    const parsed = JSON.parse(learnerStorage.getItem(STORAGE_KEY) || "null") as Partial<SemanticSession> | null;
    if (!parsed || parsed.version !== 3) return initialSession();
    const sentenceIndex = typeof parsed.sentenceIndex === "number"
      ? Math.min(Math.max(Math.floor(parsed.sentenceIndex), 0), SEMANTIC_SENTENCES.length - 1)
      : 0;
    const sentence = SEMANTIC_SENTENCES[sentenceIndex];
    const phase: SemanticPhase = ["segmentation", "chunkPractice", "sentenceQuestion", "complete"].includes(String(parsed.phase))
      ? parsed.phase as SemanticPhase
      : "segmentation";
    const answerInput = parsed.answers && typeof parsed.answers === "object" ? parsed.answers as Record<string, unknown> : {};
    const targets = allAnswerTargets();
    const validTargets = new Map(targets.map((target) => [target.id, target.correctIndex]));
    const answers = Object.fromEntries(
      Object.entries(answerInput).filter(([id, value]) => (
        validTargets.has(id) && typeof value === "number" && Number.isInteger(value) && value >= 0 && value < 4
      )),
    ) as Record<string, number>;
    const answeredCount = Object.keys(answers).length;
    const correctCount = Object.entries(answers).filter(([id, value]) => validTargets.get(id) === value).length;
    return {
      version: 3,
      sentenceIndex,
      chunkIndex: typeof parsed.chunkIndex === "number"
        ? Math.min(Math.max(Math.floor(parsed.chunkIndex), 0), sentence.chunks.length - 1)
        : 0,
      flashIndex: typeof parsed.flashIndex === "number"
        ? Math.min(Math.max(Math.floor(parsed.flashIndex), 0), sentence.chunks.length)
        : 0,
      phase,
      correctCount,
      answeredCount,
      answers,
    };
  } catch {
    return initialSession();
  }
}

function activateKey(event: KeyboardEvent) {
  return event.key === "Enter" || event.key === " " || event.code === "Space";
}

function optionTone(index: number, selectedIndex: number | undefined, correctIndex: number) {
  if (selectedIndex === undefined) return "bg-white text-ui-black hover:bg-ui-muted";
  if (index === correctIndex) return "practice-answer-option is-correct";
  if (index === selectedIndex) return "practice-answer-option is-incorrect";
  return "practice-answer-option is-muted";
}

export function SemanticDemo({ setView }: { setView: (view: View) => void }) {
  const [session, setSession] = useState<SemanticSession>(readSession);
  const [paused, setPaused] = useState(false);
  const sentence = SEMANTIC_SENTENCES[session.sentenceIndex];
  const chunk = sentence.chunks[session.chunkIndex] || sentence.chunks[0];
  const currentAnswerId = session.phase === "chunkPractice" ? chunk.id : sentence.id;
  const selectedIndex = session.answers[currentAnswerId];
  const isAnswered = selectedIndex !== undefined;
  const flashComplete = session.flashIndex >= sentence.chunks.length;
  const flashActiveIndex = Math.min(session.flashIndex, sentence.chunks.length - 1);
  const currentCorrectIndex = session.phase === "chunkPractice"
    ? chunk.options.indexOf(chunk.meaning)
    : sentence.question.correctIndex;
  const overallProgress = Math.round((session.answeredCount / TOTAL_EXERCISES) * 100);
  const correctRate = session.answeredCount ? Math.round((session.correctCount / session.answeredCount) * 100) : 0;

  useEffect(() => {
    learnerStorage.setItem(STORAGE_KEY, JSON.stringify(session));
  }, [session]);

  useEffect(() => {
    if (session.phase !== "sentenceQuestion" || flashComplete || paused) return undefined;
    const timer = window.setTimeout(() => {
      setSession((current) => ({ ...current, flashIndex: Math.min(current.flashIndex + 1, sentence.chunks.length) }));
    }, FLASH_DURATION_MS);
    return () => window.clearTimeout(timer);
  }, [flashComplete, paused, sentence.chunks.length, session.flashIndex, session.phase]);

  function startChunkPractice() {
    setSession((current) => ({ ...current, phase: "chunkPractice", chunkIndex: 0 }));
  }

  function chooseChunkAnswer(index: number) {
    if (session.phase !== "chunkPractice" || isAnswered) return;
    setPaused(false);
    setSession((current) => {
      const currentSentence = SEMANTIC_SENTENCES[current.sentenceIndex];
      const currentChunk = currentSentence.chunks[current.chunkIndex];
      const next = {
        ...current,
        answeredCount: current.answeredCount + 1,
        correctCount: current.correctCount + (index === currentChunk.options.indexOf(currentChunk.meaning) ? 1 : 0),
        answers: { ...current.answers, [currentChunk.id]: index },
      };
      if (current.chunkIndex + 1 >= currentSentence.chunks.length) {
        return { ...next, phase: "sentenceQuestion", chunkIndex: 0, flashIndex: 0 };
      }
      return { ...next, chunkIndex: current.chunkIndex + 1 };
    });
  }

  function chooseSentenceAnswer(index: number) {
    if (session.phase !== "sentenceQuestion" || !flashComplete || isAnswered) return;
    setSession((current) => ({
      ...current,
      answeredCount: current.answeredCount + 1,
      correctCount: current.correctCount + (index === sentence.question.correctIndex ? 1 : 0),
      answers: { ...current.answers, [sentence.id]: index },
    }));
  }

  function nextSentence() {
    if (session.phase !== "sentenceQuestion" || !isAnswered) return;
    setPaused(false);
    setSession((current) => {
      if (current.sentenceIndex + 1 >= SEMANTIC_SENTENCES.length) {
        return { ...current, phase: "complete", flashIndex: 0 };
      }
      return {
        ...current,
        sentenceIndex: current.sentenceIndex + 1,
        chunkIndex: 0,
        flashIndex: 0,
        phase: "segmentation",
      };
    });
  }

  function skipFlash() {
    if (session.phase !== "sentenceQuestion" || flashComplete) return;
    setPaused(false);
    setSession((current) => ({ ...current, flashIndex: sentence.chunks.length }));
  }

  function replayFlash() {
    if (session.phase !== "sentenceQuestion" || isAnswered) return;
    setPaused(false);
    setSession((current) => ({ ...current, flashIndex: 0 }));
  }

  function resetSession() {
    setPaused(false);
    setSession(initialSession());
  }

  useEffect(() => {
    function handleKey(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      if (target && ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)) return;

      if (event.key === "Escape") {
        event.preventDefault();
        setView({ name: "dashboard" });
        return;
      }

      if (session.phase === "segmentation" && activateKey(event)) {
        event.preventDefault();
        startChunkPractice();
        return;
      }

      if (session.phase === "chunkPractice") {
        const number = Number(event.key);
        if (!isAnswered && number >= 1 && number <= chunk.options.length) {
          event.preventDefault();
          chooseChunkAnswer(number - 1);
        }
        return;
      }

      if (session.phase === "sentenceQuestion") {
        const number = Number(event.key);
        if (!flashComplete && activateKey(event)) {
          event.preventDefault();
          setPaused((current) => !current);
        } else if (flashComplete && !isAnswered && number >= 1 && number <= sentence.question.options.length) {
          event.preventDefault();
          chooseSentenceAnswer(number - 1);
        } else if (flashComplete && isAnswered && activateKey(event)) {
          event.preventDefault();
          nextSentence();
        }
        return;
      }

      if (session.phase === "complete" && activateKey(event)) {
        event.preventDefault();
        resetSession();
      }
    }

    window.addEventListener("keydown", handleKey, true);
    return () => window.removeEventListener("keydown", handleKey, true);
  }, [chunk.options.length, flashComplete, isAnswered, sentence.question.options.length, session.phase, setView]);

  const phaseLabel = useMemo(() => {
    if (session.phase === "segmentation") return "切分";
    if (session.phase === "chunkPractice") return "逐块理解";
    if (session.phase === "sentenceQuestion") return "整句理解";
    return "已完成";
  }, [session.phase]);

  return (
    <section className="mx-auto max-w-3xl px-4 py-8">
      <div className="mb-5 flex items-center justify-between gap-3">
        <BackButton onClick={() => setView({ name: "dashboard" })} />
        <div className="flex items-center gap-2">
          <UiBadge color={session.phase === "complete" ? "secondary" : "muted"}>{phaseLabel}</UiBadge>
          <UiButton variant="outline" size="sm" onClick={resetSession}>
            <RotateCcw size={16} />
            重来
          </UiButton>
        </div>
      </div>

      {session.phase === "segmentation" && (
        <UiCard key={`segmentation-${session.sentenceIndex}`} className="studio-focus-stage p-6 md:p-8" hover={false}>
          <div className="flex flex-col gap-8">
            <div className="flex flex-wrap items-center justify-center gap-3">
              {sentence.chunks.map((item, index) => (
                <div key={item.id} className="flex items-center gap-3">
                  <span className="border border-ui-black bg-white px-4 py-3 text-xl font-black shadow-soft-sm md:text-2xl">{item.text}</span>
                  {index < sentence.chunks.length - 1 && <span className="text-2xl font-black text-ui-accent">/</span>}
                </div>
              ))}
            </div>
            <UiButton size="lg" onClick={startChunkPractice}>
              下一步
              <ChevronRight size={20} />
              <kbd className="border border-white/40 px-1.5 py-0.5 text-xs">Enter</kbd>
            </UiButton>
          </div>
        </UiCard>
      )}

      {session.phase === "chunkPractice" && (
        <UiCard key={`chunk-practice-${session.sentenceIndex}-${session.chunkIndex}`} className="studio-focus-stage p-5 md:p-7" hover={false}>
          <div className="mb-6 flex items-center justify-between gap-3 border-b border-ui-black pb-4">
            <div>
              <UiLabel className="mb-1 block text-ui-accent">逐块理解</UiLabel>
              <p className="font-black">第 {session.chunkIndex + 1} / {sentence.chunks.length} 个 chunk</p>
            </div>
            <span className="border border-ui-black bg-ui-secondary px-3 py-2 text-sm font-black">不限时</span>
          </div>
          <div className="flex flex-col gap-6">
            <div className="overflow-x-auto border border-ui-black bg-ui-cream p-6 text-center shadow-soft-sm md:p-9">
              <p className="mb-4 text-sm font-black text-ui-black/55">当前 chunk</p>
              <h1 className="whitespace-nowrap text-[clamp(2rem,5.5vw,3.75rem)] font-black leading-tight">{chunk.text}</h1>
            </div>
            <div>
              <UiLabel className="mb-2 block text-ui-accent">选择这个 chunk 的意思</UiLabel>
              <h2 className="text-2xl font-black md:text-3xl">它表达的是？</h2>
            </div>
            <div className="flex flex-col gap-3">
              {chunk.options.map((option, index) => (
                <button
                  key={option}
                  type="button"
                  disabled={isAnswered}
                  aria-pressed={selectedIndex === index}
                  onClick={() => chooseChunkAnswer(index)}
                  className={`flex items-start gap-3 border border-ui-black px-4 py-3 text-left font-black shadow-soft-sm motion-interactive   active:shadow-none disabled:cursor-default ${optionTone(index, selectedIndex, currentCorrectIndex)}`}
                >
                  <kbd className="shrink-0 border border-ui-black/20 bg-white/70 px-2 py-0.5 text-xs">{String.fromCharCode(65 + index)}</kbd>
                  <span>{option}</span>
                </button>
              ))}
            </div>
            {!isAnswered && <p className="text-sm font-bold text-ui-black/55">不限时作答，点击选项或按数字键 1–4。</p>}
          </div>
        </UiCard>
      )}

      {session.phase === "sentenceQuestion" && (
        <UiCard key={`sentence-question-${session.sentenceIndex}`} className="studio-focus-stage p-5 md:p-7" hover={false}>
          <div className="mb-5 flex items-center justify-between gap-3 border-b border-ui-black pb-4">
            <div>
              <UiLabel className="mb-1 block text-ui-accent">整句理解</UiLabel>
              <p className="font-black">先回忆 chunk，再回答问题</p>
            </div>
            <span className={`border border-ui-black px-3 py-2 text-sm font-black ${flashComplete ? "bg-ui-secondary" : "bg-ui-muted"}`}>
              {flashComplete ? "可以作答" : `${session.flashIndex + 1} / ${sentence.chunks.length}`}
            </span>
          </div>
          <div className="flex flex-col gap-6">
            {!flashComplete && (
              <div className="relative h-[196px] overflow-hidden border border-ui-black bg-ui-cream text-center shadow-soft-sm" aria-live="polite">
                <div
                  className="motion-semantic-track absolute left-0 top-1/2 flex w-full items-center gap-4"
                  style={{
                    transform: `translateX(calc(${FLASH_TRACK_OFFSET_PERCENT - flashActiveIndex * FLASH_SLOT_WIDTH_PERCENT}% - ${flashActiveIndex * FLASH_SLOT_GAP_PX}px)) translateY(-50%)`,
                  }}
                >
                  {sentence.chunks.map((item, index) => {
                    const distance = Math.abs(index - flashActiveIndex);
                    const isActive = index === flashActiveIndex;
                    return (
                      <div key={item.id} className="flex h-[108px] flex-none min-w-0 items-center overflow-x-auto px-2" style={{ width: `${FLASH_SLOT_WIDTH_PERCENT}%` }}>
                        <p
                          className={`motion-semantic-chunk whitespace-nowrap px-4 py-2 text-[clamp(1.2rem,3.3vw,1.75rem)] font-black leading-tight ${
                            isActive
                              ? "border border-ui-black bg-ui-secondary text-ui-black shadow-soft-sm"
                              : distance === 1
                                ? "scale-90 text-ui-black/45 blur-[2px]"
                                : "scale-75 text-ui-black/25 blur-[5px]"
                          }`}
                        >
                          {item.text}
                        </p>
                      </div>
                    );
                  })}
                </div>
                <div className="pointer-events-none absolute inset-x-6 bottom-5">
                  <ProgressMeter label="语块阅读进度" value={flashActiveIndex + 1} max={sentence.chunks.length} compact />
                </div>
              </div>
            )}
            {!flashComplete && (
              <div className="flex flex-wrap justify-center gap-3">
                <UiButton variant="outline" onClick={() => setPaused((current) => !current)}>
                  {paused ? <Play size={18} /> : <Pause size={18} />}
                  {paused ? "继续" : "暂停"}
                  <kbd className="border border-ui-black/20 bg-ui-cream px-1.5 py-0.5 text-xs">Space</kbd>
                </UiButton>
                <UiButton variant="outline" onClick={skipFlash}>
                  <SkipForward size={18} />
                  直接作答
                </UiButton>
                <UiButton variant="outline" onClick={replayFlash}>
                  <RotateCcw size={18} />
                  重播
                </UiButton>
              </div>
            )}
            {flashComplete && <div className="border border-ui-black bg-ui-secondary p-4 text-center font-black">Chunk Flash 完成，请回答下面的问题。</div>}
            <div>
              <UiLabel className="mb-2 block text-ui-accent">完整句子问答</UiLabel>
              <h2 className="text-2xl font-black leading-tight md:text-3xl">{sentence.question.prompt}</h2>
            </div>
            <div className="flex flex-col gap-3">
              {sentence.question.options.map((option, index) => (
                <button
                  key={option}
                  type="button"
                  disabled={!flashComplete || isAnswered}
                  aria-pressed={selectedIndex === index}
                  onClick={() => chooseSentenceAnswer(index)}
                  className={`flex items-start gap-3 border border-ui-black px-4 py-3 text-left font-black shadow-soft-sm motion-interactive   active:shadow-none disabled:cursor-default ${optionTone(index, selectedIndex, sentence.question.correctIndex)} ${!flashComplete ? "opacity-45" : ""}`}
                >
                  <kbd className="shrink-0 border border-ui-black/20 bg-white/70 px-2 py-0.5 text-xs">{String.fromCharCode(65 + index)}</kbd>
                  <span>{option}</span>
                </button>
              ))}
            </div>
            {isAnswered && (
              <div
                className="border p-4"
                style={selectedIndex === sentence.question.correctIndex
                  ? { background: "var(--ed-correct-wash)", borderColor: "var(--ed-correct-ink)", color: "var(--ed-correct-ink)" }
                  : { background: "var(--ed-error-wash)", borderColor: "var(--ed-error-border)", color: "var(--ed-error-ink)" }}
              >
                <strong className="block text-lg font-black">{selectedIndex === sentence.question.correctIndex ? "回答正确" : "再看一下整句关系"}</strong>
                <p className="mt-2 font-bold">{sentence.question.explanation}</p>
                <UiButton variant="outline" className="mt-4" onClick={nextSentence}>
                  {session.sentenceIndex + 1 >= SEMANTIC_SENTENCES.length ? "查看总结" : "下一句"}
                  <ChevronRight size={18} />
                  <kbd className="border border-ui-black/20 bg-white/70 px-1.5 py-0.5 text-xs">Enter</kbd>
                </UiButton>
              </div>
            )}
          </div>
        </UiCard>
      )}

      {session.phase === "complete" && (
        <UiCard className="p-6 md:p-8" hover={false}>
          <div className="flex flex-col items-center gap-6 text-center">
            <div className="flex h-20 w-20 items-center justify-center border border-ui-black bg-ui-secondary shadow-soft-sm">
              <Trophy size={38} />
            </div>
            <div>
              <UiLabel className="mb-2 block text-ui-accent">本轮完成</UiLabel>
              <h1 className="text-4xl font-black md:text-5xl">语意训练完成</h1>
              <p className="mt-2 font-bold text-ui-black/65">你完成了所有 chunk 理解题和整句问答。</p>
            </div>
            <div className="grid w-full grid-cols-3 gap-3">
              <div className="border border-ui-black bg-white p-3 shadow-soft-sm">
                <span className="block text-xs font-black text-ui-black/55">练习项</span>
                <strong className="text-2xl font-black">{TOTAL_EXERCISES}</strong>
              </div>
              <div className="border border-ui-black bg-white p-3 shadow-soft-sm">
                <span className="block text-xs font-black text-ui-black/55">答对</span>
                <strong className="text-2xl font-black">{session.correctCount}</strong>
              </div>
              <div className="border border-ui-black bg-white p-3 shadow-soft-sm">
                <span className="block text-xs font-black text-ui-black/55">正确率</span>
                <strong className="text-2xl font-black">{correctRate}%</strong>
              </div>
            </div>
            <div className="flex flex-wrap justify-center gap-3">
              <UiButton onClick={resetSession}>
                <RotateCcw size={18} />
                再练一次
              </UiButton>
              <UiButton variant="outline" onClick={() => setView({ name: "dashboard" })}>
                <ArrowLeft size={18} />
                返回首页
              </UiButton>
            </div>
          </div>
        </UiCard>
      )}

      {session.phase !== "segmentation" && session.phase !== "complete" && (
        <div className="mt-4 flex items-center justify-between px-1 text-sm font-black text-ui-black/55">
          <span>本轮进度 {overallProgress}%</span>
          <span>已完成 {session.answeredCount} / {TOTAL_EXERCISES} 项</span>
        </div>
      )}
    </section>
  );
}
