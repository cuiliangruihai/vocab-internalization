import { encodeBytes } from "./encoding.ts";
import { decodeProfileRecord, readLegacyProfile, type Files } from "./profileStore.ts";
import { applyProfileDelta, describeProfile, profileDigest, profileFingerprint, unpackProfile, type ProfileFiles, type ProfileUpdate, type ProfileDescription } from "./profileDelta.ts";

type RecordRef = { name: string; revision: number; digest: string; from: string; to: string; bytes: number; checkpoint?: boolean };
type Manifest = { version: 2; revision: number; base: RecordRef; patches: RecordRef[] };
const slots = ["learning-journal-a.json", "learning-journal-b.json"];
const ownedRecord = /^learning-profile-(?:[ab]|(?:base|delta)-[0-9a-f-]+)\.json$/;
const corruption = () => new Error("本机资料校验失败，已保留原文件，请勿清除应用数据");
class ReadError extends Error { reason: unknown; constructor(reason: unknown) { super("无法读取本机资料"); this.reason = reason; } }
const validRef = (ref: RecordRef) => ref && ownedRecord.test(ref.name)
  && Number.isSafeInteger(ref.revision) && ref.revision > 0 && /^[0-9a-f]{64}$/.test(ref.digest)
  && typeof ref.from === "string" && /^[0-9a-f]{64}$/.test(ref.to) && Number.isSafeInteger(ref.bytes) && ref.bytes >= 0
  && (ref.checkpoint === undefined || typeof ref.checkpoint === "boolean");
function parseManifest(raw: string): Manifest {
  const value = JSON.parse(raw) as Manifest;
  if (value.version !== 2 || !Number.isSafeInteger(value.revision) || !validRef(value.base)
    || !Array.isArray(value.patches) || value.patches.length > 128 || !value.patches.every(validRef)) throw corruption();
  let revision = value.base.revision, fingerprint = value.base.to;
  for (const [index, ref] of value.patches.entries()) {
    const follows = ref.checkpoint ? index === 0 && ref.revision > revision : ref.revision === revision + 1;
    if (!follows || ref.from !== fingerprint) throw corruption();
    revision = ref.revision; fingerprint = ref.to;
  }
  if (revision !== value.revision) throw corruption();
  return value;
}
const references = (manifest: Manifest) => [manifest.base, ...manifest.patches].map(ref => ref.name);

// Immutable data records, plus alternating commit manifests. A failed data or
// manifest write cannot replace anything referenced by the previous commit.
export function createProfileJournal(files: Files & { rename: (from: string, to: string) => Promise<void> }) {
  let opened = false, current: Manifest | null = null;
  let baseline: ProfileDescription | undefined;
  const committed = new Map<string, Manifest>();
  const known = new Set<string>();
  const read = async (name: string) => {
    try { return await files.read(name); }
    catch (error) { throw new ReadError(error); }
  };
  async function load(manifest: Manifest) {
    let content;
    for (const [index, ref] of [manifest.base, ...manifest.patches].entries()) {
      const raw = await read(ref.name);
      if (raw === null) throw corruption();
      const record = await decodeProfileRecord(raw);
      if (record.revision !== ref.revision || record.digest !== ref.digest || record.bytes.length !== ref.bytes) throw corruption();
      if (index === 0) {
        content = unpackProfile(record.bytes);
        baseline = await describeProfile(content);
        if (baseline.fingerprint !== ref.to) throw corruption();
      }
      else {
        const link = JSON.parse(raw) as { from: string; to: string };
        if (link.from !== ref.from || link.to !== ref.to) throw corruption();
        content = applyProfileDelta(content!, record.bytes, true);
      }
    }
    const expected = manifest.patches.at(-1)?.to ?? manifest.base.to;
    if (manifest.patches.length && await profileFingerprint(content!) !== expected) throw corruption();
    return content!;
  }
  return {
    history() { return { count: current?.patches.length ?? 0, bytes: current?.patches.reduce((total, ref) => total + (ref.checkpoint ? 0 : ref.bytes), 0) ?? 0, base: baseline }; },
    async read(): Promise<ProfileFiles | null> {
      opened = false; current = null; baseline = undefined; committed.clear(); known.clear();
      const candidates = [];
      let found = false;
      for (const slot of slots) {
        const raw = await files.read(slot);
        if (raw === null) continue;
        found = true;
        try { candidates.push({ slot, manifest: parseManifest(raw) }); } catch { /* Try the other commit. */ }
      }
      candidates.sort((a, b) => b.manifest.revision - a.manifest.revision);
      let result: ProfileFiles | null = null;
      for (const { slot, manifest } of candidates) {
        try {
          const content = await load(manifest);
          committed.set(slot, manifest);
          references(manifest).forEach(name => known.add(name));
          current = manifest; result = content;
          for (const candidate of candidates) {
            committed.set(candidate.slot, candidate.manifest);
            references(candidate.manifest).forEach(name => known.add(name));
          }
          break;
        } catch (error) {
          if (error instanceof ReadError) throw error.reason;
        }
      }
      if (found && !current) throw corruption();
      if (!found) {
        const legacy = await readLegacyProfile(files);
        if (legacy) {
          const content = unpackProfile(legacy.bytes);
          baseline = await describeProfile(content);
          const fingerprint = baseline.fingerprint;
          current = { version: 2, revision: legacy.revision, base: {
            name: legacy.name, revision: legacy.revision, digest: legacy.digest, bytes: legacy.bytes.length, from: "", to: fingerprint,
          }, patches: [] };
          known.add("learning-profile-a.json");
          known.add("learning-profile-b.json");
          result = content;
        }
      }
      if (current && files.list) {
        try { for (const name of await files.list()) if (ownedRecord.test(name)) known.add(name); }
        catch { /* Directory enumeration is only needed for deferred cleanup. */ }
      }
      opened = true;
      return result;
    },
    async write(update: ProfileUpdate) {
      if (!opened) throw new Error("请先打开本机资料");
      const fingerprint = current?.patches.at(-1)?.to ?? current?.base.to ?? "";
      if (update.from !== fingerprint || !/^[0-9a-f]{64}$/.test(update.to) || (update.kind !== "snapshot" && !current) || (update.kind === "checkpoint" && update.base !== current?.base.to)) throw new Error("本机资料版本不一致，请重新打开应用");
      if (current && !committed.size) {
        // Publish the legacy baseline before the first change. A partial
        // temporary file is ignored on reopen, and rename publishes it whole.
        const temporary = "learning-journal-initial.json.tmp";
        const initialSlot = slots[current.revision % 2];
        await files.write(temporary, JSON.stringify(current));
        await files.rename(temporary, initialSlot);
        committed.set(initialSlot, current);
      }
      const revision = (current?.revision ?? 0) + 1;
      const digest = await profileDigest(update.data);
      const name = `learning-profile-${update.kind === "snapshot" ? "base" : "delta"}-${revision}-${digest}.json`;
      const ref = { name, revision, digest, from: update.kind === "checkpoint" ? update.base! : update.from, to: update.to, bytes: update.data.length, ...(update.kind === "checkpoint" ? { checkpoint: true } : {}) };
      await files.write(name, JSON.stringify({ revision, digest, data: encodeBytes(update.data), from: ref.from, to: update.to }));
      known.add(name);
      const manifest: Manifest = update.kind === "snapshot"
        ? { version: 2, revision, base: ref, patches: [] }
        : { version: 2, revision, base: current!.base, patches: update.kind === "checkpoint" ? [ref] : [...current!.patches, ref] };
      const slot = slots[revision % 2];
      await files.write(slot, JSON.stringify(manifest));
      current = manifest;
      if (update.kind === "snapshot") baseline = update.description;
      committed.set(slot, manifest);
      // Keep both committed generations; cleanup is optional and never turns
      // an already durable answer into a reported failure.
      if (files.remove && committed.size === 2) {
        const retained = new Set([...committed.values()].flatMap(references));
        const obsolete = [...known].filter(name => !retained.has(name)).slice(0, 4);
        for (const old of obsolete) {
          try { await files.remove(old); known.delete(old); } catch { /* Retry on the next write. */ }
        }
      }
    },
  };
}
