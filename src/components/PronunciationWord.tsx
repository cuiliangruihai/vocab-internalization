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
  let letterIndex = 0;
  const tokens = (word.match(/\S+|\s+/gu) ?? []).map(text => {
    const startIndex = letterIndex;
    letterIndex += Array.from(text).length;
    return { text, startIndex, whitespace: /^\s+$/u.test(text) };
  });
  return <>
    <button type="button" className="pronunciation-word" data-playing={playing} data-loading={loading}
      aria-label={`${word}，点击播放发音`} aria-keyshortcuts={shortcut ? "R" : undefined} aria-busy={loading}
      title={shortcut ? "点击单词重播 · R" : "点击单词重播"} disabled={disabled || loading} onClick={onPlay}>
      <span aria-hidden="true">{tokens.map(token => token.whitespace ? token.text : <span key={token.startIndex} className="pronunciation-word__token">
        {Array.from(token.text).map((letter, index) => <span key={index}
          className="pronunciation-word__letter" style={{ "--letter-index": token.startIndex + index } as CSSProperties}>
          {letter}
        </span>)}
      </span>)}</span>
    </button>
    <span className="sr-only" role="status">{loading ? "正在查找发音" : playing ? "正在播放发音" : ""}</span>
  </>;
}

export function PronunciationWord(props: PronunciationWordProps) {
  return <h1 className="practice-prompt text-2xl font-black md:text-3xl"><PronunciationWordButton {...props} shortcut /></h1>;
}
