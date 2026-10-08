import type { CSSProperties } from "react";
import "./pronunciation-word.css";

type PronunciationWordProps = {
  word: string;
  playing: boolean;
  loading: boolean;
  disabled: boolean;
  onPlay: () => void;
};

export function PronunciationWordButton({ word, playing, loading, disabled, onPlay, shortcut = false }: PronunciationWordProps & { shortcut?: boolean }) {
  return <>
    <button type="button" className="pronunciation-word" data-playing={playing} data-loading={loading}
      aria-label={`${word}，点击播放发音`} aria-keyshortcuts={shortcut ? "R" : undefined} aria-busy={loading}
      title={shortcut ? "点击单词重播 · R" : "点击单词重播"} disabled={disabled || loading} onClick={onPlay}>
      <span aria-hidden="true">{Array.from(word).map((letter, index) => <span key={index}
        className="pronunciation-word__letter" style={{ "--letter-index": index } as CSSProperties}>
        {letter === " " ? "\u00a0" : letter}
      </span>)}</span>
    </button>
    <span className="sr-only" role="status">{loading ? "正在查找发音" : playing ? "正在播放发音" : ""}</span>
  </>;
}

export function PronunciationWord(props: PronunciationWordProps) {
  return <h1 className="practice-prompt text-2xl font-black md:text-3xl"><PronunciationWordButton {...props} shortcut /></h1>;
}
