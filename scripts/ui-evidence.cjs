const { createHash } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { isIP } = require("node:net");
const path = require("node:path");
const { existsSync, readFileSync } = require("node:fs");

const EVIDENCE_SCHEMA_VERSION = 1;

const SOURCE_HASH_PATHS = [
  "src", "api", "tests/ui", "scripts", "package.json", "package-lock.json",
  "playwright.config.ts", "index.html", "tailwind.config.js", "vite.config.ts",
  "mobile/runtime", "mobile/tests", "mobile/main.ts", "mobile/index.html", "mobile/startup.css",
  "mobile/prepare-runtime.mjs", "mobile/copy-runtime.mjs", "vite.mobile.config.ts",
  "capacitor.config.ts", "playwright.mobile.config.ts",
];
const SENSITIVE_QUERY_PARAMETER = /token|secret|password|passwd|authorization|credential|cookie|jwt|session|nonce|state|signature|api[_-]?key|(^|[_-])auth($|[_-])|(^|[_-])key($|[_-])|(^|[_-])code($|[_-])|(^|[_-])sig($|[_-])/i;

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

const DEFAULT_REPO_ROOT = path.resolve(__dirname, "..");
const SHA256_HEX = /^[0-9a-f]{64}$/i;
const sourceHashCache = new Map();

function normalizeSourceHash(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return SHA256_HEX.test(trimmed) ? trimmed.toLowerCase() : null;
}

function computeSourceHash(root = DEFAULT_REPO_ROOT) {
  const resolvedRoot = path.resolve(root);
  const names = execFileSync("git", [
    "ls-files", "--cached", "--others", "--exclude-standard", ...SOURCE_HASH_PATHS,
  ], { cwd: resolvedRoot, encoding: "utf8" }).trim().split("\n").filter(Boolean).sort();
  const hash = createHash("sha256");
  for (const name of names) {
    hash.update(name);
    hash.update(existsSync(path.join(resolvedRoot, name)) ? readFileSync(path.join(resolvedRoot, name)) : "<deleted>");
  }
  return hash.digest("hex");
}

function sourceHash(root = DEFAULT_REPO_ROOT, options = {}) {
  const resolvedRoot = path.resolve(root);
  const { forceRefresh = false, env = process.env } = options;
  if (!forceRefresh && resolvedRoot === DEFAULT_REPO_ROOT) {
    const precomputed = normalizeSourceHash(env?.UI_QA_SOURCE_HASH);
    if (precomputed) return precomputed;
  }
  if (!forceRefresh && sourceHashCache.has(resolvedRoot)) {
    return sourceHashCache.get(resolvedRoot);
  }
  const digest = computeSourceHash(resolvedRoot);
  sourceHashCache.set(resolvedRoot, digest);
  return digest;
}

function clearSourceHashCache(root) {
  if (root === undefined) sourceHashCache.clear();
  else sourceHashCache.delete(path.resolve(root));
}

async function inspectPage(page) {
  return page.evaluate(() => ({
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
}

function assertViewport(pageInfo, expected) {
  const actual = pageInfo?.viewport;
  if (!actual || !Number.isSafeInteger(expected?.width) || !Number.isSafeInteger(expected?.height)) {
    throw new Error("无法验证截图视口：缺少实际或期望的 CSS 视口尺寸。");
  }
  if (actual.innerWidth !== expected.width || actual.innerHeight !== expected.height) {
    throw new Error(
      `截图视口与请求尺寸不符：请求 ${expected.width}×${expected.height} CSS px，实际 ${actual.innerWidth}×${actual.innerHeight} CSS px。`,
    );
  }
}

function parsePngSize(buffer) {
  const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (buffer.length < 24 || !buffer.subarray(0, 8).equals(pngSignature)) {
    throw new Error("截图数据不是有效 PNG。");
  }
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

function createEvidenceMetadata({
  startedAt,
  capturedAt = new Date(),
  revisionHash,
  requestedUrl,
  finalUrl,
  title,
  pageInfo,
  fullPage = false,
  waitForSelector = null,
  timeoutMs = null,
  screenshotPath,
  metadataPath = null,
  image,
}) {
  if (!/^[a-f\d]{64}$/i.test(revisionHash ?? "")) {
    throw new Error("截图证据需要有效的 SHA-256 源码哈希。");
  }
  const screenshotSize = parsePngSize(image);
  const urlValues = [requestedUrl, finalUrl];
  return {
    schemaVersion: EVIDENCE_SCHEMA_VERSION,
    capturedAt: capturedAt.toISOString(),
    elapsedMs: Math.max(0, capturedAt.getTime() - startedAt.getTime()),
    sourceHash: revisionHash,
    requestedUrl: redactUrl(requestedUrl),
    finalUrl: redactUrl(finalUrl),
    title: redactSensitiveText(title, urlValues),
    viewportCss: { width: pageInfo.viewport.innerWidth, height: pageInfo.viewport.innerHeight },
    viewport: pageInfo.viewport,
    document: pageInfo.document,
    fullPage,
    waitForSelector: waitForSelector
      ? redactSensitiveText(waitForSelector, [requestedUrl])
      : null,
    timeoutMs,
    screenshot: {
      file: screenshotPath,
      metadataFile: metadataPath,
      widthPx: screenshotSize.width,
      heightPx: screenshotSize.height,
      byteLength: image.length,
    },
  };
}

module.exports = {
  EVIDENCE_SCHEMA_VERSION,
  SOURCE_HASH_PATHS,
  assertViewport,
  clearSourceHashCache,
  computeSourceHash,
  createEvidenceMetadata,
  inspectPage,
  isLoopbackHostname,
  normalizeSourceHash,
  parsePngSize,
  redactSensitiveText,
  redactUrl,
  sourceHash,
};
