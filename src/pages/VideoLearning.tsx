import { ProgressMeter } from "../components/progress/ProgressMeter";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Captions,
  Check,
  Clock3,
  FileVideo2,
  HardDrive,
  Loader2,
  Play,
  Plus,
  Repeat2,
  Search,
  Trash2,
  Upload,
  Video,
  X,
} from "lucide-react";
import { request } from "../api/client";
import { WordCardModal, createWordCardPreview } from "../components/WordCardModal";
import { getMotionScrollBehavior } from "../motion/preferences";
import "../video-learning.css";
import { UiButton } from "../components/primitives";
import {
  deleteLocalVideoClip,
  deleteSharedVideoClip,
  formatFileSize,
  formatVideoTime,
  getLocalVideoClip,
  getSharedVideoClip,
  listLocalVideoClips,
  listSharedVideoClips,
  parseSubtitleFile,
  updateSharedVideoClip,
  uploadSharedVideo,
  extractVideoLearningCandidates,
  sharedVideoFileUrl,
  videoSummary,
  type SharedVideoSummary,

  type SharedVideoClip,
  type VideoTranscriptionStatus,
  type VideoLearningCandidate,
  type VideoSentence,
} from "../lib/localVideoLibrary";
import type { Item, View } from "../types";

type Setter = (view: View) => void;
type SelectedWord = { text: string; lemma: string; sentence: VideoSentence };
type VideoTranscriptionJob = { video_id: string; status: VideoTranscriptionStatus; error?: string | null; model?: string | null };

type ImportedVideoItem = Item & { import_result: "created" | "reused" };
type VideoImportItem = ImportedVideoItem | (Item & { import_result: "pending"; error?: string }) | {
  text: string;
  import_result: "failed" | "skipped";
  error?: string;
};
type VideoImportResult = {
  learning_set: { id: string };
  created_count: number;
  reused_count: number;
  failed_count: number;
  skipped_count: number;
  items: VideoImportItem[];
};

function importedSuccessfully(item: VideoImportItem): item is ImportedVideoItem {
  return item.import_result === "created" || item.import_result === "reused";
}

function normalizeLookupWord(word: string) {
  const normalized = word.toLocaleLowerCase().replace(/’/g, "'");
  const irregularContractions: Record<string, string> = {
    "can't": "cannot",
    "won't": "will not",
    "shan't": "shall not",
    "let's": "let us",
  };
  if (irregularContractions[normalized]) return irregularContractions[normalized];
  if (normalized.endsWith("n't")) return `${normalized.slice(0, -3)} not`;
  const contractionExpansions: Record<string, string> = {
    "'re": " are",
    "'ve": " have",
    "'ll": " will",
    "'d": " would",
    "'m": " am",
  };
  const suffix = Object.keys(contractionExpansions).find((ending) => normalized.endsWith(ending));
  if (suffix) return `${normalized.slice(0, -suffix.length)}${contractionExpansions[suffix]}`;
  if (/^(?:he|she|it|that|there|here|who|what|where|when|why|how)'s$/.test(normalized)) {
    return `${normalized.slice(0, -2)} is`;
  }
  return normalized.replace(/'s$/, "");
}

function normalizeLearningTerm(text: string) {
  return text.trim().toLocaleLowerCase().replace(/[’]/g, "'").split(/\s+/).map(normalizeLookupWord).join(" ");
}

function sentenceWords(
  sentence: VideoSentence,
  onSelect: (word: string, lemma: string) => void,
  learnedWords: Set<string>,
  learnedTokens: Set<string>,
) {
  const parts = sentence.text.match(/[A-Za-z]+(?:['’][A-Za-z]+)?|[^A-Za-z]+/g) || [sentence.text];
  const isWord = (part: string) => /^[A-Za-z]+(?:['’][A-Za-z]+)?$/.test(part);
  const phrases = [...learnedWords]
    .filter((term) => term.includes(" "))
    .sort((left, right) => right.split(/\s+/).length - left.split(/\s+/).length);
  const phraseAtIndex = new Map<number, { end: number; term: string }>();
  const claimedPartIndexes = new Set<number>();
  for (let start = 0; start < parts.length; start += 1) {
    if (!isWord(parts[start]) || claimedPartIndexes.has(start)) continue;
    for (const phrase of phrases) {
      const words = phrase.split(/\s+/);
      let cursor = start;
      let matches = true;
      for (let phraseIndex = 0; phraseIndex < words.length; phraseIndex += 1) {
        if (!parts[cursor] || !isWord(parts[cursor]) || normalizeLookupWord(parts[cursor]) !== words[phraseIndex]) {
          matches = false;
          break;
        }
        if (phraseIndex < words.length - 1) {
          if (!/^[\s-]+$/.test(parts[cursor + 1] || "") || !isWord(parts[cursor + 2] || "")) {
            matches = false;
            break;
          }
          cursor += 2;
        }
      }
      if (!matches || [...Array(cursor - start + 1).keys()].some((offset) => claimedPartIndexes.has(start + offset))) continue;
      phraseAtIndex.set(start, { end: cursor, term: phrase });
      for (let index = start; index <= cursor; index += 1) claimedPartIndexes.add(index);
      break;
    }
  }

  const result = [];
  for (let index = 0; index < parts.length;) {
    const phrase = phraseAtIndex.get(index);
    if (phrase) {
      const text = parts.slice(index, phrase.end + 1).join("");
      result.push(<button
        key={`${index}-${phrase.term}`}
        type="button"
        className="video-transcript-word is-learned is-learned-phrase"
        aria-label={`查询短语 ${text}`}
        onClick={() => onSelect(text, phrase.term)}
      >{text}</button>);
      index = phrase.end + 1;
      continue;
    }
    const part = parts[index];
    if (!isWord(part)) {
      result.push(<span key={`${index}-${part}`}>{part}</span>);
      index += 1;
      continue;
    }
    const lemma = normalizeLookupWord(part);
    const learned = learnedTokens.has(lemma);
    result.push(<button
      key={`${index}-${part}`}
      type="button"
      className={`video-transcript-word${learned ? " is-learned" : ""}`}
      aria-label={`查询 ${part}`}
      onClick={() => onSelect(part, lemma)}
    >{part}</button>);
    index += 1;
  }
  return result;
}

export function VideoLearningPage({ view, setView, flash }: { view: Extract<View, { name: "videos" }>; setView: Setter; flash: (message: string) => void }) {
  const [clips, setClips] = useState<SharedVideoSummary[]>([]);
  const [current, setCurrent] = useState<SharedVideoClip | null>(null);
  const [videoUrl, setVideoUrl] = useState("");
  const [activeSentenceId, setActiveSentenceId] = useState<string | null>(null);
  const [loopSentence, setLoopSentence] = useState(true);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [search, setSearch] = useState("");
  const [loadingLibrary, setLoadingLibrary] = useState(true);
  const [saving, setSaving] = useState(false);
  const [transcription, setTranscription] = useState<VideoTranscriptionJob>({ video_id: "", status: "idle" });
  const [lookupLoading, setLookupLoading] = useState(false);
  const [selectedWord, setSelectedWord] = useState<SelectedWord | null>(null);
  const [wordCardItem, setWordCardItem] = useState<Item | null>(null);
  const [videoTime, setVideoTime] = useState(0);
  const [videoDuration, setVideoDuration] = useState(0);
  const [videoError, setVideoError] = useState("");
  const [importCandidates, setImportCandidates] = useState<VideoLearningCandidate[]>([]);
  const [importPreviewClipId, setImportPreviewClipId] = useState<string | null>(null);
  const [importingCandidates, setImportingCandidates] = useState(false);
  const loopSentenceIdRef = useRef<string | null>(null);
  const resumeAtRef = useRef<{ clipId: string; startAt: number } | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const videoInputRef = useRef<HTMLInputElement | null>(null);
  const subtitleInputRef = useRef<HTMLInputElement | null>(null);
  const activeSentenceRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let active = true;
    Promise.all([listSharedVideoClips(), listLocalVideoClips().catch(() => [])])
      .then(async ([shared, localSummaries]) => {
        for (const summary of localSummaries) {
          if (shared.some((clip) => clip.id === summary.id)) {
            await deleteLocalVideoClip(summary.id);
            continue;
          }
          const local = await getLocalVideoClip(summary.id);
          if (!local) continue;
          try {
            const uploaded = await uploadSharedVideo(new File([local.video], local.fileName, { type: local.mimeType }), local.id);
            await updateSharedVideoClip(local);
            await deleteLocalVideoClip(local.id);
            shared = [videoSummary({ ...uploaded, sentences: local.sentences, learnedWords: local.learnedWords }), ...shared];
          } catch {
            // Preserve the local copy if the shared upload is unavailable.
          }
        }
        if (active) setClips(shared);
      })
      .catch((error) => { if (active) flash(error instanceof Error ? error.message : "本地视频库暂不可用"); })
      .finally(() => { if (active) setLoadingLibrary(false); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    setVideoUrl(current ? sharedVideoFileUrl(current.id) : "");
    setVideoTime(0);
    setVideoDuration(0);
    setActiveSentenceId(current?.sentences[0]?.id || null);
    loopSentenceIdRef.current = current?.sentences[0]?.id || null;
    setVideoError("");
  }, [current?.id]);

  useEffect(() => {
    if (activeSentenceId) {
      activeSentenceRef.current?.scrollIntoView({ block: "nearest", behavior: getMotionScrollBehavior() });
    }
  }, [activeSentenceId]);

  useEffect(() => {
    const resumeAt = resumeAtRef.current;
    const video = videoRef.current;
    if (!resumeAt || resumeAt.clipId !== current?.id || !video || video.readyState < 1) return;
    video.currentTime = resumeAt.startAt;
    resumeAtRef.current = null;
    video.play().catch(() => undefined);
  }, [current?.id, videoUrl, view.startAt]);

  const learnedWords = useMemo(() => new Set((current?.learnedWords || []).map(normalizeLearningTerm)), [current?.learnedWords]);
  const learnedTokens = useMemo(
    () => new Set([...learnedWords].filter((term) => !term.includes(" "))),
    [learnedWords],
  );
  const visibleSentences = useMemo(() => {
    const needle = search.trim().toLocaleLowerCase();
    if (!needle) return current?.sentences || [];
    return (current?.sentences || []).filter((sentence) => sentence.text.toLocaleLowerCase().includes(needle));
  }, [current?.sentences, search]);
  const activeSentenceIndex = (current?.sentences || []).findIndex((sentence) => sentence.id === activeSentenceId);

  async function refreshClips() {
    setClips(await listSharedVideoClips());
  }

  async function openClip(id: string) {
    try {
      const clip = await getSharedVideoClip(id);
      if (!clip) throw new Error("找不到共享视频");
      setCurrent(clip);
      setTranscription({ video_id: id, status: clip.transcriptionStatus || "idle", error: clip.transcriptionError });
      setSearch("");
      setSelectedWord(null);
      setImportCandidates([]);
      setImportPreviewClipId(null);
    } catch (error) {
      flash(error instanceof Error ? error.message : "视频打开失败");
    }
  }

  useEffect(() => {
    if (!view.clipId) return;
    resumeAtRef.current = { clipId: view.clipId, startAt: Math.max(0, view.startAt || 0) };
    void openClip(view.clipId);
  }, [view.clipId, view.startAt]);

  useEffect(() => {
    if (!current || !["queued", "running"].includes(transcription.status)) return;
    let active = true;
    let timer: number | undefined;
    const poll = async () => {
      try {
        const job = await request<VideoTranscriptionJob>(`/learning/video-library/${encodeURIComponent(current.id)}/transcription`);
        if (!active) return;
        if (job.status === "completed") {
          const clip = await getSharedVideoClip(current.id);
          if (active && clip) {
            setCurrent(clip);
            setClips(await listSharedVideoClips());
            setTranscription(job);
            const wordCount = prepareSubtitleWordPreview(clip);
            flash("字幕转录完成，提取 " + wordCount + " 个不重复单词；预览后可批量加入学习集");
          }
        } else if (job.status === "failed") {
          setTranscription(job);
          flash(job.error || "视频转录失败");
          setClips(await listSharedVideoClips());
        } else {
          setTranscription(job);
        }
      } catch (error) {
        if (active) flash(error instanceof Error ? error.message : "读取转录状态失败");
      } finally {
        if (active) timer = window.setTimeout(() => void poll(), 2000);
      }
    };
    void poll();
    return () => { active = false; window.clearTimeout(timer); };
  }, [current?.id, transcription.status]);

  async function transcribeCurrentVideo() {
    if (!current || transcription.status === "queued" || transcription.status === "running") return;
    setTranscription({ video_id: current.id, status: "queued" });
    try {
      const job = await request<VideoTranscriptionJob>(
        `/learning/video-library/${encodeURIComponent(current.id)}/transcription`,
        { method: "POST" },
      );
      setTranscription(job);
      await refreshClips();
      if (job.status === "completed") {
        const clip = await getSharedVideoClip(current.id);
        if (clip) {
          setCurrent(clip);
          const wordCount = prepareSubtitleWordPreview(clip);
          flash("字幕转录完成，提取 " + wordCount + " 个不重复单词；预览后可批量加入学习集");
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "无法开始视频转录";
      setTranscription({ video_id: current.id, status: "failed", error: message });
      flash(message);
    }
  }

  async function importVideo(file?: File) {
    if (!file) return;
    const accepted = file.type.startsWith("video/") || /\.(mp4|m4v|mov|webm)$/i.test(file.name);
    if (!accepted) {
      flash("请选择 MP4、M4V、MOV 或 WebM 视频");
      return;
    }
    setSaving(true);
    try {
      const clip = await uploadSharedVideo(file);
      setCurrent(clip);
      setTranscription({ video_id: clip.id, status: "idle" });
      setSearch("");
      setImportCandidates([]);
      setImportPreviewClipId(null);
      await refreshClips();
      flash("视频已上传到共享视频库，其他浏览器也可以打开");
    } catch (error) {
      flash(error instanceof Error ? error.message : "视频上传失败");
    } finally {
      setSaving(false);
      if (videoInputRef.current) videoInputRef.current.value = "";
    }
  }

  async function importSubtitles(file?: File) {
    if (!file || !current) return;
    setSaving(true);
    try {
      const sentences = parseSubtitleFile(await file.text());
      if (!sentences.length) throw new Error("没有读到带时间码的字幕，请选择 SRT 或 VTT 文件");
      const updated: SharedVideoClip = {
        ...current,
        sentences,
        updatedAt: new Date().toISOString(),
      };
      await updateSharedVideoClip(updated);
      setCurrent(updated);
      setTranscription({ video_id: updated.id, status: "completed" });
      await refreshClips();
      const wordCount = prepareSubtitleWordPreview(updated);
      flash(`已导入 ${sentences.length} 条字幕，提取 ${wordCount} 个不重复单词`);
    } catch (error) {
      flash(error instanceof Error ? error.message : "字幕导入失败");
    } finally {
      setSaving(false);
      if (subtitleInputRef.current) subtitleInputRef.current.value = "";
    }
  }

  async function removeClip(clip: SharedVideoSummary) {
    if (!window.confirm(`从共享视频库删除“${clip.title}”及其字幕？`)) return;
    try {
      await request<void>(`/learning/videos/${encodeURIComponent(clip.id)}/local-copy`, { method: "DELETE" }).catch(() => undefined);
      await deleteSharedVideoClip(clip.id);
      setClips((items) => items.filter((item) => item.id !== clip.id));
      if (current?.id === clip.id) setCurrent(null);
      flash("已从共享视频库删除");
    } catch (error) {
      flash(error instanceof Error ? error.message : "删除失败");
    }
  }

  async function saveCurrentClip(updated: SharedVideoClip) {
    await updateSharedVideoClip(updated);
    setCurrent(updated);
    await refreshClips();
  }

  function playSentence(sentence: VideoSentence) {
    const video = videoRef.current;
    if (!video) return;
    setActiveSentenceId(sentence.id);
    loopSentenceIdRef.current = sentence.id;
    video.currentTime = sentence.start;
    video.play().catch(() => setVideoError("浏览器未能播放这个视频格式"));
  }

  function playFullVideo() {
    const video = videoRef.current;
    if (!video) return;
    setLoopSentence(false);
    loopSentenceIdRef.current = null;
    video.currentTime = 0;
    video.play().catch(() => setVideoError("浏览器未能播放这个视频格式"));
  }

  function moveSentence(offset: number) {
    if (!current?.sentences.length) return;
    const nextIndex = Math.max(0, Math.min(current.sentences.length - 1, activeSentenceIndex + offset));
    playSentence(current.sentences[nextIndex]);
  }

  function updateVideoTime() {
    const video = videoRef.current;
    if (!video) return;
    setVideoTime(video.currentTime);
    if (!current?.sentences.length) return;

    const loopedSentence = current.sentences.find((sentence) => sentence.id === loopSentenceIdRef.current);
    if (loopSentence && loopedSentence && !video.paused &&
      video.currentTime >= loopedSentence.end - 0.35 && video.currentTime <= loopedSentence.end + 0.75) {
      video.currentTime = loopedSentence.start;
      setActiveSentenceId(loopedSentence.id);
      return;
    }

    const active = current.sentences.find((sentence) => video.currentTime >= sentence.start && video.currentTime < sentence.end);
    const activeId = active?.id || null;
    if (activeId !== activeSentenceId) setActiveSentenceId(activeId);
    loopSentenceIdRef.current = activeId;
  }

  function updateActiveSentenceFromSeek(time: number) {
    if (!current?.sentences.length) return;
    const active = current.sentences.find((sentence) => time >= sentence.start && time < sentence.end);
    const activeId = active?.id || null;
    setActiveSentenceId(activeId);
    loopSentenceIdRef.current = activeId;
  }

  async function importSelectedCandidates(candidates: VideoLearningCandidate[]) {
    if (!current || !candidates.length || importingCandidates) return;
    setImportingCandidates(true);
    try {
      const result = await request<VideoImportResult>("/learning/videos/import", {
        method: "POST",
        timeoutMs: Math.max(70_000, candidates.length * 70_000),
        body: JSON.stringify({
          video_id: current.id,
          title: current.title,
          items: candidates.map((candidate) => ({
            text: candidate.text,
            item_type: candidate.itemType,
            sentence: candidate.sentence.text,
            start_seconds: candidate.sentence.start,
          })),
        }),
      });
      const addedTerms = result.items.filter(importedSuccessfully).map((item) => normalizeLearningTerm(item.input_text || item.text));
      if (addedTerms.length) {
        await saveCurrentClip({
          ...current,
          learningSetId: result.learning_set.id,
          learnedWords: [...new Set([...current.learnedWords, ...addedTerms])],
          updatedAt: new Date().toISOString(),
        });
      }
      const added = new Set(addedTerms);
      const remaining = candidates.filter((candidate) => !added.has(normalizeLearningTerm(candidate.text)));
      setImportCandidates(remaining);
      if (!remaining.length) setImportPreviewClipId(null);
      const summary = `已加入视频学习集：新建 ${result.created_count} 项，复用 ${result.reused_count} 项`;
      flash(remaining.length
        ? `${summary}；${result.failed_count ? `失败 ${result.failed_count} 项` : `${remaining.length} 项未加入`}，已保留在预览中，可重试`
        : summary);
    } catch (error) {
      flash(error instanceof Error ? error.message : "批量加入学习失败");
    } finally {
      setImportingCandidates(false);
    }
  }

  function prepareSubtitleWordPreview(clip: SharedVideoClip): number {
    const candidates = extractVideoLearningCandidates(clip.sentences);
    setImportCandidates(candidates);
    setImportPreviewClipId(clip.id);
    return candidates.length;
  }

  function showSubtitleWordPreview() {
    if (!current) return;
    const wordCount = prepareSubtitleWordPreview(current);
    flash(wordCount
      ? "已提取 " + wordCount + " 个不重复单词，请预览后加入视频学习集"
      : "当前字幕没有识别到英文单词");
  }

  async function lookupWord(word: string, sentence: VideoSentence, lemma = normalizeLookupWord(word)) {
    setSelectedWord({ text: word, lemma, sentence });
    setLookupLoading(true);
    setWordCardItem(createWordCardPreview({
      text: lemma,
      item_type: lemma.includes(" ") ? "phrase" : "word",
      meaning_zh: "正在查询释义…",
    }));
    try {
      const result = await request<{ item?: Item | null; lookup?: Partial<Item> }>("/lookup", {
        method: "POST",
        timeoutMs: 60_000,
        body: JSON.stringify({ text: lemma }),
      });
      if (result.item) {
        setWordCardItem(result.item);
      } else {
        const lookup = result.lookup || {};
        setWordCardItem(createWordCardPreview({
          text: lemma,
          item_type: lookup.item_type || (lemma.includes(" ") ? "phrase" : "word"),
          meaning_zh: lookup.meaning_zh || "待补充释义",
          phonetic: lookup.phonetic || undefined,
          phonetic_parts: lookup.phonetic_parts || undefined,
          example_sentence: lookup.example_sentence || undefined,
          example_translation: lookup.example_translation || undefined,
        }));
      }
    } catch (error) {
      setWordCardItem(createWordCardPreview({
        text: lemma,
        item_type: lemma.includes(" ") ? "phrase" : "word",
        meaning_zh: "待补充释义",
      }));
      flash(error instanceof Error ? error.message : "查词失败");
    } finally {
      setLookupLoading(false);
    }
  }

  async function addWordToLearning() {
    if (!wordCardItem || !selectedWord || !current) return;
    setLookupLoading(true);
    try {
      const result = await request<VideoImportResult>("/learning/videos/import", {
        method: "POST",
        timeoutMs: 70_000,
        body: JSON.stringify({
          video_id: current.id,
          title: current.title,
          items: [{
            text: selectedWord.lemma,
            item_type: wordCardItem.item_type || "word",
            meaning_zh: wordCardItem.meaning_zh || undefined,
            phonetic: wordCardItem.phonetic || undefined,
            phonetic_parts: wordCardItem.phonetic_parts || undefined,
            sentence: selectedWord.sentence.text,
            start_seconds: selectedWord.sentence.start,
          }],
        }),
      });
      const imported = result.items[0];
      if (imported?.import_result === "pending") {
        setWordCardItem(imported);
        flash("请先在词卡确认该句中的词形，再加入视频学习集");
        return;
      }
      if (!imported || !importedSuccessfully(imported)) {
        const reason = imported?.error || "本条未加入视频学习集";
        throw new Error(`加入学习失败：${reason}，请重试`);
      }
      setWordCardItem(imported);
      await saveCurrentClip({
        ...current,
        learningSetId: result.learning_set.id,
        learnedWords: [...new Set([...current.learnedWords, normalizeLearningTerm(imported.input_text || imported.text)])],
        updatedAt: new Date().toISOString(),
      });
      flash(result.created_count ? "已加入视频学习集，并保存字幕例句" : "已复用原学习项，并保存视频语境");
    } catch (error) {
      flash(error instanceof Error ? error.message : "加入学习失败");
    } finally {
      setLookupLoading(false);
    }
  }

  return <section className="video-learning-page studio-enter-sequence">
    <header className="video-learning-heading">
      <div>
        <p className="video-learning-kicker"><Video size={15}/>视频学习</p>
        <h1>用英语播客练听力和词汇</h1>
        <p className="video-learning-subtitle">导入本地视频和字幕，逐句回放，在真实语境里查词并加入学习。</p>
      </div>
      <button type="button" className="video-upload-button" onClick={() => videoInputRef.current?.click()}>
        {saving ? <Loader2 className="spin" size={17}/> : <Plus size={18}/>}<span>导入本地视频</span>
      </button>
      <input ref={videoInputRef} className="video-file-input" type="file" accept="video/mp4,video/quicktime,video/webm,.mp4,.m4v,.mov,.webm" onChange={(event) => void importVideo(event.target.files?.[0])}/>
    </header>

    <div className="video-workbench">
      <aside className="video-library-panel card-spotlight">
        <div className="video-library-heading"><div><h2>我的视频</h2><span>{clips.length} 段</span></div><HardDrive size={17}/></div>
        {loadingLibrary ? <div className="video-library-empty"><Loader2 className="spin" size={18}/>读取本地视频库</div>
          : clips.length ? <div className="video-library-list">{clips.map((clip) => <article key={clip.id} className={`video-library-item${current?.id === clip.id ? " is-active" : ""}`}>
            <button type="button" className="video-library-open" onClick={() => void openClip(clip.id)}>
              <span className="video-library-thumb"><Video size={20}/></span>
              <span className="video-library-copy"><strong>{clip.title}</strong><small>{formatFileSize(clip.size)} · {clip.sentenceCount ? `${clip.sentenceCount} 条字幕` : clip.transcriptionStatus === "running" || clip.transcriptionStatus === "queued" ? "正在转录" : clip.transcriptionStatus === "failed" ? "转录失败" : "待添加字幕"}</small></span>
            </button>
            <button type="button" className="video-library-delete" aria-label={`删除 ${clip.title}`} title="从本地视频库删除" onClick={() => void removeClip(clip)}><Trash2 size={15}/></button>
          </article>)}</div>
          : <div className="video-library-empty"><FileVideo2 size={22}/><span>上传后，视频会保存在此学习服务中，可在其他浏览器访问。</span></div>}
        <div className="video-local-note"><HardDrive size={14}/><span>视频和字幕保存在学习服务的本地数据目录中。</span></div>
      </aside>

      <main className="video-player-column">
        {current ? <>
          <section key={current.id} className="video-player-card card-spotlight">
            <div className="video-player-topline"><div><span className="video-status-dot"/>本地素材</div><span>{current.fileName} · {formatFileSize(current.size)}</span></div>
            {videoUrl && <video
              ref={videoRef}
              className="video-player"
              src={videoUrl}
              controls
              playsInline
              onLoadedMetadata={(event) => {
                setVideoDuration(event.currentTarget.duration || 0);
                event.currentTarget.playbackRate = playbackRate;
                const resumeAt = resumeAtRef.current;
                if (resumeAt?.clipId === current.id) {
                  event.currentTarget.currentTime = resumeAt.startAt;
                  resumeAtRef.current = null;
                  event.currentTarget.play().catch(() => undefined);
                }
              }}
              onSeeking={(event) => updateActiveSentenceFromSeek(event.currentTarget.currentTime)}
              onTimeUpdate={updateVideoTime}
              onEnded={() => {
                const active = current.sentences.find((sentence) => sentence.id === activeSentenceId);
                if (loopSentence && active) playSentence(active);
              }}
              onError={() => setVideoError("浏览器无法解码这个视频。请尝试 MP4 (H.264) 或 WebM 格式。")}
            />}
            {videoError && <p className="video-error-note" role="alert">{videoError}</p>}
            <div className="video-player-controls">
              <div className="video-sentence-transport">
                <button type="button" aria-label="上一句" disabled={!current.sentences.length || activeSentenceIndex <= 0} onClick={() => moveSentence(-1)}>上一句</button>
                <button type="button" className="video-play-active" disabled={!current.sentences.length} onClick={() => {
                  const active = current.sentences.find((sentence) => sentence.id === activeSentenceId);
                  if (active) playSentence(active);
                }}><Play size={14}/>播放当前句</button>
                <button type="button" aria-label="下一句" disabled={!current.sentences.length || activeSentenceIndex < 0 || activeSentenceIndex >= current.sentences.length - 1} onClick={() => moveSentence(1)}>下一句</button>
                <button type="button" className="video-play-active" aria-label="从头播放完整视频" title="关闭循环并从头播放完整视频" onClick={playFullVideo}><Play size={14}/>完整播放</button>
              </div>
              <div className="video-playback-options">
                <button type="button" className={loopSentence ? "is-on" : ""} aria-pressed={loopSentence} onClick={() => setLoopSentence((value) => !value)}><Repeat2 size={15}/>循环当前句</button>
                <label>速度 <select aria-label="播放速度" value={playbackRate} onChange={(event) => {
                  const rate = Number(event.target.value);
                  setPlaybackRate(rate);
                  if (videoRef.current) videoRef.current.playbackRate = rate;
                }}><option value={0.75}>0.75x</option><option value={1}>1x</option><option value={1.25}>1.25x</option><option value={1.5}>1.5x</option></select></label>
              </div>
            </div>
            <div className="video-player-progress"><Clock3 size={14}/><span>{formatVideoTime(videoTime)}</span><ProgressMeter label="视频播放进度" value={videoTime} max={videoDuration} compact valueText={`${formatVideoTime(videoTime)} / ${formatVideoTime(videoDuration)}`} /><span>{formatVideoTime(videoDuration)}</span></div>
          </section>

          <section className="video-learning-stats">
            <div><span>字幕句子</span><strong>{current.sentences.length}</strong></div>
            <div><span>加入学习</span><strong>{current.learnedWords.length}</strong></div>
            <div><span>当前进度</span><strong>{videoDuration ? `${Math.round(videoTime / videoDuration * 100)}%` : "--"}</strong></div>
          </section>

        </> : <section className="video-first-import card-spotlight">
          <div className="video-first-icon"><Video size={27}/></div>
          <p className="video-learning-kicker">共享视频工作台</p>
          <h2>导入一段英语播客视频</h2>
          <p>视频会上传到学习服务，可在其他浏览器打开；字幕可导入文件，也可从视频音轨自动转录。</p>
          <button type="button" onClick={() => videoInputRef.current?.click()} disabled={saving}>{saving ? <Loader2 className="spin" size={17}/> : <Upload size={17}/>}选择视频文件</button>
          <small>支持 MP4、M4V、MOV、WebM。自动转录首次使用会下载 faster-whisper 模型。</small>
        </section>}
      </main>

      <section className={`card-spotlight video-transcript-panel${importPreviewClipId === current?.id ? " has-import-preview" : ""}`} aria-label="视频字幕">
        <header className="video-transcript-heading">
          <div><p>同步学习</p><h2>英文字幕</h2></div>
          {current && <div className="video-transcript-heading-actions">
            {current.sentences.length > 0 && <button type="button" className="video-subtitle-import video-subtitle-collect" title="提取整份字幕中的所有不重复单词" disabled={importingCandidates} onClick={showSubtitleWordPreview}>
              <Plus size={14}/><span>提取全部单词</span>
            </button>}
            <label className="video-subtitle-import" title="导入有时间码的字幕文件">
              <Captions size={16}/><span>{saving ? "保存中" : current.sentences.length ? "替换字幕" : "导入字幕"}</span>
              <input ref={subtitleInputRef} type="file" accept=".srt,.vtt,application/x-subrip,text/vtt" disabled={saving} onChange={(event) => void importSubtitles(event.target.files?.[0])}/>
            </label>
          </div>}
        </header>
        {current ? <>
          {importPreviewClipId === current.id && <section className="video-import-preview" aria-label="自动提取学习项预览">
            <header>
              <div><strong>字幕学习项预览</strong><span>共 {importCandidates.length} 项，默认全部选中；点 × 移除不想学的内容</span></div>
              <button type="button" onClick={() => { setImportCandidates([]); setImportPreviewClipId(null); }}>取消</button>
            </header>
            {importCandidates.length ? <div className="video-import-preview-list">
              {importCandidates.map((candidate, index) => <article key={`${candidate.text.toLocaleLowerCase()}-${candidate.sentence.id}-${index}`}>
                <div><span>单词</span><strong>{candidate.text}</strong><small>{formatVideoTime(candidate.sentence.start)} · {candidate.sentence.text}</small></div>
                <button type="button" aria-label={`移除 ${candidate.text}`} title="移除这项" onClick={() => setImportCandidates((items) => items.filter((_, itemIndex) => itemIndex !== index))}><X size={15}/></button>
              </article>)}
            </div> : <p className="video-import-preview-empty">没有识别到单词，或已移除全部项目。</p>}
            <footer><button type="button" disabled={!importCandidates.length || importingCandidates} onClick={() => void importSelectedCandidates(importCandidates)}>
              {importingCandidates ? <Loader2 className="spin" size={15}/> : <Plus size={15}/>}加入 {importCandidates.length} 项到视频学习集
            </button></footer>
          </section>}
          {current.sentences.length > 0 ? <>
            <label className="video-transcript-search"><Search size={15}/><input aria-label="搜索英文字幕" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="搜索字幕"/></label>
            <div className="video-transcript-list">
              {visibleSentences.map((sentence) => <div
                key={sentence.id}
                ref={sentence.id === activeSentenceId ? activeSentenceRef : null}
                className={`video-transcript-sentence${sentence.id === activeSentenceId ? " is-active" : ""}`}
              >
                <button type="button" className="video-sentence-time" onClick={() => playSentence(sentence)} aria-label={`从 ${formatVideoTime(sentence.start)} 播放`}>
                  {sentence.id === activeSentenceId ? <Play size={12} fill="currentColor"/> : <span>{formatVideoTime(sentence.start)}</span>}
                </button>
                <p>{sentenceWords(sentence, (word, lemma) => {
                  setActiveSentenceId(sentence.id);
                  loopSentenceIdRef.current = sentence.id;
                  void lookupWord(word, sentence, lemma);
                }, learnedWords, learnedTokens)}</p>
              </div>)}
              {!visibleSentences.length && <div className="video-transcript-no-results">没有匹配的字幕。</div>}
            </div>
            <footer className="video-transcript-footnote"><span className="video-learning-legend"/><span>已加入学习</span><span className="video-transcript-shortcut">点击时间可定位，点击单词可查义</span></footer>
          </> : <div className="video-transcript-empty">
            <div><Captions size={22}/></div>
            <h3>导入字幕开始逐句学习</h3>
            <p>没有字幕文件？可以从视频音轨自动转录；也可以导入 .srt 或 .vtt 文件。</p>
            <div className="video-transcript-actions">
              <button type="button" onClick={() => void transcribeCurrentVideo()} disabled={saving || transcription.status === "queued" || transcription.status === "running"}>
                {transcription.status === "queued" || transcription.status === "running" ? <Loader2 className="spin" size={16}/> : <Captions size={16}/>}
                {transcription.status === "queued" ? "排队中" : transcription.status === "running" ? "正在转录" : transcription.status === "failed" ? "重试自动转录" : "自动生成字幕"}
              </button>
              <button type="button" className="is-secondary" onClick={() => subtitleInputRef.current?.click()} disabled={saving}>选择字幕文件</button>
            </div>
            <small>{transcription.error || "首次转录会下载 faster-whisper 模型，耗时较长；完成后字幕会保存到共享视频库。"}</small>
          </div>}
        </> : <div className="video-transcript-no-video"><Captions size={23}/><span>选择一个本地视频后，字幕和学习内容会显示在这里。</span></div>}
      </section>
    </div>

    {selectedWord && wordCardItem && <WordCardModal
      item={wordCardItem}
      setView={setView}
      onClose={() => { setSelectedWord(null); setWordCardItem(null); }}
      onItemChange={(updated) => {
        setWordCardItem(updated);
        if (current && !updated.inflection_review && updated.video_contexts?.some((context) => context.video_id === current.id)
          && !current.learnedWords.includes(selectedWord.lemma)) {
          void saveCurrentClip({
            ...current,
            learnedWords: [...new Set([...current.learnedWords, normalizeLearningTerm(selectedWord.lemma)])],
            updatedAt: new Date().toISOString(),
          }).catch((error) => flash(error instanceof Error ? error.message : "视频学习标记保存失败"));
        }
      }}
      onOpenDetails={wordCardItem.id ? () => setView({ name: "detail", id: wordCardItem.id }) : undefined}
      context={{
        sentence: selectedWord.sentence.text,
        targetText: selectedWord.text,
        state: wordCardItem.id || learnedWords.has(selectedWord.lemma) ? "learning" : "unfamiliar",
        sourceType: "video",
        sourceId: current?.id || undefined,
      }}
      onPlayVideoContext={(videoContext) => setView({ name: "videos", clipId: videoContext.video_id, startAt: videoContext.start_seconds })}
      closeLabel="返回视频字幕"
      footer={<div className="video-word-actions">
        <UiButton variant="outline" onClick={() => { setSelectedWord(null); setWordCardItem(null); }}><X size={16}/>返回字幕</UiButton>
        {current && current.learnedWords.some((term) => normalizeLearningTerm(term) === normalizeLearningTerm(selectedWord?.lemma || wordCardItem.input_text || wordCardItem.text))
          ? <UiButton onClick={() => wordCardItem.id && setView({ name: "detail", id: wordCardItem.id })}><Check size={16}/>已在视频学习集</UiButton>
          : <UiButton disabled={lookupLoading || !current} onClick={() => void addWordToLearning()}><Plus size={16}/>{lookupLoading ? "加入中" : "加入视频学习集"}</UiButton>}
      </div>}
    />}
  </section>;
}
