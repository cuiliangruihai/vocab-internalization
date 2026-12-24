import { useEffect, useRef, useState } from "react";
import { request } from "../api/client";
import type { Item } from "../types";
import { UiButton } from "./primitives";
import "../pages/items.css";

const inFlightAutoChecks = new Map<string, Promise<Item>>();

export function InflectionReview({ item, onChange }: { item: Item; onChange: (item: Item) => void }) {
  const [checking, setChecking] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const busy = checking || submitting;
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
    setChecking(false);
    setError("");
    if (!item.id || item.item_type !== "word" || item.inflection_checked || item.inflection_review) return;
    let active = true;
    setChecking(true);
    let pending = inFlightAutoChecks.get(item.id);
    if (!pending) {
      const targetId = item.id;
      const created = request<Item>(`/items/${encodeURIComponent(targetId)}/resolve-inflection`, { method: "POST", timeoutMs: 8_000 })
        .finally(() => {
          if (inFlightAutoChecks.get(targetId) === created) inFlightAutoChecks.delete(targetId);
        });
      inFlightAutoChecks.set(targetId, created);
      pending = created;
    }
    pending
      .then((updated) => { if (active) { setChecking(false); onChangeRef.current(updated); } })
      .catch(() => { if (active) setError("词形检查失败，请重试"); })
      .finally(() => { if (active) setChecking(false); });
    return () => { active = false; };
  }, [item.id, item.item_type, item.inflection_checked, item.inflection_review]);

  const review = item.inflection_review;
  useEffect(() => { setBase(""); }, [review?.id]);

  async function submit(choice: { base_text?: string; keep_separate?: boolean; retry?: boolean }) {
    if (busy) return;
    const requestedId = item.id;
    setSubmitting(true);
    setError("");
    try {
      const updated = await request<Item>(`/items/${encodeURIComponent(requestedId)}/resolve-inflection`, {
        method: "POST", timeoutMs: 8_000,
        body: JSON.stringify({ decision_id: review?.id, ...choice }),
      });
      if (mountedRef.current && currentIdRef.current === requestedId) onChangeRef.current(updated);
    } catch (cause) {
      if (mountedRef.current) setError(cause instanceof Error ? cause.message : "词形确认失败，请重试");
    } finally {
      if (mountedRef.current) setSubmitting(false);
    }
  }

  if (!item.id || item.item_type !== "word") return null;
  const forms = [...new Set((item.inflection_forms || []).map((form) => form.text))];
  const contexts = (item.inflection_forms || []).filter((form, index, entries) => form.sentence
    && entries.findIndex((entry) => entry.text === form.text && entry.sentence === form.sentence) === index);
  if (!review && !forms.length && !busy && !error) return null;

  return <section aria-label="学习项词形" className="inflection-review-box">
    {busy && <p className="inflection-review-status" role="status">正在确认词形…</p>}
    {review && <>
      <p className="inflection-review-title">确认 {review.form} 的基础形式</p>
      <p className="inflection-review-desc">{review.candidates.length
        ? "词形关系尚不确定。请选择基础形式，确认后共用学习进度。"
        : "暂时无法确定词形。你可以重新检查，或确认保留为独立学习项。"}</p>
      {review.sentence && <p className="inflection-review-sentence" lang="en">{review.sentence}</p>}
      {review.candidates.length > 0 && <label className="inflection-review-field">
        基础形式
        <select className="inflection-review-select" value={base} onChange={(event) => setBase(event.target.value)} disabled={busy}>
          <option value="">请选择基础形式</option>
          {review.candidates.map((candidate) => <option key={candidate} value={candidate}>{candidate}</option>)}
        </select>
      </label>}
      <div className="inflection-review-actions">
        {review.candidates.length > 0 && <UiButton size="sm" disabled={busy || !base} onClick={() => void submit({ base_text: base })}>确认归并进度</UiButton>}
        <UiButton size="sm" variant="outline" disabled={busy} onClick={() => void submit({ keep_separate: true })}>保留独立学习项</UiButton>
        <UiButton size="sm" variant="outline" disabled={busy} onClick={() => void submit({ retry: true })}>重新检查词形</UiButton>
      </div>
    </>}
    {forms.length > 0 && <>
      <p className="inflection-review-forms">遇到的形式：{forms.join("、")}。与 {item.text} 共用学习进度。</p>
      {contexts.length > 0 && <details className="inflection-review-details">
        <summary>查看原句</summary>
        {contexts.map((form) => <p lang="en" key={`${form.text}-${form.sentence}`}>{form.sentence}</p>)}
      </details>}
    </>}
    {error && <div className="inflection-review-error" role="alert">
      <p>{error}</p>
      {!review && <UiButton size="sm" variant="outline" disabled={busy} onClick={() => void submit({ retry: true })}>重试词形检查</UiButton>}
    </div>}
  </section>;
}
