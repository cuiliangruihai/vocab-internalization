import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  build: {
    manifest: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("/node_modules/ogl/")) return "visual-runtime";
          if (/\/node_modules\/(framer-motion|motion-dom|motion-utils)\//.test(id)) return "motion-runtime";
        }
      }
    }
  },
  server: {
    port: 5173,
    allowedHosts: ["rehamacbook-air.tail33b66f.ts.net"],
    watch: {
      ignored: ["**/work/**", "**/tests/**", "**/scripts/**"],
    },
    proxy: {
      "/api": "http://127.0.0.1:5174"
    }
  }
});
