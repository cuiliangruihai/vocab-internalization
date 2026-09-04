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
