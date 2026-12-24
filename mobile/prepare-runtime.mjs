import { createHash } from "node:crypto";
import { cp, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { zipSync } from "fflate";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const output = path.join(root, "work/mobile/runtime");
const pyodideRoot = path.join(root, "node_modules/pyodide");
const lock = JSON.parse(await readFile(path.join(pyodideRoot, "pyodide-lock.json"), "utf8"));
const version = JSON.parse(await readFile(path.join(pyodideRoot, "package.json"), "utf8")).version;
await mkdir(output, { recursive: true });

async function download(url, file, sha256) {
  const target = path.join(output, file);
  const valid = (bytes) => createHash("sha256").update(bytes).digest("hex") === sha256;
  try { if (valid(await readFile(target))) return; } catch { /* Fetch missing files. */ }
  const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error(`Runtime download failed: ${file} (${response.status})`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (!valid(bytes)) throw new Error(`Runtime checksum mismatch: ${file}`);
  await writeFile(target, bytes);
}

const packages = new Map();
function include(name) {
  name = name.toLowerCase().replaceAll("_", "-");
  if (packages.has(name)) return;
  const item = lock.packages[name];
  if (!item) throw new Error(`Pyodide package missing: ${name}`);
  packages.set(name, item);
  item.depends.forEach(include);
}
["pydantic", "httpx", "httpcore", "anyio", "idna", "tzdata", "requests"].forEach(include);
for (const file of ["pyodide.mjs", "pyodide.asm.mjs", "pyodide.asm.wasm", "python_stdlib.zip", "pyodide-lock.json"]) {
  await cp(path.join(pyodideRoot, file), path.join(output, file));
}
for (const directory of ["cmaps", "standard_fonts", "wasm", "iccs"]) {
  await cp(path.join(root, "node_modules/pdfjs-dist", directory), path.join(output, "pdfjs", directory), { recursive: true });
}
await Promise.all([...packages.values()].map(item => download(
  `https://cdn.jsdelivr.net/pyodide/v${version}/full/${item.file_name}`, item.file_name, item.sha256,
)));
const wheels = JSON.parse(await readFile(path.join(root, "mobile/runtime/wheels.json"), "utf8"));
await Promise.all(wheels.map(item => download(item.url, item.file, item.sha256)));

// Explicit source allowlist: never package work/, .env, user media or local databases.
const files = {};
async function collect(relative, accept) {
  for (const entry of await readdir(path.join(root, relative), { withFileTypes: true })) {
    const name = `${relative}/${entry.name}`;
    if (entry.isDirectory() && !entry.name.startsWith(".") && entry.name !== "__pycache__" && entry.name !== "tests") {
      await collect(name, accept);
    } else if (entry.isFile() && accept(name)) files[name] = new Uint8Array(await readFile(path.join(root, name)));
  }
}
await collect("api", name => name.endsWith(".py"));
for (const name of ["tools/pdf_to_markdown.py", "tools/__init__.py"]) {
  try { files[name] = new Uint8Array(await readFile(path.join(root, name))); } catch { /* Namespace package. */ }
}
for (const name of await readdir(path.join(root, "data"))) {
  if (/\.(json|txt)$/.test(name)) files[`data/${name}`] = new Uint8Array(await readFile(path.join(root, "data", name)));
}
await writeFile(path.join(output, "application.zip"), zipSync(files, { level: 6 }));
await cp(path.join(root, "mobile/runtime/bootstrap.py"), path.join(output, "bootstrap.py"));
await writeFile(path.join(output, "packages.json"), JSON.stringify({
  packages: [...packages.keys()], wheels: wheels.map(item => item.file),
}, null, 2));
console.log(`Bundled Python ${version}, ${packages.size + wheels.length} packages and ${Object.keys(files).length} application files: ${output}`);
