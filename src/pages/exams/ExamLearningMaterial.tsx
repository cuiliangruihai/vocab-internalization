import { useEffect, useRef, useState } from "react";
import { Check, Plus, RotateCcw } from "lucide-react";
import { UiButton } from "../../components/primitives";
import { WordCardModal, createWordCardPreview } from "../../components/WordCardModal";
import { senseToneFor } from "../../lib/senses";
import { request } from "../../api/client";
import type { ExamContentBlock, Item, LookupResult, View } from "../../types";
export type ExamLearningState = "known" | "learning" | "unfamiliar";
export type ExamLearningToken = { text: string; start: number; isWord: boolean };
export function normalizeExamLearningWord(value: string) {
  return value.toLowerCase().replace(/[’]/g, "'");
}
export const EXAM_MEANING_PLACEHOLDERS = new Set(["", "待补充释义", "正在补全释义…", "释义暂时不可用"]);
export function needsExamMeaning(item?: Pick<Item, "meaning_zh"> | null) {
  return EXAM_MEANING_PLACEHOLDERS.has((item?.meaning_zh || "").trim());
}
export function examLearningState(item?: Item): ExamLearningState {
  return item && (item.skills?.reading ?? 0) >= 8 ? "known" : item ? "learning" : "unfamiliar";
}
export function tokenizeExamLearningText(content: string): ExamLearningToken[] {
  const tokens: ExamLearningToken[] = [];
  const matcher = /[A-Za-z]+(?:['’-][A-Za-z]+)*/g;
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = matcher.exec(content))) {
    if (match.index > cursor) tokens.push({ text: content.slice(cursor, match.index), start: cursor, isWord: false });
    tokens.push({ text: match[0], start: match.index, isWord: true });
    cursor = match.index + match[0].length;
  }
  if (cursor < content.length) tokens.push({ text: content.slice(cursor), start: cursor, isWord: false });
  return tokens;
}
export function sentenceAroundExamWord(content: string, start: number) {
  const before = content.slice(0, start);
  const after = content.slice(start);
  const sentenceStart = Math.max(before.lastIndexOf("."), before.lastIndexOf("!"), before.lastIndexOf("?")) + 1;
  const endMatch = after.search(/[.!?](?:\s|$)/);
  const sentenceEnd = endMatch >= 0 ? start + endMatch + 1 : content.length;
  return content.slice(sentenceStart, sentenceEnd).trim() || content.slice(start, start + 120).trim();
}
export function previewExamLearningItem(word: string): Item {
  return createWordCardPreview({ text: word });
}
export function ExamLearningMaterial({ paperId, blocks, flash, onModalChange, setView }: { paperId: string; blocks: ExamContentBlock[]; flash: (message: string) => void; onModalChange: (open: boolean) => void; setView: (view: View) => void }) {
  const [items, setItems] = useState<Record<string, Item>>({});
  const [selected, setSelected] = useState<{ word: string; sentence: string; state: ExamLearningState } | null>(null);
  const [item, setItem] = useState<Item | null>(null);
  const [lookupLoading, setLookupLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const lookupRequestRef = useRef(0);

  useEffect(() => {
    onModalChange(Boolean(selected && item));
  }, [item, onModalChange, selected]);

  useEffect(() => {
    let active = true;
    const terms = [...new Set(blocks.flatMap((block) => tokenizeExamLearningText(block.content)
      .filter((token) => token.isWord).map((token) => normalizeExamLearningWord(token.text))))];
    const load = async () => {
      const matches: Item[] = [];
      for (let start = 0; start < terms.length; start += 500) {
        if (!active) return;
        const result = await request<{ items: Item[] }>("/items/matches", {
          method: "POST", body: JSON.stringify({ terms: terms.slice(start, start + 500) }),
        });
        matches.push(...result.items);
      }
      if (active) setItems(Object.fromEntries(matches.map((nextItem) => [normalizeExamLearningWord(nextItem.text), nextItem])));
    };
    void load().catch(() => undefined);
    return () => { active = false; };
  }, [paperId, blocks]);

  function updateItem(nextItem: Item) {
    setItem(nextItem);
    setItems((current) => ({ ...current, [normalizeExamLearningWord(nextItem.text)]: nextItem }));
    setSelected((current) => current ? { ...current, state: examLearningState(nextItem) } : current);
  }

  async function completeMeaning(sourceItem: Item, word: string, requestId = ++lookupRequestRef.current) {
    setLookupLoading(true);
    try {
      const result = await request<LookupResult>("/lookup", {
        method: "POST",
        timeoutMs: 60_000,
        body: JSON.stringify({ text: normalizeExamLearningWord(word), force_ai: true }),
      });
      if (requestId !== lookupRequestRef.current) return null;
      const lookup = result.lookup;
      if (!lookup || needsExamMeaning(lookup)) {
        updateItem({ ...sourceItem, meaning_zh: "释义暂时不可用" });
        flash("释义补全失败，请点击“重试补全释义”");
        return null;
      }

      const update = {
        meaning_zh: lookup.meaning_zh,
        phonetic: lookup.phonetic || sourceItem.phonetic,
        phonetic_parts: lookup.phonetic_parts || sourceItem.phonetic_parts,
        example_sentence: sourceItem.example_sentence || lookup.example_sentence,
        example_translation: sourceItem.example_translation || lookup.example_translation,
        item_type: lookup.item_type || sourceItem.item_type,
      };
      const nextItem = sourceItem.id
        ? await request<Item>(`/items/${sourceItem.id}`, { method: "PUT", body: JSON.stringify(update) })
        : { ...sourceItem, ...update };
      updateItem(nextItem);
      return nextItem;
    } catch (error) {
      if (requestId !== lookupRequestRef.current) return null;
      updateItem({ ...sourceItem, meaning_zh: "释义暂时不可用" });
      const message = error instanceof Error && error.message === "请求超时，请稍后重试"
        ? "请求超时，请点击“重试补全释义”"
        : "释义补全失败，请点击“重试补全释义”";
      flash(message);
      return null;
    } finally {
      if (requestId === lookupRequestRef.current) setLookupLoading(false);
    }
  }

  async function selectWord(token: ExamLearningToken, content: string) {
    if (!token.isWord) return;
    const requestId = ++lookupRequestRef.current;
    setLookupLoading(false);
    const existing = items[normalizeExamLearningWord(token.text)];
    const sentence = sentenceAroundExamWord(content, token.start);
    setSelected({ word: token.text, sentence, state: examLearningState(existing) });
    const startingItem = existing || previewExamLearningItem(token.text);
    setItem(startingItem);
    if (needsExamMeaning(startingItem)) void completeMeaning(startingItem, token.text, requestId);
  }

  async function addToLearning() {
    if (!selected || !item || item.id || lookupLoading || saving) return;
    if (needsExamMeaning(item)) {
      flash("释义还未补全，请先重试补全");
      return;
    }
    setSaving(true);
    try {
      const created = await request<Item>("/items", {
        method: "POST",
        body: JSON.stringify({
          text: normalizeExamLearningWord(selected.word),
          item_type: item.item_type === "phrase" ? "phrase" : "word",
          meaning_zh: item.meaning_zh || "待补充释义",
          phonetic: item.phonetic,
          phonetic_parts: item.phonetic_parts,
          example_sentence: selected.sentence,
          example_source_type: "exam",
          example_source_id: paperId,
          priority: "core",
          note: "由试卷学习模式添加",
        }),
      });
      updateItem(created);
      flash("已加入学习，阅读识别分会在练习中提升");
    } catch (error) {
      flash(error instanceof Error ? error.message : "加入学习失败");
    } finally {
      setSaving(false);
    }
  }

  async function markKnown() {
    if (!selected || !item || lookupLoading || saving) return;
    if (needsExamMeaning(item)) {
      flash("释义还未补全，请先重试补全");
      return;
    }
    setSaving(true);
    try {
      let nextItem = item;
      if (!nextItem.id) {
        nextItem = await request<Item>("/items", {
          method: "POST",
          body: JSON.stringify({
            text: normalizeExamLearningWord(selected.word),
            item_type: item.item_type === "phrase" ? "phrase" : "word",
            meaning_zh: item.meaning_zh || "待补充释义",
            phonetic: item.phonetic,
            phonetic_parts: item.phonetic_parts,
            example_sentence: selected.sentence,
            example_source_type: "exam",
            example_source_id: paperId,
            priority: "core",
            note: "由试卷学习模式添加",
          }),
        });
      }
      const updated = await request<Item>(`/items/${nextItem.id}/skills/reading/boost`, { method: "POST" });
      updateItem(updated);
      flash("已标记为认识，阅读分已更新");
    } catch (error) {
      flash(error instanceof Error ? error.message : "标记失败");
    } finally {
      setSaving(false);
    }
  }

  const textBlocks = blocks.filter((block) => block.block_type === "instruction" || block.block_type === "passage" || block.block_type === "reading_passage" || block.block_type === "option_group");
  const imageBlocks = blocks.filter((block) => block.block_type === "image" && block.image_url);
  return (
    <article className="border border-ui-black bg-white p-5 shadow-soft-sm" aria-label="学习模式材料">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ui-black/10 pb-4">
        <div>
          <p className="font-black">学习模式</p>
          <p className="mt-1 text-xs font-bold text-ui-black/55">点击英文单词查看资料，可加入学习或提升阅读识别。</p>
        </div>
        <span className="border border-ui-black bg-ui-secondary px-2 py-1 text-xs font-black">可点击单词</span>
      </div>
      <div className="reader-legend mt-4" aria-label="学习模式颜色图例">
        <span className="known">已认识</span>
        <span className="learning">学习中</span>
        <span className="unfamiliar">可能陌生</span>
      </div>
      <div className="exam-learning-copy mt-5">
        {textBlocks.map((block) => (
          <div key={block.id} className="mb-6 whitespace-pre-wrap">
            {tokenizeExamLearningText(block.content).map((token, index) => {
              if (!token.isWord) return <span key={`${block.id}-${index}`}>{token.text}</span>;
              const existing = items[normalizeExamLearningWord(token.text)];
              return <button key={`${block.id}-${index}`} type="button" className={`reader-token ${examLearningState(existing)}`} title={`点击学习单词：${token.text}`} aria-label={`学习单词 ${token.text}`} onClick={() => { void selectWord(token, block.content); }}>{token.text}</button>;
            })}
          </div>
        ))}
      </div>
      {imageBlocks.map((block) => <img key={block.id} src={block.image_url!} alt={block.title || "试卷图片"} className="mt-5 max-h-[360px] max-w-full object-contain" />)}
      {selected && item && <WordCardModal
        item={item}
        setView={setView}
        onClose={() => setSelected(null)}
        onItemChange={updateItem}
        onPlayVideoContext={(videoContext) => setView({ name: "videos", clipId: videoContext.video_id, startAt: videoContext.start_seconds })}
        context={{ sentence: selected.sentence, targetText: selected.word, state: selected.state, sourceType: "exam", sourceId: paperId, senseTone: senseToneFor(item.meaning_zh) }}
        footer={<div className="grid grid-cols-2 gap-3">
          {needsExamMeaning(item) ? <>
            <UiButton className="col-span-2" disabled={lookupLoading || saving} onClick={() => { void completeMeaning(item, selected.word); }}><RotateCcw size={17} />{lookupLoading ? "释义补全中" : "重试补全释义"}</UiButton>
            <UiButton className="col-span-2" variant="outline" onClick={() => setSelected(null)}>继续阅读</UiButton>
          </> : item.id ? <UiButton className="col-span-2" variant="outline" onClick={() => setSelected(null)}>已纳入学习，继续阅读</UiButton> : <>
            <UiButton variant="outline" disabled={lookupLoading || saving} onClick={markKnown}><Check size={17} />我认识</UiButton>
            <UiButton disabled={lookupLoading || saving} onClick={addToLearning}><Plus size={17} />{lookupLoading ? "释义补全中" : "加入学习"}</UiButton>
            <UiButton className="col-span-2" variant="outline" onClick={() => setSelected(null)}>继续学习</UiButton>
          </>}
        </div>}
      />}
    </article>
  );
}
