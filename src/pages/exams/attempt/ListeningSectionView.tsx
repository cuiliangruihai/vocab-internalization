import { LocalAudio } from "../../../components/LocalMedia";
import { useMemo, useRef, useState } from "react";
import { Gauge, Headphones, Pause, Play } from "lucide-react";
import { audioSegmentRange, formatAudioTime } from "../examsUtils";
import type { ExamAudioAsset, ExamAudioSegment, ExamAttempt } from "../../../types";
export type ListeningGroup = {
  key: string;
  section: "A" | "B" | "C";
  start_ms: number;
  end_ms: number;
  pieces: ExamAudioSegment[];
};
export function ListeningSectionView({ asset, mode, locked, playedMockSections, onMockPlay }: {
  asset?: ExamAudioAsset;
  mode: ExamAttempt["mode"];
  locked: boolean;
  playedMockSections: string[];
  onMockPlay: (scopeKey: string) => Promise<boolean>;
}) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playingKey, setPlayingKey] = useState<string | null>(null);
  const [currentMs, setCurrentMs] = useState(0);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [audioError, setAudioError] = useState("");
  const [startingFull, setStartingFull] = useState(false);
  const segments = asset?.segments || [];
  const groups = useMemo<ListeningGroup[]>(() => (["A", "B", "C"] as const).map((section) => {
    const pieces = segments.filter((item) => item.section === section && item.end_ms > item.start_ms);
    return {
      key: `section-${section}`,
      section,
      start_ms: pieces.length ? Math.min(...pieces.map((item) => item.start_ms)) : 0,
      end_ms: pieces.length ? Math.max(...pieces.map((item) => item.end_ms)) : 0,
      pieces,
    };
  }), [segments]);
  async function playRange(range: { key: string; start_ms: number; end_ms: number }) {
    const audio = audioRef.current;
    if (!audio || range.end_ms <= range.start_ms || (mode === "mock" && (locked || playedMockSections.includes(range.key)))) return;
    setAudioError("");
    if (mode === "mock" && !(await onMockPlay(range.key))) return;
    setPlayingKey(range.key);
    audio.currentTime = range.start_ms / 1000;
    audio.play().catch(() => setAudioError("真题音频播放失败，请检查浏览器的音频权限。"));
  }

  function pauseAudio() {
    audioRef.current?.pause();
    setPlayingKey(null);
  }

  function updatePosition() {
    const audio = audioRef.current;
    if (!audio) return;
    const nextMs = audio.currentTime * 1000;
    setCurrentMs(nextMs);
    const active = groups.flatMap((group) => [group, ...group.pieces]).find((item) => item.key === playingKey);
    if (active && nextMs >= active.end_ms - 180) {
      audio.pause();
      audio.currentTime = active.end_ms / 1000;
      setPlayingKey(null);
    }
  }

  function changeRate(value: number) {
    setPlaybackRate(value);
    if (audioRef.current) audioRef.current.playbackRate = value;
  }

  async function playFullRecording() {
    const audio = audioRef.current;
    if (!audio || locked || startingFull || playedMockSections.includes("full-audio")) return;
    setAudioError("");
    setStartingFull(true);
    try {
      audio.currentTime = 0;
      await audio.play();
      if (!(await onMockPlay("full-audio"))) audio.pause();
    } catch {
      setAudioError("录音播放失败，请检查设备的音频权限。");
    } finally { setStartingFull(false); }
  }

  if (!asset) {
    return <article className="exams-attempt-card exams-attempt-card--tinted"><div className="flex items-center gap-3 font-semibold text-ui-accent"><Headphones size={20} aria-hidden="true" />听力音频尚未就绪</div><p className="mt-3 text-sm text-ui-black/65">当前答卷没有可播放的真题音频，页面不会生成 TTS 或替换成其他音频。</p></article>;
  }

  const transcriptVisible = mode === "practice" || locked;
  const unsegmentedLocalAudio = asset.source_url?.startsWith("local:") && !segments.length;
  return (
    <article className="exams-attempt-card">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2"><Headphones size={18} aria-hidden="true" /><span className="font-semibold">{unsegmentedLocalAudio ? "本机听力录音" : "CET 真题原声音频"}</span></div>
          <p className="mt-1 text-xs text-ui-black/60">{unsegmentedLocalAudio ? mode === "mock" ? "模考：整段录音只能播放一次。" : "学习：可重复播放和调速。" : mode === "mock" ? "模考：每个 Section 只能播放一次，提交本节后显示原文。" : "学习：可重复播放、调速，并可随时查看中英文原文。"}</p>
        </div>
        {mode === "practice" && <label className="exams-speed-control"><Gauge size={14} aria-hidden="true" />倍速<select aria-label="听力播放倍速" value={playbackRate} onChange={(event) => changeRate(Number(event.target.value))}><option value={0.75}>0.75×</option><option value={1}>1.0×</option><option value={1.25}>1.25×</option><option value={1.5}>1.5×</option></select></label>}
      </div>
      <LocalAudio
        ref={audioRef}
        src={asset.audio_url}
        controls={mode === "practice"}
        preload="metadata"
        className="mt-4 w-full"
        onLoadedMetadata={(event) => { event.currentTarget.playbackRate = playbackRate; }}
        onTimeUpdate={updatePosition}
        onPlay={() => setPlayingKey((current) => current || "full-audio")}
        onPause={() => setPlayingKey(null)}
        onEnded={() => setPlayingKey(null)}
        onError={() => setAudioError("真题音频加载失败，请重新同步这份试卷的音频。")}
        aria-label="CET 真题听力音频"
      />
      {audioError && <p className="mt-3 border border-ui-black bg-ui-secondary p-3 text-sm font-black text-ui-accent">{audioError}</p>}
      {unsegmentedLocalAudio && mode === "mock" && <button type="button" onClick={() => void playFullRecording()} disabled={locked || startingFull || playedMockSections.includes("full-audio")} className="mt-4 border border-ui-black bg-white px-3 py-2 font-black disabled:opacity-45">{playedMockSections.includes("full-audio") ? "录音已播放" : startingFull ? "正在播放" : "播放完整录音"}</button>}
      {!unsegmentedLocalAudio && <div className="mt-5 grid gap-3 md:grid-cols-3">
        {groups.map((group) => {
          const available = group.end_ms > group.start_ms;
          const alreadyPlayed = mode === "mock" && playedMockSections.includes(group.key);
          const groupQuestions = group.pieces.filter((piece) => piece.question_start && piece.question_end);
          const questionRange = groupQuestions.length ? `第 ${Math.min(...groupQuestions.map((piece) => piece.question_start!))}–${Math.max(...groupQuestions.map((piece) => piece.question_end!))} 题` : "题目片段待同步";
          return (
            <div key={group.key} className={`border border-ui-black p-3 ${alreadyPlayed ? "bg-ui-muted" : "bg-ui-cream"}`}>
              <div className="flex items-center justify-between gap-2"><strong>Section {group.section}</strong><span className="text-xs font-bold">{questionRange}</span></div>
              <button type="button" onClick={() => playingKey === group.key ? pauseAudio() : playRange(group)} disabled={!available || alreadyPlayed || locked} className="mt-3 inline-flex w-full items-center justify-center gap-2 border border-ui-black bg-white px-3 py-2 text-sm font-black disabled:cursor-not-allowed disabled:opacity-45">
                {playingKey === group.key ? <Pause size={16} /> : <Play size={16} />}
                {alreadyPlayed ? "本节已播放" : available ? `${playingKey === group.key ? "暂停" : "播放"} Section ${group.section}` : "暂无分节时间标记"}
              </button>
              {mode === "practice" && group.pieces.length > 0 && <div className="mt-3 flex flex-wrap gap-1.5">{group.pieces.map((piece, pieceIndex) => <button key={piece.key} type="button" onClick={() => playingKey === piece.key ? pauseAudio() : playRange(piece)} className={`border border-ui-black px-2 py-1 text-[11px] font-black ${playingKey === piece.key ? "bg-ui-accent text-white" : "bg-white"}`} title={`${piece.label} · ${formatAudioTime(piece.start_ms)}–${formatAudioTime(piece.end_ms)}`}>{playingKey === piece.key ? "暂停" : audioSegmentRange(piece)}</button>)}</div>}
            </div>
          );
        })}
      </div>}
      <div className="mt-4 flex items-center justify-between gap-3 text-xs font-bold text-ui-black/55"><span>当前播放位置 {formatAudioTime(currentMs)}</span><span>{asset.format.toUpperCase()} · {formatAudioTime(asset.duration_ms)}</span></div>
      <div className="mt-5 border-t border-ui-black/10 pt-4">
        <div className="flex items-center justify-between gap-3"><h3 className="font-black">听力原文</h3><span className="text-xs font-bold text-ui-black/55">{transcriptVisible ? asset.transcript.length ? "可查看" : "来源未提供" : "提交本节后显示"}</span></div>
        {!transcriptVisible ? <p className="mt-3 bg-ui-cream p-3 text-sm font-bold text-ui-black/60">模考进行中隐藏原文，提交听力小节后解锁。</p> : asset.transcript.length ? <div className="mt-3 space-y-4">{asset.transcript.map((entry, index) => <div key={`${entry.piece_key}-${index}`} className="border border-ui-black bg-ui-cream p-3"><p className="font-serif text-sm font-bold leading-6">{entry.english.join(" ")}</p>{entry.chinese.length > 0 && <p className="mt-2 text-sm font-bold leading-6 text-ui-black/60">{entry.chinese.join(" ")}</p>}</div>)}</div> : <p className="mt-3 bg-ui-cream p-3 text-sm font-bold text-ui-black/60">本套真题来源暂未提供文字稿；可以继续使用真实音频练习。</p>}
      </div>
    </article>
  );
}
