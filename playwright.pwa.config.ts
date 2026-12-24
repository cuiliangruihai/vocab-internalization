import { defineConfig } from "@playwright/test";
import { existsSync } from "node:fs";
import path from "node:path";

const apiPort = Number(process.env.UI_QA_API_PORT ?? 5514);
const webPort = Number(process.env.UI_QA_WEB_PORT ?? 5513);
const dataDir = process.env.UI_QA_DATA_DIR;
const resultsDir = process.env.UI_QA_RESULTS_DIR ?? "work/pwa-qa/results";
const reportDir = process.env.UI_QA_REPORT_DIR ?? "work/pwa-qa/report";
const dataArg = dataDir ? ` --data-dir "${dataDir}"` : "";
const androidChrome = "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36";

function resolvePythonCommand() {
  if (process.env.VOCAB_PYTHON) return process.env.VOCAB_PYTHON;
  const venvPython = path.resolve(process.cwd(), ".venv", "bin", "python");
  return existsSync(venvPython) ? venvPython : "python";
}

export default defineConfig({
  testDir: "./tests/pwa",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 90_000,
  outputDir: resultsDir,
  reporter: [["list"], ["html", { outputFolder: reportDir, open: "never" }]],
  use: {
    baseURL: `http://127.0.0.1:${webPort}`,
    userAgent: androidChrome,
    viewport: { width: 412, height: 915 },
    deviceScaleFactor: 1,
    isMobile: true,
    hasTouch: true,
    locale: "zh-CN",
    timezoneId: "Asia/Shanghai",
    serviceWorkers: "allow",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: [
    {
      command: `${resolvePythonCommand()} -m scripts.ui_qa --port ${apiPort}${dataArg} --scenario empty`,
      url: `http://127.0.0.1:${apiPort}/api/health`,
      reuseExistingServer: false,
      gracefulShutdown: { signal: "SIGTERM", timeout: 5_000 },
    },
    {
      command: `node_modules/.bin/vite preview --host 127.0.0.1 --port ${webPort} --strictPort`,
      url: `http://127.0.0.1:${webPort}`,
      reuseExistingServer: false,
      gracefulShutdown: { signal: "SIGTERM", timeout: 5_000 },
    },
  ],
});
