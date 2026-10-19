const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { pathToFileURL } = require("node:url");

const extensionRoot = path.join(__dirname, "..");
const manifest = JSON.parse(fs.readFileSync(path.join(extensionRoot, "manifest.json"), "utf8"));

test("source manifest supports Firefox event pages", () => {
  assert.equal(manifest.manifest_version, 3);
  assert.deepEqual(manifest.background.scripts, ["background.js"]);
  assert.equal(manifest.background.service_worker, undefined);
  assert.ok(fs.existsSync(path.join(extensionRoot, manifest.background.scripts[0])));
  assert.ok(manifest.browser_specific_settings.gecko);
});

test("manifest popup and content scripts point to packaged files", () => {
  assert.equal(manifest.action.default_popup, "popup.html");
  assert.ok(fs.existsSync(path.join(extensionRoot, manifest.action.default_popup)));
  for (const contentScript of manifest.content_scripts) {
    for (const script of contentScript.js) {
      assert.ok(fs.existsSync(path.join(extensionRoot, script)), `${script} must exist`);
    }
  }
});

test("Ego Lite build writes a Chromium-only manifest and runtime files", async () => {
  const { buildEgoLiteExtension } = await import(pathToFileURL(
    path.join(__dirname, "../../scripts/build-browser-extension.mjs"),
  ).href);
  const outputDir = fs.mkdtempSync(path.join(os.tmpdir(), "learn-english-egolite-"));
  try {
    buildEgoLiteExtension(outputDir);
    const egoliteManifest = JSON.parse(fs.readFileSync(path.join(outputDir, "manifest.json"), "utf8"));
    assert.deepEqual(egoliteManifest.background, { service_worker: "background.js" });
    assert.equal(egoliteManifest.minimum_chrome_version, "152");
    assert.equal(egoliteManifest.browser_specific_settings, undefined);
    for (const file of ["background.js", "content.js", "popup.html", "popup.js", "popup.css"]) {
      assert.ok(fs.existsSync(path.join(outputDir, file)), `${file} must be included`);
    }
    assert.equal(fs.existsSync(path.join(outputDir, "tests")), false);
  } finally {
    fs.rmSync(outputDir, { recursive: true, force: true });
  }
});
