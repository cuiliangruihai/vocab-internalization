import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../sync.mjs", import.meta.url));

for (const [platform, args, prepareIOS] of [
  ["darwin", ["android", "--deployment"], false],
  ["linux", ["android"], false],
  ["win32", ["android"], false],
  ["darwin", ["ios"], true],
  ["darwin", [], true],
  ["linux", [], false],
]) {
  test(`${platform} sync ${args.join(" ") || "all"} prepares only supported native dependencies`, () => {
    const temporary = mkdtempSync(path.join(tmpdir(), "mobile-sync-test-"));
    try {
      const preload = path.join(temporary, "preload.cjs");
      writeFileSync(preload, `
        require("node:child_process").execFileSync = (command, args) => {
          process.stdout.write(JSON.stringify({ command, args }) + "\\n");
        };
        require("node:module").syncBuiltinESMExports();
        Object.defineProperty(process, "platform", { value: ${JSON.stringify(platform)} });
      `);
      const result = spawnSync(process.execPath, ["--require", preload, script, ...args], { encoding: "utf8" });
      assert.equal(result.status, 0, result.stderr);
      const calls = result.stdout.trim().split("\n").map(line => JSON.parse(line));
      assert.equal(calls.length, prepareIOS ? 2 : 1);
      assert.equal(calls.some(call => call.args[0].endsWith("prepare-transcription.mjs")), prepareIOS);
      assert.deepEqual(calls.at(-1).args.slice(1), ["sync", ...args]);
      assert.ok(calls.every(call => call.command === process.execPath));
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
  });
}
