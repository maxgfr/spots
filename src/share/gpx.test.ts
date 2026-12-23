import { expect, test } from "bun:test";
import type { Place, Tag } from "../store/model";
import { gpxName, toGpx } from "./gpx";

const place = (over: Partial<Place>): Place => ({
  id: "p1",
  name: "Le Syndicat",
  address: "",
  lat: 48.8703,
  lng: 2.3555,
  note: "",
  tagIds: [],
  listIds: [],
  state: "try",
  createdAt: Date.UTC(2026, 11, 23, 10),
  updatedAt: 0,
  ...over,
});
const tag = (id: string, name: string, deletedAt?: number): Tag => ({
  id,
  name,
  color: "ink",
  icon: "",
  createdAt: 0,
  updatedAt: 0,
  ...(deletedAt ? { deletedAt } : {}),
});

test("a place is a waypoint with its address, note, link and tags", () => {
  const p = place({
    address: "51 rue du Faubourg Saint-Denis",
    note: "Try the punch",
    url: "https://example.org/?a=1&b=2",
    tagIds: ["bar", "gone"],
  });
  expect(toGpx("Bars", [p], { bar: tag("bar", "Bars"), gone: tag("gone", "", 5) })).toBe(
    `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="spots" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata><name>Bars</name></metadata>
  <wpt lat="48.8703" lon="2.3555">
    <time>2026-12-23T10:00:00.000Z</time>
    <name>Le Syndicat</name>
    <desc>51 rue du Faubourg Saint-Denis
Try the punch</desc>
    <link href="https://example.org/?a=1&amp;b=2"/>
    <type>Bars</type>
  </wpt>
</gpx>
`,
  );
});

test("what a name holds cannot break the file", () => {
  const out = toGpx("A & B", [place({ name: 'Chez <Léa> & "Co"\u0007', url: "javascript:x" })], {});
  expect(out).toContain("<name>Chez &lt;Léa&gt; &amp; &quot;Co&quot;</name>");
  expect(out).toContain("<name>A &amp; B</name>");
  expect(out).not.toContain("<link");
  expect(out).not.toContain("<desc>");
});

test("the file is named after the list", () => {
  expect(gpxName("Été à Lisbonne !")).toBe("ete-a-lisbonne.gpx");
  expect(gpxName("東京")).toBe("東京.gpx");
  expect(gpxName("…")).toBe("spots.gpx");
});
