import { createServer } from "vite";

const server = await createServer({
  cacheDir: "node_modules/.vite-ui-qa",
  server: {
    host: "127.0.0.1",
    port: 5513,
    strictPort: true,
    proxy: { "/api": "http://127.0.0.1:5514", "/__qa__": "http://127.0.0.1:5514" },
  },
});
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
