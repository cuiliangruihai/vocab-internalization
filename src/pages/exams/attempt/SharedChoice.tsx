import { selectedOptionText } from "../examsUtils";
import type { ExamQuestion } from "../../../types";
export function SharedChoiceQuestionList({ questions, answers, activeQuestionId, onSelect }: {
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
export function SharedChoiceOptions({ question, value, locked, feedback, onChange, onBlur }: {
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
