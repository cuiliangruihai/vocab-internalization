import { StrictMode, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { YouTubeVideo, type YouTubeVideoHandle } from "../../../src/components/YouTubeVideo";

function YouTubeVideoFixture() {
  const player = useRef<YouTubeVideoHandle>(null);
  const [visible, setVisible] = useState(true);
  const [updates, setUpdates] = useState(0);
  const [error, setError] = useState("");
  const [ready, setReady] = useState(0);
  const [ended, setEnded] = useState(0);
  return <>
    <button onClick={() => player.current?.play(12)}>从十二秒播放</button>
    <button onClick={() => player.current?.pause()}>暂停</button>
    <button onClick={() => player.current?.setPlaybackRate(0.75)}>调整速度</button>
    <button onClick={() => setVisible(current => !current)}>{visible ? "卸载播放器" : "重新打开播放器"}</button>
    <output aria-label="已就绪次数">{ready}</output>
    <output aria-label="进度更新次数">{updates}</output>
    <output aria-label="播放结束次数">{ended}</output>
    {error && <p role="alert">{error}</p>}
    <div style={{ width: 360, aspectRatio: "16 / 9" }}>
      {visible && <YouTubeVideo ref={player} videoId="fLUtUkqYHnQ" title="测试演讲视频"
        onReady={() => { setReady(count => count + 1); setError(""); }}
        onTimeUpdate={() => setUpdates(count => count + 1)}
        onEnded={() => setEnded(count => count + 1)} onError={setError} />}
    </div>
  </>;
}

createRoot(document.getElementById("youtube-video-fixture")!).render(<StrictMode><YouTubeVideoFixture /></StrictMode>);
