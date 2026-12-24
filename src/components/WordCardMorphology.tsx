import { useEffect, useState } from "react";
import { request } from "../api/client";
import { subscribeDataMutation } from "../lib/dataEvents";
import { subscribeSyncSession } from "../lib/syncSession";

type MorphologyPart = { text: string; role: "root" | "base" | "prefix" | "suffix"; gloss: string };
export type MorphologyRelatedWord = { word: string; meaning: string; item_id: string | null; irregular?: boolean };
type MorphologyGroup = { key: "derivation" | "inflection" | "compound"; label: string; items: MorphologyRelatedWord[] };
type MorphologyLookup = {
  word: string;
  analysis: null | { root_only: boolean; parts: MorphologyPart[]; irregular: boolean; meaning: string };
  groups: MorphologyGroup[];
};

const roleLabels: Record<MorphologyPart["role"], string> = {
  root: "词根",
  base: "词基",
  prefix: "前缀",
  suffix: "后缀",
};

const MAX_MORPHOLOGY_CACHE = 200;
const morphologyCache = new Map<string, MorphologyLookup>();
const morphologyInFlight = new Map<string, Promise<MorphologyLookup>>();
let morphologyGeneration = 0;

function invalidateMorphologyCache() {
  morphologyGeneration += 1;
  morphologyCache.clear();
  morphologyInFlight.clear();
}

subscribeDataMutation(invalidateMorphologyCache);
subscribeSyncSession(invalidateMorphologyCache);

function fetchMorphology(word: string): Promise<MorphologyLookup> {
  const key = word.trim().toLowerCase();
  const cached = morphologyCache.get(key);
  if (cached) return Promise.resolve(cached);
  const existing = morphologyInFlight.get(key);
  if (existing) return existing;
  const generation = morphologyGeneration;
  const pending = request<MorphologyLookup>(`/morphology?text=${encodeURIComponent(word)}`)
    .then((result) => {
      if (generation === morphologyGeneration) {
        if (morphologyCache.size >= MAX_MORPHOLOGY_CACHE) {
          const oldest = morphologyCache.keys().next().value;
          if (oldest !== undefined) morphologyCache.delete(oldest);
        }
        morphologyCache.set(key, result);
      }
      return result;
    })
    .finally(() => {
      if (morphologyInFlight.get(key) === pending) morphologyInFlight.delete(key);
    });
  morphologyInFlight.set(key, pending);
  return pending;
}

export function WordCardMorphology({
  word,
  itemType,
  onOpenLearnedItem,
  onOpenPreviewItem,
  onRootOnlyChange,
}: {
  word: string;
  itemType: string;
  onOpenLearnedItem: (itemId: string) => Promise<void>;
  onOpenPreviewItem: (related: MorphologyRelatedWord) => void;
  onRootOnlyChange: (word: string, rootOnly: boolean) => void;
}) {
  const [lookup, setLookup] = useState<MorphologyLookup | null>(null);
  const [activeGroup, setActiveGroup] = useState("");
  const [preview, setPreview] = useState<MorphologyRelatedWord | null>(null);
  const [openError, setOpenError] = useState("");

  useEffect(() => {
    let cancelled = false;
    setLookup(null);
    setPreview(null);
    setOpenError("");
    onRootOnlyChange(word, false);
    if (itemType !== "word") return () => { cancelled = true; };

    fetchMorphology(word)
      .then((result) => {
        if (cancelled) return;
        setLookup(result);
        setActiveGroup(result.groups[0]?.key || "");
        onRootOnlyChange(word, Boolean(result.analysis?.root_only));
      })
      .catch(() => {
        if (!cancelled) {
          setLookup(null);
          onRootOnlyChange(word, false);
        }
      });
    return () => { cancelled = true; };
  }, [word, itemType, onRootOnlyChange]);

  if (!lookup?.analysis || (lookup.analysis.root_only && lookup.groups.length === 0)) return null;

  const currentGroup = lookup.groups.find((group) => group.key === activeGroup) || lookup.groups[0];
  const handleRelatedWord = async (related: MorphologyRelatedWord) => {
    setOpenError("");
    if (!related.item_id) {
      setPreview(related);
      return;
    }
    try {
      await onOpenLearnedItem(related.item_id);
      setPreview(null);
    } catch {
      setOpenError("暂时无法打开这个学习项，请稍后再试。");
    }
  };

  return <section className="wordcard-morphology" aria-label="构词参考">
    {!lookup.analysis.root_only && <>
      <div className="wordcard-morphology-heading">
        <h3>构词关系</h3><span>仅作参考</span>
      </div>
      <div className="wordcard-morphology-formula" aria-label={`${lookup.word} 的构词分析`}>
        {lookup.analysis.irregular && <span className="wordcard-morphology-irregular">不规则形式</span>}
        {lookup.analysis.parts.map((part, index) => <span className="wordcard-morphology-part-wrap" key={`${part.role}-${part.text}-${index}`}>
          {index > 0 && <span className="wordcard-morphology-operator" aria-hidden="true">+</span>}
          <span className="wordcard-morphology-part">
            <strong>{part.role === "prefix" ? `${part.text}-` : part.role === "suffix" ? `-${part.text}` : part.text}</strong>
            <small>{roleLabels[part.role]}{part.gloss ? ` · ${part.gloss}` : ""}</small>
          </span>
        </span>)}
        <span className="wordcard-morphology-operator" aria-hidden="true">→</span>
        <strong className="wordcard-morphology-result">{lookup.word}</strong>
      </div>
    </>}

    {lookup.groups.length > 0 && <div className="wordcard-morphology-related">
      <div className="wordcard-morphology-heading">
        <h3>关联词</h3><span>仅作参考</span>
      </div>
      <div className="wordcard-morphology-tabs" role="tablist" aria-label="关联词类别">
        {lookup.groups.map((group) => <button
          key={group.key}
          id={`morphology-tab-${group.key}`}
          type="button"
          role="tab"
          aria-selected={currentGroup?.key === group.key}
          aria-controls="morphology-related-panel"
          onClick={() => { setActiveGroup(group.key); setPreview(null); setOpenError(""); }}
        >{group.label} <span>{group.items.length}</span></button>)}
      </div>
      {currentGroup && <div id="morphology-related-panel" role="tabpanel" aria-labelledby={`morphology-tab-${currentGroup.key}`} className="wordcard-morphology-list">
        {currentGroup.items.map((related) => <button
          key={related.word}
          type="button"
          data-morphology-word={related.word}
          aria-label={`${related.word}${related.meaning ? `，${related.meaning}` : ""}${related.item_id ? "，已有学习项" : "，只读预览"}`}
          onClick={() => void handleRelatedWord(related)}
        >
          <strong>{related.word}</strong>
          {related.irregular && <small className="wordcard-morphology-irregular-mark">不规则</small>}
          {related.meaning && <span>{related.meaning}</span>}
        </button>)}
      </div>}
    </div>}

    {openError && <p className="wordcard-morphology-error" role="alert">{openError}</p>}
    {preview && <aside className="wordcard-morphology-preview" aria-label={`${preview.word} 只读预览`}>
      <button
        type="button"
        className="wordcard-morphology-preview-open"
        aria-label={`打开 ${preview.word} 的只读单词卡`}
        onClick={() => onOpenPreviewItem(preview)}
      >
        <small>只读预览 · 点击打开完整单词卡，不创建学习项或进度</small>
        <strong>{preview.word}</strong>
        {preview.irregular && <span>不规则屈折形式</span>}
        <span>{preview.meaning || "释义待补充"}</span>
      </button>
      <button type="button" className="wordcard-morphology-preview-close" aria-label="关闭关联词预览" onClick={() => setPreview(null)}>关闭</button>
    </aside>}
  </section>;
}
