import { defineConfig } from "@playwright/test";

const port = Number(process.env.MOBILE_QA_PORT ?? 5713);
export default defineConfig({
  testDir: "./mobile/tests/ui",
  workers: 1,
  fullyParallel: false,
  retries: 0,
  timeout: 120_000,
  outputDir: "work/mobile/qa/results",
  reporter: [["list"], ["html", { outputFolder: "work/mobile/qa/report", open: "never" }]],
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    viewport: { width: 390, height: 844 },
    locale: "zh-CN", timezoneId: "Asia/Shanghai",
    serviceWorkers: "block", trace: "retain-on-failure", screenshot: "only-on-failure",
  },
  webServer: {
    command: `node_modules/.bin/vite preview --config vite.mobile.config.ts --host 127.0.0.1 --port ${port} --strictPort`,
    url: `http://127.0.0.1:${port}`,
    reuseExistingServer: false,
    gracefulShutdown: { signal: "SIGTERM", timeout: 5_000 },
  },
});
