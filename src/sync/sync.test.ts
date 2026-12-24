import { afterEach, beforeEach, expect, test } from "bun:test";
import { emptyDoc } from "../store/model";
import { addPlace, places, replaceDoc } from "../store/store";
import { GIST_DESCRIPTION, GIST_FILE } from "./gist";
import { serialize } from "./repoSync";
import { connect, disconnect, link } from "./sync";

/** A GitHub account with its gists, answering in memory. */
interface FakeGist {
  id: string;
  public: boolean;
  content: string;
}
let gists: FakeGist[];
/** What an answer waits for, by path. */
let holds: Map<string, Promise<void>>;
const realFetch = globalThis.fetch;

const asGist = (g: FakeGist) => ({
  id: g.id,
  public: g.public,
  description: GIST_DESCRIPTION,
  files: { [GIST_FILE]: { content: g.content } },
});

beforeEach(() => {
  gists = [];
  holds = new Map();
  replaceDoc(emptyDoc());
  globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
    const { pathname } = new URL(String(input));
    await holds.get(pathname);
    if (pathname === "/user") return Response.json({ login: "ana" });
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    if (pathname === "/gists") {
      if (init?.method !== "POST") return Response.json(gists.map(asGist));
      const made = { id: "new", public: false, content: body.files[GIST_FILE].content };
      gists.push(made);
      return Response.json(asGist(made));
    }
    const gist = gists.find((g) => pathname === `/gists/${g.id}`);
    if (!gist) return new Response("", { status: 404 });
    if (init?.method === "PATCH") gist.content = body.files[GIST_FILE].content;
    return Response.json(asGist(gist));
  }) as typeof fetch;
});
afterEach(() => {
  disconnect();
  globalThis.fetch = realFetch;
});

const place = (name: string) => ({
  name,
  address: "",
  lat: 48,
  lng: 2,
  note: "",
  tagIds: [],
  listIds: [],
  state: "try" as const,
});
/** A notebook with one place, as a gist holds it. */
const holding = (name: string) =>
  serialize({
    ...emptyDoc(),
    places: { [name]: { ...place(name), id: name, createdAt: 1, updatedAt: 1 } },
  });

test("a disconnection stops the connection still under way", async () => {
  let answer = () => {};
  holds.set("/user", new Promise((resolve) => (answer = resolve)));
  const connecting = connect("token");
  disconnect();
  addPlace(place("Added after"));
  answer();
  await connecting;
  expect(link.value).toBeNull();
  expect(gists).toEqual([]);
});

test("the places of a public gist are kept when a secret one is already there", async () => {
  gists.push({ id: "secret", public: false, content: serialize(emptyDoc()) });
  gists.push({ id: "public", public: true, content: holding("Only there") });
  await connect("token");
  expect(places.value.map((p) => p.name)).toEqual(["Only there"]);
  expect(gists.find((g) => g.id === "secret")?.content).toContain("Only there");
});
