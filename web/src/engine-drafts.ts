export type PendingEngineAction = {
  opId: string;
  action: string;
  submittedEdit?: string;
  newSession?: boolean;
  cwd?: string;
};
type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function engineDraftKey(scope: string, instance: string, session: string) {
  return "bridge.engine." + JSON.stringify([scope, instance, session]);
}

export function readPending(storage: DraftStorage, key: string): PendingEngineAction | undefined {
  const raw = storage.getItem(key);
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw);
    if (typeof parsed?.opId === "string") return parsed;
  } catch { /* Earlier candidates stored a plain operation ID. */ }
  return { opId: raw, action: "" };
}

export function clearPending(storage: DraftStorage, key: string, opId: string) {
  if (readPending(storage, key)?.opId !== opId) return false;
  storage.removeItem(key);
  return true;
}

// A reply owns the edit that was submitted, never text typed while it was in flight.
export function settleEngineDraft(storage: DraftStorage, key: string, submittedEdit: string, destination = key) {
  const edit = storage.getItem(key + ".edit") || "";
  if (edit !== submittedEdit) {
    if (destination === key || storage.getItem(destination)) return;
    const followup = storage.getItem(key);
    if (followup) {
      storage.setItem(destination, followup);
      storage.setItem(destination + ".edit", edit);
    }
  }
  storage.removeItem(key);
  storage.removeItem(key + ".edit");
}
