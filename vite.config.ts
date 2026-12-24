import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";
import { PWA_PRACTICE_AUDIO_URL_PATTERN } from "./src/lib/pwaAudioRoutes";

const pwaQaApiTarget = process.env.UI_QA_API_TARGET;

export default defineConfig({
  // QA snapshots and generated native bundles live below the repository root.
  // They are not application entry points and must not be crawled for deps.
  optimizeDeps: { entries: ["index.html", "tests/ui/fixtures/*.html"] },
  plugins: [
    react(),
    VitePWA({
      registerType: "autoUpdate",
      includeAssets: ["pwa/icon-192.png", "pwa/icon-512.png"],
      manifest: {
        id: "/",
        name: "词汇内化 · 英语学习工作台",
        short_name: "词汇内化",
        description: "把单词放进真实语境，用阅读、听力、拼写、口语和使用五个维度完成内化。",
        lang: "zh-CN",
        start_url: "/",
        scope: "/",
        display: "standalone",
        display_override: ["standalone", "minimal-ui"],
        orientation: "portrait-primary",
        background_color: "#fffdf8",
        theme_color: "#ffffff",
        icons: [
          { src: "/pwa/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any maskable" },
          { src: "/pwa/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any maskable" },
        ],
      },
      workbox: {
        cleanupOutdatedCaches: true,
        clientsClaim: true,
        skipWaiting: true,
        navigateFallback: "/index.html",
        navigateFallbackDenylist: [/^\/api\//],
        globPatterns: ["**/*.{js,css,html,svg,png,ico,woff2}"],
        maximumFileSizeToCacheInBytes: 8 * 1024 * 1024,
        runtimeCaching: [
          {
            urlPattern: ({ request, url }) => request.method === "GET" && url.origin === self.location.origin
              && url.pathname === "/api/settings",
            handler: "NetworkFirst",
            options: {
              cacheName: "pwa-settings-v1",
              networkTimeoutSeconds: 3,
              cacheableResponse: { statuses: [200] },
              expiration: { maxEntries: 1, maxAgeSeconds: 7 * 24 * 60 * 60 },
            },
          },
          {
            urlPattern: ({ request, url }) => request.method === "GET" && url.origin === self.location.origin
              && url.pathname === "/api/pronunciation",
            handler: "NetworkFirst",
            options: {
              cacheName: "pwa-pronunciation-v1",
              networkTimeoutSeconds: 5,
              cacheableResponse: { statuses: [200] },
              expiration: { maxEntries: 50, maxAgeSeconds: 7 * 24 * 60 * 60 },
            },
          },
          {
            urlPattern: ({ request, url }) => request.method === "GET" && url.origin === self.location.origin
              && url.pathname === "/api/practice/today",
            handler: "NetworkFirst",
            options: {
              cacheName: "pwa-today-plan-v1",
              networkTimeoutSeconds: 3,
              cacheableResponse: { statuses: [200] },
              expiration: { maxEntries: 12, maxAgeSeconds: 24 * 60 * 60 },
            },
          },
          {
            urlPattern: PWA_PRACTICE_AUDIO_URL_PATTERN,
            handler: "NetworkFirst",
            options: {
              cacheName: "pwa-practice-audio-v1",
              networkTimeoutSeconds: 3,
              cacheableResponse: { statuses: [200] },
              expiration: { maxEntries: 20, maxAgeSeconds: 7 * 24 * 60 * 60 },
            },
          },
        ],
      },
    }),
  ],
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
  },
  ...(process.env.UI_QA_PWA_MODE === "true" && pwaQaApiTarget
    ? {
        preview: {
          host: "127.0.0.1",
          port: Number(process.env.UI_QA_WEB_PORT ?? 5513),
          strictPort: true,
          proxy: { "/api": pwaQaApiTarget, "/__qa__": pwaQaApiTarget },
        },
      }
    : {}),
});
