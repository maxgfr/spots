/**
 * The notebook in memory and in IndexedDB. `doc` is the one source of truth
 * for the interface; every change goes through the functions here, which stamp
 * `updatedAt`, so that a sync can merge two copies record by record. Another
 * tab writing the notebook is merged in through a BroadcastChannel.
 *
 * On a github.io address every page shares the origin's storage, and its one
 * localStorage (a few MB for all of them) fills up: the notebook, which grows,
 * lives in IndexedDB. It used to live in localStorage under `spots:v1`; that
 * copy is merged in and removed once IndexedDB holds it, and is the fallback
 * when IndexedDB refuses a write (see stash.ts).
 */
import { computed, effect, signal } from "@preact/signals";
import { moved } from "../sync/moved";
import { sync } from "../sync/switch";
import {
  holdsAll,
  merge,
  mergeEdits,
  normalizeDoc,
  sameDoc,
  type Unknown,
  unknownIn,
  withFormerDeletions,
  withUnknown,
} from "./merge";
import {
  alive,
  type Doc,
  type Entry,
  emptyDoc,
  formerDeletion,
  type List,
  newId,
  type Place,
  stampAfter,
  type Tag,
  type TagColor,
  tombstone,
} from "./model";
import { eraseAll, restoreBackup, undoErase } from "./reset";
import { starterDoc } from "./starter";
import { type Copy, joinCopies, readCopy, Stash, writeCopy } from "./stash";

const DB_NAME = "spots";
const STORE = "notebook";
const ID = "doc";
/** What was found in place of a notebook, or of a part of one, and could not be read. */
const UNREADABLE = "unreadable";

/** localStorage, whose very access may throw (blocked by the browser): then it holds nothing. */
const stash = new Stash({
  getItem: (k) => localStorage.getItem(k),
  setItem: (k, v) => localStorage.setItem(k, v),
  removeItem: (k) => localStorage.removeItem(k),
});
const legacy = typeof window === "undefined" ? null : stash.first();

export const doc = signal<Doc>(
  typeof window === "undefined" ? emptyDoc() : (legacy?.doc ?? starterDoc()),
);

/** Set when the browser refused to keep the notebook (storage full, or disabled). */
export const storageError = signal<string | null>(null);

let opening: Promise<IDBDatabase> | null = null;
function database(): Promise<IDBDatabase> {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => {
      // A connection the browser closes (Safari does, in the background) is opened again.
      request.result.onclose = () => {
        opening = null;
      };
      resolve(request.result);
    };
    request.onerror = () => reject(request.error);
    // An open that never settles (another tab holding the database) must not hold the notebook.
    setTimeout(() => reject(new Error("The local database is busy.")), 3000);
  });
  opening.catch(() => {
    opening = null;
  });
  return opening;
}

async function idb<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>) {
  let d = await database();
  let tx: IDBTransaction;
  try {
    tx = d.transaction(STORE, mode);
  } catch {
    opening = null;
    d = await database();
    tx = d.transaction(STORE, mode);
  }
  return new Promise<T>((resolve, reject) => {
    const request = run(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(request.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

const channel =
  typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("spots-notebook");
/** The notebook as this tab last stored it: anything else found there came from another tab. */
let lastWritten = "";
/** What a later version left in the stored notebook: it goes back there, whatever this tab stores. */
let unknown: Unknown = { rest: {}, records: new Map() };
/** IndexedDB refused the last write: the notebook is in localStorage, which only this device reads. */
let onlyStashed = false;
let loaded = false;
/** The stored notebook is not known here yet: the starter tags say nothing about it. */
let early = legacy?.early ?? true;
/** The latest notebook not yet stored: a page closing loses a write still in flight. */
let pending: Doc | null = null;
let writing: Promise<void> | null = null;

function parse(json: string): Doc | null {
  try {
    return normalizeDoc(JSON.parse(json));
  } catch {
    return null;
  }
}

/** Whether every record of a stored notebook could be read. */
function readWhole(json: string, read: Doc | null): read is Doc {
  return read !== null && holdsAll(read, JSON.parse(json));
}

/** Takes note of what is stored there, beside what this version reads of it. */
function learn(json: string, read: Doc): void {
  unknown = unknownIn(JSON.parse(json), read);
}

/**
 * `mine` joined with the stored notebook, which has its own starter tags (or none). Another tab may
 * have written there without this one hearing of it: a record both changed since keeps both edits.
 */
function join(mine: Doc, stored: Doc): Doc {
  if (lastWritten) return mergeEdits(parse(lastWritten), mine, stored);
  return joinCopies({ doc: mine, early }, { doc: stored, early: false }).doc;
}

const toJson = (d: Doc): string => JSON.stringify(withUnknown(d, unknown));

/** Takes in what another tab holds. Nothing changes, and nothing is stored, when it is known. */
function take(other: Copy): void {
  const joined = joinCopies({ doc: doc.value, early }, other);
  early = joined.early;
  if (joined.doc !== doc.value) doc.value = joined.doc;
}

/**
 * Stores the notebook, joined in the same transaction with what is stored when this tab did not
 * write it: another tab's work, or a notebook that could not be read when the page opened, must
 * not be overwritten. Resolves to both joined, if there was any.
 */
async function store(d: Doc): Promise<Doc | null> {
  let both: Doc | null = null;
  let json = toJson(d);
  await idb("readwrite", (s) => {
    const get = s.get(ID);
    get.onsuccess = () => {
      const raw: unknown = get.result;
      if (typeof raw === "string" && raw !== lastWritten) {
        const other = parse(raw);
        // Written by a later version, or damaged: set aside rather than lost.
        if (!readWhole(raw, other)) s.put(raw, UNREADABLE);
        if (other) {
          learn(raw, other);
          both = join(d, other);
          json = toJson(both);
        }
      }
      s.put(json, ID);
    };
    return get;
  });
  lastWritten = json;
  return both;
}

/** Writes the notebook; false when the browser kept it nowhere. */
async function write(d: Doc): Promise<boolean> {
  if (toJson(d) !== lastWritten) {
    let both: Doc | null;
    try {
      both = await store(d);
      if (both) {
        // Over what was typed meanwhile, which comes from `d`.
        const next = mergeEdits(d, doc.value, both);
        early = false;
        if (!sameDoc(next, doc.value)) doc.value = next;
      }
    } catch (err) {
      onlyStashed = true;
      try {
        take(stash.put({ doc: withUnknown(d, unknown), early }));
      } catch {
        storageError.value = err instanceof Error ? err.message : String(err);
        return false;
      }
      channel?.postMessage(writeCopy({ doc: withUnknown(d, unknown), early }));
      if (pending === d) pending = null;
      storageError.value = null;
      return true;
    }
    channel?.postMessage(writeCopy({ doc: withUnknown(both ?? d, unknown), early }));
  }
  onlyStashed = false;
  // IndexedDB holds the notebook: the copy goes, or comes in first when another tab wrote it.
  for (let left = stash.clear(); left; left = stash.clear()) {
    const before = doc.value;
    take(left);
    if (doc.value !== before) break;
  }
  if (pending === d) pending = null;
  storageError.value = null;
  return true;
}

const RETRY_MS = 15_000;

/** Stores the notebook, one write at a time: the changes made meanwhile go in the next one. */
function persist(d: Doc): Promise<void> {
  pending = d;
  writing ??= (async () => {
    // An import changes the notebook hundreds of times in a row: that is one write.
    await Promise.resolve();
    while (pending) {
      if (await write(pending)) continue;
      // Room may be made on this shared storage: try again, now and then.
      setTimeout(() => pending && void persist(pending), RETRY_MS);
      return;
    }
  })().finally(() => {
    writing = null;
  });
  return writing;
}

/** Reads the stored notebook into `doc`; a browser slow to open it is asked again. */
async function load(tries = 5): Promise<void> {
  try {
    const raw = await idb("readonly", (s) => s.get(ID));
    const stored = typeof raw === "string" ? parse(raw) : null;
    if (stored) {
      learn(raw as string, stored);
      if (readWhole(raw as string, stored)) lastWritten = raw as string;
      take({ doc: stored, early: false });
    }
  } catch {
    if (tries > 1) setTimeout(() => void load(tries - 1), 3000);
  }
}

/** Resolves once the stored notebook is in `doc` (merged with any edit made meanwhile). */
export const notebookLoaded: Promise<void> =
  typeof window === "undefined"
    ? Promise.resolve()
    : (async () => {
        await load();
        loaded = true;
        await persist(doc.value);
      })();

if (typeof window !== "undefined") {
  const opened = doc.value;
  effect(() => {
    const d = doc.value;
    if (loaded) void persist(d);
    // Made before the stored notebook could be read: not stored yet, but not to be lost either.
    else if (d !== opened) pending = d;
  });
  // Leaving with a write in flight: keep it where a synchronous write can, merged in next time.
  window.addEventListener("pagehide", () => {
    if (!pending) return;
    try {
      stash.put({ doc: withUnknown(pending, unknown), early });
    } catch {}
  });
  // Nothing could be stored: closing the page loses it, so the browser asks first.
  window.addEventListener("beforeunload", (e) => {
    if (storageError.value) e.preventDefault();
  });
  // Two tabs must not answer each other for ever: what is known already changes nothing.
  channel?.addEventListener("message", (e: MessageEvent<string>) => {
    const other = readCopy(e.data);
    if (other) take(other);
  });
}

/**
 * Resolves once IndexedDB holds the notebook with all that was just typed in it, and rejects when it
 * does not: what is on screen is then the only copy there is.
 */
export async function stored(): Promise<void> {
  await notebookLoaded;
  await persist(doc.value);
  if (pending || onlyStashed) throw new Error("This browser did not keep the notebook.");
}

/**
 * The notebook as IndexedDB holds it, and the records there that a later version wrote and this one
 * does not read whole (`collection/id`). Rejects when it cannot tell all of what it held.
 */
export async function readStored(): Promise<{ doc: Doc; unknown: string[] }> {
  await stored();
  if (await setAside()) throw new Error("A part of the notebook could not be read.");
  const raw = await idb("readonly", (s) => s.get(ID));
  const read = typeof raw === "string" ? parse(raw) : null;
  if (!read || !readWhole(raw, read)) throw new Error("The notebook could not be read.");
  return { doc: read, unknown: [...unknownIn(JSON.parse(raw), read).records.keys()] };
}

/**
 * Changes the notebook in one transaction, from what is stored and on screen then. `change` gives
 * undefined to leave it as it is. What is typed from there on is typed over its result, and the
 * other tabs take it in as they do for each other.
 */
export async function changeStored(change: (here: Doc) => Doc | undefined): Promise<boolean> {
  await stored();
  let next: Doc | undefined;
  let refused: unknown;
  try {
    await idb("readwrite", (s) => {
      const get = s.get(ID);
      get.onsuccess = () => {
        try {
          const raw: unknown = get.result;
          const held = typeof raw === "string" ? parse(raw) : null;
          if (!held) throw new Error("The notebook could not be read.");
          if (raw !== lastWritten) learn(raw as string, held);
          next = change(join(doc.value, held));
          if (!next) return;
          const json = toJson(next);
          s.put(json, ID);
          lastWritten = json;
          doc.value = next;
        } catch (err) {
          refused = err;
          s.transaction.abort();
        }
      };
      return get;
    });
  } catch (err) {
    if (next) {
      // On screen all the same: stored as if it had been typed, when the browser takes it again.
      lastWritten = "";
      void persist(doc.value);
    }
    throw refused ?? err;
  }
  if (next) channel?.postMessage(toJson(next));
  return next !== undefined;
}

/** What could not be read of the stored notebook, as it was found; undefined when there is nothing. */
export async function setAside(): Promise<string | undefined> {
  const raw: unknown = await idb("readonly", (s) => s.get(UNREADABLE));
  return typeof raw === "string" ? raw : undefined;
}

/** Gives up what could not be read. */
export async function dropSetAside(): Promise<void> {
  await idb("readwrite", (s) => s.delete(UNREADABLE));
}

export const places = computed(() =>
  alive(doc.value.places).sort((a, b) => b.createdAt - a.createdAt),
);
export const tags = computed(() =>
  alive(doc.value.tags).sort((a, b) => a.createdAt - b.createdAt || a.name.localeCompare(b.name)),
);
export const lists = computed(() =>
  alive(doc.value.lists).sort((a, b) => b.updatedAt - a.updatedAt),
);
export const tagById = computed(() => new Map(tags.value.map((t) => [t.id, t])));
export const listById = computed(() => new Map(lists.value.map((x) => [x.id, x])));

/** The first alive tag of a place, the one its label is printed in. */
export function mainTag(p: Place): Tag | undefined {
  const byId = tagById.value;
  for (const id of p.tagIds) {
    const t = byId.get(id);
    if (t) return t;
  }
  return undefined;
}

function commit(next: Doc): void {
  doc.value = next;
  sync.changed();
}

/** A place to add; `createdAt` is now unless given (an import keeps the original date). */
export type NewPlace = Omit<Place, "id" | "createdAt" | "updatedAt" | "deletedAt"> & {
  createdAt?: number;
};

export function addPlace(input: NewPlace): Place {
  const now = Date.now();
  const place: Place = { ...input, id: newId(), createdAt: input.createdAt ?? now, updatedAt: now };
  commit({ ...doc.value, places: { ...doc.value.places, [place.id]: place } });
  return place;
}

/**
 * Changes some fields of a place; a field given as undefined is removed. One deleted meanwhile, here
 * or on another device, stays so.
 */
export function updatePlace(
  id: string,
  patch: { [K in keyof Omit<Place, "id" | "createdAt" | "deletedAt">]?: Place[K] | undefined },
): void {
  const cur = doc.value.places[id];
  if (!cur || cur.deletedAt !== undefined) return;
  const next = { ...cur, ...patch, updatedAt: stampAfter(cur) } as Record<string, unknown>;
  for (const [k, v] of Object.entries(next)) if (v === undefined) delete next[k];
  commit({ ...doc.value, places: { ...doc.value.places, [id]: next as unknown as Place } });
}

/**
 * What is left of a record that is deleted. One from before the move to a storage of the person's own
 * may still come back from a device that has yet to join: its deletion is then kept for that device,
 * dated so as to hold against the version deleted here, and against no later edit.
 */
function deleted<T extends Entry>(cur: T): T {
  const { createdAt, updatedAt } = cur;
  return updatedAt > 0 && createdAt < (moved.value.at ?? 0)
    ? formerDeletion(tombstone(cur, Date.now(), updatedAt + 1))
    : tombstone(cur, Date.now(), stampAfter(cur));
}

/** Deletes a place, and gives it for an undo; undefined when it is deleted already. */
export function deletePlace(id: string): Place | undefined {
  const cur = doc.value.places[id];
  if (!cur || cur.deletedAt !== undefined) return undefined;
  commit({
    ...doc.value,
    places: { ...doc.value.places, [id]: deleted(cur) },
  });
  return cur;
}

/** Puts back a record deleted a moment ago, newer than its deletion. */
function revived<T extends Entry>(records: Record<string, T>, was: T): Record<string, T> {
  const { deletedAt: _gone, ...rest } = was;
  return { ...records, [was.id]: { ...rest, updatedAt: stampAfter(records[was.id]) } as T };
}

/** The undo of a deletion. */
export function restorePlace(place: Place): void {
  commit({ ...doc.value, places: revived(doc.value.places, place) });
}

export function restoreTag(tag: Tag): void {
  commit({ ...doc.value, tags: revived(doc.value.tags, tag) });
}

export function restoreList(list: List): void {
  commit({ ...doc.value, lists: revived(doc.value.lists, list) });
}

export function addTag(input: { name: string; color: TagColor; icon: string }): Tag {
  const now = Date.now();
  const tag: Tag = { ...input, id: newId(), createdAt: now, updatedAt: now };
  commit({ ...doc.value, tags: { ...doc.value.tags, [tag.id]: tag } });
  return tag;
}

export function updateTag(id: string, patch: Partial<Pick<Tag, "name" | "color" | "icon">>): void {
  const cur = doc.value.tags[id];
  if (!cur || cur.deletedAt !== undefined) return;
  commit({
    ...doc.value,
    tags: { ...doc.value.tags, [id]: { ...cur, ...patch, updatedAt: stampAfter(cur) } },
  });
}

/** Deletes a tag. Places keep its id, which no longer resolves: no place is rewritten. */
export function deleteTag(id: string): void {
  const cur = doc.value.tags[id];
  if (!cur) return;
  commit({
    ...doc.value,
    tags: { ...doc.value.tags, [id]: deleted(cur) },
  });
}

export function addList(input: { name: string; description?: string }): List {
  const now = Date.now();
  const list: List = {
    id: newId(),
    name: input.name,
    description: input.description ?? "",
    createdAt: now,
    updatedAt: now,
  };
  commit({ ...doc.value, lists: { ...doc.value.lists, [list.id]: list } });
  return list;
}

export function updateList(id: string, patch: Partial<Pick<List, "name" | "description">>): void {
  const cur = doc.value.lists[id];
  if (!cur || cur.deletedAt !== undefined) return;
  commit({
    ...doc.value,
    lists: { ...doc.value.lists, [id]: { ...cur, ...patch, updatedAt: stampAfter(cur) } },
  });
}

export function deleteList(id: string): void {
  const cur = doc.value.lists[id];
  if (!cur) return;
  commit({
    ...doc.value,
    lists: { ...doc.value.lists, [id]: deleted(cur) },
  });
}

/** Adds or removes a place from a list. */
export function toggleInList(placeId: string, listId: string): void {
  const p = doc.value.places[placeId];
  if (!p) return;
  const listIds = p.listIds.includes(listId)
    ? p.listIds.filter((x) => x !== listId)
    : [...p.listIds, listId];
  updatePlace(placeId, { listIds });
}

/** Brings a backup in: merged with what is here, and what was deleted since comes back. */
export function restoreIn(backup: Doc): void {
  commit(restoreBackup(doc.value, backup, Date.now()));
}

export function replaceDoc(next: Doc): void {
  commit(next);
}

/** Takes in another copy of the notebook: the newer edit of every record wins. */
export function mergeIn(other: Doc): void {
  const merged = merge(doc.value, other);
  if (!sameDoc(merged, doc.value)) commit(merged);
}

/** What is deleted by now was so in the former sync, which no longer tells the other devices. */
export function markFormerDeletions(): void {
  const next = withFormerDeletions(doc.value);
  if (!sameDoc(next, doc.value)) commit(next);
}

let erasures = 0;

/** What `read` gives, unless everything was erased meanwhile: it is then not wanted any more. */
export async function unlessErased<T>(read: () => Promise<T>): Promise<T> {
  const before = erasures;
  const given = await read();
  if (erasures !== before) throw new Error("Everything was erased meanwhile");
  return given;
}

/** Erases every place, tag and list (the starter tags come back); gives the notebook before, for an undo. */
export function resetNotebook(): Doc {
  const before = doc.value;
  erasures++;
  commit(eraseAll(before, Date.now(), starterDoc()));
  return before;
}

/** The undo of resetNotebook. */
export function undoReset(before: Doc): void {
  commit(undoErase(doc.value, before, Date.now()));
}
