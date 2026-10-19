export function checkDesktopNetwork(path: string, method = "GET") {
  if (!window.vocabDesktop || navigator.onLine || method.toUpperCase() === "GET") return;
  const required = path === "/agent/chat" || path === "/wordbook/enrich" || path === "/reading/import-url"
    || path === "/reading/explain" || /^\/reading\/articles\/[^/]+\/enrich$/.test(path);
  if (required) throw new Error("此功能需要网络，当前处于离线状态。本地学习仍可继续。");
}
