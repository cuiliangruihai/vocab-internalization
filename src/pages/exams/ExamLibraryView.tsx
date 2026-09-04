import { useState } from "react";
import { ArrowRight, Check, FileText, Loader2, Upload } from "lucide-react";
import { NeoCard, NeoLabel, NeoSelect } from "../../components/neo";
import { BackButton } from "../../components/ui";
import { answerStatusLabels, completionLabels, examCategoryLabels, examVocabCoverage, isCetPaper, jobProgress, paperCategory, statusLabels, type Setter } from "./examsUtils";
import type { ExamCategory, ExamPaperSummary } from "../../types";
export function ExamLibrary({ papers, loading, uploading, vocabProgressLoading, error, fileRef, onChoose, onOpen, onToggleLearning, setView }: {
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
