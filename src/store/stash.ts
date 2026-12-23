/**
 * The copy of the notebook in localStorage: where it goes when IndexedDB refuses a write, and when
 * a page closes with a write in flight or before the stored notebook was even read. Every tab
 * shares it, so it is always joined with what is there, never written over.
 */
import { merge, normalizeDoc, sameDoc } from "./merge";
import type { Doc } from "./model";

/** Where the notebook lived before IndexedDB. */
export const KEY = "spots:v1";

/**
 * A copy of the notebook. `early` when it was made without knowing the stored one: its starter
 * tags then say nothing (the person may have renamed or deleted theirs).
 */
export interface Copy {
  doc: Doc;
  early: boolean;
}

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function writeCopy(c: Copy): string {
  return JSON.stringify(c.early ? { ...c.doc, early: true } : c.doc);
}

/** The copy in a text made by `writeCopy` (or by a version before it); null when it is not one. */
export function readCopy(text: string | null): Copy | null {
  if (!text) return null;
  try {
    const raw = JSON.parse(text);
    const doc = normalizeDoc(raw);
    return doc && { doc, early: raw.early === true };
  } catch {
    return null;
  }
}

/** A doc without the starter tags nobody touched. */
function withoutStarters(c: Copy): Doc {
  if (!c.early) return c.doc;
  const tags = Object.fromEntries(Object.entries(c.doc.tags).filter(([, t]) => t.updatedAt > 0));
  return { ...c.doc, tags };
}

/** Two copies as one. The same object as `mine` when the other brings nothing. */
export function joinCopies(mine: Copy, other: Copy): Copy {
  const early = mine.early && other.early;
  const doc = early
    ? merge(mine.doc, other.doc)
    : merge(withoutStarters(mine), withoutStarters(other));
  return { doc: sameDoc(doc, mine.doc) ? mine.doc : doc, early };
}

/** This tab's access to the shared copy. */
export class Stash {
  /** The copy as this tab last read or wrote it: anything else there is another tab's. */
  private known: string | null;

  constructor(private readonly storage: Store) {
    this.known = this.raw();
  }

  private raw(): string | null {
    try {
      return this.storage.getItem(KEY);
    } catch {
      return null;
    }
  }

  /** The copy as it was found when the page opened. */
  first(): Copy | null {
    return readCopy(this.known);
  }

  /** What another tab left there since, if anything. */
  other(): Copy | null {
    const raw = this.raw();
    return raw === this.known ? null : readCopy(raw);
  }

  /** Keeps `mine`, joined with what another tab left; resolves to both. Throws when refused. */
  put(mine: Copy): Copy {
    const other = this.other();
    const kept = other ? joinCopies(mine, other) : mine;
    const raw = this.raw();
    // Neither this tab's nor a notebook: set aside rather than lost.
    if (raw && !readCopy(raw)) this.storage.setItem(`${KEY}:unreadable`, raw);
    const text = writeCopy(kept);
    this.storage.setItem(KEY, text);
    this.known = text;
    return kept;
  }

  /**
   * Removes the copy once IndexedDB holds it. When another tab left something there meanwhile,
   * that is returned instead, to be joined and stored first.
   */
  clear(): Copy | null {
    const other = this.other();
    if (other) {
      this.known = this.raw();
      return other;
    }
    // Left alone when it cannot be read.
    if (readCopy(this.known)) {
      try {
        this.storage.removeItem(KEY);
      } catch {}
      this.known = null;
    }
    return null;
  }
}
