/**
 * What this device remembers of its move from the former sync, whose file on GitHub was readable, to
 * a storage of the person's own.
 */
import { signal } from "@preact/signals";

const KEY = "spots:moved";

export interface Moved {
  /** When this version took over from the former sync. */
  at?: number;
  /** The former file, which stays where it is; left out once the notice was dismissed. */
  file?: FormerFile;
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

/** From now on, what is deleted here is no longer so in the former sync. */
export function leaveFormer(): void {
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
