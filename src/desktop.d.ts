type DesktopUpdate = {
  phase: "disabled" | "idle" | "checking" | "current" | "downloading" | "ready" | "error";
  message: string;
  version?: string;
  percent?: number;
  serviceError?: string;
};

type DesktopStatus = {
  version: string;
  packaged: boolean;
  importAvailable: boolean;
  onboarding: boolean;
  configCopied: boolean;
  busy: boolean;
  update: DesktopUpdate;
};

type DesktopOperationResult = { cancelled: boolean; path?: string; recoveryPath?: string | null };

interface Window {
  vocabDesktop?: {
    status(): Promise<DesktopStatus>;
    skipImport(): Promise<DesktopStatus>;
    importData(detected?: boolean): Promise<DesktopOperationResult>;
    exportBackup(): Promise<DesktopOperationResult>;
    restoreBackup(): Promise<DesktopOperationResult>;
    checkUpdates(): Promise<DesktopStatus>;
    restart(): Promise<void>;
    openDataFolder(): Promise<void>;
    subscribe(listener: (status: DesktopStatus) => void): () => void;
  };
}
