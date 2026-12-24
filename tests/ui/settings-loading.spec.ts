/// <reference path="../../src/desktop.d.ts" />
import { test, expect, navigate, evidence } from "./fixtures";

for (const desktop of [false, true]) {
  test(`${desktop ? "Mac" : "窄屏"}设置慢加载完成后保留同步登录输入与位置`, async ({ page }, info) => {
    await page.setViewportSize(desktop ? { width: 1280, height: 900 } : { width: 375, height: 844 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    if (desktop) await page.addInitScript(() => {
      const status: DesktopStatus = {
        version: "qa", packaged: true, importAvailable: false, onboarding: false,
        configCopied: false, busy: false, update: { phase: "disabled", message: "QA" },
      };
      window.vocabDesktop = {
        status: async () => status, subscribe: () => () => {}, skipImport: async () => status,
        importData: async () => ({ cancelled: true }), exportBackup: async () => ({ cancelled: true }),
        restoreBackup: async () => ({ cancelled: true }), checkUpdates: async () => status,
        restart: async () => {}, openDataFolder: async () => {},
      };
    });
    let release!: () => void;
    const delayed = new Promise<void>(resolve => { release = resolve; });
    await page.route("**/api/settings", async route => {
      if (route.request().method() !== "GET") return route.continue();
      const response = await route.fetch();
      await delayed;
      await route.fulfill({ response });
    });
    let syncStatusReads = 0;
    await page.route("**/api/sync/status", route => {
      syncStatusReads++;
      return route.fulfill({ json: { configured: true, account_id: null, bootstrapped: false } });
    });
    await page.goto("/");
    await navigate(page, "设置");
    const email = page.getByRole("textbox", { name: "邮箱", exact: true });
    await email.fill("draft@example.invalid");
    await evidence(page, info, "sync-form-before-settings-load");
    const firstInput = await email.elementHandle();
    const before = await email.boundingBox();
    const initialSyncReads = syncStatusReads;
    expect(initialSyncReads).toBeGreaterThan(0);
    expect(before).not.toBeNull();
    release();
    await expect(page.getByRole("heading", { name: "离线词典", exact: true })).toBeVisible();
    await info.attach("sync-input-after-settings-load", { contentType: "application/json", body: Buffer.from(JSON.stringify({
      value: await email.inputValue(), sameInput: await email.evaluate((node, first) => node === first, firstInput),
      initialSyncReads, syncStatusReads, before, after: await email.boundingBox(),
    })) });
    await expect(email).toHaveValue("draft@example.invalid");
    expect(await email.evaluate((node, first) => node === first, firstInput)).toBe(true);
    expect(syncStatusReads).toBe(initialSyncReads);
    const after = await email.boundingBox();
    expect(after).not.toBeNull();
    expect(Math.abs(after!.y - before!.y)).toBeLessThan(1);
    await evidence(page, info, "sync-form-after-settings-load");
  });
}
