import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearSyncSession,
  getSyncSession,
  saveSyncSession,
  subscribeSyncSession,
  syncRequest,
  type SyncSession,
} from "../../src/lib/syncSession";

const BASE_SESSION: SyncSession = {
  access_token: "access-1",
  refresh_token: "refresh-1",
  expires_in: 3600,
  user: { id: "user-1", email: "learner@example.test" },
};

describe("syncSession storage & subscriptions", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("reads, validates, saves, clears, and notifies listeners on session updates", () => {
    const onChange = vi.fn();
    const unsubscribe = subscribeSyncSession(onChange);

    try {
      expect(getSyncSession()).toBeNull();

      // Malformed or incomplete entries are ignored safely
      window.localStorage.setItem("learn-english-sync-session-v1", "{bad-json");
      expect(getSyncSession()).toBeNull();
      window.localStorage.setItem("learn-english-sync-session-v1", JSON.stringify({ access_token: "only" }));
      expect(getSyncSession()).toBeNull();

      saveSyncSession(BASE_SESSION);
      expect(getSyncSession()).toEqual(BASE_SESSION);
      expect(onChange).toHaveBeenCalledTimes(1);

      window.dispatchEvent(new Event("storage"));
      expect(onChange).toHaveBeenCalledTimes(2);

      clearSyncSession();
      expect(getSyncSession()).toBeNull();
      expect(onChange).toHaveBeenCalledTimes(3);
    } finally {
      unsubscribe();
    }
  });
});

describe("syncRequest auth & token refresh", () => {
  beforeEach(() => {
    window.localStorage.clear();
    saveSyncSession(BASE_SESSION);
  });

  afterEach(() => {
    window.localStorage.clear();
  });

  it("attaches Bearer token and JSON Content-Type when body is present, and supports unauthenticated calls and 204", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);

    expect(await syncRequest<{ ok: boolean }>("/run", { method: "POST", body: JSON.stringify({ n: 1 }) })).toEqual({ ok: true });
    const firstHeaders = fetchMock.mock.calls[0][1].headers as Headers;
    expect(fetchMock.mock.calls[0][0]).toBe("/api/sync/run");
    expect(firstHeaders.get("Authorization")).toBe("Bearer access-1");
    expect(firstHeaders.get("Content-Type")).toBe("application/json");

    expect(await syncRequest<void>("/status", {}, false)).toBeUndefined();
    const secondHeaders = fetchMock.mock.calls[1][1].headers as Headers;
    expect(secondHeaders.get("Authorization")).toBeNull();
  });

  it("refreshes once on 401, deduplicates concurrent refreshes, updates storage, and retries with new access token", async () => {
    let releaseRefresh!: (response: Response) => void;
    const refreshPending = new Promise<Response>((resolve) => {
      releaseRefresh = resolve;
    });

    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      const auth = (init?.headers as Headers).get("Authorization");
      if (url === "/api/sync/refresh") return refreshPending;
      if (auth === "Bearer access-1") {
        return Promise.resolve(new Response(JSON.stringify({ detail: "token expired" }), { status: 401 }));
      }
      if (auth === "Bearer access-2") {
        return Promise.resolve(new Response(JSON.stringify({ url, retried: true }), { status: 200 }));
      }
      return Promise.resolve(new Response(null, { status: 500 }));
    });
    vi.stubGlobal("fetch", fetchMock);

    const reqA = syncRequest<{ url: string; retried: boolean }>("/run", { method: "POST" });
    const reqB = syncRequest<{ url: string; retried: boolean }>("/pull", { method: "POST" });

    // Allow both initial 401s to reach refreshSession
    await vi.waitFor(() => {
      expect(fetchMock.mock.calls.filter(([url]) => url === "/api/sync/refresh")).toHaveLength(1);
    });

    releaseRefresh(
      new Response(
        JSON.stringify({
          access_token: "access-2",
          refresh_token: "refresh-2",
          user: BASE_SESSION.user,
        }),
        { status: 200 },
      ),
    );

    const [resA, resB] = await Promise.all([reqA, reqB]);
    expect(resA).toEqual({ url: "/api/sync/run", retried: true });
    expect(resB).toEqual({ url: "/api/sync/pull", retried: true });
    expect(getSyncSession()?.access_token).toBe("access-2");
    expect(getSyncSession()?.refresh_token).toBe("refresh-2");
    expect(fetchMock.mock.calls.filter(([url]) => url === "/api/sync/refresh")).toHaveLength(1);
  });

  it("clears stored session when refresh fails with 400/401/403, but preserves session on network/5xx errors", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ detail: "expired" }), { status: 401 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ detail: "temporary outage" }), { status: 503 }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(syncRequest("/run", { method: "POST" })).rejects.toThrow("temporary outage");
    expect(getSyncSession()).toEqual(BASE_SESSION);

    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({ detail: "expired" }), { status: 401 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ detail: "revoked" }), { status: 401 }));

    await expect(syncRequest("/run", { method: "POST" })).rejects.toThrow("revoked");
    expect(getSyncSession()).toBeNull();
  });

  it("aborts retry when account changes during a 401 refresh race", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url === "/api/sync/run") {
        // Another tab switched accounts before refresh starts
        saveSyncSession({
          access_token: "other-access",
          refresh_token: "other-refresh",
          user: { id: "user-2", email: "other@example.test" },
        });
        return new Response(JSON.stringify({ detail: "expired" }), { status: 401 });
      }
      return new Response(null, { status: 500 });
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(syncRequest("/run", { method: "POST" })).rejects.toThrow("同步账户已变化，请重试");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("reuses an already-refreshed access token for the same user without calling /refresh again", async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const auth = (init?.headers as Headers).get("Authorization");
      if (auth === "Bearer access-1") {
        saveSyncSession({ ...BASE_SESSION, access_token: "access-already-new", refresh_token: "refresh-2" });
        return new Response(JSON.stringify({ detail: "expired" }), { status: 401 });
      }
      return new Response(JSON.stringify({ used: auth }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    expect(await syncRequest<{ used: string }>("/run", { method: "POST" })).toEqual({
      used: "Bearer access-already-new",
    });
    expect(fetchMock.mock.calls.some(([url]) => url === "/api/sync/refresh")).toBe(false);
  });

  it("maps fetch network rejection to a clear sync-unavailable error", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("offline")));
    await expect(syncRequest("/status", {}, false)).rejects.toThrow("同步服务暂不可用，请检查网络后重试");
  });

  it("disables syncSession APIs completely in hosted mode", async () => {
    window.localStorage.clear();
    vi.resetModules();
    window.__VOCAB_HOSTED__ = { learnerId: "c".repeat(32), email: "h@example.test", owner: false };
    try {
      const hostedSync = await import("../../src/lib/syncSession");
      expect(hostedSync.getSyncSession()).toBeNull();
      hostedSync.saveSyncSession(BASE_SESSION);
      expect(window.localStorage.getItem("learn-english-sync-session-v1")).toBeNull();
      hostedSync.clearSyncSession();
      await expect(hostedSync.syncRequest("/status")).rejects.toThrow("托管模式不使用跨端同步");
    } finally {
      delete window.__VOCAB_HOSTED__;
      vi.resetModules();
    }
  });
});
