import { Capacitor, registerPlugin } from "@capacitor/core";
import { Directory, Filesystem } from "@capacitor/filesystem";
import { request } from "../api/client";
import { encodeBytes } from "../../mobile/runtime/encoding";
import { getSharedVideoClip, sharedVideoFileUrl, type VideoSentence, type VideoTranscriptionStatus } from "./localVideoLibrary";

export type VideoTranscriptionJob = {
  video_id: string;
  status: VideoTranscriptionStatus;
  error?: string | null;
  model?: string | null;
  progress?: number;
};

interface NativeTranscriptionPlugin {
  transcribe(options: { path: string; jobId: string }): Promise<{ sentences: VideoSentence[] }>;
  cancel(options: { jobId: string }): Promise<void>;
  addListener(event: "progress", callback: (value: { jobId: string; progress: number }) => void): Promise<{ remove(): Promise<void> }>;
}

const native = registerPlugin<NativeTranscriptionPlugin>("LocalVideoTranscription");
type NativeJob = { job: VideoTranscriptionJob; jobId: string; controller: AbortController; nativeStarted: boolean };
const jobs = new Map<string, NativeJob>();
const cacheDirectory = "vocab-transcription";
const chunkSize = 4 * 1024 * 1024;
let cleanup: Promise<unknown> | undefined;

export function nativeVideoTranscriptionAvailable(): boolean {
  return Capacitor.getPlatform() === "ios" && Capacitor.isPluginAvailable("LocalVideoTranscription");
}

export function getNativeVideoTranscriptionJob(id: string): VideoTranscriptionJob | undefined {
  const value = jobs.get(id)?.job;
  return value ? { ...value } : undefined;
}

export function getVideoTranscriptionStatus(id: string): Promise<VideoTranscriptionJob> {
  const local = getNativeVideoTranscriptionJob(id);
  return local ? Promise.resolve(local) : request(`/learning/video-library/${encodeURIComponent(id)}/transcription`);
}

export async function startVideoTranscription(id: string): Promise<VideoTranscriptionJob> {
  if (!nativeVideoTranscriptionAvailable()) {
    return request(`/learning/video-library/${encodeURIComponent(id)}/transcription`, { method: "POST" });
  }
  const previous = jobs.get(id);
  if (previous && ["queued", "running"].includes(previous.job.status)) return { ...previous.job };
  const entry: NativeJob = { job: { video_id: id, status: "queued", progress: 0 },
    jobId: crypto.randomUUID(), controller: new AbortController(), nativeStarted: false };
  jobs.set(id, entry);
  void runNativeTranscription(id, entry);
  return { ...entry.job };
}

export function cancelVideoTranscription(id: string): void {
  const entry = jobs.get(id);
  if (!entry || !["queued", "running"].includes(entry.job.status)) return;
  entry.controller.abort();
  if (entry.nativeStarted) void native.cancel({ jobId: entry.jobId }).catch(() => {});
}

async function runNativeTranscription(id: string, entry: NativeJob) {
  let path: string | undefined;
  let listener: Awaited<ReturnType<NativeTranscriptionPlugin["addListener"]>> | undefined;
  try {
    // A stopped app can leave a staged file. This directory contains only
    // disposable transcription inputs, never the user's saved video library.
    cleanup ??= Filesystem.rmdir({ directory: Directory.Cache, path: cacheDirectory, recursive: true }).catch(() => {});
    await cleanup;
    const clip = await getSharedVideoClip(id);
    if (!clip) throw new Error("视频不存在");
    if (!clip.size) throw new Error("视频文件为空，请重新导入");
    const extension = clip.fileName.match(/\.(mp4|m4v|mov|webm)$/i)?.[1].toLowerCase() || "mp4";
    path = `${cacheDirectory}/${entry.jobId}.${extension}`;
    const signal = entry.controller.signal;
    for (let offset = 0; offset < clip.size; offset += chunkSize) {
      signal.throwIfAborted();
      const end = Math.min(offset + chunkSize, clip.size) - 1;
      const response = await fetch(sharedVideoFileUrl(id), { headers: { Range: `bytes=${offset}-${end}` }, signal });
      if (response.status !== 206 || response.headers.get("content-range") !== `bytes ${offset}-${end}/${clip.size}`) {
        throw new Error("无法读取视频文件，请重新打开视频");
      }
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.length !== end - offset + 1) throw new Error("视频文件不完整，请重新导入");
      const options = { directory: Directory.Cache, path, data: encodeBytes(bytes) };
      if (offset === 0) await Filesystem.writeFile({ ...options, recursive: true });
      else await Filesystem.appendFile(options);
    }
    signal.throwIfAborted();
    listener = await native.addListener("progress", value => {
      if (value.jobId === entry.jobId && !signal.aborted) {
        entry.job.status = "running";
        entry.job.progress = Math.max(0, Math.min(99, Math.floor(value.progress)));
      }
    });
    const file = await Filesystem.getUri({ directory: Directory.Cache, path });
    signal.throwIfAborted();
    entry.nativeStarted = true;
    const result = await native.transcribe({ path: file.uri, jobId: entry.jobId });
    signal.throwIfAborted();
    // The API saves captions alone and compares the original captions inside
    // the transaction. Concurrent word additions and manual subtitles survive.
    entry.job = await request<VideoTranscriptionJob>(`/learning/video-library/${encodeURIComponent(id)}/transcription/local-result`, {
      method: "PUT", body: JSON.stringify({ expected_sentences: clip.sentences, sentences: result.sentences }),
    });
    entry.job.progress = 100;
  } catch (error) {
    entry.job = { video_id: id, status: "failed", error: entry.controller.signal.aborted ? "转录已取消"
      : error instanceof Error ? error.message : "视频转录失败，请重试" };
  } finally {
    await listener?.remove().catch(() => {});
    if (path) await Filesystem.deleteFile({ directory: Directory.Cache, path }).catch(() => {});
  }
}
