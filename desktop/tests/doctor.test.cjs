const test = require("node:test");
const assert = require("node:assert/strict");
const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { collectReport } = require("../doctor.cjs");

function fixture(runTest) {
  const root = mkdtempSync(join(tmpdir(), "vocab-doctor-"));
  try {
    mkdirSync(join(root, "desktop"));
    writeFileSync(join(root, "package.json"), JSON.stringify({ version: "0.2.0", engines: { node: ">=22.12.0" },
      devDependencies: { electron: "44.9.0", "electron-builder": "26.15.3" } }));
    writeFileSync(join(root, "desktop/electron-builder.cjs"), "module.exports={publish:[{provider:'github',owner:'example',repo:'vocab'}]}");
    for (const [name, version] of [["electron", "44.9.0"], ["electron-builder", "26.15.3"]]) {
      mkdirSync(join(root, "node_modules", name), { recursive: true });
      writeFileSync(join(root, "node_modules", name, "package.json"), JSON.stringify({ version }));
    }
    const executable = join(root, "node_modules/electron/dist/Electron.app/Contents/MacOS");
    mkdirSync(executable, { recursive: true });
    writeFileSync(join(executable, "Electron"), "");
    const run = (command, args) => {
      if (command.endsWith("security")) return { ok: true, output: "0 valid identities found" };
      if (command.endsWith("sw_vers")) return { ok: true, output: "26.0\n" };
      return { ok: true, output: args.includes("import sys; print(f'{sys.version_info.major}.{sys.version_info.minor}')") ? "3.12\n" : "" };
    };
    runTest({ root, env: {}, platform: "darwin", arch: "arm64", nodeVersion: "22.23.2", run });
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test("preview readiness does not require build outputs or release credentials", () => fixture(options => {
  const report = collectReport(options);
  assert.equal(report.readiness.dev, true);
  assert.equal(report.readiness.preview, true);
  assert.equal(report.readiness.release, false);
  assert.ok(report.checks.some(check => check.id === "signing" && !check.passed));
}));

test("release reports only credential presence, without identity or secret values", () => fixture(options => {
  const secret = "synthetic-private-value-that-must-not-be-printed";
  const env = Object.fromEntries(["CSC_LINK", "CSC_KEY_PASSWORD", "APPLE_ID", "APPLE_APP_SPECIFIC_PASSWORD", "APPLE_TEAM_ID"].map(key => [key, secret]));
  const report = collectReport({ ...options, env });
  assert.equal(report.readiness.release, true);
  assert.ok(!JSON.stringify(report).includes(secret));
  const withIdentity = collectReport({ ...options, env: { APPLE_ID: secret, APPLE_APP_SPECIFIC_PASSWORD: secret, APPLE_TEAM_ID: secret },
    run: (command, args) => command.endsWith("security") ? { ok: true, output: `1) ABC "Developer ID Application: ${secret}"\n1 valid identities found` } : options.run(command, args) });
  assert.equal(withIdentity.readiness.release, true);
  assert.ok(!JSON.stringify(withIdentity).includes(secret));
}));

test("unsupported runtime and mismatching release tag fail their readiness level", () => fixture(options => {
  const oldNode = collectReport({ ...options, nodeVersion: "22.11.0" });
  assert.equal(oldNode.readiness.dev, false);
  const oldPython = collectReport({ ...options, run: (command, args) => command === "python" ? { ok: true, output: "3.11\n" } : options.run(command, args) });
  assert.equal(oldPython.readiness.preview, false);
  const tag = collectReport({ ...options, env: { GITHUB_EVENT_NAME: "push", GITHUB_REF_TYPE: "tag", GITHUB_REF_NAME: "v0.1.0" } });
  assert.equal(tag.checks.find(check => check.id === "release-version").passed, false);
}));

test("development inspects the interpreter selected by the backend, independently of build Python", () => fixture(options => {
  const commands = [];
  const selected = "custom-development-python";
  const report = collectReport({ ...options, env: { VOCAB_PYTHON: selected }, run: (command, args) => {
    commands.push(command);
    return command === "python" ? { ok: false, output: "" } : options.run(command, args);
  } });
  assert.equal(report.readiness.dev, true);
  assert.equal(report.readiness.preview, false);
  assert.ok(commands.includes(selected));
  mkdirSync(join(options.root, ".venv/bin"), { recursive: true });
  writeFileSync(join(options.root, ".venv/bin/python"), "");
  const local = [];
  collectReport({ ...options, run: (command, args) => { local.push(command); return options.run(command, args); } });
  assert.ok(local.includes(join(options.root, ".venv/bin/python")));
}));

test("a certificate cannot enable signing while automatic discovery is disabled without an identity", () => fixture(options => {
  const env = { CSC_LINK: "synthetic-certificate", CSC_KEY_PASSWORD: "synthetic-password", CSC_IDENTITY_AUTO_DISCOVERY: "false",
    APPLE_ID: "synthetic-id", APPLE_APP_SPECIFIC_PASSWORD: "synthetic-password", APPLE_TEAM_ID: "synthetic-team" };
  assert.equal(collectReport({ ...options, env }).readiness.release, false);
  assert.equal(collectReport({ ...options, env: { ...env, CSC_NAME: "synthetic-identity" } }).readiness.release, true);
}));
