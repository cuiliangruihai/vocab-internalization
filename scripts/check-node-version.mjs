const minimumMajor = 22;
const minimumMinor = 12;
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
