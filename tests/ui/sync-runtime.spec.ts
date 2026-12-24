import { test, expect } from "./fixtures";

test("同步状态读取中不误报未配置，读取失败可重试并保留账户", async ({ page }) => {
  let releaseFirstResponse!: () => void;
  const firstResponse = new Promise<void>(resolve => { releaseFirstResponse = resolve; });
  let calls = 0;
  await page.route("**/api/sync/status", async route => {
    if (++calls === 1) {
      await firstResponse;
      return route.fulfill({ status: 502, json: { detail: "同步状态读取暂时失败" } });
    }
    return route.fulfill({ json: {
      configured: true, account_id: "qa-sync", bootstrapped: true, preview: { pending_events: 0 },
    } });
  });
  await page.goto("/tests/ui/fixtures/sync-settings.html");
  await expect(page.getByRole("status")).toHaveText("正在读取本机同步状态…");
  await expect(page.getByText("本机尚未配置 Supabase 连接。完成配置后可在这里登录。", { exact: true })).toHaveCount(0);
  releaseFirstResponse();
  await expect(page.getByRole("alert")).toHaveText("同步状态读取暂时失败");
  await page.getByRole("button", { name: "重新读取同步状态", exact: true }).click();
  await expect(page.getByText("qa@example.invalid", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "立即同步", exact: true })).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(calls).toBe(2);
});

test("空闲同步不会循环上传，本机练习仍触发同步并刷新数据", async ({ page }) => {
  let runs = 0;
  await page.clock.install();
  await page.route("**/api/sync/status", route => route.fulfill({ json: {
    configured: true, account_id: "qa-sync", bootstrapped: true, preview: { pending_events: 0 },
  } }));
  await page.route("**/api/sync/run", route => {
    runs++;
    return route.fulfill({ json: { uploaded: 0, received: 0, pending_events: 0, unmatched_events: 0, has_more: false } });
  });
  await page.goto("/tests/ui/fixtures/sync-runtime.html");
  await expect(page.locator("#phase")).toHaveText("ready");
  await expect(page.locator("#changes")).toHaveText("1");
  expect(runs).toBe(1);
  await page.clock.runFor(5_000);
  expect(runs).toBe(1);

  await page.getByRole("button", { name: "保存本机练习" }).click();
  await page.clock.runFor(1_600);
  await expect.poll(() => runs).toBe(2);
  await expect(page.locator("#changes")).toHaveText("3");
  await page.clock.runFor(5_000);
  expect(runs).toBe(2);
  // Periodic pulling still discovers work completed on another device.
  await page.clock.runFor(50_000);
  await expect.poll(() => runs).toBe(3);
});

for (const failure of ["refresh", "retry"] as const) {
  test(`令牌续期${failure === "refresh" ? "暂时失败" : "成功后请求暂时失败"}仍保留登录，恢复网络可重试`, async ({ page }) => {
    let recovered = false;
    let calls = 0;
    await page.route("**/api/sync/preview", route => {
      calls++;
      return route.fulfill({ status: recovered ? 200 : failure === "refresh" || calls === 1 ? 401 : 502, json: {} });
    });
    await page.route("**/api/sync/refresh", route => route.fulfill({
      status: failure === "refresh" && !recovered ? 502 : 200,
      json: { access_token: "qa-renewed", refresh_token: "qa-renewed-refresh", user: { id: "qa-sync", email: "qa@example.invalid" } },
    }));
    await page.goto("/tests/ui/fixtures/sync-runtime.html?sessionOnly");
    await page.getByRole("button", { name: "读取同步预览" }).click();
    await expect(page.locator("#result")).toHaveText("error");
    await expect(page.locator("#session")).toHaveText("qa-sync");
    recovered = true;
    await page.getByRole("button", { name: "读取同步预览" }).click();
    await expect(page.locator("#result")).toHaveText("success");
    await expect(page.locator("#session")).toHaveText("qa-sync");
  });
}

test("同时遇到过期令牌只续期一次，服务明确拒绝续期才退出登录", async ({ page }) => {
  let refreshes = 0;
  let revoked = false;
  await page.route("**/api/sync/preview", route => route.fulfill({
    status: revoked || route.request().headers().authorization === "Bearer qa-access" ? 401 : 200, json: {},
  }));
  await page.route("**/api/sync/refresh", route => {
    refreshes++;
    return route.fulfill({ status: revoked ? 401 : 200, json: {
      access_token: "qa-renewed", refresh_token: "qa-renewed-refresh", user: { id: "qa-sync", email: "qa@example.invalid" },
    } });
  });
  await page.goto("/tests/ui/fixtures/sync-runtime.html?sessionOnly");
  await page.getByRole("button", { name: "同时读取两份同步预览" }).click();
  await expect(page.locator("#result")).toHaveText("success");
  expect(refreshes).toBe(1);
  await expect(page.locator("#session")).toHaveText("qa-sync");
  revoked = true;
  await page.getByRole("button", { name: "读取同步预览", exact: true }).click();
  await expect(page.locator("#result")).toHaveText("error");
  await expect(page.locator("#session")).toHaveText("signed-out");
});
