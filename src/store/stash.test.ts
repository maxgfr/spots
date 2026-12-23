import { expect, test } from "bun:test";
import { alive, type Doc, emptyDoc, type List } from "./model";
import { type Copy, joinCopies, KEY, readCopy, Stash } from "./stash";

function memory(text?: string) {
  const data = new Map<string, string>(text === undefined ? [] : [[KEY, text]]);
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  };
}

function list(id: string, updatedAt = 5): List {
  return { id, name: id, description: "", createdAt: 1, updatedAt };
}

function docOf(...ids: string[]): Doc {
  return { ...emptyDoc(), lists: Object.fromEntries(ids.map((id) => [id, list(id)])) };
}

function copy(doc: Doc, early = false): Copy {
  return { doc, early };
}

const ids = (c: Copy | null) =>
  alive(c?.doc.lists ?? {})
    .map((x) => x.id)
    .sort();

test("what another tab left is joined, never replaced", () => {
  const storage = memory();
  const a = new Stash(storage);
  const b = new Stash(storage);
  a.put(copy(docOf("a")));
  expect(ids(b.put(copy(docOf("b"))))).toEqual(["a", "b"]);
  expect(ids(readCopy(storage.getItem(KEY)))).toEqual(["a", "b"]);
});

test("what another tab left meanwhile comes in before the copy is removed", () => {
  const storage = memory();
  const a = new Stash(storage);
  const b = new Stash(storage);
  a.put(copy(docOf("a")));
  b.put(copy(docOf("b")));
  expect(ids(a.clear())).toEqual(["a", "b"]);
  expect(storage.data.has(KEY)).toBe(true);
  expect(a.clear()).toBeNull();
  expect(storage.data.has(KEY)).toBe(false);
});

test("a copy made before the notebook was read does not bring starter tags back", () => {
  const starter = (updatedAt: number) => ({
    ...list("starter-food", updatedAt),
    color: "ink" as const,
    icon: "",
  });
  const storage = memory();
  const early = copy({ ...docOf("new"), tags: { "starter-food": starter(0) } }, true);
  new Stash(storage).put(early);
  const found = new Stash(storage).first();
  expect(found?.early).toBe(true);
  // The stored notebook has no such tag any more.
  const joined = joinCopies(found as Copy, copy(docOf("old")));
  expect(ids(joined)).toEqual(["new", "old"]);
  expect(joined.doc.tags).toEqual({});
  expect(joined.early).toBe(false);
  // The owner's own change to a starter tag stays.
  const renamed = copy({ ...emptyDoc(), tags: { "starter-food": starter(7) } }, true);
  expect(Object.keys(joinCopies(renamed, copy(docOf("old"))).doc.tags)).toEqual(["starter-food"]);
});

test("a copy that cannot be read is set aside, and one that is known is not joined again", () => {
  const storage = memory("{broken");
  const s = new Stash(storage);
  expect(s.first()).toBeNull();
  expect(s.clear()).toBeNull();
  expect(storage.getItem(KEY)).toBe("{broken");
  const mine = copy(docOf("a"));
  expect(s.put(mine).doc).toBe(mine.doc);
  expect(storage.getItem(`${KEY}:unreadable`)).toBe("{broken");
  expect(s.put(mine).doc).toBe(mine.doc);
});

test("a storage whose very access throws holds nothing", () => {
  const refuse = () => {
    throw new DOMException("Denied", "SecurityError");
  };
  const s = new Stash({ getItem: refuse, setItem: refuse, removeItem: refuse });
  expect(s.first()).toBeNull();
  expect(s.clear()).toBeNull();
  expect(() => s.put(copy(docOf("a")))).toThrow();
});
