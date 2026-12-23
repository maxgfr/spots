/** Places as GPX waypoints: the file that map apps (Organic Maps, OsmAnd, a GPS…) open. */
import type { Doc, Place } from "../store/model";

const ENTITIES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };

/** Text for XML 1.0, which refuses control characters even when they are escaped. */
function xml(text: string): string {
  return (
    text
      // biome-ignore lint/suspicious/noControlCharactersInRegex: they are what must go
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "")
      .replace(/\p{Surrogate}/gu, "\ufffd")
      .replace(/[&<>"]/g, (c) => ENTITIES[c] ?? c)
  );
}

function waypoint(p: Place, tags: Doc["tags"]): string {
  const about = [p.address, p.note].filter((s) => s.trim()).join("\n");
  const type = p.tagIds
    .map((id) => tags[id])
    .filter((t) => t && t.deletedAt === undefined)
    .map((t) => t?.name)
    .join(", ");
  // The order of the elements is part of the format.
  return [
    `  <wpt lat="${p.lat}" lon="${p.lng}">`,
    `    <time>${new Date(p.createdAt).toISOString()}</time>`,
    `    <name>${xml(p.name)}</name>`,
    about && `    <desc>${xml(about)}</desc>`,
    p.url && /^https?:\/\//i.test(p.url) && `    <link href="${xml(p.url)}"/>`,
    type && `    <type>${xml(type)}</type>`,
    "  </wpt>",
  ]
    .filter(Boolean)
    .join("\n");
}

export function toGpx(title: string, places: readonly Place[], tags: Doc["tags"]): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<gpx version="1.1" creator="spots" xmlns="http://www.topografix.com/GPX/1/1">',
    `  <metadata><name>${xml(title)}</name></metadata>`,
    ...places.map((p) => waypoint(p, tags)),
    "</gpx>",
    "",
  ].join("\n");
}

/** "Lisbon in May" → "lisbon-in-may.gpx" */
export function gpxName(title: string): string {
  const slug = title
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return `${slug || "spots"}.gpx`;
}
