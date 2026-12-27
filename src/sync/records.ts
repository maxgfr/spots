/**
 * The notebook as devices share it: one record for each place, tag and list, as it is stored.
 *
 * What was deleted is left out, since localkeep passes deletions on by itself, but for what the
 * former sync deleted: a device that joins with its older copy has nothing else to know it by. The starter tags are
 * each device's own until they are touched: a tag nobody chose is not sent, and one that was deleted
 * is sent as such, or the next device would bring its own back.
 */
import { l, tr } from "../i18n";
import { canonicalJson, normalizeDoc } from "../store/merge";
import { type Doc, type Entry, isFormerDeletion, type Place, type Tag } from "../store/model";
import { isAsMade, STARTER_TAGS } from "../store/starter";

type Collection = "places" | "tags" | "lists";
const KINDS: Record<string, Collection> = { place: "places", tag: "tags", list: "lists" };

const keyOf = (kind: string, id: string): string => `${kind}/${id}`;

/** Where a record goes in the notebook; undefined for a kind this version does not know. */
export function whereIs(key: string): { collection: Collection; id: string } | undefined {
  const at = key.indexOf("/");
  const kind = key.slice(0, at);
  const id = key.slice(at + 1);
  const collection = Object.hasOwn(KINDS, kind) ? KINDS[kind] : undefined;
  return at > 0 && id && collection ? { collection, id } : undefined;
}

/** The key of a record named `collection/id`, as the store names it. */
export function keyFor(name: string): string {
  const [collection = ""] = name.split("/", 1);
  const kind = Object.keys(KINDS).find((k) => KINDS[k] === collection) ?? collection;
  return keyOf(kind, name.slice(collection.length + 1));
}

export const isStarter = (key: string): boolean =>
  STARTER_TAGS.some((t) => key === keyOf("tag", t.id));

/** The record of a key, as it is shared; undefined for one that is not. */
export function recordIn(doc: Doc, key: string): Entry | undefined {
  const where = whereIs(key);
  const held = where && (doc[where.collection] as Record<string, Entry>)[where.id];
  if (!held) return undefined;
  if (isStarter(key)) return held.updatedAt === 0 ? undefined : held;
  return held.deletedAt === undefined || isFormerDeletion(held) ? held : undefined;
}

export function toRecords(doc: Doc): Map<string, Entry> {
  const records = new Map<string, Entry>();
  for (const [kind, collection] of Object.entries(KINDS))
    for (const id of Object.keys(doc[collection])) {
      const record = recordIn(doc, keyOf(kind, id));
      if (record) records.set(keyOf(kind, id), record);
    }
  return records;
}

export const sameRecord = (a: unknown, b: unknown): boolean =>
  canonicalJson(a) === canonicalJson(b);

/**
 * Whether this version keeps all of a record. One with a field it does not know, from a later
 * version, would lose it here, then everywhere.
 */
export function isReadable(key: string, value: unknown): value is Entry {
  const where = whereIs(key);
  if (!where || !value || typeof value !== "object") return false;
  const { collection, id } = where;
  if ((value as Partial<Entry>).id !== id) return false;
  const gone = (value as Partial<Entry>).deletedAt !== undefined;
  if (gone && !isStarter(key) && !isFormerDeletion(value as Entry)) return false;
  const read = normalizeDoc({ version: 1, [collection]: { [id]: value } })?.[collection][id];
  return read !== undefined && sameRecord(read, value);
}

export function labelOf(key: string, value: unknown): string | undefined {
  const { name, address, deletedAt } = (value ?? {}) as Partial<Place>;
  if (deletedAt !== undefined)
    return whereIs(key)?.collection === "tags"
      ? tr(l("Deleted tag", "Tag supprimé"))
      : tr(l("Deleted item", "Élément supprimé"));
  return [name, address].find((s) => typeof s === "string" && s !== "") as string | undefined;
}

export const dateOf = (key: string, value: unknown): number =>
  isReadable(key, value)
    ? value.updatedAt
    : // Written by a later version: the more recent of the two. It is then left alone here.
      Number.MAX_SAFE_INTEGER / 2;

const content = ({ updatedAt: _, ...rest }: Entry): Partial<Entry> => rest;
const newest = (a: Entry, b: Entry): Entry => (a.updatedAt >= b.updatedAt ? a : b);

class Clash extends Error {}

function pick(base: unknown, mine: unknown, theirs: unknown): unknown {
  if (sameRecord(mine, theirs) || sameRecord(theirs, base)) return mine;
  if (sameRecord(mine, base)) return theirs;
  throw new Clash();
}

/** The tags or the lists of a place, item by item, in the order of the side that changed it. */
function pickItems(base: string[], mine: string[], theirs: string[]): string[] {
  // Changed on one side only: as it is, its order included. The first tag is the main one.
  if (sameRecord(theirs, base)) return mine;
  if (sameRecord(mine, base)) return theirs;
  const inAll = (list: string[]) =>
    list.filter((x) => base.includes(x) && mine.includes(x) && theirs.includes(x));
  const kept = pick(inAll(base), inAll(mine), inAll(theirs)) as string[];
  const added = (list: string[]) => list.filter((x) => !base.includes(x));
  // The same whichever device works it out.
  const [first = [], second = []] = [added(mine), added(theirs)].sort((a, b) =>
    canonicalJson(a) < canonicalJson(b) ? -1 : 1,
  );
  return [...new Set([...kept, ...first, ...second])];
}

const AT = ["lat", "lng"] as const;
const ITEMS = ["tagIds", "listIds"];

/** Whether a record is a starter tag that nobody chose anything about. */
const untouched = (key: string, value: Entry): boolean => isStarter(key) && isAsMade(value as Tag);

/**
 * One record edited on two devices: the edits of both. `undefined` when they changed the same thing,
 * or have no version in common: the last one shows, and the other is set aside whole.
 */
export function mergeRecord(
  key: string,
  base: unknown,
  mine: unknown,
  theirs: unknown,
): Entry | undefined {
  if (!isReadable(key, mine) || !isReadable(key, theirs)) return undefined;
  const gone = [mine, theirs].filter((x) => x.deletedAt !== undefined);
  if (gone.length === 2 || sameRecord(content(mine), content(theirs))) return newest(mine, theirs);
  const updatedAt = Math.max(mine.updatedAt, theirs.updatedAt) + 1;
  const known = isReadable(key, base);

  if (gone.length === 1) {
    const [deleted, kept] = mine.deletedAt === undefined ? [theirs, mine] : [mine, theirs];
    if (!known && untouched(key, kept)) return deleted;
    // In the former sync the later one held. From then on, an edit holds against a deletion.
    if (!known && isFormerDeletion(deleted)) return newest(mine, theirs);
    return { ...kept, updatedAt };
  }
  if (!known || base.deletedAt !== undefined) {
    if (known) return undefined;
    return untouched(key, mine) ? theirs : untouched(key, theirs) ? mine : undefined;
  }

  const [b, m, t] = [base, mine, theirs] as unknown as Record<string, unknown>[];
  if (!b || !m || !t) return undefined;
  try {
    const merged: Record<string, unknown> = { id: mine.id, updatedAt };
    for (const field of new Set([...Object.keys(m), ...Object.keys(t)])) {
      if (field in merged || field === "lat" || field === "lng") continue;
      const value = ITEMS.includes(field)
        ? pickItems(b[field] as string[], m[field] as string[], t[field] as string[])
        : pick(b[field], m[field], t[field]);
      if (value !== undefined) merged[field] = value;
    }
    if ("lat" in m) {
      const at = (r: Record<string, unknown>) => AT.map((k) => r[k]);
      const [lat, lng] = pick(at(b), at(m), at(t)) as unknown[];
      Object.assign(merged, { lat, lng });
    }
    return isReadable(key, merged) ? merged : undefined;
  } catch (err) {
    if (err instanceof Clash) return undefined;
    throw err;
  }
}
