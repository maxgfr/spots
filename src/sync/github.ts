/**
 * The GitHub REST API, as the files of the former sync are read: one fetch helper that
 * sends the user's token to api.github.com only and turns every failure into
 * a `GitHubError` with a code the screens can explain.
 */

export const API = "https://api.github.com";

export type GitHubErrorCode =
  | "auth"
  | "forbidden"
  | "not-found"
  | "rate-limit"
  | "network"
  | "server"
  /** The file is not a spots notebook. */
  | "not-a-backup"
  /** Some of what the file holds could not be read. The rest was. */
  | "incomplete";

export class GitHubError extends Error {
  constructor(
    readonly code: GitHubErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export interface CallInit extends Omit<RequestInit, "headers"> {
  /** Extra headers, over the default ones (an `Accept` for the raw media type…). */
  headers?: Record<string, string>;
}

/** Fetches an API path with the token; resolves to an ok response only. */
export async function call(token: string, path: string, init: CallInit = {}): Promise<Response> {
  const { headers, ...rest } = init;
  let res: Response;
  try {
    res = await fetch(`${API}${path}`, {
      ...rest,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "X-GitHub-Api-Version": "2022-11-28",
        ...headers,
      },
      cache: "no-store",
    });
  } catch {
    throw new GitHubError("network", "GitHub could not be reached");
  }
  if (res.ok) return res;
  if (res.status === 401) throw new GitHubError("auth", "GitHub refused the token");
  if (res.status === 403 || res.status === 429) {
    const left = res.headers.get("x-ratelimit-remaining");
    if (left === "0" || res.status === 429)
      throw new GitHubError("rate-limit", "GitHub rate limit reached");
    throw new GitHubError("forbidden", "The token lacks a permission");
  }
  if (res.status === 404) throw new GitHubError("not-found", "Not found on GitHub");
  throw new GitHubError("server", `GitHub answered ${res.status}`);
}
