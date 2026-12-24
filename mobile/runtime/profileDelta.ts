import { unzipSync, zipSync } from "fflate";

export type ProfileFiles = Record<string, Uint8Array>;
export type ProfileHistory = { count: number; bytes: number; base?: ProfileDescription };
export type ProfileUpdate = { kind: "snapshot" | "delta" | "checkpoint"; data: Uint8Array; from: string; to: string; base?: string; description?: ProfileDescription };
const chunkSize = 16 * 1024;
const encoder = new TextEncoder();
export const profileZipOptions = { level: 1 as const, mtime: new Date("1980-01-01T00:00:00Z") };

export async function profileDigest(bytes: Uint8Array) {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes))), n => n.toString(16).padStart(2, "0")).join("");
}

export function validProfilePath(name: string) {
  return !!name && !name.startsWith("/") && !name.includes("\\") && !name.split("/").some(part => part === ".." || part === "." || !part);
}

export function unpackProfile(data: Uint8Array): ProfileFiles {
  const files = unzipSync(data);
  if (Object.keys(files).some(name => !validProfilePath(name))) throw new Error("本机资料文件路径无效");
  return files;
}

export type ProfileDescription = { fingerprint: string; files: Record<string, { size: number; hashes: string[] }> };
export async function describeProfile(files: ProfileFiles): Promise<ProfileDescription> {
  const entries = await Promise.all(Object.keys(files).sort().map(async name => {
    if (!validProfilePath(name)) throw new Error("本机资料文件路径无效");
    const data = files[name];
    const hashes: string[] = [];
    // Bound outstanding crypto jobs, particularly on smaller Android devices.
    for (let start = 0; start < data.length; start += chunkSize * 64) {
      hashes.push(...await Promise.all(Array.from({ length: Math.min(64, Math.ceil((data.length - start) / chunkSize)) }, (_, index) =>
        profileDigest(data.subarray(start + index * chunkSize, start + (index + 1) * chunkSize)))));
    }
    return [name, { size: data.length, hashes }] as const;
  }));
  return { files: Object.fromEntries(entries), fingerprint: await profileDigest(encoder.encode(JSON.stringify(entries))) };
}

export async function profileFingerprint(files: ProfileFiles) { return (await describeProfile(files)).fingerprint; }

type DeltaManifest = { version: 1; removed: string[]; files: Array<{ name: string; size: number; chunks: Array<{ offset: number; entry: string }> }> };
export function applyProfileDelta(files: ProfileFiles, bytes: Uint8Array, inPlace = false): ProfileFiles {
  const archive = unzipSync(bytes);
  const manifest = JSON.parse(new TextDecoder().decode(archive["manifest.json"])) as DeltaManifest;
  if (manifest.version !== 1 || !Array.isArray(manifest.files) || !Array.isArray(manifest.removed)) throw new Error("本机增量资料无效");
  const result = inPlace ? files : { ...files };
  for (const name of manifest.removed) {
    if (!validProfilePath(name)) throw new Error("本机增量资料路径无效");
    delete result[name];
  }
  const seen = new Set<string>();
  for (const file of manifest.files) {
    if (!validProfilePath(file.name) || seen.has(file.name) || !Number.isSafeInteger(file.size) || file.size < 0 || !Array.isArray(file.chunks)) throw new Error("本机增量资料无效");
    seen.add(file.name);
    const existing = Object.hasOwn(result, file.name) ? result[file.name] : undefined;
    const data = inPlace && existing?.length === file.size ? existing : new Uint8Array(file.size);
    if (data !== existing && existing) data.set(existing.subarray(0, file.size));
    const offsets = new Set<number>();
    for (const chunk of file.chunks) {
      const part = archive[chunk.entry];
      if (!part || !Number.isSafeInteger(chunk.offset) || chunk.offset < 0 || chunk.offset % chunkSize || offsets.has(chunk.offset)
        || part.length !== Math.min(chunkSize, file.size - chunk.offset)) throw new Error("本机增量资料块无效");
      offsets.add(chunk.offset);
      data.set(part, chunk.offset);
    }
    Object.defineProperty(result, file.name, { value: data, enumerable: true, writable: true, configurable: true });
  }
  return result;
}

// Runs in the Python worker. Only hashes survive between snapshots; there is
// no second retained copy of the database and no compression on the UI thread.
export async function createProfileSnapshots(initial: ProfileFiles | null, history: ProfileHistory = { count: 0, bytes: 0 }) {
  let previous = initial ? await describeProfile(initial) : null;
  let baseline = history.base ?? previous;
  let count = history.count, deltaBytes = history.bytes;
  return async (files: ProfileFiles): Promise<ProfileUpdate | undefined> => {
    const next = await describeProfile(files);
    if (next.fingerprint === previous?.fingerprint) return undefined;
    const from = previous?.fingerprint ?? "";
    let update: ProfileUpdate;
    if (!previous) {
      update = { kind: "snapshot", data: zipSync(files, profileZipOptions), from, to: next.fingerprint, description: next };
      baseline = next;
      count = 0; deltaBytes = 0;
    } else {
      const checkpoint = count >= 128 || deltaBytes >= 8 * 1024 * 1024;
      const compare = checkpoint ? baseline! : previous;
      const manifest: DeltaManifest = { version: 1, removed: Object.keys(compare.files).filter(name => !Object.hasOwn(files, name)), files: [] };
      const archive: ProfileFiles = {};
      for (const [name, description] of Object.entries(next.files)) {
        const before = Object.hasOwn(compare.files, name) ? compare.files[name] : undefined;
        if (before?.size === description.size && before.hashes.every((hash, index) => hash === description.hashes[index])) continue;
        const chunks: DeltaManifest["files"][number]["chunks"] = [];
        description.hashes.forEach((hash, index) => {
          if (before?.hashes[index] === hash) return;
          const entry = `chunks/${Object.keys(archive).length}`;
          const offset = index * chunkSize;
          archive[entry] = files[name].subarray(offset, offset + chunkSize);
          chunks.push({ offset, entry });
        });
        manifest.files.push({ name, size: description.size, chunks });
      }
      archive["manifest.json"] = encoder.encode(JSON.stringify(manifest));
      const data = zipSync(archive, profileZipOptions);
      update = { kind: checkpoint ? "checkpoint" : "delta", data, from, to: next.fingerprint, ...(checkpoint ? { base: baseline!.fingerprint } : {}) };
      count = checkpoint ? 1 : count + 1; deltaBytes = checkpoint ? 0 : deltaBytes + data.length;
    }
    previous = next;
    return update;
  };
}
