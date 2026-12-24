import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { cp, mkdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createServer } from "vite";

const repoRoot = path.resolve(import.meta.dirname, "..");

export function computeViteCacheKey(root = repoRoot) {
  const hash = createHash("sha256");
  const inputs = [
    "package-lock.json",
    "package.json",
    "vite.config.ts",
    "index.html",
    "tests/ui/fixtures/inflection-review.html",
    "tests/ui/fixtures/score-motion.html",
    "tests/ui/fixtures/sync-runtime.html",
    "tests/ui/fixtures/sync-settings.html",
    "tests/ui/fixtures/youtube-video.html",
  ];
  hash.update(`node:${process.version}\n`);
  for (const relative of inputs) {
    const filePath = path.join(root, relative);
    hash.update(`${relative}\0`);
    hash.update(existsSync(filePath) ? readFileSync(filePath) : "<missing>");
    hash.update("\0");
  }
  return hash.digest("hex").slice(0, 16);
}

export async function seedViteCacheFromWarm({
  runCacheDir,
  warmCacheDir,
}) {
  if (!warmCacheDir || !existsSync(path.join(warmCacheDir, "deps", "_metadata.json"))) {
    return false;
  }
  try {
    await mkdir(runCacheDir, { recursive: true });
    await cp(path.join(warmCacheDir, "deps"), path.join(runCacheDir, "deps"), {
      recursive: true,
      force: true,
    });
    return true;
  } catch {
    return false;
  }
}

export async function publishViteCacheToWarm({
  runCacheDir,
  warmCacheDir,
}) {
  if (!warmCacheDir) return false;
  const sourceDeps = path.join(runCacheDir, "deps");
  if (!existsSync(path.join(sourceDeps, "_metadata.json"))) return false;
  const targetDeps = path.join(warmCacheDir, "deps");
  if (existsSync(path.join(targetDeps, "_metadata.json"))) return false;

  const stagingDir = `${warmCacheDir}.tmp-${process.pid}-${Date.now()}`;
  try {
    await mkdir(path.dirname(warmCacheDir), { recursive: true });
    await mkdir(stagingDir, { recursive: true });
    await cp(sourceDeps, path.join(stagingDir, "deps"), { recursive: true });
    await rename(stagingDir, warmCacheDir);
    return true;
  } catch {
    await rm(stagingDir, { recursive: true, force: true }).catch(() => {});
    return false;
  }
}

export async function startUiQaWebServer() {
  const host = "127.0.0.1";
  const apiPort = Number(process.env.UI_QA_API_PORT ?? 5514);
  const webPort = Number(process.env.UI_QA_WEB_PORT ?? 5513);
  const cacheDir = process.env.UI_QA_VITE_CACHE_DIR
    ? path.resolve(process.env.UI_QA_VITE_CACHE_DIR)
    : path.resolve("node_modules/.vite-ui-qa");
  const warmCacheRoot = process.env.UI_QA_VITE_WARM_CACHE_DIR
    ? path.resolve(process.env.UI_QA_VITE_WARM_CACHE_DIR)
    : path.join(repoRoot, "work", "ui-qa", ".vite-warm-cache");
  const warmCacheDir = process.env.UI_QA_DISABLE_WARM_CACHE === "1"
    ? null
    : path.join(warmCacheRoot, computeViteCacheKey(repoRoot));

  const seeded = await seedViteCacheFromWarm({ runCacheDir: cacheDir, warmCacheDir });
  const manualMode = process.env.UI_QA_MANUAL_MODE === "true";
  const server = await createServer({
    cacheDir,
    server: {
      host,
      port: webPort,
      strictPort: true,
      ...(manualMode ? {} : { hmr: false, watch: null }),
      proxy: { "/api": `http://${host}:${apiPort}`, "/__qa__": `http://${host}:${apiPort}` },
    },
  });
  console.log(
    `UI QA web listening on http://${host}:${webPort}; API proxy: http://${host}:${apiPort}; `
    + `Vite cache: ${cacheDir}${seeded ? ` (seeded from ${warmCacheDir})` : ""}`,
  );
  await server.listen();
  server.printUrls();
  // Pre-transform hot app entry and route modules once so parallel workers
  // don't stampede Vite's on-demand TypeScript/JSX transform pipeline.
  await Promise.allSettled([
    server.transformRequest("/src/main.tsx"),
    server.transformRequest("/src/pages/Practice.tsx"),
    server.transformRequest("/src/pages/LearningPlan.tsx"),
    server.transformRequest("/src/pages/Items.tsx"),
    server.transformRequest("/src/pages/CourseLearning.tsx"),
    server.transformRequest("/src/pages/CoursePractice.tsx"),
    server.transformRequest("/src/pages/StatsBoard.tsx"),
    server.transformRequest("/src/pages/Settings.tsx"),
    server.transformRequest("/src/pages/VideoLearning.tsx"),
  ]);

  let closing = false;
  let warmPublishTimer;
  if (warmCacheDir && !seeded) {
    // Publish the prebundled deps once Vite finishes optimizing them, without waiting
    // only for shutdown (which can be interrupted abruptly in some runners).
    const tryPublish = async () => {
      if (closing) return;
      const published = await publishViteCacheToWarm({ runCacheDir: cacheDir, warmCacheDir });
      if (published || existsSync(path.join(warmCacheDir, "deps", "_metadata.json"))) {
        clearInterval(warmPublishTimer);
      }
    };
    warmPublishTimer = setInterval(() => { void tryPublish(); }, 500);
    warmPublishTimer.unref();
  }

  async function close() {
    if (closing) return;
    closing = true;
    clearInterval(warmPublishTimer);
    await server.close();
    if (warmCacheDir) {
      await publishViteCacheToWarm({ runCacheDir: cacheDir, warmCacheDir });
    }
    process.exit(0);
  }
  process.on("SIGTERM", close);
  process.on("SIGINT", close);
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await startUiQaWebServer();
}
