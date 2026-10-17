const apiKey = process.env.AMO_JWT_ISSUER;
const apiSecret = process.env.AMO_JWT_SECRET;

export default {
  sourceDir: "browser-extension",
  artifactsDir: "work/browser-extension-artifacts",
  ignoreFiles: ["README.md", "tests/**", "native-translation/**"],
  build: {
    overwriteDest: true,
  },
  sign: {
    channel: "unlisted",
    ...(apiKey && apiSecret ? { apiKey, apiSecret } : {}),
  },
};
