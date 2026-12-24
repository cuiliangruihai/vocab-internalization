import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

async function loadFreshPwaRuntime() {
  vi.resetModules();
  return import("../../src/lib/pwaRuntime");
}

describe("pwaRuntime platform detection & safe inactive defaults", () => {
  const originalUserAgent = Object.getOwnPropertyDescriptor(navigator, "userAgent");
  const originalPlatform = Object.getOwnPropertyDescriptor(navigator, "platform");
  const originalMaxTouchPoints = Object.getOwnPropertyDescriptor(navigator, "maxTouchPoints");
  const originalServiceWorker = Object.getOwnPropertyDescriptor(navigator, "serviceWorker");
  const originalIndexedDB = Object.getOwnPropertyDescriptor(window, "indexedDB");

  function setUA(ua: string, platform = "Linux x86_64", maxTouchPoints = 0) {
    Object.defineProperty(navigator, "userAgent", { configurable: true, value: ua });
    Object.defineProperty(navigator, "platform", { configurable: true, value: platform });
    Object.defineProperty(navigator, "maxTouchPoints", { configurable: true, value: maxTouchPoints });
  }

  beforeEach(() => {
    delete window.__VOCAB_HOSTED__;
    delete window.vocabDesktop;
    delete window.vocabMobile;
  });

  afterEach(() => {
    delete window.__VOCAB_HOSTED__;
    delete window.vocabDesktop;
    delete window.vocabMobile;
    if (originalUserAgent) Object.defineProperty(navigator, "userAgent", originalUserAgent);
    if (originalPlatform) Object.defineProperty(navigator, "platform", originalPlatform);
    if (originalMaxTouchPoints) Object.defineProperty(navigator, "maxTouchPoints", originalMaxTouchPoints);
    if (originalServiceWorker) Object.defineProperty(navigator, "serviceWorker", originalServiceWorker);
    else Reflect.deleteProperty(navigator, "serviceWorker");
    if (originalIndexedDB) Object.defineProperty(window, "indexedDB", originalIndexedDB);
    else Reflect.deleteProperty(window, "indexedDB");
  });

  it("detects iPhone, iPadOS desktop-UA, Android, and excludes desktop/capacitor/hosted environments", async () => {
    const mod = await loadFreshPwaRuntime();

    setUA("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)", "iPhone", 5);
    expect(mod.getPwaMobilePlatform()).toBe("ios");

    // iPadOS reports MacIntel + maxTouchPoints > 1
    setUA("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", "MacIntel", 5);
    expect(mod.getPwaMobilePlatform()).toBe("ios");

    setUA("Mozilla/5.0 (Linux; Android 14; Pixel 7)", "Linux armv81", 5);
    expect(mod.getPwaMobilePlatform()).toBe("android");

    setUA("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", "MacIntel", 0);
    expect(mod.getPwaMobilePlatform()).toBeNull();

    setUA("Mozilla/5.0 (Linux; Android 14; Pixel 7)", "Linux armv81", 5);
    window.vocabDesktop = {} as Window["vocabDesktop"];
    expect(mod.getPwaMobilePlatform()).toBeNull();
    delete window.vocabDesktop;

    window.vocabMobile = true;
    expect(mod.getPwaMobilePlatform()).toBeNull();
    delete window.vocabMobile;

    window.__VOCAB_HOSTED__ = { learnerId: "a".repeat(32), email: "x@example.test", owner: false };
    const hostedMod = await loadFreshPwaRuntime();
    expect(hostedMod.getPwaMobilePlatform()).toBeNull();
  });

  it("checks serviceWorker + indexedDB capability and returns safe no-op values before runtime starts", async () => {
    const mod = await loadFreshPwaRuntime();
    setUA("Mozilla/5.0 (Linux; Android 14; Pixel 7)", "Linux armv81", 5);
    Reflect.deleteProperty(navigator, "serviceWorker");
    expect(mod.isPwaMobileClient()).toBe(false);
    expect(mod.startPwaRuntime()).toBe(false);
    expect(mod.isPwaRuntimeEnabled()).toBe(false);

    // Safe no-op defaults while disabled
    expect(await mod.cacheCoursePracticeSession({} as never)).toBe(false);
    expect(await mod.loadOfflineCoursePracticeSnapshot("phonics")).toBeNull();
    expect(await mod.mergeOfflinePracticeTasks("/practice/today", { tasks: [1] })).toEqual({ tasks: [1] });
    expect(await mod.getPwaUnboundSubmissionCount()).toBe(0);
    expect(await mod.adoptPwaUnboundSubmissions("acc-1")).toBe(0);
    expect(await mod.resolvePwaPracticePath("/practice/1/submit")).toBe("/practice/1/submit");
    await expect(mod.retryBlockedPwaSubmissions()).resolves.toBeUndefined();
    await expect(mod.completePwaLocalRetry("t1")).resolves.toBeUndefined();
    await expect(mod.warmPwaPracticeCache()).resolves.toBeUndefined();

    // Subscription emits initial state immediately
    const snapshots: Array<{ enabled: boolean; phase: string }> = [];
    const unsub = mod.subscribePwaRuntime((s) => snapshots.push({ enabled: s.enabled, phase: s.phase }));
    expect(snapshots).toEqual([{ enabled: false, phase: "idle" }]);
    expect(mod.getPwaRuntimeState().phase).toBe("idle");
    unsub();

    // With serviceWorker + indexedDB available on mobile UA, isPwaMobileClient returns true
    Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: {} });
    Object.defineProperty(window, "indexedDB", { configurable: true, value: {} });
    expect(mod.isPwaMobileClient()).toBe(true);
  });
});
