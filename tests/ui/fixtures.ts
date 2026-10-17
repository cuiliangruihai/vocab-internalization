import { test as base, expect, type Page, type TestInfo } from "@playwright/test";
import { readFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import path from "node:path";

export const test = base.extend<{ gamepadInput: boolean }>({
  gamepadInput: [false, { option: true }],
  page: async ({ page, gamepadInput }, use) => {
    // Physical controllers must not drive unrelated tests on the host machine.
    // Gamepad cases opt in and install their own simulated device.
    if (!gamepadInput) await page.addInitScript(() => {
      Object.defineProperty(navigator, "getGamepads", { configurable: true, value: () => [] });
    });
    // Only optional pronunciation is replaced. Learning API requests use the real QA server.
    await page.route("**/api/pronunciation**", route => route.fulfill({ json: { text: "", phonetics: [], message: "QA: external pronunciation not exercised" } }));
    await use(page);
  },
});
export { expect };

export async function ready(page: Page) {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForFunction(() => !document.body.innerText.includes("页面加载中"));
  await page.waitForFunction(() => !document.querySelector('[data-score-motion="running"]'));
  await page.waitForFunction(() => document.getAnimations().filter(animation => animation.effect?.getTiming().iterations !== Infinity)
    .every(animation => animation.playState === "finished"));
  await page.waitForFunction(() => [...document.querySelectorAll(".studio-enter-sequence > *, .word-card-modal, .studio-route")]
    .filter(element => element.getClientRects().length).every(element => Number(getComputedStyle(element).opacity) >= .99));
}

export async function navigate(page: Page, label: string) {
  // The side navigation remains mounted on narrow screens; use the accessible visible route instead.
  let button = page.getByRole("button", { name: label, exact: true }).filter({ visible: true });
  if (await button.count() === 0) {
    await page.getByRole("button", { name: "更多", exact: true }).click();
    button = page.getByRole("button", { name: label, exact: true }).filter({ visible: true });
  }
  await button.first().click();
}

async function attachRevision(page: Page, info: TestInfo, name: string) {
  const size = await page.evaluate(() => ({ width: innerWidth, height: innerHeight, document: document.documentElement.clientWidth }));
  expect(size.document).toBe(page.viewportSize()?.width);
  const root = path.resolve(__dirname, "../..");
  const names = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "src", "api", "tests/ui", "scripts", "package.json", "package-lock.json", "playwright.config.ts", "index.html", "tailwind.config.js", "vite.config.ts"], { cwd: root, encoding: "utf8" }).trim().split("\n").filter(Boolean).sort();
  const hash = createHash("sha256");
  for (const name of names) { hash.update(name); hash.update(existsSync(path.join(root, name)) ? readFileSync(path.join(root, name)) : "<deleted>"); }
  await info.attach(`${name}-revision`, { body: Buffer.from(JSON.stringify({ sourceHash: hash.digest("hex"), viewport: size, url: page.url() })), contentType: "application/json" });
}

export async function evidence(page: Page, info: TestInfo, name: string) {
  await ready(page);
  await attachRevision(page, info, name);
  const screenshotPath = info.outputPath(`${name}.png`);
  mkdirSync(path.dirname(screenshotPath), { recursive: true });
  const screenshot = await page.screenshot({ animations: "disabled" });
  writeFileSync(screenshotPath, screenshot);
  await info.attach(name, { path: screenshotPath, contentType: "image/png" });
  return screenshotPath;
}

export async function evidenceElement(page: Page, info: TestInfo, name: string, selector: string) {
  await ready(page);
  const target = page.locator(selector);
  await target.scrollIntoViewIfNeeded();
  await expect(target).toBeVisible();
  await attachRevision(page, info, name);
  const screenshotPath = info.outputPath(`${name}.png`);
  mkdirSync(path.dirname(screenshotPath), { recursive: true });
  const screenshot = await target.screenshot({ animations: "disabled" });
  writeFileSync(screenshotPath, screenshot);
  await info.attach(name, { path: screenshotPath, contentType: "image/png" });
  return screenshotPath;
}
