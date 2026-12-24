import { notifyDataMutation } from "../lib/dataEvents";
import { checkDesktopNetwork } from "../lib/desktopNetwork";
import {
  cacheCoursePracticeSession,
  enqueueOfflinePractice,
  enqueueOfflineCoursePractice,
  completePwaLocalRetry,
  isPwaRuntimeEnabled,
  mergeOfflinePracticeTasks,
  resolvePwaPracticePath,
} from "../lib/pwaRuntime";
import { getSyncSession } from "../lib/syncSession";
import type { CoursePracticeSession, CoursePracticeSnapshot, OfflineCoursePracticeCard, PracticeTask } from "../types";

const API = "/api";
const REQUEST_TIMEOUT_MS = 12_000;
type ApiRequestInit = RequestInit & {
  timeoutMs?: number;
  offlinePracticeTask?: PracticeTask;
  offlineCourseTask?: OfflineCoursePracticeCard;
  offlineCourseSnapshot?: CoursePracticeSnapshot;
  offlineCourseAccountId?: string | null;
};

function createRequestAbortController(timeoutMs: number, externalSignal?: AbortSignal | null) {
  const controller = new AbortController();
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) controller.abort();
    else externalSignal.addEventListener("abort", onExternalAbort, { once: true });
  }
  const timeoutId = window.setTimeout(() => controller.abort(), timeoutMs);
  return {
    signal: controller.signal,
    cleanup: () => {
      window.clearTimeout(timeoutId);
      externalSignal?.removeEventListener("abort", onExternalAbort);
    },
  };
}

export async function request<T>(path: string, options: ApiRequestInit = {}): Promise<T> {
  checkDesktopNetwork(path, options.method);
  const { timeoutMs = REQUEST_TIMEOUT_MS, offlinePracticeTask, offlineCourseTask, offlineCourseSnapshot, offlineCourseAccountId, signal: externalSignal, ...fetchOptions } = options;
  const isCoursePracticeSessionRequest = path === "/learning/course-tasks/practice"
    && (fetchOptions.method || "GET").toUpperCase() === "POST";
  const courseCacheAccountId = isCoursePracticeSessionRequest ? getSyncSession()?.user.id ?? null : undefined;
  const expectedOfflineCourseAccountId = offlineCourseTask && offlineCourseSnapshot
    ? offlineCourseAccountId !== undefined ? offlineCourseAccountId : getSyncSession()?.user.id ?? null
    : undefined;
  const requestPath = offlinePracticeTask ? await resolvePwaPracticePath(path) : path;
  let response: Response;
  const abortControl = createRequestAbortController(timeoutMs, externalSignal);
  try {
    response = await fetch(`${API}${requestPath}`, {
      headers: { "Content-Type": "application/json" },
      ...fetchOptions,
      signal: abortControl.signal,
    });
  } catch (error) {
    const practicePost = fetchOptions.method?.toUpperCase() === "POST" && Boolean(offlinePracticeTask);
    const coursePost = fetchOptions.method?.toUpperCase() === "POST" && Boolean(offlineCourseTask && offlineCourseSnapshot);
    const networkFailure = !navigator.onLine || error instanceof TypeError
      || (error instanceof DOMException && error.name === "AbortError");
    if (practicePost && networkFailure && isPwaRuntimeEnabled() && offlinePracticeTask) {
      const answer = typeof fetchOptions.body === "string" ? JSON.parse(fetchOptions.body) : {};
      return await enqueueOfflinePractice(offlinePracticeTask, answer) as T;
    }
    if (coursePost && networkFailure && isPwaRuntimeEnabled() && offlineCourseTask && offlineCourseSnapshot) {
      if ((getSyncSession()?.user.id ?? null) !== expectedOfflineCourseAccountId) {
        throw new Error("同步账户已切换，请重新载入课程练习后作答");
      }
      const answer = typeof fetchOptions.body === "string" ? JSON.parse(fetchOptions.body) as { user_answer?: string } : {};
      if (!answer.user_answer) throw new Error("请选择课程题目中的答案");
      return await enqueueOfflineCoursePractice(
        offlineCourseTask,
        answer.user_answer,
        offlineCourseSnapshot,
        expectedOfflineCourseAccountId ?? null,
      ) as T;
    }
    if (error instanceof DOMException && error.name === "AbortError") {
      if (externalSignal?.aborted) throw error;
      throw new Error("请求超时，请稍后重试");
    }
    throw new Error(window.vocabDesktop ? "本地学习服务暂不可用，请重启应用" : "无法连接后端服务，请确认项目正在运行");
  } finally {
    abortControl.cleanup();
  }
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.detail || body.error || "请求失败");
  }
  const method = (fetchOptions.method || "GET").toUpperCase();
  if (!["GET", "HEAD", "OPTIONS"].includes(method) && path !== "/items/matches" && !path.startsWith("/sync/")) notifyDataMutation();
  if (response.status === 204) return undefined as T;
  const value = await response.json() as T;
  if (isCoursePracticeSessionRequest) {
    if ((getSyncSession()?.user.id ?? null) !== (courseCacheAccountId ?? null)) {
      throw new Error("同步账户已切换，请重新载入课程练习");
    }
  }
  if (isPwaRuntimeEnabled() && isCoursePracticeSessionRequest) {
    const body = typeof fetchOptions.body === "string" ? JSON.parse(fetchOptions.body) as { course_id?: string } : {};
    await cacheCoursePracticeSession(value as CoursePracticeSession, body.course_id, courseCacheAccountId ?? null);
  }
  if (offlinePracticeTask) await completePwaLocalRetry(offlinePracticeTask.id);
  return await mergeOfflinePracticeTasks(path, value);
}

export async function requestBlob(path: string, options: ApiRequestInit = {}): Promise<Blob> {
  checkDesktopNetwork(path, options.method);
  const { timeoutMs = REQUEST_TIMEOUT_MS, signal: externalSignal, ...fetchOptions } = options;
  const abortControl = createRequestAbortController(timeoutMs, externalSignal);
  let response: Response;
  try {
    response = await fetch(`${API}${path}`, {
      headers: { "Content-Type": "application/json" },
      ...fetchOptions,
      signal: abortControl.signal,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      if (externalSignal?.aborted) throw error;
      throw new Error("请求超时，请稍后重试");
    }
    throw new Error(window.vocabDesktop ? "本地学习服务暂不可用，请重启应用" : "无法连接后端服务，请确认项目正在运行");
  } finally {
    abortControl.cleanup();
  }
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.detail || body.error || "请求失败");
  }
  return response.blob();
}

export async function upload<T>(path: string, form: FormData): Promise<T> {
  checkDesktopNetwork(path, "POST");
  let response: Response;
  try {
    response = await fetch(`${API}${path}`, { method: "POST", body: form });
  } catch {
    throw new Error(window.vocabDesktop ? "本地学习服务暂不可用，请重启应用" : "无法连接后端服务，请确认项目正在运行");
  }
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.detail || body.error || "上传失败");
  }
  notifyDataMutation();
  return response.json();
}
