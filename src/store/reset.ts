/**
 * Erasing the whole notebook. Records are not dropped but marked deleted, like any
 * deletion: another open tab would otherwise bring them straight back. Only the id
 * and the dates of each are kept, nothing of what it held.
 * The erase is this device's alone: it leaves the sync first (see the menu).
 */
import { merge } from "./merge";
import { type Doc, type Entry, stampAfter, type Tag, tombstone } from "./model";
import { isAsMade } from "./starter";

function tombstones<T extends Entry>(records: Record<string, T>, now: number): Record<string, T> {
  const out: Record<string, T> = {};
  for (const [id, r] of Object.entries(records)) {
    out[id] = r.deletedAt === undefined ? tombstone(r, now, stampAfter(r, now)) : r;
  }
  return out;
}

/**
 * The notebook with every place, tag and list deleted, and the starter tags back as new. The half
 * millisecond of their `updatedAt` tells them from a tag that someone gave its first name back.
 */
export function eraseAll(d: Doc, now: number, starter: Doc): Doc {
  const tags = tombstones(d.tags, now);
  for (const t of Object.values(starter.tags)) {
    tags[t.id] = { ...t, updatedAt: Math.floor(stampAfter(d.tags[t.id], now)) + 0.5 };
  }
  return {
    version: 1,
    places: tombstones(d.places, now),
    tags,
    lists: tombstones(d.lists, now),
  };
}

function revive<T extends Entry>(
  current: Record<string, T>,
  before: Record<string, T>,
  now: number,
): Record<string, T> {
  const out = { ...current };
  for (const [id, r] of Object.entries(before)) {
    if (r.deletedAt !== undefined) continue;
    const { deletedAt: _gone, ...rest } = r;
    out[id] = { ...rest, updatedAt: stampAfter(current[id], now) } as T;
  }
  return out;
}

const isMadeAgain = (tag: Tag): boolean => isAsMade(tag) && !Number.isInteger(tag.updatedAt);

/** The undo of an erase: what was alive before comes back, newer than its deletion. */
export function undoErase(current: Doc, before: Doc, now: number): Doc {
  return {
    version: 1,
    places: revive(current.places, before.places, now),
    tags: revive(current.tags, before.tags, now),
    lists: revive(current.lists, before.lists, now),
  };
}

function undelete<T extends Entry>(
  merged: Record<string, T>,
  backup: Record<string, T>,
  now: number,
): Record<string, T> {
  const out = { ...merged };
  for (const [id, r] of Object.entries(backup)) {
    if (r.deletedAt !== undefined || out[id]?.deletedAt === undefined) continue;
    out[id] = { ...r, updatedAt: stampAfter(out[id], now) };
  }
  return out;
}

/**
 * A backup brought in by hand. The newer edit of a record wins, as in a sync, but a record the
 * backup holds and that was deleted here since comes back: it is what one opens a backup for,
 * the more so after erasing everything. The starter tags that came back then are nobody's choice:
 * those of the backup take their place, or leave it empty.
 */
export function restoreBackup(current: Doc, backup: Doc, now: number): Doc {
  const merged = merge(current, backup);
  const tags = undelete(merged.tags, backup.tags, now);
  for (const [id, was] of Object.entries(backup.tags)) {
    const here: Tag | undefined = current.tags[id];
    if (here && isMadeAgain(here) && was.updatedAt > 0 && !isAsMade(was))
      tags[id] = { ...was, updatedAt: stampAfter(here, now) };
  }
  return {
    version: 1,
    places: undelete(merged.places, backup.places, now),
    tags,
    lists: undelete(merged.lists, backup.lists, now),
  };
}
