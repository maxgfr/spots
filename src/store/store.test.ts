import { expect, test } from "bun:test";
import { addPlace, deletePlace, doc, places, restorePlace } from "./store";

const input = {
  name: "Le Petit Cambodge",
  address: "",
  lat: 48.87,
  lng: 2.37,
  note: "",
  tagIds: [],
  listIds: [],
  state: "try" as const,
  source: "search" as const,
};

test("a place is deleted once: its undo brings back the place, not what is left of it", () => {
  const { id } = addPlace(input);
  const was = deletePlace(id);
  expect(was).toMatchObject(input);
  const gone = doc.value.places[id];
  expect(deletePlace(id)).toBeUndefined();
  expect(doc.value.places[id]).toBe(gone);
  if (was) restorePlace(was);
  expect(places.value[0]).toMatchObject(input);
});
