import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { motion } from "framer-motion";
import { useWordCardOriginMotion } from "../motion/useWordCardOriginMotion";
import "./word-card-continuity.css";
import { useMotionPreference } from "../motion/useMotionPreference";
import { createPortal, flushSync } from "react-dom";
import { BookOpenCheck, ChevronDown, Play, X } from "lucide-react";
import { request } from "../api/client";
import { skillLabels } from "../constants";
import { playAudioUrl } from "../lib/audio";
import { normalizeSense, senseToneFor, splitDictionaryMeanings, type SenseTone } from "../lib/senses";
import type { ExampleSource, ExampleSourceType, Item, PronunciationAudio, PronunciationLookup, SkillName, VideoContext, View } from "../types";
import type { ScoreChange } from "./editorial/EditorialProgress";
import { UiButton } from "./primitives";
import { motionCssVariables, motionTokens } from "../motion/tokens";
import { motionPresets, motionSeconds, type WordCardMotionPhase } from "../motion/presets";
import { ScoreBar } from "./ui";
import { PronunciationWordButton } from "./PronunciationWord";
import { InflectionReview } from "./InflectionReview";
import { WordCardMorphology, type MorphologyRelatedWord } from "./WordCardMorphology";

export type WordCardContextState = "known" | "learning" | "unfamiliar" | "unknown" | "ignored";
export type WordCardContext = { meaning?: string; sentence?: string; translation?: string; targetText?: string; state?: WordCardContextState; sourceType?: ExampleSourceType; sourceId?: string; senseTone?: SenseTone };

export type WordCardPreviewData = {
  text: string;
  item_type?: string;
  meaning_zh?: string;
  phonetic?: string;
  phonetic_parts?: Item["phonetic_parts"];
  example_sentence?: string;
  example_translation?: string;
  example_source_type?: ExampleSourceType;
  example_source_id?: string;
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
    example_source_type: data.example_source_type || "ai",
    example_source_id: data.example_source_id,
    priority: data.priority || "core",
    status: "new",
    primary_skill: "reading",
    practice_skills: ["reading"],
    note: data.note,
    skills: {},
  };
}

const normalizeSentence = (value?: string | null) =>
  (value || "").trim().toLocaleLowerCase();

function highlightContextWord(sentence: string, word: string, context?: WordCardContext): ReactNode {
  const target = context?.targetText?.trim() || word.trim();
  const tone = context?.senseTone || senseToneFor(context?.meaning);
  if (!target) return sentence;
  const escapedTarget = target.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const matcher = new RegExp(`(?<![\\p{L}\\p{N}])${escapedTarget}(?![\\p{L}\\p{N}])`, "giu");
  const parts: ReactNode[] = [];
  let cursor = 0;
  for (const match of sentence.matchAll(matcher)) {
    const start = match.index;
    parts.push(sentence.slice(cursor, start));
    parts.push(<mark key={start} className={`wordcard-example-target${tone ? ` wordcard-context-token sense-${tone}` : ""}`}>{match[0]}</mark>);
    cursor = start + match[0].length;
  }
  if (!parts.length) return sentence;
  parts.push(sentence.slice(cursor));
  return <>{parts}</>;
}

export function WordCardModal({
  item,
  setView,
  onClose,
  onItemChange,
  context,
  footer,
  closeLabel = "关闭单词卡",
  autoPlayAudio = false,
  originElement,
  originMeaningElement,
  scoreChanges,
  onOpenDetails,
  onPlayVideoContext,
  learningSkill,
  onMotionPhaseChange,
  restoreFocus = true,
  closeRequestRef,
  pronunciationRequestRef,
  pronunciationGamepadKey,
}: {
  item: Item;
  setView?: (view: View) => void;
  onClose: () => void;
  onItemChange?: (item: Item) => void;
  context?: WordCardContext;
  footer?: ReactNode;
  closeLabel?: string;
  autoPlayAudio?: boolean;
  originElement?: HTMLElement | null;
  originMeaningElement?: HTMLElement | null;
  scoreChanges?: Array<ScoreChange & { skill: SkillName }>;
  onOpenDetails?: () => void;
  onPlayVideoContext?: (videoContext: VideoContext) => void;
  learningSkill?: SkillName;
  onMotionPhaseChange?: (phase: WordCardMotionPhase) => void;
  restoreFocus?: boolean;
  closeRequestRef?: RefObject<(() => void) | null>;
  pronunciationRequestRef?: RefObject<(() => void) | null>;
  pronunciationGamepadKey?: string;
}) {
  const reduce = useMotionPreference();
  const [motionPhase, setMotionPhase] = useState<WordCardMotionPhase>(reduce ? "open" : "opening");
  const [closing, setClosing] = useState(false);
  const closingRef = useRef(false);
  const pronunciationControllerRef = useRef<AbortController | null>(null);
  function requestClose() {
    if (closingRef.current) return;
    pronunciationControllerRef.current?.abort();
    closingRef.current = true;
    setClosing(true);
  }
  useLayoutEffect(() => {
    if (!closeRequestRef) return;
    closeRequestRef.current = requestClose;
    return () => { if (closeRequestRef.current === requestClose) closeRequestRef.current = null; };
  }, [closeRequestRef]);
  const [displayItem, setDisplayItem] = useState(item);
  const [relatedItemStack, setRelatedItemStack] = useState<Item[]>([]);
  const [rootOnlyWord, setRootOnlyWord] = useState<string | null>(null);
  const [audioLoading, setAudioLoading] = useState(false);
  const [audioPlaying, setAudioPlaying] = useState(false);
  const [audioError, setAudioError] = useState("");
  const [audioAttribution, setAudioAttribution] = useState<PronunciationAudio | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  const manageable = Boolean(displayItem.id);
  const activeContext = relatedItemStack.length > 0 ? undefined : context;
  const contextMeaning = activeContext?.meaning?.trim();
  const contextTone = activeContext?.senseTone || senseToneFor(contextMeaning);
  const dictionaryMeanings = Array.from(new Set([
    ...splitDictionaryMeanings(displayItem.meaning_zh),
    ...(displayItem.senses || []).map((sense) => sense.meaning_zh.trim()),
  ].filter(Boolean)));
  const visibleMeanings = [contextMeaning, ...dictionaryMeanings].filter((meaning, index, meanings): meaning is string =>
    Boolean(meaning)
      && meanings.findIndex((candidate) => normalizeSense(candidate) === normalizeSense(meaning)) === index,
  );
  if (!visibleMeanings.length) visibleMeanings.push(displayItem.meaning_zh || "待补充释义");
  const primarySentence = displayItem.example_sentence;
  const primaryTranslation = displayItem.example_translation;
  const contextualSentence = activeContext?.sentence?.trim() || "";
  const visibleSentence = contextualSentence || primarySentence || "";
  const visibleSentenceKey = normalizeSentence(visibleSentence);
  const primaryExampleSource: ExampleSource = {
    source_type: displayItem.example_source_type || "ai",
    source_id: displayItem.example_source_id,
  };
  const visibleExampleSource = contextualSentence
    ? activeContext?.sourceType
      ? { source_type: activeContext.sourceType, source_id: activeContext.sourceId }
      : visibleSentenceKey === normalizeSentence(primarySentence) ? primaryExampleSource : undefined
    : primarySentence ? primaryExampleSource : undefined;
  const visibleTranslation = contextualSentence
    ? activeContext?.translation || (visibleSentenceKey === normalizeSentence(primarySentence) ? primaryTranslation : undefined)
    : primaryTranslation;
  const additionalExampleCandidates = [
    ...(primarySentence && normalizeSentence(primarySentence) !== visibleSentenceKey
      ? [{
        sentence: primarySentence,
        translation: primaryTranslation,
        source_type: displayItem.example_source_type || "ai" as ExampleSourceType,
        source_id: displayItem.example_source_id,
      }]
      : []),
    ...(displayItem.examples || []).map((example) => ({
      sentence: example.sentence,
      translation: example.translation,
      source_type: example.source_type || "ai" as ExampleSourceType,
      source_id: example.source_id || example.source_article_id,
    })),
  ];
  const additionalExamples = additionalExampleCandidates.filter((example, index, examples) => {
    const key = normalizeSentence(example.sentence);
    return Boolean(key)
      && key !== visibleSentenceKey
      && examples.findIndex((candidate) => normalizeSentence(candidate.sentence) === key) === index;
  });
  const selectedSkills = displayItem.practice_skills || [displayItem.primary_skill || "reading"];
  const displayScoreSkills = displayItem.id
    ? Object.keys(skillLabels) as SkillName[]
    : Array.from(new Set([...selectedSkills, ...(scoreChanges || []).map((change) => change.skill)]));
  const hasAdditionalSkills = manageable && selectedSkills.length > 0;
  const hasMoreContent = additionalExamples.length > 0
    || hasAdditionalSkills
    || Boolean(displayItem.note)
    || Boolean(displayItem.word_book);

  function sourceLabel(sourceType: ExampleSourceType) {
    if (sourceType === "video") return "视频";
    if (sourceType === "exam") return "试卷";
    if (sourceType === "article") return "文章";
    return "AI";
  }

  function openExampleSource(source: ExampleSource) {
    const sourceId = source.source_id;
    if (!sourceId || !setView || source.source_type === "ai") return;
    requestClose();
    if (source.source_type === "video") {
      setView({ name: "videos", clipId: sourceId });
    } else if (source.source_type === "exam") {
      setView({ name: "exams", paperId: sourceId, sourceRequestKey: Date.now() });
    } else {
      setView({ name: "readingArticle", id: sourceId });
    }
  }

  function renderSourceBadge(source?: ExampleSource, unavailable = false) {
    if (!source) return null;
    const label = sourceLabel(source.source_type);
    const className = "inline-flex items-center rounded-full bg-ui-secondary px-2 py-0.5 text-xs font-bold text-ui-black/70";
    const canOpen = Boolean(source.source_id && setView && source.source_type !== "ai" && !unavailable);
    return canOpen
      ? <button type="button" className={`${className} cursor-pointer underline underline-offset-2`} aria-label={`打开来源：${label}`} onClick={() => openExampleSource(source)}>{label}</button>
      : <span className={className}>{label}</span>;
  }

  useEffect(() => {
    setDisplayItem(item);
    setRelatedItemStack([]);
  }, [item]);

  const openLearnedRelatedItem = useCallback(async (itemId: string) => {
    const nextItem = await request<Item>(`/items/${encodeURIComponent(itemId)}`);
    setRelatedItemStack((stack) => [...stack, displayItem]);
    setDisplayItem(nextItem);
  }, [displayItem]);

  const openPreviewRelatedItem = useCallback((related: MorphologyRelatedWord) => {
    setRelatedItemStack((stack) => [...stack, displayItem]);
    setDisplayItem(createWordCardPreview({
      text: related.word,
      item_type: "word",
      meaning_zh: related.meaning || "待补充释义",
    }));
  }, [displayItem]);

  const reportRootOnlyStatus = useCallback((word: string, rootOnly: boolean) => {
    setRootOnlyWord(rootOnly ? word.trim().toLowerCase() : null);
  }, []);

  function returnToPreviousRelatedItem() {
    const previous = relatedItemStack[relatedItemStack.length - 1];
    if (!previous) return;
    setDisplayItem(previous);
    setRelatedItemStack((stack) => stack.slice(0, -1));
  }

  const replayPronunciation = useCallback(async () => {
    const word = displayItem.text.trim();
    if (closing || !word) return;
    pronunciationControllerRef.current?.abort();
    const controller = new AbortController();
    pronunciationControllerRef.current = controller;
    const isCurrent = () => !controller.signal.aborted && pronunciationControllerRef.current === controller;
    setAudioLoading(true);
    setAudioPlaying(false);
    setAudioError("");
    try {
      const pronunciation = await request<PronunciationLookup>(`/pronunciation?text=${encodeURIComponent(word)}`, { timeoutMs: 70_000 });
      if (!isCurrent()) return;
      const recording = pronunciation.phonetics[0];
      if (!recording) throw new Error("暂无可用发音，请点击单词重试");
      if (isCurrent()) setAudioAttribution(recording);
      await playAudioUrl(recording.audio_url, {
        signal: controller.signal,
        onPlayingChange: (playing) => { if (isCurrent()) setAudioPlaying(playing); },
        onError: () => { if (isCurrent()) setAudioError("发音播放失败，请点击单词重试"); },
      });
    } catch (error) {
      if (isCurrent()) setAudioError(error instanceof Error ? error.message : "发音播放失败，请点击单词重试");
    } finally {
      if (isCurrent()) setAudioLoading(false);
    }
  }, [displayItem.text, closing]);

  useLayoutEffect(() => {
    if (!pronunciationRequestRef) return;
    const requestPronunciation = () => { void replayPronunciation(); };
    pronunciationRequestRef.current = requestPronunciation;
    return () => {
      if (pronunciationRequestRef.current === requestPronunciation) pronunciationRequestRef.current = null;
    };
  }, [pronunciationRequestRef, replayPronunciation]);

  useEffect(() => {
    setAudioLoading(false);
    setAudioPlaying(false);
    setAudioError("");
    if (autoPlayAudio && displayItem.item_type === "word") void replayPronunciation();
    return () => {
      pronunciationControllerRef.current?.abort();
      pronunciationControllerRef.current = null;
    };
  }, [autoPlayAudio, displayItem.item_type, replayPronunciation]);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useLayoutEffect(() => {
    const previousActiveElement = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialogRef.current?.querySelector<HTMLButtonElement>('[aria-label="关闭单词卡"]')?.focus();
    const previousOverflow = document.body.style.overflow;
    const appRoot = document.getElementById("root");
    const previousInert = appRoot?.inert ?? false;
    document.body.style.overflow = "hidden";
    if (appRoot) appRoot.inert = true;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        requestClose();
        return;
      }
      if (event.key !== "Tab") return;
      const dialog = dialogRef.current;
      if (!dialog) return;
      const controls = Array.from(dialog.querySelectorAll<HTMLElement>("button, a[href], input, select, textarea, summary, [tabindex]"))
        .filter((element) => element.tabIndex >= 0 && !element.matches(":disabled, [aria-disabled='true']") && element.getClientRects().length);
      const first = controls[0];
      const last = controls[controls.length - 1];
      if (!first) { event.preventDefault(); dialog.focus(); return; }
      if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog)) {
        event.preventDefault(); last.focus();
      } else if (!event.shiftKey && (document.activeElement === last || document.activeElement === dialog)) {
        event.preventDefault(); first.focus();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.body.style.overflow = previousOverflow;
      if (appRoot) appRoot.inert = previousInert;
      if (restoreFocus && previousActiveElement?.isConnected) previousActiveElement.focus({ preventScroll: true });
    };
  }, []);

  useWordCardOriginMotion({ dialogRef, source: originElement, meaningSource: originMeaningElement, closing, reduce,
    onClosed: () => onCloseRef.current(), onPhaseChange: (phase) => {
      const commit = () => { setMotionPhase(phase); onMotionPhaseChange?.(phase); };
      // Only readable arrives from the async content-animation completion.
      // Commit it before a coalesced origin completion can replace it with open.
      if (phase === "readable") flushSync(commit);
      else commit();
    } });

  const defaultFooter = onOpenDetails && relatedItemStack.length === 0 ? <div className="grid grid-cols-2 gap-3">
    <UiButton variant="outline" onClick={onOpenDetails}>查看详情</UiButton>
    <UiButton onClick={requestClose}>关闭单词卡</UiButton>
  </div> : <UiButton className="w-full" onClick={requestClose}>{closeLabel}</UiButton>;
  const activeFooter = relatedItemStack.length > 0 ? defaultFooter : footer ?? defaultFooter;

  return createPortal(<motion.div initial={false} animate={{ opacity: closing ? 0 : 1 }} transition={{ duration: reduce ? 0 : motionSeconds(closing ? motionPresets.wordCard.closeDuration : motionTokens.duration.overlay) }} style={motionCssVariables} className="motion-system word-card-modal-backdrop word-card-continuity-backdrop fixed inset-0 z-[100] flex items-center justify-center bg-ui-black/60" onClick={requestClose}>
    <div data-motion-phase={motionPhase}
      ref={dialogRef} role="dialog" aria-modal="true" aria-label={`${displayItem.text}单词卡`} tabIndex={-1} className="word-card-modal word-card-continuity relative flex w-full max-w-md flex-col rounded-2xl border border-ui-black bg-white shadow-soft-lg" onClick={(event) => event.stopPropagation()}>
      <div className="word-card-paper-spine" aria-hidden="true"><span>{displayItem.item_type === "word" ? "WORD" : "EXPRESSION"}</span><span>KEEP THIS ONE.</span></div>
      <div className="word-card-modal-header flex flex-wrap items-center gap-3">
        {relatedItemStack.length > 0 && <button type="button" className="word-card-related-back" onClick={returnToPreviousRelatedItem}>← 返回 {relatedItemStack[relatedItemStack.length - 1].text}</button>}
        <h2 className="min-w-0 max-w-full break-words text-2xl font-black sm:text-3xl"><PronunciationWordButton word={displayItem.text} playing={audioPlaying} loading={audioLoading} disabled={closing} onPlay={() => void replayPronunciation()} />{pronunciationGamepadKey && <kbd className="practice-gamepad-key word-card-pronunciation-key" aria-label={`手柄 ${pronunciationGamepadKey}`}>{pronunciationGamepadKey}</kbd>}</h2>
        {displayItem.item_type === "word" && rootOnlyWord === displayItem.text.trim().toLowerCase() && <span className="word-card-root-badge">词根</span>}
        <button type="button" aria-label="关闭单词卡" className="ml-auto flex h-10 w-10 shrink-0 items-center justify-center border border-ui-black bg-white shadow-soft-sm" onClick={requestClose}><X size={20}/></button>
        {audioError && <p className="w-full text-sm" role="alert">{audioError}</p>}
      </div>
      <div className="word-card-modal-body min-h-0 flex-1 overflow-y-auto overscroll-contain">
      {displayItem.phonetic_parts?.length ? <div className="wordcard-syllables mb-3">
        <div className="syllable-text">{displayItem.phonetic_parts.map((part, index) => <span key={index}>{index > 0 && <span className="syllable-dot"> · </span>}{part.syllable}</span>)}</div>
        <div className="syllable-phonetic">{displayItem.phonetic_parts.map((part, index) => <span key={index}>{part.phonetic}</span>)}</div>
      </div> : displayItem.phonetic ? <p className="mb-3 text-lg font-bold text-ui-black/70">{displayItem.phonetic}</p> : null}
      <div className={`wordcard-dictionary-block${(learningSkill || displayItem.primary_skill || "reading") === "reading" ? " wordcard-dictionary-block--reading" : ""}`}>
        <div className="wordcard-dictionary-meanings">
          {visibleMeanings.map((meaning) => <span
            key={meaning}
            className={contextMeaning && contextTone && normalizeSense(meaning) === normalizeSense(contextMeaning) ? `sense-${contextTone}` : ""}
          ><span data-word-card-meaning>{meaning}</span></span>)}
        </div>
      </div>
      <InflectionReview key={displayItem.id} item={displayItem} onChange={(updated) => {
        setDisplayItem(updated);
        if (!relatedItemStack.length) onItemChange?.(updated);
      }} />
      <WordCardMorphology word={displayItem.text} itemType={displayItem.item_type} onOpenLearnedItem={openLearnedRelatedItem} onOpenPreviewItem={openPreviewRelatedItem} onRootOnlyChange={reportRootOnlyStatus} />
      {audioAttribution && <p className="mb-3 text-xs text-ui-black/55">
        <span>发音来源：</span>
        {audioAttribution.speaker && <span>{audioAttribution.speaker} · </span>}
        {audioAttribution.source_url && <a className="underline" href={audioAttribution.source_url} target="_blank" rel="noreferrer">音频来源</a>}
        {audioAttribution.source_url && audioAttribution.license_url && <span> · </span>}
        {audioAttribution.license_url && <a className="underline" href={audioAttribution.license_url} target="_blank" rel="noreferrer">{audioAttribution.license_name || "许可信息"}</a>}
      </p>}
      {visibleSentence && <div className="wordcard-example mb-4 rounded-xl border border-ui-black bg-ui-cream p-4 shadow-soft-sm">
        <p className="font-bold">{highlightContextWord(visibleSentence, displayItem.text, activeContext)}</p>
        {visibleTranslation && <p className="mt-1 font-bold text-ui-black/65">{visibleTranslation}</p>}
        <div className="mt-2 flex justify-end">{renderSourceBadge(visibleExampleSource)}</div>
      </div>}
      {Boolean(displayItem.video_contexts?.length) && <section className="mb-4 space-y-2" aria-label="视频语境">
        <p className="text-sm font-black text-ui-black/65">视频语境</p>
        {displayItem.video_contexts?.map((videoContext) => <div key={videoContext.video_id} className="rounded-xl border border-ui-black/15 bg-white p-3">
          <p className="mb-2 text-xs font-black text-ui-black/55">{videoContext.video_title} · {Math.floor(videoContext.start_seconds / 60)}:{String(Math.floor(videoContext.start_seconds % 60)).padStart(2, "0")}</p>
          <p className="mb-2 text-sm font-bold">{videoContext.sentence}</p>
          <div className="mb-2 flex justify-end">{renderSourceBadge({ source_type: "video", source_id: videoContext.video_id }, !videoContext.replay_available)}</div>
          <UiButton
            size="sm"
            variant="outline"
            disabled={!videoContext.replay_available || !onPlayVideoContext}
            onClick={() => onPlayVideoContext?.(videoContext)}
          >
            <Play size={14} />{videoContext.replay_available ? "回到视频" : "本地视频已删除"}
          </UiButton>
        </div>)}
      </section>}
      <div className="mb-4 space-y-3">
        {displayScoreSkills.map((skill) => {
          const change = scoreChanges?.find((entry) => entry.skill === skill);
          return <ScoreBar key={skill} label={skillLabels[skill]}
            score={change?.to ?? displayItem.skills?.[skill] ?? displayItem.skill_states?.find((state) => state.skill === skill)?.score ?? 0}
            change={change} changeReady={!closing && (reduce || motionPhase === "readable" || motionPhase === "open")} />;
        })}
      </div>
      {hasMoreContent && <details className="wordcard-more mb-4">
        <summary><span>更多</span><ChevronDown size={18} aria-hidden="true"/></summary>
        <div className="wordcard-more-content">
          {additionalExamples.length > 0 && <section>
            <h3>更多例句</h3>
            <div className="wordcard-more-examples">
              {additionalExamples.map((example, index) => <div key={`${normalizeSentence(example.sentence)}-${index}`}>
                <p className="font-bold">{highlightContextWord(example.sentence, displayItem.text)}</p>
                {example.translation && <p className="mt-1 text-sm font-bold text-ui-black/65">{example.translation}</p>}
                <div className="mt-2 flex justify-end">{renderSourceBadge(example.source_type ? { source_type: example.source_type, source_id: example.source_id } : undefined)}</div>
              </div>)}
            </div>
          </section>}
          {hasAdditionalSkills && <section className="word-card-modal-skills">
            <h3>练习形式</h3>
            <p className="font-bold">主练：{skillLabels[displayItem.primary_skill || "reading"]}</p>
            <p className="mt-1 font-bold">目标：{selectedSkills.map((skill) => skillLabels[skill]).join("、")}</p>
          </section>}
          {displayItem.note && <section><h3>备注</h3><p className="font-bold text-ui-black/80">{displayItem.note}</p></section>}
          {displayItem.word_book && <div className="flex items-center gap-2 font-bold text-ui-black/70"><BookOpenCheck size={16}/><span>{displayItem.word_book.name}</span></div>}
        </div>
      </details>}
      </div>
      <div className="word-card-modal-footer">{activeFooter}</div>
    </div>
  </motion.div>, document.body);
}
