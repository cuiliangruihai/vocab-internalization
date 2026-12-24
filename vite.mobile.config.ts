import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";
import path from "node:path";

export default defineConfig(({ mode }) => {
  const cloud = loadEnv(mode, process.cwd(), "SUPABASE_");
  const key = process.env.MOBILE_SUPABASE_PUBLISHABLE_KEY ?? cloud.SUPABASE_PUBLISHABLE_KEY ?? "";
  if (key && !/^sb_publishable_[A-Za-z0-9_-]+$/.test(key)) throw new Error("手机端只允许携带 Supabase publishable 公开密钥");
  return {
  root: "mobile",
  plugins: [react()],
  // The mobile package boundary stops Vite's automatic PostCSS config search.
  // Compile the shared application's Tailwind utilities with the root config.
  css: { postcss: path.resolve(".") },
  publicDir: "../public",
  resolve: {
    alias: {
      // Native clients carry their application shell; they never register a PWA worker.
      "virtual:pwa-register": path.resolve("mobile/pwa-register.ts"),
    },
  },
  define: {
    "import.meta.env.VITE_SUPABASE_URL": JSON.stringify(process.env.MOBILE_SUPABASE_URL ?? cloud.SUPABASE_URL ?? ""),
    "import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY": JSON.stringify(key),
  },
  build: { outDir: "../work/mobile/web", emptyOutDir: true, target: "es2022" },
  server: { host: "127.0.0.1", fs: { allow: [path.resolve(".")] } },
  };
});
