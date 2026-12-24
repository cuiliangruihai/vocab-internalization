import { readProfile, writeProfile, writeProfileUpdate } from "./storage";
import type { WorkerInput, WorkerOutput } from "./types";
import { isCloudRequest } from "./types";
import { decodeBase64, encodeBytes } from "./encoding";

export async function startLocalApi() {
  const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
  let id = 0;
  let saves: Promise<unknown> = Promise.resolve();
  let sequence: Promise<unknown> = Promise.resolve();
  let failed = false;
  const waiting = new Map<number, { resolve: (value: WorkerOutput) => void; reject: (reason: Error) => void }>();
  worker.onmessage = (event: MessageEvent<WorkerOutput>) => {
    const pending = waiting.get(event.data.id);
    waiting.delete(event.data.id);
    // Responses can finish while cloud I/O is awaiting. Persist snapshots in
    // the order the worker captured them before acknowledging any operation.
    const saved = saves.then(async () => {
      if (failed) throw new Error("本机资料尚未保存，请重新打开应用");
      if (event.data.profile || event.data.profileUpdate) {
        try {
          if (event.data.profileUpdate) await writeProfileUpdate(event.data.profileUpdate);
          else await writeProfile(event.data.profile!);
        }
        catch {
          failed = true;
          throw new Error("无法保存本机资料，请检查手机存储空间后重新打开应用");
        }
      }
      if (event.data.error) throw new Error(event.data.error);
      return event.data;
    });
    saves = saved.catch(() => {});
    saved.then(value => pending?.resolve(value), error => pending?.reject(error));
  };
  worker.onerror = () => {
    failed = true;
    for (const pending of waiting.values()) pending.reject(new Error("本机学习服务已停止，请重新打开应用"));
    waiting.clear();
  };
  function execute(message: Omit<Extract<WorkerInput, { type: "start" }>, "id"> | Omit<Extract<WorkerInput, { type: "request" }>, "id">) {
    const dispatch = () => {
      if (failed) return Promise.reject(new Error("本机资料尚未保存，请重新打开应用"));
      const requestId = ++id;
      return new Promise<WorkerOutput>((resolve, reject) => {
        waiting.set(requestId, { resolve, reject });
        const transfer = message.type === "start" && message.files
          ? [...new Set(Object.values(message.files).map(data => data.buffer as ArrayBuffer))] : [];
        worker.postMessage({ ...message, id: requestId }, transfer);
      });
    };
    if (isCloudRequest(message)) return dispatch();
    const result = sequence.then(dispatch);
    sequence = result.catch(() => {});
    return result;
  }
  try {
    await execute({ type: "start", ...await readProfile(), sync: {
      url: import.meta.env.VITE_SUPABASE_URL || "",
      key: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || "",
    } });
  } catch (error) { worker.terminate(); throw error; }

  const networkFetch = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const rawUrl = input instanceof Request ? input.url : String(input);
    const url = new URL(rawUrl, window.location.href);
    if (url.origin !== window.location.origin || !url.pathname.startsWith("/api/")) return networkFetch(input, init);
    const request = new Request(url.href, input instanceof Request ? input : undefined);
    const merged = new Request(request, init);
    if (merged.signal.aborted) throw new DOMException("Aborted", "AbortError");
    // Reuse local recordings first. Uncached mobile pronunciation uses device
    // speech immediately instead of blocking the learning worker on a network lookup.
    const pronunciation = merged.method === "GET" && url.pathname === "/api/pronunciation";
    const unsupportedImport = merged.method === "POST" && (
      ["/api/reading/pdf-import", "/api/reading/audio-import"].includes(url.pathname)
      || /^\/api\/(?:exams\/[^/]+\/(?:retry|audio\/sync)|learning\/video-library\/[^/]+\/transcription|reading\/articles\/[^/]+\/transcription\/retry)$/.test(url.pathname)
      || ["/api/wordbook/enrich", "/api/decks/tree/enrich", "/api/decks/tree/enrich-all"].includes(url.pathname)
    );
    if (unsupportedImport) return Response.json({ detail: "手机版暂不支持这项资料处理，请先在电脑端完成" }, { status: 501 });
    let localRequest = merged;
    if (merged.method === "POST" && url.pathname === "/api/exams/import") {
      try {
        const form = await merged.formData();
        const file = form.get("file");
        if (!(file instanceof File)) return Response.json({ detail: "请选择 PDF 文件" }, { status: 400 });
        if (!file.size) return Response.json({ detail: "PDF 文件为空" }, { status: 400 });
        if (file.size > 50 * 1024 * 1024) return Response.json({ detail: "PDF 文件不能超过 50 MB" }, { status: 413 });
        if (!file.name.toLowerCase().endsWith(".pdf") && file.type !== "application/pdf") {
          return Response.json({ detail: "试卷只支持 PDF 文件" }, { status: 400 });
        }
        const { extractLocalPdfPages } = await import("../../src/lib/localPdf");
        const extracted = await extractLocalPdfPages(file);
        form.set("mobile_pages", JSON.stringify(extracted.pages));
        if (extracted.scanned) form.set("mobile_ocr", "1");
        const headers = new Headers(merged.headers);
        headers.delete("content-type");
        localRequest = new Request(merged.url, { method: merged.method, headers, body: form, signal: merged.signal });
      } catch (error) {
        if (merged.signal.aborted) throw new DOMException("Aborted", "AbortError");
        return Response.json({ detail: error instanceof Error ? error.message : "无法读取 PDF，请重试" }, { status: 400 });
      }
    }
    if (merged.method === "POST" && /^\/api\/exams\/[^/]+\/answer-key$/.test(url.pathname)) {
      try {
        const form = await merged.formData();
        const file = form.get("file");
        const existingText = String(form.get("text") || "").trim();
        if (file instanceof File && !existingText) {
          if (!file.size) return Response.json({ detail: "答案文件为空" }, { status: 400 });
          if (file.size > 20 * 1024 * 1024) return Response.json({ detail: "答案文件不能超过 20 MB" }, { status: 413 });
          const extension = file.name.toLowerCase().split(".").pop();
          if (extension === "pdf") {
            const { extractLocalPdfPages } = await import("../../src/lib/localPdf");
            form.set("text", (await extractLocalPdfPages(file)).pages.join("\n"));
          } else if (extension === "txt" || extension === "md") {
            form.set("text", await file.text());
          } else {
            return Response.json({ detail: "手机暂不能识别图片答案，请粘贴答案文字" }, { status: 400 });
          }
        }
        const headers = new Headers(merged.headers);
        headers.delete("content-type");
        localRequest = new Request(merged.url, { method: merged.method, headers, body: form, signal: merged.signal });
      } catch (error) {
        if (merged.signal.aborted) throw new DOMException("Aborted", "AbortError");
        return Response.json({ detail: error instanceof Error ? error.message : "无法读取答案文件，请重试" }, { status: 400 });
      }
    }
    const body = ["GET", "HEAD"].includes(localRequest.method) ? "" : encodeBytes(new Uint8Array(await localRequest.arrayBuffer()));
    let output: WorkerOutput;
    try {
      output = await execute({ type: "request", request: {
        method: localRequest.method, path: `${pronunciation ? "/api/pronunciation/saved" : url.pathname}${url.search}`, headers: Object.fromEntries(localRequest.headers), body, online: navigator.onLine,
      } });
    } catch (error) {
      // Preserve controlled local errors through the shared HTTP-shaped client.
      return Response.json({ detail: error instanceof Error ? error.message : "本机操作未完成，请重试" }, { status: 503 });
    }
    const response = output.response!;
    if (pronunciation && response.status === 200) {
      const cached = JSON.parse(new TextDecoder().decode(decodeBase64(response.body)));
      if (!cached.phonetics?.length) {
        const word = url.searchParams.get("text")?.trim() ?? "";
        if (word) return Response.json({ provider: "device_speech", word, source_urls: [], saved: false, phonetics: [{
          audio_url: `vocab-speech:${encodeURIComponent(word)}`, phonetic: null, accent: "英语",
          speaker: "设备语音（合成）", source_url: null, license_name: null, license_url: null, saved: false,
        }] });
      }
    }
    // A local write is acknowledged only after the native filesystem write.
    // Once queued, it finishes even if the caller's UI timeout expires.
    return new Response([204, 205, 304].includes(response.status) || merged.method === "HEAD" ? null : decodeBase64(response.body), {
      status: response.status, headers: response.headers,
    });
  };
}
