import { createRoot } from "react-dom/client";
import { SyncSettingsCard } from "../../../src/components/SyncSettingsCard";
import { saveSyncSession } from "../../../src/lib/syncSession";

saveSyncSession({ access_token: "qa-access", refresh_token: "qa-refresh", user: { id: "qa-sync", email: "qa@example.invalid" } });
createRoot(document.getElementById("sync-settings-fixture")!).render(<SyncSettingsCard />);
