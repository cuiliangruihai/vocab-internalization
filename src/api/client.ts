import { notifyDataMutation } from "../lib/dataEvents";

const API = "/api";
const REQUEST_TIMEOUT_MS = 12_000;
type ApiRequestInit = RequestInit & { timeoutMs?: number };

export async function request<T>(path: string, options: ApiRequestInit = {}): Promise<T> {
  let response: Response;
  const controller = new AbortController();
  const { timeoutMs = REQUEST_TIMEOUT_MS, ...fetchOptions } = options;
  const timeoutId = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    response = await fetch(`${API}${path}`, {
      headers: { "Content-Type": "application/json" },
      ...fetchOptions,
      signal: controller.signal,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      throw new Error("请求超时，请稍后重试");
    }
    throw new Error("无法连接后端服务，请确认项目正在运行");
  } finally {
    window.clearTimeout(timeoutId);
  }
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.detail || body.error || "请求失败");
  }
  const method = (fetchOptions.method || "GET").toUpperCase();
  if (!["GET", "HEAD", "OPTIONS"].includes(method) && path !== "/items/matches") notifyDataMutation();
  if (response.status === 204) return undefined as T;
  return response.json();
}

export async function upload<T>(path: string, form: FormData): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${API}${path}`, { method: "POST", body: form });
  } catch {
    throw new Error("无法连接后端服务，请确认项目正在运行");
  }
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.detail || body.error || "上传失败");
  }
  notifyDataMutation();
  return response.json();
}
