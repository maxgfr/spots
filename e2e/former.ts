/**
 * Devices and files of the version before this one, which synced through a readable file on GitHub:
 * `fixtures/former-*.json` were written by that version's own build. What stands for GitHub and S3
 * here only answers reads, and says what it was asked.
 */
import { readFileSync } from "node:fs";
import type { BrowserContext, Page } from "@playwright/test";
import type { Doc } from "../src/store/model";
import { signRequest } from "../src/sync/sigv4";

type Kept = string | { base64: string };
export interface Former {
  localStorage: Record<string, string>;
  databases: Record<
    string,
    { version: number; stores: Record<string, { records: [string, Kept][] }> }
  >;
  /** The file on GitHub, or in the bucket. */
  remote: string;
}

export const former = (name: "gist" | "repository" | "s3" | "backup-repository"): Former =>
  JSON.parse(readFileSync(new URL(`fixtures/former-${name}.json`, import.meta.url), "utf8"));

/** The notebook of that device, before anything new ran. */
export const notebookOf = (f: Former): Doc =>
  JSON.parse(f.databases.spots?.stores.notebook?.records[0]?.[1] as string);

/** Puts a device back as that version left it, from a page of the origin that is not the app. */
export async function restore(
  page: Page,
  { databases, localStorage: settings }: Former,
): Promise<void> {
  await page.goto("./robots.txt");
  await page.evaluate(
    async ({ databases, settings }) => {
      for (const [key, value] of Object.entries(settings)) localStorage.setItem(key, value);
      for (const [name, { version, stores }] of Object.entries(databases))
        await new Promise<void>((resolve, reject) => {
          const open = indexedDB.open(name, version);
          open.onerror = () => reject(open.error);
          open.onupgradeneeded = () => {
            for (const store of Object.keys(stores)) open.result.createObjectStore(store);
          };
          open.onsuccess = () => {
            const tx = open.result.transaction(Object.keys(stores), "readwrite");
            for (const [store, { records }] of Object.entries(stores))
              for (const [key, value] of records)
                tx.objectStore(store).put(
                  typeof value === "string"
                    ? value
                    : Uint8Array.from(atob(value.base64), (c) => c.charCodeAt(0)),
                  key,
                );
            tx.oncomplete = () => {
              open.result.close();
              resolve();
            };
          };
        });
    },
    { databases, settings },
  );
}

/** Whether the device still has the token of its former sync, sealed or not. */
export const hasToken = (page: Page): Promise<boolean> =>
  page.evaluate(async () => {
    if (localStorage.getItem("spots:github-link") || localStorage.getItem("spots:github"))
      return true;
    const names = (await indexedDB.databases()).map((d) => d.name);
    if (!names.includes("spots-github")) return false;
    return new Promise<boolean>((resolve, reject) => {
      const open = indexedDB.open("spots-github");
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const count = open.result.transaction("kv").objectStore("kv").count();
        count.onsuccess = () => {
          open.result.close();
          resolve(count.result > 0);
        };
      };
    });
  });

export interface Remote {
  /** `GET /gists/g1`, in the order they came. */
  calls: string[];
  /** The gist `g1`, or `tester/notes` · `spots.json`; undefined once deleted. */
  content?: string | undefined;
  isPublic?: boolean;
  /** Answers with this instead: a refusal, an outage, or nothing at all. */
  fail?: number | "offline" | undefined;
  /** The answer waits for this. */
  hold?: Promise<void>;
}

/** Everything of api.github.com the version before this one used, but for the writes. */
export async function serveFormer(context: BrowserContext, remote: Remote): Promise<void> {
  await context.route("https://api.github.com/**", async (route) => {
    const request = route.request();
    const path = decodeURIComponent(new URL(request.url()).pathname);
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204 });
    remote.calls.push(`${request.method()} ${path}`);
    await remote.hold;
    if (remote.fail === "offline") return route.abort();
    if (remote.fail) return route.fulfill({ status: remote.fail, json: {} });
    if (request.headers().authorization !== "Bearer good-token")
      return route.fulfill({ status: 401, json: { message: "Bad credentials" } });
    const { content } = remote;
    if (request.method() !== "GET" || content === undefined)
      return route.fulfill({ status: 404, json: { message: "Not Found" } });
    const gist = {
      id: "g1",
      description: "spots — my places (https://spots.maxgfr.fr/)",
      public: remote.isPublic === true,
      files: { "spots.json": { content } },
    };
    if (path === "/gists") return route.fulfill({ json: [gist] });
    if (path === "/gists/g1") return route.fulfill({ json: gist });
    if (path === "/repos/tester/notes/contents/spots.json")
      return route.fulfill({
        json: {
          type: "file",
          sha: "sha1",
          encoding: "base64",
          content: Buffer.from(content, "utf8").toString("base64"),
        },
      });
    return route.fulfill({ status: 404, json: { message: "Not Found" } });
  });
}

/** One bucket, `notes` in eu-west-3, whose every request must be signed with the known secret. */
export async function serveS3(context: BrowserContext, remote: Remote): Promise<void> {
  const headers = { "Access-Control-Allow-Origin": "*", "Access-Control-Expose-Headers": "ETag" };
  await context.route("https://notes.s3.eu-west-3.amazonaws.com/**", async (route) => {
    const request = route.request();
    remote.calls.push(`${request.method()} ${new URL(request.url()).pathname}`);
    const given = request.headers();
    const date = (given["x-amz-date"] ?? "").replace(
      /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/,
      "$1-$2-$3T$4:$5:$6Z",
    );
    const expected = await signRequest({
      method: "GET",
      url: request.url(),
      region: "eu-west-3",
      credentials: { accessKeyId: "AKIATESTKEY", secretAccessKey: "test-secret/key+value" },
      date: new Date(date),
    });
    const error = (status: number, code: string) =>
      route.fulfill({ status, headers, body: `<Error><Code>${code}</Code></Error>` });
    await remote.hold;
    if (given.authorization !== expected.headers.authorization)
      return error(403, "SignatureDoesNotMatch");
    if (remote.fail === "offline") return route.abort();
    if (remote.fail) return error(remote.fail, "InternalError");
    if (remote.content === undefined) return error(404, "NoSuchKey");
    return route.fulfill({ status: 200, headers, body: remote.content });
  });
}
