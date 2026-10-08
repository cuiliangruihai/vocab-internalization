const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

function excluded(hostname, { shell = false, history = false, panelHistory = false } = {}) {
  const source = fs.readFileSync(path.join(__dirname, "../content.js"), "utf8");
  const start = source.indexOf("  function isSiteExcluded(");
  const end = source.indexOf("  function isExcluded(", start);
  assert(start >= 0 && end > start, "site scope guard must exist");
  const element = {
    closest(selector) {
      if (selector.includes("#app-shell-sidebar")) return shell ? {} : null;
      if (selector.startsWith("nav[")) return history ? {} : null;
      if (selector.includes("aside")) return { querySelector: () => panelHistory ? {} : null };
      return null;
    },
  };
  return vm.runInNewContext(source.slice(start, end) + "\nisSiteExcluded(element)", {
    location: { hostname }, element,
  });
}

test("ChatGPT sidebar and history drawers keep their original text", () => {
  assert.equal(excluded("chatgpt.com", { shell: true }), true);
  assert.equal(excluded("chatgpt.com", { history: true }), true);
  assert.equal(excluded("chatgpt.com", { panelHistory: true }), true);
  assert.equal(excluded("chat.openai.com", { shell: true }), true);
});

test("conversation and other website sidebars remain eligible for mixed reading", () => {
  assert.equal(excluded("chatgpt.com"), false);
  assert.equal(excluded("www.bilibili.com", { shell: true, history: true, panelHistory: true }), false);
  assert.equal(excluded("www.youtube.com", { shell: true, history: true, panelHistory: true }), false);
});

test("ChatGPT schedules newest turns first and prioritizes inserted replies", async () => {
  const source = fs.readFileSync(path.join(__dirname, "../content.js"), "utf8");
  const start = source.indexOf("  function chatGPTScanRoots(");
  const end = source.indexOf("  async function scan()", start);
  const old = { name: "old", pending: ["old paragraph 1", "old paragraph 2"], parentElement: null };
  const latest = { name: "latest", pending: ["latest paragraph 1", "latest paragraph 2"], parentElement: null };
  const nested = { name: "nested message", parentElement: { closest: () => latest } };
  const body = { name: "body", pending: [] };
  const turns = [old, latest, nested];
  const calls = [];
  await vm.runInNewContext(source.slice(start, end) + "\nscanChatGPT()", {
    enabled: true,
    document: { body, querySelectorAll: () => turns },
    openRoots: (root) => [root],
    visibleTextNodes: () => [],
    prioritizeViewport: (entries) => entries,
    translateTextNode: () => assert.fail("no loose text in this fixture"),
    async translateInlineBlocks(root, limit) {
      assert.equal(limit, 1);
      if (!root.pending.length) return false;
      calls.push(root.pending.shift());
      if (calls.at(-1) === "old paragraph 1") {
        turns.push({ name: "new reply", pending: ["new reply paragraph"], parentElement: null });
      }
      return true;
    },
  });
  assert.deepEqual(calls, [
    "latest paragraph 1", "latest paragraph 2", "old paragraph 1",
    "new reply paragraph", "old paragraph 2",
  ]);
});

test("ChatGPT processes the paragraph on screen before offscreen paragraphs", async () => {
  const source = fs.readFileSync(path.join(__dirname, "../content.js"), "utf8");
  const start = source.indexOf("  async function translateInlineBlocks(");
  const end = source.indexOf("  function placeholderDisplay(", start);
  const calls = [];
  const block = (text, top) => ({
    text, parentElement: null,
    hasAttribute: () => false,
    setAttribute() {}, replaceChildren() {},
    getBoundingClientRect: () => ({ top, bottom: top + 40, left: 0, right: 500 }),
  });
  const above = block("offscreen first paragraph", -500);
  const visible = block("paragraph currently on screen", 100);
  const below = block("offscreen last paragraph", 1500);
  const root = { querySelectorAll: () => [above, visible, below], matches: () => false };
  const helperStart = source.indexOf("  function prioritizeViewport(");
  const helperEnd = source.indexOf("  async function translateInlineBlocks(", helperStart);
  const helper = helperStart >= 0 ? source.slice(helperStart, helperEnd) : "";
  await vm.runInNewContext(helper + source.slice(start, end) + "\ntranslateInlineBlocks(root, 1, true)", {
    root, enabled: true, window: { innerHeight: 800, innerWidth: 1000 }, BLOCK: "data-mixed-reading-block",
    originalBlockChildren: new WeakMap(), originalLinkChildren: new WeakMap(), linksToRestore: new Set(), blocks: new Set(),
    document: { createDocumentFragment: () => ({ append() {} }) },
    visibleBlockSource: (entry) => ({ text: entry.text, children: [], links: [], linkElements: new Map() }),
    splitSentences: (text) => [text], hasWords: () => true,
    makeSentenceWrapper: () => ({}),
    renderSentence: async (_wrapper, text) => { calls.push(text); },
  });
  assert.deepEqual(calls, ["paragraph currently on screen"]);
});
