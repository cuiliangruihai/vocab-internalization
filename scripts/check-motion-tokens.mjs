import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const srcRoot = path.join(repoRoot, "src");
const tokenFile = path.join(srcRoot, "motion", "tokens.ts");
const tailwindFile = path.join(repoRoot, "tailwind.config.js");
const errors = [];

function walk(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.join(directory, entry.name);
    return entry.isDirectory() ? walk(entryPath) : [entryPath];
  });
}

const sourceFiles = walk(srcRoot);
const cssFiles = sourceFiles.filter((file) => file.endsWith(".css"));
const typedFiles = sourceFiles.filter((file) => file.endsWith(".ts") || file.endsWith(".tsx"));
const tokenSource = readFileSync(tokenFile, "utf8");
const definedVariables = new Set(
  [...tokenSource.matchAll(/"(--studio-(?:motion|ease)-[\w-]+)"\s*:/g)].map((match) => match[1]),
);
const cssAndConfig = [...cssFiles, tailwindFile].map((file) => readFileSync(file, "utf8")).join("\n");
const usedVariables = new Set(
  [...cssAndConfig.matchAll(/var\((--studio-(?:motion|ease)-[\w-]+)/g)].map((match) => match[1]),
);

for (const variable of usedVariables) {
  if (!definedVariables.has(variable)) errors.push(`Undefined motion variable: ${variable}`);
}
for (const variable of definedVariables) {
  if (!usedVariables.has(variable)) errors.push(`Unused motion CSS variable: ${variable}`);
}

for (const file of cssFiles) {
  const source = readFileSync(file, "utf8");
  for (const match of source.matchAll(/\b(transition(?:-[\w]+)?|animation(?:-[\w]+)?)\s*:\s*([^;]+);/gs)) {
    const [, property, value] = match;
    const line = source.slice(0, match.index).split(/\r?\n/).length;
    const isReducedMotionOverride = file === path.join(srcRoot, "motion", "motion.css")
      && property === "transition-duration"
      && value.trim() === ".01ms !important";
    if (!isReducedMotionOverride && /(?:\d+(?:\.\d+)?|\.\d+)\s*(?:ms|s)\b/.test(value)) {
      errors.push(`${path.relative(repoRoot, file)}:${line}: use a motion token for ${property}`);
    }
  }
}

for (const file of typedFiles) {
  const source = readFileSync(file, "utf8");
  const utilityPattern = /(?:^|[\s"'`])((?:transition(?:-[\w-]+|\[[^\]]+\])?|duration-(?:[\w-]+|\[[^\]]+\])))(?=$|[\s"'`])/gm;
  for (const match of source.matchAll(utilityPattern)) {
    const line = source.slice(0, match.index).split(/\r?\n/).length;
    errors.push(`${path.relative(repoRoot, file)}:${line}: replace ${match[1]} with a motion class`);
  }
  if (/\btransition\s*:\s*\{[^}]*?\bduration\s*:\s*\d+(?:\.\d+)?\b/s.test(source)
    || /\b(?:transitionDuration|animationDuration)\s*:\s*["'`]\d+(?:\.\d+)?(?:ms|s)["'`]/.test(source)) {
    errors.push(`${path.relative(repoRoot, file)}: use motionTokens for Motion transition durations`);
  }
}

if (errors.length) {
  console.error(errors.join("\n"));
  process.exitCode = 1;
} else {
  console.log("Motion token audit passed.");
}
