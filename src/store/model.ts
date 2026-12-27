/**
 * The notebook: places, tags and lists, each keyed by id. Every record carries
 * `updatedAt` (ms since epoch) and, once deleted, `deletedAt`: a deletion is a
 * tombstone kept for a while so that a sync does not bring the record back.
 */

/** How a place stands for its owner. Drawn by the shape of its label, never by colour. */
export type PlaceState = "try" | "visited" | "favorite";

/** Where a place came from. */
export type PlaceSource =
  "search" | "map" | "link" | "google" | "mapstr" | "ai" | "share" | "import";

export interface Place {
  id: string;
  name: string;
  address: string;
  lat: number;
  lng: number;
  note: string;
  tagIds: string[];
  listIds: string[];
  state: PlaceState;
  /** A link to the place: its website or the maps link it was pinned from. */
  url?: string;
  /** The owner's stars, from 0.5 to 5 by halves; absent when not rated. */
  rating?: number;
  source?: PlaceSource;
  createdAt: number;
  updatedAt: number;
  deletedAt?: number;
}

/** The label inks a tag can take. */
export const TAG_COLORS = [
  "vermilion",
  "cobalt",
  "mustard",
  "green",
  "plum",
  "teal",
  "rose",
  "ink",
] as const;
export type TagColor = (typeof TAG_COLORS)[number];

export interface Tag {
  id: string;
  name: string;
  color: TagColor;
  /** A key of TAG_ICONS (src/ui/icons.ts). */
  icon: string;
  createdAt: number;
  updatedAt: number;
  deletedAt?: number;
}

export interface List {
  id: string;
  name: string;
  description: string;
  createdAt: number;
  updatedAt: number;
  deletedAt?: number;
}

export interface Doc {
  version: 1;
  places: Record<string, Place>;
  tags: Record<string, Tag>;
  lists: Record<string, List>;
}

/** Any record of the notebook. */
export type Entry = Place | Tag | List;

export function emptyDoc(): Doc {
  return { version: 1, places: {}, tags: {}, lists: {} };
}

/**
 * The time of a change to `record`: now, but always after its last one. A record stamped by a
 * device whose clock runs ahead would otherwise win over every later edit, which would be undone
 * at the next sync, or by the next tab.
 */
export function stampAfter(record: { updatedAt: number } | undefined, now = Date.now()): number {
  return Math.max(now, (record?.updatedAt ?? 0) + 1);
}

/**
 * What is left of a deleted record: its id and its dates, which a sync needs to pass the deletion
 * on, and nothing of what it held. The other fields are blank rather than absent: earlier versions
 * drop a place without coordinates, and would then bring the deleted one back.
 */
export function tombstone<T extends Entry>(record: T, deletedAt: number, updatedAt: number): T {
  const blank =
    "lat" in record
      ? { name: "", address: "", lat: 0, lng: 0, note: "", tagIds: [], listIds: [], state: "try" }
      : "color" in record
        ? { name: "", color: "ink", icon: "" }
        : { name: "", description: "" };
  return { id: record.id, ...blank, createdAt: updatedAt, updatedAt, deletedAt } as unknown as T;
}

/**
 * The deletion of a record that the former sync had, kept with its date by every device that shares
 * the notebook: one that joins with an older copy would bring the record back. It is told by the half millisecond
 * of its `deletedAt`, a number like any other for the versions before.
 */
export function formerDeletion<T extends Entry>(record: T): T {
  const { deletedAt } = record;
  return deletedAt === undefined ? record : { ...record, deletedAt: Math.floor(deletedAt) + 0.5 };
}

export const isFormerDeletion = ({ deletedAt }: Entry): boolean =>
  deletedAt !== undefined && !Number.isInteger(deletedAt);

export function newId(): string {
  return crypto.randomUUID();
}

/** The records that are not deleted, in insertion order. */
export function alive<T extends Entry>(records: Record<string, T>): T[] {
  return Object.values(records).filter((r) => r.deletedAt === undefined);
}
