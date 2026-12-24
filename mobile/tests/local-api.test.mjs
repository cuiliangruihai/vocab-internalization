import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { loadPyodide } from "pyodide";

test("the bundled Python API creates, grades and schedules vocabulary and course cards without a server", { timeout: 120_000 }, async () => {
  const runtime = new URL("../../work/mobile/runtime/", import.meta.url);
  const python = await loadPyodide({ packageCacheDir: runtime.pathname, stdout: () => {}, stderr: () => {} });
  const manifest = JSON.parse(await readFile(new URL("packages.json", runtime), "utf8"));
  await python.loadPackage(manifest.packages, { messageCallback: () => {} });
  const sitePackages = python.runPython("import site; site.getsitepackages()[0]");
  for (const file of manifest.wheels) python.unpackArchive(new Uint8Array(await readFile(new URL(file, runtime))), "zip", { extractDir: sitePackages });
  python.unpackArchive(new Uint8Array(await readFile(new URL("application.zip", runtime))), "zip", { extractDir: "/application" });
  python.FS.mkdirTree("/profile");
  const cloudEvents = [];
  let networkAvailable = false;
  python.registerJsModule("mobile_network", { request(method, url, _headers, encodedBody) {
    if (!networkAvailable) throw new Error("offline");
    const body = encodedBody ? JSON.parse(Buffer.from(encodedBody, "base64").toString()) : {};
    let data;
    if (url.includes("/auth/v1/token")) data = { access_token: "test-token", refresh_token: "test-refresh", user: { id: "mobile-account", email: "mobile@example.test" } };
    else if (url.endsWith("/auth/v1/user")) data = { id: "mobile-account", email: "mobile@example.test" };
    else if (url.endsWith("/learning_sync_protocol")) data = { protocol: 1 };
    else if (url.endsWith("/learning_sync_push")) {
      data = { acknowledged: body.events.map(event => {
        let saved = cloudEvents.find(value => value.event_id === event.event_id);
        if (!saved) { saved = { ...event, sequence: String(cloudEvents.length + 1) }; cloudEvents.push(saved); }
        return { event_id: saved.event_id, sequence: saved.sequence };
      }) };
    } else if (url.endsWith("/learning_sync_pull")) {
      data = { events: cloudEvents.filter(event => Number(event.sequence) > Number(body.after_sequence)), cursor: String(cloudEvents.length), has_more: false };
    } else throw new Error(`Unexpected network destination: ${method} ${url}`);
    return JSON.stringify({ status: 200, headers: "content-type: application/json\r\ncontent-encoding: gzip\r\ncontent-length: 99999\r\n", body: Buffer.from(JSON.stringify(data)).toString("base64") });
  } });
  python.globals.set("mobile_sync_config", JSON.stringify({ url: "https://mobile.example.test", key: "sb_publishable_mobile_test" }));
  await python.runPythonAsync(await readFile(new URL("bootstrap.py", runtime), "utf8"));
  const handler = python.globals.get("mobile_request");
  async function request(path, method = "GET", payload, status = 200, headers = {}) {
    const raw = JSON.parse(await handler(JSON.stringify({ path, method, headers: { "Content-Type": "application/json", ...headers }, body: payload ? Buffer.from(JSON.stringify(payload)).toString("base64") : "" })));
    const data = Buffer.from(raw.body, "base64").toString();
    assert.equal(raw.status, status, `${method} ${path}: ${data}`);
    return data ? JSON.parse(data) : null;
  }
  assert.deepEqual(await request("/api/health"), { ok: true });
  const books = await request("/api/wordbook/books");
  assert.ok(books.word_books.some(book => book.id === "cet4" && book.total_words > 1000));
  assert.equal(python.runPython(`
from api import deps
with deps.connect() as conn:
    missing_book_phonetics = conn.execute("SELECT COUNT(*) FROM word_book_entries WHERE trim(COALESCE(phonetic, '')) = ''").fetchone()[0]
missing_book_phonetics
`), 0);
  const definition = await request("/api/lookup", "POST", { text: "abandon" });
  assert.ok(["wordbook", "offline_dictionary"].includes(definition.source));
  assert.ok(definition.lookup.meaning_zh.includes("放弃"));
  assert.equal(definition.lookup.example_sentence, "They had to abandon the plan because of the storm.");
  assert.equal(definition.lookup.example_translation, "由于暴风雨，他们不得不放弃这个计划。");
  const article = await request("/api/lookup", "POST", { text: "a" });
  assert.equal(article.lookup.phonetic, "/ə/");
  assert.ok(!article.lookup.meaning_zh.includes("[计]"));
  const affordable = await request("/api/lookup", "POST", { text: "affordable" });
  assert.equal(affordable.lookup.phonetic, "/əˈfɔːdəbəl/");
  assert.equal(affordable.lookup.example_translation, "我们正在寻找一个住得起的地方。");
  const theatre = await request("/api/lookup", "POST", { text: "theatre" });
  assert.equal(theatre.lookup.phonetic, "/ˈθɪətə/");
  assert.equal(theatre.lookup.example_translation, "我们去剧院看了一出新戏。");
  const advice = await request("/api/lookup", "POST", { text: "advice" });
  const advise = await request("/api/lookup", "POST", { text: "advise" });
  assert.equal(advice.lookup.phonetic, "/ədˈvaɪs/");
  assert.equal(advise.lookup.phonetic, "/ədˈvaɪz/");
  assert.ok(advice.lookup.meaning_zh.includes("不可数"));
  assert.equal(advise.lookup.example_translation, "我建议你出发前核对地址。");
  const entries = await request("/api/wordbook/entries?book_id=cet4&limit=100");
  assert.equal(entries.entries.length, 100);
  assert.ok(entries.entries.every(entry => entry.meaning_zh && entry.meaning_zh !== "待补充释义"));
  await request("/api/learning/settings", "PUT", { daily_new_limit: 2, daily_review_limit: 10 });
  const apple = await request("/api/items", "POST", { text: "apple", meaning_zh: "苹果", item_type: "word", priority: "core" }, 201);
  await request("/api/items", "POST", { text: "orange", meaning_zh: "橙子", item_type: "word", priority: "core" }, 201);
  const tasks = (await request("/api/practice/today")).tasks;
  assert.ok(tasks.length > 0);
  const task = tasks.find(task => task.item_id === apple.id);
  assert.ok(task);
  const result = await request(`/api/practice/${task.id}/submit`, "POST", { user_answer: "苹果" });
  assert.equal(result.is_correct, true);
  const updated = await request(`/api/items/${apple.id}`);
  assert.ok(updated.skill_states.find(state => state.skill === task.skill).review_count > 0);
  assert.ok(updated.skill_states.find(state => state.skill === task.skill).next_review_at);
  await request(`/api/practice/${task.id}/submit`, "POST", { user_answer: "苹果" }, 409);
  await request("/api/learning/course-tasks", "POST", { course_id: "morphology", lesson_id: "prefix-un" }, 201);
  const course = await request("/api/learning/course-tasks/practice", "POST", { course_id: "morphology", include_offline_materials: true });
  assert.ok(course.tasks.length > 1);
  for (const card of course.tasks) {
    const answer = await request(`/api/learning/course-tasks/practice/${card.id}/submit`, "POST", { user_answer: card.correct_answer });
    assert.equal(answer.correct, true);
  }
  assert.equal((await request("/api/learning/course-tasks")).pending_card_count, 0);
  assert.equal((await request("/api/stats")).summary.total_items, 2);
  // Open another SQLite connection through the real API, rather than relying
  // on the submit response or on the Python heap for the saved result.
  const saved = python.FS.readFile("/profile/vocab_mvp.sqlite");
  assert.ok(saved.byteLength > 0);
  assert.equal((await request(`/api/items/${apple.id}`)).id, apple.id);
  // The same study calendar implementation is used inside WebAssembly.
  assert.equal(python.runPython("from datetime import datetime, timezone; from api.services.study_calendar import study_day; str(study_day(datetime(2026, 10, 20, 19, 59, tzinfo=timezone.utc)))"), "2026-10-20");
  assert.equal(python.runPython("str(study_day(datetime(2026, 10, 20, 20, 0, tzinfo=timezone.utc)))"), "2026-10-21");
  // Exercise the actual Python-to-JavaScript HTTPS transport at the cloud
  // boundary, including browser-decompressed responses and idempotent retry.
  networkAvailable = true;
  const login = await request("/api/sync/login", "POST", { email: "mobile@example.test", password: "test-password" });
  assert.equal(login.user.id, "mobile-account");
  const authorization = { Authorization: `Bearer ${login.access_token}` };
  const synced = await request("/api/sync/run", "POST", undefined, 200, authorization);
  assert.ok(synced.uploaded > 0);
  assert.equal((await request("/api/sync/run", "POST", undefined, 200, authorization)).uploaded, 0);
  assert.ok(cloudEvents.every(event => !JSON.stringify(event.payload).includes("user_answer")));
  assert.ok(cloudEvents.every(event => !JSON.stringify(event.payload).includes("苹果")));
  const remaining = (await request("/api/practice/today")).tasks[0];
  await request(`/api/practice/${remaining.id}/submit`, "POST", { user_answer: "橙子" });
  networkAvailable = false;
  await request("/api/sync/run", "POST", undefined, 502, authorization);
  assert.ok((await request("/api/sync/preview")).pending_events > 0);
  networkAvailable = true;
  assert.ok((await request("/api/sync/run", "POST", undefined, 200, authorization)).uploaded > 0);
  // A form already resolved on this device must receive its public progress
  // through the bundled matcher, without creating another learning item.
  python.globals.set("qa_canonical_item_id", apple.id);
  const formReference = python.runPython(`
from api import deps
from api.services import learning_sync
from uuid import uuid4
with deps.connect() as conn:
    conn.execute(
        "INSERT INTO item_form_decisions(id,user_scope,form,context_key,item_id,base_text,status) VALUES (?,?,?,?,?,?,?)",
        (str(uuid4()), "anonymous", "banana", "qa-mobile-resolved", qa_canonical_item_id, "apple", "confirmed"),
    )
learning_sync._content_reference("cet4-6", "banana")
`);
  cloudEvents.push({
    sequence: String(cloudEvents.length + 1), event_id: "qa-resolved-form-snapshot",
    device_id: "qa-other-device", event_type: "progress.snapshot.v1",
    happened_at: "2027-01-01T00:00:00+00:00",
    payload: {
      catalog_id: "cet4-6", item_ref: formReference, updated_at: "2027-01-01T00:00:00+00:00",
      states: [{ skill: "reading", score: 60, review_count: 5 }],
    },
  });
  const resolved = await request("/api/sync/run", "POST", undefined, 200, authorization);
  assert.ok(resolved.applied > 0);
  const canonical = await request(`/api/items/${apple.id}`);
  const canonicalReading = canonical.skill_states.find(state => state.skill === "reading");
  assert.equal(canonicalReading.score, 60);
  assert.equal(canonicalReading.review_count, 5);
  assert.equal((await request("/api/stats")).summary.total_items, 2);
  assert.equal((await request("/api/sync/run", "POST", undefined, 200, authorization)).applied, 0);
  const repeated = await request(`/api/items/${apple.id}`);
  assert.equal(repeated.skill_states.find(state => state.skill === "reading").review_count, 5);
  handler.destroy();
});
