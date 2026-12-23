import { expect, test } from "bun:test";
import { iconSvg } from "./icons";

test("a glyph name from a shared link that is not one draws the plain pin", () => {
  const pin = iconSvg("pin-of-no-kind", "#000000", 24);
  for (const name of ["constructor", "toString", "__proto__", ""]) {
    expect(iconSvg(name, "#000000", 24)).toBe(pin);
  }
  expect(iconSvg("coffee", "#000000", 24)).not.toBe(pin);
});
