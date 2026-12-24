import { test, expect, type Page } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";

test.use({ trace: "off", actionTimeout: 30_000 });

// Explicit opt-in: real Auth sessions and events in an isolated test account.
// Never use a learner's account or save sessions in reports/traces.
test("two independent mobile profiles exchange progress through real Supabase", async ({ browser }, info) => {
  test.skip(!process.env.MOBILE_LIVE_SYNC_CREDENTIALS, "Requires an isolated real Supabase test account");
  test.setTimeout(600_000);
  const credentials = JSON.parse(await readFile(process.env.MOBILE_LIVE_SYNC_CREDENTIALS!, "utf8"));
  const deviceOptions = { viewport: { width: 390, height: 844 }, locale: "zh-CN", timezoneId: "Asia/Shanghai" };
  const contexts = await Promise.all([browser.newContext(deviceOptions), browser.newContext(deviceOptions)]);
  const [a, b] = await Promise.all(contexts.map(context => context.newPage()));
  const network = { auth: 0, push: 0, pull: 0, escapedLocalApi: 0 };
  for (const context of contexts) context.on("request", request => {
    const url = new URL(request.url());
    if (url.hostname === "127.0.0.1" && url.pathname.startsWith("/api/")) network.escapedLocalApi++;
    if (url.hostname.endsWith(".supabase.co")) {
      if (url.pathname.includes("/auth/")) network.auth++;
      if (url.pathname.endsWith("learning_sync_push")) network.push++;
      if (url.pathname.endsWith("learning_sync_pull")) network.pull++;
    }
  });
  const base = String(info.project.use.baseURL);
  async function boot(page: Page) {
    await page.goto(base);
    await expect(page.locator(".studio-home")).toBeVisible({ timeout: 90_000 });
  }
  async function request(page: Page, path: string, method = "GET", data?: unknown, token?: string, status = 200) {
    const result = await page.evaluate(async ({ path, method, data, token }) => {
      const response = await fetch(path, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: data ? JSON.stringify(data) : undefined });
      return { status: response.status, body: response.status === 204 ? null : await response.json() };
    }, { path, method, data, token });
    // Do not include Auth response bodies in failures.
    expect(result.status, `${method} ${path}${/login|refresh/.test(path) ? "" : `: ${JSON.stringify(result.body)}`}`).toBe(status);
    return result.body;
  }
  async function openSettings(page: Page) {
    await page.getByRole("button", { name: "更多", exact: true }).click();
    await page.getByRole("dialog", { name: "更多页面" }).getByRole("button", { name: "设置", exact: true }).click();
  }
  async function state(page: Page, id: string) {
    const item = await request(page, `/api/items/${id}`);
    const reading = item.skill_states.find((s: { skill: string }) => s.skill === "reading");
    return { score: reading.score, reviews: reading.review_count, next: reading.next_review_at };
  }
  async function answer(page: Page, id: string) {
    const tasks = await request(page, `/api/items/${id}/practice`, "POST", undefined, undefined, 201);
    const task = tasks.tasks[0];
    const result = await request(page, `/api/practice/${task.id}/submit`, "POST", { user_answer: task.correct_answer });
    expect(result.is_correct).toBe(true);
  }
  async function courseProgress(page: Page) {
    const bytes = await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => { const r = indexedDB.open("learn-english-mobile-profile", 1); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
      try { return await new Promise<string>((resolve, reject) => { const r = db.transaction("profile").objectStore("profile").get("current"); r.onsuccess = () => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result).split(",")[1]); reader.onerror = () => reject(reader.error); reader.readAsDataURL(new Blob([r.result])); }; r.onerror = () => reject(r.error); }); }
      finally { db.close(); }
    });
    // Open the saved SQLite with its sidecars; in-memory deserialize cannot
    // read a database whose header retains WAL journal mode.
    const probe = "import sys,sqlite3,json,zipfile,io,tempfile,pathlib\nwith tempfile.TemporaryDirectory() as root:\n zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())).extractall(root)\n c=sqlite3.connect(str(pathlib.Path(root)/'vocab_mvp.sqlite'))\n print(json.dumps(c.execute('SELECT card_id,correct_count,review_date FROM course_card_progress ORDER BY card_id').fetchall()))\n c.close()";
    return JSON.parse(execFileSync("python", ["-c", probe], { input: Buffer.from(bytes, "base64") }).toString());
  }
  try {
    await Promise.all([boot(a), boot(b)]);
    const ids: Record<string, string>[] = [];
    for (const page of [a, b]) {
      const items: Record<string, string> = {};
      for (const [text, meaning_zh] of [["apple", "苹果"], ["orange", "橙子"], ["banana", "香蕉"], ["grape", "葡萄"]]) {
        const item = await request(page, "/api/items", "POST", { text, meaning_zh, item_type: "word", primary_skill: "reading", practice_skills: ["reading"] }, undefined, 201);
        items[text] = item.id;
      }
      ids.push(items);
    }
    const initial = await Promise.all([request(a, "/api/sync/status"), request(b, "/api/sync/status")]);
    expect(initial[0].device_id).not.toBe(initial[1].device_id);
    expect(initial.every(s => s.bootstrapped === false)).toBe(true);
    const loginA = await request(a, "/api/sync/login", "POST", credentials);
    const loginB = await request(b, "/api/sync/login", "POST", credentials);
    expect(loginA.user.id).toBe(loginB.user.id);
    const syncA = () => request(a, "/api/sync/run", "POST", undefined, loginA.access_token);
    const syncB = () => request(b, "/api/sync/run", "POST", undefined, loginB.access_token);
    await contexts[0].setOffline(true);
    await answer(a, ids[0].apple);
    const offlineA = await state(a, ids[0].apple);
    expect(offlineA.reviews).toBe(1);
    expect(offlineA.next).toBeTruthy();
    await request(a, "/api/sync/run", "POST", undefined, loginA.access_token, 502);
    expect((await request(a, "/api/sync/preview")).pending_events).toBeGreaterThan(0);
    await contexts[0].setOffline(false);
    await boot(a); // Recreate the worker from durable IndexedDB before uploading.
    expect(await state(a, ids[0].apple)).toEqual(offlineA);
    const uploadA = await syncA();
    expect(uploadA.uploaded).toBeGreaterThan(0);
    const receiveB = await syncB();
    expect(receiveB.received).toBeGreaterThan(0);
    expect(await state(b, ids[1].apple)).toEqual(offlineA);
    // B adds another real result, then A receives it: merge is bidirectional.
    await answer(b, ids[1].orange);
    await syncB();
    await syncA();
    const merged = await state(a, ids[0].orange);
    expect(merged.reviews).toBe(1);
    expect(await state(b, ids[1].orange)).toEqual(merged);
    for (let i = 0; i < 2; i++) {
      expect((await syncA()).uploaded).toBe(0);
      expect((await syncB()).uploaded).toBe(0);
    }
    expect(await state(a, ids[0].orange)).toEqual(merged);
    expect(await state(b, ids[1].orange)).toEqual(merged);
    expect(await state(a, ids[0].apple)).toEqual(offlineA);
    expect(await state(b, ids[1].apple)).toEqual(offlineA);
    console.log("Real cloud: bidirectional vocabulary and idempotence passed");
    // Two independent offline results for the same public word must accumulate.
    await Promise.all(contexts.slice(0, 2).map(context => context.setOffline(true)));
    await answer(a, ids[0].grape);
    await answer(b, ids[1].grape);
    await Promise.all(contexts.slice(0, 2).map(context => context.setOffline(false)));
    await syncA(); await syncB(); await syncA();
    const concurrent = await state(a, ids[0].grape);
    expect(concurrent.reviews).toBe(2);
    expect(concurrent.score).toBe(24);
    expect(await state(b, ids[1].grape)).toEqual(concurrent);
    await syncA(); await syncB();
    expect(await state(a, ids[0].grape)).toEqual(concurrent);
    expect(await state(b, ids[1].grape)).toEqual(concurrent);
    const courseA = await request(a, "/api/learning/course-tasks/practice", "POST", { course_id: "morphology", include_offline_materials: true });
    const courseB = await request(b, "/api/learning/course-tasks/practice", "POST", { course_id: "morphology", include_offline_materials: true });
    expect(courseA.tasks[0].card_id).toBe(courseB.tasks[0].card_id);
    for (const [page, task] of [[a, courseA.tasks[0]], [b, courseB.tasks[0]]] as const) {
      expect((await request(page, `/api/learning/course-tasks/practice/${task.id}/submit`, "POST", { user_answer: task.correct_answer })).correct).toBe(true);
    }
    await syncA(); await syncB(); await syncA();
    const courses = await courseProgress(a);
    expect(courses[0][1]).toBe(2);
    expect(courses[0][2]).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(await courseProgress(b)).toEqual(courses);
    await syncA(); await syncB();
    expect(await courseProgress(a)).toEqual(courses);
    expect(await courseProgress(b)).toEqual(courses);
    console.log("Real cloud: concurrent vocabulary and course progress passed");
    // Real cloud refresh, not a stubbed token response.
    const refreshed = await request(b, "/api/sync/refresh", "POST", { refresh_token: loginB.refresh_token });
    expect((await request(b, "/api/sync/me", "GET", undefined, refreshed.access_token)).id).toBe(loginA.user.id);
    console.log("Real cloud: token refresh passed");
    // Exercise the actual login + first-sync UI on an independent third profile.
    const cContext = await browser.newContext(deviceOptions);
    contexts.push(cContext);
    const c = await cContext.newPage();
    await boot(c);
    await openSettings(c);
    await c.getByLabel("邮箱", { exact: true }).fill(credentials.email);
    await c.getByLabel("密码", { exact: true }).fill(credentials.password);
    await c.getByRole("button", { name: "登录", exact: true }).click();
    await expect(c.getByText("首次同步前先看本机进度", { exact: true })).toBeVisible();
    expect((await request(c, "/api/sync/status")).bootstrapped).toBe(false);
    await c.getByRole("button", { name: "开始合并并同步", exact: true }).click();
    await expect(c.getByRole("button", { name: "立即同步", exact: true })).toBeEnabled({ timeout: 60_000 });
    await expect.poll(async () => (await request(c, "/api/sync/status")).bootstrapped).toBe(true);
    const cItems: Record<string, string> = {};
    for (const [text, meaning_zh] of [["apple", "苹果"], ["orange", "橙子"], ["banana", "香蕉"], ["grape", "葡萄"]]) {
      cItems[text] = (await request(c, "/api/items", "POST", { text, meaning_zh, item_type: "word", primary_skill: "reading", practice_skills: ["reading"] }, undefined, 201)).id;
    }
    await c.getByRole("button", { name: "立即同步", exact: true }).click();
    await expect.poll(async () => (await state(c, cItems.apple)).reviews, { timeout: 60_000 }).toBe(1);
    await cContext.setOffline(true);
    await answer(c, cItems.banana);
    expect((await request(c, "/api/sync/preview")).pending_events).toBeGreaterThan(0);
    await cContext.setOffline(false); // Real browser online event drives the production sync runtime.
    await expect.poll(async () => (await request(c, "/api/sync/preview")).pending_events, { timeout: 60_000 }).toBe(0);
    await syncA();
    const reconnected = await state(a, ids[0].banana);
    expect(reconnected.reviews).toBe(1);
    expect(await state(c, cItems.banana)).toEqual(reconnected);
    await c.reload();
    await expect(c.locator(".studio-home")).toBeVisible({ timeout: 90_000 });
    await openSettings(c);
    await expect(c.getByText(credentials.email, { exact: true })).toBeVisible({ timeout: 90_000 });
    expect(await state(c, cItems.banana)).toEqual(reconnected);
    console.log("Real cloud: login UI, consent, automatic reconnect and restore passed");
    let accountIsolation = false;
    if (process.env.MOBILE_LIVE_SYNC_OTHER_CREDENTIALS) {
      const otherCredentials = JSON.parse(await readFile(process.env.MOBILE_LIVE_SYNC_OTHER_CREDENTIALS, "utf8"));
      const other = await request(a, "/api/sync/login", "POST", otherCredentials);
      expect(other.user.id).not.toBe(loginA.user.id);
      await request(a, "/api/sync/run", "POST", undefined, other.access_token, 409);
      expect(await state(a, ids[0].grape)).toEqual(concurrent);
      const isolatedContext = await browser.newContext(deviceOptions); contexts.push(isolatedContext);
      const isolated = await isolatedContext.newPage(); await boot(isolated);
      const isolatedWord = await request(isolated, "/api/items", "POST", { text: "grape", meaning_zh: "葡萄", item_type: "word" }, undefined, 201);
      await request(isolated, "/api/sync/run", "POST", undefined, other.access_token);
      expect((await state(isolated, isolatedWord.id)).reviews).toBe(0);
      expect(await courseProgress(isolated)).toEqual([]);
      accountIsolation = true;
    }
    expect(network.escapedLocalApi).toBe(0);
    expect(network.auth).toBeGreaterThan(0);
    expect(network.push).toBeGreaterThan(0);
    expect(network.pull).toBeGreaterThan(0);
    const result = { at: new Date().toISOString(), backend: "real Supabase HTTPS; no network response mocks", distinctDeviceIds: initial.map(s => s.device_id), uploadA, receiveB, offlineA, merged, reconnected, concurrent, courses, accountIsolation, network, checks: ["offline grading", "failed upload retained", "worker restart persistence", "A to B", "B to A", "idempotence", "same-word concurrent results", "course-card progress and review date", "real token refresh", "UI login and first sync consent", "automatic reconnect upload", "session and progress survive reload"] };
    await writeFile("work/mobile-live-sync/result.json", JSON.stringify(result, null, 2));
    await info.attach("real-sync-result", { body: JSON.stringify(result, null, 2), contentType: "application/json" });
  } finally {
    await Promise.allSettled(contexts.map(context => context.close()));
  }
});

test("a fresh mobile profile receives native peers through real Supabase", async ({ page }, info) => {
  test.skip(!process.env.MOBILE_LIVE_SYNC_NATIVE_RESULTS, "Requires completed isolated native probes");
  test.setTimeout(120_000);
  const credentials = JSON.parse(await readFile(process.env.MOBILE_LIVE_SYNC_CREDENTIALS!, "utf8"));
  const expected = JSON.parse(await readFile(process.env.MOBILE_LIVE_SYNC_NATIVE_RESULTS!, "utf8"));
  await page.goto("/");
  await expect(page.locator(".studio-home")).toBeVisible({ timeout: 90_000 });
  async function request(path: string, method = "GET", data?: unknown, token?: string, status = 200) {
    const result = await page.evaluate(async ({ path, method, data, token }) => {
      const response = await fetch(path, { method, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: data ? JSON.stringify(data) : undefined });
      return { status: response.status, body: await response.json() };
    }, { path, method, data, token });
    expect(result.status, `${method} ${path}`).toBe(status);
    return result.body;
  }
  const items = [];
  for (const peer of expected) {
    const item = await request("/api/items", "POST", { text: peer.word, meaning_zh: peer.meaning, item_type: "word", primary_skill: "reading", practice_skills: ["reading"] }, undefined, 201);
    items.push({ id: item.id, peer });
  }
  const session = await request("/api/sync/login", "POST", credentials);
  const result = await request("/api/sync/run", "POST", undefined, session.access_token);
  expect(result.received).toBeGreaterThan(0);
  for (const { id, peer } of items) {
    const item = await request(`/api/items/${id}`);
    const state = item.skill_states.find((row: { skill: string }) => row.skill === "reading");
    expect({ score: state.score, reviews: state.review_count, next: state.next_review_at }).toEqual(peer.state);
  }
  expect((await request("/api/sync/run", "POST", undefined, session.access_token)).uploaded).toBe(0);
  await writeFile("work/mobile-live-sync/native-peer-result.json", JSON.stringify({ at: new Date().toISOString(), received: result.received, peers: expected, duplicateUpload: 0 }, null, 2));
  await info.attach("native-peer-result", { body: JSON.stringify({ received: result.received, peers: expected }), contentType: "application/json" });
});
