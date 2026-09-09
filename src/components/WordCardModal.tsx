import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { BookOpenCheck, ExternalLink, RotateCcw, Sparkles, Volume2, X } from "lucide-react";
import { request } from "../api/client";
import { skillLabels, statusLabels } from "../constants";
import { playAudioUrl, speakText } from "../lib/audio";
import { normalizeSense, senseToneFor, splitDictionaryMeanings, type SenseTone } from "../lib/senses";
import type { Item, ListeningAudio, PronunciationAudio, PronunciationLookup, SkillName } from "../types";
import { NeoBadge, NeoButton } from "./neo";
import { ScoreBar } from "./ui";

export type WordCardContextState = "known" | "learning" | "unfamiliar" | "unknown" | "ignored";
export type WordCardContext = { meaning?: string; sentence?: string; translation?: string; targetText?: string; state?: WordCardContextState; senseTone?: SenseTone };

export type WordCardPreviewData = {
  text: string;
  item_type?: string;
  meaning_zh?: string;
  phonetic?: string;
  phonetic_parts?: Item["phonetic_parts"];
  example_sentence?: string;
  example_translation?: string;
  priority?: string;
  note?: string;
};

export function createWordCardPreview(data: WordCardPreviewData): Item {
  return {
    id: "",
    text: data.text,
    item_type: data.item_type || "word",
    meaning_zh: data.meaning_zh || "待补充释义",
    phonetic: data.phonetic,
    phonetic_parts: data.phonetic_parts,
    example_sentence: data.example_sentence,
    example_translation: data.example_translation,
    priority: data.priority || "core",
    status: "new",
    note: data.note,
    skills: {},
  };
}

const normalizeSentence = (value?: string | null) =>
  (value || "").trim().toLocaleLowerCase();

function highlightContextWord(sentence: string, context?: WordCardContext): ReactNode {
  const target = context?.targetText?.trim();
  const tone = context?.senseTone || senseToneFor(context?.meaning);
  if (!target || !tone) return sentence;
  const start = sentence.toLocaleLowerCase().indexOf(target.toLocaleLowerCase());
  if (start < 0) return sentence;
  const end = start + target.length;
  return <>{sentence.slice(0, start)}<mark className={`wordcard-context-token sense-${tone}`}>{sentence.slice(start, end)}</mark>{sentence.slice(end)}</>;
}

export function WordCardModal({
  item,
  onClose,
  onItemChange,
  context,
  footer,
  closeLabel = "关闭单词卡",
  autoPlayAudio = false,
  onOpenDetails,
}: {
  item: Item;
  onClose: () => void;
  onItemChange?: (item: Item) => void;
  context?: WordCardContext;
  footer?: ReactNode;
  closeLabel?: string;
  autoPlayAudio?: boolean;
  onOpenDetails?: () => void;
}) {
  const [displayItem, setDisplayItem] = useState(item);
  const [audio, setAudio] = useState<ListeningAudio | null>(null);
  const [audioLoading, setAudioLoading] = useState(false);
  const [audioError, setAudioError] = useState("");
  const [pronunciation, setPronunciation] = useState<PronunciationLookup | null>(null);
  const [pronunciationLoading, setPronunciationLoading] = useState(false);
  const [pronunciationError, setPronunciationError] = useState("");
  const [pronunciationNotice, setPronunciationNotice] = useState("");
  const [pronunciationPlaying, setPronunciationPlaying] = useState<string | null>(null);
  const [boosting, setBoosting] = useState<SkillName | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  const manageable = Boolean(displayItem.id);
  const contextMeaning = context?.meaning?.trim();
  const contextTone = context?.senseTone || senseToneFor(contextMeaning);
  const dictionaryMeanings = Array.from(new Set([
    ...splitDictionaryMeanings(displayItem.meaning_zh),
    ...(displayItem.senses || []).map((sense) => sense.meaning_zh.trim()),
  ].filter(Boolean)));
  const visibleMeaning = contextMeaning || displayItem.meaning_zh || "待补充释义";
  const primarySentence = displayItem.example_sentence;
  const primaryTranslation = displayItem.example_translation;
  const primaryKey = normalizeSentence(primarySentence);
  const savedExamples = (displayItem.examples || []).filter((example, index, examples) => {
    const key = normalizeSentence(example.sentence);
    return Boolean(key)
      && key !== primaryKey
      && examples.findIndex((candidate) => normalizeSentence(candidate.sentence) === key) === index;
  });
  const savedExampleKeys = new Set(
    savedExamples.map((example) => normalizeSentence(example.sentence)),
  );
  const hasAdditionalContext = Boolean(
    context?.sentence
      && normalizeSentence(context.sentence) !== primaryKey
      && !savedExampleKeys.has(normalizeSentence(context.sentence)),
  );

  useEffect(() => {
    setDisplayItem(item);
    setAudio(null);
    setAudioError("");
    setPronunciation(null);
    setPronunciationError("");
    setPronunciationNotice("");
    setPronunciationPlaying(null);
  }, [item]);

  useEffect(() => {
    let cancelled = false;
    request<PronunciationLookup>(`/pronunciation/saved?text=${encodeURIComponent(displayItem.text)}`)
      .then((next) => {
        if (!cancelled && next.phonetics.length) {
          setPronunciation(next);
        }
      })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [displayItem.text]);

  useEffect(() => {
    if (manageable) return;
    let cancelled = false;
    request<ListeningAudio>(`/wordbook/audio?text=${encodeURIComponent(displayItem.text)}`)
      .then((next) => { if (!cancelled) setAudio(next); })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [displayItem.text, manageable]);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    const previousActiveElement = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialogRef.current?.focus();
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onCloseRef.current();
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      window.speechSynthesis?.cancel();
      previousActiveElement?.focus();
    };
  }, []);

  useEffect(() => {
    if (!autoPlayAudio || !manageable) return;
    let cancelled = false;
    setAudioLoading(true);
    setAudioError("");
    request<ListeningAudio>(`/items/${displayItem.id}/audio/listening`, { method: "POST" })
      .then((next) => {
        if (cancelled) return;
        setAudio(next);
        return playAudioUrl(next.audio_url).catch(() => {
          if (!cancelled) setAudioError("音频播放失败，请点击“播放”重试");
        });
      })
      .catch((error) => {
        if (!cancelled) setAudioError(error instanceof Error ? error.message : "音频生成失败");
      })
      .finally(() => {
        if (!cancelled) setAudioLoading(false);
      });
    return () => { cancelled = true; };
  }, [autoPlayAudio, displayItem.id, manageable]);

  async function loadAudio(force = false) {
    if (!manageable) return;
    setAudioLoading(true);
    setAudioError("");
    try {
      const next = await request<ListeningAudio>(`/items/${displayItem.id}/audio/listening${force ? "?force=true" : ""}`, { method: "POST" });
      setAudio(next);
      await playAudioUrl(next.audio_url);
    } catch (error) {
      setAudioError(error instanceof Error ? error.message : "音频生成或播放失败");
    } finally {
      setAudioLoading(false);
    }
  }

  async function playPronunciation(entry: PronunciationAudio) {
    setPronunciationPlaying(entry.audio_url);
    setPronunciationError("");
    try {
      await playAudioUrl(entry.audio_url);
    } catch (error) {
      setPronunciationError(error instanceof Error ? error.message : "真人发音播放失败，请重试");
    } finally {
      setPronunciationPlaying(null);
    }
  }

  async function playPronunciationFallback() {
    setAudioError("");
    if (manageable || audio) {
      setAudioLoading(true);
      try {
        const next = audio || await request<ListeningAudio>(`/items/${displayItem.id}/audio/listening`);
        setAudio(next);
        await playAudioUrl(next.audio_url);
        setPronunciationNotice("真人发音源暂不可用，已播放本地 AI 音频");
        return;
      } catch {
        // If the remote TTS asset cannot play, use the browser's local voice below.
      } finally {
        setAudioLoading(false);
      }
    }
    await speakText(displayItem.text);
    setPronunciationNotice("真人发音源暂不可用，已使用浏览器系统发音");
  }

  async function loadPronunciation() {
    if (pronunciationLoading) return;
    if (pronunciation?.phonetics.length) {
      await playPronunciation(pronunciation.phonetics[0]);
      return;
    }
    setPronunciationLoading(true);
    setPronunciationError("");
    setPronunciationNotice("");
    try {
      const next = await request<PronunciationLookup>(`/pronunciation?text=${encodeURIComponent(displayItem.text)}`, { timeoutMs: 20_000 });
      setPronunciation(next);
      if (!next.phonetics.length) {
        await playPronunciationFallback();
      } else {
        await playPronunciation(next.phonetics[0]);
      }
    } catch (error) {
      try {
        await playPronunciationFallback();
      } catch (fallbackError) {
        setPronunciationError(fallbackError instanceof Error ? fallbackError.message : (error instanceof Error ? error.message : "真人发音查询失败，请重试"));
      }
    } finally {
      setPronunciationLoading(false);
    }
  }

  async function boost(skill: SkillName) {
    if (!manageable) return;
    setBoosting(skill);
    try {
      const next = await request<Item>(`/items/${displayItem.id}/skills/${skill}/boost`, { method: "POST", body: JSON.stringify({ target_score: 60 }) });
      setDisplayItem(next);
      onItemChange?.(next);
    } finally { setBoosting(null); }
  }

  const defaultFooter = onOpenDetails ? <div className="grid grid-cols-2 gap-3">
    <NeoButton variant="outline" onClick={onOpenDetails}>查看详情</NeoButton>
    <NeoButton onClick={onClose}>关闭单词卡</NeoButton>
  </div> : <NeoButton className="w-full" onClick={onClose}>{closeLabel}</NeoButton>;

  return createPortal(<div className="fixed inset-0 z-[100] flex items-center justify-center bg-neo-black/60 p-4" onClick={onClose}>
    <div ref={dialogRef} role="dialog" aria-modal="true" aria-label={`${displayItem.text}单词卡`} tabIndex={-1} className="relative max-h-[calc(100vh-48px)] w-full max-w-md overflow-y-auto border-4 border-neo-black bg-white p-6 shadow-neo-lg" onClick={(event) => event.stopPropagation()}>
      <button type="button" aria-label="关闭单词卡" className="absolute right-3 top-3 flex h-10 w-10 items-center justify-center border-4 border-neo-black bg-white shadow-neo-sm" onClick={onClose}><X size={20}/></button>
      <div className="mb-3 flex flex-wrap gap-2">
        <NeoBadge color="secondary">{displayItem.item_type === "word" ? "单词" : displayItem.item_type === "phrase" ? "短语" : displayItem.item_type === "collocation" ? "搭配" : "句型"}</NeoBadge>
        <NeoBadge>{manageable ? (statusLabels[displayItem.status] ?? displayItem.status) : "未纳入学习"}</NeoBadge>
      </div>
      <div className="mb-4 flex flex-wrap items-center gap-3 pr-8">
        <h2 className="text-3xl font-black">{displayItem.text}</h2>
        <div className="flex flex-wrap gap-2">
          {manageable && <>
            {(manageable || audio) && <NeoButton size="sm" variant="outline" disabled={audioLoading} onClick={() => audio ? playAudioUrl(audio.audio_url).catch(() => setAudioError("音频播放失败，请重试")) : loadAudio()}><Volume2 size={18}/>{audioLoading ? "加载中" : audio ? "播放 AI 音频" : "生成 AI 音频"}</NeoButton>}
            {manageable && <NeoButton size="sm" variant="outline" disabled={audioLoading} onClick={() => loadAudio(true)}><RotateCcw size={18}/>重新生成</NeoButton>}
          </>}
          <NeoButton size="sm" variant="secondary" disabled={pronunciationLoading} onClick={() => { void loadPronunciation(); }}><Volume2 size={18}/>{pronunciationLoading ? "获取真人音频" : pronunciation?.phonetics.length ? "播放真人音频" : "获取并保存真人音频"}</NeoButton>
        </div>
      </div>
      {audioError && <p className="mb-3 text-sm font-bold text-rose-700" role="alert">{audioError}</p>}
      {pronunciationError && <p className="mb-3 text-sm font-bold text-rose-700" role="alert">{pronunciationError}</p>}
      {pronunciationNotice && <p className="mb-3 text-sm font-bold text-neo-teal" role="status">{pronunciationNotice}</p>}
      {pronunciation?.phonetics.length ? <section className="mb-4 border-l-4 border-neo-accent bg-neo-secondary/40 p-4">
        <div className="mb-2 flex items-center justify-between gap-3">
          <p className="font-black text-neo-accent">{pronunciation.provider === "lingua_libre" ? "Lingua Libre / Wikimedia 真人发音" : "Free Dictionary 真人发音"}</p>
          <span className="text-xs font-bold text-neo-black/60">{pronunciation.saved ? "已保存 · 点击可直接播放" : "已自动播放第一条"}</span>
        </div>
        <div className="space-y-2">
          {pronunciation.phonetics.map((entry) => <div key={entry.audio_url} className="flex flex-wrap items-center gap-2 border-2 border-neo-black/15 bg-white p-2">
            <NeoButton size="sm" variant="outline" onClick={() => { void playPronunciation(entry); }} disabled={pronunciationPlaying !== null}>
              <Volume2 size={15}/>{pronunciationPlaying === entry.audio_url ? "播放中" : "播放"}
            </NeoButton>
            <span className="font-black">{entry.accent}</span>
            {entry.speaker && <span className="text-xs font-bold text-neo-black/60">录音者：{entry.speaker}</span>}
            {entry.phonetic && <span className="font-bold text-neo-black/70">{entry.phonetic}</span>}
            {entry.license_name && <span className="text-xs font-bold text-neo-black/60">{entry.license_name}</span>}
            {entry.source_url && <a href={entry.source_url} target="_blank" rel="noreferrer" className="ml-auto inline-flex items-center gap-1 text-xs font-black text-neo-accent"><ExternalLink size={13}/>来源</a>}
          </div>)}
        </div>
        <p className="mt-2 text-xs font-bold text-neo-black/60">
          {pronunciation.provider === "lingua_libre"
            ? "音频来自 Wikimedia Commons 上的 Lingua Libre 录音；每条录音的授权信息以来源页面为准。"
            : "音频由 Free Dictionary API 提供；每条音频的授权信息以来源页面为准。"}
        </p>
      </section> : null}
      {displayItem.phonetic_parts?.length ? <div className="wordcard-syllables mb-3">
        <div className="syllable-text">{displayItem.phonetic_parts.map((part, index) => <span key={index}>{index > 0 && <span className="syllable-dot"> · </span>}{part.syllable}</span>)}</div>
        <div className="syllable-phonetic">{displayItem.phonetic_parts.map((part, index) => <span key={index}>{part.phonetic}</span>)}</div>
      </div> : displayItem.phonetic ? <p className="mb-3 text-lg font-bold text-neo-black/70">{displayItem.phonetic}</p> : null}
      {contextMeaning ? <div className={`wordcard-sense-focus sense-${contextTone || "teal"}`}>
        <span>本句义项</span>
        <strong>{contextMeaning}</strong>
      </div> : null}
      <div className="wordcard-dictionary-block">
        <span>词卡总释义</span>
        <div className="wordcard-dictionary-meanings">
          {(dictionaryMeanings.length ? dictionaryMeanings : [visibleMeaning]).map((meaning) => {
            const active = Boolean(contextMeaning && normalizeSense(meaning) === normalizeSense(contextMeaning));
            return <span key={meaning} className={active && contextTone ? `sense-${contextTone}` : ""}>{meaning}</span>;
          })}
        </div>
      </div>
      {primarySentence && <div className="mb-4 border-4 border-neo-black bg-neo-cream p-4 shadow-neo-sm">
        <p className="mb-1 text-sm font-black text-neo-black/55">词卡例句</p>
        <p className="font-bold">{highlightContextWord(primarySentence, context)}</p>
        {primaryTranslation && <p className="mt-1 font-bold text-neo-black/65">{primaryTranslation}</p>}
      </div>}
      {savedExamples.length > 0 && <section className="mb-4 border-l-4 border-neo-teal bg-neo-mint/50 p-4">
        <p className="mb-2 text-sm font-black text-neo-teal">语境例句 · {savedExamples.length}</p>
        <div className="divide-y-2 divide-neo-black/10">
          {savedExamples.map((example) => <div key={example.id} className="py-3 first:pt-0 last:pb-0">
            <p className="font-bold">{example.sentence}</p>
            {example.translation && <p className="mt-1 font-bold text-neo-black/65">{example.translation}</p>}
          </div>)}
        </div>
      </section>}
      {hasAdditionalContext && <div className="mb-4 border-l-4 border-neo-teal bg-neo-mint/50 p-4">
        <p className="mb-1 text-sm font-black text-neo-teal">当前文章语境</p>
        {context?.meaning && context.meaning !== visibleMeaning && <p className="mb-2 font-black">{context.meaning}</p>}
        <p className="font-bold">{context?.sentence && highlightContextWord(context.sentence, context)}</p>
        {context?.translation && <p className="mt-1 font-bold text-neo-black/65">{context.translation}</p>}
      </div>}
      {manageable && displayItem.skills && Object.keys(displayItem.skills).length > 0 && <div className="mb-4 flex flex-col gap-2 border-t-4 border-neo-black/10 pt-4">
        {(["reading", "listening", "spelling", "speaking", "usage"] as SkillName[]).map((skill) => <div key={skill} className="flex items-end gap-3">
          <div className="min-w-0 flex-1"><ScoreBar label={skillLabels[skill]} score={displayItem.skills?.[skill] ?? 0}/></div>
          {(displayItem.skills?.[skill] ?? 0) < 60 && <NeoButton size="sm" variant="outline" className="shrink-0 whitespace-nowrap" disabled={boosting !== null} onClick={() => boost(skill)}><Sparkles size={15}/>{boosting === skill ? "处理中" : "到 60"}</NeoButton>}
        </div>)}
      </div>}
      {displayItem.note && <p className="mb-3 font-bold text-neo-black/80">{displayItem.note}</p>}
      {displayItem.word_book && <div className="mb-4 flex items-center gap-2 font-bold text-neo-black/70"><BookOpenCheck size={16}/><span>{displayItem.word_book.name}</span></div>}
      {footer ?? defaultFooter}
    </div>
  </div>, document.body);
}
