import { isHosted } from "./hostedMode";
export type VideoSentence = {
  id: string;
  text: string;
  start: number;
  end: number;
};

export type LocalVideoClip = {
  id: string;
  title: string;
  fileName: string;
  mimeType: string;
  size: number;
  createdAt: string;
  updatedAt: string;
  sentences: VideoSentence[];
  learnedWords: string[];
  learningSetId?: string;
  video: Blob;
};

export type VideoLearningCandidate = {
  text: string;
  itemType: "word";
  sentence: VideoSentence;
};

export type LocalVideoSummary = Omit<LocalVideoClip, "video">;
export type VideoTranscriptionStatus = "idle" | "queued" | "running" | "completed" | "failed";
export type SharedVideoClip = Omit<LocalVideoSummary, "sentences" | "learnedWords" | "learningSetId"> & {
  sourceType?: "local" | "ai-engineer";
  sourceUrl?: string | null;
  externalVideoId?: string | null;
  durationSeconds?: number | null;
  sentences: VideoSentence[];
  learnedWords: string[];
  learningSetId?: string;
  transcriptionStatus: VideoTranscriptionStatus;
  transcriptionError?: string | null;
  transcriptionModel?: string | null;
};

export type SharedVideoSummary = Omit<SharedVideoClip, "sentences" | "learnedWords"> & {
  sentenceCount: number;
  learnedWordCount: number;
};

export function videoSummary(clip: SharedVideoClip): SharedVideoSummary {
  const { sentences, learnedWords, ...metadata } = clip;
  return { ...metadata, sentenceCount: sentences.length, learnedWordCount: learnedWords.length };
}

export function sharedVideoFileUrl(id: string): string {
  return `/api/learning/video-library/${encodeURIComponent(id)}/file`;
}

export async function listSharedVideoClips(): Promise<SharedVideoSummary[]> {
  const response = await fetch("/api/learning/video-library?summary=true");
  if (!response.ok) throw new Error("无法读取共享视频库");
  return (await response.json()).clips;
}

export async function uploadSharedVideo(file: File, existingId?: string): Promise<SharedVideoClip> {
  const form = new FormData();
  form.append("file", file);
  if (existingId) form.append("video_id", existingId);
  const response = await fetch("/api/learning/video-library", { method: "POST", body: form });
  if (!response.ok) { const body = await response.json().catch(() => ({})); throw new Error(body.detail || "视频上传失败"); }
  return response.json();
}

export async function getSharedVideoClip(id: string): Promise<SharedVideoClip | undefined> {
  const response = await fetch(`/api/learning/video-library/${encodeURIComponent(id)}`);
  if (response.status === 404) return undefined;
  if (!response.ok) throw new Error("无法读取共享视频");
  return response.json();
}

export async function updateSharedVideoClip(clip: Pick<SharedVideoClip, "id" | "sentences" | "learnedWords">): Promise<void> {
  const response = await fetch(`/api/learning/video-library/${encodeURIComponent(clip.id)}`, {
    method: "PUT", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sentences: clip.sentences, learned_words: clip.learnedWords }),
  });
  if (!response.ok) throw new Error("共享视频字幕保存失败");
}

export async function deleteSharedVideoClip(id: string): Promise<void> {
  const response = await fetch(`/api/learning/video-library/${encodeURIComponent(id)}`, { method: "DELETE" });
  if (!response.ok) throw new Error("共享视频删除失败");
}

const DATABASE_NAME = "learn-english-video-library";
const DATABASE_VERSION = 1;
const STORE_NAME = "clips";

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (isHosted || !("indexedDB" in window)) {
      reject(new Error("当前浏览器不支持本地视频库"));
      return;
    }
    const request = window.indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE_NAME)) {
        request.result.createObjectStore(STORE_NAME, { keyPath: "id" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("无法打开本地视频库"));
  });
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("本地视频操作失败"));
  });
}

function clipSummary(clip: LocalVideoClip): LocalVideoSummary {
  const { video: _video, ...summary } = clip;
  return summary;
}

export async function listLocalVideoClips(): Promise<LocalVideoSummary[]> {
  if (isHosted) return [];
  const database = await openDatabase();
  try {
    const transaction = database.transaction(STORE_NAME, "readonly");
    const clips = await requestResult<LocalVideoClip[]>(transaction.objectStore(STORE_NAME).getAll());
    return clips
      .map(clipSummary)
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  } finally {
    database.close();
  }
}

export async function getLocalVideoClip(id: string): Promise<LocalVideoClip | undefined> {
  if (isHosted) return undefined;
  const database = await openDatabase();
  try {
    const transaction = database.transaction(STORE_NAME, "readonly");
    return await requestResult<LocalVideoClip | undefined>(transaction.objectStore(STORE_NAME).get(id));
  } finally {
    database.close();
  }
}

export async function saveLocalVideoClip(clip: LocalVideoClip): Promise<void> {
  const database = await openDatabase();
  try {
    const transaction = database.transaction(STORE_NAME, "readwrite");
    const committed = new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error || new Error("无法保存视频"));
      transaction.onabort = () => reject(transaction.error || new Error("视频保存已取消"));
    });
    await Promise.all([
      requestResult(transaction.objectStore(STORE_NAME).put(clip)),
      committed,
    ]);
  } finally {
    database.close();
  }
}

export async function deleteLocalVideoClip(id: string): Promise<void> {
  const database = await openDatabase();
  try {
    const transaction = database.transaction(STORE_NAME, "readwrite");
    await requestResult(transaction.objectStore(STORE_NAME).delete(id));
  } finally {
    database.close();
  }
}

function parseTimestamp(value: string): number | null {
  const parts = value.trim().replace(",", ".").split(":");
  if (parts.length < 2 || parts.length > 3) return null;
  const seconds = Number(parts.pop());
  const minutes = Number(parts.pop());
  const hours = parts.length ? Number(parts.pop()) : 0;
  if (![seconds, minutes, hours].every(Number.isFinite)) return null;
  return hours * 3600 + minutes * 60 + seconds;
}

function decodeCaptionText(value: string): string {
  return value
    .replace(/<[^>]*>/g, "")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/\s+/g, " ")
    .trim();
}

export function parseSubtitleFile(source: string): VideoSentence[] {
  const blocks = source.replace(/^\uFEFF/, "").replace(/\r/g, "").split(/\n\s*\n/);
  const cues: VideoSentence[] = [];
  for (const block of blocks) {
    const lines = block.split("\n").map((line) => line.trim()).filter(Boolean);
    const timingIndex = lines.findIndex((line) => line.includes("-->"));
    if (timingIndex < 0) continue;
    const [rawStart, rawEnd] = lines[timingIndex].split("-->");
    const start = parseTimestamp(rawStart || "");
    const end = parseTimestamp((rawEnd || "").trim().split(/\s+/)[0] || "");
    const text = decodeCaptionText(lines.slice(timingIndex + 1).join(" "));
    if (start === null || end === null || end <= start || !text) continue;
    cues.push({ id: `cue-${cues.length + 1}`, text, start, end });
  }
  return groupSubtitleCues(cues);
}

export function extractVideoLearningCandidates(sentences: VideoSentence[]): VideoLearningCandidate[] {
  const candidates: VideoLearningCandidate[] = [];
  const seen = new Set<string>();
  const orderedSentences = [...sentences].sort((left, right) => left.start - right.start);

  for (const sentence of orderedSentences) {
    for (const match of sentence.text.matchAll(/[A-Za-z]+(?:['’][A-Za-z]+)?/g)) {
      const text = match[0];
      const normalized = text.toLocaleLowerCase().replace(/[’]/g, "'");
      if (seen.has(normalized)) continue;
      seen.add(normalized);
      candidates.push({ text, itemType: "word", sentence });
    }
  }
  return candidates;
}

function groupSubtitleCues(cues: VideoSentence[]): VideoSentence[] {
  const sentences: VideoSentence[] = [];
  let pending: VideoSentence | null = null;
  for (const cue of cues) {
    if (!pending) {
      pending = { ...cue };
    } else {
      pending.text = `${pending.text} ${cue.text}`;
      pending.end = cue.end;
    }
    const endsSentence = /[.!?]["')\]]*$/u.test(cue.text);
    const isLongCaption = (pending?.text.length || 0) >= 110 || (pending && pending.end - pending.start >= 8);
    if (pending && (endsSentence || isLongCaption)) {
      sentences.push({ ...pending, id: `sentence-${sentences.length + 1}` });
      pending = null;
    }
  }
  if (pending) sentences.push({ ...pending, id: `sentence-${sentences.length + 1}` });
  return sentences;
}

export function formatVideoTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const wholeSeconds = Math.floor(seconds);
  const minutes = Math.floor(wholeSeconds / 60);
  const remainder = String(wholeSeconds % 60).padStart(2, "0");
  const hours = Math.floor(minutes / 60);
  const displayMinutes = hours ? String(minutes % 60).padStart(2, "0") : String(minutes);
  return hours ? `${hours}:${displayMinutes}:${remainder}` : `${displayMinutes}:${remainder}`;
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 MB";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(bytes >= 10 * 1024 * 1024 ? 0 : 1)} MB`;
}
