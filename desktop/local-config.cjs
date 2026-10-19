const { existsSync, readFileSync, writeFileSync, mkdirSync, renameSync } = require("node:fs");
const { join, dirname, resolve, relative, isAbsolute } = require("node:path");
const { homedir } = require("node:os");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");

function inside(path, root) {
  const rel = relative(resolve(root), resolve(path));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function readState(root) {
  try { return JSON.parse(readFileSync(join(root, "desktop-state.json"), "utf8")); }
  catch { return {}; }
}

function writeState(root, state) {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const temporary = join(root, "desktop-state.json.tmp");
  writeFileSync(temporary, JSON.stringify(state, null, 2), { mode: 0o600 });
  renameSync(temporary, join(root, "desktop-state.json"));
}

async function discoverLegacy(appRoot, dataRoot) {
  const home = homedir();
  const candidates = (process.env.VOCAB_DISABLE_DISCOVERY ? [process.env.VOCAB_LEGACY_PROJECT_DIR] : [process.env.VOCAB_LEGACY_PROJECT_DIR, appRoot, process.cwd(),
    join(home, "code/projects/learn-english"), join(home, "code/projects/vocab-internalization"),
    join(home, "Documents/learn-english")]).filter(Boolean);
  if (process.platform === "darwin" && !process.env.VOCAB_DISABLE_DISCOVERY) {
    try {
      const { stdout } = await promisify(execFile)("/usr/bin/mdfind", ["-name", "vocab_mvp.sqlite"], { timeout: 3000, maxBuffer: 128 * 1024 });
      for (const path of stdout.trim().split("\n")) {
        const project = dirname(dirname(path));
        if (dirname(path).endsWith("/work") && existsSync(join(project, "api/main.py"))
          && !/\/(?:ui-qa|desktop-qa|desktop-build|task-snapshots|frozen-runs|Caches|node_modules)\//.test(path)) candidates.push(project);
      }
    } catch { /* File selection remains available when Spotlight is disabled. */ }
  }
  return [...new Set(candidates.map(path => resolve(path)))].filter(path => !inside(path, dataRoot))
    .map(project => ({ project, database: join(project, "work", "vocab_mvp.sqlite"), config: join(project, ".env") }))
    .filter(source => existsSync(source.database) || existsSync(source.config));
}

function parseEnv(text) {
  const values = new Map();
  for (const line of text.split(/\r?\n/)) {
    const match = line.trim().match(/^([A-Z][A-Z0-9_]*)\s*=\s*(.*)$/);
    if (match) values.set(match[1], match[2].replace(/^["']|["']$/g, ""));
  }
  return values;
}

function migrateConfig(sources, dataRoot) {
  const destination = join(dataRoot, ".env");
  const current = existsSync(destination) ? parseEnv(readFileSync(destination, "utf8")) : new Map();
  let copied = false;
  const allowed = /^(?:SENSENOVA_(?:API_KEY|API_KEYS|API_URL|MODEL|AGENT_ENABLED)|MIMO_(?:API_KEY|API_BASE_URL|ASR_ENABLED|ASR_MODEL|ASR_LANGUAGE))$/;
  for (const source of sources) {
    if (!existsSync(source.config)) continue;
    const values = parseEnv(readFileSync(source.config, "utf8"));
    for (const [key, value] of values) {
      if (allowed.test(key) && value && !current.has(key)) { current.set(key, value); copied = true; }
    }
  }
  if (copied) {
    mkdirSync(dataRoot, { recursive: true, mode: 0o700 });
    writeFileSync(destination, [...current].map(([key, value]) => `${key}=${value}`).join("\n") + "\n", { mode: 0o600 });
    require("node:fs").chmodSync(destination, 0o600);
  }
  return copied;
}

module.exports = { inside, readState, writeState, discoverLegacy, migrateConfig, parseEnv };
