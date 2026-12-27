/**
 * The notebook on a storage that belongs to the person (GitHub, GitLab, Codeberg, S3, WebDAV or a
 * folder), with localkeep, which encrypts it end to end.
 *
 * It writes as one more tab would: the pages that are open hear of it the same way, and put it
 * together with what is on screen.
 */
import { signal } from "@preact/signals";
import { type Adapter, createKeep, KeepError, type KeepState } from "localkeep";
import { type Doc, type Entry, stampAfter, tombstone } from "../store/model";
import { changeStored, readStored, starterDoc } from "../store/store";
import { moved, staysDeleted } from "./moved";
import {
  dateOf,
  isReadable,
  isStarter,
  labelOf,
  mergeRecord,
  recordIn,
  sameRecord,
  toRecords,
  whereIs,
} from "./records";
import { syncStatus } from "./switch";

export { mountPanel } from "localkeep/panel";

/** What came and this version cannot keep whole. For one sync: the next may bring what it can. */
const refused = new Set<string>();
/** How many the last sync left alone, here and on the storage. */
export const leftAlone = signal(0);

/** The person asked for these very records: a deletion of before does not hold against that. */
let byHand = false;

const failed = (err: unknown): KeepError =>
  err instanceof KeepError
    ? err
    : new KeepError("data", err instanceof Error ? err.message : String(err));

/** The notebook with one more record, or without it. Undefined when it is not the one that was given. */
function put(next: Doc, key: string, value: Entry | undefined): boolean {
  const where = whereIs(key);
  if (!where) return false;
  const records = next[where.collection] as Record<string, Entry>;
  const here = records[where.id];
  if (!value) {
    if (!here || here.deletedAt !== undefined) return true;
    if (!isStarter(key)) {
      records[where.id] = tombstone(here, Date.now(), stampAfter(here));
      return true;
    }
    // It was not there because nobody had touched it.
    const made = starterDoc().tags[where.id];
    if (made) records[where.id] = { ...made, updatedAt: stampAfter(here) };
    return false;
  }
  if (!byHand && here?.deletedAt !== undefined && staysDeleted(here, value)) return false;
  // An older version is put back: it is the last word, or another tab would undo it.
  const older = here !== undefined && value.updatedAt <= here.updatedAt && !sameRecord(here, value);
  records[where.id] = older ? { ...value, updatedAt: here.updatedAt + 1 } : value;
  return !older;
}

export const adapter: Adapter = {
  app: "spots",
  schema: 1,
  // `changeStored` compares in the transaction that writes.
  atomic: true,
  owns: (key) => (refused.has(key) ? undefined : whereIs(key) !== undefined),
  skip: (key) => refused.has(key),
  label: labelOf,
  date: dateOf,
  merge: (key, base, mine, theirs) => mergeRecord(key, base, mine, theirs, moved.value.at),

  async read() {
    try {
      return toRecords(await readStored());
    } catch (err) {
      throw failed(err);
    }
  },

  async apply({ put: given, remove, expected, signal: stop, wrote }) {
    // Left where it is, on both sides, and the rest done again without it.
    const unreadable = [...given].filter(([key, value]) => !isReadable(key, value));
    if (unreadable.length > 0) {
      for (const [key] of unreadable) refused.add(key);
      return false;
    }
    const changes = [...given, ...remove.map((key) => [key, undefined] as const)];
    let asGiven = true;
    const written = await changeStored((here) => {
      // Disconnected, or about to be erased, while this waited for its turn.
      if (stop?.aborted) throw new KeepError("stopped");
      if (!changes.every(([key]) => sameRecord(recordIn(here, key), expected.get(key))))
        return undefined;
      const next: Doc = {
        version: 1,
        places: { ...here.places },
        tags: { ...here.tags },
        lists: { ...here.lists },
      };
      for (const [key, value] of changes)
        if (!put(next, key, value as Entry | undefined)) asGiven = false;
      return next;
    }).catch((err: unknown) => {
      throw failed(err);
    });
    if (written && !asGiven) wrote?.();
    // Not as it was given: read again, and sent as it became here.
    return written && asGiven;
  },
};

export const keep = createKeep({ adapter });

const NAMES: Record<NonNullable<KeepState["target"]>["kind"], string> = {
  github: "GitHub",
  gitlab: "GitLab",
  gitea: "Codeberg, Gitea",
  s3: "S3",
  webdav: "WebDAV",
  disk: "",
};

let before = false;
function told(state: KeepState): void {
  const { target, syncing, question, error, last } = state;
  if (before && !syncing) {
    leftAlone.value = refused.size;
    refused.clear();
  }
  before = syncing;
  syncStatus.value = target && {
    storage: NAMES[target.kind] || target.name,
    state: syncing ? "syncing" : question ? "question" : error ? "error" : "synced",
    ...(last ? { last } : {}),
  };
}
keep.subscribe(told);
told(keep.state);

const idle = () =>
  new Promise<void>((resolve) => {
    if (!keep.state.syncing) return resolve();
    const leave = keep.subscribe(({ syncing }) => {
      if (syncing) return;
      leave();
      resolve();
    });
  });

const asked =
  <A extends unknown[], T>(run: (...args: A) => Promise<T>) =>
  async (...args: A): Promise<T> => {
    await idle();
    byHand = true;
    try {
      return await run(...args);
    } finally {
      byHand = false;
    }
  };
keep.restoreCopy = asked(keep.restoreCopy);
keep.restoreAside = asked(keep.restoreAside);
const { answer } = keep;
const bringBack = asked(answer);
keep.answer = (choice) => (choice === "keep" ? bringBack(choice) : answer(choice));
