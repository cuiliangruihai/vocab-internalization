import fs from "node:fs/promises";
import path from "node:path";
import { gzipSync } from "node:zlib";

const directory = path.resolve(process.argv[2] || "dist");
const reportDirectory = path.resolve(process.env.LEARN_ENGLISH_PERFORMANCE_OUTPUT_DIR || "work/performance");
const manifest = JSON.parse(await fs.readFile(path.join(directory, ".vite/manifest.json"), "utf8"));
const visited = new Set();
function visit(key) {
  if (visited.has(key)) return;
  visited.add(key);
  for (const dependency of manifest[key].imports || []) visit(dependency);
}
for (const [key, value] of Object.entries(manifest)) if (value.isEntry) visit(key);
const js = new Set([...visited].map(key => manifest[key].file));
const css = new Set([...visited].flatMap(key => manifest[key].css || []));
async function measure(files) {
  let bytes = 0, gzipBytes = 0;
  for (const file of files) {
    const content = await fs.readFile(path.join(directory, file));
    bytes += content.length;
    gzipBytes += gzipSync(content).length;
  }
  return { bytes, gzipBytes, files: [...files] };
}
const report = { initialJs: await measure(js), initialCss: await measure(css) };
await fs.mkdir(reportDirectory, { recursive: true });
await fs.writeFile(path.join(reportDirectory, "bundle.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
if (report.initialJs.gzipBytes > 140 * 1024 || report.initialCss.gzipBytes > 45 * 1024) {
  throw new Error("Initial bundle exceeded the 140 KiB JS / 45 KiB CSS gzip budget");
}
if ([...js].some(file => file.includes("visual-runtime"))) throw new Error("The homepage must not preload the 3D runtime");
