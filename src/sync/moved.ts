/**
 * What this device remembers of its move from the former sync, whose file on GitHub was readable, to
 * a storage of the person's own.
 */
import { signal } from "@preact/signals";
import { sync } from "./switch";

const KEY = "spots:moved";

export interface Moved {
  /** When this version took over from the former sync, with no storage of its own yet. */
  at?: number;
  /** The former file, which stays where it is; left out once the notice was dismissed. */
  file?: FormerFile;
  /** When everything was erased here: those deletions are this device's alone. */
  erasedAt?: number;
}

export interface FormerFile {
  kind: "gist" | "repo";
  name: string;
  url: string;
  /** Anyone can read it. */
  isPublic?: boolean;
}

function read(): Moved {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "null");
    return raw && typeof raw === "object" ? (raw as Moved) : {};
  } catch {
    return {};
  }
}

export const moved = signal<Moved>(read());

if (typeof window !== "undefined") {
  window.addEventListener("storage", (e) => {
    if (e.key === KEY || e.key === null) moved.value = read();
  });
}

function write(next: Moved): void {
  localStorage.setItem(KEY, JSON.stringify(next));
  moved.value = next;
}

/** From now on, nothing goes to the former sync, nor comes from it on its own. */
export function leaveFormer(): void {
  if (moved.value.at !== undefined || sync.isSetUp()) return;
  try {
    write({ ...moved.value, at: Date.now() });
  } catch {}
}

/** The former file is in the notebook. Throws when that cannot be remembered. */
export function rememberMove(file: FormerFile): void {
  write({ ...moved.value, file });
}

export function dismissMove(): void {
  const { file: _seen, ...rest } = moved.value;
  try {
    write(rest);
  } catch {
    moved.value = rest;
  }
}

/** Everything is erased on this device, and on this device only. The former file is still there. */
export function rememberErasure(): void {
  const { file } = moved.value;
  const next = { erasedAt: Date.now(), ...(file ? { file } : {}) };
  try {
    // First, and even when the browser takes nothing any more: see `staysDeleted`.
    localStorage.removeItem(KEY);
    write(next);
  } catch {
    moved.value = next;
  }
}

/**
 * A record that comes from the storage, against its deletion here. Both date from the former sync,
 * where the later one held: this device may have deleted it without having been able to say so.
 */
export function staysDeleted(
  deletion: { updatedAt: number; deletedAt?: number },
  record: { updatedAt: number },
  { at, erasedAt = 0 }: Moved = moved.value,
): boolean {
  return (
    at !== undefined &&
    record.updatedAt < at &&
    record.updatedAt <= deletion.updatedAt &&
    (deletion.deletedAt ?? 0) > erasedAt
  );
}
