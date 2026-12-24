import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";

export type YouTubeVideoHandle = {
  play: (start?: number) => void;
  pause: () => void;
  seekTo: (seconds: number) => void;
  setPlaybackRate: (rate: number) => void;
  scrollIntoView: (options?: ScrollIntoViewOptions) => void;
};

type Player = {
  playVideo: () => void;
  pauseVideo: () => void;
  seekTo: (seconds: number, allowSeekAhead: boolean) => void;
  setPlaybackRate: (rate: number) => void;
  getCurrentTime: () => number;
  getDuration: () => number;
  getIframe: () => HTMLIFrameElement;
  destroy: () => void;
};
type PlayerEvent = { target: Player; data?: number };
type YouTubeAPI = {
  Player: new (element: HTMLElement, options: {
    videoId: string;
    width: string;
    height: string;
    playerVars: { playsinline: number; origin?: string };
    events: {
      onReady: (event: PlayerEvent) => void;
      onStateChange: (event: PlayerEvent) => void;
      onError: (event: PlayerEvent) => void;
      onAutoplayBlocked: () => void;
    };
  }) => Player;
};

declare global {
  interface Window {
    YT?: YouTubeAPI;
    onYouTubeIframeAPIReady?: () => void;
  }
}

const scriptId = "vocab-youtube-iframe-api";
const loadTimeout = 15_000;
let apiLoading: Promise<YouTubeAPI> | undefined;

function loadYouTubeAPI(): Promise<YouTubeAPI> {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  if (apiLoading) return apiLoading;
  apiLoading = new Promise<YouTubeAPI>((resolve, reject) => {
    const previousReady = window.onYouTubeIframeAPIReady;
    const script = document.createElement("script");
    script.id = scriptId;
    script.src = "https://www.youtube.com/iframe_api";
    script.async = true;
    let settled = false;
    let timeout: number;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeout);
      script.removeEventListener("error", failed);
      if (window.onYouTubeIframeAPIReady === ready) window.onYouTubeIframeAPIReady = previousReady;
      if (error) { script.remove(); reject(error); }
      else if (window.YT?.Player) resolve(window.YT);
      else { script.remove(); reject(new Error("在线视频播放器未能初始化，请重新打开视频。")); }
    };
    const failed = () => finish(new Error("无法加载在线视频播放器，请检查网络或打开原视频。"));
    const ready = () => {
      try { previousReady?.(); } finally { finish(); }
    };
    window.onYouTubeIframeAPIReady = ready;
    script.addEventListener("error", failed);
    timeout = window.setTimeout(failed, loadTimeout);
    document.head.append(script);
  }).catch(error => {
    apiLoading = undefined;
    throw error;
  });
  return apiLoading;
}

function playerError(code?: number): string {
  if (code === 100) return "原视频已删除或设为私密，暂时无法播放。";
  if (code === 101 || code === 150 || code === 153) return "这个视频暂时不能在应用内播放，请打开原视频。";
  return "在线视频暂时无法播放，请检查网络或打开原视频。";
}

type Props = {
  videoId: string;
  title: string;
  onTimeUpdate: (time: number, duration: number) => void;
  onReady?: () => void;
  onError: (message: string) => void;
  onEnded?: () => void;
};

export const YouTubeVideo = forwardRef<YouTubeVideoHandle, Props>((props, ref) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const playerRef = useRef<Player | null>(null);
  const readyRef = useRef(false);
  const handlersRef = useRef(props);
  handlersRef.current = props;
  const commandRef = useRef({ videoId: props.videoId, start: undefined as number | undefined, playing: false, rate: 1 });
  if (commandRef.current.videoId !== props.videoId) {
    commandRef.current = { videoId: props.videoId, start: undefined, playing: false, rate: 1 };
  }

  useImperativeHandle(ref, () => ({
    play(start) {
      if (start !== undefined && Number.isFinite(start) && start >= 0) commandRef.current.start = start;
      commandRef.current.playing = true;
      if (!readyRef.current || !playerRef.current) return;
      if (commandRef.current.start !== undefined) {
        playerRef.current.seekTo(commandRef.current.start, true);
        commandRef.current.start = undefined;
      }
      playerRef.current.playVideo();
    },
    pause() {
      commandRef.current.playing = false;
      if (readyRef.current) playerRef.current?.pauseVideo();
    },
    seekTo(seconds) {
      if (!Number.isFinite(seconds) || seconds < 0) return;
      if (readyRef.current && playerRef.current) playerRef.current.seekTo(seconds, true);
      else commandRef.current.start = seconds;
    },
    setPlaybackRate(rate) {
      if (!Number.isFinite(rate) || rate <= 0) return;
      commandRef.current.rate = rate;
      if (readyRef.current) playerRef.current?.setPlaybackRate(rate);
    },
    scrollIntoView(options) { containerRef.current?.scrollIntoView(options); },
  }), []);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let disposed = false;
    let player: Player | undefined;
    let timer: number | undefined;
    let readyTimeout: number | undefined;
    readyRef.current = false;
    const stopTimer = () => { window.clearInterval(timer); timer = undefined; };
    const updateTime = () => {
      if (disposed || !readyRef.current || !playerRef.current) return;
      const time = playerRef.current.getCurrentTime();
      const duration = playerRef.current.getDuration();
      if (Number.isFinite(time) && Number.isFinite(duration)) handlersRef.current.onTimeUpdate(Math.max(0, time), Math.max(0, duration));
    };
    const fail = (message: string) => {
      if (disposed) return;
      stopTimer();
      window.clearTimeout(readyTimeout);
      handlersRef.current.onError(message);
    };
    if (!/^[A-Za-z0-9_-]{11}$/.test(props.videoId)) {
      fail("原视频编号无效，请重新导入演讲链接。");
      return;
    }
    const mount = document.createElement("div");
    container.append(mount);
    void loadYouTubeAPI().then(api => {
      if (disposed) return;
      readyTimeout = window.setTimeout(() => fail("在线视频加载超时，可以打开原视频继续。"), loadTimeout);
      player = new api.Player(mount, {
        videoId: props.videoId,
        width: "100%",
        height: "100%",
        playerVars: { playsinline: 1, ...(/^https?:$/.test(location.protocol) ? { origin: location.origin } : {}) },
        events: {
          onReady(event) {
            if (disposed) return;
            window.clearTimeout(readyTimeout);
            playerRef.current = event.target;
            readyRef.current = true;
            event.target.getIframe().title = handlersRef.current.title;
            event.target.getIframe().style.minHeight = "200px";
            event.target.setPlaybackRate(commandRef.current.rate);
            if (commandRef.current.start !== undefined) {
              event.target.seekTo(commandRef.current.start, true);
              commandRef.current.start = undefined;
            }
            if (commandRef.current.playing) event.target.playVideo();
            updateTime();
            handlersRef.current.onReady?.();
          },
          onStateChange(event) {
            if (disposed) return;
            stopTimer();
            updateTime();
            if (event.data === 1) timer = window.setInterval(updateTime, 250);
            else if (event.data === 0) handlersRef.current.onEnded?.();
          },
          onError(event) { fail(playerError(event.data)); },
          onAutoplayBlocked() { fail("请点击视频内的播放按钮开始播放。"); },
        },
      });
      playerRef.current = player;
    }).catch(error => fail(error instanceof Error ? error.message : "在线视频播放器加载失败。"));
    return () => {
      disposed = true;
      readyRef.current = false;
      stopTimer();
      window.clearTimeout(readyTimeout);
      playerRef.current = null;
      player?.destroy();
      container.replaceChildren();
    };
  }, [props.videoId]);

  useEffect(() => {
    if (readyRef.current && playerRef.current) playerRef.current.getIframe().title = props.title;
  }, [props.title]);

  return <div ref={containerRef} className="video-player video-youtube-player" style={{ minHeight: 200 }} />;
});
