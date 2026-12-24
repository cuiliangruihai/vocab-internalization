import { isHosted } from "./hostedMode";
import { openDB, type DBSchema, type IDBPDatabase } from "idb";
import { notifyDataMutation } from "./dataEvents";
import type {
  CoursePracticeCard,
  CoursePracticeResult,
  CoursePracticeSession,
  CoursePracticeSnapshot,
  OfflineCoursePracticeCard,
  PracticeResult,
  PracticeTask,
  SkillName,
  TodayCourseTasks,
} from "../types";
import { getSyncSession, subscribeSyncSession } from "./syncSession";
import { PWA_PRACTICE_AUDIO_URL_PATTERN } from "./pwaAudioRoutes";

type PracticeAnswer = { user_answer?: string | null; self_rating?: string | null };
type PendingPracticeSubmission = {
  kind: "practice";
  id: string;
  taskId: string;
  path: string;
  body: PracticeAnswer;
  createdAt: number;
  accountId?: string | null;
  retryLocalId: string | null;
  state: "pending" | "blocked";
  error?: string;
};
type PendingCourseSubmission = {
  kind: "course";
  id: string;
  taskId: string;
  courseId: string;
  body: { user_answer: string };
  createdAt: number;
  accountId?: string | null;
  state: "pending" | "blocked";
  error?: string;
};
type QueuedSubmission =
  | { kind: "practice"; entry: PendingPracticeSubmission }
  | { kind: "course"; entry: PendingCourseSubmission };
type LocalRetryTask = {
  localId: string;
  actualId: string | null;
  accountId: string | null;
  task: PracticeTask;
};
type CachedCourseSession = {
  key: string;
  studyDate: string;
  accountId: string | null;
  snapshot: CoursePracticeSnapshot;
};

interface PwaDatabase extends DBSchema {
  practiceOutbox: {
    key: string;
    value: PendingPracticeSubmission;
    indexes: { "by-created": number; "by-task": string };
  };
  courseOutbox: {
    key: string;
    value: PendingCourseSubmission;
    indexes: { "by-created": number; "by-course": string };
  };
  courseSessions: { key: string; value: CachedCourseSession };
  retryTasks: { key: string; value: LocalRetryTask };
  metadata: { key: string; value: { key: string; value: string } };
}

export type PwaRuntimeState = {
  enabled: boolean;
  online: boolean;
  phase: "idle" | "offline" | "syncing" | "needs-attention" | "account-paused";
  pendingCount: number;
  message: string;
};

const DB_NAME = "learn-english-pwa-v1";
const API = "/api";
const RETRY_ID_PREFIX = "offline-retry:";
const SYNC_STATUS_TIMEOUT_MS = 10_000;
const QUEUE_SUBMISSION_TIMEOUT_MS = 15_000;
const listeners = new Set<(state: PwaRuntimeState) => void>();
let databasePromise: Promise<IDBPDatabase<PwaDatabase>> | null = null;
let flushPromise: Promise<void> | null = null;
let retryTimer: number | null = null;
let retryDelayMs = 5_000;
let active = false;
let enabled = false;
let accountPauseMessage = "";
let accountPauseReason: "foreign-queue" | "unbound-queue" | "device-binding" | "status-unavailable" | null = null;
let accountPauseAccountId: string | null = null;
let state: PwaRuntimeState = {
  enabled: false,
  online: typeof navigator === "undefined" ? true : navigator.onLine,
  phase: "idle",
  pendingCount: 0,
  message: "",
};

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

function db() {
  databasePromise ??= openDB<PwaDatabase>(DB_NAME, 4, {
    upgrade(database) {
      if (!database.objectStoreNames.contains("practiceOutbox")) {
        const outbox = database.createObjectStore("practiceOutbox", { keyPath: "id" });
        outbox.createIndex("by-created", "createdAt");
        outbox.createIndex("by-task", "taskId");
      }
      if (!database.objectStoreNames.contains("courseOutbox")) {
        const outbox = database.createObjectStore("courseOutbox", { keyPath: "id" });
        outbox.createIndex("by-created", "createdAt");
        outbox.createIndex("by-course", "courseId");
      }
      if (!database.objectStoreNames.contains("courseSessions")) database.createObjectStore("courseSessions", { keyPath: "key" });
      if (!database.objectStoreNames.contains("retryTasks")) database.createObjectStore("retryTasks", { keyPath: "localId" });
      if (!database.objectStoreNames.contains("metadata")) database.createObjectStore("metadata", { keyPath: "key" });
    },
  });
  return databasePromise;
}

function updateState(next: Partial<PwaRuntimeState>) {
  state = { ...state, ...next, enabled };
  for (const listener of listeners) listener(state);
}

async function readQueue() {
  const database = await db();
  return database.getAllFromIndex("practiceOutbox", "by-created");
}

async function readSubmissions(): Promise<QueuedSubmission[]> {
  const database = await db();
  const [practice, courses] = await Promise.all([
    database.getAllFromIndex("practiceOutbox", "by-created"),
    database.getAllFromIndex("courseOutbox", "by-created"),
  ]);
  return [
    ...practice.map((entry) => ({ kind: "practice" as const, entry })),
    ...courses.map((entry) => ({ kind: "course" as const, entry })),
  ].sort((left, right) => left.entry.createdAt - right.entry.createdAt);
}

async function refreshState() {
  if (!enabled) return;
  const accountId = currentPwaAccountId();
  const queue = await readSubmissions();
  if (currentPwaAccountId() !== accountId) return;
  const ownedQueue = queue.filter(({ entry }) => (entry.accountId ?? null) === accountId);
  const unboundQueue = queue.filter(({ entry }) => (entry.accountId ?? null) === null);
  if (!queue.length) {
    clearAccountPause();
  } else if (!ownedQueue.length) {
    if (accountId && unboundQueue.length) {
      setAccountPause("unbound-queue", accountId, `有 ${unboundQueue.length} 条手机离线结果尚未关联账户；请在设置中预览并确认归入当前账户`);
    } else {
      setAccountPause("foreign-queue", accountId, accountId
        ? "有离线练习属于另一个同步账户；请切回作答时使用的账户后再同步"
        : "有离线练习属于已退出的同步账户；请登录原账户后再同步");
    }
  } else if (accountPauseReason === "foreign-queue"
    || (accountPauseReason === "unbound-queue" && !unboundQueue.length)
    || accountPauseAccountId !== accountId) {
    clearAccountPause();
  }
  const blocked = ownedQueue.find(({ entry }) => entry.state === "blocked");
  updateState({
    online: navigator.onLine,
    pendingCount: ownedQueue.length,
    phase: blocked
      ? "needs-attention"
      : accountPauseMessage
        ? "account-paused"
        : navigator.onLine
          ? "idle"
          : "offline",
    message: blocked?.entry.error || accountPauseMessage,
  });
}

function setAccountPause(
  reason: "foreign-queue" | "unbound-queue" | "device-binding" | "status-unavailable",
  accountId: string | null,
  message: string,
) {
  accountPauseReason = reason;
  accountPauseAccountId = accountId;
  accountPauseMessage = message;
}

function clearAccountPause() {
  accountPauseReason = null;
  accountPauseAccountId = null;
  accountPauseMessage = "";
}

async function nextOutboxCreatedAt(
  get: () => Promise<{ value: string } | undefined>,
  put: (value: { key: string; value: string }) => Promise<unknown>,
) {
  const previous = Number((await get())?.value ?? 0);
  const createdAt = Math.max(Date.now(), previous + 1);
  await put({ key: "last-outbox-created-at", value: String(createdAt) });
  return createdAt;
}

async function afterOutboxWrite() {
  await refreshState();
  if (navigator.onLine) scheduleQueueRetry(0);
}

function normalizeAnswer(answer?: string | null) {
  return (answer || "").trim().toLowerCase().split(/\s+/).filter(Boolean).join(" ");
}

function optimisticResult(task: PracticeTask, answer: PracticeAnswer, retryId: string | null): PracticeResult {
  const selfRating = answer.self_rating ?? null;
  const userAnswer = answer.user_answer ?? "";
  const selfCheck = ["speaking_self_check", "usage_self_check"].includes(task.task_type) || selfRating !== null;
  const isCorrect = selfCheck
    ? selfRating === "success"
    : task.task_type === "spelling_input"
      ? normalizeAnswer(userAnswer) === normalizeAnswer(task.correct_answer)
      : userAnswer === task.correct_answer;
  const retryRequired = !isCorrect && selfRating !== "almost";
  const feedback = userAnswer === "__unknown__"
    ? "已标记为不知道（离线保存，联网后提交）"
    : isCorrect
      ? "回答正确（离线保存，联网后提交）"
      : selfRating === "almost"
        ? "差一点（离线保存，联网后提交）"
        : "本次还没掌握（离线保存，联网后提交）";
  return {
    is_correct: isCorrect,
    self_rating: selfRating,
    feedback,
    correct_answer: task.correct_answer,
    score_change: 0,
    skill: task.skill,
    new_skill_score: task.word_card_item?.skills?.[task.skill as SkillName] ?? 0,
    linked_skill: null,
    linked_score_change: 0,
    new_linked_skill_score: null,
    linked_next_review_at: null,
    item_status: task.word_card_item?.status ?? "learning",
    unit_complete: false,
    unit_result: null,
    retry_required: retryRequired,
    retry_task_id: retryRequired ? retryId : null,
    offline_saved: true,
  };
}

/*
 * Account pause helpers deliberately keep device-binding failures separate from
 * queue ownership: an account with its own queued entries may still sync those
 * entries while preserving another account's pending work on this device.
 */

export async function enqueueOfflinePractice(
  task: PracticeTask,
  answer: PracticeAnswer,
): Promise<PracticeResult> {
  if (!enabled) throw new Error("当前设备不支持离线练习");
  const accountId = currentPwaAccountId();
  const database = await db();
  const existing = await database.getAllFromIndex("practiceOutbox", "by-task", task.id);
  if (currentPwaAccountId() !== accountId) throw new Error("同步账户已切换，请重新载入练习后作答");
  if (existing.some((entry) => (entry.accountId ?? null) === accountId)) {
    throw new Error("这道题已保存在离线队列中，联网后会继续提交");
  }
  if (task.id.startsWith(RETRY_ID_PREFIX)) {
    const retry = await database.get("retryTasks", task.id);
    if (!retry || retry.accountId !== accountId) throw new Error("这道离线重试题属于另一个同步账户");
    if (currentPwaAccountId() !== accountId) throw new Error("同步账户已切换，请重新载入练习后作答");
  }

  const id = crypto.randomUUID();
  const retryLocalId = `${RETRY_ID_PREFIX}${id}`;
  const isCorrect = task.task_type === "speaking_self_check" || task.task_type === "usage_self_check"
    ? answer.self_rating === "success"
    : task.task_type === "spelling_input"
      ? normalizeAnswer(answer.user_answer) === normalizeAnswer(task.correct_answer)
      : answer.user_answer === task.correct_answer;
  const shouldRetry = !isCorrect && answer.self_rating !== "almost";
  const retryId = shouldRetry ? retryLocalId : null;
  const retryTask = shouldRetry ? { ...task, id: retryLocalId } : null;
  const transaction = database.transaction(["practiceOutbox", "retryTasks", "metadata"], "readwrite");
  const metadata = transaction.objectStore("metadata");
  const createdAt = await nextOutboxCreatedAt(
    () => metadata.get("last-outbox-created-at"),
    (value) => metadata.put(value),
  );
  const submission: PendingPracticeSubmission = {
    kind: "practice",
    id,
    taskId: task.id,
    path: `/practice/${encodeURIComponent(task.id)}/submit`,
    body: answer,
    createdAt,
    accountId,
    retryLocalId: retryId,
    state: "pending",
  };

  await transaction.objectStore("practiceOutbox").add(submission);
  if (retryTask) {
    await transaction.objectStore("retryTasks").put({
      localId: retryLocalId,
      actualId: null,
      accountId,
      task: retryTask,
    });
  }
  await transaction.done;
  await afterOutboxWrite();
  return optimisticResult(task, answer, retryId);
}

function currentPwaAccountId() {
  return getSyncSession()?.user.id ?? null;
}

async function fetchPwaResponse(input: RequestInfo | URL, init: RequestInit, timeoutMs: number) {
  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(input, { ...init, signal: controller.signal });
    const body = await response.arrayBuffer();
    return new Response(body.byteLength ? body : null, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  } finally {
    window.clearTimeout(timeoutId);
  }
}

async function fetchPwaSyncStatus() {
  return fetchPwaResponse(`${API}/sync/status`, { headers: { Accept: "application/json" } }, SYNC_STATUS_TIMEOUT_MS);
}

function courseSessionKey(courseId: string | undefined, accountId: string | null) {
  return `course:${courseId ?? "all"}:account:${encodeURIComponent(accountId ?? "anonymous")}`;
}

export async function cacheCoursePracticeSession(session: CoursePracticeSession, courseId?: string, expectedAccountId = currentPwaAccountId()) {
  if (!enabled) return false;
  let accountId = expectedAccountId;
  try {
    const response = await fetchPwaSyncStatus();
    if (!response.ok) return false;
    const status = await response.json() as { account_id?: string | null };
    if (status.account_id) accountId = status.account_id;
  } catch {
    return false;
  }
  const database = await db();
  const key = courseSessionKey(courseId, accountId);
  const allPending = await database.getAll("courseOutbox");
  const pending = allPending.filter((entry) => (entry.accountId ?? null) === accountId
    && (!courseId || entry.courseId === courseId));
  if (pending.length) return false;
  const snapshot: CoursePracticeSnapshot = {
    session,
    queue: session.tasks,
    total: session.tasks.length,
    completed: 0,
    result: null,
    selected: "",
    activeCourseId: courseId,
  };
  await database.put("courseSessions", { key, studyDate: session.progress.study_date, accountId, snapshot });
  return true;
}

export async function loadOfflineCoursePracticeSnapshot(courseId?: string) {
  if (!enabled) return null;
  const database = await db();
  const today = studyDateKey();
  const accountId = currentPwaAccountId();
  const sessions = (await database.getAll("courseSessions")).filter((entry) =>
    entry.studyDate === today && entry.accountId === accountId);
  const hasLocalWork = (entry: CachedCourseSession) => Boolean(entry.snapshot.queue.length || entry.snapshot.result);
  const specific = courseId ? sessions.find((entry) => entry.key === courseSessionKey(courseId, accountId)) : undefined;
  if (courseId) return specific?.snapshot ?? null;
  const all = sessions.find((entry) => entry.key === courseSessionKey(undefined, accountId));
  const cached = (all && hasLocalWork(all) ? all : undefined)
    ?? sessions.find(hasLocalWork)
    ?? all
    ?? sessions[0];
  if (!cached || cached.studyDate !== today) return null;
  return cached.snapshot;
}

export async function saveCoursePracticeSnapshot(snapshot: CoursePracticeSnapshot) {
  if (!enabled) return;
  const accountId = currentPwaAccountId();
  const key = courseSessionKey(snapshot.activeCourseId, accountId);
  const database = await db();
  await database.put("courseSessions", {
    key,
    studyDate: snapshot.session.progress.study_date,
    accountId,
    snapshot,
  });
}

function optimisticCourseResult(task: OfflineCoursePracticeCard, answer: string, session: CoursePracticeSession): CoursePracticeResult {
  return {
    correct: answer === task.correct_answer,
    correct_answer: task.correct_answer,
    title: task.title,
    explanation: task.explanation,
    examples: task.examples,
    progress: session.progress,
    offline_saved: true,
  };
}

export async function enqueueOfflineCoursePractice(
  task: OfflineCoursePracticeCard,
  answer: string,
  snapshot: CoursePracticeSnapshot,
  expectedAccountId = currentPwaAccountId(),
) {
  if (!enabled) throw new Error("当前设备不支持离线课程练习");
  const accountId = currentPwaAccountId();
  if (accountId !== expectedAccountId) throw new Error("同步账户已切换，请重新载入课程练习后作答");
  const database = await db();
  const id = crypto.randomUUID();
  const transaction = database.transaction(["courseOutbox", "courseSessions", "metadata"], "readwrite");
  const metadata = transaction.objectStore("metadata");
  const createdAt = await nextOutboxCreatedAt(
    () => metadata.get("last-outbox-created-at"),
    (value) => metadata.put(value),
  );
  const result = optimisticCourseResult(task, answer, snapshot.session);
  if (currentPwaAccountId() !== expectedAccountId) {
    transaction.abort();
    await transaction.done.catch(() => undefined);
    throw new Error("同步账户已切换，请重新载入课程练习后作答");
  }
  const submission: PendingCourseSubmission = {
    kind: "course",
    id,
    taskId: task.id,
    courseId: task.course_id,
    body: { user_answer: answer },
    createdAt,
    accountId,
    state: "pending",
  };
  await transaction.objectStore("courseOutbox").add(submission);
  await transaction.objectStore("courseSessions").put({
    key: courseSessionKey(snapshot.activeCourseId, accountId),
    studyDate: snapshot.session.progress.study_date,
    accountId,
    snapshot: { ...snapshot, result, selected: answer },
  });
  await transaction.done;
  await afterOutboxWrite();
  return result;
}

export async function mergeOfflinePracticeTasks<T>(path: string, value: T): Promise<T> {
  if (!enabled || !path.startsWith("/practice/today")) return value;
  if (!value || typeof value !== "object" || !("tasks" in value) || !Array.isArray((value as { tasks: unknown }).tasks)) return value;
  const accountId = currentPwaAccountId();
  const database = await db();
  const [queue, retries] = await Promise.all([
    readQueue(),
    database.getAll("retryTasks"),
  ]);
  if (currentPwaAccountId() !== accountId) return value;
  const hiddenIds = new Set(queue
    .filter((entry) => (entry.accountId ?? null) === accountId)
    .map((entry) => entry.taskId));
  const tasks = (value as { tasks: PracticeTask[] }).tasks.filter((task) => !hiddenIds.has(task.id));
  const includedIds = new Set(tasks.map((task) => task.id));
  for (const retry of retries) {
    if (retry.accountId !== accountId) continue;
    const task = { ...retry.task, id: retry.actualId ?? retry.localId };
    if (!hiddenIds.has(task.id) && !includedIds.has(task.id)) {
      tasks.push(task);
      includedIds.add(task.id);
    }
  }
  return { ...value, tasks };
}

function parseApiError(detail: unknown) {
  return typeof detail === "string" ? detail : "练习同步失败，请检查后重试";
}

async function fetchTodayTasks(): Promise<PracticeTask[]> {
  const response = await fetch(`${API}/practice/today`, { headers: { Accept: "application/json" } });
  if (!response.ok) return [];
  const result = await response.json() as { tasks?: PracticeTask[] };
  return Array.isArray(result.tasks) ? result.tasks : [];
}

async function aliasRetryTask(entry: PendingPracticeSubmission, actualId: string | null) {
  if (!entry.retryLocalId) return;
  const accountId = entry.accountId ?? null;
  if (currentPwaAccountId() !== accountId) return;
  const database = await db();
  const retry = await database.get("retryTasks", entry.retryLocalId);
  if (!retry || retry.accountId !== accountId || currentPwaAccountId() !== accountId) return;
  if (actualId) {
    await database.put("retryTasks", {
      ...retry,
      actualId,
      task: { ...retry.task, id: actualId },
    });
  } else {
    await database.delete("retryTasks", entry.retryLocalId);
  }
}

async function matchRetryTask(entry: PendingPracticeSubmission) {
  if (!entry.retryLocalId) return null;
  const accountId = entry.accountId ?? null;
  if (currentPwaAccountId() !== accountId) return null;
  const database = await db();
  const retry = await database.get("retryTasks", entry.retryLocalId);
  if (!retry || retry.accountId !== accountId || currentPwaAccountId() !== accountId) return null;
  const candidates = await fetchTodayTasks();
  if (currentPwaAccountId() !== accountId) return null;
  return candidates.find((task) => task.item_id === retry.task.item_id
    && task.skill === retry.task.skill
    && task.task_type === retry.task.task_type
    && task.prompt === retry.task.prompt)?.id ?? null;
}

async function markBlocked(submission: QueuedSubmission, message: string) {
  if (currentPwaAccountId() !== (submission.entry.accountId ?? null)) return;
  const database = await db();
  if (currentPwaAccountId() !== (submission.entry.accountId ?? null)) return;
  if (submission.kind === "practice") {
    await database.put("practiceOutbox", { ...submission.entry, state: "blocked", error: message });
  } else {
    await database.put("courseOutbox", { ...submission.entry, state: "blocked", error: message });
  }
  updateState({ phase: "needs-attention", message, online: navigator.onLine });
}

function scheduleQueueRetry(delay = retryDelayMs) {
  if (!enabled || !navigator.onLine) return;
  if (retryTimer !== null) window.clearTimeout(retryTimer);
  retryTimer = window.setTimeout(() => {
    retryTimer = null;
    void flushQueue();
  }, delay);
}

async function queueAccountMatches(queue: QueuedSubmission[], accountId: string | null) {
  if (currentPwaAccountId() !== accountId) return false;
  if (!queue.length) {
    clearAccountPause();
    return true;
  }
  const ownedQueue = queue.filter(({ entry }) => (entry.accountId ?? null) === accountId);
  if (!ownedQueue.length) {
    const unboundQueue = queue.filter(({ entry }) => (entry.accountId ?? null) === null);
    if (accountId && unboundQueue.length) {
      setAccountPause("unbound-queue", accountId, `有 ${unboundQueue.length} 条手机离线结果尚未关联账户；请在设置中预览并确认归入当前账户`);
    } else {
      setAccountPause("foreign-queue", accountId, accountId
        ? "有离线练习属于另一个同步账户；请切回作答时使用的账户后再同步"
        : "有离线练习属于已退出的同步账户；请登录原账户后再同步");
    }
    updateState({ phase: "account-paused", online: navigator.onLine, pendingCount: 0, message: accountPauseMessage });
    return false;
  }

  try {
    const response = await fetchPwaSyncStatus();
    if (!response.ok) throw new Error("无法读取本机同步账户");
    const status = await response.json() as { account_id?: string | null };
    if (currentPwaAccountId() !== accountId) return false;
    if (status.account_id && status.account_id !== accountId) {
      setAccountPause("device-binding", accountId, accountId
        ? "这台设备已绑定另一个同步账户；离线练习保留在本机，请切回原账户后同步"
        : "这台设备已绑定同步账户；请登录原账户后再提交离线练习");
      updateState({ phase: "account-paused", online: navigator.onLine, message: accountPauseMessage });
      return false;
    }
  } catch {
    if (currentPwaAccountId() !== accountId) return false;
    setAccountPause("status-unavailable", accountId, "暂时无法确认同步账户，离线练习仍保留在本机");
    updateState({ phase: "account-paused", online: navigator.onLine, message: accountPauseMessage });
    scheduleQueueRetry(Math.max(retryDelayMs, 15_000));
    return false;
  }

  clearAccountPause();
  return true;
}

async function flushQueue() {
  if (!enabled || !navigator.onLine || flushPromise) return flushPromise;
  const accountId = currentPwaAccountId();
  flushPromise = (async () => {
    const database = await db();
    let changed = false;
    const queue = await readSubmissions();
    if (currentPwaAccountId() !== accountId || !await queueAccountMatches(queue, accountId)) {
      return;
    }
    const ownedQueue = queue.filter(({ entry }) => (entry.accountId ?? null) === accountId);
    for (const submission of ownedQueue) {
      if (currentPwaAccountId() !== accountId) break;
      const { entry } = submission;
      if (entry.state === "blocked") break;
      let taskId = entry.taskId;
      if (submission.kind === "practice" && taskId.startsWith(RETRY_ID_PREFIX)) {
        const retry = await database.get("retryTasks", taskId);
        if (currentPwaAccountId() !== accountId) break;
        if (!retry || retry.accountId !== (entry.accountId ?? null)) {
          await markBlocked(submission, "离线重试题属于另一个同步账户，已保留在本机");
          break;
        }
        if (!retry?.actualId) {
          await markBlocked(submission, "离线重试题尚未与服务器任务对应，请重新连接后重试");
          break;
        }
        taskId = retry.actualId;
      }
      updateState({ phase: "syncing", online: navigator.onLine, message: "正在提交离线练习" });
      let response: Response;
      try {
        if (currentPwaAccountId() !== accountId) break;
        const path = submission.kind === "course"
          ? `/learning/course-tasks/practice/${encodeURIComponent(taskId)}/submit`
          : `/practice/${encodeURIComponent(taskId)}/submit`;
        response = await fetchPwaResponse(`${API}${path}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(entry.body),
        }, QUEUE_SUBMISSION_TIMEOUT_MS);
      } catch {
        if (currentPwaAccountId() !== accountId) break;
        updateState({ phase: "offline", online: navigator.onLine, message: "离线练习已保存在本机，联网后继续提交" });
        scheduleQueueRetry();
        break;
      }
      if (currentPwaAccountId() !== accountId) break;
      if (response.ok) {
        if (submission.kind === "practice") {
          const result = await response.json() as { retry_task_id?: string | null };
          await aliasRetryTask(submission.entry, result.retry_task_id ?? null);
        } else {
          await response.body?.cancel();
        }
      } else {
        const body = await response.json().catch(() => ({})) as { detail?: unknown };
        const detail = parseApiError(body.detail);
        if (submission.kind === "course" && response.status === 409 && detail === "这张知识卡今天已经完成") {
          // A retry after a lost response is safe because the server has already committed this card.
        } else if (submission.kind === "practice" && response.status === 409 && detail === "练习任务已经提交") {
          await aliasRetryTask(submission.entry, await matchRetryTask(submission.entry));
        } else {
          await markBlocked(submission, `离线练习暂未同步：${detail}`);
          break;
        }
      }
      if (currentPwaAccountId() !== accountId) break;
      if (submission.kind === "practice") {
        if (entry.taskId.startsWith(RETRY_ID_PREFIX)) {
          const retry = await database.get("retryTasks", entry.taskId);
          if (currentPwaAccountId() !== accountId) break;
          if (retry && retry.accountId !== (entry.accountId ?? null)) {
            await markBlocked(submission, "离线重试题属于另一个同步账户，已保留在本机");
            break;
          }
          await database.delete("retryTasks", entry.taskId);
        }
        if (currentPwaAccountId() !== accountId) break;
        await database.delete("practiceOutbox", entry.id);
      } else {
        if (currentPwaAccountId() !== accountId) break;
        await database.delete("courseOutbox", entry.id);
      }
      changed = true;
    }
    await refreshState();
    if (changed) {
      retryDelayMs = 5_000;
      notifyDataMutation();
    } else if (navigator.onLine && state.phase !== "needs-attention" && state.pendingCount) {
      retryDelayMs = Math.min(retryDelayMs * 2, 60_000);
      scheduleQueueRetry();
    }
  })().catch(() => {
    if (currentPwaAccountId() !== accountId) return;
    updateState({ phase: "offline", online: navigator.onLine, message: "离线练习已保存在本机，联网后继续提交" });
    if (navigator.onLine) {
      retryDelayMs = Math.min(retryDelayMs * 2, 60_000);
      scheduleQueueRetry(retryDelayMs);
    }
  }).finally(() => { flushPromise = null; });
  return flushPromise;
}

export function subscribePwaRuntime(listener: (next: PwaRuntimeState) => void) {
  listeners.add(listener);
  listener(state);
  return () => { listeners.delete(listener); };
}

export function getPwaRuntimeState() {
  return state;
}

export async function getPwaUnboundSubmissionCount() {
  if (!enabled) return 0;
  const database = await db();
  const [practice, courses] = await Promise.all([
    database.getAll("practiceOutbox"),
    database.getAll("courseOutbox"),
  ]);
  return practice.filter((entry) => (entry.accountId ?? null) === null).length
    + courses.filter((entry) => (entry.accountId ?? null) === null).length;
}

export async function adoptPwaUnboundSubmissions(accountId: string) {
  if (!enabled || !accountId || currentPwaAccountId() !== accountId) return 0;
  const database = await db();
  const transaction = database.transaction(
    ["practiceOutbox", "courseOutbox", "retryTasks", "courseSessions"],
    "readwrite",
  );
  const practiceStore = transaction.objectStore("practiceOutbox");
  const courseStore = transaction.objectStore("courseOutbox");
  const retryStore = transaction.objectStore("retryTasks");
  const sessionStore = transaction.objectStore("courseSessions");
  const [practice, courses, retries, sessions] = await Promise.all([
    practiceStore.getAll(),
    courseStore.getAll(),
    retryStore.getAll(),
    sessionStore.getAll(),
  ]);
  if (currentPwaAccountId() !== accountId) {
    transaction.abort();
    await transaction.done.catch(() => undefined);
    return 0;
  }

  const unboundPractice = practice.filter((entry) => (entry.accountId ?? null) === null);
  const unboundCourses = courses.filter((entry) => (entry.accountId ?? null) === null);
  for (const entry of unboundPractice) await practiceStore.put({ ...entry, accountId });
  for (const entry of unboundCourses) await courseStore.put({ ...entry, accountId });
  for (const retry of retries) {
    if ((retry.accountId ?? null) === null && unboundPractice.some((entry) => entry.retryLocalId === retry.localId)) {
      await retryStore.put({ ...retry, accountId });
    }
  }
  if (unboundCourses.length) {
    const unboundCourseIds = new Set(unboundCourses.map((entry) => entry.courseId));
    for (const session of sessions) {
      if ((session.accountId ?? null) !== null || !unboundCourseIds.has(session.snapshot.activeCourseId ?? "")) continue;
      const key = courseSessionKey(session.snapshot.activeCourseId, accountId);
      const current = await sessionStore.get(key);
      if (!current || (session.snapshot.result && !current.snapshot.result)) {
        await sessionStore.put({ ...session, key, accountId });
      }
      await sessionStore.delete(session.key);
    }
  }
  await transaction.done;
  await refreshState();
  await flushQueue();
  return unboundPractice.length + unboundCourses.length;
}

export async function retryBlockedPwaSubmissions() {
  if (!enabled) return;
  const accountId = currentPwaAccountId();
  const database = await db();
  const queue = await readSubmissions();
  if (currentPwaAccountId() !== accountId) return;
  for (const submission of queue) {
    if (currentPwaAccountId() !== accountId) return;
    if ((submission.entry.accountId ?? null) !== accountId) continue;
    if (submission.entry.state !== "blocked") continue;
    if (submission.kind === "practice") {
      await database.put("practiceOutbox", { ...submission.entry, state: "pending", error: undefined });
    } else {
      await database.put("courseOutbox", { ...submission.entry, state: "pending", error: undefined });
    }
  }
  await refreshState();
  await flushQueue();
}

export async function resolvePwaPracticePath(path: string) {
  if (!enabled) return path;
  const match = path.match(/^\/practice\/([^/]+)\/submit$/);
  if (!match) return path;
  const encodedTaskId = match[1];
  if (!encodedTaskId) return path;
  const taskId = decodeURIComponent(encodedTaskId);
  if (!taskId.startsWith(RETRY_ID_PREFIX)) return path;
  const accountId = currentPwaAccountId();
  const database = await db();
  let retry = await database.get("retryTasks", taskId);
  if (!retry) throw new Error("离线重试题已过期，请重新载入今日计划");
  if (currentPwaAccountId() !== accountId || retry.accountId !== accountId) {
    throw new Error("这道离线重试题属于另一个同步账户，请切回原账户后重试");
  }
  if (!retry.actualId && !navigator.onLine) return path;
  if (!retry.actualId && navigator.onLine) {
    await flushQueue();
    if (currentPwaAccountId() !== accountId) throw new Error("同步账户已切换，请重新载入练习后作答");
    retry = await database.get("retryTasks", taskId);
  }
  if (currentPwaAccountId() !== accountId || retry?.accountId !== accountId) {
    throw new Error("这道离线重试题属于另一个同步账户，请切回原账户后重试");
  }
  if (!retry?.actualId) throw new Error("上一道离线练习仍在同步，请稍后重试");
  return `/practice/${encodeURIComponent(retry.actualId)}/submit`;
}

export async function completePwaLocalRetry(taskId: string) {
  if (!enabled || !taskId.startsWith(RETRY_ID_PREFIX)) return;
  const accountId = currentPwaAccountId();
  const database = await db();
  const retry = await database.get("retryTasks", taskId);
  if (retry?.accountId === accountId && currentPwaAccountId() === accountId) {
    await database.delete("retryTasks", taskId);
  }
}

export function startPwaRuntime() {
  if (!isPwaMobileClient()) return false;
  enabled = true;
  updateState({ enabled: true, online: navigator.onLine });
  if (active) return true;
  active = true;
  const onOnline = () => { void flushQueue(); void warmPwaPracticeCache(); };
  const onOffline = () => { void refreshState(); };
  const onVisible = () => { if (document.visibilityState === "visible") void flushQueue(); };
  subscribeSyncSession(() => { void refreshState().then(() => flushQueue()); });
  window.addEventListener("online", onOnline);
  window.addEventListener("offline", onOffline);
  document.addEventListener("visibilitychange", onVisible);
  void refreshState().then(() => flushQueue());
  return true;
}

function studyDateKey() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date());
  const value = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  return new Date(Date.UTC(value("year"), value("month") - 1, value("day"), value("hour") - 4)).toISOString().slice(0, 10);
}

function coursePlanSignature(summary: TodayCourseTasks) {
  return JSON.stringify({
    study_date: summary.study_date,
    pending_card_count: summary.pending_card_count,
    completed_card_count: summary.completed_card_count,
    total_card_count: summary.total_card_count,
    tasks: summary.tasks.map(({ id, card_count, completed_card_count }) => ({ id, card_count, completed_card_count })),
  });
}

async function warmCoursePracticeCache(database: IDBPDatabase<PwaDatabase>) {
  const accountId = currentPwaAccountId();
  const summaryResponse = await fetch(`${API}/learning/course-tasks`, { headers: { Accept: "application/json" } });
  if (!summaryResponse.ok) return;
  const summary = await summaryResponse.json() as TodayCourseTasks;
  const signature = coursePlanSignature(summary);
  const metadataKey = `warmed-course-plan-v2:${summary.study_date}:${encodeURIComponent(accountId ?? "anonymous")}`;
  if ((await database.get("metadata", metadataKey))?.value === signature) return;
  if (summary.pending_card_count === 0) {
    await database.put("metadata", { key: metadataKey, value: signature });
    return;
  }

  const requests: Array<{ courseId?: string }> = [{ courseId: undefined }];
  for (const task of summary.tasks) {
    if (task.completed_card_count >= task.card_count) continue;
    if (requests.some((entry) => entry.courseId === task.course_id)) continue;
    requests.push({ courseId: task.course_id });
  }
  for (const request of requests) {
    const response = await fetch(`${API}/learning/course-tasks/practice`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ course_id: request.courseId, include_offline_materials: true }),
    });
    if (!response.ok) return;
    const session = await response.json() as CoursePracticeSession;
    if (!session.tasks.length) continue;
    if (!await cacheCoursePracticeSession(session, request.courseId, accountId)) return;
  }
  await database.put("metadata", { key: metadataKey, value: signature });
}

async function cachePracticeAudio(audioUrls: Set<string>) {
  if (!audioUrls.size) return;
  const cache = await caches.open("pwa-practice-audio-v1");
  for (const value of audioUrls) {
    const url = new URL(value, window.location.origin);
    if (url.origin !== window.location.origin || !PWA_PRACTICE_AUDIO_URL_PATTERN.test(url.href)) continue;
    if (await cache.match(url.href)) continue;
    const response = await fetch(url.href, { headers: { Accept: "audio/*" } });
    if (!response.ok || !response.headers.get("content-type")?.startsWith("audio/")) continue;
    await cache.put(url.href, response.clone());
  }
}

const MAX_PRONUNCIATION_UPLOAD_BYTES = 10 * 1024 * 1024;

function approvedPronunciationAudioUrl(value: string, provider: string) {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || (url.port && url.port !== "443")) return null;
    const allowedHosts = provider === "lingua_libre"
      ? ["upload.wikimedia.org"]
      : provider === "free_dictionary"
        ? ["api.dictionaryapi.dev", "ssl.gstatic.com"]
        : [];
    return allowedHosts.includes(url.hostname.toLowerCase()) ? url : null;
  } catch {
    return null;
  }
}

async function cacheBrowserFetchedPronunciation(text: string, pronunciation: {
  provider?: string;
  word?: string;
  phonetics?: Array<{
    audio_url?: string;
    phonetic?: string | null;
    accent?: string | null;
    source_url?: string | null;
    license_name?: string | null;
    license_url?: string | null;
    speaker?: string | null;
    saved?: boolean;
  }>;
}) {
  if (!pronunciation.provider || !Array.isArray(pronunciation.phonetics)) return pronunciation;
  const phonetics = [...pronunciation.phonetics];
  for (let index = 0; index < phonetics.length; index += 1) {
    const recording = phonetics[index];
    if (!recording?.audio_url) continue;
    const source = approvedPronunciationAudioUrl(recording.audio_url, pronunciation.provider);
    if (!source) continue;
    try {
      const response = await fetch(source.href, { credentials: "omit", mode: "cors" });
      if (!response.ok) continue;
      const resolvedUrl = response.url ? approvedPronunciationAudioUrl(response.url, pronunciation.provider) : source;
      if (!resolvedUrl || !response.headers.get("content-type")?.toLowerCase().startsWith("audio/")) continue;
      const contentLength = Number(response.headers.get("content-length"));
      if (Number.isFinite(contentLength) && contentLength > MAX_PRONUNCIATION_UPLOAD_BYTES) continue;
      const audio = await response.blob();
      if (!audio.size || audio.size > MAX_PRONUNCIATION_UPLOAD_BYTES) continue;

      const form = new FormData();
      form.append("text", pronunciation.word || text);
      form.append("provider", pronunciation.provider);
      if (recording.source_url) form.append("source_url", recording.source_url);
      if (recording.accent) form.append("accent", recording.accent);
      if (recording.speaker) form.append("speaker", recording.speaker);
      if (recording.phonetic) form.append("phonetic", recording.phonetic);
      if (recording.license_name) form.append("license_name", recording.license_name);
      if (recording.license_url) form.append("license_url", recording.license_url);
      const fileName = decodeURIComponent(source.pathname.split("/").pop() || "pronunciation.mp3");
      form.append("audio", audio, fileName);
      const cachedResponse = await fetch(`${API}/pronunciation/cache`, { method: "POST", body: form });
      if (!cachedResponse.ok) continue;
      const saved = await cachedResponse.json() as { phonetics?: Array<{ audio_url: string; source_url?: string | null }> };
      const savedRecording = saved.phonetics?.find((entry) => entry.source_url === recording.source_url)
        ?? saved.phonetics?.[0];
      if (savedRecording?.audio_url) phonetics[index] = { ...recording, audio_url: savedRecording.audio_url, saved: true };
    } catch {
      // Cross-origin audio may deny browser access; the ordinary online player remains available.
    }
  }
  return { ...pronunciation, phonetics };
}

async function warmListeningPronunciation(texts: Set<string>, audioUrls: Set<string>) {
  const pending = [...texts];
  if (!pending.length) return;
  const pronunciationCache = await caches.open("pwa-pronunciation-v1");
  const worker = async () => {
    while (pending.length) {
      const text = pending.pop();
      if (!text) continue;
      const request = new Request(`${API}/pronunciation?text=${encodeURIComponent(text)}`, {
        headers: { Accept: "application/json" },
      });
      try {
        const response = await fetch(request);
        if (!response.ok) continue;
        const pronunciation = await cacheBrowserFetchedPronunciation(text, await response.clone().json());
        await pronunciationCache.put(request, new Response(JSON.stringify(pronunciation), {
          headers: { "Content-Type": "application/json" },
        }));
        for (const recording of pronunciation.phonetics ?? []) {
          if (recording.audio_url) audioUrls.add(recording.audio_url);
        }
      } catch {
        // A missing or unavailable recording should not prevent the text plan from being cached.
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, pending.length) }, worker));
}

export async function warmPwaPracticeCache() {
  if (!enabled || !navigator.onLine || !("caches" in window)) return;
  const date = studyDateKey();
  try {
    const database = await db();
    const courseWarm = warmCoursePracticeCache(database).catch(() => undefined);
    const audioUrls = new Set<string>();
    const pronunciationTerms = new Set<string>();
    const planCache = await caches.open("pwa-today-plan-v1");
    const collectPlanMaterials = async (response: Response) => {
      const plan = await response.json().catch(() => null) as { tasks?: PracticeTask[] } | null;
      for (const task of plan?.tasks ?? []) {
        if (task.source_audio_url) audioUrls.add(task.source_audio_url);
        else if (task.task_type === "listening_choice" && task.item_text?.trim()) pronunciationTerms.add(task.item_text.trim());
      }
    };
    if ((await database.get("metadata", "warmed-study-date"))?.value !== date) {
      const skillResponse = await fetch(`${API}/settings`, { headers: { Accept: "application/json" } });
      const cachedSettingsResponse = skillResponse.clone();
      const settings = skillResponse.ok ? await skillResponse.json() as { practice?: { mixed_skills?: SkillName[] } } : {};
      if (skillResponse.ok && !navigator.serviceWorker.controller) {
        const cache = await caches.open("pwa-settings-v1");
        await cache.put(new Request(`${API}/settings`), cachedSettingsResponse);
      }
      const skills = Array.isArray(settings.practice?.mixed_skills) ? settings.practice.mixed_skills : ["reading"];
      const urls = [
        `${API}/practice/today?include_tasks=false`,
        `${API}/practice/today`,
        ...Array.from(new Set(skills)).map((skill) => `${API}/practice/today?skill=${encodeURIComponent(skill)}`),
      ];
      let warmed = true;
      for (const url of urls) {
        const response = await fetch(url, { headers: { Accept: "application/json" } });
        if (!response.ok) { warmed = false; break; }
        if (!navigator.serviceWorker.controller) await planCache.put(new Request(url), response.clone());
        await collectPlanMaterials(response.clone());
      }
      if (warmed) await database.put("metadata", { key: "warmed-study-date", value: date });
    } else {
      for (const request of await planCache.keys()) {
        if (new URL(request.url).pathname !== `${API}/practice/today`) continue;
        const response = await planCache.match(request);
        if (response) await collectPlanMaterials(response);
      }
    }
    await warmListeningPronunciation(pronunciationTerms, audioUrls);
    await Promise.all([courseWarm, cachePracticeAudio(audioUrls)]);
  } catch {
    // A failed warm-up leaves the last successful cache and is retried next time.
  }
}
