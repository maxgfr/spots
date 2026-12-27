import { describe, expect, test } from "bun:test";
import { merge } from "./merge";
import { alive, type Doc, emptyDoc, type Place, type Tag, tombstone } from "./model";
import { eraseAll, restoreBackup, undoErase } from "./reset";
import { starterDoc } from "./starter";

function sample(): Doc {
  const d = emptyDoc();
  d.places.p1 = {
    id: "p1",
    name: "Somewhere",
    address: "",
    lat: 48.8,
    lng: 2.3,
    note: "",
    tagIds: ["t1"],
    listIds: ["l1"],
    state: "try",
    createdAt: 1,
    updatedAt: 1,
  };
  d.places.gone = { ...d.places.p1, id: "gone", deletedAt: 2, updatedAt: 2 };
  d.tags.t1 = { id: "t1", name: "Mine", color: "teal", icon: "pin", createdAt: 1, updatedAt: 1 };
  d.lists.l1 = { id: "l1", name: "Trip", description: "", createdAt: 1, updatedAt: 1 };
  return d;
}

function starter(): Doc {
  const d = emptyDoc();
  d.tags.s1 = {
    id: "s1",
    name: "Food",
    color: "vermilion",
    icon: "utensils",
    createdAt: 0,
    updatedAt: 0,
  };
  return d;
}

describe("eraseAll", () => {
  test("deletes every record and brings the starter tags back", () => {
    const out = eraseAll(sample(), 100, starter());
    expect(alive(out.places)).toEqual([]);
    expect(alive(out.lists)).toEqual([]);
    expect(alive(out.tags).map((t) => t.id)).toEqual(["s1"]);
    expect(out.places.p1?.deletedAt).toBe(100);
    // An older tombstone keeps its own date.
    expect(out.places.gone?.deletedAt).toBe(2);
  });

  test("keeps the ids and the dates only, nothing of what was erased", () => {
    const before = sample();
    delete before.places.gone;
    before.places.p1 = {
      ...before.places.p1,
      note: "Door code",
      url: "https://a.example",
    } as Place;
    const text = JSON.stringify(eraseAll(before, 100, starter()));
    for (const s of ["Somewhere", "Door code", "a.example", "48.8", "Mine", "Trip"]) {
      expect(text.split(s)).toHaveLength(1);
    }
    // An earlier version drops a place without coordinates, and would bring the live one back.
    const p1 = JSON.parse(text).places.p1;
    expect([p1.lat, p1.lng]).toEqual([0, 0]);
  });

  test("wins over the copy a sync or another tab still holds", () => {
    const before = sample();
    const merged = merge(eraseAll(before, 100, starter()), before);
    expect(alive(merged.places)).toEqual([]);
    expect(alive(merged.tags).map((t) => t.id)).toEqual(["s1"]);
  });

  test("wins over records stamped by a clock that runs ahead, and so does its undo", () => {
    const before = sample();
    for (const r of [before.places.p1, before.tags.t1, before.lists.l1]) if (r) r.updatedAt = 5000;
    const erased = eraseAll(before, 100, starter());
    expect(alive(merge(erased, before).places)).toEqual([]);
    expect(alive(merge(erased, before).lists)).toEqual([]);
    const undone = merge(undoErase(erased, before, 200), erased);
    expect(alive(undone.places).map((p) => p.id)).toEqual(["p1"]);
  });
});

describe("restoreBackup", () => {
  test("brings back what was erased since, and keeps newer edits", () => {
    const backup = sample();
    const erased = eraseAll(sample(), 100, starter());
    const out = restoreBackup(erased, backup, 200);
    expect(alive(out.places).map((p) => p.id)).toEqual(["p1"]);
    expect(alive(out.lists).map((x) => x.id)).toEqual(["l1"]);
    expect(out.tags.t1?.deletedAt).toBeUndefined();
    // It also wins over the deletion another device still holds.
    expect(alive(merge(out, erased).places).map((p) => p.id)).toEqual(["p1"]);
    // Deleted in the backup itself: it stays deleted.
    expect(out.places.gone?.deletedAt).toBe(2);

    const edited = sample();
    if (edited.places.p1) edited.places.p1 = { ...edited.places.p1, name: "Newer", updatedAt: 50 };
    expect(restoreBackup(edited, backup, 200).places.p1?.name).toBe("Newer");
  });
});

describe("restoreBackup, after erasing everything", () => {
  test("the starter tags that came back give way to those of the backup", () => {
    const food = starterDoc().tags["starter-food"] as Tag;
    const drinks = starterDoc().tags["starter-drinks"] as Tag;
    const backup = starterDoc();
    backup.tags[food.id] = { ...food, name: "Bistros", updatedAt: 5 };
    backup.tags[drinks.id] = tombstone(drinks, 6, 6);
    const erased = eraseAll(backup, 100, starterDoc());
    const out = restoreBackup(erased, backup, 200);
    expect(out.tags[food.id]).toMatchObject({ name: "Bistros", updatedAt: 200 });
    expect(out.tags[drinks.id]?.deletedAt).toBe(6);
    expect(out.tags["starter-see"]?.name).toBe("To see");
    // It wins over the copy of another tab.
    expect(merge(out, erased).tags[food.id]?.name).toBe("Bistros");
    expect(merge(out, erased).tags[drinks.id]?.deletedAt).toBeDefined();

    // Without an erasure, the name that was given back is the later choice.
    const back = { ...food, updatedAt: 150 };
    const same = { ...backup, tags: { ...backup.tags, [food.id]: back } };
    expect(restoreBackup(same, backup, 200).tags[food.id]).toEqual(back);

    // Renamed here since: that is a choice too, and the later one.
    const renamed = { ...food, name: "Eat", updatedAt: 150 };
    const chosen = { ...erased, tags: { ...erased.tags, [food.id]: renamed } };
    expect(restoreBackup(chosen, backup, 200).tags[food.id]?.name).toBe("Eat");
  });
});

describe("undoErase", () => {
  test("brings back what was alive, and keeps what was added since", () => {
    const before = sample();
    const erased = eraseAll(before, 100, starter());
    erased.places.p2 = { ...(before.places.p1 as NonNullable<Doc["places"][string]>), id: "p2" };
    const out = undoErase(erased, before, 200);
    expect(
      alive(out.places)
        .map((p) => p.id)
        .sort(),
    ).toEqual(["p1", "p2"]);
    expect(out.places.p1?.updatedAt).toBe(200);
    expect(out.places.gone?.deletedAt).toBe(2);
    expect(alive(out.lists).map((x) => x.id)).toEqual(["l1"]);
    expect(
      alive(out.tags)
        .map((t) => t.id)
        .sort(),
    ).toEqual(["s1", "t1"]);
  });
});
