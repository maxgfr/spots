import { afterEach, expect, test } from "bun:test";
import { emptyDoc } from "../store/model";
import {
  addList,
  addPlace,
  addTag,
  deleteList,
  deleteTag,
  places,
  replaceDoc,
  restoreTag,
} from "../store/store";
import { filterListId, filterTagIds, passesFilters } from "./state";

afterEach(() => {
  filterTagIds.value = [];
  filterListId.value = null;
  replaceDoc(emptyDoc());
});

const place = (name: string, tagIds: string[]) =>
  addPlace({ name, address: "", lat: 0, lng: 1, note: "", tagIds, listIds: [], state: "try" });
const shown = () =>
  places.value
    .filter(passesFilters)
    .map((p) => p.name)
    .sort();

test("a filter whose tag or list was deleted hides nothing: no button is left to remove it", () => {
  const tag = addTag({ name: "Ramen", color: "plum", icon: "utensils" });
  const list = addList({ name: "Tokyo" });
  place("Ichiran", [tag.id]);
  place("Museum", []);
  filterTagIds.value = [tag.id];
  expect(shown()).toEqual(["Ichiran"]);
  deleteTag(tag.id);
  expect(shown()).toEqual(["Ichiran", "Museum"]);
  // Back with the tag.
  restoreTag(tag);
  expect(shown()).toEqual(["Ichiran"]);
  filterTagIds.value = [];
  filterListId.value = list.id;
  expect(shown()).toEqual([]);
  deleteList(list.id);
  expect(shown()).toEqual(["Ichiran", "Museum"]);
});
