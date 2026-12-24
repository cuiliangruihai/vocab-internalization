import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { BackButton } from "../../components/ui";
import { request } from "../../api/client";
import { typeLabels } from "./examsUtils";
import type { ExamAttempt, ExamPaper } from "../../types";

export function ExamResults({ attemptId, onBack }: { attemptId: string; onBack: () => void }) {
  const [data, setData] = useState<{ attempt: ExamAttempt; paper: ExamPaper } | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    request<{ attempt: ExamAttempt; paper: ExamPaper }>(`/exam-attempts/${attemptId}/results`)
      .then(setData)
      .catch((err) => setError(err instanceof Error ? err.message : "结果加载失败"));
  }, [attemptId]);

  if (error) {
    return (
      <div className="exams-results">
        <BackButton onClick={onBack} />
        <p className="exams-alert mt-6" role="alert">{error}</p>
      </div>
    );
  }
  if (!data) {
    return (
      <div className="exams-state-box" role="status">
        <Loader2 className="spin" size={18} aria-hidden="true" />
        <span>正在加载答卷结果</span>
      </div>
    );
  }

  const { attempt, paper } = data;
  const answerByQuestion = new Map(attempt.answers.map((answer) => [answer.question_id, answer]));
  const objective = paper.questions.filter((question) => ["single_choice", "shared_choice"].includes(question.question_type));
  const graded = objective.filter((question) => answerByQuestion.get(question.id)?.is_correct !== null && answerByQuestion.get(question.id)?.is_correct !== undefined && question.correct_answer);
  const correct = graded.filter((question) => answerByQuestion.get(question.id)?.is_correct === 1).length;

  return (
    <div className="exams-results">
      <div className="exams-back-row">
        <BackButton onClick={onBack} />
      </div>
      <header className="exams-page-header">
        <div className="exams-page-header-copy">
          <p className="exams-eyebrow">答卷结果</p>
          <h1>{paper.title}</h1>
        </div>
      </header>

      <div className="exams-results-metrics">
        <div className="exams-result-metric is-primary">
          <span>客观题正确率</span>
          <strong>{graded.length ? Math.round(correct / graded.length * 100) : "—"}%</strong>
        </div>
        <div className="exams-result-metric">
          <span>已判分</span>
          <strong>{graded.length}</strong>
        </div>
        <div className="exams-result-metric">
          <span>答对</span>
          <strong>{correct}</strong>
        </div>
        <div className="exams-result-metric">
          <span>主观题</span>
          <strong>已保存</strong>
        </div>
      </div>

      <div className="exams-results-list">
        {paper.questions.map((question) => {
          const answer = answerByQuestion.get(question.id);
          const isSubjective = question.question_type === "short_text" || question.question_type === "short_answer" || question.question_type === "long_text";
          return (
            <div key={question.id} className="exams-result-row">
              <div className="exams-result-row-head">
                <p className="exams-result-question-title">第 {question.number} 题 · {typeLabels[question.question_type]}</p>
                {isSubjective
                  ? <span className="exams-result-status is-neutral">已保存</span>
                  : answer?.is_correct === 1
                    ? <span className="exams-result-status is-correct">正确</span>
                    : question.correct_answer
                      ? <span className="exams-result-status is-wrong">错误</span>
                      : <span className="exams-result-status is-neutral">未配置答案</span>}
              </div>
              {answer?.answer && <p className="exams-result-answer">你的答案：{answer.answer}</p>}
              {question.correct_answer && answer?.is_correct !== 1 && <p className="exams-result-key">参考答案：{question.correct_answer}</p>}
              {question.reference_answer && <p className="exams-result-reference">参考内容：{question.reference_answer}</p>}
            </div>
          );
        })}
      </div>
    </div>
  );
}
