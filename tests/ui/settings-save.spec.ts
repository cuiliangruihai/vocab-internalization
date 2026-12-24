import { test, expect, navigate, evidence } from "./fixtures";

test("设置保存失败时保留输入，提示错误并允许重试落地", async ({ page, request }, info) => {
  await page.setViewportSize({ width: 375, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const original = await (await request.get("/api/settings")).json();
  expect(original.agent.api_keys).toHaveLength(0);
  try {
    const pageErrors: string[] = [];
    page.on("pageerror", error => pageErrors.push(error.message));
    let attempts = 0;
    await page.route("**/api/settings", async route => {
      if (route.request().method() !== "PUT") return route.continue();
      attempts++;
      if (attempts === 1) return route.fulfill({ status: 503, json: { detail: "QA 保存服务暂不可用" } });
      return route.continue();
    });
    await page.goto("/");
    await navigate(page, "设置");
    const apiUrl = page.getByRole("textbox", { name: "请求地址", exact: true });
    await apiUrl.fill("https://settings-save.example.invalid/v1");
    const keys = page.getByRole("textbox", { name: /^API Keys（每行一个，并行轮询）/ });
    await keys.fill("qa-settings-save-key");
    const save = page.getByRole("button", { name: "保存设置", exact: true });
    const saveError = page.getByRole("alert").filter({ hasText: "设置未保存" });
    await save.click();
    await expect(saveError).toBeVisible();
    await expect(saveError).toContainText("QA 保存服务暂不可用");
    await expect(save).toBeEnabled();
    await expect(apiUrl).toHaveValue("https://settings-save.example.invalid/v1");
    await expect(keys).toHaveValue("qa-settings-save-key");
    expect(pageErrors).toEqual([]);
    expect(attempts).toBe(1);
    await evidence(page, info, "settings-save-failure");
    await save.click();
    await expect(page.getByText("设置已保存", { exact: true })).toBeVisible();
    await expect(saveError).toHaveCount(0);
    await expect(keys).toHaveValue("");
    expect(attempts).toBe(2);
    await page.reload();
    await navigate(page, "设置");
    await expect(page.getByRole("textbox", { name: "请求地址", exact: true }))
      .toHaveValue("https://settings-save.example.invalid/v1");
    await expect(page.getByText("Key 1", { exact: false })).toBeVisible();
    expect(pageErrors).toEqual([]);
    await apiUrl.scrollIntoViewIfNeeded();
    await evidence(page, info, "settings-save-retry-persisted");
  } finally {
    const restored = await request.put("/api/settings", { data: {
      agent: { ...original.agent, api_key: null, api_keys: [] },
      tts: { ...original.tts, api_key: null },
      practice: original.practice,
    } });
    expect(restored.ok()).toBeTruthy();
  }
});
