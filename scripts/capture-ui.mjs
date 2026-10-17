#!/usr/bin/env node

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { isIP } from "node:net";
import path from "node:path";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";

const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_TIMEOUT_MS = 600_000;
const MAX_VIEWPORT_DIMENSION = 16_384;
const VALUE_FLAGS = new Map([
  ["--url", "url"],
  ["--width", "width"],
  ["--height", "height"],
  ["--output", "output"],
  ["-o", "output"],
  ["--wait-for", "waitFor"],
  ["--timeout", "timeout"],
]);
const SENSITIVE_QUERY_PARAMETER = /token|secret|password|passwd|authorization|credential|cookie|jwt|session|nonce|state|signature|api[_-]?key|(^|[_-])auth($|[_-])|(^|[_-])key($|[_-])|(^|[_-])code($|[_-])|(^|[_-])sig($|[_-])/i;
const SOURCE_HASH_PATHS = [
  "src", "api", "tests/ui", "scripts", "package.json", "package-lock.json",
  "playwright.config.ts", "index.html", "tailwind.config.js", "vite.config.ts",
];

const help = `
本地 UI 页面截图工具（通过项目内 Playwright Chromium 截图）。只访问 loopback HTTP(S)，
使用临时浏览器上下文，不读取或保存登录状态，也不接受页面脚本参数。

用法：
  node scripts/capture-ui.mjs <URL> [选项]
  node scripts/capture-ui.mjs --url <URL> [选项]

选项：
  --width <像素>       CSS 视口宽度，默认 1280
  --height <像素>      CSS 视口高度，默认 800
  -o, --output <文件>  PNG 输出路径，默认 work/ui-qa/captures/capture-<时间>.png
  --full-page          截取整页；默认只截取当前视口
  --wait-for <选择器>  等待第一个匹配元素可见后截图
  --timeout <毫秒>     导航及等待选择器的超时，默认 ${DEFAULT_TIMEOUT_MS}
  -h, --help           显示帮助

示例：
  node scripts/capture-ui.mjs http://127.0.0.1:5173/ --width 800 --height 1280 \\
    --wait-for "main" --output work/ui-qa/captures/plan.png
  node scripts/capture-ui.mjs http://127.0.0.1:5173/ --full-page
`;

function parseArgs(args) {
  const options = { width: 1280, height: 800, timeout: DEFAULT_TIMEOUT_MS, fullPage: false };
  const positional = [];

  for (let index = 0; index < args.length; index += 1) {
    const token = args[index];
    if (token === "--help" || token === "-h") {
      options.help = true;
      continue;
    }
    if (token === "--full-page") {
      options.fullPage = true;
      continue;
    }
    const [name, inlineValue] = token.startsWith("-") && token.includes("=")
      ? [token.slice(0, token.indexOf("=")), token.slice(token.indexOf("=") + 1)]
      : [token, undefined];
    const optionKey = VALUE_FLAGS.get(name);
    if (optionKey) {
      let value = inlineValue;
      if (value === undefined) {
        const next = args[index + 1];
        if (next === undefined || next.startsWith("-")) {
          throw new Error(`选项 ${name} 缺少参数。`);
        }
        value = next;
        index += 1;
      }
      if (!value) throw new Error(`选项 ${name} 的参数不能为空。`);
      if (optionKey === "width" || optionKey === "height" || optionKey === "timeout") {
        if (!/^\d+$/.test(value)) throw new Error(`选项 ${name} 必须是正整数，收到：${value}`);
        const number = Number(value);
        const maximum = optionKey === "timeout" ? MAX_TIMEOUT_MS : MAX_VIEWPORT_DIMENSION;
        if (!Number.isSafeInteger(number) || number < 1 || number > maximum) {
          throw new Error(`选项 ${name} 的范围是 1 到 ${maximum}，收到：${value}`);
        }
        options[optionKey] = number;
      } else {
        options[optionKey] = value;
      }
      continue;
    }

    if (token.startsWith("-")) throw new Error(`无法识别选项：${token}\n使用 --help 查看用法。`);
    positional.push(token);
  }

  if (positional.length > 1) throw new Error("只能提供一个 URL。");
  if (options.url && positional.length > 0) throw new Error("请在位置参数和 --url 中只提供一个 URL。");
  options.url ??= positional[0];
  return options;
}

function resolveUrl(value) {
  if (!value) throw new Error("缺少页面 URL。使用 --help 查看用法。");
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error("无效的 URL。请提供完整的 http:// 或 https:// 地址。");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`不支持 ${url.protocol} 地址；请使用 http:// 或 https://。`);
  }
  if (url.username || url.password) {
    throw new Error("URL 不可包含用户名或密码；截图使用独立的临时浏览器上下文。请在本地打开无需登录的页面。");
  }
  if (!isLoopbackHostname(url.hostname)) {
    throw new Error(`仅允许访问本机 loopback 地址，收到：${url.hostname}。请使用 localhost、127.0.0.1 或 [::1]。`);
  }
  return url;
}

function isLoopbackHostname(hostname) {
  const normalized = hostname.toLowerCase().replace(/\.$/, "");
  if (normalized === "localhost") return true;
  const unbracketed = normalized.startsWith("[") && normalized.endsWith("]")
    ? normalized.slice(1, -1)
    : normalized;
  if (unbracketed === "::1") return true;
  if (isIP(unbracketed) === 4) return Number(unbracketed.split(".")[0]) === 127;
  return false;
}

function isSensitiveQueryParameterName(key) {
  let candidate = key;
  for (let depth = 0; depth <= 8; depth += 1) {
    if (SENSITIVE_QUERY_PARAMETER.test(candidate)) return true;
    try {
      const decoded = decodeURIComponent(candidate.replaceAll("+", " "));
      if (decoded === candidate) return false;
      candidate = decoded;
    } catch {
      // Treat malformed percent encoding as plain text and still check decoded layers.
      return false;
    }
  }
  return SENSITIVE_QUERY_PARAMETER.test(candidate);
}

function redactUrl(value) {
  const url = new URL(value);
  url.username = "";
  url.password = "";
  const safeParams = new URLSearchParams();
  for (const [key, parameterValue] of url.searchParams) {
    safeParams.append(
      key,
      isSensitiveQueryParameterName(key) ? "[REDACTED]" : redactSensitiveQueryValues(parameterValue),
    );
  }
  url.search = safeParams.toString();
  return url.href;
}

function redactSensitiveQueryValues(message) {
  const ranges = [];
  let coveredThrough = -1;
  for (const match of message.matchAll(/(\?|&|%3f|%26)([^=&#\s"'<>]+?)(=|%3d)/gi)) {
    if (!isSensitiveQueryParameterName(match[2])) continue;
    const start = match.index + match[0].length;
    if (start < coveredThrough) continue;
    let end = start;
    while (end < message.length && !/[&#\s"'<>]/.test(message[end])) end += 1;
    if (end > start) {
      ranges.push({ start, end });
      coveredThrough = end;
    }
  }

  let safeMessage = message;
  for (const { start, end } of ranges.reverse()) {
    safeMessage = `${safeMessage.slice(0, start)}[REDACTED]${safeMessage.slice(end)}`;
  }
  return safeMessage;
}

function redactSensitiveText(message, urlValues) {
  let safeMessage = redactSensitiveQueryValues(message);
  for (const urlValue of urlValues) {
    const url = new URL(urlValue);
    safeMessage = safeMessage.replaceAll(url.href, redactUrl(url.href));
    for (const [key, value] of url.searchParams) {
      if (value && isSensitiveQueryParameterName(key)) {
        safeMessage = safeMessage.replaceAll(value, "[REDACTED]").replaceAll(encodeURIComponent(value), "[REDACTED]");
      }
    }
  }
  return safeMessage;
}

function parsePngSize(buffer) {
  const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (buffer.length < 24 || !buffer.subarray(0, 8).equals(pngSignature)) {
    throw new Error("Playwright 返回的截图数据不是有效 PNG。");
  }
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

function getOutputPaths(value) {
  const outputPath = path.resolve(value);
  if (path.extname(outputPath).toLowerCase() !== ".png") {
    throw new Error("截图输出文件必须使用 .png 扩展名。");
  }
  const metadataPath = path.join(path.dirname(outputPath), `${path.basename(outputPath, path.extname(outputPath))}.json`);
  return { outputPath, metadataPath };
}

function defaultOutputPath() {
  const timestamp = new Date().toISOString().replaceAll(":", "-").replaceAll(".", "-");
  return path.resolve("work", "ui-qa", "captures", `capture-${timestamp}.png`);
}

function sourceHash() {
  const root = path.resolve(import.meta.dirname, "..");
  const names = execFileSync("git", [
    "ls-files", "--cached", "--others", "--exclude-standard", ...SOURCE_HASH_PATHS,
  ], { cwd: root, encoding: "utf8" }).trim().split("\n").filter(Boolean).sort();
  const hash = createHash("sha256");
  for (const name of names) {
    hash.update(name);
    hash.update(existsSync(path.join(root, name)) ? readFileSync(path.join(root, name)) : "<deleted>");
  }
  return hash.digest("hex");
}

async function waitForStablePage(page, timeout) {
  await page.waitForFunction(() => document.fonts.status === "loaded", undefined, { timeout });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForFunction(() => !document.body.innerText.includes("页面加载中"), undefined, { timeout });
  await page.waitForFunction(() => !document.querySelector('[data-score-motion="running"]'), undefined, { timeout });
  await page.waitForFunction(() => document.getAnimations()
    .filter(animation => animation.effect?.getTiming().iterations !== Infinity)
    .every(animation => animation.playState === "finished"), undefined, { timeout });
  await page.waitForFunction(() => [
    ...document.querySelectorAll(".studio-enter-sequence > *, .word-card-modal, .studio-route"),
  ].filter(element => element.getClientRects().length)
    .every(element => Number(getComputedStyle(element).opacity) >= 0.99), undefined, { timeout });
}

async function capture(options) {
  const requestedUrl = resolveUrl(options.url);
  const { outputPath, metadataPath } = getOutputPaths(options.output ?? defaultOutputPath());
  mkdirSync(path.dirname(outputPath), { recursive: true });

  if (existsSync(outputPath) || existsSync(metadataPath)) {
    throw new Error(`输出文件已存在：${existsSync(outputPath) ? outputPath : metadataPath}\n请使用新的输出文件名。`);
  }

  let playwright;
  try {
    const require = createRequire(import.meta.url);
    ({ chromium: playwright } = require("@playwright/test"));
  } catch (error) {
    throw new Error(`无法加载项目内的 Playwright：${error.message}\n请在项目根目录运行 npm ci 后重试。`);
  }

  const executablePath = playwright.executablePath();
  if (!existsSync(executablePath)) {
    throw new Error(
      `找不到 Playwright Chromium：${executablePath}\n请在项目根目录运行 npx playwright install chromium。`,
    );
  }

  let browser;
  try {
    browser = await playwright.launch({ headless: true });
  } catch (error) {
    throw new Error(`Playwright Chromium 启动失败：${error.message}\n如浏览器未安装，请运行 npx playwright install chromium。`);
  }

  let context;
  try {
    context = await browser.newContext({
      viewport: { width: options.width, height: options.height },
      deviceScaleFactor: 1,
      locale: "zh-CN",
      serviceWorkers: "block",
    });
    await context.route("**/*", async route => {
      let requestUrl;
      try {
        requestUrl = new URL(route.request().url());
      } catch {
        await route.abort();
        return;
      }
      if ((requestUrl.protocol === "http:" || requestUrl.protocol === "https:")
        && isLoopbackHostname(requestUrl.hostname)) {
        await route.continue();
      } else {
        await route.abort();
      }
    });
    const page = await context.newPage();
    page.setDefaultNavigationTimeout(options.timeout);
    page.setDefaultTimeout(options.timeout);

    const startedAt = new Date();
    await page.goto(requestedUrl.href, { waitUntil: "load", timeout: options.timeout });
    await waitForStablePage(page, options.timeout);
    if (options.waitFor) {
      try {
        await page.locator(options.waitFor).first().waitFor({ state: "visible", timeout: options.timeout });
      } catch (error) {
        throw new Error(`等待选择器可见失败：${options.waitFor}\n${error.message}`);
      }
    }

    const pageInfo = await page.evaluate(() => ({
      viewport: {
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
        clientWidth: document.documentElement.clientWidth,
        clientHeight: document.documentElement.clientHeight,
        visualWidth: window.visualViewport?.width ?? null,
        visualHeight: window.visualViewport?.height ?? null,
        devicePixelRatio: window.devicePixelRatio,
      },
      document: {
        width: document.documentElement.scrollWidth,
        height: document.documentElement.scrollHeight,
      },
    }));

    const image = await page.screenshot({
      type: "png",
      fullPage: options.fullPage,
      animations: "disabled",
      caret: "hide",
      scale: "css",
      timeout: options.timeout,
    });
    const finishedAt = new Date();
    const revisionHash = sourceHash();
    writeFileSync(outputPath, image, { flag: "wx" });

    const screenshotSize = parsePngSize(image);
    const finalUrl = page.url();
    const title = await page.title();
    const metadata = {
      schemaVersion: 1,
      capturedAt: finishedAt.toISOString(),
      elapsedMs: finishedAt.getTime() - startedAt.getTime(),
      sourceHash: revisionHash,
      requestedUrl: redactUrl(requestedUrl.href),
      finalUrl: redactUrl(finalUrl),
      title: redactSensitiveText(title, [requestedUrl.href, finalUrl]),
      viewportCss: { width: pageInfo.viewport.innerWidth, height: pageInfo.viewport.innerHeight },
      viewport: pageInfo.viewport,
      document: pageInfo.document,
      fullPage: options.fullPage,
      waitForSelector: options.waitFor
        ? redactSensitiveText(options.waitFor, [requestedUrl.href])
        : null,
      timeoutMs: options.timeout,
      screenshot: {
        file: outputPath,
        metadataFile: metadataPath,
        widthPx: screenshotSize.width,
        heightPx: screenshotSize.height,
        byteLength: image.length,
      },
    };

    writeFileSync(metadataPath, `${JSON.stringify(metadata, null, 2)}\n`, { flag: "wx" });

    process.stdout.write(`截图已保存：${outputPath}\n`);
    process.stdout.write(`元数据：${metadataPath}\n`);
    process.stdout.write(
      `视口 ${metadata.viewportCss.width}×${metadata.viewportCss.height} CSS px；截图 ${screenshotSize.width}×${screenshotSize.height} px${options.fullPage ? "（整页）" : ""}\n`,
    );
  } catch (error) {
    throw new Error(redactSensitiveText(error.message, [requestedUrl.href]));
  } finally {
    try {
      await context?.close();
    } finally {
      await browser.close();
    }
  }
}

try {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    process.stdout.write(help.trimStart());
  } else {
    await capture(options);
  }
} catch (error) {
  process.stderr.write(`截图失败：${redactSensitiveText(error.message, [])}\n`);
  process.exitCode = 1;
}
