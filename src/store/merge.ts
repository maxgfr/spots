/**
 * Merging two copies of the notebook: two tabs, a backup, or the file of a former sync. Each collection is a union by id; when both
 * sides hold a record, the one with the larger `updatedAt` wins, and a tie is broken by
 * comparing the records' canonical JSON so that the result does not depend on argument order.
 * A tombstone is an ordinary record and follows the same rule. The merge is commutative,
 * associative and idempotent, and never mutates its inputs (records are shared, not copied).
 *
 * Also here: comparing two docs, and turning untrusted JSON into a Doc.
 */

import type { Doc, Entry, List, Place, PlaceSource, PlaceState, Tag, TagColor } from "./model";
import { formerDeletion, TAG_COLORS, tombstone } from "./model";

const PLACE_STATES: readonly PlaceState[] = ["try", "visited", "favorite"];
const PLACE_SOURCES: readonly PlaceSource[] = [
  "search",
  "map",
  "link",
  "google",
  "mapstr",
  "ai",
  "share",
  "import",
];

const COLLECTIONS = ["places", "tags", "lists"] as const;

/** JSON with object keys sorted at every level, so equal values give equal strings. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v ?? null)).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const parts: string[] = [];
    for (const key of Object.keys(record).sort()) {
      const v = record[key];
      if (v === undefined || typeof v === "function") continue;
      parts.push(`${JSON.stringify(key)}:${canonicalJson(v)}`);
    }
    return `{${parts.join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** The winner between two versions of the same record. */
function pick<T extends Entry>(x: T, y: T): T {
  if (x.updatedAt !== y.updatedAt) return x.updatedAt > y.updatedAt ? x : y;
  return canonicalJson(x) >= canonicalJson(y) ? x : y;
}

function mergeRecords<T extends Entry>(
  a: Record<string, T>,
  b: Record<string, T>,
): Record<string, T> {
  const out: Record<string, T> = { ...a };
  for (const [id, record] of Object.entries(b)) {
    const mine = out[id];
    out[id] = mine === undefined ? record : pick(mine, record);
  }
  return out;
}

/** Merges two docs: per record, the latest `updatedAt` wins, ties broken deterministically. */
export function merge(a: Doc, b: Doc): Doc {
  return {
    version: 1,
    places: mergeRecords(a.places, b.places),
    tags: mergeRecords(a.tags, b.tags),
    lists: mergeRecords(a.lists, b.lists),
  };
}

/**
 * The tags or the lists of a place, changed on two sides since `base`: what each added or removed, in
 * the order of the side that chose one, for the first tag is the main one. `undefined` when both did.
 */
export function mergeItems(base: string[], mine: string[], theirs: string[]): string[] | undefined {
  if (same(theirs, base)) return mine;
  if (same(mine, base)) return theirs;
  const added = (list: string[]) => list.filter((x) => !base.includes(x));
  const isOrdered = (list: string[]) =>
    !same(list, [...base.filter((x) => list.includes(x)), ...added(list)]);
  // The same whichever side works it out.
  let [first, second] =
    canonicalJson(added(mine)) < canonicalJson(added(theirs)) ? [mine, theirs] : [theirs, mine];
  if (isOrdered(second)) {
    if (isOrdered(first) && !same(first, second)) return undefined;
    [first, second] = [second, first];
  }
  const kept = first.filter((x) => second.includes(x) || !base.includes(x));
  return [...new Set([...kept, ...added(second)])];
}

type Fields = Record<string, unknown>;
const same = (a: unknown, b: unknown) => canonicalJson(a) === canonicalJson(b);

/** The fields that make one thing together. */
const TOGETHER: Record<string, string> = { lng: "lat" };

/** One record that two tabs changed since `base`: the fields each changed, the later one's for the same field. */
function mergeRecordEdits<T extends Entry>(base: Entry | undefined, mine: T, other: T): T {
  const winner = pick(mine, other);
  if (!base || same(mine, other) || same(mine, base) || same(other, base)) return winner;
  if ([base, mine, other].some((r) => r.deletedAt !== undefined)) return winner;
  const loser = winner === mine ? other : mine;
  const [b, w, x] = [base, winner, loser] as unknown as Fields[];
  if (!b || !w || !x) return winner;
  const changed = (r: Fields, k: string) =>
    [k, ...Object.keys(TOGETHER).filter((t) => TOGETHER[t] === k)].some((f) => !same(r[f], b[f]));
  const out: Fields = { ...w };
  for (const k of new Set([...Object.keys(b), ...Object.keys(x)])) {
    const lead = TOGETHER[k] ?? k;
    if (k === "updatedAt" || changed(w, lead) || !changed(x, lead)) continue;
    if (x[k] === undefined) delete out[k];
    else out[k] = x[k];
  }
  return same(out, w) ? winner : ({ ...out, updatedAt: winner.updatedAt + 1 } as unknown as T);
}

/**
 * Two versions of the notebook that both come from `base`, as one: when a tab stores its edit over
 * another tab's that it did not hear of, neither undoes the other. The plain merge without `base`.
 */
export function mergeEdits(base: Doc | null, mine: Doc, other: Doc): Doc {
  const out = merge(mine, other);
  if (!base) return out;
  for (const c of COLLECTIONS) {
    const records = out[c] as Record<string, Entry>;
    for (const id of Object.keys(records)) {
      const [m, o] = [mine[c][id], other[c][id]];
      if (m && o && m !== o) records[id] = mergeRecordEdits(base[c][id], m, o);
    }
  }
  return out;
}

/** The notebook with all its deletions marked as made in the former sync. */
export function withFormerDeletions(d: Doc): Doc {
  const marked = <T extends Entry>(records: Record<string, T>): Record<string, T> =>
    Object.fromEntries(Object.entries(records).map(([id, r]) => [id, formerDeletion(r)]));
  return {
    version: 1,
    places: marked(d.places),
    tags: marked(d.tags),
    lists: marked(d.lists),
  };
}

/** Whether two docs hold the same data, whatever the order of their keys. */
export function sameDoc(a: Doc, b: Doc): boolean {
  return a === b || canonicalJson(a) === canonicalJson(b);
}

// --- Normalisation of untrusted input ------------------------------------------------------

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function str(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function finite(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function strings(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((v): v is string => typeof v === "string" && v !== ""))];
}

/** A latitude clamped to [-90, 90], or undefined when it is not a finite number. */
export function normalizeLat(value: unknown): number | undefined {
  const n = finite(value);
  return n === undefined ? undefined : Math.min(90, Math.max(-90, n));
}

/** A longitude clamped to [-180, 180], or undefined when it is not a finite number. */
export function normalizeLng(value: unknown): number | undefined {
  const n = finite(value);
  return n === undefined ? undefined : Math.min(180, Math.max(-180, n));
}

/** The value as a known place state, "try" otherwise. */
export function normalizeState(value: unknown): PlaceState {
  return PLACE_STATES.includes(value as PlaceState) ? (value as PlaceState) : "try";
}

/** The value as a known tag colour, "ink" otherwise. */
export function normalizeColor(value: unknown): TagColor {
  return TAG_COLORS.includes(value as TagColor) ? (value as TagColor) : "ink";
}

/** The value when it is an http(s) URL, undefined otherwise (no `javascript:` links). */
export function normalizeUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!/^https?:\/\//i.test(trimmed)) return undefined;
  try {
    new URL(trimmed);
    return trimmed;
  } catch {
    return undefined;
  }
}

/** A star rating rounded to the nearest half and clamped to [0.5, 5]; undefined when unrated. */
export function normalizeRating(value: unknown): number | undefined {
  const n = finite(value);
  if (n === undefined || n <= 0) return undefined;
  return Math.min(5, Math.max(0.5, Math.round(n * 2) / 2));
}

interface Stamps {
  createdAt: number;
  updatedAt: number;
  deletedAt?: number;
}

function stamps(raw: Record<string, unknown>): Stamps {
  const updatedAt = finite(raw.updatedAt) ?? 0;
  const out: Stamps = { createdAt: finite(raw.createdAt) ?? updatedAt, updatedAt };
  const deletedAt = finite(raw.deletedAt);
  if (deletedAt !== undefined) out.deletedAt = deletedAt;
  return out;
}

function normalizePlace(raw: Record<string, unknown>, id: string): Place | null {
  const lat = normalizeLat(raw.lat);
  const lng = normalizeLng(raw.lng);
  if (lat === undefined || lng === undefined) return null;
  const place: Place = {
    id,
    name: str(raw.name),
    address: str(raw.address),
    lat,
    lng,
    note: str(raw.note),
    tagIds: strings(raw.tagIds),
    listIds: strings(raw.listIds),
    state: normalizeState(raw.state),
    ...stamps(raw),
  };
  const url = normalizeUrl(raw.url);
  if (url !== undefined) place.url = url;
  const rating = normalizeRating(raw.rating);
  if (rating !== undefined) place.rating = rating;
  if (PLACE_SOURCES.includes(raw.source as PlaceSource)) place.source = raw.source as PlaceSource;
  return place;
}

function normalizeTag(raw: Record<string, unknown>, id: string): Tag {
  return {
    id,
    name: str(raw.name),
    color: normalizeColor(raw.color),
    icon: str(raw.icon),
    ...stamps(raw),
  };
}

function normalizeList(raw: Record<string, unknown>, id: string): List {
  return { id, name: str(raw.name), description: str(raw.description), ...stamps(raw) };
}

/**
 * A deleted record without what it held: earlier versions kept all of it. The emptied one is a
 * tick newer, always the same tick, so that it wins over the full one wherever they meet.
 */
function emptied<T extends Entry>(record: T): T {
  const { deletedAt, updatedAt } = record;
  if (deletedAt === undefined) return record;
  if (canonicalJson(tombstone(record, deletedAt, updatedAt)) === canonicalJson(record)) {
    return record;
  }
  return tombstone(record, deletedAt, updatedAt + 1);
}

function normalizeCollection<T extends Entry>(
  raw: unknown,
  normalize: (record: Record<string, unknown>, id: string) => T | null,
): Record<string, T> {
  const out: Record<string, T> = {};
  const entries: [string, unknown][] = Array.isArray(raw)
    ? raw.map((r) => ["", r])
    : isObject(raw)
      ? Object.entries(raw)
      : [];
  for (const [key, value] of entries) {
    if (!isObject(value)) continue;
    const id = typeof value.id === "string" && value.id !== "" ? value.id : key;
    if (id === "") continue;
    const valid = normalize(value, id);
    if (valid === null) continue;
    const record = emptied(valid);
    const existing = out[id];
    out[id] = existing === undefined ? record : pick(existing, record);
  }
  return out;
}

/**
 * Turns an untrusted parsed JSON value into a valid Doc: malformed records are dropped, missing
 * collections become empty, coordinates are clamped, unknown enums coerced and deleted records
 * emptied of what they held. Returns null when
 * the value does not look like a doc at all (or claims a version other than 1).
 */
export function normalizeDoc(raw: unknown): Doc | null {
  if (!isObject(raw)) return null;
  if (raw.version !== undefined && raw.version !== 1) return null;
  const looksLikeDoc = raw.version === 1 || "places" in raw || "tags" in raw || "lists" in raw;
  if (!looksLikeDoc) return null;
  return {
    version: 1,
    places: normalizeCollection(raw.places, normalizePlace),
    tags: normalizeCollection(raw.tags, normalizeTag),
    lists: normalizeCollection(raw.lists, normalizeList),
  };
}

/**
 * Whether a parsed JSON value is a bare Doc as spots writes one, before a file is written over: a
 * `version`, a `tags` or a `lists` alone is also what many other files hold, and theirs would be lost.
 */
export function isBareDoc(raw: unknown): boolean {
  if (!isObject(raw)) return false;
  const keys = Object.keys(raw);
  if (!keys.some((k) => k !== "version")) return false;
  if (keys.some((k) => k !== "version" && !(COLLECTIONS as readonly string[]).includes(k))) {
    return false;
  }
  return COLLECTIONS.every((c) => {
    const records = raw[c] ?? {};
    if (!isObject(records)) return false;
    return Object.values(records).every(
      (r) =>
        isObject(r) &&
        finite(r.updatedAt) !== undefined &&
        (c !== "places" || (finite(r.lat) !== undefined && finite(r.lng) !== undefined)),
    );
  });
}

/** Whether every record of a stored notebook is in what was read of it. */
export function holdsAll(read: Doc, raw: unknown): boolean {
  if (!isObject(raw)) return false;
  return COLLECTIONS.every((c) => {
    const records = raw[c];
    if (!isObject(records)) return records === undefined;
    return Object.keys(records).every((id) => Object.hasOwn(read[c], id));
  });
}

/** What a later version stored, and this one does not know how to keep. */
export interface Unknown {
  /** Whole collections, or anything else beside those of this version. */
  rest: Record<string, unknown>;
  /** Records by `collection/id`: as they were stored, and as this version reads them. */
  records: Map<string, { raw: Record<string, unknown>; read: Entry }>;
}

/** Whether reading this field made of it only what this version makes of its own. */
function isCleanedUp(field: string, raw: unknown): boolean {
  if (raw === null || raw === undefined) return true;
  if (field === "url") return typeof raw === "string";
  if (field === "rating") return typeof raw === "number" && raw <= 5;
  if (field === "lat" || field === "lng") return typeof raw === "number";
  return (
    (field === "tagIds" || field === "listIds") &&
    Array.isArray(raw) &&
    raw.every((x) => typeof x === "string")
  );
}

/** What a stored notebook, `raw`, holds that is not in what was `read` of it. */
export function unknownIn(raw: unknown, read: Doc): Unknown {
  const unknown: Unknown = { rest: {}, records: new Map() };
  if (!isObject(raw)) return unknown;
  for (const [key, value] of Object.entries(raw))
    if (key !== "version" && key !== "early" && !COLLECTIONS.some((c) => c === key))
      unknown.rest[key] = value;
  for (const c of COLLECTIONS) {
    for (const [id, record] of Object.entries(isObject(raw[c]) ? raw[c] : {})) {
      const kept: Entry | undefined = read[c][id];
      // Deleted: earlier versions kept what it held, and nothing of it is wanted.
      if (!kept || !isObject(record) || kept.deletedAt !== undefined) continue;
      const fields = kept as unknown as Record<string, unknown>;
      if (Object.entries(record).some(([k, v]) => !same(v, fields[k]) && !isCleanedUp(k, v)))
        unknown.records.set(`${c}/${id}`, { raw: record, read: kept });
    }
  }
  return unknown;
}

/** The notebook as it is stored: with what a later version left there, under what changed here. */
export function withUnknown(d: Doc, { rest, records }: Unknown): Doc {
  if (records.size === 0 && Object.keys(rest).length === 0) return d;
  const out: Doc = {
    ...rest,
    version: 1,
    places: { ...d.places },
    tags: { ...d.tags },
    lists: { ...d.lists },
  };
  for (const [key, { raw, read }] of records) {
    const at = key.indexOf("/");
    const collection = out[key.slice(0, at) as (typeof COLLECTIONS)[number]];
    const id = key.slice(at + 1);
    const now = collection[id] as unknown as Record<string, unknown> | undefined;
    if (!now || now.deletedAt !== undefined) continue;
    const was = read as unknown as Record<string, unknown>;
    const back: Record<string, unknown> = { ...raw };
    for (const k of new Set([...Object.keys(was), ...Object.keys(now)])) {
      if (same(now[k], was[k])) continue;
      if (now[k] === undefined) delete back[k];
      else back[k] = now[k];
    }
    collection[id] = back as unknown as Place & Tag & List;
  }
  return out;
}
