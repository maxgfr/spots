/**
 * Reading a Google Takeout export: "Saved Places.json" (a GeoJSON FeatureCollection, in its
 * current and its older shape) and the CSV files of saved lists ("Want to go.csv"...). Places
 * come out without ids or tags; those whose position is unknown have no lat/lng and need to be
 * geocoded from their name and address.
 *
 * TakeoutPlace is also what other importers (Mapstr) produce, with the fields Google lacks.
 */

import { parseMapLink } from "../geo/links";
import type { PlaceState, TagColor } from "../store/model";
import { parseCsv } from "./csv";

/** A tag an imported place carries, matched by name or created at import. */
export interface ImportedTag {
  name: string;
  color: TagColor;
  /** A key of TAG_ICONS. */
  icon: string;
}

export interface TakeoutPlace {
  name: string;
  address: string;
  lat?: number;
  lng?: number;
  note: string;
  url?: string;
  tags?: ImportedTag[];
  /** Stars, 0.5 to 5 by halves. */
  rating?: number;
  /** When the place was saved, in ms since epoch. */
  createdAt?: number;
  /** The place's own state, over the batch's. */
  state?: PlaceState;
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** A trimmed string, or "" when the value is not one. */
export function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** A finite number, from a number or a numeric string. */
export function num(value: unknown): number | undefined {
  const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) ? n : undefined;
}

/** A position when both values are valid coordinates (0, 0 counts as missing). */
export function coords(lat: unknown, lng: unknown): { lat: number; lng: number } | undefined {
  const la = num(lat);
  const ln = num(lng);
  if (la === undefined || ln === undefined) return undefined;
  if (la === 0 && ln === 0) return undefined;
  if (Math.abs(la) > 90 || Math.abs(ln) > 180) return undefined;
  return { lat: la, lng: ln };
}

function joinNotes(...notes: string[]): string {
  return notes.filter((n) => n !== "").join("\n");
}

function place(
  name: string,
  address: string,
  note: string,
  url: string,
  position: { lat: number; lng: number } | undefined,
): TakeoutPlace {
  const out: TakeoutPlace = { name, address, note };
  if (url !== "") out.url = url;
  if (position) {
    out.lat = position.lat;
    out.lng = position.lng;
  }
  return out;
}

function fromFeature(feature: unknown): TakeoutPlace | null {
  if (!isObject(feature)) return null;
  const props = isObject(feature.properties) ? feature.properties : {};
  const geometry = isObject(feature.geometry) ? feature.geometry : {};
  // Newer exports: properties.location; older ones: properties.Location.
  const location = isObject(props.location) ? props.location : {};
  const oldLocation = isObject(props.Location) ? props.Location : {};
  const geo = isObject(oldLocation["Geo Coordinates"]) ? oldLocation["Geo Coordinates"] : {};

  const url = text(props.google_maps_url) || text(props["Google Maps URL"]);
  const address = text(location.address) || text(oldLocation.Address);
  const note = text(props.Comment) || text(props.comment);

  const [lng, lat] = Array.isArray(geometry.coordinates) ? geometry.coordinates : [];
  const link = url ? parseMapLink(url) : null;
  const position =
    coords(lat, lng) ??
    coords(geo.Latitude, geo.Longitude) ??
    (link?.lat !== undefined && link.lng !== undefined
      ? { lat: link.lat, lng: link.lng }
      : undefined);

  const name =
    text(location.name) ||
    text(props.Title) ||
    text(oldLocation["Business Name"]) ||
    link?.name ||
    address ||
    link?.query ||
    (position ? `${position.lat.toFixed(5)}, ${position.lng.toFixed(5)}` : "");
  if (name === "") return null;
  return place(name, address, note, url, position);
}

/** The places of a Takeout "Saved Places.json" (current or older format). */
export function parseSavedPlaces(json: unknown): TakeoutPlace[] {
  if (!isObject(json) || !Array.isArray(json.features)) return [];
  const out: TakeoutPlace[] = [];
  for (const feature of json.features) {
    const p = fromFeature(feature);
    if (p) out.push(p);
  }
  return out;
}

/**
 * The places of a Takeout saved list CSV: Title, Note, URL, [Tags,] Comment. Google writes these
 * names in the account's language ("Titre,Note,URL,Tags,Commentaire"), all but URL, so the others
 * are taken from their place around it. A list with a description has it above the header.
 */
export function parseSavedListCsv(csv: string): TakeoutPlace[] {
  const rows = parseCsv(csv).filter((row) => row.some((cell) => cell.trim() !== ""));
  const names = rows.slice(0, 10).map((row) => row.map((h) => h.trim().toLowerCase()));
  const at = names.findIndex((row) => row.includes("title") || row[2] === "url");
  const columns = names[at];
  if (!columns) return [];
  rows.splice(0, at + 1);
  const localized = !columns.includes("title");
  const title = localized ? 0 : columns.indexOf("title");
  const noteCol = localized ? 1 : columns.indexOf("note");
  const urlCol = columns.indexOf("url");
  const commentCol = localized ? columns.length - 1 : columns.indexOf("comment");
  const cell = (row: string[], index: number) => (index < 0 ? "" : text(row[index]));

  const out: TakeoutPlace[] = [];
  for (const row of rows) {
    const name = cell(row, title);
    if (name === "") continue;
    const url = cell(row, urlCol);
    const link = url ? parseMapLink(url) : null;
    const position =
      link?.lat !== undefined && link.lng !== undefined
        ? { lat: link.lat, lng: link.lng }
        : undefined;
    const note = joinNotes(cell(row, noteCol), commentCol === urlCol ? "" : cell(row, commentCol));
    out.push(place(name, "", note, url, position));
  }
  return out;
}

/** The list name for an exported file: "Takeout/Saved/Want to go.csv" gives "Want to go". */
export function listNameFromFile(fileName: string): string {
  const base = fileName.split(/[/\\]/).pop() ?? "";
  return base.replace(/\.[^.]+$/, "").trim() || base.trim();
}
