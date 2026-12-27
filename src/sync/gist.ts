/**
 * The notebook a former version kept in a secret GitHub Gist, read through the REST API with the
 * person's own token. One file, spots.json, in a gist found by its description. Nothing here writes.
 */
import { call, GitHubError } from "./github";

export const GIST_FILE = "spots.json";
export const GIST_DESCRIPTION = "spots — my places (https://spots.maxgfr.fr/)";
/** The one written before spots had its own domain: those gists are still the user's. */
export const FORMER_GIST_DESCRIPTION = "spots — my places (https://maxgfr.github.io/spots/)";

interface GistFile {
  content?: string;
  truncated?: boolean;
  raw_url?: string;
}

interface Gist {
  id: string;
  description: string | null;
  public?: boolean;
  files: Record<string, GistFile | undefined>;
  updated_at: string;
}

/**
 * The id of the user's secret spots gist, or null when there is none yet. A public one is never
 * taken for it: the notebook would be published there. It is told apart, for its owner to know.
 */
export async function findGist(
  token: string,
): Promise<{ id: string | null; publicId: string | null }> {
  let publicId: string | null = null;
  for (let page = 1; page <= 10; page++) {
    const res = await call(token, `/gists?per_page=100&page=${page}`);
    const list = (await res.json()) as Gist[];
    const hit = spotsGist(list.filter((g) => g.public !== true));
    publicId ??= spotsGist(list.filter((g) => g.public === true))?.id ?? null;
    if (hit) return { id: hit.id, publicId };
    if (list.length < 100) break;
  }
  return { id: null, publicId };
}

function spotsGist(list: Gist[]): Gist | undefined {
  return (
    list.find((g) => g.files[GIST_FILE] && g.description === GIST_DESCRIPTION) ??
    list.find((g) => g.files[GIST_FILE] && g.description === FORMER_GIST_DESCRIPTION) ??
    list.find((g) => g.files[GIST_FILE] && g.description?.startsWith("spots"))
  );
}

/** The content of spots.json in the gist (null if the file is missing), and who can read it. */
export async function readGist(
  token: string,
  id: string,
): Promise<{ content: string | null; isPublic: boolean }> {
  const res = await call(token, `/gists/${encodeURIComponent(id)}`);
  const g = (await res.json()) as Gist;
  return { content: await fileContent(g.files[GIST_FILE]), isPublic: g.public === true };
}

async function fileContent(f: GistFile | undefined): Promise<string | null> {
  if (!f) return null;
  if (!f.truncated && typeof f.content === "string") return f.content;
  if (!f.raw_url) return null;
  // A file over 1 MB comes truncated in the API answer; the raw URL has it whole.
  const raw = await fetch(f.raw_url, { cache: "no-store" }).catch(() => {
    throw new GitHubError("network", "GitHub could not be reached");
  });
  if (!raw.ok) throw new GitHubError("server", `GitHub answered ${raw.status}`);
  return raw.text();
}

export function gistUrl(id: string): string {
  return `https://gist.github.com/${encodeURIComponent(id)}`;
}
