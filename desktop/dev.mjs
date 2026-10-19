import { spawn } from "node:child_process";
import { watch } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { once } from "node:events";

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL("..", import.meta.url));
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
let child;
let restarting = false;
let stopping = false;
function launch() { child = spawn(require("electron"), ["desktop/main.cjs"], { cwd: root, env, stdio: "inherit" }); child.on("exit", () => { if (!restarting && !stopping) process.exit(); }); }
async function restart() {
  if (restarting || stopping) return;
  restarting = true;
  const exited = once(child, "exit");
  child.kill("SIGTERM");
  await exited;
  launch();
  restarting = false;
}
let timer;
const watcher = watch(fileURLToPath(new URL(".", import.meta.url)), (_event, name) => {
  if (!name?.endsWith(".cjs")) return;
  clearTimeout(timer);
  timer = setTimeout(restart, 250);
});
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => { stopping = true; watcher.close(); child?.kill(signal); });
launch();
