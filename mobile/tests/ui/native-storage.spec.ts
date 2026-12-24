import { test, expect } from "@playwright/test";

declare global {
  interface Window { qaNativeWrites: Array<{ path: string; bytes: number; records?: number }>; qaFailNativeWrite: boolean; }
}

test("production worker saves small native increments, reopens grades, and recovers from a partial disk write", async ({ page, context }, info) => {
  await context.route("**/*", route => new URL(route.request().url()).hostname === "127.0.0.1" ? route.continue() : route.abort());
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "onLine", { get: () => false });
    window.qaNativeWrites = []; window.qaFailNativeWrite = false;
    async function database() {
      return new Promise<IDBDatabase>((resolve, reject) => {
        const open = indexedDB.open("qa-native-files", 1);
        open.onupgradeneeded = () => open.result.createObjectStore("files");
        open.onsuccess = () => resolve(open.result); open.onerror = () => reject(open.error);
      });
    }
    async function access(path: string, method: string, data?: string) {
      const db = await database();
      try {
        return await new Promise<unknown>((resolve, reject) => {
          const transaction = db.transaction("files", ["readFile", "readdir"].includes(method) ? "readonly" : "readwrite");
          const store = transaction.objectStore("files");
          const request = method === "readdir" ? store.getAllKeys() : method === "readFile" ? store.get(path) : method === "deleteFile" ? store.delete(path) : store.put(data, path);
          transaction.oncomplete = () => resolve(request.result);
          transaction.onerror = () => reject(transaction.error);
        });
      } finally { db.close(); }
    }
    Object.assign(window, {
      androidBridge: {},
      Capacitor: {
        PluginHeaders: [
          { name: "Filesystem", methods: ["readFile", "writeFile", "deleteFile", "readdir"].map(name => ({ name, rtype: "promise" })) },
          { name: "App", methods: [{ name: "addListener", rtype: "callback" }, { name: "removeListener", rtype: "promise" }] },
          { name: "Keyboard", methods: [{ name: "addListener", rtype: "callback" }, { name: "removeListener", rtype: "promise" }] },
        ],
        nativeCallback: () => "qa-listener",
        async nativePromise(plugin: string, method: string, options: { path: string; data?: string }) {
          if (plugin !== "Filesystem") return {};
          if (method === "writeFile") {
            window.qaNativeWrites.push({ path: options.path, bytes: options.data?.length ?? 0,
              ...(options.path.startsWith("learning-journal-") ? { records: JSON.parse(options.data!).patches.length } : {}) });
            if (window.qaFailNativeWrite && options.path.includes("-delta-")) {
              await access(options.path, method, options.data?.slice(0, 20));
              throw new Error("Disk full");
            }
          }
          const data = await access(options.path, method, options.data);
          if (method === "readdir") return { files: (data as string[]).map(name => ({ name })) };
          if (method === "readFile" && data === undefined) throw Object.assign(new Error("Missing file"), { code: "OS-PLUG-FILE-0008" });
          return method === "readFile" ? { data } : {};
        },
      },
    });
  });
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "还没有安排今日任务", exact: true })).toBeVisible({ timeout: 90_000 });
  await page.evaluate(() => { window.qaNativeWrites = []; });
  const item = await page.evaluate(async () => {
    const response = await fetch("/api/items", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: "apple", meaning_zh: "苹果", item_type: "word", primary_skill: "reading", practice_skills: ["reading"] }) });
    if (response.status !== 201) throw new Error("Create failed");
    return response.json();
  });
  await page.reload();
  await expect(page.getByRole("button", { name: "开始今日练习", exact: true })).toBeEnabled({ timeout: 90_000 });
  await page.evaluate(() => { window.qaNativeWrites = []; });
  await page.getByRole("button", { name: "开始今日练习", exact: true }).click();
  await page.getByRole("button", { name: "苹果", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "apple单词卡", exact: true })).toBeVisible();
  const writes = await page.evaluate(() => window.qaNativeWrites);
  await info.attach("native-incremental-write-bytes", { body: Buffer.from(JSON.stringify(writes)), contentType: "application/json" });
  expect(writes.some(write => write.path.includes("-delta-"))).toBe(true);
  expect(writes.reduce((bytes, write) => bytes + write.bytes, 0)).toBeLessThan(1_000_000);
  await page.reload();
  await expect(page.locator(".studio-home")).toBeVisible({ timeout: 90_000 });
  const restored = await page.evaluate(async id => (await fetch(`/api/items/${id}`)).json(), item.id);
  expect(restored.skills.reading).toBe(12);
  expect(restored.skill_states.find((state: { skill: string }) => state.skill === "reading").review_count).toBe(1);
  await page.evaluate(async id => {
    window.qaNativeWrites = [];
    for (let index = 0; index < 132; index++) {
      const response = await fetch(`/api/items/${id}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ note: String(index).padStart(3, "0") }) });
      if (!response.ok) throw new Error(`Long session write ${index} failed`);
    }
  }, item.id);
  const sessionWrites = await page.evaluate(() => window.qaNativeWrites);
  await info.attach("native-long-session-writes", { body: Buffer.from(JSON.stringify(sessionWrites)), contentType: "application/json" });
  expect(sessionWrites.some(write => write.records === 128)).toBe(true);
  expect(sessionWrites.some(write => write.records === 1)).toBe(true);
  expect(sessionWrites.some(write => write.path.includes("-base-"))).toBe(false);
  expect(sessionWrites.every(write => write.bytes < 1_000_000)).toBe(true);
  await page.reload();
  await expect(page.locator(".studio-home")).toBeVisible({ timeout: 90_000 });
  const consolidated = await page.evaluate(async id => (await fetch(`/api/items/${id}`)).json(), item.id);
  expect(consolidated.skills.reading).toBe(12);
  expect(consolidated.note).toBe("131");
  await page.evaluate(() => { window.qaFailNativeWrite = true; });
  const failed = await page.evaluate(async id => {
    const response = await fetch(`/api/items/${id}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ note: "not saved" }) });
    return { status: response.status, body: await response.json() };
  }, item.id);
  expect(failed.status).toBe(503); expect(failed.body.detail).toContain("无法保存本机资料");
  await page.reload();
  await expect(page.locator(".studio-home")).toBeVisible({ timeout: 90_000 });
  const recovered = await page.evaluate(async id => (await fetch(`/api/items/${id}`)).json(), item.id);
  expect(recovered.skills.reading).toBe(12);
  expect(recovered.note).not.toBe("not saved");
});
