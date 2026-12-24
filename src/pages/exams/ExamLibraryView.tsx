import { ProgressMeter } from "../../components/progress/ProgressMeter";
import { useState } from "react";
import { ArrowRight, Check, FileText, Loader2, Upload } from "lucide-react";
import { UiButton, UiSelect } from "../../components/primitives";
import { answerStatusLabels, completionLabels, examCategoryLabels, examVocabCoverage, isCetPaper, jobProgress, paperCategory, statusLabels } from "./examsUtils";
import type { ExamCategory, ExamPaperSummary } from "../../types";

export function ExamLibrary({ papers, loading, uploading, ocrProgress, vocabProgressLoading, error, fileRef, onChoose, onOpen, onToggleLearning }: {
  papers: ExamPaperSummary[];
  loading: boolean;
  uploading: boolean;
  ocrProgress: { completed: number; total: number } | null;
  vocabProgressLoading: boolean;
  error: string;
  fileRef: React.RefObject<HTMLInputElement | null>;
  onChoose: (file?: File) => void;
  onOpen: (id: string) => void;
  onToggleLearning: (id: string, started: boolean) => void;
}) {
  const [category, setCategory] = useState<ExamCategory | "all">("all");
  const [learningFilter, setLearningFilter] = useState<"all" | "learning" | "not_learning">("all");
  const filteredPapers = papers.filter((paper) => {
    const matchesCategory = category === "all" || paperCategory(paper) === category;
    const matchesLearning = learningFilter === "all" || (learningFilter === "learning" ? Boolean(paper.is_learning) : !paper.is_learning);
    return matchesCategory && matchesLearning;
  });

  return (
    <div className="studio-exam-library exams-library">
      <header className="exams-page-header">
        <div className="exams-page-header-copy">
          <p className="exams-eyebrow">在线试卷</p>
          <h1>上传，作答，复盘</h1>
          <p className="exams-subtitle">上传英语标准化试卷，系统会保留原页并把题目重排成可交互的网页答卷。</p>
        </div>
        <UiButton type="button" disabled={uploading} onClick={() => fileRef.current?.click()}>
          {uploading ? <Loader2 className="spin" size={17} aria-hidden="true" /> : <Upload size={17} aria-hidden="true" />}
          {ocrProgress ? `识别扫描页 ${ocrProgress.completed} / ${ocrProgress.total}` : uploading ? "上传中" : "上传 PDF"}
        </UiButton>
        <input ref={fileRef} hidden type="file" accept="application/pdf,.pdf" disabled={uploading} onChange={(event) => onChoose(event.target.files?.[0])} />
      </header>

      {error && <div className="exams-alert" role="alert">{error}</div>}

      <div className="exams-filter-bar">
        <div className="exams-filter-controls">
          <label className="exams-filter-field">
            <span>考试类型</span>
            <UiSelect value={category} onChange={(event) => setCategory(event.target.value as ExamCategory | "all")} aria-label="按考试类型筛选">
              <option value="all">全部试卷</option>
              <option value="cet4">CET4</option>
              <option value="cet6">CET6</option>
              <option value="kaoyan">考研</option>
              <option value="ielts">雅思</option>
            </UiSelect>
          </label>
          <label className="exams-filter-field">
            <span>学习状态</span>
            <UiSelect value={learningFilter} onChange={(event) => setLearningFilter(event.target.value as "all" | "learning" | "not_learning")} aria-label="按学习状态筛选">
              <option value="all">全部试卷</option>
              <option value="learning">我选择学习的</option>
              <option value="not_learning">未选择学习的</option>
            </UiSelect>
          </label>
        </div>
        <span className="exams-filter-count">
          {filteredPapers.length} / {papers.length} 份{vocabProgressLoading ? " · 词汇进度计算中" : ""}
        </span>
      </div>

      {loading && (
        <div className="exams-state-box" role="status">
          <Loader2 className="spin" size={18} aria-hidden="true" />
          <span>正在加载试卷库</span>
        </div>
      )}

      {!loading && !filteredPapers.length && (
        <div className="exams-empty-state">
          <div className="exams-empty-icon"><FileText size={24} aria-hidden="true" /></div>
          <h2>{papers.length ? "当前筛选无试卷" : "还没有试卷"}</h2>
          <p>{papers.length ? "可以更换考试类型或学习状态。" : "先上传一份 PDF，后台解析完成后就能开始答题。"}</p>
        </div>
      )}

      {!loading && filteredPapers.length > 0 && (
        <div className="exams-paper-grid">
          {filteredPapers.map((item) => {
            const coverage = examVocabCoverage(item);
            const metaParts = [
              examCategoryLabels[paperCategory(item)],
              item.exam_year ? String(item.exam_year) : null,
              statusLabels[item.status] || item.status,
              isCetPaper(item)
                ? item.audio_status === "ready"
                  ? `听力 ${item.audio_ready_count || 0}/${item.audio_required_count || 1}`
                  : "听力待同步"
                : null,
            ].filter(Boolean);

            return (
              <article key={item.id} className={`exams-paper-card${item.is_learning ? " is-learning" : ""}`}>
                <button type="button" onClick={() => onOpen(item.id)} className="exam-paper-open-button exams-paper-open">
                  <div className="exams-paper-meta-strip">
                    <span className="exams-paper-meta-line">{metaParts.join(" · ")}</span>
                    {item.is_learning && <span className="exams-learning-tag">学习中</span>}
                  </div>
                  <h2 className="exams-paper-title">{item.title}</h2>
                  <p className="exams-paper-filename">{item.original_name}</p>

                  <ProgressMeter className="exams-paper-meter" label="试卷解析进度" value={jobProgress(item)} compact />

                  <div className="exams-paper-stats">
                    <span>{item.question_count || 0} 题 · {item.total_pages || 0} 页</span>
                    <span>{answerStatusLabels[item.answer_key_status] || item.answer_key_status}</span>
                    <span className="exams-paper-completion">{completionLabels[item.completion_status || "not_started"] || "未完成"}</span>
                  </div>

                  {item.vocab_progress && item.vocab_progress.total_words > 0 && (
                    <div className="exams-paper-vocab">
                      <div className="exams-paper-vocab-row">
                        <span>{coverage.label} 词汇覆盖 <strong>{coverage.percent}%</strong></span>
                        <span className="exams-paper-vocab-muted">{coverage.words}/{item.vocab_progress.total_words}</span>
                      </div>
                      <ProgressMeter className="exams-paper-vocab-meter" label={`${coverage.label}词汇覆盖`} value={coverage.percent} variant="segmented" compact />
                      <div className="exams-paper-vocab-row">
                        <span>已加入学习 <strong>{item.vocab_progress.learned_percent}%</strong></span>
                        <span>阅读掌握 <strong>{item.vocab_progress.mastered_percent}%</strong></span>
                      </div>
                      <ProgressMeter
                        className="exams-paper-vocab-meter"
                        label="试卷词汇学习进度"
                        value={item.vocab_progress.learned_words}
                        max={item.vocab_progress.total_words}
                        secondaryValue={item.vocab_progress.mastered_words}
                        variant="layered"
                        compact
                        valueText={`已加入学习 ${item.vocab_progress.learned_percent}%，阅读掌握 ${item.vocab_progress.mastered_percent}%`}
                      />
                    </div>
                  )}

                  <div className="exams-paper-footer">
                    {item.latest_attempt && (
                      <p className="exams-paper-attempt-note">
                        {item.latest_attempt.status === "submitted"
                          ? `最近得分 ${Math.round(item.latest_attempt.score ?? 0)}%`
                          : "有未完成答卷，可继续"}
                      </p>
                    )}
                    <div className="exams-paper-cta">
                      <span>{item.latest_attempt?.status === "in_progress" ? "继续答题" : "打开试卷"}</span>
                      <span className="exams-paper-cta-link">查看详情 <ArrowRight size={15} aria-hidden="true" /></span>
                    </div>
                  </div>
                </button>

                <div className="exams-paper-card-actions">
                  <UiButton
                    type="button"
                    size="sm"
                    variant={item.is_learning ? "secondary" : "outline"}
                    onClick={() => onToggleLearning(item.id, !item.is_learning)}
                    className="exams-paper-learning-btn"
                  >
                    <Check size={15} aria-hidden="true" />
                    {item.is_learning ? "已选择学习 · 取消" : "选择开始学习"}
                  </UiButton>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
