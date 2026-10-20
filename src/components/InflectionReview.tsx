import { useEffect, useRef, useState } from "react";
import { request } from "../api/client";
import type { Item } from "../types";
import { UiButton } from "./primitives";

export function InflectionReview({ item, onChange }: { item: Item; onChange: (item: Item) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [base, setBase] = useState("");
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const currentIdRef = useRef(item.id);
  currentIdRef.current = item.id;
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  useEffect(() => {
    if (!item.id || item.item_type !== "word" || item.inflection_checked || item.inflection_review) return;
    let active = true;
    setBusy(true);
    request<Item>(`/items/${encodeURIComponent(item.id)}/resolve-inflection`, { method: "POST", timeoutMs: 70_000 })
      .then((updated) => { if (active) { setBusy(false); onChangeRef.current(updated); } })
      .catch(() => { if (active) setError("词形检查失败，请重试"); })
      .finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [item.id, item.item_type, item.inflection_checked, item.inflection_review]);

  const review = item.inflection_review;
  useEffect(() => { setBase(""); }, [review?.id]);

  async function submit(choice: { base_text?: string; keep_separate?: boolean; retry?: boolean }) {
    if (busy) return;
    const requestedId = item.id;
    setBusy(true);
    setError("");
    try {
      const updated = await request<Item>(`/items/${encodeURIComponent(requestedId)}/resolve-inflection`, {
        method: "POST", timeoutMs: 70_000,
        body: JSON.stringify({ decision_id: review?.id, ...choice }),
      });
      if (mountedRef.current && currentIdRef.current === requestedId) onChangeRef.current(updated);
    } catch (cause) {
      if (mountedRef.current) setError(cause instanceof Error ? cause.message : "词形确认失败，请重试");
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }

  if (!item.id || item.item_type !== "word") return null;
  const forms = [...new Set((item.inflection_forms || []).map((form) => form.text))];
  const contexts = (item.inflection_forms || []).filter((form, index, entries) => form.sentence
    && entries.findIndex((entry) => entry.text === form.text && entry.sentence === form.sentence) === index);
  if (!review && !forms.length && !busy && !error) return null;

  return <section aria-label="学习项词形" className="mb-4 rounded-xl border border-ui-black/20 bg-ui-cream p-4 text-sm">
    {busy && <p role="status">正在确认词形…</p>}
    {review && <>
      <p className="mb-2 font-black">确认 {review.form} 的基础形式</p>
      <p className="mb-3">{review.candidates.length
        ? "词形关系尚不确定。请选择基础形式，确认后共用学习进度。"
        : "暂时无法确定词形。你可以重新检查，或确认保留为独立学习项。"}</p>
      {review.sentence && <p className="mb-3 font-bold">{review.sentence}</p>}
      {review.candidates.length > 0 && <label className="mb-3 flex flex-col gap-1 font-bold">
        基础形式
        <select className="min-w-0 border border-ui-black bg-white p-2" value={base} onChange={(event) => setBase(event.target.value)} disabled={busy}>
          <option value="">请选择基础形式</option>
          {review.candidates.map((candidate) => <option key={candidate} value={candidate}>{candidate}</option>)}
        </select>
      </label>}
      <div className="flex flex-wrap gap-2">
        {review.candidates.length > 0 && <UiButton size="sm" disabled={busy || !base} onClick={() => void submit({ base_text: base })}>确认归并进度</UiButton>}
        <UiButton size="sm" variant="outline" disabled={busy} onClick={() => void submit({ keep_separate: true })}>保留独立学习项</UiButton>
        <UiButton size="sm" variant="outline" disabled={busy} onClick={() => void submit({ retry: true })}>重新检查词形</UiButton>
      </div>
    </>}
    {forms.length > 0 && <>
      <p>遇到的形式：{forms.join("、")}。与 {item.text} 共用学习进度。</p>
      {contexts.length > 0 && <details className="mt-2">
        <summary className="cursor-pointer font-bold">查看原句</summary>
        {contexts.map((form) => <p className="mt-2" key={`${form.text}-${form.sentence}`}>{form.sentence}</p>)}
      </details>}
    </>}
    {error && <div className="mt-2" role="alert">
      <p>{error}</p>
      {!review && <UiButton size="sm" variant="outline" disabled={busy} onClick={() => void submit({ retry: true })}>重试词形检查</UiButton>}
    </div>}
  </section>;
}
