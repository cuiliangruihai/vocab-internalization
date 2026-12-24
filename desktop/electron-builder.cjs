module.exports = {
  appId: "com.reha.vocab-internalization",
  productName: "词汇内化",
  asar: true,
  directories: { output: "release/desktop", buildResources: "desktop/native" },
  files: [
    "desktop/*.cjs", "package.json", "!desktop/electron-builder.cjs",
    // These runtimes belong to the separately built phone application.
    "!node_modules/@capacitor{,/**/*}",
    "!node_modules/@capacitor-community{,/**/*}",
    "!node_modules/pyodide{,/**/*}",
  ],
  extraResources: [
    { from: "work/desktop-build/backend/vocab-backend", to: "backend" },
    { from: "work/desktop-build/native", to: "native" },
    { from: "dist", to: "content/dist" },
    { from: "data", to: "content/data", filter: ["*.txt", "*.json", "*.md", "LICENSE*"] },
  ],
  mac: {
    icon: "work/desktop-build/native/icon.icns",
    target: [{ target: "dmg", arch: ["arm64"] }, { target: "zip", arch: ["arm64"] }],
    category: "public.app-category.education",
    minimumSystemVersion: "14.0",
    hardenedRuntime: true,
    entitlements: "desktop/native/entitlements.mac.plist",
    entitlementsInherit: "desktop/native/entitlements.mac.plist",
    extendInfo: { NSMicrophoneUsageDescription: "录制发音以完成口语练习和评分。" },
  },
  artifactName: "vocab-internalization-${version}-${arch}.${ext}",
  publish: [{ provider: "github", owner: "cuiliangruihai", repo: "vocab-internalization", releaseType: "release" }],
};
