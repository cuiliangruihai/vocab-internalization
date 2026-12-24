import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { localMediaResource } from "../../src/lib/mediaResource";
import { pauseAudioPlayback, playAudioUrl, registerDeviceSpeech, type DeviceSpeechPlayer } from "../../src/lib/audio";
import { startWebVitals, type WebVitalMetric } from "../../src/lib/webVitals";
import { preloadView, routeModules } from "../../src/lib/routeModules";

const capacitorMocks = vi.hoisted(() => ({
  isNativePlatform: vi.fn(() => false),
  httpGet: vi.fn(),
}));

const clientMocks = vi.hoisted(() => ({
  request: vi.fn(),
}));

vi.mock("@capacitor/core", () => ({
  Capacitor: { isNativePlatform: capacitorMocks.isNativePlatform },
  CapacitorHttp: { get: capacitorMocks.httpGet },
}));

vi.mock("../../src/api/client", () => ({
  request: clientMocks.request,
}));

import { aiEngineerTalkUrl, importAIEngineerTalk } from "../../src/lib/aiEngineerImport";

describe("aiEngineerImport", () => {
  beforeEach(() => {
    capacitorMocks.isNativePlatform.mockReturnValue(false);
    capacitorMocks.httpGet.mockReset();
    clientMocks.request.mockReset();
  });

  it("normalizes valid AI Engineer talk URLs by stripping query params and fragments", () => {
    expect(aiEngineerTalkUrl("  https://ai.engineer/talks/agent-evals?utm=1#t=30  ")).toBe(
      "https://ai.engineer/talks/agent-evals",
    );
    expect(aiEngineerTalkUrl("https://www.ai.engineer/talks/build_2026/")).toBe(
      "https://www.ai.engineer/talks/build_2026/",
    );
    expect(aiEngineerTalkUrl("https://github-main-preview.ai.engineer/talks/demo-1")).toBe(
      "https://github-main-preview.ai.engineer/talks/demo-1",
    );
  });

  it("rejects malformed, non-HTTPS, credentialed, non-allowlisted, or non-talk URLs", () => {
    expect(() => aiEngineerTalkUrl("not a url")).toThrow("请粘贴完整的 AI Engineer 演讲链接");
    expect(() => aiEngineerTalkUrl("http://ai.engineer/talks/demo")).toThrow("目前支持 AI Engineer 的 HTTPS 演讲页面链接");
    expect(() => aiEngineerTalkUrl("https://evil.example/talks/demo")).toThrow("目前支持 AI Engineer 的 HTTPS 演讲页面链接");
    expect(() => aiEngineerTalkUrl("https://user:pass@ai.engineer/talks/demo")).toThrow("目前支持 AI Engineer 的 HTTPS 演讲页面链接");
    expect(() => aiEngineerTalkUrl("https://ai.engineer:8443/talks/demo")).toThrow("目前支持 AI Engineer 的 HTTPS 演讲页面链接");
    expect(() => aiEngineerTalkUrl("https://ai.engineer/talks/a/b")).toThrow("目前支持 AI Engineer 的 HTTPS 演讲页面链接");
    expect(() => aiEngineerTalkUrl("https://ai.engineer/about")).toThrow("目前支持 AI Engineer 的 HTTPS 演讲页面链接");
  });

  it("posts normalized URL on web and fetches page_html via CapacitorHttp on native platforms", async () => {
    clientMocks.request.mockResolvedValue({ id: "clip-1", existing: false });

    await importAIEngineerTalk("https://ai.engineer/talks/demo?ref=1");
    expect(clientMocks.request).toHaveBeenCalledWith("/learning/video-library/import-url", {
      method: "POST",
      timeoutMs: 60_000,
      body: JSON.stringify({ url: "https://ai.engineer/talks/demo" }),
    });

    capacitorMocks.isNativePlatform.mockReturnValue(true);
    capacitorMocks.httpGet.mockResolvedValueOnce({ status: 200, data: "<html>talk</html>" });
    await importAIEngineerTalk("https://ai.engineer/talks/native-demo");
    expect(clientMocks.request).toHaveBeenLastCalledWith("/learning/video-library/import-url", {
      method: "POST",
      timeoutMs: 60_000,
      body: JSON.stringify({ url: "https://ai.engineer/talks/native-demo", page_html: "<html>talk</html>" }),
    });

    capacitorMocks.httpGet.mockResolvedValueOnce({ status: 500, data: "" });
    await expect(importAIEngineerTalk("https://ai.engineer/talks/fail")).rejects.toThrow("无法读取演讲页面");

    capacitorMocks.httpGet.mockResolvedValueOnce({ status: 200, data: "x".repeat(2 * 1024 * 1024 + 1) });
    await expect(importAIEngineerTalk("https://ai.engineer/talks/huge")).rejects.toThrow("演讲页面过大，无法导入");
  });
});

describe("localMediaResource & audio playback", () => {
  afterEach(() => {
    delete window.vocabMobile;
  });

  it("passes URLs directly outside mobile mode and wraps /api/ resources in object URLs in mobile mode", async () => {
    const direct = await localMediaResource("/api/pronunciation-audio/1");
    expect(direct.url).toBe("/api/pronunciation-audio/1");
    direct.release();

    window.vocabMobile = true;
    const external = await localMediaResource("https://cdn.example/a.mp3");
    expect(external.url).toBe("https://cdn.example/a.mp3");

    const createObjectURL = vi.fn(() => "blob:mock-audio");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL, revokeObjectURL }));
    vi.stubGlobal(
      "fetch",
      vi.fn()
        .mockResolvedValueOnce(new Response("mp3", { status: 200, headers: { "Content-Type": "audio/mpeg" } }))
        .mockResolvedValueOnce(new Response(null, { status: 404 })),
    );

    const mobileRes = await localMediaResource("/api/pronunciation-audio/2");
    expect(mobileRes.url).toBe("blob:mock-audio");
    mobileRes.release();
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:mock-audio");

    await expect(localMediaResource("/api/pronunciation-audio/missing")).rejects.toThrow("本机音视频资料暂不可用");
  });

  it("delegates vocab-speech: URLs to registered DeviceSpeechPlayer and manages HTMLAudio lifecycle", async () => {
    const speech: DeviceSpeechPlayer = {
      play: vi.fn().mockResolvedValue(undefined),
      stop: vi.fn().mockResolvedValue(undefined),
    };
    registerDeviceSpeech(speech);

    await playAudioUrl("vocab-speech:hello%20world");
    expect(speech.play).toHaveBeenCalledWith("hello world", {});

    const pause = vi.fn();
    const play = vi.fn().mockResolvedValue(undefined);
    const createdAudios: MockAudio[] = [];

    class MockAudio {
      src: string;
      currentTime = 0;
      pause = pause;
      play = play;
      onplaying?: () => void;
      onpause?: () => void;
      onended?: () => void;
      onerror?: () => void;
      constructor(src: string) {
        this.src = src;
        createdAudios.push(this);
      }
    }
    vi.stubGlobal("Audio", MockAudio);
    const speechCancel = vi.fn();
    vi.stubGlobal("speechSynthesis", { cancel: speechCancel });

    const states: boolean[] = [];
    const errors = vi.fn();
    await playAudioUrl("/api/pronunciation-audio/test", {
      onPlayingChange: (playing) => states.push(playing),
      onError: errors,
    });
    expect(speech.stop).toHaveBeenCalledTimes(1);
    const createdAudio = createdAudios[0];
    expect(createdAudio?.src).toBe("/api/pronunciation-audio/test");

    createdAudio.onplaying?.();
    pauseAudioPlayback();
    expect(pause).toHaveBeenCalledTimes(1);
    expect(speechCancel).toHaveBeenCalledTimes(1);
    createdAudio.onerror?.();
    expect(states).toEqual([true, false]);
    expect(errors).toHaveBeenCalledTimes(1);

    // AbortError from audio.play() resolves quietly; other errors reject with friendly message
    play.mockRejectedValueOnce(new DOMException("aborted", "AbortError"));
    await expect(playAudioUrl("/api/pronunciation-audio/abort")).resolves.toBeUndefined();

    play.mockRejectedValueOnce(new Error("decode failed"));
    await expect(playAudioUrl("/api/pronunciation-audio/broken")).rejects.toThrow("发音播放失败，请重试");

    // Pre-aborted signal returns immediately without constructing Audio
    const preAborted = new AbortController();
    preAborted.abort();
    await playAudioUrl("/api/pronunciation-audio/skip", { signal: preAborted.signal });
    expect(play).toHaveBeenCalledTimes(3);
  });
});

describe("webVitals", () => {
  it("collects TTFB, FCP, LCP, CLS session windows, and INP p98 on flush and disconnects observers", () => {
    const callbacks = new Map<string, (entries: PerformanceEntry[]) => void>();
    const disconnected: string[] = [];

    class FakePerformanceObserver {
      static supportedEntryTypes = ["paint", "largest-contentful-paint", "layout-shift", "event"];
      private callback: (list: { getEntries: () => PerformanceEntry[] }) => void;
      private observedType = "";

      constructor(cb: (list: { getEntries: () => PerformanceEntry[] }) => void) {
        this.callback = cb;
      }

      observe(options: { type: string }) {
        this.observedType = options.type;
        callbacks.set(options.type, (entries) => {
          this.callback({ getEntries: () => entries });
        });
      }

      disconnect() {
        disconnected.push(this.observedType);
      }
    }

    vi.stubGlobal("PerformanceObserver", FakePerformanceObserver);
    vi.spyOn(performance, "getEntriesByType").mockReturnValue([
      { name: "https://learning.test/", responseStart: 42.5 } as PerformanceNavigationTiming,
    ]);

    const reported: WebVitalMetric[] = [];
    const stop = startWebVitals((metric) => reported.push(metric));

    callbacks.get("paint")?.([
      { name: "first-paint", startTime: 80 } as PerformanceEntry,
      { name: "first-contentful-paint", startTime: 120 } as PerformanceEntry,
    ]);
    callbacks.get("largest-contentful-paint")?.([
      { startTime: 240 } as PerformanceEntry,
      { startTime: 310 } as PerformanceEntry,
    ]);
    callbacks.get("layout-shift")?.([
      { startTime: 100, value: 0.03, hadRecentInput: false } as unknown as PerformanceEntry,
      { startTime: 400, value: 0.04, hadRecentInput: false } as unknown as PerformanceEntry,
      { startTime: 600, value: 0.5, hadRecentInput: true } as unknown as PerformanceEntry,
      // New CLS session window (>1000ms gap)
      { startTime: 2000, value: 0.02, hadRecentInput: false } as unknown as PerformanceEntry,
    ]);
    callbacks.get("event")?.([
      { interactionId: 1, duration: 40 } as unknown as PerformanceEntry,
      { interactionId: 1, duration: 96 } as unknown as PerformanceEntry,
      { interactionId: 2, duration: 64 } as unknown as PerformanceEntry,
    ]);

    stop();
    // Second stop/flush must be idempotent
    stop();

    expect(reported).toEqual([
      { name: "TTFB", value: 42.5, id: "https://learning.test/" },
      { name: "FCP", value: 120, id: undefined },
      { name: "LCP", value: 310, id: undefined },
      { name: "CLS", value: 0.07, id: undefined },
      { name: "INP", value: 96, id: undefined },
    ]);
    expect(disconnected).toContain("largest-contentful-paint");
    expect(disconnected).toContain("layout-shift");
    expect(disconnected).toContain("event");
  });
});

describe("routeModules", () => {
  it("exposes lazy loaders for major routes and safely ignores unknown views or rejected preloads", () => {
    expect(Object.keys(routeModules)).toEqual(
      expect.arrayContaining(["agent", "settings", "wordbook", "practice", "stats", "exams", "courses"]),
    );
    expect(() => preloadView({ name: "dashboard" })).not.toThrow();
  });
});
