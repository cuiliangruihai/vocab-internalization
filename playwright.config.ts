import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/ui",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: Boolean(process.env.CI),
  timeout: 30_000,
  outputDir: "work/ui-qa/results",
  reporter: [["list"], ["html", { outputFolder: "work/ui-qa/report", open: "never" }]],
  use: {
    baseURL: "http://127.0.0.1:5513",
    viewport: { width: 1280, height: 800 },
    locale: "zh-CN",
    timezoneId: "Asia/Shanghai",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: [
    { command: "python -m scripts.ui_qa", url: "http://127.0.0.1:5514/api/health", reuseExistingServer: false,
      gracefulShutdown: { signal: "SIGTERM", timeout: 5_000 } },
    { command: "node scripts/ui-qa-web.mjs", url: "http://127.0.0.1:5513", reuseExistingServer: false,
      gracefulShutdown: { signal: "SIGTERM", timeout: 5_000 } },
  ],
});
