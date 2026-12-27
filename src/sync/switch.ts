/**
 * Whether the notebook is also kept on a storage of the person's own.
 *
 * Everything else about it (`sync.ts`, and localkeep behind it) is loaded once it is set up, or when
 * its screen is opened. While it is off, the app starts and works as if none of it existed.
 */
import { signal } from "@preact/signals";
import { syncSwitch } from "localkeep/switch";

export const sync = syncSwitch("spots", () => import("./sync"));

/** What the menu says of it; undefined while it is off, or not loaded yet. */
export interface SyncStatus {
  storage: string;
  state: "syncing" | "question" | "error" | "synced";
  last?: Date;
}
export const syncStatus = signal<SyncStatus | undefined>(undefined);
/** `syncStatus` tells: set up and still undefined, it is a setup that did not end. */
export const syncLoaded = signal(false);
