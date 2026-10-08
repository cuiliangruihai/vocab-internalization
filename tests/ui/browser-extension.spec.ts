import { readFileSync } from "node:fs";
import path from "node:path";
import { test, expect, type Page } from "@playwright/test";

const fixturePath = path.resolve(__dirname, "fixtures/browser-extension.html");
const contentScriptPath = path.resolve(__dirname, "../../browser-extension/content.js");
const fixtureHtml = readFileSync(fixturePath, "utf8");
const fixtureUrl = "https://chatgpt.com/__qa__/mixed-reading";

type RuntimeHarness = {
  calls: string[];
  responses: Record<string, unknown>;
  behavior: Record<string, string[]>;
  pending: Record<string, { resolve: (value: unknown) => void; reject: (reason: Error) => void }>;
  insertReplyOn: string;
  replyInserted: boolean;
  resolvePending: (text: string, value?: unknown) => void;
  rejectPending: (text: string, reason?: string) => void;
};

type HarnessWindow = Window & { __extensionHarness?: RuntimeHarness };

async function loadFixture(page: Page) {
  await page.route("https://chatgpt.com/**", route => route.fulfill({
    status: 200,
    contentType: "text/html; charset=utf-8",
    body: fixtureHtml,
  }));
  await page.addInitScript(() => {
    const state: RuntimeHarness = {
      calls: [],
      responses: {},
      behavior: {},
      pending: {},
      insertReplyOn: "",
      replyInserted: false,
      resolvePending(text, value) {
        state.pending[text]?.resolve(value ?? state.responses[text]);
        delete state.pending[text];
      },
      rejectPending(text, reason = "fixture translation failure") {
        state.pending[text]?.reject(new Error(reason));
        delete state.pending[text];
      },
    };
    (window as HarnessWindow).__extensionHarness = state;
    (window as typeof window & { browser?: unknown }).browser = {
      runtime: {
        onMessage: { addListener: () => undefined },
        sendMessage(message: { type: string; text?: string; term?: string }) {
          if (message.type === "get-site-state") return Promise.resolve({ enabled: true });
          if (message.type === "lookup-term") {
            return Promise.resolve({
              lookup: { meaning_zh: "相同的；同样的" },
              item: { id: "same-item", state: "mastered", meaning_zh: "相同的；同样的" },
            });
          }
          if (message.type !== "translate-sentence") return Promise.resolve({});

          const text = message.text || "";
          state.calls.push(text);
          if (state.insertReplyOn === text && !state.replyInserted) {
            state.replyInserted = true;
            const turn = document.createElement("div");
            turn.dataset.testid = "conversation-turn-reply";
            turn.dataset.talvtTurnState = "complete";
            turn.dataset.turnName = "new-reply";
            const paragraph = document.createElement("p");
            paragraph.id = "new-reply-first";
            paragraph.textContent = "刚刚发出的新回复。";
            turn.append(paragraph);
            document.querySelector("main")?.append(turn);
          }

          const nextBehavior = state.behavior[text]?.shift() || "resolve";
          if (nextBehavior === "defer") {
            return new Promise((resolve, reject) => { state.pending[text] = { resolve, reject }; });
          }
          if (nextBehavior === "reject") return Promise.reject(new Error("fixture translation failure"));
          return Promise.resolve(state.responses[text] || {
            segments: [{ kind: "text", text: `English: ${text}` }],
          });
        },
      },
    };
  });
  await page.goto(fixtureUrl);
}

async function injectContentScript(page: Page) {
  await page.addScriptTag({ path: contentScriptPath });
}

async function configureHarness(page: Page, config: Partial<Pick<RuntimeHarness, "responses" | "behavior" | "insertReplyOn">>) {
  await page.evaluate((value) => {
    const harness = (window as HarnessWindow).__extensionHarness!;
    if (value.responses) harness.responses = value.responses;
    if (value.behavior) harness.behavior = value.behavior;
    if (value.insertReplyOn) harness.insertReplyOn = value.insertReplyOn;
  }, config);
}

test("ChatGPT 的正文实际混合阅读，侧栏保持原文，已掌握中文词点开词卡不改正文", async ({ page }) => {
  await loadFixture(page);
  await configureHarness(page, {
    responses: {
      "这是同样的说法。": {
        segments: [
          { kind: "text", text: "This is the " },
          { kind: "vocabulary", text: "same", term: "same", item_id: "same-item", state: "mastered", meaning_zh: "相同的；同样的" },
          { kind: "text", text: " statement." },
        ],
      },
    },
  });
  await injectContentScript(page);
  await expect(page.locator("#mastered-source [data-mixed-reading-sentence]")).toHaveText("This is the same statement.");
  await expect(page.locator("#app-shell-sidebar p")).toHaveText(["聊天记录", "最近的中文对话"]);
  await expect(page.locator("#app-shell-sidebar [data-mixed-reading-sentence], #app-shell-sidebar .lr-mixed-term")).toHaveCount(0);

  const same = page.getByRole("button", { name: "阅读掌握：same", exact: true });
  await expect(same).toHaveText("same");
  await same.click();
  const popover = page.getByRole("dialog", { name: "词汇释义和学习操作", exact: true });
  await expect(popover).toBeVisible();
  await expect(popover.getByRole("heading", { name: "same", exact: true })).toBeVisible();
  await expect(popover.getByRole("button", { name: "已认识", exact: true })).toBeDisabled();
  await expect(page.locator("#mastered-source [data-mixed-reading-sentence]")).toHaveText("This is the same statement.");
  await expect(page.locator("#mastered-source .lr-mixed-term")).toHaveText("same");
});

test("ChatGPT 从最新对话向前处理，新回复插入后优先处理且保留轮内顺序", async ({ page }) => {
  await loadFixture(page);
  await page.evaluate(() => {
    document.querySelectorAll('[data-turn-name="mastered"],[data-turn-name="failure"]').forEach(element => element.remove());
  });
  await configureHarness(page, { insertReplyOn: "最新的一段对话。" });
  await injectContentScript(page);

  await expect.poll(() => page.evaluate(() => (window as HarnessWindow).__extensionHarness!.calls)).toEqual([
    "最新的一段对话。",
    "刚刚发出的新回复。",
    "最新对话的下一段。",
    "最早的一段对话。",
    "最早对话的下一段。",
  ]);
  await expect(page.locator("#new-reply-first [data-mixed-reading-sentence]")).toHaveText("English: 刚刚发出的新回复。");
});

test("翻译等待时保留原句，失败显示重试，重试成功后才替换为译文", async ({ page }) => {
  await loadFixture(page);
  await configureHarness(page, {
    behavior: { "这句话会先加载。": ["defer", "resolve"] },
  });
  await injectContentScript(page);

  const wrapper = page.locator("#failure-source [data-mixed-reading-sentence]");
  await expect(wrapper).toHaveText("这句话会先加载。");
  await expect(wrapper.locator(".lr-mixed-term")).toHaveCount(0);
  await page.evaluate(() => (window as HarnessWindow).__extensionHarness!.rejectPending("这句话会先加载。"));
  await expect(page.getByRole("button", { name: "重试此句翻译", exact: true })).toBeVisible();
  await expect(wrapper).toContainText("这句话会先加载。");

  await page.getByRole("button", { name: "重试此句翻译", exact: true }).click();
  await expect(wrapper).toHaveText("English: 这句话会先加载。");
  await expect(page.locator("#failure-source .lr-mixed-retry")).toHaveCount(0);
});
