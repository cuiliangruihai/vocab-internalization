import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

const source = ts.transpileModule(readFileSync(new URL("../src/lib/hostedMode.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const origin = "https://learning.test";
const firstId = "1".repeat(32);
const secondId = "2".repeat(32);

function openPage(learnerId, values = new Map(), respond = () => new Response(null, { status: 204 }), serviceWorker) {
  const requests = [];
  const localStorage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  };
  const location = new URL(origin);
  const window = Object.assign(new EventTarget(), {
    location, localStorage,
    async fetch(input, init) {
      requests.push({ input, init });
      return respond(input, init);
    },
  });
  if (learnerId !== undefined) window.__VOCAB_HOSTED__ = { learnerId, email: "sample@example.test", owner: false };
  const document = { baseURI: origin, querySelectorAll: () => [] };
  const exports = {};
  runInNewContext(source, {
    exports, window, document, location, navigator: { serviceWorker },
    URL, Headers, Request, AbortController, AbortSignal, Event,
    fetch: (...args) => window.fetch(...args),
  });
  exports.bindHostedFetch();
  return { ...exports, window, requests };
}

test("hosted tabs keep their own storage namespace; native mode keeps the original keys", () => {
  const values = new Map([["selected-book", "local"]]);
  const oldPage = openPage(firstId, values);
  const newPage = openPage(secondId, values);
  assert.equal(oldPage.learnerStorage.getItem("selected-book"), null);
  newPage.learnerStorage.setItem("selected-book", "second book");
  oldPage.learnerStorage.setItem("selected-book", "first book");
  assert.equal(newPage.learnerStorage.getItem("selected-book"), "second book");
  assert.equal(openPage(firstId, values).learnerStorage.getItem("selected-book"), "first book");
  assert.equal(openPage(undefined, values).learnerStorage.getItem("selected-book"), "local");
  oldPage.invalidateHostedPage();
  oldPage.learnerStorage.setItem("selected-book", "ignored");
  assert.equal(openPage(firstId, values).learnerStorage.getItem("selected-book"), "first book");
});

test("cookie API reads and writes always retain the identity of their own tab", async () => {
  const page = openPage(firstId);
  const caller = new AbortController();
  const request = new Request(`${origin}/api/settings`, {
    method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ practice: {} }), signal: caller.signal,
  });
  await page.window.fetch(request);
  await page.window.fetch("/api/settings");
  await page.window.fetch("https://other.test/api/settings");
  assert.equal(page.requests[0].input, request);
  assert.equal(page.requests[0].init.headers.get("Content-Type"), "application/json");
  for (const { init } of page.requests.slice(0, 2)) {
    assert.equal(init.headers.get("X-Vocab-Learner"), firstId);
    assert.equal(init.credentials, "same-origin");
    assert.equal(init.cache, "no-store");
  }
  assert.equal(page.requests[2].init, undefined);
  caller.abort();
  assert.equal(page.requests[0].init.signal.aborted, true);
  page.invalidateHostedPage();
  assert.equal(page.requests[1].init.signal.aborted, true);
  await assert.rejects(page.window.fetch("/api/settings"), { name: "AbortError" });
  assert.equal(page.requests.length, 3);
  const local = openPage(undefined);
  await local.window.fetch("/api/settings");
  assert.equal(local.requests[0].init, undefined);
});

test("identity check recognizes account switch and sign-out without caching", async () => {
  let signedInAs = firstId;
  const page = openPage(firstId, new Map(), () => signedInAs
    ? Response.json({ id: signedInAs })
    : new Response(null, { status: 401 }));
  const signal = new AbortController().signal;
  assert.equal(await page.verifyHostedIdentity(signal), true);
  signedInAs = secondId;
  assert.equal(await page.verifyHostedIdentity(signal), false);
  signedInAs = null;
  assert.equal(await page.verifyHostedIdentity(signal), false);
  assert.ok(page.requests.every(({ input, init }) => input === "/account/identity" && init.cache === "no-store"));
  const invalid = openPage("invalid");
  assert.equal(await invalid.verifyHostedIdentity(signal), false);
  assert.equal(invalid.requests.length, 0);
});

test("an old worker is unregistered but the page remains blocked while controlled", async () => {
  const worker = { scriptURL: `${origin}/sw.js` };
  let removed = 0;
  const serviceWorker = {
    controller: worker,
    getRegistration: async () => ({
      active: worker, scope: `${origin}/`, async unregister() { removed += 1; },
    }),
  };
  const page = openPage(firstId, new Map(), undefined, serviceWorker);
  assert.equal(await page.detachHostedServiceWorker(), false);
  assert.equal(removed, 1);
  await assert.rejects(page.window.fetch("/api/settings"), /旧的离线版本/);
  assert.equal(page.requests.length, 0);
});
