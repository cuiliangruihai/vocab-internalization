import type { AudioPlaybackOptions, DeviceSpeechPlayer } from "../../src/lib/audio";

interface SpeechEngine {
  getSupportedVoices(): Promise<{ voices: Array<{ lang: string; localService: boolean }> }>;
  speak(options: { text: string; lang: string; voice: number; rate: number; pitch: number; volume: number; queueStrategy: number }): Promise<void>;
  stop(): Promise<void>;
}

export function createDeviceSpeech(engine: SpeechEngine): DeviceSpeechPlayer {
  let generation = 0;
  let finishActive: (() => void) | null = null;
  async function stop() {
    generation++;
    finishActive?.();
    finishActive = null;
    await engine.stop();
  }
  return {
    stop,
    async play(text: string, options: AudioPlaybackOptions) {
      if (options.signal?.aborted || !text.trim()) return;
      const current = ++generation;
      finishActive?.();
      const isCurrent = () => current === generation && !options.signal?.aborted;
      let finished = false;
      let interrupt!: () => void;
      const interrupted = new Promise<null>(resolve => { interrupt = () => resolve(null); });
      const finish = () => {
        if (finished) return;
        finished = true;
        interrupt();
        options.signal?.removeEventListener("abort", cancel);
        options.onPlayingChange?.(false);
        if (finishActive === finish) finishActive = null;
      };
      const cancel = () => { if (current === generation) void stop().catch(() => {}); };
      finishActive = finish;
      options.signal?.addEventListener("abort", cancel, { once: true });
      try {
        await Promise.race([engine.stop().catch(() => {}), interrupted]);
        if (!isCurrent()) return;
        const result = await Promise.race([engine.getSupportedVoices(), interrupted]);
        if (!result || !isCurrent()) return;
        const { voices } = result;
        const voice = voices.findIndex(value => value.localService && /^en(?:[-_]|$)/i.test(value.lang));
        if (voice < 0) throw new Error("手机尚未安装英语语音，请在系统语音设置中下载后重试");
        options.onPlayingChange?.(true);
        await Promise.race([
          engine.speak({ text, lang: voices[voice].lang, voice, rate: 0.9, pitch: 1, volume: 1, queueStrategy: 0 }),
          interrupted,
        ]);
      } catch (error) {
        if (!isCurrent()) return;
        throw error instanceof Error && error.message.startsWith("手机尚未安装")
          ? error : new Error("设备语音播放失败，请检查系统英语语音后重试");
      } finally { finish(); }
    },
  };
}
