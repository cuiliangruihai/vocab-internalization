#!/usr/bin/env node

import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sourceRoot = path.join(projectRoot, "browser-extension");
const defaultOutputDir = path.join(projectRoot, "work/browser-extension-egolite");
const excludedTopLevelEntries = new Set(["README.md", "tests", "native-translation"]);

export function buildEgoLiteExtension(outputDir = defaultOutputDir) {
  const resolvedOutput = path.resolve(outputDir);
  const relativeToSource = path.relative(sourceRoot, resolvedOutput);
  if (relativeToSource === "" || (!relativeToSource.startsWith(`..${path.sep}`) && relativeToSource !== "..")) {
    throw new Error("Ego Lite build output must be outside browser-extension/");
  }

  rmSync(resolvedOutput, { recursive: true, force: true });
  mkdirSync(path.dirname(resolvedOutput), { recursive: true });
  cpSync(sourceRoot, resolvedOutput, {
    recursive: true,
    filter(sourcePath) {
      const relative = path.relative(sourceRoot, sourcePath);
      if (!relative) return true;
      const topLevelEntry = relative.split(path.sep)[0];
      return !excludedTopLevelEntries.has(topLevelEntry);
    },
  });

  const manifestPath = path.join(resolvedOutput, "manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const backgroundScript = manifest.background?.service_worker || manifest.background?.scripts?.[0];
  if (!backgroundScript) throw new Error("The source manifest must declare a background script");
  manifest.background = { service_worker: backgroundScript };
  manifest.minimum_chrome_version = "152";
  delete manifest.browser_specific_settings;
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  return resolvedOutput;
}

function main() {
  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    process.stdout.write("Usage: npm run extension:egolite\n");
    process.stdout.write("Creates work/browser-extension-egolite/ with a Chromium Manifest V3 manifest.\n");
    return;
  }
  process.stdout.write(`${buildEgoLiteExtension()}\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
