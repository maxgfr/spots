/**
 * The move from the former sync, a readable file on GitHub, and from the backups kept on demand in a
 * repository or a bucket. Nobody loses anything: what was there comes here once, its file is never
 * written nor deleted, and what gives access to it is only forgotten after that.
 */
import { type Browser, expect, type Page, test } from "@playwright/test";
import {
  connectGithub,
  copySetupCode,
  enterSetupCode,
  expectConnected,
  fakeGithub,
  panel,
  serveGithub,
  syncNow,
} from "./fake-github";
import {
  type Former,
  former,
  hasToken,
  notebookOf,
  type Remote,
  restore,
  serveFormer,
  serveS3,
} from "./former";
import { newDevice, stored } from "./helpers";

const MOVED = "Sync has moved to your own storage";
const FAILED = "Your former sync could not be read one last time";
const rows = (page: Page) => page.locator(".place-row");
const names = async (page: Page) =>
  Object.values((await stored(page)).places)
    .map((p) => p.name)
    .sort();

/** A device as the former version left it, whose file is served by `remote`. */
async function device(browser: Browser, f: Former, remote: Remote): Promise<Page> {
  const page = await newDevice(browser, async (context) => {
    await serveFormer(context, remote);
    await serveS3(context, remote);
  });
  await restore(page, f);
  return page;
}

for (const kind of ["gist", "repository"] as const) {
  const path = kind === "gist" ? "/gists/g1" : "/repos/tester/notes/contents/spots.json";
  const link =
    kind === "gist"
      ? "https://gist.github.com/g1"
      : "https://github.com/tester/notes/blob/main/spots.json";

  test(`a device synced with a ${kind} reads it one last time, and never writes it`, async ({
    browser,
  }) => {
    const f = former(kind);
    const remote: Remote = { calls: [], content: f.remote };
    const page = await device(browser, f, remote);
    const before = notebookOf(f);
    expect(Object.values(before.places).map((p) => p.name)).not.toContain("Le Syndicat");
    expect(await hasToken(page)).toBe(true);

    await page.goto("./");
    // What only this device had, what only the file had, and what both had.
    await expect(rows(page)).toHaveCount(3);
    await expect(page.getByText(MOVED)).toBeVisible();
    await expect(page.getByRole("link", { name: "Open the old" })).toHaveAttribute("href", link);
    expect(await names(page)).toEqual(["Holybelly", "Le Petit Cambodge", "Le Syndicat"]);
    // Stored as they were.
    const after = await stored(page);
    expect(after.places).toMatchObject(before.places);
    expect(after.tags).toEqual(before.tags);
    expect(after.places).toMatchObject(JSON.parse(f.remote).doc.places);
    await expect.poll(() => hasToken(page)).toBe(false);
    expect(remote.calls).toEqual([`GET ${path}`]);

    // Told until it is dismissed, and nothing is asked of GitHub any more.
    await page.reload();
    await expect(page.getByText(MOVED)).toBeVisible();
    await page.goto("./#/");
    await page.getByRole("button", { name: "Set up sync" }).click();
    await expect(page.getByRole("heading", { name: "Your own storage" })).toBeVisible();
    await expect(page.getByText(MOVED)).toBeVisible();
    await page.getByRole("button", { name: "Got it" }).click();
    await expect(page.getByText(MOVED)).toHaveCount(0);
    await page.goto("./");
    await page.reload();
    await expect(rows(page).first()).toBeVisible();
    await expect(page.getByText(MOVED)).toHaveCount(0);
    expect(remote.calls).toEqual([`GET ${path}`]);
    await page.context().close();
  });
}

test("a file that cannot be read yet is tried again at the next start, and nothing is forgotten", async ({
  browser,
}) => {
  const f = former("gist");
  const remote: Remote = { calls: [], content: f.remote, fail: "offline" };
  const page = await device(browser, f, remote);
  await page.goto("./");
  await expect(rows(page)).toHaveCount(2);
  await expect.poll(() => remote.calls.length).toBe(1);
  // Offline is no news on the first screen. The sync screen tells it.
  await expect(page.getByText(FAILED)).toHaveCount(0);
  await page.goto("./#/sync");
  await expect(page.getByText(FAILED)).toBeVisible();
  await expect(page.getByText("GitHub could not be reached.")).toBeVisible();
  expect(await hasToken(page)).toBe(true);

  remote.fail = 401;
  await page.goto("./#/");
  await page.reload();
  await expect(page.getByText("GitHub refused its token")).toBeVisible();
  expect(await hasToken(page)).toBe(true);

  remote.fail = undefined;
  await page.reload();
  await expect(rows(page)).toHaveCount(3);
  await expect(page.getByText(MOVED)).toBeVisible();
  await expect.poll(() => hasToken(page)).toBe(false);
  expect(new Set(remote.calls)).toEqual(new Set(["GET /gists/g1"]));
  await page.context().close();
});

test("a file of a later version, or one that is gone, is no success; its owner can give it up", async ({
  browser,
}) => {
  const f = former("repository");
  const later = '{"app":"spots","version":2,"doc":{"version":2,"spots":[]}}';
  const remote: Remote = { calls: [], content: later };
  const page = await device(browser, f, remote);
  await page.goto("./");
  await expect(page.getByText("not a notebook this version can read")).toBeVisible();
  expect(await hasToken(page)).toBe(true);
  remote.content = undefined;
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByText("The file was not found")).toBeVisible();
  expect(await hasToken(page)).toBe(true);
  await page.getByRole("button", { name: "Stop trying…" }).click();
  await page.getByRole("button", { name: "Forget it" }).click();
  await expect(page.getByText(FAILED)).toHaveCount(0);
  await expect.poll(() => hasToken(page)).toBe(false);
  await expect(rows(page)).toHaveCount(2);
  await page.reload();
  await expect(rows(page)).toHaveCount(2);
  await expect(page.getByText(FAILED)).toHaveCount(0);
  await page.context().close();
});

test("the browser refuses to store what the file holds: the token stays", async ({ browser }) => {
  const f = former("gist");
  const remote: Remote = { calls: [], content: f.remote };
  const page = await device(browser, f, remote);
  await page.addInitScript(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === "notebook" && !sessionStorage.getItem("room"))
        throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
      return put.apply(this, args);
    };
  });
  await page.goto("./");
  await expect(page.getByText("This browser did not store what it holds")).toBeVisible();
  expect(await hasToken(page)).toBe(true);
  await page.evaluate(() => sessionStorage.setItem("room", "1"));
  await page.reload();
  await expect(rows(page)).toHaveCount(3);
  await expect.poll(() => hasToken(page)).toBe(false);
  await page.context().close();
});

test("the first link of all, its token in clear text, moves too", async ({ browser }) => {
  const f = former("gist");
  const doc = JSON.stringify(notebookOf(f));
  const remote: Remote = { calls: [], content: f.remote, isPublic: true };
  const page = await device(
    browser,
    {
      ...f,
      databases: {},
      localStorage: {
        "spots:lang": "en",
        "spots:v1": doc,
        "spots:github": JSON.stringify({ token: "good-token", login: "tester", gistId: "g1" }),
      },
    },
    remote,
  );
  await page.goto("./");
  await expect(rows(page)).toHaveCount(3);
  await expect(page.getByText("It is public: anyone can read it.")).toBeVisible();
  await expect.poll(() => hasToken(page)).toBe(false);
  await expect.poll(() => page.evaluate(() => localStorage.getItem("spots:v1"))).toBeNull();
  await page.context().close();
});

test("the move ends on a storage of one's own, the old file left as it is", async ({ browser }) => {
  const f = former("repository");
  const remote: Remote = { calls: [], content: f.remote };
  const page = await device(browser, f, remote);
  await page.goto("./");
  await expect(rows(page)).toHaveCount(3);
  await expect.poll(() => hasToken(page)).toBe(false);
  const github = fakeGithub();
  await serveGithub(page.context(), github);
  await page.goto("./#/sync");
  await page.getByRole("button", { name: "Set up your storage" }).click();
  await connectGithub(page);
  await expectConnected(page);
  const sealed = github.files.get("localkeep/spots.lk")?.bytes.toString("latin1") ?? "";
  expect(sealed).not.toBe("");
  expect(sealed).not.toContain("Cambodge");
  expect(remote.calls).toEqual(["GET /repos/tester/notes/contents/spots.json"]);

  // Another device of before, moved too, holds the same places: nothing is asked nor set aside.
  const code = await copySetupCode(page);
  const other = await device(browser, f, remote);
  await other.goto("./");
  await expect(rows(other)).toHaveCount(3);
  await expect.poll(() => hasToken(other)).toBe(false);
  await serveGithub(other.context(), github);
  await other.goto("./#/sync");
  await other.getByRole("button", { name: "Set up your storage" }).click();
  await enterSetupCode(other, code);
  await expectConnected(other);
  await expect(panel(other).getByText("Set aside")).toHaveCount(0);
  await other.goto("./#/");
  await expect(rows(other)).toHaveCount(3);
  await page.context().close();
  await other.context().close();
});

/** The same device, where "Le Petit Cambodge" was deleted offline with the version before. */
function withoutCambodge(f: Former): Former {
  const doc = notebookOf(f);
  const [id, was] = Object.entries(doc.places).find(([, p]) => p.name.includes("Cambodge")) ?? [];
  if (!id || !was) throw new Error("no such place");
  const at = was.updatedAt + 1;
  const blank = { name: "", address: "", lat: 0, lng: 0, note: "", tagIds: [], listIds: [] };
  doc.places[id] = { id, ...blank, state: "try", createdAt: at, updatedAt: at, deletedAt: at };
  const records: [string, string][] = [["doc", JSON.stringify(doc)]];
  return {
    ...f,
    databases: { ...f.databases, spots: { version: 1, stores: { notebook: { records } } } },
  };
}

for (const deletedFirst of [true, false]) {
  test(`a place deleted before the move does not come back, its device ${
    deletedFirst ? "first" : "last"
  } on the storage`, async ({ browser }) => {
    const f = former("gist");
    const remote: Remote = { calls: [], content: f.remote };
    const github = fakeGithub();
    const moved = async (without: boolean) => {
      const page = await device(browser, without ? withoutCambodge(f) : f, remote);
      await page.goto("./");
      await expect(rows(page)).toHaveCount(without ? 2 : 3);
      await expect.poll(() => hasToken(page)).toBe(false);
      await serveGithub(page.context(), github);
      await page.goto("./#/sync");
      await page.getByRole("button", { name: "Set up your storage" }).click();
      return page;
    };
    const first = await moved(deletedFirst);
    await connectGithub(first);
    await expectConnected(first);
    const code = await copySetupCode(first);
    const second = await moved(!deletedFirst);
    await enterSetupCode(second, code);
    await expectConnected(second);
    // One that never had the former sync.
    const third = await newDevice(browser, (context) => serveGithub(context, github));
    await third.goto("./#/sync");
    await third.getByRole("button", { name: "Set up your storage" }).click();
    await enterSetupCode(third, code);
    await expectConnected(third);
    await syncNow(first);
    await syncNow(second);
    for (const page of [first, second, third]) {
      await page.goto("./#/");
      await expect(rows(page)).toHaveCount(2);
      expect((await names(page)).filter(Boolean)).toEqual(["Holybelly", "Le Syndicat"]);
    }
    await Promise.all([first, second, third].map((page) => page.context().close()));
  });
}

for (const joined of [true, false]) {
  test(`a place deleted since the move does not come back either, its device ${
    joined ? "already" : "not yet"
  } on the storage`, async ({ browser }) => {
    const f = former("gist");
    const remote: Remote = { calls: [], content: f.remote };
    const github = fakeGithub();
    const moved = async () => {
      const page = await device(browser, f, remote);
      await page.goto("./");
      await expect(rows(page)).toHaveCount(3);
      await expect.poll(() => hasToken(page)).toBe(false);
      await serveGithub(page.context(), github);
      return page;
    };
    const setUp = async (page: Page) => {
      await page.goto("./#/sync");
      await page.getByRole("button", { name: "Set up your storage" }).click();
    };
    const remove = async (page: Page) => {
      await page.goto("./#/");
      await rows(page).filter({ hasText: "Cambodge" }).click();
      await page.getByRole("button", { name: "Edit" }).click();
      await page.getByRole("button", { name: "Delete this place" }).click();
      await expect(rows(page)).toHaveCount(2);
    };
    const first = await moved();
    const second = await moved();
    await setUp(first);
    await connectGithub(first);
    await expectConnected(first);
    const code = await copySetupCode(first);
    if (joined) {
      await remove(first);
      await first.goto("./#/sync");
      await syncNow(first);
    } else await remove(second);
    await setUp(second);
    await enterSetupCode(second, code);
    await expectConnected(second);
    await first.goto("./#/sync");
    await syncNow(first);
    for (const page of [first, second]) {
      await page.goto("./#/");
      await expect(rows(page)).toHaveCount(2);
      expect((await names(page)).filter(Boolean)).toEqual(["Holybelly", "Le Syndicat"]);
    }
    await first.context().close();
    await second.context().close();
  });
}

test("the tabs still on the version before are told to stop sending", async ({ browser }) => {
  const f = former("gist");
  const remote: Remote = { calls: [], content: f.remote, fail: "offline" };
  const page = await device(browser, f, remote);
  const old = await page.context().newPage();
  await old.goto("./robots.txt");
  const heard = () => old.evaluate(() => (window as unknown as { heard: unknown[] }).heard);
  await old.evaluate(() => {
    const heard: unknown[] = [];
    Object.assign(window, { heard });
    new BroadcastChannel("spots-link").addEventListener("message", (e) => heard.push(e.data));
  });
  await page.goto("./");
  await expect(rows(page)).toHaveCount(2);
  // At once, whether the file can be read or not.
  await expect.poll(heard).toContain("unlinked");
  await page.context().close();
});

for (const inFlight of [true, false]) {
  test(`erasing everything also ends a former sync ${
    inFlight ? "being read" : "not read yet"
  }`, async ({ browser }) => {
    const f = former("gist");
    let answer = () => {};
    const remote: Remote = {
      calls: [],
      content: f.remote,
      ...(inFlight
        ? {
            hold: new Promise<void>((resolve) => {
              answer = resolve;
            }),
          }
        : { fail: "offline" }),
    };
    const page = await device(browser, f, remote);
    await page.goto("./#/menu");
    await expect.poll(() => remote.calls.length).toBe(1);
    await page.getByRole("button", { name: "Erase all data…" }).click();
    await expect(page.getByText("The file of your former sync stays on GitHub")).toBeVisible();
    await page.getByRole("button", { name: "Erase everything" }).click();
    await expect(page.getByText("Notebook erased")).toBeVisible();
    remote.fail = undefined;
    answer();
    await page.waitForTimeout(300);
    expect((await names(page)).filter(Boolean)).toEqual([]);
    expect(await hasToken(page)).toBe(false);
    await page.goto("./");
    await expect(page.getByRole("heading", { name: "Your notebook is empty" })).toBeVisible();
    expect(remote.calls).toHaveLength(1);
    await page.context().close();
  });
}

/** The same file, with one place more whose position is damaged. */
function damaged(content: string): string {
  const file = JSON.parse(content);
  file.doc.places.damaged = { id: "damaged", name: "Chez Damaged", lat: "north", updatedAt: 1 };
  return JSON.stringify(file);
}

test("a former file read in part is no success: what it holds comes, and nothing is forgotten", async ({
  browser,
}) => {
  const f = former("gist");
  const remote: Remote = { calls: [], content: damaged(f.remote) };
  const page = await device(browser, f, remote);
  await page.goto("./");
  await expect(page.getByText("A part of the file could not be read")).toBeVisible();
  await expect(rows(page)).toHaveCount(3);
  await expect(page.getByText(MOVED)).toHaveCount(0);
  expect(await hasToken(page)).toBe(true);
  await page.context().close();
});

test("a backup read in part stays remembered", async ({ browser }) => {
  const f = former("s3");
  const remote: Remote = { calls: [], content: damaged(f.remote) };
  const page = await device(browser, f, remote);
  await page.goto("./#/import");
  await page.getByRole("button", { name: "Bring back the copy" }).click();
  await expect(page.getByRole("alert")).toContainText("A part of the copy could not be read");
  expect(await names(page)).toContain("Le Petit Cambodge");
  expect(await page.evaluate(() => localStorage.getItem("spots:s3") !== null)).toBe(true);
  await page.context().close();
});

for (const [name, title, call] of [
  ["s3", "Your backup on S3", "GET /spots.json"],
  ["backup-repository", "Your backup on GitHub", "GET /repos/tester/notes/contents/spots.json"],
] as const) {
  test(`${title}: brought back when asked, and only then`, async ({ browser }) => {
    const f = former(name);
    const remote: Remote = { calls: [], content: f.remote };
    const page = await device(browser, f, remote);
    const key = name === "s3" ? "spots:s3" : "spots:github-repo";
    const remembered = () => page.evaluate((k) => localStorage.getItem(k) !== null, key);
    await page.goto("./");
    await expect(rows(page)).toHaveCount(1);
    await page.goto("./#/import");
    await expect(page.getByText(title)).toBeVisible();
    await page.goto("./#/sync");
    await expect(page.getByText(title)).toBeVisible();
    expect(remote.calls).toEqual([]);

    remote.fail = 500;
    await page.getByRole("button", { name: "Bring back the copy" }).click();
    await expect(page.getByRole("alert")).toContainText("ran into an error");
    expect(await remembered()).toBe(true);
    remote.fail = undefined;
    await page.getByRole("button", { name: "Bring back the copy" }).click();
    await expect(page.getByText("it holds 1 place and 0 lists")).toBeVisible();
    await expect(page.getByText(title)).toHaveCount(0);
    // Deleted since the backup was made: it is back.
    expect(await names(page)).toEqual(["Holybelly", "Le Petit Cambodge"]);
    expect(await remembered()).toBe(false);
    expect(remote.calls).toEqual([call, call]);
    await page.reload();
    await expect(page.getByText(title)).toHaveCount(0);
    await page.context().close();
  });
}

test("a backup still on its way does not undo an erasure", async ({ browser }) => {
  const f = former("s3");
  let answer = () => {};
  const hold = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const remote: Remote = { calls: [], content: f.remote, hold };
  const page = await device(browser, f, remote);
  await page.goto("./#/import");
  await page.getByRole("button", { name: "Bring back the copy" }).click();
  await expect.poll(() => remote.calls.length).toBe(1);
  await page.goto("./#/menu");
  await page.getByRole("button", { name: "Erase all data…" }).click();
  await page.getByRole("button", { name: "Erase everything" }).click();
  await expect(page.getByText("Notebook erased")).toBeVisible();
  answer();
  await page.waitForTimeout(500);
  expect((await names(page)).filter(Boolean)).toEqual([]);
  await page.context().close();
});

test("a remembered backup can be forgotten without being read", async ({ browser }) => {
  const f = former("s3");
  const remote: Remote = { calls: [], content: f.remote };
  const page = await device(browser, f, remote);
  await page.goto("./#/import");
  await page.getByRole("button", { name: "Forget it" }).click();
  await expect(page.getByText("Your backup on S3")).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("button", { name: "Download a backup" })).toBeVisible();
  await expect(page.getByText("Your backup on S3")).toHaveCount(0);
  expect(remote.calls).toEqual([]);
  expect(await names(page)).toContain("Holybelly");
  await page.context().close();
});
