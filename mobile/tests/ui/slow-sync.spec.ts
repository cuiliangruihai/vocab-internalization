import { test, expect, type Page } from "@playwright/test";

async function request(page: Page, path: string, method = "GET", data?: unknown) {
  return page.evaluate(async ({ path, method, data }) => {
    const response = await fetch(path, { method, headers: { "Content-Type": "application/json" }, body: data ? JSON.stringify(data) : undefined });
    return { status: response.status, body: await response.json() };
  }, { path, method, data });
}

test("a waiting cloud sync does not block local grading or lose its durable result", async ({ page, context }) => {
  const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "GET, POST, OPTIONS" };
  let release!: () => void;
  const paused = new Promise<void>(resolve => { release = resolve; });
  let entered!: () => void;
  const pulling = new Promise<void>(resolve => { entered = resolve; });
  let firstPull = true;
  const uploaded = new Set<string>();
  await context.route("**/auth/v1/user", route => route.fulfill({ headers, json: { id: "slow-network-test", email: "qa@example.test" } }));
  await context.route("**/rest/v1/rpc/learning_sync_pull", async route => {
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    if (firstPull) { firstPull = false; entered(); await paused; }
    await route.fulfill({ headers, json: { events: [], cursor: "0", has_more: false } });
  });
  await context.route("**/rest/v1/rpc/learning_sync_push", route => {
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    const events = route.request().postDataJSON().events as { event_id: string }[];
    events.forEach(event => uploaded.add(event.event_id));
    return route.fulfill({ headers, json: { acknowledged: events.map(event => ({ event_id: event.event_id })) } });
  });
  await page.goto("/");
  await expect(page.locator(".studio-home")).toBeVisible({ timeout: 90_000 });
  const item = await request(page, "/api/items", "POST", { text: "apple", meaning_zh: "苹果", item_type: "word", primary_skill: "reading", practice_skills: ["reading"] });
  expect(item.status).toBe(201);
  const task = (await request(page, `/api/items/${item.body.id}/practice`, "POST")).body.tasks[0];
  await page.evaluate(() => {
    (window as typeof window & { qaSync: Promise<number> }).qaSync = fetch("/api/sync/run", { method: "POST", headers: { Authorization: "Bearer slow-test-token" } }).then(response => response.status);
  });
  expect(await Promise.race([pulling.then(() => true), new Promise<false>(resolve => setTimeout(() => resolve(false), 15_000))]), "sync must reach the held cloud request").toBe(true);
  try {
    const grade = request(page, `/api/practice/${task.id}/submit`, "POST", { user_answer: task.correct_answer });
    const result = await Promise.race([grade, new Promise<null>(resolve => setTimeout(() => resolve(null), 5_000))]);
    expect(result, "local answer must save while the cloud request is still paused").not.toBeNull();
    expect(result!.status).toBe(200);
    expect((await request(page, `/api/items/${item.body.id}`)).body.skills.reading).toBe(12);
  } finally { release(); }
  expect(await page.evaluate(() => (window as typeof window & { qaSync: Promise<number> }).qaSync)).toBe(200);
  expect(uploaded.size).toBeGreaterThan(0);
  expect((await request(page, "/api/sync/preview")).body.pending_events).toBe(0);
  await page.reload();
  await expect(page.locator(".studio-home")).toBeVisible({ timeout: 90_000 });
  const restored = (await request(page, `/api/items/${item.body.id}`)).body;
  expect(restored.skills.reading).toBe(12);
  expect(restored.skill_states.find((state: { skill: string }) => state.skill === "reading").review_count).toBe(1);
});
