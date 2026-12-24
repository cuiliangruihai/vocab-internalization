import { Capacitor, CapacitorHttp } from "@capacitor/core";
import { request } from "../api/client";
import type { SharedVideoClip } from "./localVideoLibrary";

export function aiEngineerTalkUrl(value: string): string {
  let url: URL;
  try { url = new URL(value.trim()); }
  catch { throw new Error("请粘贴完整的 AI Engineer 演讲链接"); }
  if (url.protocol !== "https:" || url.username || url.password || url.port
    || !["ai.engineer", "www.ai.engineer", "github-main-preview.ai.engineer"].includes(url.hostname)
    || !/^\/talks\/[A-Za-z0-9_-]+\/?$/.test(url.pathname)) {
    throw new Error("目前支持 AI Engineer 的 HTTPS 演讲页面链接");
  }
  url.hash = "";
  url.search = "";
  return url.href;
}

export async function importAIEngineerTalk(value: string): Promise<SharedVideoClip & { existing: boolean }> {
  const url = aiEngineerTalkUrl(value);
  let pageHtml: string | undefined;
  if (Capacitor.isNativePlatform()) {
    // The public transcript API permits CORS; the talk HTML does not. Fetch
    // only this allowlisted page through the native HTTP bridge.
    const response = await CapacitorHttp.get({ url, responseType: "text", disableRedirects: true,
      connectTimeout: 15_000, readTimeout: 20_000 });
    if (response.status !== 200 || typeof response.data !== "string") {
      throw new Error("无法读取演讲页面，请检查网络后重试");
    }
    if (new TextEncoder().encode(response.data).length > 2 * 1024 * 1024) throw new Error("演讲页面过大，无法导入");
    pageHtml = response.data;
  }
  return request("/learning/video-library/import-url", {
    method: "POST", timeoutMs: 60_000,
    body: JSON.stringify({ url, ...(pageHtml === undefined ? {} : { page_html: pageHtml }) }),
  });
}
