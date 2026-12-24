import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const FIRST_LEARNER_ID = "a".repeat(32);
const SECOND_LEARNER_ID = "b".repeat(32);

async function loadHostedMode(hostedIdentity?: { learnerId: string; email: string; owner: boolean }) {
  vi.resetModules();
  if (hostedIdentity === undefined) {
    delete window.__VOCAB_HOSTED__;
  } else {
    window.__VOCAB_HOSTED__ = hostedIdentity;
  }
  return import("../../src/lib/hostedMode");
}

describe("hostedMode", () => {
  const originalFetch = window.fetch;
  const originalServiceWorker = Object.getOwnPropertyDescriptor(navigator, "serviceWorker");

  beforeEach(() => {
    window.localStorage.clear();
    document.head.innerHTML = "";
    delete window.__VOCAB_HOSTED__;
  });

  afterEach(() => {
    window.fetch = originalFetch;
    if (originalServiceWorker) {
      Object.defineProperty(navigator, "serviceWorker", originalServiceWorker);
    } else {
      Reflect.deleteProperty(navigator, "serviceWorker");
    }
    delete window.__VOCAB_HOSTED__;
    document.head.innerHTML = "";
  });

  it("uses unprefixed localStorage keys when running in native (non-hosted) mode", async () => {
    const mod = await loadHostedMode(undefined);
    expect(mod.isHosted).toBe(false);

    mod.learnerStorage.setItem("book", "cet4");
    expect(window.localStorage.getItem("book")).toBe("cet4");
    expect(mod.learnerStorage.getItem("book")).toBe("cet4");
    mod.learnerStorage.removeItem("book");
    expect(window.localStorage.getItem("book")).toBeNull();

    // bindHostedFetch is a no-op outside hosted mode
    const fetchSpy = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    window.fetch = fetchSpy;
    mod.bindHostedFetch();
    expect(window.fetch).toBe(fetchSpy);
  });

  it("isolates storage by learnerId in hosted mode and blocks writes/reads after invalidation", async () => {
    window.localStorage.setItem("book", "native-value");
    const mod = await loadHostedMode({ learnerId: FIRST_LEARNER_ID, email: "a@example.test", owner: false });
    expect(mod.isHosted).toBe(true);
    expect(mod.learnerStorage.getItem("book")).toBeNull();

    mod.learnerStorage.setItem("book", "kaoyan");
    expect(window.localStorage.getItem(`vocab-hosted:${FIRST_LEARNER_ID}:book`)).toBe("kaoyan");
    expect(mod.learnerStorage.getItem("book")).toBe("kaoyan");

    mod.learnerStorage.removeItem("book");
    expect(mod.learnerStorage.getItem("book")).toBeNull();

    mod.learnerStorage.setItem("book", "ielts");
    mod.invalidateHostedPage();
    expect(mod.learnerStorage.getItem("book")).toBeNull();
    mod.learnerStorage.setItem("book", "mutated-after-abort");
    mod.learnerStorage.removeItem("book");
    expect(window.localStorage.getItem(`vocab-hosted:${FIRST_LEARNER_ID}:book`)).toBe("ielts");
  });

  it("swallows localStorage exceptions in hosted mode and ignores invalid learnerId", async () => {
    const invalidMod = await loadHostedMode({ learnerId: "not-32-hex", email: "bad@example.test", owner: false });
    invalidMod.learnerStorage.setItem("k", "v");
    expect(invalidMod.learnerStorage.getItem("k")).toBeNull();
    expect(window.localStorage.length).toBe(0);

    const validMod = await loadHostedMode({ learnerId: FIRST_LEARNER_ID, email: "a@example.test", owner: false });
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => { throw new Error("blocked"); });
    expect(validMod.learnerStorage.getItem("k")).toBeNull();
    expect(() => validMod.learnerStorage.setItem("k", "v")).not.toThrow();
    expect(() => validMod.learnerStorage.removeItem("k")).not.toThrow();
  });

  it("binds same-origin /api/ fetch with X-Vocab-Learner, no-store, auth event on 401/403, and abort propagation", async () => {
    const captured: Array<{ input: RequestInfo | URL; init?: RequestInit }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      captured.push({ input, init });
      const rawUrl = input instanceof Request ? input.url : String(input);
      if (rawUrl.includes("forbidden")) return new Response(null, { status: 403 });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });
    window.fetch = fetchMock as typeof window.fetch;

    const mod = await loadHostedMode({ learnerId: FIRST_LEARNER_ID, email: "a@example.test", owner: false });
    mod.bindHostedFetch();

    const sessionChecks = vi.fn();
    window.addEventListener(mod.hostedSessionCheckEvent, sessionChecks);

    try {
      const caller = new AbortController();
      await window.fetch("/api/items", { method: "POST", headers: { "X-Custom": "1" }, signal: caller.signal });
      expect(captured).toHaveLength(1);
      const headers = captured[0].init?.headers as Headers;
      expect(headers.get("X-Vocab-Learner")).toBe(FIRST_LEARNER_ID);
      expect(headers.get("X-Custom")).toBe("1");
      expect(captured[0].init?.cache).toBe("no-store");
      expect(captured[0].init?.credentials).toBe("same-origin");
      expect(captured[0].init?.mode).toBe("same-origin");
      expect(sessionChecks).not.toHaveBeenCalled();

      caller.abort();
      expect(captured[0].init?.signal?.aborted).toBe(true);

      await window.fetch("/api/forbidden");
      expect(sessionChecks).toHaveBeenCalledTimes(1);

      // Cross-origin and non-/api/ requests pass straight through untouched
      await window.fetch("https://external.example.test/api/items");
      await window.fetch("/health");
      expect(captured[2].init).toBeUndefined();
      expect(captured[3].init).toBeUndefined();

      mod.invalidateHostedPage();
      await expect(window.fetch("/api/items")).rejects.toMatchObject({ name: "AbortError" });
    } finally {
      window.removeEventListener(mod.hostedSessionCheckEvent, sessionChecks);
    }
  });

  it("rejects same-origin /api/ fetch when hosted identity is invalid or an old SW controls the page", async () => {
    window.fetch = vi.fn() as unknown as typeof window.fetch;
    const badIdMod = await loadHostedMode({ learnerId: "invalid", email: "x@example.test", owner: false });
    badIdMod.bindHostedFetch();
    await expect(window.fetch("/api/settings")).rejects.toThrow("无法确认当前账号");

    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: {
        controller: { scriptURL: new URL("/sw.js", window.location.origin).href },
        getRegistration: vi.fn(),
      },
    });
    const staleSwMod = await loadHostedMode({ learnerId: FIRST_LEARNER_ID, email: "a@example.test", owner: false });
    staleSwMod.bindHostedFetch();
    await expect(window.fetch("/api/settings")).rejects.toThrow("旧的离线版本仍在控制此页面");
  });

  it("verifyHostedIdentity validates account match, 401 sign-out, and server errors", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: FIRST_LEARNER_ID }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: SECOND_LEARNER_ID }), { status: 200 }))
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(new Response(null, { status: 500 }));
    vi.stubGlobal("fetch", fetchMock);

    const mod = await loadHostedMode({ learnerId: FIRST_LEARNER_ID, email: "a@example.test", owner: false });
    const signal = new AbortController().signal;

    expect(await mod.verifyHostedIdentity(signal)).toBe(true);
    expect(await mod.verifyHostedIdentity(signal)).toBe(false);
    expect(await mod.verifyHostedIdentity(signal)).toBe(false);
    await expect(mod.verifyHostedIdentity(signal)).rejects.toThrow("无法核实当前账号");
    expect(fetchMock).toHaveBeenCalledWith("/account/identity", {
      cache: "no-store",
      credentials: "same-origin",
      redirect: "error",
      signal,
    });

    const invalidMod = await loadHostedMode({ learnerId: "bad", email: "x@example.test", owner: false });
    expect(await invalidMod.verifyHostedIdentity(signal)).toBe(false);
  });

  it("detachHostedServiceWorker strips PWA tags, unregisters legacy /sw.js, and accepts hosted-session-worker.js", async () => {
    document.head.innerHTML = [
      '<link rel="manifest" href="/manifest.webmanifest">',
      '<meta name="mobile-web-app-capable" content="yes">',
      '<meta name="apple-mobile-web-app-capable" content="yes">',
      '<meta name="description" content="keep-me">',
    ].join("");

    const unregister = vi.fn().mockResolvedValue(true);
    const swUrl = new URL("/sw.js", window.location.href).href;
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: {
        controller: { scriptURL: swUrl },
        getRegistration: vi.fn().mockResolvedValue({
          scope: new URL("/", window.location.href).href,
          active: { scriptURL: swUrl },
          unregister,
        }),
      },
    });

    const mod = await loadHostedMode({ learnerId: FIRST_LEARNER_ID, email: "a@example.test", owner: false });
    expect(await mod.detachHostedServiceWorker()).toBe(false);
    expect(unregister).toHaveBeenCalledTimes(1);
    expect(document.querySelector('link[rel="manifest"]')).toBeNull();
    expect(document.querySelector('meta[name="mobile-web-app-capable"]')).toBeNull();
    expect(document.querySelector('meta[name="apple-mobile-web-app-capable"]')).toBeNull();
    expect(document.querySelector('meta[name="description"]')).not.toBeNull();

    // When controlled by hosted-session-worker.js, detach succeeds and does not unregister it.
    const hostedWorkerUrl = new URL("/hosted-session-worker.js", window.location.origin).href;
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: {
        controller: { scriptURL: hostedWorkerUrl },
        getRegistration: vi.fn().mockResolvedValue({
          scope: new URL("/", window.location.href).href,
          active: { scriptURL: hostedWorkerUrl },
          unregister,
        }),
      },
    });
    expect(await mod.detachHostedServiceWorker()).toBe(true);
    expect(unregister).toHaveBeenCalledTimes(1);
  });
});
