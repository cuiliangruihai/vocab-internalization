import { execFileSync } from "node:child_process";

const minimumMajor = 22;
const minimumMinor = 12;
const minimumNpmMajor = 7;
const currentVersion = process.versions.node;
const match = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(currentVersion);
const meetsMinimum =
  match &&
  (Number(match[1]) > minimumMajor ||
    (Number(match[1]) === minimumMajor && Number(match[2]) >= minimumMinor));

if (!match) {
  console.error(`Unable to determine the current Node.js version: ${currentVersion}`);
  process.exitCode = 1;
} else if (!meetsMinimum) {
  console.error(
    `This project requires Node.js ${minimumMajor}.${minimumMinor}.0 or newer for web verification; found ${currentVersion}. ` +
      `Switch to the version in .nvmrc (for example, run "nvm use") and retry.`,
  );
  process.exitCode = 1;
} else {
  console.log(`Node.js ${currentVersion} meets the minimum version ${minimumMajor}.${minimumMinor}.0.`);
}

let npmVersion = /(?:^|\s)npm\/(\d+\.\d+\.\d+)(?:[-+][^\s]+)?(?:\s|$)/.exec(
  process.env.npm_config_user_agent ?? "",
)?.[1];
if (!npmVersion) {
  try {
    npmVersion = execFileSync("npm", ["--version"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 5_000,
    }).trim();
  } catch {
    // The lifecycle environment normally provides npm_config_user_agent. The
    // fallback keeps direct invocations useful without hiding a missing npm.
  }
}

const npmMatch = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(npmVersion ?? "");
if (!npmMatch) {
  console.error("Unable to determine the npm version. Run this check from an npm script and retry.");
  process.exitCode = 1;
} else if (Number(npmMatch[1]) < minimumNpmMajor) {
  console.error(
    `This project uses package-lock.json lockfileVersion 3 and requires npm ${minimumNpmMajor}.0.0 or newer; found ${npmVersion}. ` +
      `Use the npm version bundled with the Node.js release in .nvmrc and retry.`,
  );
  process.exitCode = 1;
} else {
  console.log(`npm ${npmVersion} supports package-lock.json lockfileVersion 3.`);
}
