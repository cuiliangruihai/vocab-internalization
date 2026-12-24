import { useEffect, useState } from "react";
import { AlertTriangle, Save } from "lucide-react";
import { UiButton, UiCard, UiInput } from "../../components/primitives";
import { BackButton } from "../../components/ui";
import { request } from "../../api/client";
import { typeLabels } from "./examsUtils";
import { ExamPdfModal } from "./ExamPdfModal";
import type { ExamPaper } from "../../types";

export function ExamReview({ paper, onBack, onSaved, flash }: { paper: ExamPaper; onBack: () => void; onSaved: (paper: ExamPaper) => void; flash: (message: string) => void }) {
  const flagged = paper.questions.filter((question) => question.issue_codes.length || question.confidence < 0.9);
  const [selected, setSelected] = useState(flagged[0]?.id || paper.questions[0]?.id || "");
  const question = flagged.find((item) => item.id === selected) || flagged[0];
  const [prompt, setPrompt] = useState(question?.prompt || "");
  const [correct, setCorrect] = useState(question?.correct_answer || "");
  const [options, setOptions] = useState(question?.options || []);
  const [saving, setSaving] = useState(false);
  const [pdfPage, setPdfPage] = useState<number | null>(null);

  useEffect(() => { setPrompt(question?.prompt || ""); setCorrect(question?.correct_answer || ""); setOptions(question?.options || []); }, [question?.id]);

  function addOption() {
    const key = "ABCDEFGHIJ".split("").find((candidate) => !options.some((option) => option.key === candidate));
    if (key) setOptions((current) => [...current, { key, text: "" }].sort((a, b) => a.key.localeCompare(b.key)));
  }

  async function save() {
    if (!question) return;
    setSaving(true);
    try {
      const next = await request<ExamPaper>(`/exams/${paper.id}/questions/${question.id}`, { method: "PATCH", body: JSON.stringify({ prompt, options, correct_answer: correct || null, issue_codes: [] }) });
      onSaved(next);
      setSelected(next.questions.find((item) => item.issue_codes.length || item.confidence < 0.9)?.id || "");
      flash(`第 ${question.number} 题已修正`);
    } catch (err) { flash(err instanceof Error ? err.message : "保存失败"); }
    finally { setSaving(false); }
  }

  return (
    <>
      <div className="exams-review">
        <div className="exams-back-row">
          <BackButton onClick={onBack} />
        </div>
        <header className="exams-page-header">
          <div className="exams-page-header-copy">
            <p className="exams-eyebrow">识别校对</p>
            <h1>修正异常题目</h1>
            <p className="exams-subtitle">请对照原页核对题干、选项和答案，再保存确认。</p>
          </div>
        </header>

        <div className="exams-review-grid">
          <aside className="exams-review-list">
            <p className="exams-review-list-title">问题清单 · {flagged.length}</p>
            {flagged.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setSelected(item.id)}
                className={`exams-review-item${item.id === question?.id ? " is-active" : ""}`}
              >
                <span>第 {item.number} 题</span>
                <AlertTriangle size={15} aria-hidden="true" />
              </button>
            ))}
          </aside>

          {question ? (
            <UiCard className="exams-panel" hover={false}>
              <div className="exams-review-card-head">
                <span className="exams-meta-chip">第 {question.number} 题 · {typeLabels[question.question_type]}</span>
                <button
                  type="button"
                  onClick={() => window.vocabMobile ? setPdfPage(question.source_page || 1) : window.open(`/api/exams/${paper.id}/pages/${question.source_page || 1}`, "_blank")}
                  className="exams-text-link"
                >
                  查看原页
                </button>
              </div>
              <label className="exams-field mt-5">
                <span>题干 / 作答说明</span>
                <textarea value={prompt} onChange={(event) => setPrompt(event.target.value)} className="exams-review-textarea" />
              </label>
              {(options.length > 0 || question.question_type === "single_choice" || question.question_type === "shared_choice") && (
                <div className="mt-5">
                  <div className="grid gap-3 md:grid-cols-2">
                    {options.map((option, index) => (
                      <div key={option.key} className="exams-review-option">
                        <label className="exams-field">
                          <span>选项 {option.key}</span>
                          <UiInput value={option.text} onChange={(event) => setOptions((current) => current.map((item, i) => i === index ? { ...item, text: event.target.value } : item))} />
                        </label>
                        <button type="button" className="exams-text-link mt-1 text-xs" onClick={() => setOptions((current) => current.filter((item) => item.key !== option.key))}>
                          删除选项 {option.key}
                        </button>
                      </div>
                    ))}
                  </div>
                  <UiButton type="button" variant="outline" size="sm" className="mt-3" disabled={options.length >= 10} onClick={addOption}>
                    添加选项
                  </UiButton>
                </div>
              )}
              <label className="exams-field mt-5">
                <span>参考答案（可选）</span>
                <UiInput value={correct} onChange={(event) => setCorrect(event.target.value)} placeholder="例如 C" />
              </label>
              <UiButton className="mt-5" onClick={save} disabled={saving}>
                <Save size={16} aria-hidden="true" />{saving ? "保存中" : "保存并清除问题"}
              </UiButton>
            </UiCard>
          ) : (
            <UiCard className="exams-panel" hover={false}>没有需要校对的题目。</UiCard>
          )}
        </div>
      </div>
      {pdfPage !== null && <ExamPdfModal paper={paper} initialPage={pdfPage} onClose={() => setPdfPage(null)} />}
    </>
  );
}
