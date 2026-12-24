import { notifyDataMutation, subscribeDataMutation } from "../../../src/lib/dataEvents";
import { getSyncSession, saveSyncSession, subscribeSyncSession, syncRequest } from "../../../src/lib/syncSession";
import { startSyncRuntime, subscribeSyncRuntime } from "../../../src/lib/syncRuntime";

saveSyncSession({ access_token: "qa-access", refresh_token: "qa-refresh", user: { id: "qa-sync", email: "qa@example.invalid" } });
subscribeSyncRuntime(state => { document.getElementById("phase")!.textContent = state.phase; });
let changes = 0;
subscribeDataMutation(() => { document.getElementById("changes")!.textContent = String(++changes); });
document.getElementById("mutate")!.onclick = () => notifyDataMutation();
const showSession = () => { document.getElementById("session")!.textContent = getSyncSession()?.user.id ?? "signed-out"; };
subscribeSyncSession(showSession);
showSession();
document.getElementById("request")!.onclick = async () => {
  try { await syncRequest("/preview"); document.getElementById("result")!.textContent = "success"; }
  catch { document.getElementById("result")!.textContent = "error"; }
};
document.getElementById("parallel")!.onclick = async () => {
  try { await Promise.all([syncRequest("/preview"), syncRequest("/preview")]); document.getElementById("result")!.textContent = "success"; }
  catch { document.getElementById("result")!.textContent = "error"; }
};
if (!new URLSearchParams(location.search).has("sessionOnly")) startSyncRuntime();
