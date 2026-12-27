/**
 * The former sync: one readable file, in a secret gist or a repository of the person's on GitHub.
 *
 * A device linked to it reads that file one last time, and joins it with the notebook here as every
 * sync did. The file is never written, nor deleted: a device not updated yet still uses it. The
 * token is forgotten once all of it is stored here, or when the person gives it up, and not before.
 */
import { signal } from "@preact/signals";
import { secureStorage } from "llm-connect";
import { isWhole, parseOwnFile } from "../import/backup";
import { withFormerDeletions } from "../store/merge";
import type { Doc } from "../store/model";
import { markFormerDeletions, mergeIn, notebookLoaded, stored } from "../store/store";
import { findGist, gistUrl, readGist } from "./gist";
import { GitHubError, type GitHubErrorCode } from "./github";
import { type FormerFile, leaveFormer, moved, rememberMove } from "./moved";
import type { FormerAccess } from "./pair";
import { type RepoTarget, readFile, repoFileUrl } from "./repo";

/** Where the link was kept at first, the token in clear text. */
const LEGACY_KEY = "spots:github";

export type FormerLink = { token: string; publicOk?: boolean } & (
  | { kind: "gist"; gistId: string }
  | ({ kind: "repo" } & RepoTarget)
);

/** What is kept beside the token. A link saved without `kind` (before repositories) is a gist. */
interface Prefs extends Partial<RepoTarget> {
  kind?: FormerLink["kind"];
  gistId?: string;
  publicOk?: boolean;
}

/** The token as it was kept, encrypted at rest by llm-connect's secureStorage. */
const vault = secureStorage<Prefs>({
  prefsKey: "spots:github-link",
  dbName: "spots-github",
});

function readLegacy(): FormerLink | null {
  try {
    const raw = JSON.parse(localStorage.getItem(LEGACY_KEY) ?? "null");
    if (raw && typeof raw.token === "string" && typeof raw.gistId === "string") {
      return { kind: "gist", token: raw.token, gistId: raw.gistId };
    }
  } catch {}
  return null;
}

async function loadLink(): Promise<FormerLink | null> {
  const old = readLegacy();
  if (old) return old;
  const saved = await vault.loadDraft?.();
  if (!saved?.apiKey) return null;
  const { apiKey: token, kind, gistId, owner, repo, branch, path } = saved;
  const agreed = saved.publicOk === true ? { publicOk: true } : {};
  if (kind === "repo") {
    return owner && repo && branch && path
      ? { kind, token, owner, repo, branch, path, ...agreed }
      : null;
  }
  return gistId ? { kind: "gist", token, gistId, ...agreed } : null;
}

async function forgetLink(): Promise<void> {
  await vault.clear();
  try {
    localStorage.removeItem(LEGACY_KEY);
  } catch {}
}

const fileOf = (l: FormerLink): FormerFile => ({
  kind: l.kind,
  ...(l.kind === "gist"
    ? { name: "spots.json", url: gistUrl(l.gistId) }
    : { name: `${l.owner}/${l.repo} · ${l.path}`, url: repoFileUrl(l) }),
  ...(l.publicOk ? { isPublic: true } : {}),
});

export type FormerError = GitHubErrorCode | "storage";

/** The former file is still to be read: `error` says why it was not, when it was tried. */
export const waiting = signal<{ file: FormerFile; reading: boolean; error?: FormerError } | null>(
  null,
);

interface FormerNotebook {
  doc: Doc;
  /** Every record of the file is in `doc`. */
  whole: boolean;
  file: FormerFile;
}

async function readNotebook(l: FormerLink): Promise<FormerNotebook> {
  const file = fileOf(l);
  let content: string | null | undefined;
  if (l.kind === "gist") {
    const gist = await readGist(l.token, l.gistId);
    content = gist.content;
    if (gist.isPublic) file.isPublic = true;
  } else content = (await readFile(l.token, l))?.content;
  if (!content?.trim()) throw new GitHubError("not-found", "The file is not there");
  const doc = parseOwnFile(content);
  if (!doc) throw new GitHubError("not-a-backup", "The file is not a spots notebook");
  return { doc, whole: isWhole(content, doc), file };
}

/** Joins it with the notebook here. The token may be forgotten after that, and not when it throws. */
async function takeIn({ doc, whole, file }: FormerNotebook): Promise<void> {
  mergeIn(withFormerDeletions(doc));
  await stored();
  if (!whole) throw new GitHubError("incomplete", "A part of the file could not be read");
  rememberMove(file);
}

/** One tab at a time: the others find the link gone. */
const alone = <T>(run: () => Promise<T>): Promise<T> =>
  typeof navigator !== "undefined" && navigator.locks
    ? navigator.locks.request("spots-former", run)
    : run();

/** The version before holds the link in memory: its tabs would go on writing the file. */
const formerTabs =
  typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("spots-link");

/** Raised when the person gives the former file up: what is being read is then not wanted. */
let givenUp = 0;

/** Reads the former file if this device is still linked to one. Tried again when the app starts. */
export async function finishFormer(): Promise<void> {
  await notebookLoaded;
  let link: FormerLink | null;
  try {
    link = await loadLink();
  } catch {
    // Kept as it is: the browser may give it another time, or a later version read it.
    return;
  }
  if (!link) {
    waiting.value = null;
    return;
  }
  formerTabs?.postMessage("unlinked");
  if (moved.value.at === undefined) {
    markFormerDeletions();
    leaveFormer();
  }
  const started = givenUp;
  const file = fileOf(link);
  waiting.value = { file, reading: true };
  try {
    const notebook = await readNotebook(link);
    await alone(async () => {
      // Read by another tab meanwhile, or given up: everything may have been erased since.
      if (!(await loadLink())) return;
      await takeIn(notebook);
      // Left there by a browser that refuses: it is read once more at the next start.
      await forgetLink().catch(() => {});
    });
    waiting.value = null;
  } catch (err) {
    const error = err instanceof GitHubError ? err.code : "storage";
    waiting.value = givenUp === started ? { file, reading: false, error } : null;
  }
}

/** The person gives the former file up on this device: it stays on GitHub, and the token goes. */
export function giveUpFormer(): Promise<void> {
  givenUp++;
  return alone(async () => {
    await forgetLink();
    waiting.value = null;
  });
}

/**
 * Joins what a device not updated yet hands over with its QR code: its file is read once, and its
 * token kept no longer than that. A gist is looked for, a public one only when there is no other.
 */
export async function readFrom({ token, target }: FormerAccess): Promise<void> {
  await notebookLoaded;
  const started = givenUp;
  let link: FormerLink;
  if (target) link = { token, ...target };
  else {
    const { id, publicId } = await findGist(token);
    const gistId = id ?? publicId;
    if (!gistId) throw new GitHubError("not-found", "No gist of spots");
    link = { kind: "gist", token, gistId };
  }
  const notebook = await readNotebook(link);
  if (givenUp !== started) throw new Error("Everything was erased meanwhile");
  await takeIn(notebook);
}
