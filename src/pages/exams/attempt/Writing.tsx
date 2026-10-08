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
            className={`block w-full border border-ui-black bg-white p-5 text-left shadow-soft-sm motion-interactive ${active ? "ring-4 ring-ui-accent" : "hover:bg-ui-muted"}`}
          >
            <div className="flex items-center justify-between gap-3">
              <span className="border border-ui-black bg-ui-secondary px-2 py-1 text-sm font-black">第 {question.number} 题</span>
              <span className={`text-xs font-black ${answered ? "text-ui-accent" : "text-ui-black/50"}`}>{answered ? "已填写" : "未填写"}</span>
            </div>
            <p className="mt-4 whitespace-pre-wrap font-serif text-base font-bold leading-7">{question.prompt || "写作题目"}</p>
            {showImage && <div className="mt-5 border-t border-ui-black/10 pt-4"><p className="mb-2 text-sm font-black text-ui-black/55">题目图片</p><img src={imageUrl ?? undefined} alt="写作题配图" className="max-h-[360px] w-full object-contain" /></div>}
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
    <article id={`exam-question-${question.id}`} data-question-id={question.id} className="border border-ui-black bg-white p-5 shadow-soft-sm">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ui-black/10 pb-4">
        <div>
          <span className="border border-ui-black bg-ui-secondary px-2 py-1 text-sm font-black">第 {question.number} 题</span>
          <span className="ml-2 text-xs font-black text-ui-black/50">写作题</span>
        </div>
        <span className="text-sm font-black text-ui-black/55">{wordCount} 词 · {characterCount} 字符</span>
      </div>
      <label className="mt-5 block">
        <span className="mb-2 block text-sm font-black text-ui-black/55">在此完成作答</span>
        <textarea
          aria-label={`第 ${question.number} 题写作区`}
          value={value}
          disabled={locked}
          onChange={(event) => onChange(event.target.value)}
          onBlur={onBlur}
          className="min-h-[420px] w-full resize-y border border-ui-black bg-ui-cream p-4 font-serif text-base leading-7 outline-none motion-interactive focus:ring-4 focus:ring-ui-accent/30 disabled:opacity-70"
          placeholder="请在这里输入你的作文……"
        />
      </label>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-sm font-bold text-ui-black/55">
        <span>{locked ? "本节已提交，不能继续修改" : "答案会自动保存"}</span>
        <span>本题不参与客观题评分</span>
      </div>
      {feedback && <div className="mt-4 border border-ui-black bg-ui-cream p-3 font-black">{feedback}</div>}
    </article>
  );
}
