const { contextBridge, ipcRenderer } = require("electron");

// Arguments are fixed operations. File paths and native APIs stay in main.
contextBridge.exposeInMainWorld("vocabDesktop", {
  status: () => ipcRenderer.invoke("desktop:status"),
  skipImport: () => ipcRenderer.invoke("desktop:skip-import"),
  importData: detected => ipcRenderer.invoke("desktop:import", detected === true),
  exportBackup: () => ipcRenderer.invoke("desktop:backup"),
  restoreBackup: () => ipcRenderer.invoke("desktop:restore"),
  checkUpdates: () => ipcRenderer.invoke("desktop:check-updates"),
  restart: () => ipcRenderer.invoke("desktop:restart"),
  openDataFolder: () => ipcRenderer.invoke("desktop:open-data"),
  subscribe: listener => {
    const handler = (_event, value) => listener(value);
    ipcRenderer.on("desktop:changed", handler);
    return () => ipcRenderer.removeListener("desktop:changed", handler);
  },
});
