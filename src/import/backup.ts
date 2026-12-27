/**
 * The JSON backup of the whole notebook: a small envelope (app, format version, export date)
 * around the Doc. Reading a backup also accepts a bare Doc, and always goes through
 * normalizeDoc, since the file may have been edited by hand or come from elsewhere.
 */

import { holdsAll, isBareDoc, normalizeDoc } from "../store/merge";
import type { Doc } from "../store/model";

export interface Backup {
  app: "spots";
  version: 1;
  /** ISO 8601 date of the export. */
  exportedAt: string;
  doc: Doc;
}

/** The backup file content for a doc, as pretty-printed JSON. */
export function exportBackup(doc: Doc, now: number): string {
  const backup: Backup = { app: "spots", version: 1, exportedAt: new Date(now).toISOString(), doc };
  return `${JSON.stringify(backup, null, 2)}\n`;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    return null;
  }
}

/**
 * The doc in a file that is about to be written over: only what spots itself wrote (a backup, a
 * sync file or a bare Doc) counts as one. Null for anything else, which must be left alone.
 */
export function parseOwnFile(text: string): Doc | null {
  const raw = parseJson(text);
  if (raw === null || typeof raw !== "object") return null;
  if ("app" in raw) return parseBackup(text);
  const inner = "doc" in raw ? raw.doc : raw;
  return isBareDoc(inner) ? normalizeDoc(inner) : null;
}

/** The doc in a backup file (or in a bare Doc JSON); null when the text is neither. */
export function parseBackup(text: string): Doc | null {
  const raw = parseJson(text);
  if (raw !== null && typeof raw === "object" && "app" in raw) {
    const envelope = raw as Record<string, unknown>;
    if (envelope.app !== "spots" || envelope.version !== 1) return null;
    return normalizeDoc(envelope.doc);
  }
  return normalizeDoc(raw);
}

/** Whether every record of a file that was read, one way or the other, is in what came out of it. */
export function isWhole(text: string, read: Doc): boolean {
  const raw = parseJson(text) as { doc?: unknown } | null;
  return holdsAll(read, raw?.doc ?? raw);
}
