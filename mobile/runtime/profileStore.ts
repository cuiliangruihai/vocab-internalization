export type Files = { read: (name: string) => Promise<string | null>; write: (name: string, value: string) => Promise<void>; remove?: (name: string) => Promise<void>; list?: () => Promise<string[]> };
type Snapshot = { revision: number; digest: string; data: string };

async function digest(bytes: Uint8Array) {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes))), byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function decodeProfileRecord(raw: string) {
  const snapshot = JSON.parse(raw) as Snapshot;
  if (!Number.isSafeInteger(snapshot.revision) || snapshot.revision <= 0 || typeof snapshot.data !== "string") throw new Error("Invalid profile");
  const bytes = decodeBase64(snapshot.data);
  if (await digest(bytes) !== snapshot.digest) throw new Error("Invalid profile checksum");
  return { ...snapshot, bytes };
}

export async function readLegacyProfile(files: Files) {
  const valid = [];
  let foundInvalid = false;
  for (const name of ["learning-profile-a.json", "learning-profile-b.json"]) {
    const raw = await files.read(name);
    if (raw === null) continue;
    try { valid.push({ ...await decodeProfileRecord(raw), name }); }
    catch { foundInvalid = true; }
  }
  valid.sort((a, b) => b.revision - a.revision);
  if (!valid.length && foundInvalid) throw new Error("本机资料校验失败，已保留原文件，请勿清除应用数据");
  return valid[0] ?? null;
}

export function createProfileStore(files: Files) {
  let revision = 0;
  let previousDigest: string | null = null;
  let opened = false;
  const names = ["learning-profile-a.json", "learning-profile-b.json"];
  return {
    async read(): Promise<Uint8Array | null> {
      const latest = await readLegacyProfile(files);
      revision = latest?.revision ?? 0;
      previousDigest = latest?.digest ?? null;
      opened = true;
      return latest?.bytes ?? null;
    },
    async write(bytes: Uint8Array) {
      if (!opened) throw new Error("请先打开本机资料");
      const hash = await digest(bytes);
      if (hash === previousDigest) return;
      const next = revision + 1;
      // Write the other slot; a partial or failed write leaves the last
      // acknowledged snapshot intact. The checksum detects interrupted writes.
      await files.write(names[next % 2], JSON.stringify({ revision: next, digest: hash, data: encodeBytes(bytes) }));
      revision = next;
      previousDigest = hash;
    },
  };
}
import { decodeBase64, encodeBytes } from "./encoding.ts";

