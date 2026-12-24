import { createHash } from "node:crypto";
import { access, cp, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cache = path.join(root, "work/mobile/native");
const source = path.join(cache, "whisper.cpp-1.9.5");
const framework = path.join(cache, "whisper-ios15.xcframework");
await mkdir(cache, { recursive: true });

async function download(name, url, checksum) {
  const target = path.join(cache, name);
  const valid = bytes => createHash("sha256").update(bytes).digest("hex") === checksum;
  try { if (valid(await readFile(target))) return target; } catch { /* Download an absent cache entry. */ }
  const response = await fetch(url, { signal: AbortSignal.timeout(240_000) });
  if (!response.ok) throw new Error(`Transcription dependency download failed (${response.status})`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (!valid(bytes)) throw new Error(`Transcription dependency checksum mismatch: ${name}`);
  await writeFile(`${target}.partial`, bytes);
  await rename(`${target}.partial`, target);
  return target;
}

function run(command, args) {
  return new Promise((resolve, reject) => {
    const process = spawn(command, args, { cwd: root, stdio: "inherit" });
    process.on("error", reject);
    process.on("exit", code => code === 0 ? resolve() : reject(new Error(`${command} exited with ${code}`)));
  });
}

await download("ggml-base.en.bin", "https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-base.en.bin",
  "a03779c86df3323075f5e796cb2ce5029f00ec8869eee3fdfb897afe36c6d002");
const archive = await download("whisper-v1.9.5.tar.gz", "https://codeload.github.com/ggml-org/whisper.cpp/tar.gz/refs/tags/v1.9.5",
  "ff1a9053feb509ff9d7729703355541ae9690073a6b1c40eb692c962e0dc1720");
let ready = false;
try { ready = (await readFile(path.join(framework, "build-version.txt"), "utf8")) === "1.9.5-ios15-cpu-accelerate-v2"; } catch { /* Build missing native libraries. */ }
if (!ready) {
  await run("tar", ["-xzf", archive, "-C", cache]);
  const headers = path.join(cache, "whisper-headers");
  await mkdir(headers, { recursive: true });
  await cp(path.join(source, "include/whisper.h"), path.join(headers, "whisper.h"));
  for (const entry of await readdir(path.join(source, "ggml/include"))) {
    if (entry.endsWith(".h")) await cp(path.join(source, "ggml/include", entry), path.join(headers, entry));
  }
  await writeFile(path.join(headers, "module.modulemap"), 'module whisper { header "whisper.h" export * link "c++" link framework "Accelerate" }\n');
  const libraries = [];
  for (const sdk of ["iphoneos", "iphonesimulator"]) {
    const build = path.join(cache, `whisper-${sdk}`);
    await run("cmake", ["-S", source, "-B", build, "-DCMAKE_SYSTEM_NAME=iOS", `-DCMAKE_OSX_SYSROOT=${sdk}`,
      "-DCMAKE_OSX_ARCHITECTURES=arm64", "-DCMAKE_OSX_DEPLOYMENT_TARGET=15.0", "-DCMAKE_BUILD_TYPE=Release",
      "-DBUILD_SHARED_LIBS=OFF", "-DGGML_METAL=OFF", "-DGGML_NATIVE=OFF", "-DGGML_BLAS=ON", "-DBLA_VENDOR=Apple",
      "-DWHISPER_BUILD_TESTS=OFF", "-DWHISPER_BUILD_EXAMPLES=OFF", "-DWHISPER_BUILD_SERVER=OFF"]);
    await run("cmake", ["--build", build, "--config", "Release", "-j", "4"]);
    const merged = path.join(build, "libwhisper-combined.a");
    const inputs = [path.join(build, "src/libwhisper.a"),
      ...["libggml.a", "libggml-base.a", "libggml-cpu.a", "ggml-blas/libggml-blas.a"].map(file => path.join(build, "ggml/src", file))];
    await Promise.all(inputs.map(file => access(file)));
    await run("xcrun", ["libtool", "-static", "-o", merged, ...inputs]);
    libraries.push("-library", merged, "-headers", headers);
  }
  await rm(framework, { recursive: true, force: true });
  await run("xcodebuild", ["-create-xcframework", ...libraries, "-output", framework]);
  await writeFile(path.join(framework, "build-version.txt"), "1.9.5-ios15-cpu-accelerate-v2");
}
console.log("Prepared offline English transcription for iOS 15 and later");
