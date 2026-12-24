/// <reference lib="webworker" />
import { zipSync } from "fflate";
import type { PyodideInterface } from "pyodide";
import type { WorkerInput, WorkerOutput } from "./types";
import { isCloudRequest } from "./types";
import { decodeBase64, encodeBytes } from "./encoding";
import { createProfileSnapshots, unpackProfile, type ProfileFiles } from "./profileDelta";

let python: PyodideInterface;
let networkOnline = true;
let savedProfileFingerprint: string | null = null;
let captureIncremental: Awaited<ReturnType<typeof createProfileSnapshots>> | undefined;
const base = new URL("../runtime/", self.location.href).href;

function restoreProfile(files: ProfileFiles) {
  for (const [relative, data] of Object.entries(files)) {
    // A profile cannot replace runtime or application code.
    if (relative.startsWith("/") || relative.split("/").includes("..")) throw new Error("本机资料文件路径无效");
    const target = `/profile/${relative}`;
    python.FS.mkdirTree(target.slice(0, target.lastIndexOf("/")));
    python.FS.writeFile(target, data);
  }
}

async function profileSnapshot() {
  const files: Record<string, Uint8Array> = {};
  function walk(directory: string) {
    for (const entry of python.FS.readdir(directory)) {
      if (entry === "." || entry === "..") continue;
      const name = `${directory}/${entry}`;
      if (python.FS.isDir(python.FS.stat(name).mode)) walk(name);
      else files[name.slice("/profile/".length)] = python.FS.readFile(name);
    }
  }
  walk("/profile");
  if (captureIncremental) return { profileUpdate: await captureIncremental(files) };
  // GET routes can update plans and caches, so the HTTP method is not a safe
  // dirty flag. Compare actual bytes, including same-size SQLite changes.
  const fingerprints = await Promise.all(Object.keys(files).sort().map(async name => {
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(files[name])));
    return [name, Array.from(hash, byte => byte.toString(16).padStart(2, "0")).join("")];
  }));
  const fingerprint = JSON.stringify(fingerprints);
  if (fingerprint === savedProfileFingerprint) return {};
  const snapshot = zipSync(files, { level: 1, mtime: new Date("1980-01-01T00:00:00Z") });
  savedProfileFingerprint = fingerprint;
  return { profile: snapshot };
}

// Synchronous HTTPS runs in the worker, never on the UI thread. The Python
// sync transport uses this for the existing Supabase Auth/RPC client.
function networkRequest(method: string, url: string, headers: string, body: string) {
  if (!networkOnline) throw new Error("当前离线");
  if (new URL(url).protocol !== "https:") throw new Error("联网服务必须使用 HTTPS");
  const xhr = new XMLHttpRequest();
  xhr.open(method, url, false);
  xhr.responseType = "arraybuffer";
  xhr.timeout = 30_000;
  for (const [name, value] of Object.entries(JSON.parse(headers) as Record<string, string>)) {
    if (!["host", "content-length", "connection", "accept-encoding"].includes(name.toLowerCase())) xhr.setRequestHeader(name, value);
  }
  xhr.send(body ? decodeBase64(body) : null);
  const bytes = new Uint8Array(xhr.response ?? new ArrayBuffer(0));
  return JSON.stringify({ status: xhr.status, headers: xhr.getAllResponseHeaders(), body: encodeBytes(bytes) });
}

async function asyncNetworkRequest(method: string, url: string, headers: string, body: string) {
  if (!networkOnline) throw new Error("当前离线");
  if (new URL(url).protocol !== "https:") throw new Error("联网服务必须使用 HTTPS");
  const allowed = Object.fromEntries(Object.entries(JSON.parse(headers) as Record<string, string>).filter(([name]) =>
    !["host", "content-length", "connection", "accept-encoding"].includes(name.toLowerCase())));
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  try {
    const response = await fetch(url, { method, headers: allowed,
      body: body ? decodeBase64(body) : undefined, signal: controller.signal, redirect: "error" });
    const bytes = new Uint8Array(await response.arrayBuffer());
    return JSON.stringify({ status: response.status, headers: Array.from(response.headers).map(([key, value]) => `${key}: ${value}`).join("\r\n"), body: encodeBytes(bytes) });
  } finally { clearTimeout(timeout); }
}

async function start(message: Extract<WorkerInput, { type: "start" }>) {
  // Keep the loader and all wheels at local URLs, including on the first launch.
  const { loadPyodide } = await import(/* @vite-ignore */ `${base}pyodide.mjs`);
  python = await loadPyodide({ indexURL: base, stdout: () => {}, stderr: () => {} });
  const manifest = await (await fetch(`${base}packages.json`)).json() as { packages: string[]; wheels: string[] };
  await python.loadPackage(manifest.packages);
  const sitePackages = python.runPython("import site; site.getsitepackages()[0]") as string;
  for (const file of manifest.wheels) {
    python.unpackArchive(new Uint8Array(await (await fetch(`${base}${file}`)).arrayBuffer()), "zip", { extractDir: sitePackages });
  }
  python.unpackArchive(new Uint8Array(await (await fetch(`${base}application.zip`)).arrayBuffer()), "zip", { extractDir: "/application" });
  python.FS.mkdirTree("/profile");
  const restored = message.files ?? (message.profile ? unpackProfile(message.profile) : null);
  if (restored) restoreProfile(restored);
  if (message.journal) captureIncremental = await createProfileSnapshots(restored, message.journal);
  python.registerJsModule("mobile_network", { request: networkRequest, request_async: asyncNetworkRequest });
  python.globals.set("mobile_sync_config", JSON.stringify(message.sync));
  await python.runPythonAsync(await (await fetch(`${base}bootstrap.py`)).text());
}

let sequence = Promise.resolve();
let cloudSequence = Promise.resolve();
let snapshots = Promise.resolve();
self.onmessage = (event: MessageEvent<WorkerInput>) => {
  const message = event.data;
  const operation = async () => {
    const output: WorkerOutput = { id: message.id };
    try {
      if (message.type === "start") await start(message);
      else {
        networkOnline = message.request.online;
        const handler = python.globals.get("mobile_request");
        try { output.response = JSON.parse(await handler(JSON.stringify(message.request))); }
        finally { handler.destroy(); }
      }
    } catch (error) {
      // Keep request bodies, stored secrets and Python tracebacks out of the UI.
      console.error("Local learning operation failed", error instanceof Error ? error.name : "Error");
      output.error = message.type === "start" ? "本机学习资料暂时无法打开，请重试" : "本机操作未完成，请重试";
    }
    const saved = snapshots.then(async () => {
      try {
        // This file route is read-only. Native transcription stages bounded
        // ranges without rescanning every saved media file for each chunk.
        const mediaRead = message.type === "request" && ["GET", "HEAD"].includes(message.request.method)
          && /^\/api\/learning\/video-library\/[^/]+\/file(?:\?|$)/.test(message.request.path);
        if (python && !mediaRead && (message.type !== "start" || !output.error)) Object.assign(output, await profileSnapshot());
      } catch { output.error = "本机资料尚未保存，请重新打开应用"; }
      self.postMessage(output);
    });
    snapshots = saved.catch(() => {});
    await saved;
  };
  // SQLite operations remain ordered; only the async cloud route may yield
  // between committed phases. Never run two exchanges against one cursor.
  if (isCloudRequest(message)) cloudSequence = cloudSequence.then(operation);
  else sequence = sequence.then(operation);
};
