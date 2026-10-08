import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import postcss from "postcss";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const owner = "src/components/editorial/editorial-assets.css";
const errors = [];
function files(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const target = path.join(directory, entry.name);
    return entry.isDirectory() ? files(target) : [target];
  });
}
for (const file of files(path.join(root, "src")).filter(file => file.endsWith(".css"))) {
  if (path.relative(root, file) === owner) continue;
  const sheet = postcss.parse(readFileSync(file, "utf8"), { from: file });
  // Scoped adaptations and responsive layout remain allowed. Shared base rules have one owner.
  for (const node of sheet.nodes) {
    if (node.type !== "rule") continue;
    if (node.selector.split(",").some(selector => /^\.ed-(?:fold|ruler|twin|axis|stamp|mastery|letter|vector)(?:[\w-]*)(?=[\s.:[#>+~]|$)/.test(selector.trim()))) {
      errors.push(`${path.relative(root, file)}:${node.source.start.line}: shared asset base rules belong in ${owner}`);
    }
  }
}
if (errors.length) { console.error(errors.join("\n")); process.exitCode = 1; }
else console.log("Shared UI asset ownership passed.");
