import { request } from "../api/client";
import type { StatsActivity } from "../types";
import { subscribeDataMutation } from "./dataEvents";

export type StatsBoardPayload = { stats: StatsActivity };
type StatsBoardCacheEntry = StatsBoardPayload & { cachedAt: number };

const STATS_BOARD_CACHE_TTL_MS = 15_000;
const STATS_BOARD_CACHE_MAX_ENTRIES = 8;
const statsBoardCache = new Map<string, StatsBoardCacheEntry>();
const statsBoardRequests = new Map<string, { revision: number; promise: Promise<StatsBoardPayload> }>();
let statsBoardCacheRevision = 0;

function pruneStatsBoardCache(now: number) {
  for (const [bookId, entry] of statsBoardCache) {
    if (now - entry.cachedAt >= STATS_BOARD_CACHE_TTL_MS) statsBoardCache.delete(bookId);
  }
  while (statsBoardCache.size > STATS_BOARD_CACHE_MAX_ENTRIES) {
    const oldestBookId = statsBoardCache.keys().next().value;
    if (typeof oldestBookId !== "string") break;
    statsBoardCache.delete(oldestBookId);
  }
}

function cacheStatsBoardData(bookId: string, stats: StatsActivity, cachedAt: number) {
  pruneStatsBoardCache(cachedAt);
  statsBoardCache.delete(bookId);
  statsBoardCache.set(bookId, { stats, cachedAt });
  pruneStatsBoardCache(cachedAt);
}

export function getCachedStatsBoardData(bookId: string): StatsBoardPayload | null {
  const entry = statsBoardCache.get(bookId);
  if (!entry) return null;
  const now = Date.now();
  if (now - entry.cachedAt >= STATS_BOARD_CACHE_TTL_MS) {
    statsBoardCache.delete(bookId);
    return null;
  }
  // Touch the entry so the size cap evicts the least recently used book first.
  statsBoardCache.delete(bookId);
  statsBoardCache.set(bookId, entry);
  return { stats: entry.stats };
}

export function loadStatsBoardData(bookId: string): Promise<StatsBoardPayload> {
  const cached = getCachedStatsBoardData(bookId);
  if (cached) return Promise.resolve(cached);

  const inFlight = statsBoardRequests.get(bookId);
  if (inFlight?.revision === statsBoardCacheRevision) return inFlight.promise;

  const revision = statsBoardCacheRevision;
  let requestPromise: Promise<StatsBoardPayload>;
  requestPromise = request<StatsActivity>(`/stats?book_id=${encodeURIComponent(bookId)}&activity_only=true`)
    .then((stats) => {
      if (revision === statsBoardCacheRevision) cacheStatsBoardData(bookId, stats, Date.now());
      return { stats };
    })
    .finally(() => {
      if (statsBoardRequests.get(bookId)?.promise === requestPromise) statsBoardRequests.delete(bookId);
    });

  statsBoardRequests.set(bookId, { revision, promise: requestPromise });
  return requestPromise;
}

export function invalidateStatsBoardCache() {
  statsBoardCacheRevision += 1;
  statsBoardCache.clear();
}

subscribeDataMutation(invalidateStatsBoardCache);
