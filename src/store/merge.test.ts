import { describe, expect, test } from "bun:test";
import {
  holdsAll,
  merge,
  mergeEdits,
  normalizeDoc,
  normalizeRating,
  sameDoc,
  unknownIn,
  withUnknown,
} from "./merge";
import type { Doc, Place, Tag } from "./model";
import { emptyDoc, tombstone } from "./model";

function place(id: string, updatedAt: number, extra: Partial<Place> = {}): Place {
  return {
    id,
    name: `Place ${id}`,
    address: "",
    lat: 48.87,
    lng: 2.37,
    note: "",
    tagIds: [],
    listIds: [],
    state: "try",
    createdAt: 1,
    updatedAt,
    ...extra,
  };
}

function docOf(...places: Place[]): Doc {
  const doc = emptyDoc();
  for (const p of places) doc.places[p.id] = p;
  return doc;
}

describe("merge", () => {
  test("unions records by id", () => {
    const merged = merge(docOf(place("a", 1)), docOf(place("b", 1)));
    expect(Object.keys(merged.places).sort()).toEqual(["a", "b"]);
  });

  test("keeps the most recent version on conflict", () => {
    const a = docOf(place("x", 10, { name: "old" }));
    const b = docOf(place("x", 20, { name: "new" }));
    expect(merge(a, b).places.x?.name).toBe("new");
    expect(merge(b, a).places.x?.name).toBe("new");
  });

  test("breaks ties deterministically", () => {
    const a = docOf(place("x", 10, { name: "alpha" }));
    const b = docOf(place("x", 10, { name: "beta" }));
    expect(merge(a, b).places.x?.name).toBe(merge(b, a).places.x?.name ?? "");
  });

  test("a newer tombstone wins", () => {
    const live = docOf(place("x", 10));
    const dead = docOf(place("x", 20, { deletedAt: 20 }));
    expect(merge(live, dead).places.x?.deletedAt).toBe(20);
    expect(merge(dead, live).places.x?.deletedAt).toBe(20);
  });

  test("an older tombstone loses to a later edit", () => {
    const dead = docOf(place("x", 10, { deletedAt: 10 }));
    const edited = docOf(place("x", 20, { name: "revived" }));
    expect(merge(dead, edited).places.x?.deletedAt).toBeUndefined();
    expect(merge(edited, dead).places.x?.name).toBe("revived");
  });

  test("does not mutate its inputs", () => {
    const a = docOf(place("x", 10));
    const b = docOf(place("x", 20), place("y", 1));
    const before = JSON.stringify([a, b]);
    merge(a, b);
    expect(JSON.stringify([a, b])).toBe(before);
  });
});

/** A small deterministic PRNG (mulberry32). */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomDoc(next: () => number): Doc {
  const doc = emptyDoc();
  const ids = ["a", "b", "c", "d", "e"];
  const int = (n: number) => Math.floor(next() * n);
  for (const id of ids) {
    if (next() < 0.4) continue;
    const updatedAt = int(4);
    const p = place(id, updatedAt, { name: ["x", "y", "z"][int(3)] ?? "x" });
    if (next() < 0.3) p.deletedAt = updatedAt;
    doc.places[id] = p;
  }
  for (const id of ids.slice(0, 3)) {
    if (next() < 0.5) continue;
    const tag: Tag = {
      id,
      name: ["food", "bar"][int(2)] ?? "food",
      color: "ink",
      icon: "",
      createdAt: 0,
      updatedAt: int(3),
    };
    doc.tags[id] = tag;
  }
  return doc;
}

describe("merge laws (seeded fuzz)", () => {
  const next = rng(42);
  const cases = Array.from({ length: 300 }, () => [
    randomDoc(next),
    randomDoc(next),
    randomDoc(next),
  ]);

  test("commutative", () => {
    for (const [a, b] of cases) {
      if (!a || !b) continue;
      expect(sameDoc(merge(a, b), merge(b, a))).toBe(true);
    }
  });

  test("associative", () => {
    for (const [a, b, c] of cases) {
      if (!a || !b || !c) continue;
      expect(sameDoc(merge(merge(a, b), c), merge(a, merge(b, c)))).toBe(true);
    }
  });

  test("idempotent", () => {
    for (const [a, b] of cases) {
      if (!a || !b) continue;
      expect(sameDoc(merge(a, a), a)).toBe(true);
      const ab = merge(a, b);
      expect(sameDoc(merge(ab, b), ab)).toBe(true);
    }
  });
});

describe("holdsAll", () => {
  test("tells a notebook read whole from one that lost records", () => {
    const whole = docOf(place("a", 1), place("b", 2));
    expect(holdsAll(whole, JSON.parse(JSON.stringify(whole)))).toBe(true);
    const damaged = { ...whole, places: { ...whole.places, b: { id: "b", name: "No position" } } };
    const read = normalizeDoc(damaged);
    expect(read && holdsAll(read, damaged)).toBe(false);
    expect(read && holdsAll(read, null)).toBe(false);
  });
});

describe("what a later version stored", () => {
  const raw = {
    version: 1,
    places: {
      a: { ...place("a", 5), state: "wishlist", opensAt: "9:00" },
      b: { ...place("b", 5), source: "camera" },
      c: place("c", 5),
    },
    tags: {},
    lists: {},
    routes: { r: { id: "r" } },
  };
  const read = normalizeDoc(raw) as Doc;
  const unknown = unknownIn(raw, read);

  test("is told from what this one keeps whole, or cleans up", () => {
    expect([...unknown.records.keys()]).toEqual(["places/a", "places/b"]);
    const legacy = {
      version: 1,
      places: {
        // What this version makes of its own: nothing is lost that it knows how to use.
        a: { ...place("a", 5), url: "geo:1,2", rating: 4.3, tagIds: ["t", "t"], lat: 91 },
        // Deleted by an earlier version, which kept all of it.
        b: { ...place("b", 5), deletedAt: 5, state: "visited" },
      },
      tags: { t: { id: "t", name: "Ramen", color: "rose", icon: "pin", updatedAt: 1 } },
    };
    const none = unknownIn(legacy, normalizeDoc(legacy) as Doc);
    expect(none.records.size).toBe(0);
    expect(none.rest).toEqual({});
  });

  test("goes back as it was, under what is changed here", () => {
    expect(JSON.parse(JSON.stringify(withUnknown(read, unknown)))).toEqual(raw);
    const a = { ...(read.places.a as Place), note: "Terrace", updatedAt: 9 };
    const { b: _gone, ...rest } = read.places;
    const back = withUnknown({ ...read, places: { ...rest, a } }, unknown) as unknown as typeof raw;
    expect(back.places.a).toEqual({ ...raw.places.a, note: "Terrace", updatedAt: 9 });
    expect(back.places.b).toBeUndefined();
    expect(back.routes).toEqual(raw.routes);
    // The state is chosen anew here: that is one this version knows.
    const chosen = { ...(read.places.a as Place), state: "visited" as const };
    expect(withUnknown({ ...read, places: { a: chosen } }, unknown).places.a?.state).toBe(
      "visited",
    );
    // A deletion leaves nothing of it.
    const gone = tombstone(read.places.a as Place, 9, 9);
    expect(withUnknown({ ...read, places: { a: gone } }, unknown).places.a).toEqual(gone);
  });
});

describe("mergeEdits", () => {
  const base = docOf(place("a", 1), place("b", 1), place("c", 1));

  test("puts together what two tabs changed since the notebook they both knew", () => {
    const mine = docOf(place("a", 9, { note: "Terrace" }), place("b", 1), place("c", 7));
    const other = docOf(
      place("a", 5, { address: "Rue Alibert", lat: 48.9 }),
      place("b", 5, { name: "New" }),
      tombstone(place("c", 1), 8, 8),
    );
    const out = mergeEdits(base, mine, other);
    expect(out.places.a).toEqual(
      place("a", 10, { note: "Terrace", address: "Rue Alibert", lat: 48.9 }),
    );
    expect(out.places.b?.name).toBe("New");
    expect(out.places.c?.deletedAt).toBe(8);
    // The same field: the later one, as anywhere else.
    const both = mergeEdits(
      base,
      docOf(place("a", 9, { note: "Mine", state: "visited" })),
      docOf(place("a", 11, { note: "Other" })),
    );
    expect(both.places.a).toMatchObject({ note: "Other", state: "visited", updatedAt: 12 });
  });

  test("is the plain merge without that notebook", () => {
    const [mine, other] = [docOf(place("a", 9)), docOf(place("a", 5, { note: "x" }))];
    expect(mergeEdits(null, mine, other)).toEqual(merge(mine, other));
  });
});

describe("sameDoc", () => {
  test("ignores key order", () => {
    const a = docOf(place("a", 1), place("b", 2));
    const b = docOf(place("b", 2), place("a", 1));
    expect(sameDoc(a, b)).toBe(true);
    expect(sameDoc(a, docOf(place("a", 1)))).toBe(false);
  });
});

describe("normalizeDoc", () => {
  test("rejects what is not a doc", () => {
    expect(normalizeDoc(null)).toBeNull();
    expect(normalizeDoc("doc")).toBeNull();
    expect(normalizeDoc([])).toBeNull();
    expect(normalizeDoc({ hello: 1 })).toBeNull();
    expect(normalizeDoc({ version: 2, places: {} })).toBeNull();
  });

  test("fills missing collections", () => {
    expect(normalizeDoc({ version: 1 })).toEqual(emptyDoc());
    expect(normalizeDoc({ places: {} })).toEqual(emptyDoc());
  });

  test("keeps a valid doc as is", () => {
    const doc = docOf(place("a", 1, { url: "https://example.com", source: "map" }));
    doc.tags.t = {
      id: "t",
      name: "Food",
      color: "cobalt",
      icon: "fork",
      createdAt: 1,
      updatedAt: 2,
    };
    doc.lists.l = { id: "l", name: "Paris", description: "", createdAt: 1, updatedAt: 1 };
    expect(normalizeDoc(JSON.parse(JSON.stringify(doc)))).toEqual(doc);
  });

  test("drops malformed records and coerces fields", () => {
    const doc = normalizeDoc({
      version: 1,
      places: {
        ok: {
          id: "ok",
          name: "Bar",
          lat: 123,
          lng: -500,
          state: "loved",
          tagIds: ["t", 3, "t"],
          url: "javascript:alert(1)",
          source: "nowhere",
          updatedAt: 5,
        },
        nan: { id: "nan", name: "x", lat: Number.NaN, lng: 2 },
        str: { id: "str", name: "x", lat: "48", lng: 2 },
        junk: 42,
      },
      tags: { t: { id: "t", name: "Food", color: "pink" } },
      lists: "nope",
    });
    expect(doc).not.toBeNull();
    expect(Object.keys(doc?.places ?? {})).toEqual(["ok"]);
    const p = doc?.places.ok;
    expect(p?.lat).toBe(90);
    expect(p?.lng).toBe(-180);
    expect(p?.state).toBe("try");
    expect(p?.tagIds).toEqual(["t"]);
    expect(p?.listIds).toEqual([]);
    expect(p?.address).toBe("");
    expect(p?.createdAt).toBe(5);
    expect(p && "url" in p).toBe(false);
    expect(p && "source" in p).toBe(false);
    expect(doc?.tags.t?.color).toBe("ink");
    expect(doc?.tags.t?.icon).toBe("");
    expect(doc?.lists).toEqual({});
  });

  test("empties the deleted records an earlier version kept whole", () => {
    const whole = docOf(place("x", 20, { deletedAt: 10, note: "Door code", rating: 4 }));
    const text = JSON.stringify(whole);
    const read = normalizeDoc(JSON.parse(text)) as Doc;
    expect(JSON.stringify(read)).not.toMatch(/Door code|Place x|48\.87|rating/);
    expect(read.places.x?.deletedAt).toBe(10);
    // The emptied record wins over the whole one, whoever holds it, and does not move any more.
    expect(merge(whole, read)).toEqual(read);
    expect(merge(read, whole)).toEqual(read);
    expect(normalizeDoc(JSON.parse(JSON.stringify(read)))).toEqual(read);
    expect(normalizeDoc(JSON.parse(text))).toEqual(read);
  });

  test("uses the key when the id is missing", () => {
    const doc = normalizeDoc({ lists: { l1: { name: "Paris" } } });
    expect(doc?.lists.l1?.id).toBe("l1");
  });
});

describe("normalizeRating", () => {
  test("rounds to the nearest half and clamps into [0.5, 5]", () => {
    expect(normalizeRating(3.5)).toBe(3.5);
    expect(normalizeRating(4)).toBe(4);
    expect(normalizeRating(3.74)).toBe(3.5);
    expect(normalizeRating(3.76)).toBe(4);
    expect(normalizeRating(0.1)).toBe(0.5);
    expect(normalizeRating(9)).toBe(5);
  });

  test("leaves out what is not a rating", () => {
    expect(normalizeRating(0)).toBeUndefined();
    expect(normalizeRating(-2)).toBeUndefined();
    expect(normalizeRating(Number.NaN)).toBeUndefined();
    expect(normalizeRating(Number.POSITIVE_INFINITY)).toBeUndefined();
    expect(normalizeRating("4")).toBeUndefined();
    expect(normalizeRating(null)).toBeUndefined();
    expect(normalizeRating(undefined)).toBeUndefined();
  });

  test("is kept on a place, and dropped when invalid", () => {
    const doc = normalizeDoc({
      places: {
        a: { id: "a", name: "A", lat: 1, lng: 2, rating: 4.5, source: "mapstr" },
        b: { id: "b", name: "B", lat: 1, lng: 2, rating: "five" },
      },
    });
    expect(doc?.places.a?.rating).toBe(4.5);
    expect(doc?.places.a?.source).toBe("mapstr");
    expect(doc?.places.b && "rating" in doc.places.b).toBe(false);
  });
});
