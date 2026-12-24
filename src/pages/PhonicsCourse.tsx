import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, AudioLines, BookOpen, Volume2 } from "lucide-react";
import { request } from "../api/client";
import { CourseTaskAction } from "../components/CourseTasks";
import { playAudioUrl } from "../lib/audio";
import { localMediaResource } from "../lib/mediaResource";
import type { PronunciationAudio, PronunciationLookup, View } from "../types";
import { phonicsSources, phonicsStages, type PhonicsExample, type PhonicsTutorial } from "./phonics-lessons";
import { getPhoneticChartAudioUrl, phoneticChartGroups, phoneticChartSymbols, type PhoneticChartGroupId } from "./phonetic-symbols";
import "./phonics-course.css";
import "./phonetic-chart.css";

type PhonicsCourseView = Extract<View, { name: "courseLessons" | "courseLesson" }>;
type PronunciationAccent = "us" | "uk";
const phonicsTutorials = phonicsStages.flatMap((stage) => stage.tutorials);
const phonicsCoreStages = phonicsStages.filter((stage) => stage.isCore ?? (stage.id.startsWith("stage-") && stage.id !== "stage-0"));
const phonicsCoreTutorialCount = phonicsCoreStages.reduce((count, stage) => count + stage.tutorials.length, 0);
const phonicsTutorialById = new Map(phonicsTutorials.map((tutorial) => [tutorial.id, tutorial]));
const phonicsStageByTutorialId = new Map(phonicsStages.flatMap((stage) => stage.tutorials.map((tutorial) => [tutorial.id, stage] as const)));

function formatAccent(accent: string) {
  if (/us|american|美式/i.test(accent)) return "美式英语";
  if (/uk|gb|british|英式/i.test(accent)) return "英式英语";
  return accent;
}

function usePhonicsAudio() {
  const audioByWord = useRef(new Map<string, PronunciationAudio>());
  const requestSequence = useRef(0);
  const playbackController = useRef<AbortController | null>(null);
  const [loadingWord, setLoadingWord] = useState("");
  const [playingWord, setPlayingWord] = useState("");
  const [audioStatus, setAudioStatus] = useState("");
  const [activeRecording, setActiveRecording] = useState<PronunciationAudio | null>(null);

  useEffect(() => () => {
    requestSequence.current += 1;
    playbackController.current?.abort();
    if ("speechSynthesis" in window) window.speechSynthesis.cancel();
  }, []);

  function stopWord() {
    requestSequence.current += 1;
    playbackController.current?.abort();
    playbackController.current = null;
    setLoadingWord("");
    setPlayingWord("");
    setAudioStatus("");
    setActiveRecording(null);
    if (typeof window !== "undefined" && "speechSynthesis" in window) window.speechSynthesis.cancel();
  }

  async function playWord(word: string, preferredAccent: PronunciationAccent = "us") {
    playbackController.current?.abort();
    setPlayingWord("");
    setActiveRecording(null);
    const controller = new AbortController();
    playbackController.current = controller;
    const requestId = requestSequence.current + 1;
    requestSequence.current = requestId;
    setAudioStatus("");

    try {
      const localWord = word.toLowerCase();
      if (/^[a-z]+$/.test(localWord)) {
        const localAudioUrl = `/api/phonics-audio/words/w_${localWord}.mp3`;
        try {
          const localAudio = await fetch(localAudioUrl, { method: "HEAD", signal: controller.signal });
          if (requestSequence.current !== requestId) return;
          if (localAudio.ok) {
            setLoadingWord("");
            setAudioStatus("正在播放本地自然拼读录音。");
            const current = () => requestSequence.current === requestId && !controller.signal.aborted;
            await playAudioUrl(localAudioUrl, {
              signal: controller.signal,
              onPlayingChange: (playing) => {
                if (!current()) return;
                setPlayingWord(playing ? word : "");
                if (!playing) setAudioStatus("");
              },
              onError: () => { if (current()) setAudioStatus(`${word} 的本地发音播放失败，请重试。`); },
            });
            return;
          }
        } catch {
          if (controller.signal.aborted) return;
        }
      }

      const cacheKey = `${preferredAccent}:${word.toLowerCase()}`;
      let recording = audioByWord.current.get(cacheKey);
      if (!recording) {
        setLoadingWord(word);
        const result = await request<PronunciationLookup>(`/pronunciation?text=${encodeURIComponent(word)}`, { timeoutMs: 20_000 });
        if (requestSequence.current !== requestId) return;
        const accentPattern = preferredAccent === "uk"
          ? /(?:en[-_])?(?:uk|gb)|british|英式/i
          : /(?:en[-_])?us|american|美式/i;
        recording = result.phonetics.find((item) => accentPattern.test(item.accent));
        if (!recording) {
          const accentLabel = preferredAccent === "uk" ? "英式" : "美式";
          playDeviceVoice(word, requestId, controller, preferredAccent, `词典暂时没有 ${word} 的${accentLabel}录音。`);
          return;
        }
        audioByWord.current.set(cacheKey, recording);
      }

      if (requestSequence.current !== requestId) return;
      setLoadingWord("");
      setActiveRecording(recording);
      const current = () => requestSequence.current === requestId && !controller.signal.aborted;
      await playAudioUrl(recording.audio_url, {
        signal: controller.signal,
        onPlayingChange: (playing) => { if (current()) setPlayingWord(playing ? word : ""); },
        onError: () => { if (current()) setAudioStatus(`${word} 的发音播放失败，请重试。`); },
      });
    } catch (error) {
      if (requestSequence.current === requestId && !controller.signal.aborted) {
        playDeviceVoice(word, requestId, controller, preferredAccent, error instanceof Error ? error.message : "词典发音查询失败。");
      }
    } finally {
      if (requestSequence.current === requestId) setLoadingWord("");
    }
  }

  function playDeviceVoice(word: string, requestId: number, controller: AbortController, accent: PronunciationAccent, reason: string) {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) {
      setAudioStatus(`${reason} 当前浏览器没有可用的语音合成。`);
      return;
    }
    setActiveRecording(null);
    const accentLabel = accent === "uk" ? "英式" : "美式";
    setAudioStatus(`${reason} 正在使用设备${accentLabel}语音示范。`);
    const synthesis = window.speechSynthesis;
    synthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(word);
    const language = accent === "uk" ? "en-GB" : "en-US";
    utterance.lang = language;
    utterance.voice = synthesis.getVoices().find((voice) => voice.lang.toLowerCase() === language.toLowerCase()) ?? null;
    const current = () => requestSequence.current === requestId && !controller.signal.aborted;
    utterance.onstart = () => { if (current()) setPlayingWord(word); };
    utterance.onend = () => { if (current()) setPlayingWord(""); };
    utterance.onerror = () => {
      if (current()) {
        setPlayingWord("");
        setAudioStatus("设备语音播放失败，请检查浏览器的语音设置。");
      }
    };
    synthesis.speak(utterance);
  }

  return { playWord, stopWord, loadingWord, playingWord, audioStatus, activeRecording };
}

function usePhonemeAudio() {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const releaseResource = useRef<(() => void) | null>(null);
  const requestSequence = useRef(0);
  const [loadingSymbol, setLoadingSymbol] = useState("");
  const [playingSymbol, setPlayingSymbol] = useState("");
  const [audioStatus, setAudioStatus] = useState("");

  useEffect(() => () => {
    requestSequence.current += 1;
    releaseResource.current?.();
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.onplaying = null;
      audioRef.current.onended = null;
      audioRef.current.onerror = null;
    }
  }, []);

  function stopPhoneme() {
    requestSequence.current += 1;
    releaseResource.current?.();
    releaseResource.current = null;
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
      audioRef.current.onplaying = null;
      audioRef.current.onended = null;
      audioRef.current.onerror = null;
      audioRef.current = null;
    }
    setLoadingSymbol("");
    setPlayingSymbol("");
    setAudioStatus("");
  }

  async function playPhoneme(symbol: string) {
    stopPhoneme();
    const audioUrl = getPhoneticChartAudioUrl(symbol);
    if (!audioUrl) {
      setAudioStatus(`${symbol} 暂无单音素录音。`);
      return;
    }

    const requestId = requestSequence.current + 1;
    requestSequence.current = requestId;
    let resource: Awaited<ReturnType<typeof localMediaResource>>;
    try { resource = await localMediaResource(audioUrl); }
    catch {
      if (requestSequence.current === requestId) setAudioStatus(`${symbol} 的单音素录音暂时无法播放。`);
      return;
    }
    if (requestSequence.current !== requestId) { resource.release(); return; }
    releaseResource.current = resource.release;
    const audio = new Audio(resource.url);
    audio.preload = "auto";
    audioRef.current = audio;
    setLoadingSymbol(symbol);
    setAudioStatus("");
    const isCurrent = () => requestSequence.current === requestId;
    audio.onplaying = () => {
      if (!isCurrent()) return;
      setLoadingSymbol("");
      setPlayingSymbol(symbol);
    };
    audio.onended = () => {
      if (!isCurrent()) return;
      setPlayingSymbol("");
    };
    audio.onerror = () => {
      if (!isCurrent()) return;
      setLoadingSymbol("");
      setPlayingSymbol("");
      setAudioStatus(`${symbol} 的单音素录音暂时无法播放，请检查网络后重试。`);
    };

    try {
      await audio.play();
    } catch {
      if (!isCurrent()) return;
      setLoadingSymbol("");
      setPlayingSymbol("");
      setAudioStatus(`${symbol} 的单音素录音暂时无法播放，请检查网络后重试。`);
    }
  }

  return { playPhoneme, stopPhoneme, loadingSymbol, playingSymbol, audioStatus };
}

function AudioButton({
  word,
  label,
  playWord,
  loadingWord,
  playingWord,
  accent = "us",
}: {
  word: string;
  label: string;
  playWord: (word: string, accent?: PronunciationAccent) => Promise<void>;
  loadingWord: string;
  playingWord: string;
  accent?: PronunciationAccent;
}) {
  const loading = loadingWord === word;
  const playing = playingWord === word;
  return (
    <button
      type="button"
      className="course-phonics-audio-button"
      aria-label={`${label}，${loading ? "正在查询" : playing ? "正在播放" : "播放发音示范"}`}
      aria-busy={loading}
      disabled={Boolean(loadingWord)}
      onClick={() => void playWord(word, accent)}
    >
      <Volume2 size={15} aria-hidden="true" />
      <span>{loading ? "查询中…" : playing ? "播放中…" : label}</span>
    </button>
  );
}

function PhonemeAudioButton({
  symbol,
  playPhoneme,
  loadingSymbol,
  playingSymbol,
}: {
  symbol: string;
  playPhoneme: (symbol: string) => Promise<void>;
  loadingSymbol: string;
  playingSymbol: string;
}) {
  const loading = loadingSymbol === symbol;
  const playing = playingSymbol === symbol;
  return (
    <button
      type="button"
      className="course-phonics-audio-button"
      aria-label={`${symbol}，${loading ? "正在加载单音素录音" : playing ? "正在播放单音素录音" : "播放单音素录音"}`}
      aria-busy={loading}
      disabled={Boolean(loadingSymbol)}
      onClick={() => void playPhoneme(symbol)}
    >
      <Volume2 size={15} aria-hidden="true" />
      <span>{loading ? "加载中…" : playing ? "音素播放中…" : "听音素"}</span>
    </button>
  );
}

function SoundBreakdown({ example }: { example: PhonicsExample }) {
  return (
    <div className="course-phonics-sound-breakdown" lang="en">
      {example.parts.map((part, index) => (
        <span className="course-phonics-sound-part" key={`${part.spelling}-${index}`}>
          <strong>{part.spelling}</strong>
          <small>{part.sound}</small>
        </span>
      ))}
      <span className="course-phonics-sound-arrow" aria-hidden="true">→</span>
      <strong className="course-phonics-example-word">{example.word}</strong>
      <span className="course-phonics-example-ipa">{example.ipa}</span>
    </div>
  );
}

type PhoneticChartFilter = "all" | "vowels" | "consonants" | PhoneticChartGroupId;

const phoneticChartFilters: Array<{ id: PhoneticChartFilter; label: string }> = [
  { id: "all", label: "全部" },
  { id: "vowels", label: "元音" },
  { id: "shortVowels", label: "短元音" },
  { id: "longVowels", label: "长元音" },
  { id: "diphthongs", label: "双元音" },
  { id: "consonants", label: "辅音" },
  { id: "plosives", label: "爆破音" },
  { id: "fricatives", label: "摩擦音" },
  { id: "affricates", label: "破擦音" },
  { id: "nasals", label: "鼻音" },
  { id: "approximants", label: "近音" },
];

const phoneticChartGroupById = new Map(phoneticChartGroups.map((group) => [group.id, group] as const));

function matchesPhoneticChartFilter(groupId: PhoneticChartGroupId, filter: PhoneticChartFilter) {
  if (filter === "all") return true;
  const group = phoneticChartGroupById.get(groupId);
  if (!group) return false;
  if (filter === "vowels" || filter === "consonants") return group.kind === (filter === "vowels" ? "vowel" : "consonant");
  return groupId === filter;
}

export function PhoneticChart({ setView }: { setView: (view: View) => void }) {
  const { playWord, stopWord, loadingWord, playingWord, audioStatus, activeRecording } = usePhonicsAudio();
  const { playPhoneme, stopPhoneme, loadingSymbol, playingSymbol, audioStatus: phonemeAudioStatus } = usePhonemeAudio();
  const [filter, setFilter] = useState<PhoneticChartFilter>("all");
  const visibleGroups = phoneticChartGroups.filter((group) => matchesPhoneticChartFilter(group.id, filter));
  const visibleCount = phoneticChartSymbols.filter((entry) => matchesPhoneticChartFilter(entry.group, filter)).length;
  const vowelCount = phoneticChartSymbols.filter((entry) => phoneticChartGroupById.get(entry.group)?.kind === "vowel").length;
  const consonantCount = phoneticChartSymbols.length - vowelCount;
  const playChartWord = (word: string, accent?: PronunciationAccent) => {
    stopPhoneme();
    return playWord(word, accent);
  };
  const playChartPhoneme = (symbol: string) => {
    stopWord();
    return playPhoneme(symbol);
  };

  return (
    <div className="course-page course-phonetic-chart">
      <button type="button" className="course-back-link" onClick={() => setView({ name: "courses" })}>
        <ArrowLeft size={17} aria-hidden="true" />
        <span>返回课程</span>
      </button>
      <header className="course-page-heading course-page-heading--lessons">
        <p className="course-eyebrow">发音参考</p>
        <h1>DJ 音标图表</h1>
        <p>每个音标都能单独听音素、听例词，并展开对应的口型提示和跟读步骤。</p>
      </header>
      <CourseTaskAction courseId="phonetic-chart" lessonId="chart" setView={setView} />

      <div className="course-phonetic-summary" aria-label={`${vowelCount} 个元音，${consonantCount} 个辅音`}>
        <span><strong>{vowelCount}</strong> 个元音</span>
        <span><strong>{consonantCount}</strong> 个辅音</span>
        <span><strong>{phoneticChartSymbols.length}</strong> 个音标</span>
      </div>

      <div className="course-phonetic-filters" role="group" aria-label="按发音类别筛选">
        {phoneticChartFilters.map((option) => (
          <button
            type="button"
            key={option.id}
            aria-pressed={filter === option.id}
            onClick={() => setFilter(option.id)}
          >
            {option.label}
          </button>
        ))}
      </div>

      <p className="course-phonetic-result-count" role="status" aria-live="polite">显示 {visibleCount} 个音标</p>
      <div className="course-phonetic-groups">
        {visibleGroups.map((group) => {
          const entries = phoneticChartSymbols.filter((entry) => entry.group === group.id);
          return (
            <section className="course-phonetic-group" key={group.id} aria-labelledby={`phonetic-group-${group.id}`}>
              <header className="course-phonetic-group-heading">
                <h2 id={`phonetic-group-${group.id}`}>{group.label}</h2>
                <span>{entries.length} 个</span>
              </header>
              <div className="course-phonetic-grid">
                {entries.map((entry) => {
                  const spellingIndex = entry.example.word.toLowerCase().indexOf(entry.example.spelling.toLowerCase());
                  const spellingEnd = spellingIndex + entry.example.spelling.length;
                  return (
                    <article className="course-phonetic-card" key={entry.symbol} aria-label={`${entry.symbol}，例词 ${entry.example.word}`}>
                      <div className="course-phonetic-card-heading">
                        <h3 lang="en">{entry.symbol}</h3>
                        <span>{group.kind === "vowel" ? "元音" : "辅音"}</span>
                      </div>
                      <p className="course-phonetic-example" lang="en">
                        <span className="course-phonetic-example-word">
                          {spellingIndex < 0 ? entry.example.word : (
                            <>
                              {entry.example.word.slice(0, spellingIndex)}
                              <mark>{entry.example.word.slice(spellingIndex, spellingEnd)}</mark>
                              {entry.example.word.slice(spellingEnd)}
                            </>
                          )}
                        </span>
                        <span>{entry.example.ipa}</span>
                      </p>
                      <p className="course-phonetic-spelling">字母或组合：<strong lang="en">{entry.example.spelling}</strong></p>
                      <p className="course-phonetic-tip">{entry.tip}</p>
                      <div className="course-phonetic-actions">
                        <PhonemeAudioButton
                          symbol={entry.symbol}
                          playPhoneme={playChartPhoneme}
                          loadingSymbol={loadingSymbol}
                          playingSymbol={playingSymbol}
                        />
                        <AudioButton
                          word={entry.example.word}
                          label={`播放例词 ${entry.example.word}`}
                          playWord={playChartWord}
                          loadingWord={loadingWord}
                          playingWord={playingWord}
                          accent="uk"
                        />
                      </div>
                      <details className="course-phonetic-study">
                        <summary><BookOpen size={14} aria-hidden="true" />学习这个音</summary>
                        <ol>
                          <li>点“听音素”，先记住这个音单独发出来的声音。</li>
                          <li>调整口型：{entry.tip}</li>
                          <li>再听“播放例词”并跟读 <span lang="en">{entry.example.word}</span>，留意标色的 <span lang="en">{entry.example.spelling}</span> 对应这个音。</li>
                        </ol>
                      </details>
                    </article>
                  );
                })}
              </div>
            </section>
          );
        })}
      </div>

      <p className="course-phonetic-audio-status" role="status" aria-live="polite">{phonemeAudioStatus || audioStatus || " "}</p>
      {activeRecording && (
        <p className="course-phonetic-attribution">
          <span>当前录音：</span>
          {activeRecording.speaker && <span>{activeRecording.speaker} · </span>}
          {activeRecording.accent && <span>{formatAccent(activeRecording.accent)} · </span>}
          {activeRecording.source_url && <a href={activeRecording.source_url} target="_blank" rel="noreferrer">音频来源</a>}
          {activeRecording.source_url && activeRecording.license_url && <span> · </span>}
          {activeRecording.license_url && <a href={activeRecording.license_url} target="_blank" rel="noreferrer">{activeRecording.license_name || "许可信息"}</a>}
        </p>
      )}

      <details className="course-tutorial-sources course-phonetic-sources">
        <summary>数据来源与读音说明</summary>
        <ul>
          <li><a href="https://www.pindushu.com/phonetic-symbols" target="_blank" rel="noreferrer">拼读树 · DJ 音标目录</a></li>
          <li><a href="https://dictionary.cambridge.org/help/phonetics.html" target="_blank" rel="noreferrer">Cambridge Dictionary · Pronunciation symbols</a></li>
        </ul>
        <p>音标符号和分类参照拼读树的公开目录。例词、拼写提示和发音说明由本地整理。不同英式口音在部分元音和词尾 r 上会有差异。</p>
        <p>单音素录音来自拼读树，已下载到本机缓存并由本地 API 播放；例词使用词典录音并显示来源和许可，找不到英式录音时会尝试使用设备语音。</p>
      </details>
    </div>
  );
}

function PhonicsTutorialList({
  tutorials,
  view,
  setView,
}: {
  tutorials: PhonicsTutorial[];
  view: PhonicsCourseView;
  setView: (view: View) => void;
}) {
  return (
    <ol className="course-lesson-list" aria-label={`${tutorials[0]?.mode ?? "自然拼读"}教程`}>
      {tutorials.map((tutorial, index) => {
        const titleId = `phonics-lesson-title-${tutorial.id}`;
        const summaryId = `phonics-lesson-summary-${tutorial.id}`;
        const accessId = `phonics-lesson-access-${tutorial.id}`;
        return (
          <li key={tutorial.id}>
            <button
              type="button"
              className="course-lesson-link"
              aria-labelledby={titleId}
              aria-describedby={`${summaryId} ${accessId}`}
              onClick={() => setView({ name: "courseLesson", courseId: view.courseId, lessonId: tutorial.id })}
            >
              <span className="course-lesson-index" aria-hidden="true">{String(index + 1).padStart(2, "0")}</span>
              <span className="course-lesson-copy">
                <span id={titleId} className="course-lesson-title">{tutorial.title}</span>
                <span id={summaryId} className="course-lesson-summary">{tutorial.summary}</span>
                <span id={accessId} className="course-lesson-relation">{tutorial.canSkip ? "可跳过" : "可直接打开"}</span>
              </span>
              <ArrowRight className="course-lesson-arrow" size={18} aria-hidden="true" />
            </button>
            <CourseTaskAction courseId={view.courseId} lessonId={tutorial.id} compact />
          </li>
        );
      })}
    </ol>
  );
}

export function PhonicsCourse({ view, setView }: { view: PhonicsCourseView; setView: (view: View) => void }) {
  const { playWord, loadingWord, playingWord, audioStatus, activeRecording } = usePhonicsAudio();

  if (view.name === "courseLessons") {
    return (
      <div className="course-page course-page--lessons">
        <button type="button" className="course-back-link" onClick={() => setView({ name: "courses" })}>
          <ArrowLeft size={17} aria-hidden="true" />
          <span>全部课程</span>
        </button>
        <header className="course-page-heading course-page-heading--lessons">
          <p className="course-eyebrow">教程目录</p>
          <h1>自然拼读</h1>
          <p>覆盖成人自然拼读体系的 5 个进阶阶段、{phonicsCoreTutorialCount} 个核心单元，并包含起步导引，共 {phonicsTutorials.length} 篇。每篇都能直接打开；已熟悉的基础内容可以跳过。</p>
        </header>
        <div className="course-learning-stages" aria-label="自然拼读学习路径">
          {phonicsStages.map((stage) => {
            const modes = [...new Set(stage.tutorials.map((tutorial) => tutorial.mode))];
            return (
              <section className="course-learning-stage" key={stage.id} aria-labelledby={`course-stage-${stage.id}`}>
                <header className="course-learning-stage-heading">
                  <span className="course-stage-number" aria-hidden="true">{stage.displayCode}</span>
                  <div>
                    <h2 id={`course-stage-${stage.id}`}>{stage.title}</h2>
                    <p>{stage.description}</p>
                  </div>
                </header>
                {modes.map((mode) => {
                  const tutorials = stage.tutorials.filter((tutorial) => tutorial.mode === mode);
                  const categoryId = `phonics-mode-${stage.id}-${mode}`;
                  return (
                    <section className="course-lesson-category" key={mode} aria-labelledby={categoryId}>
                      <header className="course-lesson-category-heading">
                        <h3 id={categoryId}>{mode}</h3>
                      </header>
                      <PhonicsTutorialList tutorials={tutorials} view={view} setView={setView} />
                    </section>
                  );
                })}
              </section>
            );
          })}
        </div>
        <details className="course-tutorial-sources course-phonics-directory-sources">
          <summary>课程范围参考</summary>
          <ul>{phonicsSources.map((source) => <li key={source.href}><a href={source.href} target="_blank" rel="noreferrer">{source.label}</a></li>)}</ul>
          <p>课程范围依据拼读树公开的七级目录整理；本站重新编写讲解、例词拆分和学习提示，不复刻源站教材原文。课程音标与例词主要采用英式英语。</p>
        </details>
      </div>
    );
  }

  const tutorialIndex = phonicsTutorials.findIndex((tutorial) => tutorial.id === view.lessonId);
  const tutorial = phonicsTutorialById.get(view.lessonId);
  const stage = phonicsStageByTutorialId.get(view.lessonId);
  if (!tutorial || !stage || tutorialIndex < 0) {
    return <PhonicsCourse view={{ name: "courseLessons", courseId: view.courseId }} setView={setView} />;
  }

  const previous = phonicsTutorials[tutorialIndex - 1];
  const next = phonicsTutorials[tutorialIndex + 1];

  return (
    <div className="course-page course-page--reader">
      <button type="button" className="course-back-link" onClick={() => setView({ name: "courseLessons", courseId: view.courseId })}>
        <ArrowLeft size={17} aria-hidden="true" />
        <span>返回教程列表</span>
      </button>
      <article className="course-reader course-tutorial-card course-phonics-reader" aria-labelledby="course-lesson-title">
        <header className="course-tutorial-card-heading">
          <div className="course-tutorial-card-meta">
            <span className="course-eyebrow">{stage.title} · {tutorial.mode}</span>
            <span className="course-tutorial-card-meta-detail">{tutorialIndex + 1} / {phonicsTutorials.length} · {tutorial.canSkip ? "可跳过" : "可直接打开"}</span>
          </div>
          <div className="course-tutorial-card-lead course-tutorial-card-lead--overview">
            <div className="course-tutorial-card-copy">
              <h1 id="course-lesson-title">{tutorial.title}</h1>
              <p>{tutorial.explanation}</p>
            </div>
          </div>
          <section className="course-phonics-target" aria-label="目标音发音示范">
            <div>
              <span className="course-phonics-target-label">目标音</span>
              <strong lang="en">{tutorial.targetSound.ipa}</strong>
              <small>在 <span lang="en">{tutorial.targetSound.word}</span> 中聆听</small>
            </div>
            <AudioButton
              word={tutorial.targetSound.word}
              label={`听目标音 · ${tutorial.targetSound.word}`}
              playWord={playWord}
              loadingWord={loadingWord}
              playingWord={playingWord}
              accent="uk"
            />
          </section>
        </header>

        <section className="course-phonics-examples" aria-label="英文例词">
          {tutorial.examples.map((example) => (
            <div className="course-phonics-example" key={example.word}>
              <SoundBreakdown example={example} />
              <p>{example.meaning}</p>
              <AudioButton
                word={example.word}
                label={`播放 ${example.word}`}
                playWord={playWord}
                loadingWord={loadingWord}
                playingWord={playingWord}
                accent="uk"
              />
            </div>
          ))}
        </section>

        {tutorial.blendDemo && (
          <section className="course-phonics-blend" aria-labelledby="course-phonics-blend-title">
            <div className="course-phonics-blend-heading">
              <span className="course-phonics-blend-icon" aria-hidden="true"><AudioLines size={18} /></span>
              <div>
                <h2 id="course-phonics-blend-title">拼合示范</h2>
                <p>{tutorial.blendDemo.meaning}</p>
              </div>
            </div>
            <SoundBreakdown example={tutorial.blendDemo} />
            <AudioButton
              word={tutorial.blendDemo.word}
              label={`播放拼合结果 ${tutorial.blendDemo.word}`}
              playWord={playWord}
              loadingWord={loadingWord}
              playingWord={playingWord}
              accent="uk"
            />
          </section>
        )}

        {tutorial.note && <aside className="course-tutorial-note course-phonics-note"><p>{tutorial.note}</p></aside>}
        <p className="course-phonics-audio-status" role="status" aria-live="polite">{audioStatus || " "}</p>
        {activeRecording && (
          <p className="course-phonics-attribution">
            <span>当前录音：</span>
            {activeRecording.speaker && <span>{activeRecording.speaker} · </span>}
            {activeRecording.accent && <span>{formatAccent(activeRecording.accent)} · </span>}
            {activeRecording.source_url && <a href={activeRecording.source_url} target="_blank" rel="noreferrer">音频来源</a>}
            {activeRecording.source_url && activeRecording.license_url && <span> · </span>}
            {activeRecording.license_url && <a href={activeRecording.license_url} target="_blank" rel="noreferrer">{activeRecording.license_name || "许可信息"}</a>}
          </p>
        )}

        <details className="course-tutorial-sources">
          <summary>参考资料</summary>
          <ul>{phonicsSources.map((source) => <li key={source.href}><a href={source.href} target="_blank" rel="noreferrer">{source.label}</a></li>)}</ul>
          <p>课程例词优先使用本地拼读树录音；本地未收录时查询词典。音标以英式英语为主，词典没有英式录音时会改用设备英式语音。国际音标用于辅助标注，不要求先学完整音标体系。</p>
          <p>“目标音”按钮播放含目标音的例词；“拼合示范”按图示顺序呈现合成后的完整单词。</p>
        </details>

        <CourseTaskAction courseId={view.courseId} lessonId={tutorial.id} setView={setView} />
        <nav className="course-reader-navigation" aria-label="教程导航">
          <button type="button" className="course-step-button" disabled={!previous} onClick={() => previous && setView({ name: "courseLesson", courseId: view.courseId, lessonId: previous.id })}>
            <ArrowLeft size={17} aria-hidden="true" />
            <span>上一篇</span>
          </button>
          <button type="button" className="course-step-button" disabled={!next} onClick={() => next && setView({ name: "courseLesson", courseId: view.courseId, lessonId: next.id })}>
            <span>下一篇</span>
            <ArrowRight size={17} aria-hidden="true" />
          </button>
        </nav>
      </article>
    </div>
  );
}
