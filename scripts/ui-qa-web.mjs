import { createServer } from "vite";
import path from "node:path";

const host = "127.0.0.1";
const apiPort = Number(process.env.UI_QA_API_PORT ?? 5514);
const webPort = Number(process.env.UI_QA_WEB_PORT ?? 5513);
const cacheDir = process.env.UI_QA_VITE_CACHE_DIR
  ? path.resolve(process.env.UI_QA_VITE_CACHE_DIR)
  : path.resolve("node_modules/.vite-ui-qa");
const server = await createServer({
  cacheDir,
  server: {
    host,
    port: webPort,
    strictPort: true,
    proxy: { "/api": `http://${host}:${apiPort}`, "/__qa__": `http://${host}:${apiPort}` },
  },
});
console.log(`UI QA web listening on http://${host}:${webPort}; API proxy: http://${host}:${apiPort}; Vite cache: ${cacheDir}`);
await server.listen();
server.printUrls();
let closing = false;
async function close() {
  if (closing) return;
  closing = true;
  await server.close();
  process.exit(0);
}
process.on("SIGTERM", close);
process.on("SIGINT", close);
