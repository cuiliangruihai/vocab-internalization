import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    allowedHosts: ["rehamacbook-air.tail33b66f.ts.net"],
    proxy: {
      "/api": "http://127.0.0.1:5174"
    }
  }
});
