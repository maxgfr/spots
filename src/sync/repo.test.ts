import { afterEach, describe, expect, test } from "bun:test";
import { cleanPath, isRepo, type RepoTarget, readFile, repoFileUrl } from "./repo";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

type Handler = (url: URL, init: RequestInit) => Response | Promise<Response>;

/** Answers every fetch with `handler`, recording the calls. */
function mockFetch(handler: Handler): { url: URL; init: RequestInit }[] {
  const calls: { url: URL; init: RequestInit }[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input));
    calls.push({ url, init });
    return handler(url, init);
  }) as typeof fetch;
  return calls;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const target: RepoTarget = { owner: "me", repo: "notes", branch: "main", path: "data/spots.json" };

test("isRepo takes what can be a repository only", () => {
  for (const ref of ["maxgfr/spots", "maxgfr/my.repo_1"]) {
    const [owner = "", repo = ""] = ref.split("/");
    expect(isRepo({ owner, repo })).toBe(true);
  }
  for (const [owner, repo] of [
    ["", "spots"],
    ["maxgfr", ""],
    ["max gfr", "spots"],
    ["-max", "spots"],
    ["maxgfr", ".."],
    ["a", "b/c"],
  ] as const) {
    expect(isRepo({ owner, repo })).toBe(false);
  }
});

test("cleanPath drops stray slashes and defaults to spots.json", () => {
  expect(cleanPath("")).toBe("spots.json");
  expect(cleanPath(" /data//spots.json ")).toBe("data/spots.json");
  expect(cleanPath("../x.json")).toBe("x.json");
});

test("repoFileUrl links the file on its branch", () => {
  expect(repoFileUrl({ ...target, branch: "feat/x", path: "my notes/spots.json" })).toBe(
    "https://github.com/me/notes/blob/feat/x/my%20notes/spots.json",
  );
});

describe("readFile", () => {
  test("reads UTF-8 text through base64, from its branch", async () => {
    const text = '{"name":"Café ’ 🍕","address":"12 rue des Martyrs, Paris"}\n';
    // GitHub wraps the base64 at 60 columns.
    const wrapped = Buffer.from(text)
      .toString("base64")
      .replace(/.{1,60}/g, "$&\n");
    const calls = mockFetch(() =>
      json({ type: "file", sha: "s1", encoding: "base64", content: wrapped }),
    );
    expect(await readFile("tok", target)).toEqual({ content: text, sha: "s1" });
    const [read] = calls;
    if (!read) throw new Error("no request");
    expect(read.init.method ?? "GET").toBe("GET");
    expect(read.url.pathname).toBe("/repos/me/notes/contents/data/spots.json");
    expect(read.url.searchParams.get("ref")).toBe("main");
    expect((read.init.headers as Record<string, string>).Authorization).toBe("Bearer tok");
  });

  test("a missing file reads as null", async () => {
    mockFetch(() => json({ message: "Not Found" }, 404));
    expect(await readFile("tok", target)).toBeNull();
  });

  test("other failures keep their codes", async () => {
    mockFetch(() => json({ message: "Bad credentials" }, 401));
    await expect(readFile("tok", target)).rejects.toMatchObject({ code: "auth" });
    mockFetch(() => json({ message: "Resource not accessible" }, 403));
    await expect(readFile("tok", target)).rejects.toMatchObject({ code: "forbidden" });
    mockFetch(() => {
      throw new TypeError("Failed to fetch");
    });
    await expect(readFile("tok", target)).rejects.toMatchObject({ code: "network" });
  });

  test("a file over 1 MB is fetched again as raw", async () => {
    const big = `{"note":"${"é".repeat(10)}"}`;
    const calls = mockFetch((_url, init) => {
      const accept = (init.headers as Record<string, string>).Accept;
      if (accept === "application/vnd.github.raw") return new Response(big);
      return json({ type: "file", sha: "abc", encoding: "none", content: "" });
    });
    expect(await readFile("tok", target)).toEqual({ content: big, sha: "abc" });
    expect(calls).toHaveLength(2);
  });

  test("a directory at the path is refused", async () => {
    mockFetch(() => json([{ type: "file", name: "a.json" }]));
    await expect(readFile("tok", target)).rejects.toMatchObject({ code: "not-a-backup" });
  });
});
