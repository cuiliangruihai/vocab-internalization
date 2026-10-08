import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const probePaths = [
  path.join(repoRoot, "work", "ui-qa", `.vite-watch-ignore-check-${process.pid}.tmp`),
  path.join(repoRoot, "tests", "ui", `.vite-watch-ignore-check-${process.pid}.tmp`),
  path.join(repoRoot, "scripts", `.vite-watch-ignore-check-${process.pid}.tmp`),
];
const server = await createServer({
  configFile: path.join(repoRoot, "vite.config.ts"),
  server: { host: "127.0.0.1", port: 0 },
});

try {
  await Promise.all(probePaths.map((probePath) => mkdir(path.dirname(probePath), { recursive: true })));
  await new Promise((resolve, reject) => {
    server.watcher.once("ready", resolve);
    server.watcher.once("error", reject);
  });
  if (!Object.hasOwn(server.watcher.getWatched(), repoRoot)) {
    throw new Error("Vite did not start watching the repository root.");
  }

  const changedPaths = [];
  server.watcher.on("all", (_event, changedPath) => changedPaths.push(path.resolve(changedPath)));
  await Promise.all(probePaths.map((probePath) => writeFile(probePath, "watch ignore probe\n")));
  await new Promise((resolve) => setTimeout(resolve, 750));

  const watchedPaths = changedPaths.filter((changedPath) => probePaths.includes(changedPath));
  if (watchedPaths.length) {
    throw new Error(`Vite watched developer artifacts: ${watchedPaths.map((item) => path.relative(repoRoot, item)).join(", ")}`);
  }

  console.log("Vite ignores generated work/, tests/, and scripts/ files.");
} finally {
  await Promise.all(probePaths.map((probePath) => rm(probePath, { force: true })));
  await server.close();
}
