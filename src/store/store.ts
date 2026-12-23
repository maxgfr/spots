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
import { l, tr } from "../i18n";
import { normalizeDoc } from "./merge";
import {
  alive,
  type Doc,
  type Entry,
  emptyDoc,
  type List,
  newId,
  type Place,
  stampAfter,
  type Tag,
  type TagColor,
  tombstone,
} from "./model";
import { eraseAll, restoreBackup, undoErase } from "./reset";
import { type Copy, joinCopies, readCopy, Stash, writeCopy } from "./stash";

const DB_NAME = "spots";
const STORE = "notebook";
const ID = "doc";

/**
 * The tags a new notebook starts with. Fixed ids and a zero timestamp, so two
 * devices that each start a notebook and then sync end up with one set, and any
 * edit wins over the default.
 */
const STARTER_TAGS: { id: string; name: ReturnType<typeof l>; color: TagColor; icon: string }[] = [
  { id: "starter-food", name: l("Food", "Resto"), color: "vermilion", icon: "utensils" },
  { id: "starter-coffee", name: l("Coffee", "Café"), color: "green", icon: "coffee" },
  { id: "starter-drinks", name: l("Drinks", "Bar"), color: "plum", icon: "wine" },
  { id: "starter-shops", name: l("Shops", "Boutique"), color: "mustard", icon: "shop" },
  { id: "starter-see", name: l("To see", "À voir"), color: "cobalt", icon: "landmark" },
];

export function starterDoc(): Doc {
  const doc = emptyDoc();
  for (const t of STARTER_TAGS) {
    doc.tags[t.id] = {
      id: t.id,
      name: tr(t.name),
      color: t.color,
      icon: t.icon,
      createdAt: 0,
      updatedAt: 0,
    };
  }
  return doc;
}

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

/** `mine` joined with the stored notebook, which has its own starter tags (or none). */
function join(mine: Doc, stored: Doc): Doc {
  return joinCopies({ doc: mine, early }, { doc: stored, early: false }).doc;
}

/** Takes in what another tab holds. Nothing changes, and nothing is stored, when it is known. */
function take(other: Copy): void {
  const joined = joinCopies({ doc: doc.value, early }, other);
  early = joined.early;
  if (joined.doc !== doc.value) doc.value = joined.doc;
}

/**
 * Stores the notebook, joined in the same transaction with what is stored when this tab did not
 * write it: another tab's work, or a notebook that could not be read when the page opened, must
 * not be overwritten. Resolves to that other notebook, if any.
 */
async function store(d: Doc): Promise<Doc | null> {
  let other: Doc | null = null;
  let json = JSON.stringify(d);
  await idb("readwrite", (s) => {
    const get = s.get(ID);
    get.onsuccess = () => {
      const raw: unknown = get.result;
      if (typeof raw === "string" && raw !== lastWritten) {
        other = parse(raw);
        // Written by a later version, or damaged: set aside rather than lost.
        if (!other) s.put(raw, "unreadable");
        else json = JSON.stringify(join(d, other));
      }
      s.put(json, ID);
    };
    return get;
  });
  lastWritten = json;
  return other;
}

/** Writes the notebook; false when the browser kept it nowhere. */
async function write(d: Doc): Promise<boolean> {
  if (JSON.stringify(d) !== lastWritten) {
    try {
      const other = await store(d);
      if (other) take({ doc: other, early: false });
    } catch (err) {
      try {
        take(stash.put({ doc: d, early }));
      } catch {
        storageError.value = err instanceof Error ? err.message : String(err);
        return false;
      }
      channel?.postMessage(writeCopy({ doc: d, early }));
      if (pending === d) pending = null;
      storageError.value = null;
      return true;
    }
    channel?.postMessage(writeCopy({ doc: d, early }));
  }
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
      lastWritten = raw as string;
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
      stash.put({ doc: pending, early });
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

/** Changes some fields of a place; a field given as undefined is removed. */
export function updatePlace(
  id: string,
  patch: { [K in keyof Omit<Place, "id" | "createdAt">]?: Place[K] | undefined },
): void {
  const cur = doc.value.places[id];
  if (!cur) return;
  const next = { ...cur, ...patch, updatedAt: stampAfter(cur) } as Record<string, unknown>;
  for (const [k, v] of Object.entries(next)) if (v === undefined) delete next[k];
  commit({ ...doc.value, places: { ...doc.value.places, [id]: next as unknown as Place } });
}

export function deletePlace(id: string): Place | undefined {
  const cur = doc.value.places[id];
  if (!cur) return undefined;
  commit({
    ...doc.value,
    places: { ...doc.value.places, [id]: tombstone(cur, Date.now(), stampAfter(cur)) },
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
  if (!cur) return;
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
    tags: { ...doc.value.tags, [id]: tombstone(cur, Date.now(), stampAfter(cur)) },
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
  if (!cur) return;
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
    lists: { ...doc.value.lists, [id]: tombstone(cur, Date.now(), stampAfter(cur)) },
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

/** Erases every place, tag and list (the starter tags come back); resolves to the notebook before, for an undo. */
export function resetNotebook(): Doc {
  const before = doc.value;
  commit(eraseAll(before, Date.now(), starterDoc()));
  return before;
}

/** The undo of resetNotebook. */
export function undoReset(before: Doc): void {
  commit(undoErase(doc.value, before, Date.now()));
}
