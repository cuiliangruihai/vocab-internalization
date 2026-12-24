import type { ExamQuestion } from "../../../types";
export function WritingQuestionList({ questions, answers, activeQuestionId, imageUrl, onSelect }: {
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
            className={`exams-writing-prompt motion-interactive ${active ? "is-active" : ""}`}
          >
            <div className="flex items-center justify-between gap-3">
              <span className="exams-meta-chip">第 {question.number} 题</span>
              <span className={`text-xs font-semibold ${answered ? "text-ui-accent" : "text-ui-black/55"}`}>{answered ? "已填写" : "未填写"}</span>
            </div>
            <p className="mt-4 whitespace-pre-wrap font-serif text-base leading-7">{question.prompt || "写作题目"}</p>
            {showImage && <div className="mt-5 border-t border-ui-black/10 pt-4"><p className="mb-2 text-xs font-semibold text-ui-black/55">题目图片</p><img src={imageUrl ?? undefined} alt="写作题配图" className="max-h-[360px] w-full object-contain" /></div>}
          </button>
        );
      })}
    </div>
  );
}
export function WritingEditor({ question, value, locked, feedback, onChange, onBlur }: {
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
    <article id={`exam-question-${question.id}`} data-question-id={question.id} className="exams-attempt-card">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ui-black/10 pb-3">
        <div>
          <span className="exams-meta-chip">第 {question.number} 题</span>
          <span className="ml-2 text-xs font-medium text-ui-black/55">写作题</span>
        </div>
        <span className="exams-writing-counter">{wordCount} 词 · {characterCount} 字符</span>
      </div>
      <label className="mt-4 block">
        <span className="mb-2 block text-xs font-semibold text-ui-black/55">在此完成作答</span>
        <textarea
          aria-label={`第 ${question.number} 题写作区`}
          value={value}
          disabled={locked}
          onChange={(event) => onChange(event.target.value)}
          onBlur={onBlur}
          className="exams-writing-textarea"
          placeholder="请在这里输入你的作文……"
        />
      </label>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-ui-black/55">
        <span>{locked ? "本节已提交，不能继续修改" : "答案会自动保存"}</span>
        <span>本题不参与客观题评分</span>
      </div>
      {feedback && <div className="exams-feedback-box is-neutral">{feedback}</div>}
    </article>
  );
}
