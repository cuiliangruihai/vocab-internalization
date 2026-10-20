import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const launchTimeoutMs = 10_000;

export async function verifyChromium(chromium, { exists = existsSync } = {}) {
  const executablePath = chromium.executablePath();
  if (!exists(executablePath)) {
    throw new Error(
      `找不到 Playwright Chromium：${executablePath}\n请在项目根目录运行 npx playwright install chromium。`,
    );
  }

  let browser;
  try {
    browser = await chromium.launch({ headless: true, timeout: launchTimeoutMs });
  } catch (error) {
    throw new Error(
      `Playwright Chromium 启动失败：${error instanceof Error ? error.message : String(error)}\n` +
        `如浏览器未安装，请运行 npx playwright install chromium；Linux 缺少系统依赖时，请运行 npx playwright install --with-deps chromium。`,
      { cause: error },
    );
  }

  try {
    await browser.close();
  } catch (error) {
    throw new Error(
      `Playwright Chromium 已启动，但关闭失败：${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }

  console.log("Playwright Chromium 已安装并可启动。预检不会下载浏览器。");
}

function loadChromium() {
  try {
    const require = createRequire(import.meta.url);
    return require("@playwright/test").chromium;
  } catch (error) {
    throw new Error(
      `无法加载项目内的 Playwright：${error instanceof Error ? error.message : String(error)}\n` +
        "请在项目根目录运行 npm ci 后重试。",
      { cause: error },
    );
  }
}

async function main() {
  await verifyChromium(loadChromium());
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
