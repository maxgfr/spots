import { describe, expect, test } from "bun:test";
import { type Doc, emptyDoc, type Place, type Tag, tombstone } from "../store/model";
import { eraseAll } from "../store/reset";
import { starterDoc } from "../store/store";
import { dateOf, isReadable, labelOf, mergeRecord, recordIn, toRecords } from "./records";

const place = (over: Partial<Place> = {}): Place => ({
  id: "a",
  name: "Le Petit Cambodge",
  address: "Rue Alibert",
  lat: 48.87,
  lng: 2.37,
  note: "",
  tagIds: ["starter-food"],
  listIds: [],
  state: "try",
  createdAt: 1,
  updatedAt: 10,
  ...over,
});
const KEY = "place/a";
const FOOD = "tag/starter-food";
const food = starterDoc().tags["starter-food"] as Tag;
const docOf = (over: Partial<Doc>): Doc => ({ ...emptyDoc(), ...over });

describe("the records of a notebook", () => {
  test("one per place, tag and list, without what was deleted", () => {
    const doc = docOf({
      places: { a: place(), b: tombstone(place({ id: "b" }), 20, 20) },
      tags: {
        t: { id: "t", name: "Ramen", color: "rose", icon: "pin", createdAt: 1, updatedAt: 1 },
      },
      lists: { l: { id: "l", name: "Lisbon", description: "", createdAt: 1, updatedAt: 1 } },
    });
    expect([...toRecords(doc).keys()]).toEqual(["place/a", "tag/t", "list/l"]);
    expect(recordIn(doc, "place/b")).toBeUndefined();
    expect(recordIn(doc, "route/a")).toBeUndefined();
  });

  test("a starter tag is sent once it was touched, or deleted", () => {
    expect(toRecords(starterDoc()).size).toBe(0);
    const renamed = { ...food, name: "Eat", updatedAt: 5 };
    const gone = tombstone(food, 5, 5);
    expect(recordIn(docOf({ tags: { [food.id]: renamed } }), FOOD)).toEqual(renamed);
    expect(recordIn(docOf({ tags: { [food.id]: gone } }), FOOD)).toEqual(gone);
  });

  test("one that this version would not keep whole is not readable", () => {
    expect(isReadable(KEY, place())).toBe(true);
    expect(isReadable(KEY, { ...place(), opensAt: "9:00" })).toBe(false);
    expect(isReadable(KEY, { ...place(), state: "closed" })).toBe(false);
    expect(isReadable(KEY, { ...place(), lat: "48" })).toBe(false);
    expect(isReadable("place/b", place())).toBe(false);
    expect(isReadable("route/a", place())).toBe(false);
    expect(isReadable(KEY, tombstone(place(), 20, 20))).toBe(false);
    expect(isReadable(FOOD, tombstone(food, 20, 20))).toBe(true);
    // It is more recent than any here, and left where it is.
    expect(dateOf(KEY, { ...place(), opensAt: "9:00" })).toBeGreaterThan(Date.now());
  });

  test("are called by their name", () => {
    expect(labelOf(KEY, place())).toBe("Le Petit Cambodge");
    expect(labelOf(KEY, place({ name: "" }))).toBe("Rue Alibert");
    expect(labelOf(FOOD, tombstone(food, 20, 20))).toBe("Deleted tag");
  });
});

describe("one place edited on two devices", () => {
  const base = place();
  const merge = (mine: Partial<Place>, theirs: Partial<Place>) => {
    const [m, t] = [place({ updatedAt: 20, ...mine }), place({ updatedAt: 30, ...theirs })];
    const merged = mergeRecord(KEY, base, m, t);
    // Whichever device works it out.
    expect(mergeRecord(KEY, base, t, m)).toEqual(merged);
    return merged;
  };

  test("keeps the edits of both", () => {
    expect(merge({ note: "Terrace" }, { state: "visited", rating: 4 })).toEqual(
      place({ note: "Terrace", state: "visited", rating: 4, updatedAt: 31 }),
    );
    expect(merge({ lat: 48.9 }, { name: "Cambodge" })).toMatchObject({ lat: 48.9, lng: 2.37 });
  });

  test("puts tags and lists together one by one", () => {
    expect(
      merge(
        { tagIds: ["starter-food", "ramen"], listIds: ["paris"] },
        { tagIds: ["late"], listIds: ["friends"] },
      ),
    ).toMatchObject({ tagIds: ["late", "ramen"], listIds: ["friends", "paris"] });
  });

  test("decides nothing when both changed the same thing", () => {
    expect(merge({ note: "Terrace" }, { note: "Closed on Monday" })).toBeUndefined();
    // A position is one thing: half of each would be a third place.
    expect(merge({ lat: 48.9 }, { lng: 2.4 })).toBeUndefined();
  });

  test("the same content is one version, the later", () => {
    expect(merge({ note: "Terrace" }, { note: "Terrace" })?.updatedAt).toBe(30);
  });

  test("without a version in common, the later one holds only for edits of the former sync", () => {
    const [m, t] = [place({ note: "A", updatedAt: 20 }), place({ note: "B", updatedAt: 30 })];
    expect(mergeRecord(KEY, undefined, m, t)).toBeUndefined();
    expect(mergeRecord(KEY, undefined, m, t, 15)).toBeUndefined();
    expect(mergeRecord(KEY, undefined, m, t, 25)).toEqual(t);
    expect(mergeRecord(KEY, undefined, t, m, 25)).toEqual(t);
  });

  test("one from a later version is left alone", () => {
    expect(
      mergeRecord(KEY, base, place({ note: "A" }), { ...place(), opensAt: 9 }),
    ).toBeUndefined();
  });
});

describe("a starter tag on two devices", () => {
  const renamed = { ...food, name: "Eat", updatedAt: 5 };
  const gone = tombstone(food, 9, 9);

  test("the one that comes back after an erasure gives way", () => {
    const erased = eraseAll(emptyDoc(), 1000, starterDoc()).tags[food.id];
    expect(mergeRecord(FOOD, undefined, erased, renamed)).toEqual(renamed);
    expect(mergeRecord(FOOD, undefined, erased, gone)).toEqual(gone);
    // Its name in the other language is no choice either.
    expect(
      mergeRecord(FOOD, undefined, renamed, { ...food, name: "Resto", updatedAt: 99 }),
    ).toEqual(renamed);
  });

  test("removed on both, it stays removed; edited on one, it stays", () => {
    const later = tombstone(food, 12, 12);
    expect(mergeRecord(FOOD, undefined, gone, later)).toEqual(later);
    expect(mergeRecord(FOOD, food, gone, renamed)).toEqual({ ...renamed, updatedAt: 10 });
  });
});
