const { spawnSync } = require("node:child_process");
const { existsSync, readFileSync } = require("node:fs");
const { resolve, join } = require("node:path");
const { developmentPython } = require("./backend.cjs");

const ROOT = resolve(__dirname, "..");
const MODES = ["dev", "preview", "release"];

function execute(command, args) {
  const result = spawnSync(command, args, { encoding: "utf8", timeout: 10_000, maxBuffer: 256 * 1024,
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } });
  return { ok: !result.error && result.status === 0, output: result.stdout || "" };
}

function atLeast(actual, expected) {
  const values = actual.split(".").map(Number);
  return expected.split(".").map(Number).reduce((comparison, value, index) =>
    comparison || Math.sign((values[index] ?? 0) - value), 0) >= 0;
}

function collectReport({ root = ROOT, env = process.env, platform = process.platform,
  arch = process.arch, nodeVersion = process.versions.node, run = execute } = {}) {
  const checks = [];
  const add = (id, modes, passed, detail) => checks.push({ id, modes, passed: !!passed, detail });
  const all = MODES;
  const build = ["preview", "release"];
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const minimumNode = manifest.engines?.node?.match(/^>=\s*(\d+\.\d+\.\d+)$/)?.[1];
  add("platform", all, platform === "darwin" && arch === "arm64", "需要 Apple Silicon Mac");
  const mac = platform === "darwin" ? run("/usr/bin/sw_vers", ["-productVersion"]) : { ok: false };
  add("macos", all, mac.ok && /^\d+(?:\.\d+)*\s*$/.test(mac.output) && atLeast(mac.output.trim(), "14.0"), "需要 macOS 14 或更新版本");
  add("node", all, minimumNode && atLeast(nodeVersion, minimumNode), `需要 Node.js ${manifest.engines?.node || "未配置"}`);
  for (const [name, python, modes, dependencies] of [
    ["dev", developmentPython(root, env), ["dev"], ["fastapi", "uvicorn"]],
    ["build", "python", build, ["fastapi", "uvicorn", "pytest"]],
  ]) {
    const runtime = run(python, ["-c", "import sys; print(f'{sys.version_info.major}.{sys.version_info.minor}')"]);
    add(`python-${name}`, modes, runtime.ok && runtime.output.trim() === "3.12", name === "dev"
      ? "开发后端需要 Python 3.12；按 VOCAB_PYTHON、项目 .venv、python3 顺序选择"
      : "python 命令需要提供 Python 3.12，与构建脚本和发布 CI 保持一致");
    const pythonDeps = run(python, ["-c", `import importlib.util; assert all(importlib.util.find_spec(name) for name in ${JSON.stringify(dependencies)})`]);
    add(`python-${name}-dependencies`, modes, pythonDeps.ok, "需要当前解释器的核心依赖；运行 pip install -r requirements-dev.txt 安装");
  }
  for (const name of ["electron", "electron-builder"]) {
    let installed = false;
    try {
      installed = JSON.parse(readFileSync(join(root, "node_modules", name, "package.json"), "utf8")).version === manifest.devDependencies?.[name];
    } catch { /* A missing dependency is reported by its check. */ }
    add(name, name === "electron" ? all : build, installed, `运行 npm ci 安装锁定的 ${name}`);
  }
  add("electron-runtime", all, existsSync(join(root, "node_modules/electron/dist/Electron.app/Contents/MacOS/Electron")), "Electron 可执行文件需要安装完整");
  for (const name of ["swiftc", "iconutil"]) {
    const result = run("/usr/bin/xcrun", ["--find", name]);
    add(name, build, result.ok, `构建需要 ${name}；安装 Xcode Command Line Tools`);
  }
  let config;
  try { config = require(join(root, "desktop/electron-builder.cjs")); } catch { /* Report the configuration check below. */ }
  const publish = Array.isArray(config?.publish) ? config.publish[0] : config?.publish;
  add("update-source", ["release"], publish?.provider === "github" && /^[A-Za-z0-9_.-]+$/.test(publish.owner || "") && /^[A-Za-z0-9_.-]+$/.test(publish.repo || ""), "需要配置 GitHub Releases 更新来源；此项只检查配置，不访问网络");
  // Identity output and environment values stay inside this process.
  const identities = platform === "darwin" ? run("/usr/bin/security", ["find-identity", "-v", "-p", "codesigning"]) : { ok: false };
  const hasIdentity = identities.ok && /"Developer ID Application:/.test(identities.output);
  const hasCertificate = !!(env.CSC_LINK && env.CSC_KEY_PASSWORD);
  const explicitIdentity = (typeof config?.mac?.identity === "string" && config.mac.identity.trim()) || env.CSC_NAME?.trim();
  const signingEnabled = config?.mac?.identity !== null && (env.CSC_IDENTITY_AUTO_DISCOVERY !== "false" || explicitIdentity);
  add("signing", ["release"], signingEnabled && (hasIdentity || hasCertificate), "需要启用签名，并提供 Developer ID Application 身份，或同时配置 CSC_LINK 与 CSC_KEY_PASSWORD");
  for (const name of ["APPLE_ID", "APPLE_APP_SPECIFIC_PASSWORD", "APPLE_TEAM_ID"]) {
    add(name, ["release"], !!env[name], `公证配置 ${name} ${env[name] ? "已设置" : "未设置"}`);
  }
  if (env.GITHUB_EVENT_NAME === "push" && env.GITHUB_REF_TYPE === "tag") {
    add("release-version", ["release"], env.GITHUB_REF_NAME === `v${manifest.version}`, "发布标签需要与 package.json 版本一致");
  }
  const readiness = Object.fromEntries(MODES.map(mode => [mode, checks.filter(check => check.modes.includes(mode)).every(check => check.passed)]));
  return { schemaVersion: 1, readiness, checks };
}

function main(args = process.argv.slice(2)) {
  let required;
  let json = false;
  for (let index = 0; index < args.length; index++) {
    if (args[index] === "--json") json = true;
    else if (args[index] === "--require" && MODES.includes(args[index + 1])) required = args[++index];
    else if (args[index] === "--help") {
      console.log("Usage: npm run desktop:doctor -- [--json] [--require dev|preview|release]");
      return 0;
    } else {
      console.error("参数无效。使用 --help 查看 desktop:doctor 用法。");
      return 2;
    }
  }
  const report = collectReport();
  if (json) console.log(JSON.stringify(report, null, 2));
  else {
    const labels = { dev: "开发", preview: "预览构建", release: "正式发布" };
    for (const mode of MODES) console.log(`${labels[mode]}: ${report.readiness[mode] ? "就绪" : "缺少条件"}`);
    for (const check of report.checks.filter(check => !check.passed && (!required || check.modes.includes(required)))) {
      console.log(`MISSING ${check.id}: ${check.detail}`);
    }
    console.log("此诊断不构建产物；签名、公证与更新安装仍需实际验收。");
  }
  return required && !report.readiness[required] ? 1 : 0;
}

module.exports = { collectReport, main };
if (require.main === module) process.exitCode = main();
