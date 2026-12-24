import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { notifyDataMutation } from "../../src/lib/dataEvents";
import type { StatsActivity } from "../../src/types";

const requestMock = vi.hoisted(() => vi.fn<(path: string) => Promise<StatsActivity>>());

vi.mock("../../src/api/client", () => ({
  request: requestMock,
}));

import {
  getCachedStatsBoardData,
  invalidateStatsBoardCache,
  loadStatsBoardData,
} from "../../src/lib/statsBoardCache";

function makeStats(tag: string): StatsActivity {
  return { tag } as unknown as StatsActivity;
}

describe("statsBoardCache", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-24T00:00:00.000Z"));
    requestMock.mockReset();
    invalidateStatsBoardCache();
  });

  afterEach(() => {
    vi.useRealTimers();
    invalidateStatsBoardCache();
  });

  it("maps set:, book:, and bare collection IDs to the correct /stats query parameters and caches responses", async () => {
    requestMock
      .mockResolvedValueOnce(makeStats("set-a"))
      .mockResolvedValueOnce(makeStats("book-b"))
      .mockResolvedValueOnce(makeStats("raw-c"));

    const resSet = await loadStatsBoardData("set:my set/1");
    expect(requestMock).toHaveBeenNthCalledWith(1, "/stats?learning_set_id=my%20set%2F1&activity_only=true");
    expect(resSet.stats).toEqual(makeStats("set-a"));
    expect(getCachedStatsBoardData("set:my set/1")).toEqual({ stats: makeStats("set-a") });

    // Second read hits cache without issuing another network call
    expect(await loadStatsBoardData("set:my set/1")).toEqual({ stats: makeStats("set-a") });
    expect(requestMock).toHaveBeenCalledTimes(1);

    await loadStatsBoardData("book:cet4");
    expect(requestMock).toHaveBeenNthCalledWith(2, "/stats?book_id=cet4&activity_only=true");

    await loadStatsBoardData("ielts");
    expect(requestMock).toHaveBeenNthCalledWith(3, "/stats?book_id=ielts&activity_only=true");
  });

  it("deduplicates concurrent in-flight requests for the same collection", async () => {
    let resolveStats!: (stats: StatsActivity) => void;
    requestMock.mockImplementation(() => new Promise<StatsActivity>((resolve) => { resolveStats = resolve; }));

    const p1 = loadStatsBoardData("book:cet6");
    const p2 = loadStatsBoardData("book:cet6");
    expect(requestMock).toHaveBeenCalledTimes(1);

    resolveStats(makeStats("cet6"));
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.stats).toEqual(makeStats("cet6"));
    expect(r2.stats).toEqual(makeStats("cet6"));
  });

  it("expires entries after 15s TTL and evicts least-recently-used entries beyond 8 items", async () => {
    requestMock.mockImplementation(async (path: string) => makeStats(path));

    for (let i = 1; i <= 8; i += 1) {
      await loadStatsBoardData(`book:b${i}`);
      vi.advanceTimersByTime(100);
    }
    // Touch book:b1 so book:b2 becomes the LRU entry
    expect(getCachedStatsBoardData("book:b1")).not.toBeNull();

    await loadStatsBoardData("book:b9");
    expect(getCachedStatsBoardData("book:b2")).toBeNull();
    expect(getCachedStatsBoardData("book:b1")).not.toBeNull();
    expect(getCachedStatsBoardData("book:b9")).not.toBeNull();

    // Advance past 15s TTL
    vi.advanceTimersByTime(15_000);
    expect(getCachedStatsBoardData("book:b9")).toBeNull();
  });

  it("invalidates cache on data mutation and does not write stale pre-invalidation in-flight results back to cache", async () => {
    let resolveStale!: (stats: StatsActivity) => void;
    requestMock.mockImplementationOnce(() => new Promise<StatsActivity>((resolve) => { resolveStale = resolve; }));

    const stalePromise = loadStatsBoardData("book:stale");
    notifyDataMutation("local");

    // A newer request after mutation starts a fresh fetch instead of sharing the stale in-flight promise
    requestMock.mockResolvedValueOnce(makeStats("fresh"));
    const freshResult = await loadStatsBoardData("book:stale");
    expect(freshResult.stats).toEqual(makeStats("fresh"));
    expect(requestMock).toHaveBeenCalledTimes(2);

    resolveStale(makeStats("stale"));
    expect((await stalePromise).stats).toEqual(makeStats("stale"));
    // Cache must still hold the fresh value, not be overwritten by the stale resolution
    expect(getCachedStatsBoardData("book:stale")?.stats).toEqual(makeStats("fresh"));
  });
});
