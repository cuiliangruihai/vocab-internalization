import { Capacitor } from "@capacitor/core";
import { Directory, Encoding, Filesystem } from "@capacitor/filesystem";
import { openDB } from "idb";
import { createProfileJournal } from "./profileJournal";
import type { ProfileFiles, ProfileHistory, ProfileUpdate } from "./profileDelta";

const browserDb = () => openDB("learn-english-mobile-profile", 1, {
  upgrade(db) { db.createObjectStore("profile"); },
});

const nativeStore = createProfileJournal({
  async read(path) {
    try {
      const result = await Filesystem.readFile({ directory: Directory.Data, path, encoding: Encoding.UTF8 });
      if (typeof result.data !== "string") throw new Error("无法读取本机资料");
      return result.data;
    } catch (error) {
      if ((error as { code?: string }).code === "OS-PLUG-FILE-0008") return null;
      throw error;
    }
  },
  async write(path, value) {
    await Filesystem.writeFile({ directory: Directory.Data, path, data: value, encoding: Encoding.UTF8 });
  },
  async rename(from, to) {
    await Filesystem.rename({ directory: Directory.Data, from, to });
  },
  async remove(path) {
    try { await Filesystem.deleteFile({ directory: Directory.Data, path }); }
    catch (error) { if ((error as { code?: string }).code !== "OS-PLUG-FILE-0008") throw error; }
  },
  async list() { return (await Filesystem.readdir({ directory: Directory.Data, path: "" })).files.map(file => file.name); },
});

export async function readProfile(): Promise<{ profile: Uint8Array | null; files?: ProfileFiles; journal?: ProfileHistory }> {
  if (!Capacitor.isNativePlatform()) {
    const db = await browserDb();
    try { return { profile: await db.get("profile", "current") ?? null }; } finally { db.close(); }
  }
  const files = await nativeStore.read();
  return { profile: null, ...(files ? { files } : {}), journal: nativeStore.history() };
}

export async function writeProfile(bytes: Uint8Array) {
  if (!Capacitor.isNativePlatform()) {
    const db = await browserDb();
    try { await db.put("profile", bytes, "current"); } finally { db.close(); }
    return;
  }
  throw new Error("本机资料版本不一致，请重新打开应用");
}

export async function writeProfileUpdate(update: ProfileUpdate) { await nativeStore.write(update); }
