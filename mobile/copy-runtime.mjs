import { cp } from "node:fs/promises";
await cp(new URL("../work/mobile/runtime/", import.meta.url), new URL("../work/mobile/web/runtime/", import.meta.url), { recursive: true });
console.log("Copied the complete offline Python runtime into the mobile application.");
