import { useEffect, useState } from "react";
import { AlertTriangle, Save } from "lucide-react";
import { NeoButton, NeoCard, NeoInput, NeoLabel } from "../../components/neo";
import { BackButton } from "../../components/ui";
import { request } from "../../api/client";
import { typeLabels } from "./examsUtils";
import type { ExamPaper } from "../../types";
export function ExamReview({ paper, onBack, onSaved, flash }: { paper: ExamPaper; onBack: () => void; onSaved: (paper: ExamPaper) => void; flash: (message: string) => void }) {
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
