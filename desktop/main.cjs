const { app, BrowserWindow, Menu, dialog, ipcMain, protocol, shell } = require("electron");
const { join, resolve, dirname } = require("node:path");
const { existsSync, mkdirSync, watch } = require("node:fs");
const { spawnSync } = require("node:child_process");
const { Backend } = require("./backend.cjs");
const { readState, writeState, discoverLegacy, migrateConfig } = require("./local-config.cjs");

protocol.registerSchemesAsPrivileged([{ scheme: "vocab", privileges: {
  standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true,
} }]);
app.setName("词汇内化");
const appRoot = resolve(__dirname, "..");
const dataRoot = resolve(process.env.VOCAB_DESKTOP_ROOT || join(app.getPath("appData"), app.isPackaged ? "词汇内化" : "词汇内化开发版"));
mkdirSync(dataRoot, { recursive: true, mode: 0o700 });
app.setPath("userData", dataRoot);
const hasLock = app.requestSingleInstanceLock();
if (!hasLock) app.quit();

let window;
let backend;
let vite;
let trustedUrl = "vocab://app";
let sources = [];
let state = readState(dataRoot);
let operation = null;
let reloadTask = null;
let reloadPending = false;
let quitting = false;
let closing = false;
let updater;
let downloadedUpdate = false;
let update = { phase: "disabled", message: "开发版不检查正式更新" };
let restartWanted = false;
const watchers = [];

function status() {
  return {
    version: app.isPackaged ? app.getVersion() : require("../package.json").version, packaged: app.isPackaged,
    importAvailable: sources.some(source => existsSync(source.database)),
    onboarding: !state.onboardingDone && sources.some(source => existsSync(source.database)),
    configCopied: !!state.configCopied, busy: !!operation,
    update,
  };
}

function broadcast() {
  if (window && !window.isDestroyed()) window.webContents.send("desktop:changed", status());
}

function trusted(url) {
  try {
    const parsed = new URL(url);
    return app.isPackaged ? parsed.protocol === "vocab:" && parsed.host === "app" : parsed.origin === new URL(trustedUrl).origin;
  } catch { return false; }
}

function handle(channel, callback) {
  ipcMain.handle(channel, async event => {
    if (!window || event.sender !== window.webContents || event.senderFrame !== event.sender.mainFrame || !trusted(event.senderFrame.url)) throw new Error("无效的桌面请求来源");
    return callback();
  });
}

async function runOperation(command, args) {
  if (operation) throw new Error("请等待当前数据操作完成");
  if (reloadTask) throw new Error("本地服务正在更新，请稍后重试");
  operation = backend.operation(command, args);
  broadcast();
  try {
    const result = await operation;
    if (command !== "backup") {
      state.onboardingDone = true;
      writeState(dataRoot, state);
      await window.webContents.session.clearCache();
      window.webContents.reload();
    }
    return { cancelled: false, ...result };
  } finally { operation = null; broadcast(); if (reloadPending && !closing) void reloadBackend(); }
}

async function reloadBackend() {
  reloadPending = true;
  if (reloadTask || operation || closing) return;
  reloadTask = (async () => {
    do {
      reloadPending = false;
      await backend.stop();
      if (closing) return;
      await backend.start();
    } while (reloadPending && !closing);
    if (!closing) window?.webContents.reload();
  })();
  try { await reloadTask; }
  catch (error) { if (!closing) dialog.showErrorBox("本地服务重载失败", error.message); }
  finally { reloadTask = null; }
}

function registerActions() {
  handle("desktop:status", status);
  handle("desktop:skip-import", () => { state.onboardingDone = true; writeState(dataRoot, state); broadcast(); return status(); });
  // This one handler accepts only a boolean; paths always come from a native picker.
  ipcMain.handle("desktop:import", async (event, detected) => {
    if (!window || event.sender !== window.webContents || event.senderFrame !== event.sender.mainFrame || !trusted(event.senderFrame.url)) throw new Error("无效的桌面请求来源");
    let path = detected === true ? sources.find(source => existsSync(source.database))?.database : undefined;
    if (!path) {
      const selected = await dialog.showOpenDialog(window, { title: "选择现有 Web 学习数据库", properties: ["openFile"], filters: [{ name: "SQLite 学习数据库", extensions: ["sqlite", "sqlite3", "db"] }] });
      if (selected.canceled) return { cancelled: true };
      path = selected.filePaths[0];
    }
    if (state.onboardingDone) {
      const confirmed = await dialog.showMessageBox(window, { type: "question", message: "用现有 Web 数据替换桌面学习数据？", detail: "操作前会自动备份桌面当前数据。原数据库和材料保留。", buttons: ["取消", "导入"], defaultId: 0, cancelId: 0 });
      if (confirmed.response !== 1) return { cancelled: true };
    }
    const copied = migrateConfig([{ config: join(dirname(dirname(path)), ".env") }], dataRoot);
    state.configCopied = state.configCopied || copied;
    writeState(dataRoot, state);
    return runOperation("import", [path]);
  });
  handle("desktop:backup", async () => {
    const selected = await dialog.showSaveDialog(window, { title: "导出学习数据备份", defaultPath: join(app.getPath("documents"), `词汇内化-${new Date().toISOString().replace(/[:.]/g, "-")}.vocab-backup`), filters: [{ name: "学习数据备份", extensions: ["vocab-backup"] }] });
    if (selected.canceled || !selected.filePath) return { cancelled: true };
    const result = await runOperation("backup", [selected.filePath]);
    if (!process.env.VOCAB_DESKTOP_TEST) shell.showItemInFolder(selected.filePath);
    return result;
  });
  handle("desktop:restore", async () => {
    const selected = await dialog.showOpenDialog(window, { title: "选择学习数据备份", properties: ["openFile"], filters: [{ name: "学习数据备份", extensions: ["vocab-backup"] }] });
    if (selected.canceled) return { cancelled: true };
    const confirmed = await dialog.showMessageBox(window, { type: "warning", message: "恢复这份备份并替换当前学习数据？", detail: "恢复前会自动备份当前状态。AI 密钥设置保留。", buttons: ["取消", "恢复备份"], defaultId: 0, cancelId: 0 });
    if (confirmed.response !== 1) return { cancelled: true };
    return runOperation("restore", [selected.filePaths[0]]);
  });
  handle("desktop:open-data", async () => { await shell.openPath(dataRoot); });
  handle("desktop:check-updates", async () => { if (updater && !downloadedUpdate) await updater.checkForUpdates(); return status(); });
  handle("desktop:restart", () => { restartWanted = true; app.quit(); });
}

async function configureUpdater() {
  if (!app.isPackaged) return;
  const signature = spawnSync("/usr/bin/codesign", ["-dv", "--verbose=2", app.getPath("exe")], { encoding: "utf8" });
  const signed = signature.status === 0 && String(signature.stderr).includes("Authority=Developer ID Application");
  if (!signed) { update = { phase: "disabled", message: "此本机构建未配置正式签名，自动更新暂不可用" }; broadcast(); return; }
  updater = require("electron-updater").autoUpdater;
  updater.autoDownload = true;
  updater.autoInstallOnAppQuit = false; // Shutdown the database before Squirrel applies the staged update.
  updater.allowPrerelease = false;
  const set = value => { update = value; broadcast(); };
  updater.on("checking-for-update", () => set({ phase: "checking", message: "正在检查更新，需要网络" }));
  updater.on("update-not-available", () => set({ phase: "current", message: "已是最新版本" }));
  updater.on("update-available", info => set({ phase: "downloading", version: info.version, message: "发现新版本，正在自动下载" }));
  updater.on("download-progress", progress => set({ ...update, percent: Math.round(progress.percent) }));
  updater.on("update-downloaded", info => { downloadedUpdate = true; set({ phase: "ready", version: info.version, message: "更新已就绪，重启或下次启动时应用" }); });
  updater.on("error", () => set({ phase: "error", message: "暂时无法检查或下载更新，请检查网络后重试" }));
  update = { phase: "idle", message: "自动检查更新，下载后在重启或下次启动时应用" };
  const check = () => { if (!downloadedUpdate && !operation) updater.checkForUpdates().catch(() => {}); };
  setTimeout(check, 15_000).unref();
  setInterval(check, 6 * 60 * 60 * 1000).unref();
}

async function createWindow() {
  window = new BrowserWindow({ width: 1280, height: 860, minWidth: 800, minHeight: 600,
    title: "词汇内化", backgroundColor: "#f6f5f1", show: false,
    webPreferences: { preload: join(__dirname, "preload.cjs"), nodeIntegration: false,
      contextIsolation: true, sandbox: true, spellcheck: false, plugins: true },
  });
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (trusted(url) && /^\/api\/exams\/[^/]+\/(?:source|pages\/\d+)$/.test(new URL(url).pathname)) {
      const preview = new BrowserWindow({ parent: window, width: 960, height: 800, title: "学习材料", show: !process.env.VOCAB_DESKTOP_TEST,
        webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, plugins: true, session: window.webContents.session } });
      preview.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      preview.webContents.on("will-navigate", (event, target) => { if (target !== url) event.preventDefault(); });
      preview.loadURL(url);
    } else if (/^https?:\/\//.test(url) && !trusted(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  window.webContents.on("will-navigate", (event, url) => {
    if (!trusted(url)) { event.preventDefault(); if (/^https?:\/\//.test(url)) shell.openExternal(url); }
  });
  window.webContents.session.setPermissionRequestHandler((contents, permission, callback, details) => {
    callback(contents === window.webContents && trusted(details.requestingUrl) && permission === "media" && !details.mediaTypes?.includes("video"));
  });
  window.webContents.session.setPermissionCheckHandler((contents, permission, origin) => contents === window.webContents && trusted(origin) && permission === "media");
  window.once("ready-to-show", () => { if (!process.env.VOCAB_DESKTOP_TEST) window.show(); });
  await window.loadURL(trustedUrl);
}

async function start() {
  sources = await discoverLegacy(appRoot, dataRoot);
  if (!state.configMigrationChecked) {
    state.configCopied = migrateConfig(sources, dataRoot);
    state.configMigrationChecked = true;
    writeState(dataRoot, state);
  }
  backend = new Backend({ appRoot, dataRoot, resources: process.resourcesPath, packaged: app.isPackaged,
    onExit: () => { if (!quitting) { update = { ...update, serviceError: "本地学习服务意外退出，请重启应用" }; broadcast(); } },
  });
  await backend.start();
  if (app.isPackaged) {
    protocol.handle("vocab", async request => {
      const url = new URL(request.url);
      if (url.host !== "app") return new Response("Not found", { status: 404 });
      const headers = new Headers(request.headers);
      for (const name of ["host", "connection", "content-length"]) headers.delete(name);
      headers.set("X-Vocab-Desktop-Token", backend.token);
      headers.set("Origin", "vocab://app");
      try {
        const response = await fetch(backend.url + url.pathname + url.search, { method: request.method, headers,
          body: ["GET", "HEAD"].includes(request.method) ? undefined : request.body, duplex: "half" });
        const resultHeaders = new Headers(response.headers);
        resultHeaders.set("Content-Security-Policy", "default-src 'self'; script-src 'self' https://www.youtube.com https://s.ytimg.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; media-src 'self' blob: https:; connect-src 'self' https:; frame-src 'self' blob: https://www.youtube.com https://www.youtube-nocookie.com; object-src 'self' blob:; base-uri 'self'");
        return new Response(response.body, { status: response.status, headers: resultHeaders });
      } catch (error) {
        if (!operation && !closing) console.error("Desktop local request failed:", error.message);
        return Response.json({ detail: "本地学习服务暂不可用，请重启应用" }, { status: 503 });
      }
    });
  } else {
    const { createServer } = await import("vite");
    vite = await createServer({ configFile: join(appRoot, "vite.config.ts"), server: { host: "127.0.0.1", port: 0,
      proxy: { "/api": { target: backend.url, headers: { "X-Vocab-Desktop-Token": backend.token } } } } });
    await vite.listen();
    trustedUrl = `http://127.0.0.1:${vite.httpServer.address().port}`;
    let timer;
    watchers.push(watch(join(appRoot, "api"), { recursive: true }, (_event, name) => {
      if (!name?.endsWith(".py") || name.includes("tests/")) return;
      clearTimeout(timer);
      timer = setTimeout(() => void reloadBackend(), 300);
    }));
  }
  registerActions();
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: app.name, submenu: [{ role: "about" }, { type: "separator" }, { role: "hide" }, { role: "hideOthers" }, { role: "unhide" }, { type: "separator" }, { role: "quit" }] },
    { role: "editMenu" }, { role: "viewMenu" }, { role: "windowMenu" },
  ]));
  await createWindow();
  await configureUpdater();
  broadcast();
}

app.on("second-instance", () => { window?.show(); window?.focus(); });
app.on("window-all-closed", () => app.quit());
app.on("before-quit", event => {
  if (quitting) return;
  event.preventDefault();
  if (closing) return;
  closing = true;
  Promise.resolve(operation).catch(() => {}).then(async () => {
    watchers.forEach(watcher => watcher.close());
    await reloadTask?.catch(() => {});
    await vite?.close();
    await backend?.stop();
    quitting = true;
    if (updater && downloadedUpdate) updater.quitAndInstall(false, restartWanted);
    else { if (restartWanted) app.relaunch(); app.quit(); }
  });
});
process.on("SIGTERM", () => app.quit());
process.on("SIGINT", () => app.quit());
if (hasLock) app.whenReady().then(start).catch(async error => {
  if (process.env.VOCAB_DESKTOP_TEST) console.error("Desktop startup failed:", error.message);
  else dialog.showErrorBox("词汇内化无法启动", error.message);
  await backend?.stop();
  quitting = true;
  app.quit();
});
