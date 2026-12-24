import { test as base, expect, type APIRequestContext, type Page, type TestInfo } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import uiEvidence from "../../scripts/ui-evidence.cjs";

const { assertViewport, createEvidenceMetadata, inspectPage, sourceHash } = uiEvidence;

export type LearnerAccount = {
  email: string;
  token: string;
  headers: { Authorization: string };
};

export async function createLearner(
  page: Page,
  request: APIRequestContext,
  prefix = "learner",
  options: { attachToContext?: boolean } = {},
): Promise<LearnerAccount> {
  const { attachToContext = true } = options;
  const email = `${prefix}-${Date.now()}-${randomUUID().slice(0, 8)}@example.test`;
  const registration = await request.post("/api/auth/register", {
    data: { email, password: "qa-only-password" },
  });
  expect(registration.ok(), `Failed to register QA learner ${email}: ${registration.status()}`).toBeTruthy();
  const payload = await registration.json() as { access_token: string };
  const token = payload.access_token;
  const headers = { Authorization: `Bearer ${token}` };
  if (attachToContext) {
    await page.context().setExtraHTTPHeaders(headers);
  }
  return { email, token, headers };
}

export const test = base.extend<{
  gamepadInput: boolean;
  learner: LearnerAccount;
}>({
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
  learner: async ({ page, request }, use, info) => {
    const slug = info.title.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").slice(0, 24) || "qa";
    const account = await createLearner(page, request, slug.toLowerCase());
    await use(account);
  },
});
export { expect };

export async function ready(page: Page) {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForFunction(() => {
    if (document.body.innerText.includes("页面加载中")) return false;
    if (document.querySelector('[data-page-presence="exiting"]')) return false;
    if (document.querySelector('[data-score-motion="running"]')) return false;
    if (!document.getAnimations()
      .filter(animation => animation.effect?.getTiming().iterations !== Infinity)
      .every(animation => animation.playState === "finished")) {
      return false;
    }
    return [...document.querySelectorAll(".studio-enter-sequence > *, .word-card-modal, .studio-route")]
      .filter(element => element.getClientRects().length)
      .every(element => Number(getComputedStyle(element).opacity) >= .99);
  });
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

async function saveEvidence(page: Page, info: TestInfo, name: string, takeScreenshot: () => Promise<Buffer>) {
  const viewport = page.viewportSize();
  if (!viewport) throw new Error("截图证据需要显式配置浏览器视口。");
  const pageInfo = await inspectPage(page);
  assertViewport(pageInfo, viewport);
  const startedAt = new Date();
  const screenshotPath = info.outputPath(`${name}.png`);
  const metadataPath = info.outputPath(`${name}.json`);
  mkdirSync(path.dirname(screenshotPath), { recursive: true });
  const image = await takeScreenshot();
  writeFileSync(screenshotPath, image, { flag: "wx" });
  const capturedAt = new Date();
  const metadata = createEvidenceMetadata({
    startedAt,
    capturedAt,
    revisionHash: sourceHash(path.resolve(__dirname, "../..")),
    requestedUrl: page.url(),
    finalUrl: page.url(),
    title: await page.title(),
    pageInfo,
    timeoutMs: info.timeout,
    screenshotPath,
    metadataPath,
    image,
  });
  writeFileSync(metadataPath, `${JSON.stringify(metadata, null, 2)}\n`, { flag: "wx" });
  await info.attach(name, { path: screenshotPath, contentType: "image/png" });
  await info.attach(`${name}-metadata`, { path: metadataPath, contentType: "application/json" });
  return screenshotPath;
}

export async function evidence(page: Page, info: TestInfo, name: string) {
  await ready(page);
  return saveEvidence(page, info, name, () => page.screenshot({ animations: "disabled" }));
}

export async function evidenceElement(page: Page, info: TestInfo, name: string, selector: string) {
  await ready(page);
  const target = page.locator(selector);
  await target.scrollIntoViewIfNeeded();
  await expect(target).toBeVisible();
  return saveEvidence(page, info, name, () => target.screenshot({ animations: "disabled" }));
}
