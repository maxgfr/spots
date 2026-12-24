import { afterAll, beforeAll, expect, test } from "bun:test";
import type { GeoResult } from "../geo/geocode";

const real = {
  window: globalThis.window,
  document: globalThis.document,
  localStorage: globalThis.localStorage,
  history: globalThis.history,
  location: globalThis.location,
};
let pinPoint: typeof import("./pin").pinPoint;
let draft: typeof import("./state").draft;

beforeAll(async () => {
  Object.assign(globalThis, {
    window: { addEventListener() {} },
    document: { documentElement: { dataset: {} } },
    localStorage: { getItem: () => null, setItem() {} },
    history: { state: null, replaceState() {}, pushState() {} },
    location: { hash: "" },
  });
  ({ pinPoint } = await import("./pin"));
  ({ draft } = await import("./state"));
});
afterAll(() => void Object.assign(globalThis, real));

/** A lookup that answers when told to. */
function lookup() {
  let answer: (found: GeoResult | null) => void = () => {};
  let fail: (err: Error) => void = () => {};
  const look = () =>
    new Promise<GeoResult | null>((ok, ko) => {
      answer = ok;
      fail = ko;
    });
  return { look, answer: (r: GeoResult | null) => answer(r), fail: () => fail(new Error("down")) };
}
const cafe = { name: "Café", address: "1 Main Street", lat: 48, lng: 2 } as GeoResult;

test("a lookup that fails late leaves the place started since alone", async () => {
  const [first, second] = [lookup(), lookup()];
  const one = pinPoint(1, 47, first.look);
  const two = pinPoint(2, 48, second.look);
  first.fail();
  await one;
  expect(draft.value).toMatchObject({ lng: 2, resolving: true });
  second.answer(cafe);
  await two;
  expect(draft.value).toMatchObject({ name: "Café", resolving: false });
});

test("a failed lookup ends the search of its own place", async () => {
  const { look, fail } = lookup();
  const done = pinPoint(2, 48, look);
  fail();
  await done;
  expect(draft.value).toMatchObject({ name: "", address: "", resolving: false });
});

test("a pin dragged during the lookup is not searched for ever, nor given the old address", async () => {
  const { look, answer } = lookup();
  const done = pinPoint(2, 48, look);
  if (draft.value) draft.value = { ...draft.value, lng: 3 };
  answer(cafe);
  await done;
  expect(draft.value).toMatchObject({ lng: 3, address: "", resolving: false });
});
