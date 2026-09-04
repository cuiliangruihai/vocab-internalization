import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { NeoLabel } from "../../components/neo";
import { BackButton } from "../../components/ui";
import { request } from "../../api/client";
import { typeLabels } from "./examsUtils";
import type { ExamAttempt, ExamPaper } from "../../types";
export function ExamResults({ attemptId, onBack }: { attemptId: string; onBack: () => void }) {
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
