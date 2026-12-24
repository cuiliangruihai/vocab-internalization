import { localMediaResource } from "./mediaResource";

let activeAudio: HTMLAudioElement | null = null;

export function pauseAudioPlayback() {
  activeAudio?.pause();
  window.speechSynthesis?.cancel();
}

export type AudioPlaybackOptions = {
  signal?: AbortSignal;
  onPlayingChange?: (playing: boolean) => void;
  onError?: () => void;
};

export interface DeviceSpeechPlayer {
  play(text: string, options: AudioPlaybackOptions): Promise<void>;
  stop(): Promise<void>;
}

let deviceSpeech: DeviceSpeechPlayer | null = null;

export function registerDeviceSpeech(player: DeviceSpeechPlayer) {
  deviceSpeech = player;
}

export async function playAudioUrl(url: string, options: AudioPlaybackOptions = {}) {
  if (options.signal?.aborted) return;
  activeAudio?.pause();
  if (activeAudio) activeAudio.currentTime = 0;
  if (url.startsWith("vocab-speech:")) {
    if (!deviceSpeech) throw new Error("设备语音暂不可用，请重新打开应用");
    return deviceSpeech.play(decodeURIComponent(url.slice("vocab-speech:".length)), options);
  }
  await deviceSpeech?.stop().catch(() => {});

  const resource = await localMediaResource(url);
  if (options.signal?.aborted) { resource.release(); return; }
  const audio = new Audio(resource.url);
  activeAudio = audio;
  const finish = () => {
    resource.release();
    options.onPlayingChange?.(false);
    options.signal?.removeEventListener("abort", stop);
    if (activeAudio === audio) activeAudio = null;
  };
  const stop = () => { audio.pause(); finish(); };
  options.signal?.addEventListener("abort", stop, { once: true });
  audio.onplaying = () => options.onPlayingChange?.(true);
  audio.onpause = finish;
  audio.onended = finish;
  audio.onerror = () => { finish(); options.onError?.(); };
  try {
    await audio.play();
  } catch (error) {
    finish();
    if (error instanceof DOMException && error.name === "AbortError") return;
    throw new Error("发音播放失败，请重试");
  }
}
