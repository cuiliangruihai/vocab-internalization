import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const options = { cwd: root, stdio: "inherit" };

if (process.platform === "darwin" && !args.includes("android")) {
  execFileSync(process.execPath, [path.join(root, "mobile/prepare-transcription.mjs")], options);
}

execFileSync(process.execPath, [path.join(root, "node_modules/@capacitor/cli/bin/capacitor"), "sync", ...args], options);
