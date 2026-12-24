import type { ProfileFiles, ProfileHistory, ProfileUpdate } from "./profileDelta";

export type LocalRequest = { method: string; path: string; headers: Record<string, string>; body: string; online: boolean };
export type LocalResponse = { status: number; headers: Record<string, string>; body: string };
export type WorkerInput =
  | { id: number; type: "start"; profile: Uint8Array | null; files?: ProfileFiles; journal?: ProfileHistory; sync: { url: string; key: string } }
  | { id: number; type: "request"; request: LocalRequest };
export type WorkerOutput = { id: number; response?: LocalResponse; profile?: Uint8Array; profileUpdate?: ProfileUpdate; error?: string };

export function isCloudRequest(message: Pick<WorkerInput, "type"> & { request?: LocalRequest }) {
  return message.type === "request" && !!message.request && (
    /^\/api\/sync\/(?:signup|login|refresh|me|logout|run)(?:\?|$)/.test(message.request.path)
    || message.request.method === "POST" && /^\/api\/settings\/tts\/preview(?:\?|$)/.test(message.request.path)
  );
}
