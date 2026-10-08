let activeAudio: HTMLAudioElement | null = null;

export async function playAudioUrl(url: string, options: {
  signal?: AbortSignal;
  onPlayingChange?: (playing: boolean) => void;
  onError?: () => void;
} = {}) {
  if (options.signal?.aborted) return;
  activeAudio?.pause();
  if (activeAudio) activeAudio.currentTime = 0;

  const audio = new Audio(url);
  activeAudio = audio;
  const finish = () => {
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
    throw error;
  }
}
