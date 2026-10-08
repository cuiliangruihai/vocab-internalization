const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

function harness() {
  let handleMessage;
  let active = 0;
  let peak = 0;
  const pending = [];
  const calls = [];
  const context = vm.createContext({
    URL, AbortSignal,
    browser: {
      storage: { local: { get: async () => ({}), set: async () => {} } },
      runtime: { onMessage: { addListener: (handler) => { handleMessage = handler; } } },
    },
    fetch: async (url) => {
      calls.push(url);
      if (url.endsWith("/translate")) {
        active++;
        peak = Math.max(peak, active);
        return new Promise((resolve, reject) => pending.push((fail) => {
          active--;
          if (fail) reject(new Error("translation unavailable"));
          else resolve({ ok: true, json: async () => ({ segments: [] }) });
        }));
      }
      return { ok: true, json: async () => ({ item: null, lookup: {} }) };
    },
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../background.js"), "utf8"), context);
  return { send: (message) => handleMessage(message, {}), pending, calls, peak: () => peak };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

test("translation queue reserves connections for local word actions and recovers after failure", async () => {
  const app = harness();
  const translations = Array.from({ length: 6 }, () => app.send({ type: "translate-sentence", text: "A sentence." })
    .then(() => "ok", () => "failed"));
  await settle();
  const peak = app.peak();
  const lookup = await app.send({ type: "lookup-term", term: "like" });
  assert.equal(lookup.item, null);
  await app.send({ type: "add-item", item: { text: "like", meaning_zh: "类似" } });
  await app.send({ type: "recognize-item", itemId: "test-like" });
  assert.equal(app.calls.filter((url) => !url.endsWith("/translate")).length, 3);
  let fail = true;
  while (app.pending.length) {
    app.pending.shift()(fail);
    fail = false;
    await settle();
  }
  const results = await Promise.all(translations);
  assert.equal(results.filter((result) => result === "failed").length, 1);
  assert.equal(peak, 2, "page translations must leave HTTP connections available for word actions");
  assert.equal(app.peak(), 2);
});
