import { LocalAudio } from "../components/LocalMedia";
import { isHosted } from "../lib/hostedMode";
import { ProgressMeter } from "../components/progress/ProgressMeter";
import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, AudioLines, BookOpenText, Check, FileUp, Headphones, Link2, Loader2, Pause, Play, Plus, Repeat2, Save, Sparkles, X } from "lucide-react";
import { request, upload } from "../api/client";
import { WordCardModal, createWordCardPreview } from "../components/WordCardModal";
import { senseToneFor } from "../lib/senses";
import { UiButton } from "../components/primitives";
import type { Item, ReadingArticle, ReadingEnrichmentJob, ReadingSegment, ReadingTranscriptionJob, View } from "../types";
import "./reading.css";

type Setter = (view: View) => void;

export function ReadingPage({ setView, flash }: { setView: Setter; flash: (message: string) => void }) {
  const [articles, setArticles] = useState<ReadingArticle[]>([]);
  const [recommendations, setRecommendations] = useState<ReadingArticle[]>([]);
  const [mode, setMode] = useState<"paste" | "url" | "file" | "audio">("paste");
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [url, setUrl] = useState("");
  const [pdfFile, setPdfFile] = useState<File | null>(null);
  const [audioFile, setAudioFile] = useState<File | null>(null);
  const [audioPreviewUrl, setAudioPreviewUrl] = useState("");
  const [loading, setLoading] = useState(false);

  const refresh = () => Promise.all([
    request<{ articles: ReadingArticle[] }>("/reading/articles"),
    request<{ articles: ReadingArticle[] }>("/reading/recommendations"),
  ]).then(([library, suggested]) => { setArticles(library.articles); setRecommendations(suggested.articles); });
  useEffect(() => { refresh(); }, []);

  async function importArticle() {
    setLoading(true);
    try {
      const article = mode === "url"
        ? await request<ReadingArticle>("/reading/import-url", { method: "POST", body: JSON.stringify({ url }) })
        : mode === "audio"
          ? await importAudio()
          : mode === "file" && pdfFile
            ? await importPdf()
          : await request<ReadingArticle>("/reading/articles", { method: "POST", body: JSON.stringify({ title, content, source_type: mode, source_name: title }) });
      setView({ name: "readingArticle", id: article.id });
    } catch (error) {
      flash(error instanceof Error ? error.message : "导入失败");
    } finally { setLoading(false); }
  }

  async function importAudio() {
    if (!audioFile) throw new Error("请先选择播客音频");
    const form = new FormData();
    form.append("file", audioFile);
    form.append("title", title);
    return upload<ReadingArticle>("/reading/audio-import", form);
  }

  async function importPdf() {
    if (!pdfFile) throw new Error("请先选择 PDF 文件");
    const form = new FormData();
    form.append("file", pdfFile);
    form.append("title", title);
    return upload<ReadingArticle>("/reading/pdf-import", form);
  }

  function readFile(file?: File) {
    if (!file) return;
    const suffix = file.name.match(/\.[^.]+$/)?.[0].toLowerCase();
    setTitle(file.name.replace(/\.(txt|md|pdf)$/i, ""));
    if (suffix === ".pdf") {
      setPdfFile(file);
      setContent("");
      return;
    }
    setPdfFile(null);
    file.text().then(setContent);
  }

  function chooseAudio(file?: File) {
    if (!file) return;
    setAudioFile(file);
    setTitle((current) => current || file.name.replace(/\.[^.]+$/i, ""));
    setAudioPreviewUrl(URL.createObjectURL(file));
  }

  return <section className="reading-shell studio-enter-sequence">
    <div className="reading-heading">
      <div><p className="reading-kicker">语境阅读</p><h1>从文章里积累真实用法</h1></div>
      <div className="reading-legend"><span className="known">已掌握</span><span className="learning">学习中</span><span className="unfamiliar">可能陌生</span></div>
    </div>
    <section className="reading-import">
      <div className="reading-tabs">
        <button className={mode === "paste" ? "active" : ""} onClick={() => setMode("paste")}><BookOpenText size={17}/>粘贴</button>
        <button className={mode === "file" ? "active" : ""} onClick={() => setMode("file")}><FileUp size={17}/>文件</button>
        <button className={mode === "url" ? "active" : ""} onClick={() => setMode("url")}><Link2 size={17}/>网址</button>
        <button className={mode === "audio" ? "active" : ""} onClick={() => setMode("audio")}><AudioLines size={17}/>播客音频</button>
      </div>
      {mode === "url" ? <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://..." /> : mode === "audio" ? <>
        <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="播客标题（可选）" />
        <label className="reading-file"><AudioLines/> {audioFile ? audioFile.name : "选择 MP3 / M4A / WAV 等音频"}<input hidden type="file" accept="audio/*,.mp3,.m4a,.wav,.ogg,.webm,.aac" onChange={(e) => chooseAudio(e.target.files?.[0])}/></label>
        {audioPreviewUrl ? <LocalAudio className="reading-audio-preview" controls src={audioPreviewUrl}/> : null}
        <p className="reading-import-help">上传后会在后台调用 MiMo ASR 转录，完成后自动拆分词项并进入阅读学习。</p>
      </> : <>
        <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="文章标题" />
        {mode === "file" ? <label className="reading-file"><FileUp/>{pdfFile ? pdfFile.name : "选择 .txt / .md / .pdf"}<input hidden type="file" accept=".txt,.md,.pdf,text/plain,text/markdown,application/pdf" onChange={(e) => readFile(e.target.files?.[0])}/></label> : null}
        {mode === "file" && pdfFile ? <p className="reading-import-help">PDF 会先转成 Markdown；扫描 PDF 优先使用 MinerU，失败时自动回退本地 OCR。</p> : null}
        <textarea value={content} onChange={(e) => setContent(e.target.value)} placeholder="粘贴英文文章正文..." rows={7}/>
      </>}
      <button className="reading-primary" disabled={loading || (mode === "url" ? !url : mode === "audio" ? !audioFile : mode === "file" ? (!pdfFile && content.length < 20) : content.length < 20)} onClick={importArticle}>
        {loading ? <Loader2 className="spin"/> : mode === "audio" ? <AudioLines/> : <Sparkles/>}{mode === "audio" ? "转录并学习" : "分析并阅读"}
      </button>
    </section>
    <section className="reading-library">
      <div className="reading-section-title"><h2>阅读库</h2><span>{articles.length} 篇</span></div>
      {recommendations.length > 0 && <div className="reading-route"><div><span>下一篇</span><b>{recommendations[0].title}</b></div><button onClick={() => setView({ name: "readingArticle", id: recommendations[0].id })}>继续阅读</button></div>}
      <div className="article-grid">{articles.map((article) => <article
        key={article.id}
        className="article-tile"
        role="button"
        tabIndex={0}
        aria-label={`打开文章 ${article.title}`}
        onClick={() => setView({ name: "readingArticle", id: article.id })}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            setView({ name: "readingArticle", id: article.id });
          }
        }}
      >
        <div className="article-tile-top"><span>{article.source_type === "url" ? article.source_name : article.source_type === "audio" ? "播客音频" : article.source_type === "pdf" ? "PDF 材料" : "自建材料"}</span><b>{article.transcription_status && article.transcription_status !== "completed" ? "转录中" : article.difficulty}</b></div>
        <h3>{article.title}</h3>
        <ProgressMeter label={`${article.title}词汇覆盖`} value={article.known_percent} compact />
        <div className="article-meta"><span>覆盖 {article.known_percent}%</span><span>{article.word_count} 词</span></div>
      </article>)}</div>
      {!articles.length && <div className="reading-empty">导入第一篇文章，建立你的语境知识库。</div>}
    </section>
  </section>;
}

export function ReadingArticlePage({ id, setView, flash }: { id: string; setView: Setter; flash: (message: string) => void }) {
  const [article, setArticle] = useState<ReadingArticle | null>(null);
  const [loadError, setLoadError] = useState("");
  const [selected, setSelected] = useState<{ segment: ReadingSegment; sentence: string; sentenceId: string; translation?: string | null } | null>(null);
  const [item, setItem] = useState<Item | null>(null);
  const [lookupLoading, setLookupLoading] = useState(false);
  const [cleanMode, setCleanMode] = useState(false);
  const [meaning, setMeaning] = useState("");
  const [translation, setTranslation] = useState("");
  const [enrichmentJob, setEnrichmentJob] = useState<ReadingEnrichmentJob | null>(null);
  const [enriching, setEnriching] = useState(false);
  const enrichmentCompletionRef = useRef<string | null>(null);
  const [includeExamples, setIncludeExamples] = useState(true);
  const [explanation, setExplanation] = useState<{ clauses: string[]; structure: string } | null>(null);
  const [summary, setSummary] = useState<Record<string, number> | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [audioDuration, setAudioDuration] = useState(0);
  const [activeAudioSentenceId, setActiveAudioSentenceId] = useState<string | null>(null);
  const [loopSentence, setLoopSentence] = useState(false);
  const [startingListeningPractice, setStartingListeningPractice] = useState(false);

  const sentenceTimeline = useMemo(() => {
    if (article?.source_type !== "audio" || !article.analysis?.paragraphs) return [];
    const sentences = article.analysis.paragraphs.flatMap((paragraph) => paragraph.sentences);
    const totalWeight = sentences.reduce((sum, sentence) => sum + Math.max(sentence.word_count, 1), 0);
    let offset = 0;
    return sentences.map((sentence) => {
      const weight = Math.max(sentence.word_count, 1);
      const entry = { id: sentence.id, startRatio: offset / totalWeight, endRatio: (offset + weight) / totalWeight };
      offset += weight;
      return entry;
    });
  }, [article]);

  async function load() {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 15000);
    setLoadError("");
    try {
      const nextArticle = await request<ReadingArticle>(`/reading/articles/${id}`, { signal: controller.signal });
      if (!nextArticle.analysis?.paragraphs && nextArticle.transcription?.status === "failed") {
        setArticle(nextArticle);
        throw new Error(nextArticle.transcription.error || "音频转录失败，请重试");
      }
      setArticle(nextArticle);
    } catch (error) {
      const message = error instanceof Error && error.name === "AbortError"
        ? "文章分析超时，请检查后端服务后重试"
        : error instanceof Error ? error.message : "文章加载失败，请重试";
      setLoadError(message);
    } finally {
      window.clearTimeout(timeout);
    }
  }

  async function retryTranscription() {
    try {
      const job = await request<ReadingTranscriptionJob>(`/reading/articles/${id}/transcription/retry`, { method: "POST" });
      setLoadError("");
      setArticle((current) => current ? { ...current, transcription: job } : current);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : "重新转录失败");
    }
  }

  function playAudioSentence(sentenceId: string) {
    const audio = audioRef.current;
    const entry = sentenceTimeline.find((item) => item.id === sentenceId);
    if (!audio || !entry) return;
    setActiveAudioSentenceId(sentenceId);
    if (audioDuration > 0) audio.currentTime = entry.startRatio * audioDuration;
    audio.play().catch(() => undefined);
  }

  function handleAudioTimeUpdate() {
    const audio = audioRef.current;
    if (!audio || !audioDuration || !sentenceTimeline.length) return;
    const ratio = audio.currentTime / audioDuration;
    const current = sentenceTimeline.find((item) => ratio >= item.startRatio && ratio < item.endRatio)
      || sentenceTimeline[sentenceTimeline.length - 1];
    if (!current) return;
    if (current.id !== activeAudioSentenceId) setActiveAudioSentenceId(current.id);
    if (loopSentence && current.id === activeAudioSentenceId && ratio >= current.endRatio - 0.004) {
      audio.currentTime = current.startRatio * audioDuration;
      audio.play().catch(() => undefined);
    }
  }

  async function startListeningPractice() {
    setStartingListeningPractice(true);
    try {
      const data = await request<{ tasks: Array<import("../types").PracticeTask> }>(`/reading/articles/${id}/listening-practice`, { method: "POST" });
      if (!data.tasks.length) {
        flash("本篇还没有已加入学习且有完整释义的词项");
        return;
      }
      setView({ name: "practice", tasks: data.tasks });
    } catch (error) {
      flash(error instanceof Error ? error.message : "创建听力练习失败");
    } finally {
      setStartingListeningPractice(false);
    }
  }

  useEffect(() => { load(); }, [id]);

  useEffect(() => {
    if (!article?.transcription || !["queued", "running"].includes(article.transcription.status)) return;
    const timer = window.setInterval(() => {
      request<ReadingTranscriptionJob>(`/reading/articles/${id}/transcription`)
        .then((job) => {
          setArticle((current) => current ? { ...current, transcription: job } : current);
          if (job.status === "completed") load();
        })
        .catch(() => undefined);
    }, 1200);
    return () => window.clearInterval(timer);
  }, [id, article?.transcription?.status]);

  useEffect(() => {
    if (isHosted) return;
    let cancelled = false;
    enrichmentCompletionRef.current = null;
    request<ReadingEnrichmentJob>(`/reading/articles/${id}/enrich/status`)
      .then((job) => {
        if (!cancelled) {
          enrichmentCompletionRef.current = job.status === "completed" ? job.finished_at : null;
          setEnrichmentJob(job);
        }
      })
      .catch(() => {
        if (!cancelled) setEnrichmentJob(null);
      });
    return () => { cancelled = true; };
  }, [id]);

  useEffect(() => {
    if (enrichmentJob?.status !== "running") return;
    const timer = window.setInterval(() => {
      request<ReadingEnrichmentJob>(`/reading/articles/${id}/enrich/status`)
        .then(setEnrichmentJob)
        .catch(() => undefined);
    }, 900);
    return () => window.clearInterval(timer);
  }, [id, enrichmentJob?.status]);

  useEffect(() => {
    if (
      !enrichmentJob ||
      enrichmentJob.status !== "completed" ||
      !enrichmentJob.finished_at ||
      enrichmentCompletionRef.current === enrichmentJob.finished_at
    ) return;

    enrichmentCompletionRef.current = enrichmentJob.finished_at;
    load();
    flash(`全文释义已补全：更新 ${enrichmentJob.updated_words} 个词义${enrichmentJob.include_examples ? `，保存 ${enrichmentJob.saved_examples} 条文章例句` : ""}`);
  }, [enrichmentJob?.finished_at, enrichmentJob?.status]);
  function previewItemForSegment(segment: ReadingSegment): Item {
    return createWordCardPreview({
      text: segment.text,
      item_type: segment.kind === "phrase" ? "phrase" : "word",
      meaning_zh: segment.context_meaning_zh || "正在补全释义…",
    });
  }

  useEffect(() => {
    setExplanation(null);
    setTranslation(selected?.translation || "");
    if (!selected?.segment.lemma) {
      setLookupLoading(false);
      return;
    }
    let cancelled = false;
    const fallback = previewItemForSegment(selected.segment);
    const contextMeaning = selected.segment.context_meaning_zh?.trim() || "";
    setItem(fallback);
    setMeaning(contextMeaning || fallback.meaning_zh);
    setLookupLoading(true);
    const lemma = selected.segment.lemma;
    const contextPromise = selected.segment.context_meaning_zh || selected.segment.state === "ignored"
      ? Promise.resolve(null)
      : request<{ context_meaning_zh?: string; sentence_translation?: string | null; analysis?: ReadingArticle["analysis"] }>(`/reading/articles/${id}/context-lookup`, {
        method: "POST",
        timeoutMs: 90_000,
        body: JSON.stringify({ token: selected.segment.text, lemma, sentence: selected.sentence }),
      }).catch(() => null);
    contextPromise.then((data) => {
      if (cancelled || !data?.context_meaning_zh) return;
      const contextMeaning = data.context_meaning_zh.trim();
      setMeaning(contextMeaning);
      setTranslation(data.sentence_translation || selected.translation || "");
      setSelected((current) => current ? {
        ...current,
        translation: data.sentence_translation || current.translation,
        segment: { ...current.segment, context_meaning_zh: contextMeaning },
      } : current);
      if (data.analysis) setArticle((current) => current ? { ...current, analysis: data.analysis } : current);
    });
    if (selected.segment.item_id) {
      const itemPromise = request<Item>(`/items/${selected.segment.item_id}`).then((nextItem) => {
        if (cancelled) return;
        setItem(nextItem);
        setMeaning(contextMeaning || nextItem.meaning_zh);
      }).catch(() => undefined);
      Promise.allSettled([itemPromise, contextPromise]).finally(() => {
        if (!cancelled) setLookupLoading(false);
      });
      return () => { cancelled = true; };
    }
    const itemPromise = request<any>("/lookup", { method: "POST", timeoutMs: 60_000, body: JSON.stringify({ text: lemma }) }).then((data) => {
      if (cancelled) return;
      if (data.item) { setItem(data.item); setMeaning(contextMeaning || data.item.meaning_zh); return; }
      const lookup = data.lookup || {};
      setItem({ ...fallback, text: lemma, item_type: lookup.item_type || fallback.item_type, meaning_zh: lookup.meaning_zh || fallback.meaning_zh, phonetic: lookup.phonetic, phonetic_parts: lookup.phonetic_parts, example_sentence: lookup.example_sentence, example_translation: lookup.example_translation });
      setMeaning(contextMeaning || lookup.meaning_zh || "");
    }).catch(() => {
      if (!cancelled) setItem({ ...fallback, meaning_zh: "释义暂时不可用" });
    });
    Promise.allSettled([itemPromise, contextPromise]).finally(() => {
      if (!cancelled) setLookupLoading(false);
    });
    return () => { cancelled = true; };
  }, [selected?.segment.context_meaning_zh, selected?.segment.item_id, selected?.segment.lemma, selected?.sentenceId]);

  async function event(event_type: string, extra: Record<string, unknown> = {}, target = selected, silent = false) {
    if (!target?.segment.lemma) return;
    const result = await request<{ item_id?: string; pending_item?: Item | null }>(`/reading/articles/${id}/events`, { method: "POST", timeoutMs: 70_000, body: JSON.stringify({
      token: target.segment.text, lemma: target.segment.lemma, sentence: target.sentence, translation: target.translation || undefined, event_type, ...extra,
    }) });
    if (result.pending_item) {
      setItem(result.pending_item);
      flash("请先在词卡确认该句中的词形");
      return result;
    }
    if (result.item_id && !target.segment.item_id) target.segment.item_id = result.item_id;
    if (["unknown_word", "known"].includes(event_type)) {
      const refreshed = await request<ReadingArticle>(`/reading/articles/${id}/reanalyze`, { method: "POST" });
      setArticle(refreshed);
      const nextSentence = refreshed.analysis?.paragraphs.flatMap((p) => p.sentences).find((sentence) => sentence.id === target.sentenceId);
      const nextSegment = nextSentence?.segments.find((segment) => segment.lemma === target.segment.lemma);
      if (nextSegment) setSelected({ ...target, segment: nextSegment, translation: nextSentence?.translation });
    }
    if (!silent && event_type !== "lookup") flash(event_type === "unknown_word" ? "已加入学习并标记为陌生词" : event_type === "known" ? "已标记为认识" : "已保存到词卡");
    return result;
  }

  async function markKnown() {
    if (!selected?.segment.lemma || !item) return;
    const target = selected;
    try {
      const created = await event("unknown_word", {
        meaning_zh: meaning || item.meaning_zh || undefined,
        translation: target.translation || translation || undefined,
      }, target, true);
      if (created?.pending_item) return;
      const itemId = created?.item_id || "";
      if (!itemId) throw new Error("无法创建学习项");
      const updated = await request<Item>(`/items/${itemId}/skills/reading/boost`, {
        method: "POST",
      });
      setItem(updated);
      await event("known", {}, { ...target, segment: { ...target.segment, item_id: itemId, lemma: updated.text } }, true);
      setSelected(null);
      flash("已标记为认识，阅读分已更新");
    } catch (error) {
      flash(error instanceof Error ? error.message : "标记失败");
    }
  }

  async function addToLearning() {
    if (!selected?.segment.lemma || selected.segment.item_id || !item || lookupLoading) return;
    const target = selected;
    try {
      const created = await event("unknown_word", {
        meaning_zh: meaning || item.meaning_zh || undefined,
        translation: target.translation || translation || undefined,
      }, target, true);
      if (created?.pending_item) return;
      if (!created?.item_id) throw new Error("无法加入学习");
      const nextItem = await request<Item>(`/items/${created.item_id}`);
      setItem(nextItem);
      setSelected((current) => current ? { ...current, segment: { ...current.segment, item_id: created.item_id } } : current);
      flash("已加入学习并完成释义补全");
    } catch (error) {
      flash(error instanceof Error ? error.message : "加入学习失败");
    }
  }

  async function saveCurrentExample() {
    if (!selected?.segment.item_id) return;
    try {
      if (selected.segment.context_meaning_zh) {
        await event("save_sense", { meaning_zh: selected.segment.context_meaning_zh }, selected, true);
      }
      await event(
        "save_example",
        { translation: translation || selected.translation || undefined },
        selected,
        true,
      );
      const updated = await request<Item>(`/items/${selected.segment.item_id}`);
      setItem(updated);
      flash("当前文章例句已追加到词卡");
    } catch (error) {
      flash(error instanceof Error ? error.message : "保存例句失败");
    }
  }

  const eventCounts = useMemo(() => (article?.events || []).reduce<Record<string, number>>((out, row) => { out[row.event_type] = (out[row.event_type] || 0) + 1; return out; }, {}), [article]);
  async function enrichArticle() {
    setEnriching(true);
    try {
      const next = await request<ReadingArticle>(`/reading/articles/${id}/enrich`, {
        method: "POST",
        body: JSON.stringify({ include_examples: includeExamples }),
      });
      setArticle(next);
      const stats = next.enrichment;
      const remaining = stats?.remaining_words ?? 0;
      flash(`本批补全 ${stats?.updated_words ?? 0} 个语境词义${includeExamples ? `，保存 ${stats?.saved_examples ?? 0} 条文章例句` : ""}${remaining ? `，剩余 ${remaining} 个可继续补全` : "，全文已补全"}`);
    } catch (error) {
      flash(error instanceof Error ? error.message : "AI 补全失败");
    } finally {
      setEnriching(false);
    }
  }
  if (!article?.analysis?.paragraphs) return <div className="reading-loader">
    {loadError ? <div className="reading-load-error"><p>{loadError}</p><div>{article?.transcription?.status === "failed" ? <button className="reading-primary" onClick={retryTranscription}>重新转录</button> : <button className="reading-primary" onClick={load}>重试</button>}<button className="reader-back" onClick={() => setView({ name: "reading" })}>返回阅读库</button></div></div> : <><Loader2 className="spin"/>{article?.transcription ? "正在转录播客" : "正在分析文章"}</>}
  </div>;
  return <section className="reader-page">
    <header className="reader-header">
      <button className="reader-back" onClick={() => setView({ name: "reading" })}><ArrowLeft/>阅读库</button>
      <div><h1>{article.title}</h1><p>{article.source_type === "audio" ? "播客音频" : article.source_name || "自建材料"} · {article.word_count} 词</p></div>
      <div className="reader-actions">
        {!isHosted && <>
          <label className="reader-enrich-toggle"><input type="checkbox" checked={includeExamples} onChange={(event) => setIncludeExamples(event.target.checked)}/><span>同时存为词卡例句</span></label>
          <button className="reader-enrich-button" disabled={enriching} onClick={enrichArticle}>{enriching ? <Loader2 className="spin"/> : <Sparkles/>}{enriching ? "补全中" : "AI 补全全文释义"}</button>
        </>}
        {article.source_type === "audio" ? <button className="reader-practice-button" disabled={startingListeningPractice} onClick={startListeningPractice}><Headphones size={16}/>{startingListeningPractice ? "准备中" : "本篇听力"}</button> : null}
        <button onClick={() => setCleanMode(!cleanMode)}>{cleanMode ? "显示标注" : "净读"}</button>
        <button className="finish" onClick={async () => { const data = await request<any>(`/reading/articles/${id}/complete`, { method: "POST" }); setSummary(data.summary); }}><Check/>完成阅读</button>
      </div>
    </header>
    {article.audio_url ? <>
      <div className="reader-audio-bar">
        <AudioLines size={18}/><span>原始音频</span>
        <LocalAudio
          ref={audioRef}
          controls
          src={article.audio_url}
          onLoadedMetadata={(event) => setAudioDuration(event.currentTarget.duration || 0)}
          onTimeUpdate={handleAudioTimeUpdate}
          onEnded={() => {
            if (loopSentence && activeAudioSentenceId) playAudioSentence(activeAudioSentenceId);
            else setActiveAudioSentenceId(null);
          }}
        />
        <label className="reader-loop-toggle"><input type="checkbox" checked={loopSentence} onChange={(event) => setLoopSentence(event.target.checked)}/><Repeat2 size={15}/>循环当前句</label>
      </div>
      <p className="reader-audio-note">句子定位按转录词数估算，点击句首的播放按钮可定位和循环。</p>
    </> : null}
    <div className="reader-metrics"><div><b>{article.known_percent}%</b><span>词汇覆盖</span></div><div><b>{article.difficulty}</b><span>阅读难度</span></div><div><b>{article.analysis.metrics.long_sentence_count}</b><span>长句</span></div><div><b>{eventCounts.lookup || 0}</b><span>查词</span></div></div>
    <div className="reader-legend" aria-label="阅读颜色图例"><span className="known">已掌握</span><span className="learning">学习中</span><span className="unfamiliar">可能陌生</span><span className="unknown">已标记陌生</span><span className="ignored">普通连接词</span><span className="sense">彩色底纹：当前义项</span></div>
    <div className="reader-layout"><article className={`reader-copy ${cleanMode ? "clean" : ""}`}>
      {article.analysis.paragraphs.map((paragraph) => <p key={paragraph.id}>{paragraph.sentences.map((sentence) => <span className={`reader-sentence ${activeAudioSentenceId === sentence.id ? "audio-active" : ""}`} key={sentence.id}>
        {article.source_type === "audio" ? <button type="button" className="sentence-play" aria-label={`播放句子 ${sentence.text}`} title="播放当前句" onClick={(event) => { event.stopPropagation(); playAudioSentence(sentence.id); }}>{activeAudioSentenceId === sentence.id ? <Pause size={13}/> : <Play size={13}/>}</button> : null}
        {sentence.segments.map((segment, index) => segment.kind === "space" || segment.kind === "punct" ? <span key={index}>{segment.text}</span> : <button type="button" key={index} className={`reader-token ${segment.state} ${segment.context_meaning_zh ? `reader-sense-${senseToneFor(segment.context_meaning_zh)}` : ""}`} onClick={() => { const target = { segment, sentence: sentence.text, sentenceId: sentence.id, translation: sentence.translation }; setItem(previewItemForSegment(segment)); setSelected(target); event("lookup", {}, target).catch(() => undefined); }}>{segment.text}</button>)}
        {sentence.word_count >= 22 && !cleanMode ? <button type="button" className="sentence-help" title="拆解长句" aria-label="拆解长句" onClick={() => request<any>("/reading/explain", { method: "POST", body: JSON.stringify({ sentence: sentence.text }) }).then(setExplanation)}><Sparkles size={13}/></button> : null}
      </span>)}</p>)}
    </article></div>
    {selected && item && <WordCardModal item={item} setView={setView} onClose={() => setSelected(null)} onItemChange={(updated) => {
      if (item.inflection_review && !updated.inflection_review) {
        setSelected((current) => current ? { ...current, segment: { ...current.segment, item_id: updated.id, lemma: updated.text } } : current);
      }
      setItem(updated);
    }} onPlayVideoContext={(videoContext) => setView({ name: "videos", clipId: videoContext.video_id, startAt: videoContext.start_seconds })} context={{ meaning: selected.segment.context_meaning_zh || undefined, sentence: selected.sentence, translation: selected.translation || translation || undefined, targetText: selected.segment.text, state: selected.segment.state, sourceType: "article", sourceId: article.id, senseTone: senseToneFor(selected.segment.context_meaning_zh) }} footer={<div className="grid grid-cols-2 gap-3">
      <UiButton variant="outline" onClick={markKnown}><Check size={17}/>我认识</UiButton>
      {selected.segment.item_id ? <UiButton disabled={lookupLoading} onClick={saveCurrentExample}><Save size={17}/>{lookupLoading ? "义项解析中" : "保存当前例句"}</UiButton> : <UiButton disabled={lookupLoading} onClick={addToLearning}><Plus size={17}/>{lookupLoading ? "释义补全中" : "加入学习"}</UiButton>}
      <UiButton className="col-span-2" variant="outline" onClick={() => setSelected(null)}>继续阅读</UiButton>
    </div>}/>} 
    {explanation && <div className="reader-popover" role="dialog" aria-label="长句拆解"><button type="button" aria-label="关闭长句拆解" onClick={() => setExplanation(null)}><X size={18}/></button><b>{explanation.structure}</b>{explanation.clauses.map((clause, index) => <p key={index}><span>{index + 1}</span>{clause}</p>)}</div>}
    {summary && <div className="reader-summary" role="dialog" aria-modal="true" aria-label="本次阅读总结"><div><button type="button" aria-label="关闭总结" onClick={() => setSummary(null)}><X size={18}/></button><p>本次阅读</p><h2>语境已经留下来了</h2><div><span><b>{summary.lookup || 0}</b>查词</span><span><b>{summary.unknown_word || 0}</b>新词</span><span><b>{summary.save_sense || 0}</b>词义</span><span><b>{summary.save_example || 0}</b>例句</span></div><button type="button" className="reading-primary" onClick={() => setView({ name: "reading" })}>返回阅读库</button></div></div>}
  </section>;
}
