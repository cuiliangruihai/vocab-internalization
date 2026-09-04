import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, ArrowLeft, ArrowRight, Check, ChevronRight, Clock3, FileText, Gauge, Headphones, Image as ImageIcon, Loader2, Pause, Play, Plus, RotateCcw, Save, Trash2, Upload, X } from "lucide-react";
import { request, upload } from "../api/client";
import { NeoButton, NeoCard, NeoInput, NeoLabel, NeoSelect, NeoTextarea } from "../components/neo";
import { BackButton } from "../components/ui";
import { WordCardModal, createWordCardPreview } from "../components/WordCardModal";
import { senseToneFor } from "../lib/senses";
import type { ExamAnnotation, ExamAnnotationColor, ExamAudioAsset, ExamAudioSegment, ExamAttempt, ExamCategory, ExamContentBlock, ExamPaper, ExamPaperSummary, ExamQuestion, ExamSection, Item, LookupResult, View } from "../types";

type Setter = (view: View) => void;
type Screen = "library" | "detail" | "review" | "attempt" | "results";
type PendingAnnotation = {
  contentBlockId: string;
  sectionId: string | null;
  startOffset: number;
  endOffset: number;
  selectedText: string;
  left: number;
  top: number;
  placement: "above" | "below";
};

const annotationColors: Array<{ key: ExamAnnotationColor; label: string }> = [
  { key: "yellow", label: "黄色" },
  { key: "teal", label: "青色" },
  { key: "coral", label: "红色" },
  { key: "blue", label: "蓝色" },
  { key: "purple", label: "紫色" },
];

const questionBindColors: ExamAnnotationColor[] = ["yellow", "teal", "coral", "blue", "purple"];
const questionBindPalette: Record<ExamAnnotationColor, { background: string; border: string }> = {
  yellow: { background: "#f5dea1", border: "#d3ad54" },
  teal: { background: "#d8f0ea", border: "#77bdae" },
  coral: { background: "#ffe2dd", border: "#d9897d" },
  blue: { background: "#dceafa", border: "#7ba3d0" },
  purple: { background: "#e9ddf7", border: "#a88acb" },
};

function questionBindColor(position: number): ExamAnnotationColor {
  return questionBindColors[position % questionBindColors.length];
}

function displayAnnotationColor(annotation: ExamAnnotation, questions: ExamQuestion[]): ExamAnnotationColor {
  if (!annotation.question_id) return annotation.color;
  const questionIndex = questions.findIndex((question) => question.id === annotation.question_id);
  return questionIndex >= 0 ? questionBindColor(questionIndex) : annotation.color;
}

type SectionNavTone = "listening" | "cloze" | "reading" | "shared" | "translation" | "writing";

function sectionNavTone(section: ExamSection, questions: ExamQuestion[]): SectionNavTone {
  const sectionQuestions = questions.filter((question) => question.section_id === section.id);
  const types = new Set(sectionQuestions.map((question) => question.question_type));
  if (/listening|听力/i.test(section.title)) return "listening";
  if (types.has("long_text")) return "writing";
  if (types.has("short_text") || types.has("short_answer")) return "translation";
  if (types.has("shared_choice")) return "shared";
  if (/reading|阅读|text\s*[1-4]/i.test(section.title)) return "reading";
  return "cloze";
}

function selectedOptionText(question: ExamQuestion, value: string): string {
  const normalized = value.trim();
  if (!normalized) return "待选择";
  const option = question.options.find((item) => item.key.toUpperCase() === normalized.toUpperCase());
  return option ? `${option.key} ${option.text}` : normalized;
}

function isInstructionNumber(content: string, match: RegExpExecArray): boolean {
  const before = content.slice(Math.max(0, match.index - 24), match.index);
  const after = content.slice(match.index + match[0].length, match.index + match[0].length + 24);
  return /(?:question|item|section|part)\s*$/i.test(before) || /^\s*(?:(?:points?|marks?|minutes?|questions?|blanks?|items?)\b|[题分])/.test(after);
}

function getTextOffset(container: HTMLElement, node: Node, offset: number): number {
  const range = document.createRange();
  range.selectNodeContents(container);
  range.setEnd(node, offset);
  return range.toString().length;
}

function getRangeBoundary(container: HTMLElement, offset: number): { node: Node; offset: number } | null {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  let current = walker.nextNode();
  let consumed = 0;
  let last: Node | null = null;
  while (current) {
    last = current;
    const length = current.textContent?.length || 0;
    if (offset <= consumed + length) return { node: current, offset: Math.max(0, offset - consumed) };
    consumed += length;
    current = walker.nextNode();
  }
  return last ? { node: last, offset: last.textContent?.length || 0 } : null;
}

function createRangeFromOffsets(container: HTMLElement, startOffset: number, endOffset: number): Range | null {
  const start = getRangeBoundary(container, startOffset);
  const end = getRangeBoundary(container, endOffset);
  if (!start || !end) return null;
  const range = document.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  return range;
}

function parseServerTimestamp(value: string) {
  const normalized = value.includes("T") ? value : value.replace(" ", "T");
  return Date.parse(/[zZ]|[+-]\d{2}:?\d{2}$/.test(normalized) ? normalized : `${normalized}Z`);
}

function renderAnnotatedText(content: string, annotations: ExamAnnotation[], baseOffset = 0): ReactNode[] {
  const relevant = annotations
    .filter((annotation) => annotation.end_offset > baseOffset && annotation.start_offset < baseOffset + content.length)
    .sort((left, right) => left.start_offset - right.start_offset || left.end_offset - right.end_offset);
  if (relevant.length === 0) return [content];

  const pieces: ReactNode[] = [];
  let cursor = 0;
  relevant.forEach((annotation) => {
    const start = Math.max(cursor, annotation.start_offset - baseOffset, 0);
    const end = Math.min(content.length, annotation.end_offset - baseOffset);
    if (end <= start) return;
    if (start > cursor) pieces.push(content.slice(cursor, start));
    pieces.push(
      <mark key={`${annotation.id}-${baseOffset}-${start}`} title={annotation.selected_text} className={`exam-annotation-fallback exam-highlight-${annotation.color}`}>
        {content.slice(start, end)}
      </mark>,
    );
    cursor = end;
  });
  if (cursor < content.length) pieces.push(content.slice(cursor));
  return pieces;
}

const statusLabels: Record<string, string> = {
  queued: "排队中", converting: "转换 PDF", extracting: "提取题目", validating: "后台校验",
  needs_review: "需要校对", needs_audio: "待补听力", ready: "可以作答", failed: "处理失败",
};

const answerStatusLabels: Record<string, string> = {
  missing: "待补答案", processing: "正在解析答案", ready: "已有答案", partial: "答案不完整", invalid: "答案需检查", failed: "答案解析失败",
};

const examCategoryLabels: Record<ExamCategory, string> = {
  cet4: "CET4",
  cet6: "CET6",
  kaoyan: "考研",
  ielts: "雅思",
  other: "其他",
};

const completionLabels: Record<string, string> = {
  not_started: "未完成",
  in_progress: "进行中",
  completed: "已完成",
};

type ExamListResponse = { papers: ExamPaperSummary[] };
type ExamVocabProgress = NonNullable<ExamPaperSummary["vocab_progress"]>;
type ExamVocabProgressResponse = { progress: Record<string, ExamVocabProgress> };
let activeExamListRequest: Promise<ExamListResponse> | null = null;
let activeExamVocabProgressRequest: Promise<ExamVocabProgressResponse> | null = null;

function requestExamList() {
  if (!activeExamListRequest) {
    activeExamListRequest = request<ExamListResponse>("/exams?include_vocab_progress=false").finally(() => {
      activeExamListRequest = null;
    });
  }
  return activeExamListRequest;
}

function requestExamVocabProgress() {
  if (!activeExamVocabProgressRequest) {
    activeExamVocabProgressRequest = request<ExamVocabProgressResponse>("/exams/vocab-progress").finally(() => {
      activeExamVocabProgressRequest = null;
    });
  }
  return activeExamVocabProgressRequest;
}

const typeLabels: Record<string, string> = {
  single_choice: "单选题", shared_choice: "共用选项", short_answer: "填空/简答题", short_text: "翻译题", long_text: "写作题",
};

function jobProgress(paper: ExamPaperSummary | ExamPaper | null) {
  return Math.max(0, Math.min(100, paper?.latest_job?.progress ?? (paper?.status === "ready" ? 100 : 0)));
}

function answerMap(attempt: ExamAttempt) {
  return Object.fromEntries(attempt.answers.map((answer) => [answer.question_id, answer.answer || ""]));
}

function paperCategory(paper: ExamPaperSummary | ExamPaper): ExamCategory {
  if (paper.exam_category) return paper.exam_category;
  const value = `${paper.title} ${paper.original_name}`;
  if (/CET\s*4|四级/i.test(value)) return "cet4";
  if (/CET\s*6|六级/i.test(value)) return "cet6";
  if (/考研|英语[（(]?[一二][）)]?|english[_ -]?(?:one|two)/i.test(value)) return "kaoyan";
  if (/IELTS|雅思/i.test(value)) return "ielts";
  return "other";
}

function isCetPaper(paper: ExamPaperSummary | ExamPaper) {
  const category = paperCategory(paper);
  return category === "cet4" || category === "cet6";
}

function isListeningSection(section: ExamSection | undefined) {
  return Boolean(section && /listening|听力/i.test(section.title));
}

function examVocabCoverage(paper: ExamPaperSummary) {
  const progress = paper.vocab_progress;
  const fallbackLabels: Record<ExamCategory, string> = { cet4: "CET4", cet6: "CET6", kaoyan: "考研", ielts: "雅思", other: "考研" };
  return {
    label: progress?.coverage_label || fallbackLabels[paperCategory(paper)],
    words: progress?.coverage_words ?? progress?.kaoyan_words ?? 0,
    percent: progress?.coverage_percent ?? progress?.kaoyan_percent ?? 0,
  };
}

function formatAudioTime(milliseconds: number) {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function audioSegmentRange(segment: ExamAudioSegment) {
  if (segment.question_start && segment.question_end) return `第 ${segment.question_start}–${segment.question_end} 题`;
  if (segment.question_start) return `第 ${segment.question_start} 题`;
  return "按录音片段";
}

export function ExamsPage({ setView, flash }: { setView: Setter; flash: (message: string) => void }) {
  const [papers, setPapers] = useState<ExamPaperSummary[]>([]);
  const [paper, setPaper] = useState<ExamPaper | null>(null);
  const [screen, setScreen] = useState<Screen>("library");
  const [attempt, setAttempt] = useState<ExamAttempt | null>(null);
  const [resultAttemptId, setResultAttemptId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [vocabProgressLoading, setVocabProgressLoading] = useState(false);
  const [error, setError] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  async function refreshList() {
    const data = await requestExamList();
    setPapers(data.papers);
    if (!data.papers.length) {
      setVocabProgressLoading(false);
      return;
    }
    setVocabProgressLoading(true);
    void requestExamVocabProgress()
      .then(({ progress }) => {
        setPapers((current) => current.map((item) => progress[item.id] ? { ...item, vocab_progress: progress[item.id] } : item));
      })
      .catch(() => {})
      .finally(() => setVocabProgressLoading(false));
  }

  async function loadPaper(id: string) {
    const data = await request<ExamPaper>(`/exams/${id}`);
    setPaper(data);
    setSelectedId(id);
    setError("");
    return data;
  }

  useEffect(() => {
    refreshList().catch((err) => setError(err instanceof Error ? err.message : "试卷库加载失败")).finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    if (!selectedId || !paper) return;
    const busy = ["queued", "converting", "extracting", "validating"].includes(paper.status)
      || ["queued", "running"].includes(paper.latest_job?.status ?? "")
      || paper.answer_key_status === "processing";
    if (!busy) return;
    const timer = window.setInterval(() => {
      loadPaper(selectedId).then(refreshList).catch(() => {});
    }, 1500);
    return () => window.clearInterval(timer);
  }, [selectedId, paper?.status, paper?.latest_job?.status, paper?.answer_key_status]);

  async function choosePdf(file?: File) {
    if (!file) return;
    const form = new FormData();
    form.append("file", file);
    setUploading(true);
    try {
      const created = await upload<ExamPaperSummary>("/exams/import", form);
      await refreshList();
      await loadPaper(created.id);
      setScreen("detail");
      flash("试卷已进入后台解析");
    } catch (err) {
      flash(err instanceof Error ? err.message : "试卷上传失败");
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  async function openPaper(id: string) {
    try {
      await loadPaper(id);
      setScreen("detail");
    } catch (err) {
      flash(err instanceof Error ? err.message : "试卷打开失败");
    }
  }

  async function togglePaperLearning(id: string, started: boolean) {
    try {
      const updated = await request<ExamPaperSummary>(`/exams/${id}/learning`, { method: "PATCH", body: JSON.stringify({ started }) });
      setPapers((current) => current.map((item) => item.id === id ? { ...item, is_learning: updated.is_learning } : item));
      flash(started ? "已加入开始学习" : "已取消开始学习");
    } catch (err) {
      flash(err instanceof Error ? err.message : "学习状态更新失败");
    }
  }

  function openResults(id: string) {
    setResultAttemptId(id);
    setScreen("results");
  }

  return (
    <section className="page max-w-7xl">
      {screen === "library" && (
        <ExamLibrary
          papers={papers}
          loading={loading}
          uploading={uploading}
          vocabProgressLoading={vocabProgressLoading}
          error={error}
          fileRef={fileRef}
          onChoose={choosePdf}
          onOpen={openPaper}
          onToggleLearning={togglePaperLearning}
          setView={setView}
        />
      )}
      {screen === "detail" && paper && (
        <ExamDetail
          paper={paper}
          onBack={() => { setScreen("library"); refreshList().catch(() => {}); }}
          onReview={() => setScreen("review")}
          onAttempt={(next) => { setAttempt(next); setScreen("attempt"); }}
          onResults={openResults}
          onRefresh={() => loadPaper(paper.id)}
          flash={flash}
        />
      )}
      {screen === "review" && paper && (
        <ExamReview
          paper={paper}
          onBack={() => setScreen("detail")}
          onSaved={(next) => setPaper(next)}
          flash={flash}
        />
      )}
      {screen === "attempt" && paper && attempt && (
        <ExamAttemptView
          paper={paper}
          initialAttempt={attempt}
          onExit={() => setScreen("detail")}
          onSubmitted={openResults}
          flash={flash}
        />
      )}
      {screen === "results" && resultAttemptId && (
        <ExamResults attemptId={resultAttemptId} onBack={() => setScreen("detail")} />
      )}
    </section>
  );
}

function ExamLibrary({ papers, loading, uploading, vocabProgressLoading, error, fileRef, onChoose, onOpen, onToggleLearning, setView }: {
  papers: ExamPaperSummary[];
  loading: boolean;
  uploading: boolean;
  vocabProgressLoading: boolean;
  error: string;
  fileRef: React.RefObject<HTMLInputElement | null>;
  onChoose: (file?: File) => void;
  onOpen: (id: string) => void;
  onToggleLearning: (id: string, started: boolean) => void;
  setView: Setter;
}) {
  const [category, setCategory] = useState<ExamCategory | "all">("all");
  const [learningFilter, setLearningFilter] = useState<"all" | "learning" | "not_learning">("learning");
  const filteredPapers = papers.filter((paper) => {
    const matchesCategory = category === "all" || paperCategory(paper) === category;
    const matchesLearning = learningFilter === "all" || (learningFilter === "learning" ? Boolean(paper.is_learning) : !paper.is_learning);
    return matchesCategory && matchesLearning;
  });
  return (
    <div className="py-8">
      <BackButton onClick={() => setView({ name: "dashboard" })} />
      <div className="mt-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <NeoLabel className="mb-2 block text-neo-accent">在线试卷</NeoLabel>
          <h1 className="text-4xl font-black tracking-tight md:text-6xl">上传，作答，复盘</h1>
          <p className="mt-3 max-w-2xl font-bold text-neo-black/60">上传英语标准化试卷，系统会保留原页并把题目重排成可交互的网页答卷。</p>
        </div>
        <label className="inline-flex cursor-pointer items-center gap-2 border-4 border-neo-black bg-neo-accent px-5 py-3 font-black text-white shadow-neo-sm active:translate-x-1 active:translate-y-1 active:shadow-none">
          {uploading ? <Loader2 className="spin" size={19} /> : <Upload size={19} />}
          {uploading ? "上传中" : "上传 PDF"}
          <input ref={fileRef} hidden type="file" accept="application/pdf,.pdf" disabled={uploading} onChange={(event) => onChoose(event.target.files?.[0])} />
        </label>
      </div>
      {error && <div className="mt-5 border-4 border-neo-black bg-neo-secondary p-4 font-black text-neo-accent">{error}</div>}
      <div className="mt-7 flex flex-wrap items-end justify-between gap-4 border-4 border-neo-black bg-white p-4 shadow-neo-sm">
        <div className="flex w-full flex-wrap gap-4">
          <label className="block w-full max-w-xs"><NeoLabel className="mb-2 block">考试类型</NeoLabel><NeoSelect value={category} onChange={(event) => setCategory(event.target.value as ExamCategory | "all")} aria-label="按考试类型筛选">
            <option value="all">全部试卷</option>
            <option value="cet4">CET4</option>
            <option value="cet6">CET6</option>
            <option value="kaoyan">考研</option>
            <option value="ielts">雅思</option>
          </NeoSelect></label>
          <label className="block w-full max-w-xs"><NeoLabel className="mb-2 block">学习状态</NeoLabel><NeoSelect value={learningFilter} onChange={(event) => setLearningFilter(event.target.value as "all" | "learning" | "not_learning")} aria-label="按学习状态筛选">
            <option value="all">全部试卷</option>
            <option value="learning">我选择学习的</option>
            <option value="not_learning">未选择学习的</option>
          </NeoSelect></label>
        </div>
        <span className="font-black text-neo-black/55">显示 {filteredPapers.length} / {papers.length} 份{vocabProgressLoading ? " · 词汇进度计算中" : ""}</span>
      </div>
      <div className="mt-8 grid gap-5 md:grid-cols-2 lg:grid-cols-3">
        {loading && <NeoCard className="p-6"><Loader2 className="spin" /> 正在加载试卷库</NeoCard>}
        {!loading && !filteredPapers.length && <NeoCard className="p-8 md:col-span-2 lg:col-span-3" color="secondary"><FileText size={30} /><h2 className="mt-3 text-2xl font-black">{papers.length ? "当前筛选无试卷" : "还没有试卷"}</h2><p className="mt-2 font-bold text-neo-black/60">{papers.length ? "可以更换考试类型或学习状态。" : "先上传一份 PDF，后台解析完成后就能开始答题。"}</p></NeoCard>}
        {filteredPapers.map((item) => {
          const coverage = examVocabCoverage(item);
          return <article key={item.id} className={`flex min-h-full flex-col bg-white p-5 text-left shadow-neo transition-transform hover:-translate-y-1 ${item.is_learning ? "ring-4 ring-neo-secondary/70" : ""}`}>
            <button type="button" onClick={() => onOpen(item.id)} className="exam-paper-open-button flex flex-1 flex-col text-left active:translate-x-1 active:translate-y-1">
              <div className="flex items-start justify-between gap-3"><div className="flex flex-wrap gap-2"><span className="border-2 border-neo-black bg-neo-secondary px-2 py-1 text-xs font-black">{examCategoryLabels[paperCategory(item)]}</span>{item.exam_year && <span className="border-2 border-neo-black bg-white px-2 py-1 text-xs font-black">{item.exam_year}</span>}<span className="border-2 border-neo-black bg-neo-muted px-2 py-1 text-xs font-black">{statusLabels[item.status] || item.status}</span>{item.is_learning && <span className="border-2 border-neo-black bg-neo-accent px-2 py-1 text-xs font-black text-white">学习中</span>}{isCetPaper(item) && <span className={`border-2 border-neo-black px-2 py-1 text-xs font-black ${item.audio_status === "ready" ? "bg-neo-secondary" : "bg-neo-cream text-neo-accent"}`}>{item.audio_status === "ready" ? `听力 ${item.audio_ready_count || 0}/${item.audio_required_count || 1}` : "听力待同步"}</span>}</div><FileText size={22} /></div>
              <h2 className="mt-5 line-clamp-2 text-2xl font-black">{item.title}</h2>
              <p className="mt-2 truncate text-sm font-bold text-neo-black/50">{item.original_name}</p>
              <div className="mt-5 h-3 border-2 border-neo-black bg-white"><i className="block h-full bg-neo-accent" style={{ width: `${jobProgress(item)}%` }} /></div>
              <div className="mt-3 flex flex-wrap justify-between gap-2 text-sm font-black"><span>{item.question_count || 0} 题 · {item.total_pages || 0} 页</span><span>{answerStatusLabels[item.answer_key_status] || item.answer_key_status}</span></div>
              <div className="mt-2 text-sm font-black text-neo-accent">{completionLabels[item.completion_status || "not_started"] || "未完成"}</div>
            {item.vocab_progress && item.vocab_progress.total_words > 0 && <div className="mt-4 border-t-2 border-neo-black/10 pt-3">
              <div className="flex items-center justify-between gap-2 text-xs font-black"><span>试卷词汇进度</span><span className="text-neo-black/50">{item.vocab_progress.total_words} 个独立词</span></div>
              <div className="mt-2 flex items-center justify-between gap-3 text-xs font-black">
                <span>{coverage.label} 词汇覆盖 <strong className="text-neo-secondary">{coverage.percent}%</strong></span>
                <span className="text-neo-black/50">{coverage.words}/{item.vocab_progress.total_words}</span>
              </div>
              <div className="mt-1 h-3 overflow-hidden border-2 border-neo-black bg-white" title={`${coverage.label} 词汇覆盖 ${coverage.percent}%`} aria-label={`${coverage.label} 词汇覆盖 ${coverage.percent}%`}><i className="block h-full bg-neo-secondary" style={{ width: `${Math.min(100, Math.max(0, coverage.percent))}%` }} /></div>
              <div className="mt-2 flex items-center justify-between gap-3 text-xs font-black">
                <span>已加入学习 <strong className="text-neo-accent">{item.vocab_progress.learned_percent}%</strong></span>
                <span>单阅读掌握 <strong className="text-neo-accent">{item.vocab_progress.reading_mastered_percent ?? 0}%</strong></span>
                <span>完全掌握 <strong>{item.vocab_progress.fully_mastered_percent ?? item.vocab_progress.mastered_percent}%</strong></span>
              </div>
              <div className="relative mt-1 h-3 overflow-hidden border-2 border-neo-black bg-white" title={`已加入学习 ${item.vocab_progress.learned_percent}%，单阅读掌握 ${item.vocab_progress.reading_mastered_percent ?? 0}%，完全掌握 ${item.vocab_progress.fully_mastered_percent ?? item.vocab_progress.mastered_percent}%`}>
                <i className="absolute inset-y-0 left-0 flex bg-neo-secondary" style={{ width: `${Math.min(100, Math.max(0, item.vocab_progress.learned_percent))}%` }}>
                  <i className="block h-full bg-neo-accent" style={{ width: `${item.vocab_progress.learned_percent > 0 ? Math.min(100, Math.max(0, (item.vocab_progress.reading_mastered_percent ?? 0) / item.vocab_progress.learned_percent * 100)) : 0}%` }} />
                  <i className="block h-full bg-neo-black" style={{ width: `${item.vocab_progress.learned_percent > 0 ? Math.min(100, Math.max(0, (item.vocab_progress.fully_mastered_percent ?? item.vocab_progress.mastered_percent) / item.vocab_progress.learned_percent * 100)) : 0}%` }} />
                </i>
              </div>
              <div className="mt-1 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[11px] font-bold text-neo-black/50">
                <span>学习 {item.vocab_progress.learned_words}/{item.vocab_progress.total_words}</span>
                <span>阅读 {item.vocab_progress.reading_mastered_words ?? 0}/{item.vocab_progress.total_words}</span>
                <span>完全 {item.vocab_progress.fully_mastered_words ?? item.vocab_progress.mastered_words}/{item.vocab_progress.total_words}</span>
              </div>
            </div>}
              <div className="mt-auto border-t-2 border-neo-black/10 pt-3">
              {item.latest_attempt && <p className="mb-2 text-sm font-bold text-neo-accent">{item.latest_attempt.status === "submitted" ? `最近得分 ${Math.round(item.latest_attempt.score ?? 0)}%` : "有未完成答卷，可继续"}</p>}
              <div className="flex items-center justify-between gap-3 text-sm font-black"><span>{item.latest_attempt?.status === "in_progress" ? "继续答题" : "打开试卷"}</span><span className="inline-flex items-center gap-1 text-neo-accent">查看详情 <ArrowRight size={16} /></span></div>
              </div>
            </button>
            <button type="button" onClick={() => onToggleLearning(item.id, !item.is_learning)} className={`mt-3 inline-flex items-center justify-center gap-2 border-2 border-neo-black px-3 py-2 text-sm font-black shadow-neo-sm ${item.is_learning ? "bg-neo-secondary" : "bg-white"}`}>
              <Check size={16} />{item.is_learning ? "已选择学习 · 取消" : "选择开始学习"}
            </button>
          </article>;
        })}
      </div>
    </div>
  );
}

function ExamDetail({ paper, onBack, onReview, onAttempt, onResults, onRefresh, flash }: {
  paper: ExamPaper;
  onBack: () => void;
  onReview: () => void;
  onAttempt: (attempt: ExamAttempt) => void;
  onResults: (attemptId: string) => void;
  onRefresh: () => Promise<unknown>;
  flash: (message: string) => void;
}) {
  const [starting, setStarting] = useState<string | null>(null);
  const [keyText, setKeyText] = useState("");
  const [keyFile, setKeyFile] = useState<File | null>(null);
  const [keyLoading, setKeyLoading] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [completionLoading, setCompletionLoading] = useState(false);
  const [learningLoading, setLearningLoading] = useState(false);
  const [audioSyncing, setAudioSyncing] = useState(false);

  async function start(mode: "practice" | "mock", fresh = false) {
    setStarting(mode);
    try {
      const next = await request<ExamAttempt>(`/exams/${paper.id}/attempts`, { method: "POST", body: JSON.stringify({ mode, duration_seconds: 10_800, fresh }) });
      onAttempt(next);
    } catch (err) {
      flash(err instanceof Error ? err.message : "答卷启动失败");
    } finally { setStarting(null); }
  }

  async function submitKey() {
    if (!keyFile && !keyText.trim()) return;
    const form = new FormData();
    if (keyFile) form.append("file", keyFile);
    if (keyText.trim()) form.append("text", keyText.trim());
    setKeyLoading(true);
    try {
      await upload(`/exams/${paper.id}/answer-key`, form);
      setKeyText(""); setKeyFile(null);
      flash("答案已进入后台解析");
      await onRefresh();
    } catch (err) { flash(err instanceof Error ? err.message : "答案上传失败"); }
    finally { setKeyLoading(false); }
  }

  async function removePaper() {
    if (!window.confirm("确认删除这份试卷、原始 PDF 和所有答卷吗？")) return;
    setDeleting(true);
    try { await request(`/exams/${paper.id}`, { method: "DELETE" }); onBack(); flash("试卷已删除"); }
    catch (err) { flash(err instanceof Error ? err.message : "删除失败"); }
    finally { setDeleting(false); }
  }

  async function toggleCompletion() {
    const completed = paper.completion_status === "completed";
    setCompletionLoading(true);
    try {
      await request(`/exams/${paper.id}/completion`, { method: "PATCH", body: JSON.stringify({ completed: !completed }) });
      await onRefresh();
      flash(completed ? "已取消完成标记" : "试卷已标记完成");
    } catch (err) { flash(err instanceof Error ? err.message : "完成状态更新失败"); }
    finally { setCompletionLoading(false); }
  }

  async function toggleLearning() {
    const started = !paper.is_learning;
    setLearningLoading(true);
    try {
      await request(`/exams/${paper.id}/learning`, { method: "PATCH", body: JSON.stringify({ started }) });
      await onRefresh();
      flash(started ? "已选择这份试卷作为学习内容" : "已取消这份试卷的学习选择");
    } catch (err) { flash(err instanceof Error ? err.message : "学习状态更新失败"); }
    finally { setLearningLoading(false); }
  }

  async function syncAudio() {
    setAudioSyncing(true);
    try {
      await request(`/exams/${paper.id}/audio/sync`, { method: "POST" });
      await onRefresh();
      flash("真实听力音频已进入同步队列");
    } catch (err) { flash(err instanceof Error ? err.message : "听力音频同步失败"); }
    finally { setAudioSyncing(false); }
  }

  const sectionTitleById = new Map(paper.sections.map((section) => [section.id, section.title.toLowerCase()]));
  const questionsIn = (predicate: (question: ExamQuestion, sectionTitle: string) => boolean) => paper.questions.filter((question) => predicate(question, sectionTitleById.get(question.section_id || "") || ""));
  const clozeQuestions = questionsIn((question, sectionTitle) => question.question_type === "single_choice" && (/use of english|完形/.test(sectionTitle) || (question.number >= 1 && question.number <= 20)));
  const readingQuestions = questionsIn((question, sectionTitle) => question.question_type === "single_choice" && (/reading|阅读|text\s*[1-4]/.test(sectionTitle) || (question.number >= 21 && question.number <= 40)));
  const category = paperCategory(paper);
  const isCet = category === "cet4" || category === "cet6";
  const isIeltsReading = /IELTS/i.test(paper.title);
  const detailCounts = isIeltsReading ? [
    ["阅读段落", paper.sections.filter((section) => paper.questions.some((question) => question.section_id === section.id)).length],
    ["选择/判断", paper.questions.filter((question) => question.question_type === "single_choice").length],
    ["填空/简答", paper.questions.filter((question) => question.question_type === "short_answer").length],
    ["试卷题数", paper.questions.length],
  ] as const : isCet ? [
    ["写作", paper.questions.filter((question) => question.question_type === "long_text").length],
    ["听力", paper.questions.filter((question) => question.question_type === "single_choice" && question.number <= 25).length],
    ["选词填空", paper.questions.filter((question) => question.question_type === "shared_choice" && question.number >= 26 && question.number <= 35).length],
    ["段落匹配", paper.questions.filter((question) => question.question_type === "shared_choice" && question.number >= 36 && question.number <= 45).length],
    ["阅读理解", paper.questions.filter((question) => question.question_type === "single_choice" && question.number >= 46 && question.number <= 55).length],
    ["翻译", paper.questions.filter((question) => question.question_type === "short_text").length],
    ["客观题", paper.questions.filter((question) => question.question_type === "single_choice" || question.question_type === "shared_choice").length],
  ] as const : [
    ["完形填空", clozeQuestions.length],
    ["阅读理解", readingQuestions.length],
    ["7 选 5", paper.questions.filter((question) => question.question_type === "shared_choice").length],
    ["翻译", paper.questions.filter((question) => question.question_type === "short_text").length],
    ["写作", paper.questions.filter((question) => question.question_type === "long_text").length],
  ] as const;
  const busy = ["queued", "converting", "extracting", "validating"].includes(paper.status);
  const completed = paper.completion_status === "completed";
  const audioBusy = paper.audio_status === "syncing" || ["queued", "running"].includes(paper.latest_job?.status || "") && paper.latest_job?.kind === "audio_sync";
  const canStart = paper.status === "ready" && (!isCet || paper.audio_status === "ready");
  return (
    <div className="py-8">
      <BackButton onClick={onBack} />
      <div className="mt-6 flex flex-wrap items-start justify-between gap-4">
        <div><NeoLabel className="mb-2 block text-neo-accent">试卷详情</NeoLabel><h1 className="max-w-3xl text-4xl font-black tracking-tight md:text-6xl">{paper.title}</h1><p className="mt-3 font-bold text-neo-black/60">{paper.original_name} · {paper.total_pages || "-"} 页 · {paper.questions.length} 题</p><div className="mt-3 flex flex-wrap gap-2"><span className="border-2 border-neo-black bg-neo-secondary px-2 py-1 text-xs font-black">{examCategoryLabels[paperCategory(paper)]}</span>{paper.exam_year && <span className="border-2 border-neo-black bg-white px-2 py-1 text-xs font-black">{paper.exam_year}</span>}<span className="border-2 border-neo-black bg-neo-muted px-2 py-1 text-xs font-black">{completionLabels[paper.completion_status || "not_started"] || "未完成"}</span></div></div>
        <div className="flex flex-wrap items-center gap-3"><NeoButton variant={paper.is_learning ? "secondary" : "primary"} onClick={toggleLearning} disabled={learningLoading}><Check size={17} />{learningLoading ? "更新中" : paper.is_learning ? "已选择学习 · 取消" : "选择开始学习"}</NeoButton><NeoButton variant={completed ? "secondary" : "outline"} onClick={toggleCompletion} disabled={completionLoading}><Check size={17} />{completionLoading ? "更新中" : completed ? "取消完成" : "标记完成"}</NeoButton><button onClick={removePaper} disabled={deleting} className="inline-flex items-center gap-2 border-4 border-neo-black bg-white px-3 py-2 font-black text-neo-accent shadow-neo-sm disabled:opacity-50"><Trash2 size={17} />{deleting ? "删除中" : "删除"}</button></div>
      </div>
      {busy && <ProgressPanel paper={paper} />}
      {paper.status === "failed" && <div className="mt-6 border-4 border-neo-black bg-neo-secondary p-5"><p className="font-black text-neo-accent">{paper.last_error || "试卷处理失败"}</p><NeoButton className="mt-4" onClick={() => request(`/exams/${paper.id}/retry`, { method: "POST" }).then(onRefresh).catch((err) => flash(err instanceof Error ? err.message : "重试失败"))}><RotateCcw size={17} />重试解析</NeoButton></div>}
      {paper.status === "needs_review" && <div className="mt-6 flex items-center justify-between gap-4 border-4 border-neo-black bg-neo-secondary p-5"><div><p className="font-black text-neo-accent">有 {paper.issues.length || paper.questions.filter((q) => q.issue_codes.length).length} 个识别问题</p><p className="mt-1 text-sm font-bold">只需修正异常题目，不需要重新校对整份试卷。</p></div><NeoButton onClick={onReview}><AlertTriangle size={17} />开始校对</NeoButton></div>}
      {isCet && <ExamAudioGate paper={paper} syncing={audioSyncing || audioBusy} onSync={syncAudio} />}
      {canStart && <>
        <div className="mt-5 grid gap-5 lg:grid-cols-[1.3fr_0.7fr]">
          <NeoCard className="p-6" color="secondary"><NeoLabel className="mb-2 block">开始答题</NeoLabel><h2 className="text-3xl font-black">选择你的节奏</h2><p className="mt-2 max-w-xl font-bold text-neo-black/60">练习模式按小节提交并反馈；模考模式计时，最后统一交卷。答题会自动保存。</p><div className="mt-6 flex flex-wrap gap-3"><NeoButton onClick={() => start("practice")} disabled={Boolean(starting)}><Play size={17} />{starting === "practice" ? "准备中" : "开始练习"}</NeoButton><NeoButton variant="outline" onClick={() => start("mock")} disabled={Boolean(starting)}><Clock3 size={17} />{starting === "mock" ? "准备中" : "开始模考"}</NeoButton>{paper.latest_attempt?.status === "in_progress" && <NeoButton variant="secondary" onClick={() => start(paper.latest_attempt?.mode === "mock" ? "mock" : "practice")} disabled={Boolean(starting)}>继续上次答卷</NeoButton>}</div></NeoCard>
          <NeoCard className="p-6" hover={false}><NeoLabel className="mb-2 block">参考答案</NeoLabel><h2 className="text-2xl font-black">{answerStatusLabels[paper.answer_key_status] || "答案需检查"}</h2><p className="mt-2 text-sm font-bold text-neo-black/60">没有答案也可以作答；配置后客观题会自动判分。手工填写的答案优先保留。</p><label className="mt-4 flex cursor-pointer items-center gap-2 border-4 border-neo-black bg-white px-3 py-2 font-black"><Upload size={16} />{keyFile ? keyFile.name : "上传答案 PDF / 图片 / 文本"}<input hidden type="file" accept=".pdf,.png,.jpg,.jpeg,.txt,.md" onChange={(event) => setKeyFile(event.target.files?.[0] || null)} /></label><textarea value={keyText} onChange={(event) => setKeyText(event.target.value)} className="mt-3 min-h-[72px] w-full border-4 border-neo-black bg-white p-3 font-bold" placeholder="或粘贴：1.C 2.A 3.B ..." /><NeoButton className="mt-3" onClick={submitKey} disabled={keyLoading || (!keyFile && !keyText.trim())}><Save size={16} />{keyLoading ? "提交中" : "提交答案"}</NeoButton></NeoCard>
        </div>
        <div className="mt-4 grid grid-cols-2 gap-2 md:grid-cols-4 xl:grid-cols-7">{detailCounts.map(([label, count]) => <div key={label} className="border-4 border-neo-black bg-white p-2.5 shadow-neo-sm"><span className="text-[11px] font-black text-neo-black/60">{label}</span><strong className="mt-0.5 block text-xl font-black">{count} <small className="text-xs text-neo-black/55">{isIeltsReading && label === "阅读段落" ? "篇" : "题"}</small></strong></div>)}</div>
      </>}
      <div className="mt-8 border-t-4 border-neo-black pt-5"><p className="text-sm font-bold text-neo-black/50">原始材料核对</p><a className="mt-2 inline-flex items-center gap-2 font-black text-neo-accent underline" href={`/api/exams/${paper.id}/source`} target="_blank" rel="noreferrer"><FileText size={17} />在新标签页打开原始 PDF</a></div>
      {canStart && paper.latest_attempt?.status === "submitted" && <button onClick={() => onResults(paper.latest_attempt!.id!)} className="mt-4 font-black text-neo-accent underline">查看最近一次结果</button>}
    </div>
  );
}

function ExamAudioGate({ paper, syncing, onSync }: { paper: ExamPaper; syncing: boolean; onSync: () => void }) {
  const ready = paper.audio_status === "ready" && (paper.audio_ready_count || 0) >= (paper.audio_required_count || 1);
  const asset = paper.audio_assets?.find((item) => item.status === "ready") || paper.audio_assets?.[0];
  const sectionCount = new Set((asset?.segments || []).map((segment) => segment.section).filter(Boolean)).size;
  const error = asset?.error || (paper.audio_status === "failed" ? paper.last_error : null);
  return (
    <div className={`mt-6 border-4 border-neo-black p-5 shadow-neo-sm ${ready ? "bg-white" : "bg-neo-secondary"}`}>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="border-2 border-neo-black bg-neo-cream p-2"><Headphones size={22} /></div>
          <div>
            <NeoLabel className="mb-1 block text-neo-accent">CET 听力理解</NeoLabel>
            <h2 className="text-2xl font-black">{ready ? "真实音频已就绪" : syncing ? "正在同步真实音频" : "暂不能开始答题"}</h2>
            <p className="mt-1 max-w-2xl text-sm font-bold text-neo-black/65">
              {ready
                ? `已匹配 ${paper.audio_ready_count || 0}/${paper.audio_required_count || 1} 个真题音频，${sectionCount || 3} 个 Section 可按片段定位。`
                : "CET4/CET6 的听力必须使用对应套次的真题录音；音频未完整校验前，整份试卷不可作答。"}
            </p>
          </div>
        </div>
        <NeoButton size="sm" variant={ready ? "outline" : "primary"} onClick={onSync} disabled={syncing}>
          {syncing ? <Loader2 className="spin" size={16} /> : <RotateCcw size={16} />}
          {syncing ? "同步中" : ready ? "重新同步" : "同步真题音频"}
        </NeoButton>
      </div>
      {ready && asset && <div className="mt-4 flex flex-wrap gap-2 text-xs font-black">
        {(["A", "B", "C"] as const).map((section) => {
          const count = asset.segments.filter((segment) => segment.section === section).length;
          return <span key={section} className="border-2 border-neo-black bg-neo-cream px-2 py-1">Section {section} · {count ? `${count} 篇` : "已包含"}</span>;
        })}
        <span className="border-2 border-neo-black bg-neo-cream px-2 py-1">原文{asset.transcript.length ? "已同步" : "未提供"}</span>
      </div>}
      {error && <p className="mt-3 border-2 border-neo-black bg-white p-3 text-sm font-bold text-neo-accent">{error}</p>}
    </div>
  );
}

function ProgressPanel({ paper }: { paper: ExamPaper }) {
  return <div className="mt-8 border-4 border-neo-black bg-white p-6 shadow-neo"><div className="flex items-center justify-between gap-4"><div><p className="font-black text-neo-accent">{statusLabels[paper.status] || "处理中"}</p><h2 className="mt-1 text-2xl font-black">{paper.latest_job?.stage || "正在准备"}</h2></div><strong className="text-3xl font-black">{jobProgress(paper)}%</strong></div><div className="mt-5 h-5 border-4 border-neo-black bg-neo-cream"><i className="block h-full bg-neo-accent transition-all" style={{ width: `${jobProgress(paper)}%` }} /></div><p className="mt-3 text-sm font-bold text-neo-black/55">MinerU 在本机后台处理，不需要一直停留在当前页面。</p></div>;
}

function ExamReview({ paper, onBack, onSaved, flash }: { paper: ExamPaper; onBack: () => void; onSaved: (paper: ExamPaper) => void; flash: (message: string) => void }) {
  const flagged = paper.questions.filter((question) => question.issue_codes.length || question.confidence < 0.9);
  const [selected, setSelected] = useState(flagged[0]?.id || paper.questions[0]?.id || "");
  const question = paper.questions.find((item) => item.id === selected) || flagged[0];
  const [prompt, setPrompt] = useState(question?.prompt || "");
  const [correct, setCorrect] = useState(question?.correct_answer || "");
  const [saving, setSaving] = useState(false);

  useEffect(() => { setPrompt(question?.prompt || ""); setCorrect(question?.correct_answer || ""); }, [question?.id]);

  async function save() {
    if (!question) return;
    setSaving(true);
    try {
      const next = await request<ExamPaper>(`/exams/${paper.id}/questions/${question.id}`, { method: "PATCH", body: JSON.stringify({ prompt, correct_answer: correct || null, issue_codes: [] }) });
      onSaved(next); flash(`第 ${question.number} 题已修正`);
    } catch (err) { flash(err instanceof Error ? err.message : "保存失败"); }
    finally { setSaving(false); }
  }

  return <div className="py-8"><BackButton onClick={onBack} /><div className="mt-6"><NeoLabel className="mb-2 block text-neo-accent">识别校对</NeoLabel><h1 className="text-4xl font-black">修正异常题目</h1><p className="mt-2 font-bold text-neo-black/60">系统只列出低置信或结构异常的题目；确认题干和答案后清除问题标记。</p></div><div className="mt-6 grid gap-5 lg:grid-cols-[280px_1fr]"><div className="border-4 border-neo-black bg-white p-3 shadow-neo-sm"><p className="mb-3 font-black">问题清单 · {flagged.length}</p>{flagged.map((item) => <button key={item.id} onClick={() => setSelected(item.id)} className={`mb-2 flex w-full items-center justify-between border-4 border-neo-black p-3 text-left font-black ${item.id === question?.id ? "bg-neo-secondary" : "bg-white"}`}><span>第 {item.number} 题</span><AlertTriangle size={16} className="text-neo-accent" /></button>)}</div>{question ? <NeoCard className="p-6" hover={false}><div className="flex flex-wrap items-center justify-between gap-3"><span className="border-2 border-neo-black bg-neo-secondary px-2 py-1 text-sm font-black">第 {question.number} 题 · {typeLabels[question.question_type]}</span><button onClick={() => window.open(`/api/exams/${paper.id}/pages/${question.source_page || 1}`, "_blank")} className="font-black text-neo-accent underline">查看原页</button></div><label className="mt-5 block"><span className="mb-2 block font-black">题干 / 作答说明</span><textarea value={prompt} onChange={(event) => setPrompt(event.target.value)} className="min-h-[180px] w-full border-4 border-neo-black bg-white p-3 font-bold" /></label>{question.options.length > 0 && <div className="mt-5 grid gap-2 md:grid-cols-2">{question.options.map((option) => <div key={option.key} className="border-2 border-neo-black bg-neo-cream p-3 font-bold"><b>{option.key}</b> {option.text}</div>)}</div>}<label className="mt-5 block"><span className="mb-2 block font-black">参考答案（可选）</span><NeoInput value={correct} onChange={(event) => setCorrect(event.target.value)} placeholder="例如 C" /></label><NeoButton className="mt-5" onClick={save} disabled={saving}><Save size={17} />{saving ? "保存中" : "保存并清除问题"}</NeoButton></NeoCard> : <NeoCard className="p-6">没有需要校对的题目。</NeoCard>}</div></div>;
}

function ExamAttemptView({ paper, initialAttempt, onExit, onSubmitted, flash }: { paper: ExamPaper; initialAttempt: ExamAttempt; onExit: () => void; onSubmitted: (attemptId: string) => void; flash: (message: string) => void }) {
  const [attempt, setAttempt] = useState(initialAttempt);
  const [answers, setAnswers] = useState<Record<string, string>>(() => answerMap(initialAttempt));
  const [learningMode, setLearningMode] = useState(false);
  const [learningModalOpen, setLearningModalOpen] = useState(false);
  const questionSections = useMemo(() => paper.sections.filter((section) => paper.questions.some((question) => question.section_id === section.id)), [paper]);
  const [sectionId, setSectionId] = useState(questionSections[0]?.id || paper.questions[0]?.section_id || "");
  const [activeQuestionId, setActiveQuestionId] = useState(paper.questions.find((question) => question.section_id === sectionId)?.id || paper.questions[0]?.id || "");
  const [saving, setSaving] = useState(false);
  const [showPdf, setShowPdf] = useState(false);
  const [annotations, setAnnotations] = useState<ExamAnnotation[]>([]);
  const [playedMockAudioSections, setPlayedMockAudioSections] = useState<string[]>(() => (initialAttempt.audio_plays || []).map((play) => play.scope_key));
  const [remaining, setRemaining] = useState<number | null>(() => attempt.mode === "mock" && attempt.duration_seconds ? Math.max(0, attempt.duration_seconds - Math.floor((Date.now() - parseServerTimestamp(attempt.started_at)) / 1000)) : null);
  const answersRef = useRef<Record<string, string>>({});
  const timers = useRef<Record<string, number>>({});
  const submittedRef = useRef(false);
  const materialPaneRef = useRef<HTMLElement | null>(null);
  const answerPaneRef = useRef<HTMLElement | null>(null);

  answersRef.current = answers;

  const currentQuestions = paper.questions.filter((question) => question.section_id === sectionId);
  const currentSection = paper.sections.find((section) => section.id === sectionId);
  const currentAudio = paper.audio_assets?.find((asset) => asset.section_id === sectionId && asset.status === "ready")
    || paper.audio_assets?.find((asset) => asset.status === "ready");
  const listeningSection = isListeningSection(currentSection);
  const sharedQuestions = currentQuestions.filter((question) => question.question_type === "shared_choice");
  const isSharedChoiceSection = sharedQuestions.length > 0 && sharedQuestions.length === currentQuestions.length;
  const sharedMaterialBlocks = paper.blocks.filter((block) =>
    block.section_id === sectionId && (block.block_type === "instruction" || block.block_type === "passage" || block.block_type === "reading_passage"),
  );
  const isWritingSection = currentQuestions.length > 0 && currentQuestions.every((question) => question.question_type === "long_text");
  const activeSharedQuestion = sharedQuestions.find((question) => question.id === activeQuestionId) || sharedQuestions[0] || null;
  const activeWritingQuestion = currentQuestions.find((question) => question.id === activeQuestionId) || currentQuestions[0] || null;
  const writingImageUrl = isWritingSection ? paper.blocks.find((block) => block.section_id === sectionId && block.block_type === "image" && block.image_url)?.image_url : null;
  const submittedSections = new Set(attempt.answers.filter((answer) => answer.submitted_at).map((answer) => paper.questions.find((question) => question.id === answer.question_id)?.section_id));
  const locked = submittedSections.has(sectionId);

  useEffect(() => {
    request<{ annotations: ExamAnnotation[] }>(`/exams/${paper.id}/annotations`)
      .then((result) => setAnnotations(result.annotations))
      .catch(() => setAnnotations([]));
  }, [paper.id]);

  useEffect(() => {
    materialPaneRef.current?.scrollTo({ top: 0 });
  }, [sectionId]);

  useEffect(() => {
    if (listeningSection || isWritingSection) setLearningMode(false);
  }, [listeningSection, isWritingSection]);

  function focusQuestion(questionId: string) {
    setActiveQuestionId(questionId);
    window.requestAnimationFrame(() => {
      const materialContainer = materialPaneRef.current;
      const materialTarget = materialContainer?.querySelector<HTMLElement>(`[data-question-id="${questionId}"]`);
      if (materialContainer && materialTarget) {
        const targetRect = materialTarget.getBoundingClientRect();
        const containerRect = materialContainer.getBoundingClientRect();
        const nextTop = materialContainer.scrollTop + targetRect.top - containerRect.top - (materialContainer.clientHeight - targetRect.height) / 2;
        materialContainer.scrollTo({ top: Math.max(0, nextTop), behavior: "smooth" });
      }
      const answerTarget = answerPaneRef.current?.querySelector<HTMLElement>(`[data-question-id="${questionId}"]`);
      if (answerTarget) answerTarget.scrollIntoView({ behavior: "smooth", block: "center" });
    });
  }

  async function createAnnotation(values: Omit<ExamAnnotation, "id" | "paper_id" | "user_id" | "created_at" | "updated_at">): Promise<ExamAnnotation | null> {
    try {
      const created = await request<ExamAnnotation>(`/exams/${paper.id}/annotations`, { method: "POST", body: JSON.stringify(values) });
      setAnnotations((current) => [...current, created]);
      return created;
    } catch (err) {
      flash(err instanceof Error ? err.message : "批注保存失败");
      return null;
    }
  }

  async function deleteAnnotation(annotationId: string) {
    try {
      await request(`/exams/${paper.id}/annotations/${annotationId}`, { method: "DELETE" });
      setAnnotations((current) => current.filter((annotation) => annotation.id !== annotationId));
    } catch (err) {
      flash(err instanceof Error ? err.message : "批注删除失败");
    }
  }

  useEffect(() => {
    if (attempt.mode !== "mock" || attempt.status !== "in_progress" || remaining === null) return;
    const timer = window.setInterval(() => {
      const next = Math.max(0, (attempt.duration_seconds || 0) - Math.floor((Date.now() - parseServerTimestamp(attempt.started_at)) / 1000));
      setRemaining(next);
      if (next === 0 && !submittedRef.current) submitAll(true);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [attempt.id, attempt.status, attempt.started_at, attempt.duration_seconds, remaining === null]);

  useEffect(() => () => {
    Object.values(timers.current).forEach((timer) => window.clearTimeout(timer));
    void flushAnswers();
  }, []);

  async function persist(questionId: string, value: string) {
    try { await request(`/exam-attempts/${attempt.id}/answers/${questionId}`, { method: "PUT", body: JSON.stringify({ answer: value }) }); }
    catch (err) { flash(err instanceof Error ? err.message : "答案保存失败"); }
  }

  async function recordMockAudioPlay(scopeKey: string) {
    const asset = paper.audio_assets?.find((item) => item.status === "ready");
    if (!asset) return false;
    try {
      const result = await request<{ allowed: boolean }>(`/exam-attempts/${attempt.id}/audio/${asset.id}/plays`, { method: "POST", body: JSON.stringify({ scope_key: scopeKey }) });
      setPlayedMockAudioSections((current) => current.includes(scopeKey) ? current : [...current, scopeKey]);
      return result.allowed;
    } catch (err) {
      flash(err instanceof Error ? err.message : "听力播放记录失败");
      return false;
    }
  }

  function changeAnswer(questionId: string, value: string) {
    if (locked || attempt.status !== "in_progress") return;
    setAnswers((current) => ({ ...current, [questionId]: value }));
    if (timers.current[questionId]) window.clearTimeout(timers.current[questionId]);
    timers.current[questionId] = window.setTimeout(() => {
      void persist(questionId, value).finally(() => { delete timers.current[questionId]; });
    }, 500);
  }

  async function flushAnswers() {
    Object.values(timers.current).forEach((timer) => window.clearTimeout(timer));
    await Promise.all(Object.entries(answersRef.current).map(([questionId, value]) => persist(questionId, value)));
  }

  async function reloadAttempt() {
    const next = await request<ExamAttempt>(`/exam-attempts/${attempt.id}`);
    setAttempt(next); setAnswers(answerMap(next));
  }

  async function submitSection() {
    if (!currentSection || locked) return;
    if (!window.confirm(`确认提交 ${currentSection.title}？提交后本节会显示结果并锁定。`)) return;
    setSaving(true);
    try { await flushAnswers(); await request(`/exam-attempts/${attempt.id}/sections/${currentSection.id}/submit`, { method: "POST" }); await reloadAttempt(); flash("本节已提交"); }
    catch (err) { flash(err instanceof Error ? err.message : "提交失败"); }
    finally { setSaving(false); }
  }

  async function submitAll(auto = false) {
    if (submittedRef.current || attempt.status !== "in_progress") return;
    submittedRef.current = true; setSaving(true);
    try { await flushAnswers(); await request(`/exam-attempts/${attempt.id}/submit`, { method: "POST" }); onSubmitted(attempt.id); }
    catch (err) { submittedRef.current = false; flash(err instanceof Error ? err.message : "交卷失败"); }
    finally { setSaving(false); if (auto) flash("时间到，系统已提交答卷"); }
  }

  async function navigateSection(id: string) {
    await flushAnswers();
    setSectionId(id);
    setActiveQuestionId(paper.questions.find((question) => question.section_id === id)?.id || "");
  }

  function goToQuestion(offset: -1 | 1) {
    const currentIndex = paper.questions.findIndex((question) => question.id === activeQuestionId);
    const targetQuestion = currentIndex >= 0 ? paper.questions[currentIndex + offset] : paper.questions[offset === 1 ? 0 : paper.questions.length - 1];
    if (!targetQuestion) return;
    if (targetQuestion.section_id && targetQuestion.section_id !== sectionId) {
      void navigateSection(targetQuestion.section_id).then(() => {
        window.setTimeout(() => focusQuestion(targetQuestion.id), 0);
      });
      return;
    }
    focusQuestion(targetQuestion.id);
  }

  function formatTime(value: number | null) {
    if (value === null) return "练习模式 · 自动保存";
    return `${String(Math.floor(value / 3600)).padStart(2, "0")}:${String(Math.floor((value % 3600) / 60)).padStart(2, "0")}:${String(value % 60).padStart(2, "0")}`;
  }

  return (
    <div className="py-5">
      <div className="border-4 border-neo-black bg-neo-cream p-3 shadow-neo-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button onClick={onExit} className="inline-flex items-center gap-2 font-black">
            <ArrowLeft size={18} />
            退出答题
          </button>
          <div className="flex items-center gap-3">
            <span className="border-2 border-neo-black bg-white px-3 py-1 text-sm font-black">
              {attempt.mode === "mock" ? "模考" : "练习"}
            </span>
            <button
              type="button"
              aria-pressed={learningMode}
              disabled={listeningSection || isWritingSection}
              onClick={() => setLearningMode((current) => !current)}
              title={listeningSection || isWritingSection ? "听力和写作暂不支持学习模式" : "切换材料学习模式"}
              className={`border-2 border-neo-black px-3 py-1 text-sm font-black transition ${learningMode ? "bg-neo-accent text-white" : "bg-white"} disabled:cursor-not-allowed disabled:opacity-40`}
            >
              {learningMode ? "退出学习模式" : "学习模式"}
            </button>
            <strong className={remaining !== null && remaining < 300 ? "text-neo-accent" : ""}>
              <Clock3 className="mr-1 inline" size={17} />
              {formatTime(remaining)}
            </strong>
            {currentSection && (
              <button onClick={submitSection} disabled={locked || saving} className="border-2 border-neo-black bg-white px-3 py-1 text-sm font-black disabled:opacity-50">
                {locked ? "本节已提交" : "提交本节"}
              </button>
            )}
            <NeoButton size="sm" onClick={() => submitAll()} disabled={saving || attempt.status !== "in_progress"}>
              {saving ? "保存中" : "交卷"}
            </NeoButton>
          </div>
        </div>
      </div>

      <aside className="mt-5 w-full border-2 border-neo-black bg-white p-2 shadow-neo-sm">
        <div className="flex flex-wrap gap-1.5">
          {questionSections.map((section) => {
            const tone = sectionNavTone(section, paper.questions);
            return (
              <button
                key={section.id}
                onClick={() => { void navigateSection(section.id); }}
                title={section.title}
                className={`section-nav-item section-nav-${tone} ${section.id === sectionId ? "section-nav-item-active" : ""} inline-flex w-auto min-h-0 flex-none items-center gap-2 border-2 px-2 py-1 text-left text-xs font-black leading-tight transition`}
              >
                <span className="shrink-0 whitespace-nowrap">{section.title}</span>
                <ChevronRight size={14} strokeWidth={3} className="shrink-0" aria-hidden="true" />
              </button>
            );
          })}
        </div>
      </aside>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-2 border-neo-black bg-neo-secondary px-3 py-2 text-xs font-black" aria-label="统一答题方式">
        <span className="border-2 border-neo-black bg-white px-2 py-1">答题方式</span>
        <span>{listeningSection ? "左侧播放听力，右侧选择答案" : isWritingSection ? "左侧查看题目/图表，右侧完成写作" : isSharedChoiceSection ? "左侧选择题号和查看材料，右侧选择答案" : "左侧查看材料，右侧选择或填写答案"}</span>
        <span className="text-neo-black/60">答案自动保存</span>
      </div>

      <div className="mt-5 grid gap-5 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <section ref={materialPaneRef} className="scrollbar-hidden min-w-0 sm:sticky sm:top-[80px] sm:max-h-[calc(100vh-100px)] sm:self-start sm:overflow-y-auto sm:pr-1">
          <div className="mb-4 border-b-4 border-neo-black bg-neo-cream pb-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <NeoLabel className="mb-1 block text-neo-accent">{listeningSection ? "听力音频" : isWritingSection ? "写作题目" : isSharedChoiceSection ? "题目" : "材料正文"}</NeoLabel>
              </div>
              <button type="button" onClick={() => setShowPdf(true)} className="inline-flex items-center gap-2 border-2 border-neo-black bg-white px-3 py-2 text-sm font-black shadow-neo-sm">
                <FileText size={16} />
                查看全部 PDF
              </button>
            </div>
          </div>
          {listeningSection ? (
            <ListeningSectionView asset={currentAudio} mode={attempt.mode} locked={locked} playedMockSections={playedMockAudioSections} onMockPlay={recordMockAudioPlay} />
          ) : isWritingSection ? (
            <WritingQuestionList
              questions={currentQuestions}
              answers={answers}
              activeQuestionId={activeQuestionId}
              imageUrl={writingImageUrl}
              onSelect={setActiveQuestionId}
            />
          ) : learningMode ? (
            <div className="space-y-4">
              {isSharedChoiceSection && (
                <SharedChoiceQuestionList
                  questions={sharedQuestions}
                  answers={answers}
                  activeQuestionId={activeQuestionId}
                  onSelect={setActiveQuestionId}
                />
              )}
              <ExamLearningMaterial
                blocks={paper.blocks.filter((block) => block.section_id === sectionId)}
                flash={flash}
                onModalChange={setLearningModalOpen}
              />
            </div>
          ) : isSharedChoiceSection ? (
            <div className="space-y-4">
              <SharedChoiceQuestionList
                questions={sharedQuestions}
                answers={answers}
                activeQuestionId={activeQuestionId}
                onSelect={setActiveQuestionId}
              />
              <SectionBlocks
                blocks={sharedMaterialBlocks}
                questions={sharedQuestions}
                answers={answers}
                activeQuestionId={activeQuestionId}
                annotations={annotations}
                onCreateAnnotation={createAnnotation}
                onDeleteAnnotation={deleteAnnotation}
                onQuestionFocus={focusQuestion}
              />
            </div>
          ) : (
            <SectionBlocks
              blocks={paper.blocks.filter((block) => block.section_id === sectionId)}
              questions={paper.questions.filter((question) => question.section_id === sectionId)}
              answers={answers}
              activeQuestionId={activeQuestionId}
                annotations={annotations}
                onCreateAnnotation={createAnnotation}
                onDeleteAnnotation={deleteAnnotation}
                onQuestionFocus={focusQuestion}
              />
          )}
        </section>

        <section ref={answerPaneRef} className="min-w-0 sm:pr-1" aria-label="答题区">
          <div className="mb-3 flex items-center justify-between gap-3 border-b-2 border-neo-black/10 pb-2">
            <NeoLabel className="text-neo-accent">右侧作答</NeoLabel>
            <span className="text-xs font-black text-neo-black/50">选择或填写后自动保存</span>
          </div>
          {isWritingSection ? (
            activeWritingQuestion ? (
              <WritingEditor
                question={activeWritingQuestion}
                value={answers[activeWritingQuestion.id] || ""}
                locked={locked || Boolean(attempt.answers.find((answer) => answer.question_id === activeWritingQuestion.id)?.submitted_at) || attempt.status !== "in_progress"}
                feedback={attempt.answers.find((answer) => answer.question_id === activeWritingQuestion.id)?.feedback || null}
                onChange={(value) => changeAnswer(activeWritingQuestion.id, value)}
                onBlur={() => { void flushAnswers(); }}
              />
            ) : null
          ) : isSharedChoiceSection ? (
            activeSharedQuestion ? (
              <SharedChoiceOptions
                question={activeSharedQuestion}
                value={answers[activeSharedQuestion.id] || ""}
                locked={locked || Boolean(attempt.answers.find((answer) => answer.question_id === activeSharedQuestion.id)?.submitted_at) || attempt.status !== "in_progress"}
                feedback={attempt.answers.find((answer) => answer.question_id === activeSharedQuestion.id)?.feedback || null}
                onChange={(value) => changeAnswer(activeSharedQuestion.id, value)}
                onBlur={() => { void flushAnswers(); }}
              />
            ) : null
          ) : currentQuestions.map((question, questionIndex) => {
            const saved = attempt.answers.find((answer) => answer.question_id === question.id);
            const isActive = question.id === activeQuestionId;
            return (
              <QuestionCard
                key={question.id}
                question={question}
                value={answers[question.id] || ""}
                locked={locked || Boolean(saved?.submitted_at) || attempt.status !== "in_progress"}
                feedback={saved?.submitted_at ? saved.feedback : null}
                active={isActive}
                annotationColor={annotations.some((annotation) => annotation.question_id === question.id) ? questionBindColor(questionIndex) : null}
                onFocus={() => focusQuestion(question.id)}
                onChange={(value) => changeAnswer(question.id, value)}
                onBlur={() => { void flushAnswers(); }}
              />
            );
          })}
        </section>
      </div>

      {!learningModalOpen && (() => {
        const currentIndex = paper.questions.findIndex((question) => question.id === activeQuestionId);
        const hasPrevious = currentIndex > 0;
        const hasNext = currentIndex >= 0 && currentIndex < paper.questions.length - 1;
        return (
          <nav aria-label="题目导航" className="sticky bottom-3 z-20 mt-5 flex items-center justify-between gap-3 border-4 border-neo-black bg-neo-cream/95 p-3 shadow-neo backdrop-blur">
            <button
              type="button"
              onClick={() => goToQuestion(-1)}
              disabled={!hasPrevious || saving}
              className="inline-flex items-center gap-2 border-2 border-neo-black bg-white px-4 py-2 text-sm font-black shadow-neo-sm disabled:cursor-not-allowed disabled:opacity-40"
            >
              <ArrowLeft size={16} strokeWidth={3} />
              上一题
            </button>
            <span className="text-center text-xs font-black text-neo-black/60">第 {currentIndex >= 0 ? currentIndex + 1 : "—"} / {paper.questions.length} 题</span>
            <button
              type="button"
              onClick={() => goToQuestion(1)}
              disabled={!hasNext || saving}
              className="inline-flex items-center gap-2 border-2 border-neo-black bg-white px-4 py-2 text-sm font-black shadow-neo-sm disabled:cursor-not-allowed disabled:opacity-40"
            >
              下一题
              <ArrowRight size={16} strokeWidth={3} />
            </button>
          </nav>
        );
      })()}

      {showPdf && <ExamPdfModal paper={paper} onClose={() => setShowPdf(false)} />}
    </div>
  );
}

type ListeningGroup = {
  key: string;
  section: "A" | "B" | "C";
  start_ms: number;
  end_ms: number;
  pieces: ExamAudioSegment[];
};

function ListeningSectionView({ asset, mode, locked, playedMockSections, onMockPlay }: {
  asset?: ExamAudioAsset;
  mode: ExamAttempt["mode"];
  locked: boolean;
  playedMockSections: string[];
  onMockPlay: (scopeKey: string) => Promise<boolean>;
}) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playingKey, setPlayingKey] = useState<string | null>(null);
  const [currentMs, setCurrentMs] = useState(0);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [audioError, setAudioError] = useState("");
  const segments = asset?.segments || [];
  const groups = useMemo<ListeningGroup[]>(() => (["A", "B", "C"] as const).map((section) => {
    const pieces = segments.filter((item) => item.section === section && item.end_ms > item.start_ms);
    return {
      key: `section-${section}`,
      section,
      start_ms: pieces.length ? Math.min(...pieces.map((item) => item.start_ms)) : 0,
      end_ms: pieces.length ? Math.max(...pieces.map((item) => item.end_ms)) : 0,
      pieces,
    };
  }), [segments]);
  async function playRange(range: { key: string; start_ms: number; end_ms: number }) {
    const audio = audioRef.current;
    if (!audio || range.end_ms <= range.start_ms || (mode === "mock" && (locked || playedMockSections.includes(range.key)))) return;
    setAudioError("");
    if (mode === "mock" && !(await onMockPlay(range.key))) return;
    setPlayingKey(range.key);
    audio.currentTime = range.start_ms / 1000;
    audio.play().catch(() => setAudioError("真题音频播放失败，请检查浏览器的音频权限。"));
  }

  function pauseAudio() {
    audioRef.current?.pause();
    setPlayingKey(null);
  }

  function updatePosition() {
    const audio = audioRef.current;
    if (!audio) return;
    const nextMs = audio.currentTime * 1000;
    setCurrentMs(nextMs);
    const active = groups.flatMap((group) => [group, ...group.pieces]).find((item) => item.key === playingKey);
    if (active && nextMs >= active.end_ms - 180) {
      audio.pause();
      audio.currentTime = active.end_ms / 1000;
      setPlayingKey(null);
    }
  }

  function changeRate(value: number) {
    setPlaybackRate(value);
    if (audioRef.current) audioRef.current.playbackRate = value;
  }

  if (!asset) {
    return <article className="border-4 border-neo-black bg-neo-secondary p-5 shadow-neo-sm"><div className="flex items-center gap-3 font-black text-neo-accent"><Headphones size={22} />听力音频尚未就绪</div><p className="mt-3 text-sm font-bold text-neo-black/65">当前答卷没有可播放的真题音频，页面不会生成 TTS 或替换成其他音频。</p></article>;
  }

  const transcriptVisible = mode === "practice" || locked;
  return (
    <article className="border-4 border-neo-black bg-white p-5 shadow-neo-sm">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2"><Headphones size={20} /><span className="font-black">CET 真题原声音频</span></div>
          <p className="mt-1 text-xs font-bold text-neo-black/55">{mode === "mock" ? "模考：每个 Section 只能播放一次，提交本节后显示原文。" : "学习：可重复播放、调速，并可随时查看中英文原文。"}</p>
        </div>
        {mode === "practice" && <label className="inline-flex items-center gap-2 border-2 border-neo-black bg-neo-cream px-2 py-1 text-xs font-black"><Gauge size={15} />倍速<select aria-label="听力播放倍速" value={playbackRate} onChange={(event) => changeRate(Number(event.target.value))} className="bg-transparent font-black outline-none"><option value={0.75}>0.75×</option><option value={1}>1.0×</option><option value={1.25}>1.25×</option><option value={1.5}>1.5×</option></select></label>}
      </div>
      <audio
        ref={audioRef}
        src={asset.audio_url}
        controls={mode === "practice"}
        preload="metadata"
        className="mt-4 w-full"
        onLoadedMetadata={(event) => { event.currentTarget.playbackRate = playbackRate; }}
        onTimeUpdate={updatePosition}
        onPlay={() => setPlayingKey((current) => current || "full-audio")}
        onPause={() => setPlayingKey(null)}
        onEnded={() => setPlayingKey(null)}
        onError={() => setAudioError("真题音频加载失败，请重新同步这份试卷的音频。")}
        aria-label="CET 真题听力音频"
      />
      {audioError && <p className="mt-3 border-2 border-neo-black bg-neo-secondary p-3 text-sm font-black text-neo-accent">{audioError}</p>}
      <div className="mt-5 grid gap-3 md:grid-cols-3">
        {groups.map((group) => {
          const available = group.end_ms > group.start_ms;
          const alreadyPlayed = mode === "mock" && playedMockSections.includes(group.key);
          const groupQuestions = group.pieces.filter((piece) => piece.question_start && piece.question_end);
          const questionRange = groupQuestions.length ? `第 ${Math.min(...groupQuestions.map((piece) => piece.question_start!))}–${Math.max(...groupQuestions.map((piece) => piece.question_end!))} 题` : "题目片段待同步";
          return (
            <div key={group.key} className={`border-2 border-neo-black p-3 ${alreadyPlayed ? "bg-neo-muted" : "bg-neo-cream"}`}>
              <div className="flex items-center justify-between gap-2"><strong>Section {group.section}</strong><span className="text-xs font-bold">{questionRange}</span></div>
              <button type="button" onClick={() => playingKey === group.key ? pauseAudio() : playRange(group)} disabled={!available || alreadyPlayed || locked} className="mt-3 inline-flex w-full items-center justify-center gap-2 border-2 border-neo-black bg-white px-3 py-2 text-sm font-black disabled:cursor-not-allowed disabled:opacity-45">
                {playingKey === group.key ? <Pause size={16} /> : <Play size={16} />}
                {alreadyPlayed ? "本节已播放" : available ? `${playingKey === group.key ? "暂停" : "播放"} Section ${group.section}` : "暂无分节时间标记"}
              </button>
              {mode === "practice" && group.pieces.length > 0 && <div className="mt-3 flex flex-wrap gap-1.5">{group.pieces.map((piece, pieceIndex) => <button key={piece.key} type="button" onClick={() => playingKey === piece.key ? pauseAudio() : playRange(piece)} className={`border-2 border-neo-black px-2 py-1 text-[11px] font-black ${playingKey === piece.key ? "bg-neo-accent text-white" : "bg-white"}`} title={`${piece.label} · ${formatAudioTime(piece.start_ms)}–${formatAudioTime(piece.end_ms)}`}>{playingKey === piece.key ? "暂停" : audioSegmentRange(piece)}</button>)}</div>}
            </div>
          );
        })}
      </div>
      <div className="mt-4 flex items-center justify-between gap-3 text-xs font-bold text-neo-black/55"><span>当前播放位置 {formatAudioTime(currentMs)}</span><span>{asset.format.toUpperCase()} · {formatAudioTime(asset.duration_ms)}</span></div>
      <div className="mt-5 border-t-2 border-neo-black/10 pt-4">
        <div className="flex items-center justify-between gap-3"><h3 className="font-black">听力原文</h3><span className="text-xs font-bold text-neo-black/55">{transcriptVisible ? asset.transcript.length ? "可查看" : "来源未提供" : "提交本节后显示"}</span></div>
        {!transcriptVisible ? <p className="mt-3 bg-neo-cream p-3 text-sm font-bold text-neo-black/60">模考进行中隐藏原文，提交听力小节后解锁。</p> : asset.transcript.length ? <div className="mt-3 space-y-4">{asset.transcript.map((entry, index) => <div key={`${entry.piece_key}-${index}`} className="border-2 border-neo-black bg-neo-cream p-3"><p className="font-serif text-sm font-bold leading-6">{entry.english.join(" ")}</p>{entry.chinese.length > 0 && <p className="mt-2 text-sm font-bold leading-6 text-neo-black/60">{entry.chinese.join(" ")}</p>}</div>)}</div> : <p className="mt-3 bg-neo-cream p-3 text-sm font-bold text-neo-black/60">本套真题来源暂未提供文字稿；可以继续使用真实音频练习。</p>}
      </div>
    </article>
  );
}

function SharedChoiceQuestionList({ questions, answers, activeQuestionId, onSelect }: {
  questions: ExamQuestion[];
  answers: Record<string, string>;
  activeQuestionId: string;
  onSelect: (questionId: string) => void;
}) {
  const activeQuestion = questions.find((question) => question.id === activeQuestionId) || questions[0];
  const answeredCount = questions.filter((question) => Boolean(answers[question.id]?.trim())).length;
  return (
    <article className="border-4 border-neo-black bg-white p-5 shadow-neo-sm">
      <div>
        <div className="mb-3 flex items-center justify-between gap-3">
          <p className="font-black">选择题号</p>
          <p className="text-xs font-bold text-neo-black/50">左侧选题，右侧作答</p>
        </div>
        <div className="mb-3 flex flex-wrap items-center gap-2 border-2 border-neo-accent bg-neo-secondary px-3 py-2 text-xs font-black" aria-label="作答区域提示">
          <span className="border-2 border-neo-black bg-white px-2 py-1">作答区域</span>
          <span>{answeredCount > 0 ? `已填写 ${answeredCount}/${questions.length} 题` : "点击右侧选项开始作答"}</span>
          <span className="text-neo-black/60">答案会同步显示在题号和原文空位</span>
        </div>
        <div className="grid grid-cols-5 gap-2">
          {questions.map((question) => {
            const selected = answers[question.id] || "";
            const answered = Boolean(selected.trim());
            const selectedLabel = selectedOptionText(question, selected);
            const active = question.id === activeQuestion?.id;
            return (
              <button
                key={question.id}
                type="button"
                onClick={() => onSelect(question.id)}
                data-question-id={question.id}
                className={`border-4 border-neo-black px-2 py-2 text-center font-black transition ${active ? "bg-neo-accent text-white" : answered ? "bg-neo-secondary" : "bg-neo-cream"}`}
              >
                <span className="block text-lg">{question.number}</span>
                <span className="block truncate text-xs" title={answered ? `已填写：${selectedLabel}` : "待作答"}>{answered ? `已填：${selectedLabel}` : "待作答"}</span>
              </button>
            );
          })}
        </div>
      </div>
      {activeQuestion && (
        <div className="mt-5 border-t-2 border-neo-black/10 pt-5">
          <div className="flex items-center justify-between gap-3">
            <span className="border-2 border-neo-black bg-neo-secondary px-2 py-1 text-sm font-black">第 {activeQuestion.number} 题</span>
            <span className="text-xs font-black text-neo-black/50">在右侧选择最合适的句子</span>
          </div>
          <p className="mt-3 whitespace-pre-wrap font-serif text-sm font-bold leading-6">{activeQuestion.prompt}</p>
        </div>
      )}
    </article>
  );
}

function SharedChoiceOptions({ question, value, locked, feedback, onChange, onBlur }: {
  question: ExamQuestion;
  value: string;
  locked: boolean;
  feedback?: string | null;
  onChange: (value: string) => void;
  onBlur: () => void;
}) {
  const selectedLabel = selectedOptionText(question, value);
  const answered = Boolean(value.trim());
  return (
    <article id={`exam-question-${question.id}`} data-question-id={question.id} className="border-4 border-neo-black bg-white p-5 shadow-neo-sm">
      <div className="flex items-center justify-between gap-3">
        <div>
          <span className="border-2 border-neo-black bg-neo-secondary px-2 py-1 text-sm font-black">第 {question.number} 题</span>
          <span className="ml-2 text-xs font-black text-neo-black/50">共用选项</span>
        </div>
        <span className="text-xs font-black text-neo-black/50">A–G 选项池</span>
      </div>
      <div className="mt-4 border-4 border-neo-accent bg-neo-secondary p-3" aria-label="作答区域">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="border-2 border-neo-black bg-white px-2 py-1 text-xs font-black">作答区域</span>
          <span className="text-sm font-black">{answered ? `已填写：${selectedLabel}` : "请选择一个选项"}</span>
        </div>
        <p className="mt-2 text-xs font-bold text-neo-black/60">选择后，答案会同步回左侧题号和原文空位。</p>
      </div>
      <div className="mt-4 grid gap-2">
        {question.options.map((option) => (
          <label key={option.key} className={`flex cursor-pointer items-start gap-2 border-2 border-neo-black p-2 text-left text-sm font-bold leading-6 whitespace-normal ${value.toUpperCase() === option.key.toUpperCase() ? "bg-neo-secondary ring-2 ring-neo-accent" : "bg-white"} ${locked ? "cursor-not-allowed opacity-70" : ""}`}>
            <input type="radio" name={`shared-question-${question.id}`} value={option.key} checked={value.toUpperCase() === option.key.toUpperCase()} disabled={locked} onClick={() => { if (value.toUpperCase() === option.key.toUpperCase()) onChange(""); }} onChange={(event) => onChange(event.target.value)} onBlur={onBlur} className="mt-1 h-3.5 w-3.5 shrink-0" />
            <span><b>{option.key}</b> {option.text}</span>
          </label>
        ))}
      </div>
      {feedback && <div className={`mt-4 border-4 border-neo-black p-3 font-black ${feedback === "回答正确" ? "bg-neo-secondary" : "bg-neo-cream"}`}>{feedback}</div>}
    </article>
  );
}

function WritingQuestionList({ questions, answers, activeQuestionId, imageUrl, onSelect }: {
  questions: ExamQuestion[];
  answers: Record<string, string>;
  activeQuestionId: string;
  imageUrl?: string | null;
  onSelect: (questionId: string) => void;
}) {
  return (
    <div className="space-y-4">
      {questions.map((question) => {
        const active = question.id === activeQuestionId;
        const answered = Boolean(answers[question.id]?.trim());
        const showImage = Boolean(imageUrl) && question.id === questions[questions.length - 1]?.id;
        return (
          <button
            key={question.id}
            type="button"
            onClick={() => onSelect(question.id)}
            data-question-id={question.id}
            className={`block w-full border-4 border-neo-black bg-white p-5 text-left shadow-neo-sm transition ${active ? "ring-4 ring-neo-accent" : "hover:bg-neo-muted"}`}
          >
            <div className="flex items-center justify-between gap-3">
              <span className="border-2 border-neo-black bg-neo-secondary px-2 py-1 text-sm font-black">第 {question.number} 题</span>
              <span className={`text-xs font-black ${answered ? "text-neo-accent" : "text-neo-black/50"}`}>{answered ? "已填写" : "未填写"}</span>
            </div>
            <p className="mt-4 whitespace-pre-wrap font-serif text-base font-bold leading-7">{question.prompt || "写作题目"}</p>
            {showImage && <div className="mt-5 border-t-2 border-neo-black/10 pt-4"><p className="mb-2 text-sm font-black text-neo-black/55">题目图片</p><img src={imageUrl ?? undefined} alt="写作题配图" className="max-h-[360px] w-full object-contain" /></div>}
          </button>
        );
      })}
    </div>
  );
}

function WritingEditor({ question, value, locked, feedback, onChange, onBlur }: {
  question: ExamQuestion;
  value: string;
  locked: boolean;
  feedback?: string | null;
  onChange: (value: string) => void;
  onBlur: () => void;
}) {
  const wordCount = value.trim() ? value.trim().split(/\s+/).length : 0;
  const characterCount = value.length;
  return (
    <article id={`exam-question-${question.id}`} data-question-id={question.id} className="border-4 border-neo-black bg-white p-5 shadow-neo-sm">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b-2 border-neo-black/10 pb-4">
        <div>
          <span className="border-2 border-neo-black bg-neo-secondary px-2 py-1 text-sm font-black">第 {question.number} 题</span>
          <span className="ml-2 text-xs font-black text-neo-black/50">写作题</span>
        </div>
        <span className="text-sm font-black text-neo-black/55">{wordCount} 词 · {characterCount} 字符</span>
      </div>
      <label className="mt-5 block">
        <span className="mb-2 block text-sm font-black text-neo-black/55">在此完成作答</span>
        <textarea
          aria-label={`第 ${question.number} 题写作区`}
          value={value}
          disabled={locked}
          onChange={(event) => onChange(event.target.value)}
          onBlur={onBlur}
          className="min-h-[420px] w-full resize-y border-4 border-neo-black bg-neo-cream p-4 font-serif text-base leading-7 outline-none transition focus:ring-4 focus:ring-neo-accent/30 disabled:opacity-70"
          placeholder="请在这里输入你的作文……"
        />
      </label>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-sm font-bold text-neo-black/55">
        <span>{locked ? "本节已提交，不能继续修改" : "答案会自动保存"}</span>
        <span>本题不参与客观题评分</span>
      </div>
      {feedback && <div className="mt-4 border-4 border-neo-black bg-neo-cream p-3 font-black">{feedback}</div>}
    </article>
  );
}

type ExamLearningState = "known" | "learning" | "unfamiliar";
type ExamLearningToken = { text: string; start: number; isWord: boolean };

function normalizeExamLearningWord(value: string) {
  return value.toLowerCase().replace(/[’]/g, "'");
}

const EXAM_MEANING_PLACEHOLDERS = new Set(["", "待补充释义", "正在补全释义…", "释义暂时不可用"]);

function needsExamMeaning(item?: Pick<Item, "meaning_zh"> | null) {
  return EXAM_MEANING_PLACEHOLDERS.has((item?.meaning_zh || "").trim());
}

function examLearningState(item?: Item): ExamLearningState {
  return item && (item.skills?.reading ?? 0) >= 60 ? "known" : item ? "learning" : "unfamiliar";
}

function tokenizeExamLearningText(content: string): ExamLearningToken[] {
  const tokens: ExamLearningToken[] = [];
  const matcher = /[A-Za-z]+(?:['’-][A-Za-z]+)*/g;
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = matcher.exec(content))) {
    if (match.index > cursor) tokens.push({ text: content.slice(cursor, match.index), start: cursor, isWord: false });
    tokens.push({ text: match[0], start: match.index, isWord: true });
    cursor = match.index + match[0].length;
  }
  if (cursor < content.length) tokens.push({ text: content.slice(cursor), start: cursor, isWord: false });
  return tokens;
}

function sentenceAroundExamWord(content: string, start: number) {
  const before = content.slice(0, start);
  const after = content.slice(start);
  const sentenceStart = Math.max(before.lastIndexOf("."), before.lastIndexOf("!"), before.lastIndexOf("?")) + 1;
  const endMatch = after.search(/[.!?](?:\s|$)/);
  const sentenceEnd = endMatch >= 0 ? start + endMatch + 1 : content.length;
  return content.slice(sentenceStart, sentenceEnd).trim() || content.slice(start, start + 120).trim();
}

function previewExamLearningItem(word: string): Item {
  return createWordCardPreview({ text: word });
}

function ExamLearningMaterial({ blocks, flash, onModalChange }: { blocks: ExamContentBlock[]; flash: (message: string) => void; onModalChange: (open: boolean) => void }) {
  const [items, setItems] = useState<Record<string, Item>>({});
  const [selected, setSelected] = useState<{ word: string; sentence: string; state: ExamLearningState } | null>(null);
  const [item, setItem] = useState<Item | null>(null);
  const [lookupLoading, setLookupLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const lookupRequestRef = useRef(0);

  useEffect(() => {
    onModalChange(Boolean(selected && item));
  }, [item, onModalChange, selected]);

  useEffect(() => {
    let active = true;
    request<{ items: Item[] }>("/items?item_type=word&sort=recent")
      .then((result) => {
        if (!active) return;
        setItems(Object.fromEntries(result.items.map((nextItem) => [normalizeExamLearningWord(nextItem.text), nextItem])));
      })
      .catch(() => undefined);
    return () => { active = false; };
  }, []);

  function updateItem(nextItem: Item) {
    setItem(nextItem);
    setItems((current) => ({ ...current, [normalizeExamLearningWord(nextItem.text)]: nextItem }));
    setSelected((current) => current ? { ...current, state: examLearningState(nextItem) } : current);
  }

  async function completeMeaning(sourceItem: Item, word: string, requestId = ++lookupRequestRef.current) {
    setLookupLoading(true);
    try {
      const result = await request<LookupResult>("/lookup", {
        method: "POST",
        timeoutMs: 60_000,
        body: JSON.stringify({ text: normalizeExamLearningWord(word), force_ai: true }),
      });
      if (requestId !== lookupRequestRef.current) return null;
      const lookup = result.lookup;
      if (!lookup || needsExamMeaning(lookup)) {
        updateItem({ ...sourceItem, meaning_zh: "释义暂时不可用" });
        flash("释义补全失败，请点击“重试补全释义”");
        return null;
      }

      const update = {
        meaning_zh: lookup.meaning_zh,
        phonetic: lookup.phonetic || sourceItem.phonetic,
        phonetic_parts: lookup.phonetic_parts || sourceItem.phonetic_parts,
        example_sentence: sourceItem.example_sentence || lookup.example_sentence,
        example_translation: sourceItem.example_translation || lookup.example_translation,
        item_type: lookup.item_type || sourceItem.item_type,
      };
      const nextItem = sourceItem.id
        ? await request<Item>(`/items/${sourceItem.id}`, { method: "PUT", body: JSON.stringify(update) })
        : { ...sourceItem, ...update };
      updateItem(nextItem);
      return nextItem;
    } catch (error) {
      if (requestId !== lookupRequestRef.current) return null;
      updateItem({ ...sourceItem, meaning_zh: "释义暂时不可用" });
      const message = error instanceof Error && error.message === "请求超时，请稍后重试"
        ? "请求超时，请点击“重试补全释义”"
        : "释义补全失败，请点击“重试补全释义”";
      flash(message);
      return null;
    } finally {
      if (requestId === lookupRequestRef.current) setLookupLoading(false);
    }
  }

  async function selectWord(token: ExamLearningToken, content: string) {
    if (!token.isWord) return;
    const requestId = ++lookupRequestRef.current;
    setLookupLoading(false);
    const existing = items[normalizeExamLearningWord(token.text)];
    const sentence = sentenceAroundExamWord(content, token.start);
    setSelected({ word: token.text, sentence, state: examLearningState(existing) });
    const startingItem = existing || previewExamLearningItem(token.text);
    setItem(startingItem);
    if (needsExamMeaning(startingItem)) void completeMeaning(startingItem, token.text, requestId);
  }

  async function addToLearning() {
    if (!selected || !item || item.id || lookupLoading || saving) return;
    if (needsExamMeaning(item)) {
      flash("释义还未补全，请先重试补全");
      return;
    }
    setSaving(true);
    try {
      const created = await request<Item>("/items", {
        method: "POST",
        body: JSON.stringify({
          text: normalizeExamLearningWord(selected.word),
          item_type: item.item_type === "phrase" ? "phrase" : "word",
          meaning_zh: item.meaning_zh || "待补充释义",
          phonetic: item.phonetic,
          phonetic_parts: item.phonetic_parts,
          example_sentence: selected.sentence,
          priority: "core",
          note: "由试卷学习模式添加",
        }),
      });
      updateItem(created);
      flash("已加入学习，阅读识别分会在练习中提升");
    } catch (error) {
      flash(error instanceof Error ? error.message : "加入学习失败");
    } finally {
      setSaving(false);
    }
  }

  async function markKnown() {
    if (!selected || !item || lookupLoading || saving) return;
    if (needsExamMeaning(item)) {
      flash("释义还未补全，请先重试补全");
      return;
    }
    setSaving(true);
    try {
      let nextItem = item;
      if (!nextItem.id) {
        nextItem = await request<Item>("/items", {
          method: "POST",
          body: JSON.stringify({
            text: normalizeExamLearningWord(selected.word),
            item_type: item.item_type === "phrase" ? "phrase" : "word",
            meaning_zh: item.meaning_zh || "待补充释义",
            phonetic: item.phonetic,
            phonetic_parts: item.phonetic_parts,
            example_sentence: selected.sentence,
            priority: "core",
            note: "由试卷学习模式添加",
          }),
        });
      }
      const updated = await request<Item>(`/items/${nextItem.id}/skills/reading/boost`, { method: "POST", body: JSON.stringify({ target_score: 60 }) });
      updateItem(updated);
      flash("已标记为认识，阅读识别提升到 60 分");
    } catch (error) {
      flash(error instanceof Error ? error.message : "标记失败");
    } finally {
      setSaving(false);
    }
  }

  const textBlocks = blocks.filter((block) => block.block_type === "instruction" || block.block_type === "passage" || block.block_type === "reading_passage" || block.block_type === "option_group");
  const imageBlocks = blocks.filter((block) => block.block_type === "image" && block.image_url);
  return (
    <article className="border-4 border-neo-black bg-white p-5 shadow-neo-sm" aria-label="学习模式材料">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b-2 border-neo-black/10 pb-4">
        <div>
          <p className="font-black">学习模式</p>
          <p className="mt-1 text-xs font-bold text-neo-black/55">点击英文单词查看资料，可加入学习或提升阅读识别。</p>
        </div>
        <span className="border-2 border-neo-black bg-neo-secondary px-2 py-1 text-xs font-black">可点击单词</span>
      </div>
      <div className="reader-legend mt-4" aria-label="学习模式颜色图例">
        <span className="known">已掌握</span>
        <span className="learning">学习中</span>
        <span className="unfamiliar">可能陌生</span>
      </div>
      <div className="exam-learning-copy mt-5">
        {textBlocks.map((block) => (
          <div key={block.id} className="mb-6 whitespace-pre-wrap">
            {tokenizeExamLearningText(block.content).map((token, index) => {
              if (!token.isWord) return <span key={`${block.id}-${index}`}>{token.text}</span>;
              const existing = items[normalizeExamLearningWord(token.text)];
              return <button key={`${block.id}-${index}`} type="button" className={`reader-token ${examLearningState(existing)}`} title={`点击学习单词：${token.text}`} aria-label={`学习单词 ${token.text}`} onClick={() => { void selectWord(token, block.content); }}>{token.text}</button>;
            })}
          </div>
        ))}
      </div>
      {imageBlocks.map((block) => <img key={block.id} src={block.image_url!} alt={block.title || "试卷图片"} className="mt-5 max-h-[360px] max-w-full object-contain" />)}
      {selected && item && <WordCardModal
        item={item}
        onClose={() => setSelected(null)}
        onItemChange={updateItem}
        context={{ sentence: selected.sentence, targetText: selected.word, state: selected.state, senseTone: senseToneFor(item.meaning_zh) }}
        footer={<div className="grid grid-cols-2 gap-3">
          {needsExamMeaning(item) ? <>
            <NeoButton className="col-span-2" disabled={lookupLoading || saving} onClick={() => { void completeMeaning(item, selected.word); }}><RotateCcw size={17} />{lookupLoading ? "释义补全中" : "重试补全释义"}</NeoButton>
            <NeoButton className="col-span-2" variant="outline" onClick={() => setSelected(null)}>继续阅读</NeoButton>
          </> : item.id ? <NeoButton className="col-span-2" variant="outline" onClick={() => setSelected(null)}>已纳入学习，继续阅读</NeoButton> : <>
            <NeoButton variant="outline" disabled={lookupLoading || saving} onClick={markKnown}><Check size={17} />认识并到 60</NeoButton>
            <NeoButton disabled={lookupLoading || saving} onClick={addToLearning}><Plus size={17} />{lookupLoading ? "释义补全中" : "加入学习"}</NeoButton>
            <NeoButton className="col-span-2" variant="outline" onClick={() => setSelected(null)}>继续学习</NeoButton>
          </>}
        </div>}
      />}
    </article>
  );
}

function ExamPdfModal({ paper, onClose }: { paper: ExamPaper; onClose: () => void }) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKeyDown);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-neo-black/70 p-3 sm:p-6" role="dialog" aria-modal="true" aria-label={`${paper.title} PDF`} onClick={onClose}>
      <div className="flex h-[94vh] w-full max-w-6xl flex-col border-4 border-neo-black bg-neo-cream shadow-neo-lg" onClick={(event) => event.stopPropagation()}>
        <div className="flex shrink-0 items-center justify-between gap-3 border-b-4 border-neo-black bg-white px-4 py-3">
          <div>
            <p className="font-black">完整 PDF</p>
            <p className="text-sm font-bold text-neo-black/55">{paper.title}</p>
          </div>
          <button type="button" onClick={onClose} aria-label="关闭 PDF" className="border-4 border-neo-black bg-white p-2 font-black shadow-neo-sm">
            <X size={20} />
          </button>
        </div>
        <iframe src={paper.original_url} title={`${paper.title} 完整 PDF`} className="min-h-0 flex-1 bg-white" />
      </div>
    </div>
  );
}

function readingMaterialOnly(content: string, questions: ExamQuestion[]) {
  const exactStarts = questions
    .map((question) => question.prompt ? content.indexOf(question.prompt) : -1)
    .filter((index) => index >= 0)
    .sort((left, right) => left - right);
  if (exactStarts.length > 0) {
    let cursor = 0;
    let material = "";
    for (const promptIndex of exactStarts) {
      const lineStart = content.lastIndexOf("\n", promptIndex) + 1;
      if (lineStart < cursor) continue;
      const afterQuestion = content.slice(lineStart);
      const nextTextHeading = afterQuestion.match(/\n\s*Text\s+\d+\s*(?=\n|$)/i);
      const end = nextTextHeading ? lineStart + (nextTextHeading.index ?? 0) : content.length;
      material += content.slice(cursor, lineStart);
      cursor = end;
    }
    return `${material}${content.slice(cursor)}`.replace(/\n{3,}/g, "\n\n").trimEnd();
  }

  const markers = questions
    .map((question) => ({ number: question.number, match: content.match(new RegExp(`(?:^|\\n)\\s*${question.number}\\s*[.)]\\s+`)) }))
    .filter((item) => item.match)
    .sort((left, right) => (left.match?.index ?? 0) - (right.match?.index ?? 0));
  if (markers.length === 0) return content;
  return content.slice(0, markers[0].match?.index ?? content.length).trimEnd();
}

function installExamHighlights(root: HTMLElement, annotations: ExamAnnotation[]) {
  type HighlightHandle = { add: (range: Range) => void };
  type HighlightApi = { set: (name: string, highlight: HighlightHandle) => void; delete: (name: string) => void };
  type HighlightWindow = { CSS?: { highlights?: HighlightApi }; Highlight?: new () => HighlightHandle };
  const highlightWindow = window as unknown as HighlightWindow;
  const highlights = highlightWindow.CSS?.highlights;
  const HighlightConstructor = highlightWindow.Highlight;
  const names = annotationColors.map((color) => `exam-highlight-${color.key}`);
  names.forEach((name) => highlights?.delete(name));
  const removeFallbackMarks = () => {
    root.querySelectorAll<HTMLElement>("mark[data-exam-highlight-fallback]").forEach((mark) => {
      const parent = mark.parentNode;
      if (!parent) return;
      parent.replaceChild(document.createTextNode(mark.textContent || ""), mark);
      parent.normalize();
    });
  };
  removeFallbackMarks();
  if (!highlights || !HighlightConstructor) {
    for (const annotation of annotations) {
      const block = root.querySelector<HTMLElement>(`[data-annotation-block-id="${annotation.content_block_id}"]`);
      // Cloze passages contain interactive answer buttons. Keep their DOM intact in
      // browsers without Custom Highlight support; plain reading passages can use
      // a mark element safely as a visual fallback.
      if (!block || block.querySelector("[data-question-id]")) continue;
      const range = createRangeFromOffsets(block, annotation.start_offset, annotation.end_offset);
      if (!range) continue;
      try {
        const mark = document.createElement("mark");
        mark.dataset.examHighlightFallback = "true";
        mark.className = `exam-annotation-fallback exam-highlight-${annotation.color}`;
        range.surroundContents(mark);
      } catch {
        // A selection crossing a nested element cannot be wrapped safely. The
        // annotation remains persisted and editable from the marker list.
      }
    }
    return removeFallbackMarks;
  }

  const byColor = new Map<ExamAnnotationColor, HighlightHandle>();
  for (const color of annotationColors) byColor.set(color.key, new HighlightConstructor());
  for (const annotation of annotations) {
    const block = root.querySelector<HTMLElement>(`[data-annotation-block-id="${annotation.content_block_id}"]`);
    const range = block && createRangeFromOffsets(block, annotation.start_offset, annotation.end_offset);
    if (range) byColor.get(annotation.color)?.add(range);
  }
  for (const color of annotationColors) highlights.set(`exam-highlight-${color.key}`, byColor.get(color.key)!);
  return () => {
    names.forEach((name) => highlights.delete(name));
    removeFallbackMarks();
  };
}

function SectionBlocks({ blocks, questions, answers, activeQuestionId, annotations, onCreateAnnotation, onDeleteAnnotation, onQuestionFocus }: {
  blocks: ExamContentBlock[];
  questions: ExamQuestion[];
  answers: Record<string, string>;
  activeQuestionId: string;
  annotations: ExamAnnotation[];
  onCreateAnnotation: (values: Omit<ExamAnnotation, "id" | "paper_id" | "user_id" | "created_at" | "updated_at">) => Promise<ExamAnnotation | null>;
  onDeleteAnnotation: (annotationId: string) => Promise<void>;
  onQuestionFocus: (questionId: string) => void;
}) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [pendingSelection, setPendingSelection] = useState<PendingAnnotation | null>(null);
  const instructionBlocks = blocks.filter((block) => block.block_type === "instruction");
  const passageBlocks = blocks.filter((block) => block.block_type === "passage" || block.block_type === "reading_passage");
  const imageBlocks = blocks.filter((block) => block.block_type === "image");
  const optionBlocks = blocks.filter((block) => block.block_type === "option_group");
  const answerSlotQuestions = questions.filter((question) => question.question_type === "shared_choice" || question.question_type === "short_answer");
  const answerSlotNumbers = [...new Set(answerSlotQuestions.map((question) => question.number))].sort((left, right) => right - left).map(String).join("|");
  const answerSlotMatcher = answerSlotNumbers ? new RegExp(`(?<!\\d)(?:${answerSlotNumbers})(?!\\d)`) : null;
  const answeredSlotCount = answerSlotQuestions.filter((question) => Boolean(answers[question.id]?.trim())).length;
  const blockKey = blocks.map((block) => block.id).join("|");
  const visibleAnnotations = annotations.filter((annotation) => blocks.some((block) => block.id === annotation.content_block_id));
  const renderedAnnotations = visibleAnnotations.map((annotation) => ({ ...annotation, color: displayAnnotationColor(annotation, questions) }));

  useEffect(() => {
    if (!rootRef.current) return;
    return installExamHighlights(rootRef.current, renderedAnnotations);
  }, [blockKey, renderedAnnotations]);

  function handleTextSelection(event: React.MouseEvent<HTMLElement>, contentBlockId: string) {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return;
    const range = selection.getRangeAt(0);
    const container = event.currentTarget;
    if (!container.contains(range.commonAncestorContainer)) return;
    const rawText = selection.toString();
    const selectedText = rawText.trim();
    if (!selectedText) return;
    const leadingWhitespace = rawText.length - rawText.trimStart().length;
    const startOffset = getTextOffset(container, range.startContainer, range.startOffset) + leadingWhitespace;
    const endOffset = getTextOffset(container, range.endContainer, range.endOffset) - (rawText.length - rawText.trimEnd().length);
    if (endOffset <= startOffset) return;
    const rect = range.getBoundingClientRect();
    const toolbarHeight = 140;
    const placement = rect.top > toolbarHeight + 12 ? "above" : "below";
    setPendingSelection({
      contentBlockId,
      sectionId: blocks.find((block) => block.id === contentBlockId)?.section_id || null,
      startOffset,
      endOffset,
      selectedText,
      left: Math.max(12, Math.min(window.innerWidth - 332, rect.left)),
      top: placement === "above"
        ? Math.max(12, rect.top - 8)
        : Math.max(12, Math.min(window.innerHeight - 190, rect.bottom + 8)),
      placement,
    });
  }

  function handleAnnotationDoubleClick(event: React.MouseEvent<HTMLElement>, contentBlockId: string) {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return;
    const range = selection.getRangeAt(0);
    const container = event.currentTarget;
    if (!container.contains(range.commonAncestorContainer)) return;
    const selectedText = selection.toString().trim();
    if (!selectedText) return;
    const startOffset = getTextOffset(container, range.startContainer, range.startOffset);
    const endOffset = getTextOffset(container, range.endContainer, range.endOffset);
    const annotation = annotations.find((item) => item.content_block_id === contentBlockId && item.start_offset < endOffset && item.end_offset > startOffset);
    if (!annotation) return;
    event.preventDefault();
    setPendingSelection(null);
    void onDeleteAnnotation(annotation.id);
    selection.removeAllRanges();
  }

  async function saveHighlight(color: ExamAnnotationColor, questionId: string | null = null) {
    if (!pendingSelection) return;
    const saved = await onCreateAnnotation({
      content_block_id: pendingSelection.contentBlockId,
      section_id: pendingSelection.sectionId,
      question_id: questionId,
      start_offset: pendingSelection.startOffset,
      end_offset: pendingSelection.endOffset,
      selected_text: pendingSelection.selectedText,
      color,
    });
    if (saved) {
      setPendingSelection(null);
      window.getSelection()?.removeAllRanges();
    }
  }

  return (
    <div ref={rootRef} className="relative mb-5">
      <article className="border-4 border-neo-black bg-white p-5 shadow-neo-sm">
        {answerSlotQuestions.length > 0 && (
          <div className="mb-4 flex flex-wrap items-center gap-2 border-2 border-neo-accent bg-neo-secondary p-3 text-xs font-black" aria-label="原文作答区域提示">
            <span className="border-2 border-neo-black bg-white px-2 py-1">作答区域</span>
            <span className="bg-yellow-200 px-2 py-1">黄色题号：待作答</span>
            <span className="bg-neo-secondary px-2 py-1 ring-2 ring-neo-accent">绿色题号：已填写</span>
            <span className="text-neo-black/60">点击题号可定位右侧答案</span>
            <span className="ml-auto">已填写 {answeredSlotCount}/{answerSlotQuestions.length}</span>
          </div>
        )}
        {instructionBlocks.length > 0 && (
          <div className="border-b-2 border-neo-black/10 pb-4 text-sm font-bold leading-6 text-neo-black/70">
            {instructionBlocks.map((block) => {
              const blockAnnotations = renderedAnnotations.filter((annotation) => annotation.content_block_id === block.id);
              if (answerSlotMatcher?.test(block.content)) {
                return <PassageWithBlanks key={block.id} content={block.content} blockId={block.id} questions={answerSlotQuestions} answers={answers} activeQuestionId={activeQuestionId} annotations={blockAnnotations} onQuestionFocus={onQuestionFocus} onTextSelection={handleTextSelection} onAnnotationDoubleClick={handleAnnotationDoubleClick} />;
              }
              return <p key={block.id}>{block.content}</p>;
            })}
          </div>
        )}
        {passageBlocks.length > 0 && (
          <div className={`${instructionBlocks.length > 0 ? "pt-5" : ""} space-y-5`}>
            {passageBlocks.map((block) => {
              const blockAnnotations = renderedAnnotations.filter((annotation) => annotation.content_block_id === block.id);
              const materialContent = block.block_type === "reading_passage" ? readingMaterialOnly(block.content, questions) : block.content;
              const hasAnswerSlots = block.block_type !== "reading_passage" || Boolean(answerSlotMatcher?.test(materialContent));
              if (block.block_type === "reading_passage" && !hasAnswerSlots) {
                return <div key={block.id} data-annotation-block-id={block.id} onMouseUp={(event) => handleTextSelection(event, block.id)} onDoubleClick={(event) => handleAnnotationDoubleClick(event, block.id)} className="whitespace-pre-wrap font-serif text-sm leading-6">{renderAnnotatedText(materialContent, blockAnnotations)}</div>;
              }
              const slotQuestions = block.block_type === "reading_passage" ? answerSlotQuestions : questions;
              return <PassageWithBlanks key={block.id} content={materialContent} blockId={block.id} questions={slotQuestions} answers={answers} activeQuestionId={activeQuestionId} annotations={blockAnnotations} onQuestionFocus={onQuestionFocus} onTextSelection={handleTextSelection} onAnnotationDoubleClick={handleAnnotationDoubleClick} />;
            })}
          </div>
        )}
        {imageBlocks.filter((block) => block.image_url).map((block) => <img key={block.id} src={block.image_url!} alt={block.title || "试卷图片"} className="mt-5 max-h-[360px] max-w-full object-contain" />)}
      </article>
      {optionBlocks.map((block) => (
        <div key={block.id} className="mt-4 border-4 border-neo-black bg-neo-secondary p-5 shadow-neo-sm">
          <p className="mb-3 font-black">共用选项池</p>
          <div className="whitespace-pre-wrap font-serif text-sm leading-6">{block.content}</div>
        </div>
      ))}
      {pendingSelection && (
        <div
          className="fixed z-40 w-[320px] border-4 border-neo-black bg-neo-cream/85 p-3 shadow-neo-lg backdrop-blur-md"
          style={{ left: pendingSelection.left, top: pendingSelection.top, transform: pendingSelection.placement === "above" ? "translateY(-100%)" : undefined }}
          onMouseDown={(event) => event.stopPropagation()}
        >
          <div className="flex items-center justify-between gap-2">
            <p className="text-sm font-black">荧光标记</p>
            <button type="button" onClick={() => setPendingSelection(null)} className="text-xs font-black text-neo-black/55">取消</button>
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5" aria-label="选择绑定题目">
            <button type="button" title="不绑定题目" aria-label="不绑定题目" onClick={() => { void saveHighlight("yellow"); }} className="exam-bind-question-button exam-bind-question-unbound min-w-9 border-2 px-2 py-1 text-xs font-black shadow-neo-sm">—</button>
            {questions.map((question, index) => {
              const color = questionBindColor(index);
              const palette = questionBindPalette[color];
              return <button key={question.id} type="button" title={`绑定第 ${question.number} 题`} aria-label={`绑定第 ${question.number} 题`} onClick={() => { void saveHighlight(color, question.id); }} className={`exam-bind-question-button exam-bind-question-${color} min-w-9 border-2 px-2 py-1 text-xs font-black shadow-neo-sm`} style={{ backgroundColor: palette.background, borderColor: palette.border }}>{question.number}</button>;
            })}
          </div>
        </div>
      )}
    </div>
  );
}

function PassageWithBlanks({ content, blockId, questions, answers, activeQuestionId, annotations, onQuestionFocus, onTextSelection, onAnnotationDoubleClick }: {
  content: string;
  blockId: string;
  questions: ExamQuestion[];
  answers: Record<string, string>;
  activeQuestionId: string;
  annotations: ExamAnnotation[];
  onQuestionFocus: (questionId: string) => void;
  onTextSelection: (event: React.MouseEvent<HTMLElement>, contentBlockId: string) => void;
  onAnnotationDoubleClick: (event: React.MouseEvent<HTMLElement>, contentBlockId: string) => void;
}) {
  const questionByNumber = new Map(questions.map((question) => [question.number, question]));
  const numbers = [...questionByNumber.keys()].sort((left, right) => right - left).map(String).join("|");
  if (!numbers) return <div data-annotation-block-id={blockId} onMouseUp={(event) => onTextSelection(event, blockId)} onDoubleClick={(event) => onAnnotationDoubleClick(event, blockId)} className="whitespace-pre-wrap font-serif text-sm leading-6">{renderAnnotatedText(content, annotations)}</div>;

  const matcher = new RegExp(`(?<!\\d)(?:\\\\_\\s*)?(${numbers})(?!\\d)`, "g");
  const pieces: ReactNode[] = [];
  let cursor = 0;
  let displayCursor = 0;
  let match: RegExpExecArray | null;
  while ((match = matcher.exec(content))) {
    if (isInstructionNumber(content, match)) continue;
    const question = questionByNumber.get(Number(match[1]));
    if (!question) continue;
    const before = content.slice(cursor, match.index);
    pieces.push(...renderAnnotatedText(before, annotations, displayCursor));
    displayCursor += before.length;
    const selected = answers[question.id] || "";
    const label = selectedOptionText(question, selected);
    const answered = Boolean(selected.trim());
    const active = activeQuestionId === question.id;
    const buttonTextLength = `${question.number}${label}`.length;
    const boundAnnotation = annotations.find((annotation) => annotation.start_offset <= displayCursor && annotation.end_offset >= displayCursor + buttonTextLength);
    pieces.push(
      <button
        key={`${question.id}-${match.index}`}
        type="button"
        title={`第 ${question.number} 题：${answered ? `已填写 ${label}` : "待作答"}`}
        aria-label={`第 ${question.number} 题${answered ? `，已填写 ${label}` : "，待作答"}`}
        data-question-id={question.id}
        onClick={() => onQuestionFocus(question.id)}
        className={`mx-1 inline-flex max-w-full items-center gap-1 border-4 px-2 py-1 align-middle text-left font-sans text-sm font-black leading-tight transition ${active ? "border-neo-accent ring-4 ring-neo-accent/30" : answered ? "border-neo-accent" : "border-neo-black"} ${answered ? "bg-neo-secondary" : "bg-yellow-200"} ${boundAnnotation ? `exam-annotation-fallback exam-highlight-${boundAnnotation.color}` : ""}`}
      >
        <span className="shrink-0 border-2 border-neo-black bg-white px-1.5 py-0.5 text-xs">{question.number}</span>
        <span className="min-w-0 break-words">{label}</span>
      </button>,
    );
    displayCursor += buttonTextLength;
    cursor = match.index + match[0].length;
  }
  const after = content.slice(cursor);
  pieces.push(...renderAnnotatedText(after, annotations, displayCursor));
  return <div data-annotation-block-id={blockId} onMouseUp={(event) => onTextSelection(event, blockId)} onDoubleClick={(event) => onAnnotationDoubleClick(event, blockId)} className="whitespace-pre-wrap font-serif text-sm leading-6">{pieces}</div>;
}

function QuestionCard({ question, value, locked, feedback, active, annotationColor, onFocus, onChange, onBlur = () => {} }: { question: ExamQuestion; value: string; locked: boolean; feedback?: string | null; active: boolean; annotationColor?: ExamAnnotationColor | null; onFocus: () => void; onChange: (value: string) => void; onBlur?: () => void }) {
  const choice = question.question_type === "single_choice" || question.question_type === "shared_choice";
  const answered = Boolean(value.trim());
  const answerSummary = choice ? selectedOptionText(question, value) : answered ? `已填写 ${value.trim().length} 字` : "待作答";
  return (
    <article id={`exam-question-${question.id}`} data-question-id={question.id} onFocus={onFocus} className={`mb-4 border-4 border-neo-black bg-white p-4 shadow-neo-sm ${active ? "ring-4 ring-neo-secondary" : ""}`}>
      <div className="flex items-start justify-between gap-3">
        <div><span className={`exam-question-number-badge ${annotationColor ? `exam-question-number-${annotationColor}` : ""} border-2 border-neo-black px-2 py-1 text-sm font-black`}>{question.number}</span><span className="ml-2 text-xs font-black text-neo-black/50">{typeLabels[question.question_type]}</span></div>
        <span className={`text-xs font-black ${answered ? "text-neo-accent" : "text-neo-black/50"}`}>{answered ? "已填写" : "待作答"}</span>
      </div>
      {question.prompt ? <p className="mt-3 whitespace-pre-wrap font-serif text-sm font-bold leading-6">{question.prompt}</p> : null}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-2 border-neo-accent bg-neo-secondary px-3 py-2 text-xs font-black" aria-label="作答区域">
        <span>{answerSummary}</span>
      </div>
      {choice ? (
        <div className="mt-3 grid gap-2">
          {question.options.map((option) => <label key={option.key} className={`flex cursor-pointer items-start gap-2 border-2 border-neo-black p-2 text-sm font-bold leading-6 ${value.toUpperCase() === option.key.toUpperCase() ? "bg-neo-secondary ring-2 ring-neo-accent" : "bg-white"} ${locked ? "cursor-not-allowed opacity-70" : ""}`}><input type="radio" name={`question-${question.id}`} value={option.key} checked={value.toUpperCase() === option.key.toUpperCase()} disabled={locked} onClick={() => { if (value.toUpperCase() === option.key.toUpperCase()) onChange(""); }} onChange={(event) => onChange(event.target.value)} onBlur={onBlur} className="mt-1 h-3.5 w-3.5 shrink-0" /><span><b>{option.key}</b> {option.text}</span></label>)}
        </div>
      ) : <textarea value={value} disabled={locked} onChange={(event) => onChange(event.target.value)} onBlur={onBlur} className="mt-3 min-h-[160px] w-full border-4 border-neo-black bg-neo-cream p-3 font-serif text-base leading-7 disabled:opacity-70" placeholder={question.question_type === "long_text" ? "在这里写下你的作文..." : question.question_type === "short_answer" ? "在这里输入答案..." : "在这里输入译文..."} />}
      {feedback && <div className={`mt-4 border-4 border-neo-black p-3 font-black ${feedback === "回答正确" ? "bg-neo-secondary" : "bg-neo-cream"}`}>{feedback}</div>}
    </article>
  );
}

function ExamResults({ attemptId, onBack }: { attemptId: string; onBack: () => void }) {
  const [data, setData] = useState<{ attempt: ExamAttempt; paper: ExamPaper } | null>(null);
  const [error, setError] = useState("");
  useEffect(() => { request<{ attempt: ExamAttempt; paper: ExamPaper }>(`/exam-attempts/${attemptId}/results`).then(setData).catch((err) => setError(err instanceof Error ? err.message : "结果加载失败")); }, [attemptId]);
  if (error) return <div className="py-8"><BackButton onClick={onBack} /><p className="mt-6 font-black text-neo-accent">{error}</p></div>;
  if (!data) return <div className="py-8"><Loader2 className="spin" /></div>;
  const { attempt, paper } = data;
  const answerByQuestion = new Map(attempt.answers.map((answer) => [answer.question_id, answer]));
  const objective = paper.questions.filter((question) => ["single_choice", "shared_choice"].includes(question.question_type));
  const graded = objective.filter((question) => answerByQuestion.get(question.id)?.is_correct !== null && answerByQuestion.get(question.id)?.is_correct !== undefined && question.correct_answer);
  const correct = graded.filter((question) => answerByQuestion.get(question.id)?.is_correct === 1).length;
  return <div className="py-8"><BackButton onClick={onBack} /><div className="mt-6"><NeoLabel className="mb-2 block text-neo-accent">答卷结果</NeoLabel><h1 className="text-4xl font-black">{paper.title}</h1><div className="mt-6 grid gap-4 md:grid-cols-4"><div className="border-4 border-neo-black bg-neo-accent p-5 text-white"><span className="font-black">客观题正确率</span><strong className="mt-2 block text-4xl font-black">{graded.length ? Math.round(correct / graded.length * 100) : "—"}%</strong></div><div className="border-4 border-neo-black bg-white p-5"><span className="font-black text-neo-black/60">已判分</span><strong className="mt-2 block text-4xl font-black">{graded.length}</strong></div><div className="border-4 border-neo-black bg-white p-5"><span className="font-black text-neo-black/60">答对</span><strong className="mt-2 block text-4xl font-black">{correct}</strong></div><div className="border-4 border-neo-black bg-white p-5"><span className="font-black text-neo-black/60">主观题</span><strong className="mt-2 block text-2xl font-black">已保存</strong></div></div></div><div className="mt-8 space-y-3">{paper.questions.map((question) => { const answer = answerByQuestion.get(question.id); return <div key={question.id} className="border-4 border-neo-black bg-white p-4"><div className="flex items-start justify-between gap-3"><p className="font-black">第 {question.number} 题 · {typeLabels[question.question_type]}</p>{question.question_type === "short_text" || question.question_type === "short_answer" || question.question_type === "long_text" ? <span className="font-black text-neo-black/50">已保存</span> : answer?.is_correct === 1 ? <span className="font-black text-neo-accent">正确</span> : question.correct_answer ? <span className="font-black text-red-600">错误</span> : <span className="font-black text-neo-black/50">未配置答案</span>}</div>{answer?.answer && <p className="mt-2 whitespace-pre-wrap font-bold">你的答案：{answer.answer}</p>}{question.correct_answer && answer?.is_correct !== 1 && <p className="mt-1 font-bold text-neo-accent">参考答案：{question.correct_answer}</p>}{question.reference_answer && <p className="mt-2 whitespace-pre-wrap border-t-2 border-neo-black/10 pt-2 font-bold text-neo-black/60">参考内容：{question.reference_answer}</p>}</div>; })}</div></div>;
}
