const test = require("node:test");
const assert = require("node:assert/strict");
const { mkdtempSync, mkdirSync, writeFileSync, readFileSync, statSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { migrateConfig } = require("../local-config.cjs");

test("copies the configured key pool without requiring a learning database or overwriting desktop settings", () => {
  const root = mkdtempSync(join(tmpdir(), "vocab-config-"));
  try {
    const legacy = join(root, "legacy.env");
    const target = join(root, "desktop");
    mkdirSync(target);
    writeFileSync(legacy, "SENSENOVA_API_KEYS=test-one,test-two\nSENSENOVA_MODEL=existing-model\nUNRELATED_SECRET=excluded\n");
    writeFileSync(join(target, ".env"), "SENSENOVA_MODEL=desktop-model\n");
    assert.equal(migrateConfig([{ config: legacy }], target), true);
    const values = readFileSync(join(target, ".env"), "utf8");
    assert.ok(values.includes("SENSENOVA_API_KEYS=test-one,test-two"));
    assert.ok(values.includes("SENSENOVA_MODEL=desktop-model"));
    assert.ok(!values.includes("UNRELATED_SECRET"));
    assert.equal(statSync(join(target, ".env")).mode & 0o777, 0o600);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
