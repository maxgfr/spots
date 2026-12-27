/**
 * The notebook, or a backup of it, that a former version kept as one file of a GitHub repository,
 * read through the REST Contents API with the person's own token. Nothing here writes.
 */
import { call, GitHubError } from "./github";

const REPO_FILE = "spots.json";

export interface RepoRef {
  owner: string;
  repo: string;
}

/** Where the notebook lives: a file on a branch of a repository. */
export interface RepoTarget extends RepoRef {
  branch: string;
  path: string;
}

const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const NAME = /^[A-Za-z0-9._-]{1,100}$/;

/** Whether these can name a repository of GitHub. */
export function isRepo({ owner, repo }: RepoRef): boolean {
  return OWNER.test(owner) && NAME.test(repo) && repo !== "." && repo !== "..";
}

/** The file's path inside the repository, without stray slashes; `spots.json` when empty. */
export function cleanPath(path: string): string {
  const p = path
    .trim()
    .split("/")
    .filter((part) => part && part !== "." && part !== "..")
    .join("/");
  return p || REPO_FILE;
}

function repoPath({ owner, repo }: RepoRef): string {
  return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
}

/** Each segment of a path encoded, the slashes kept. */
function segments(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

function contentsPath(t: RepoTarget): string {
  return `${repoPath(t)}/contents/${segments(t.path)}`;
}

export function decodeBase64(b64: string): string {
  const bin = atob(b64.replace(/\s/g, ""));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

interface ContentsFile {
  type?: string;
  sha?: string;
  content?: string;
  encoding?: string;
}

/** The file's text and sha, or null when it is not there. */
export async function readFile(
  token: string,
  target: RepoTarget,
): Promise<{ content: string; sha: string } | null> {
  const at = `${contentsPath(target)}?ref=${encodeURIComponent(target.branch)}`;
  let res: Response;
  try {
    res = await call(token, at);
  } catch (err) {
    if (err instanceof GitHubError && err.code === "not-found") return null;
    throw err;
  }
  const j = (await res.json()) as ContentsFile | ContentsFile[];
  if (Array.isArray(j) || j.type !== "file" || !j.sha) {
    throw new GitHubError("not-a-backup", "The path is not a file");
  }
  if (j.encoding === "base64" && typeof j.content === "string") {
    return { content: decodeBase64(j.content), sha: j.sha };
  }
  // Over 1 MB the answer leaves the content out (encoding "none"): the raw media type has it whole.
  const raw = await call(token, at, { headers: { Accept: "application/vnd.github.raw" } });
  return { content: await raw.text(), sha: j.sha };
}

/** The file's page on github.com. */
export function repoFileUrl(t: RepoTarget): string {
  return `https://github.com/${segments(`${t.owner}/${t.repo}`)}/blob/${segments(t.branch)}/${segments(t.path)}`;
}
