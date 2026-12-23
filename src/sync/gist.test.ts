import { afterEach, expect, test } from "bun:test";
import { FORMER_GIST_DESCRIPTION, findGist, GIST_DESCRIPTION, GIST_FILE, readGist } from "./gist";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function gist(id: string, isPublic: boolean, description = GIST_DESCRIPTION) {
  return { id, description, public: isPublic, files: { [GIST_FILE]: { content: `{"${id}":1}` } } };
}

function answer(body: unknown) {
  globalThis.fetch = (async () => Response.json(body)) as unknown as typeof fetch;
}

test("a public gist is never taken for the user's secret one", async () => {
  answer([gist("open", true), gist("secret", false, "spots, renamed")]);
  expect(await findGist("t")).toEqual({ id: "secret", publicId: "open" });
  answer([gist("open", true)]);
  expect(await findGist("t")).toEqual({ id: null, publicId: "open" });
  answer([gist("secret", false)]);
  expect(await findGist("t")).toEqual({ id: "secret", publicId: null });
  answer([]);
  expect(await findGist("t")).toEqual({ id: null, publicId: null });
});

test("a gist made at the former address is still the user's", async () => {
  answer([gist("other", false, "spots, a test"), gist("former", false, FORMER_GIST_DESCRIPTION)]);
  expect(await findGist("t")).toEqual({ id: "former", publicId: null });
  answer([gist("former", false, FORMER_GIST_DESCRIPTION), gist("now", false)]);
  expect(await findGist("t")).toEqual({ id: "now", publicId: null });
});

test("reading a gist says who can read it", async () => {
  answer(gist("open", true));
  expect(await readGist("t", "open")).toEqual({ content: '{"open":1}', isPublic: true });
  answer(gist("secret", false));
  expect((await readGist("t", "secret")).isPublic).toBe(false);
});
