import { defineConfig } from "@playwright/test";

const apiPort = Number(process.env.UI_QA_API_PORT ?? 5514);
const webPort = Number(process.env.UI_QA_WEB_PORT ?? 5513);
const resultsDir = process.env.UI_QA_RESULTS_DIR ?? "work/ui-qa/results";
const reportDir = process.env.UI_QA_REPORT_DIR ?? "work/ui-qa/report";

export default defineConfig({
  testDir: "./tests/ui",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: Boolean(process.env.CI),
  timeout: 30_000,
  outputDir: resultsDir,
  reporter: [["list"], ["html", { outputFolder: reportDir, open: "never" }]],
  use: {
    baseURL: `http://127.0.0.1:${webPort}`,
    viewport: { width: 1280, height: 800 },
    locale: "zh-CN",
    timezoneId: "Asia/Shanghai",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: [
    { command: "python -m scripts.ui_qa", url: `http://127.0.0.1:${apiPort}/api/health`, reuseExistingServer: false,
      gracefulShutdown: { signal: "SIGTERM", timeout: 5_000 } },
    { command: "node scripts/ui-qa-web.mjs", url: `http://127.0.0.1:${webPort}`, reuseExistingServer: false,
      gracefulShutdown: { signal: "SIGTERM", timeout: 5_000 } },
  ],
});
