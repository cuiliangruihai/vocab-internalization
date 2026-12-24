import { isHosted } from "./hostedMode";
import type {
  CoursePracticeResult,
  CoursePracticeSession,
  CoursePracticeSnapshot,
  OfflineCoursePracticeCard,
  PracticeResult,
  PracticeTask,
} from "../types";

export type PwaRuntimeState = {
  enabled: boolean;
  online: boolean;
  phase: "idle" | "offline" | "syncing" | "needs-attention" | "account-paused";
  pendingCount: number;
  message: string;
};

type PwaRuntimeImpl = typeof import("./pwaRuntimeImpl");
type PracticeAnswer = { user_answer?: string | null; self_rating?: string | null };

const listeners = new Set<(state: PwaRuntimeState) => void>();
let enabled = false;
let implPromise: Promise<PwaRuntimeImpl> | null = null;
let state: PwaRuntimeState = {
  enabled: false,
  online: typeof navigator === "undefined" ? true : navigator.onLine,
  phase: "idle",
  pendingCount: 0,
  message: "",
};

function updateState(next: PwaRuntimeState) {
  state = next;
  for (const listener of listeners) listener(state);
}

function loadImpl(): Promise<PwaRuntimeImpl> {
  implPromise ??= import("./pwaRuntimeImpl").then((impl) => {
    impl.subscribePwaRuntime((next) => {
      updateState(next);
    });
    if (enabled) impl.startPwaRuntime();
    return impl;
  });
  return implPromise;
}

export function getPwaMobilePlatform(): "ios" | "android" | null {
  if (isHosted || typeof window === "undefined" || typeof navigator === "undefined" || window.vocabDesktop || window.vocabMobile) return null;
  const userAgent = navigator.userAgent;
  const isIOS = /iPhone|iPad|iPod/i.test(userAgent)
    || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  if (isIOS) return "ios";
  return /Android/i.test(userAgent) ? "android" : null;
}

export function isPwaMobileClient() {
  return getPwaMobilePlatform() !== null && "serviceWorker" in navigator && "indexedDB" in window;
}

export function isPwaRuntimeEnabled() {
  return enabled;
}

export function subscribePwaRuntime(listener: (next: PwaRuntimeState) => void) {
  listeners.add(listener);
  listener(state);
  return () => { listeners.delete(listener); };
}

export function getPwaRuntimeState() {
  return state;
}

export function startPwaRuntime() {
  if (!isPwaMobileClient()) return false;
  enabled = true;
  updateState({ ...state, enabled: true, online: navigator.onLine });
  void loadImpl().then((impl) => { impl.startPwaRuntime(); });
  return true;
}

export async function enqueueOfflinePractice(
  task: PracticeTask,
  body: PracticeAnswer,
): Promise<PracticeResult> {
  const impl = await loadImpl();
  return impl.enqueueOfflinePractice(task, body);
}

export async function cacheCoursePracticeSession(
  session: CoursePracticeSession,
  courseId?: string,
  expectedAccountId?: string | null,
): Promise<boolean> {
  if (!enabled) return false;
  const impl = await loadImpl();
  return expectedAccountId === undefined
    ? impl.cacheCoursePracticeSession(session, courseId)
    : impl.cacheCoursePracticeSession(session, courseId, expectedAccountId);
}

export async function loadOfflineCoursePracticeSnapshot(courseId?: string) {
  if (!enabled) return null;
  const impl = await loadImpl();
  return impl.loadOfflineCoursePracticeSnapshot(courseId);
}

export async function saveCoursePracticeSnapshot(snapshot: CoursePracticeSnapshot) {
  if (!enabled) return;
  const impl = await loadImpl();
  return impl.saveCoursePracticeSnapshot(snapshot);
}

export async function enqueueOfflineCoursePractice(
  card: OfflineCoursePracticeCard,
  userAnswer: string,
  snapshot: CoursePracticeSnapshot,
  expectedAccountId?: string | null,
): Promise<CoursePracticeResult> {
  const impl = await loadImpl();
  return expectedAccountId === undefined
    ? impl.enqueueOfflineCoursePractice(card, userAnswer, snapshot)
    : impl.enqueueOfflineCoursePractice(card, userAnswer, snapshot, expectedAccountId);
}

export async function mergeOfflinePracticeTasks<T>(path: string, value: T): Promise<T> {
  if (!enabled) return value;
  const impl = await loadImpl();
  return impl.mergeOfflinePracticeTasks(path, value);
}

export async function getPwaUnboundSubmissionCount() {
  if (!enabled) return 0;
  const impl = await loadImpl();
  return impl.getPwaUnboundSubmissionCount();
}

export async function adoptPwaUnboundSubmissions(accountId: string) {
  if (!enabled) return 0;
  const impl = await loadImpl();
  return impl.adoptPwaUnboundSubmissions(accountId);
}

export async function retryBlockedPwaSubmissions() {
  if (!enabled) return;
  const impl = await loadImpl();
  return impl.retryBlockedPwaSubmissions();
}

export async function resolvePwaPracticePath(path: string) {
  if (!enabled) return path;
  const impl = await loadImpl();
  return impl.resolvePwaPracticePath(path);
}

export async function completePwaLocalRetry(taskId: string) {
  if (!enabled) return;
  const impl = await loadImpl();
  return impl.completePwaLocalRetry(taskId);
}

export async function warmPwaPracticeCache() {
  if (!enabled || !navigator.onLine || !("caches" in window)) return;
  const impl = await loadImpl();
  return impl.warmPwaPracticeCache();
}
