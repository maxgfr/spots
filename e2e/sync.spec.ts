/**
 * The notebook on a storage of the person's own (localkeep, on a GitHub repository in memory). What
 * must hold: nothing is lost, nothing is asked of the network nor loaded while it is off, nothing
 * readable leaves the device.
 */
import { type Browser, expect, type Page, test } from "@playwright/test";
import type { Place, Tag } from "../src/store/model";
import {
  connectGithub,
  copySetupCode,
  enterSetupCode,
  eraseBrowserData,
  expectConnected,
  type FakeGithub,
  fakeGithub,
  panel,
  requestsOutside,
  serveGithub,
  syncNow,
} from "./fake-github";
import { newDevice, pinBySearch, stored } from "./helpers";

const FILE = "localkeep/spots.lk";
const rows = (page: Page) => page.locator(".place-row");

async function place(page: Page, name = "Le Petit Cambodge"): Promise<Place | undefined> {
  return Object.values((await stored(page)).places).find((p) => p.name === name);
}
async function tag(page: Page, id: string): Promise<Tag | undefined> {
  return (await stored(page)).tags[id];
}

async function openPanel(page: Page) {
  await page.goto("./#/sync");
  const open = page.getByRole("button", { name: "Set up your storage" });
  await expect(open.or(panel(page))).toBeVisible();
  if (await open.isVisible()) await open.click();
  await expect(panel(page)).toBeVisible();
}
async function sync(page: Page) {
  await openPanel(page);
  await syncNow(page);
  await expect(panel(page).getByRole("alert")).toBeEmpty();
}
async function edit(page: Page, name = "Le Petit Cambodge") {
  await page.goto("./#/");
  await rows(page).filter({ hasText: name }).click();
  await page.getByRole("button", { name: "Edit" }).click();
}
const save = (page: Page) => page.getByRole("button", { name: "Save", exact: true }).click();
async function remove(page: Page, name = "Le Petit Cambodge") {
  await edit(page, name);
  await page.getByRole("button", { name: "Delete this place" }).click();
  await expect(rows(page).filter({ hasText: name })).toHaveCount(0);
}
async function erase(page: Page) {
  await page.goto("./#/menu");
  await page.getByRole("button", { name: "Erase all data…" }).click();
  await page.getByRole("button", { name: "Erase everything" }).click();
  await expect(page.getByText("Notebook erased")).toBeVisible();
}

/** A device with one place, on the storage, and the code that sets another one up. */
async function first(browser: Browser, github: FakeGithub): Promise<{ page: Page; code: string }> {
  const page = await newDevice(browser, (context) => serveGithub(context, github));
  await page.goto("./");
  await pinBySearch(page, "petit cambodge", /Le Petit Cambodge/);
  await openPanel(page);
  await connectGithub(page);
  await expectConnected(page);
  return { page, code: await copySetupCode(page) };
}
async function join(page: Page, code: string) {
  await openPanel(page);
  await enterSetupCode(page, code);
  await expectConnected(page);
}
async function another(browser: Browser, github: FakeGithub, code: string): Promise<Page> {
  const page = await newDevice(browser, (context) => serveGithub(context, github));
  await page.goto("./");
  await join(page, code);
  return page;
}
const close = (...pages: Page[]) => Promise.all(pages.map((p) => p.context().close()));

test("nothing is asked of the network, nor loaded, while it is off", async ({ browser }) => {
  let outside: string[] = [];
  const page = await newDevice(browser, async (context) => {
    outside = requestsOutside(context, new URL(test.info().project.use.baseURL ?? "").origin);
  });
  const scripts = () =>
    page.evaluate(() =>
      performance
        .getEntriesByType("resource")
        .map((r) => r.name)
        .filter((n) => n.endsWith(".js")),
    );
  const databases = () =>
    page.evaluate(async () => (await indexedDB.databases()).map((d) => d.name ?? ""));
  await page.goto("./");
  await pinBySearch(page, "petit cambodge", /Le Petit Cambodge/);
  await page.goto("./#/menu");
  await expect(page.getByText("Off: only on this device")).toBeVisible();
  await page.goto("./#/sync");
  await expect(page.getByRole("button", { name: "Set up your storage" })).toBeVisible();
  const before = await scripts();
  const others = outside.filter(
    (url) => !/^https:\/\/(tiles\.openfreemap\.org|photon\.komoot\.io)\//.test(url),
  );
  expect(others).toEqual([]);
  expect((await databases()).filter((name) => name.includes("localkeep"))).toEqual([]);
  // The panel is what brings the rest in.
  await openPanel(page);
  expect((await scripts()).length).toBeGreaterThan(before.length);
  await close(page);
});

test("a browser that lost everything gets it back with the setup code", async ({ browser }) => {
  const github = fakeGithub();
  const { page, code } = await first(browser, github);
  const before = await place(page);
  const file = github.files.get(FILE)?.bytes.toString("latin1") ?? "";
  expect(file).not.toBe("");
  for (const word of ["Cambodge", "Alibert", "starter-food"]) expect(file).not.toContain(word);

  await page.goto("./robots.txt");
  await eraseBrowserData(page);
  await page.goto("./");
  await expect(page.getByRole("heading", { name: "Your notebook is empty" })).toBeVisible();
  await join(page, code);
  await page.goto("./#/");
  await expect(rows(page)).toHaveCount(1);
  expect(await place(page)).toEqual(before);
  await close(page);
});

test("two devices that edited the same place keep both edits", async ({ browser }) => {
  const github = fakeGithub();
  const { page: phone, code } = await first(browser, github);
  const computer = await another(browser, github, code);

  await phone.context().setOffline(true);
  await edit(phone);
  await phone.getByLabel("Note").fill("Ask for the terrace");
  await save(phone);
  await edit(computer);
  await computer.getByRole("button", { name: "Visited" }).click();
  await computer.getByRole("button", { name: "4 stars" }).click();
  await save(computer);
  await sync(computer);
  await phone.context().setOffline(false);
  await sync(phone);
  await sync(computer);
  for (const page of [phone, computer])
    expect(await place(page)).toMatchObject({
      note: "Ask for the terrace",
      state: "visited",
      rating: 4,
      tagIds: ["starter-food"],
    });
  expect(await place(phone)).toEqual(await place(computer));
  await close(phone, computer);
});

test("the same field edited on two devices: one shows, the other is set aside for either to put back", async ({
  browser,
}) => {
  const github = fakeGithub();
  const { page: phone, code } = await first(browser, github);
  const computer = await another(browser, github, code);

  await phone.context().setOffline(true);
  await edit(phone);
  await phone.getByLabel("Note").fill("Closed on Monday");
  await save(phone);
  await edit(computer);
  await computer.getByLabel("Note").fill("Closed on Tuesday");
  await save(computer);
  await sync(computer);
  await phone.context().setOffline(false);
  await sync(phone);
  expect((await place(phone))?.note).toBe("Closed on Tuesday");
  await expect(panel(phone).getByText("Set aside")).toBeVisible();
  await panel(phone).getByRole("button", { name: "Put back Le Petit Cambodge" }).click();
  await expect.poll(async () => (await place(phone))?.note).toBe("Closed on Monday");
  await sync(phone);
  await sync(computer);
  expect((await place(computer))?.note).toBe("Closed on Monday");
  await close(phone, computer);
});

test("a deletion reaches the other device, but gives way to an edit", async ({ browser }) => {
  const github = fakeGithub();
  const { page: phone, code } = await first(browser, github);
  await phone.goto("./#/");
  await pinBySearch(phone, "syndicat", /Le Syndicat/);
  await sync(phone);
  const computer = await another(browser, github, code);
  await computer.goto("./#/");
  await expect(rows(computer)).toHaveCount(2);

  await remove(phone, "Le Syndicat");
  await sync(phone);
  await sync(computer);
  await computer.goto("./#/");
  await expect(rows(computer)).toHaveCount(1);
  // What it held is gone here too, and it does not come back.
  expect(JSON.stringify(await stored(computer))).not.toContain("Syndicat");
  await sync(phone);
  expect(await place(phone, "Le Syndicat")).toBeUndefined();

  await phone.context().setOffline(true);
  await remove(phone);
  await edit(computer);
  await computer.getByLabel("Note").fill("Ask for the terrace");
  await save(computer);
  await sync(computer);
  await phone.context().setOffline(false);
  await sync(phone);
  await sync(computer);
  for (const page of [phone, computer])
    expect(await place(page)).toMatchObject({ note: "Ask for the terrace", address: /Alibert/ });
  await close(phone, computer);
});

test("a starter tag deleted on one device stays so, on a new one too", async ({ browser }) => {
  const github = fakeGithub();
  const { page: phone, code } = await first(browser, github);
  await phone.goto("./#/tags");
  await phone.getByRole("button", { name: "Drinks" }).last().click();
  await phone.getByRole("button", { name: "Delete" }).click();
  await phone.getByRole("button", { name: "Coffee" }).last().click();
  await phone.getByLabel("Name").fill("Espresso");
  await phone.getByRole("button", { name: "Done" }).click();
  await sync(phone);
  const computer = await another(browser, github, code);
  expect((await tag(computer, "starter-drinks"))?.deletedAt).toBeDefined();
  expect((await tag(computer, "starter-coffee"))?.name).toBe("Espresso");
  await sync(phone);
  expect((await tag(phone, "starter-drinks"))?.deletedAt).toBeDefined();
  expect((await tag(phone, "starter-coffee"))?.name).toBe("Espresso");
  await close(phone, computer);
});

test("erasing one device leaves the storage and the other one as they are", async ({ browser }) => {
  const github = fakeGithub();
  const { page: phone, code } = await first(browser, github);
  await phone.goto("./#/tags");
  await phone.getByRole("button", { name: "Food" }).last().click();
  await phone.getByLabel("Name").fill("Eat");
  await phone.getByRole("button", { name: "Done" }).click();
  await sync(phone);
  const computer = await another(browser, github, code);

  const calls = github.calls.length;
  await erase(phone);
  await phone.goto("./");
  await phone.reload();
  await expect(phone.getByRole("heading", { name: "Your notebook is empty" })).toBeVisible();
  await phone.goto("./#/menu");
  await expect(phone.getByText("Off: only on this device")).toBeVisible();
  expect(github.calls.length).toBe(calls);
  await sync(computer);
  expect(await place(computer)).toBeDefined();

  // Connected again, it gets everything back: what it erased passes for deleted nowhere, and the
  // starter tags that came back do not take the place of the person's own.
  await join(phone, code);
  expect(await place(phone)).toBeDefined();
  expect((await tag(phone, "starter-food"))?.name).toBe("Eat");
  await sync(computer);
  expect(await place(computer)).toBeDefined();
  expect((await tag(computer, "starter-food"))?.name).toBe("Eat");
  await close(phone, computer);
});

test("erasing does nothing while the sync's own copies cannot be erased", async ({ browser }) => {
  const github = fakeGithub();
  const { page } = await first(browser, github);
  await page.evaluate(() => {
    const none = () => {
      throw new DOMException("Refused", "UnknownError");
    };
    IDBFactory.prototype.deleteDatabase = none;
    IDBObjectStore.prototype.clear = none;
    IDBObjectStore.prototype.delete = none;
  });
  await page.goto("./#/menu");
  await page.getByRole("button", { name: "Erase all data…" }).click();
  await page.getByRole("button", { name: "Erase everything" }).click();
  await expect(page.getByText("Nothing was erased")).toBeVisible({ timeout: 15_000 });
  expect(await place(page)).toBeDefined();
  await close(page);
});

test("a change is sent, and another device's comes, without opening the sync screen", async ({
  browser,
}) => {
  const github = fakeGithub();
  const { page: phone, code } = await first(browser, github);
  const computer = await another(browser, github, code);
  // At most one automatic sync a minute.
  await phone.clock.install();
  await phone.goto("./#/");
  await phone.reload();
  await expect(rows(phone)).toHaveCount(1);
  await phone.clock.fastForward(70_000);
  await pinBySearch(phone, "syndicat", /Le Syndicat/);
  const sent = () => github.calls.filter((c) => c.startsWith("PUT")).length;
  const before = sent();
  await expect
    .poll(async () => {
      await phone.clock.fastForward(20_000);
      return sent();
    })
    .toBeGreaterThan(before);
  await computer.clock.install({ time: Date.now() + 120_000 });
  await computer.goto("./#/");
  await computer.reload();
  await expect(rows(computer)).toHaveCount(2);
  await close(phone, computer);
});

/** Two devices with the same places, and a second tab on the first one: it syncs while a form stays open there. */
async function withSecondTab(browser: Browser) {
  const github = fakeGithub();
  const { page: phone, code } = await first(browser, github);
  await phone.goto("./#/");
  await pinBySearch(phone, "syndicat", /Le Syndicat/);
  await sync(phone);
  const computer = await another(browser, github, code);
  const tab = await phone.context().newPage();
  await tab.goto("./");
  return { phone, computer, tab };
}

test("a form being filled in keeps what is typed, and undoes nothing of the other device", async ({
  browser,
}) => {
  const { phone, computer, tab } = await withSecondTab(browser);
  await edit(phone);
  await phone.getByLabel("Note").fill("Ask for the terrace");
  await edit(computer);
  await computer.getByLabel("Address").fill("20 Rue Alibert");
  await computer.getByRole("button", { name: "Drinks" }).last().click();
  await save(computer);
  await sync(computer);
  await sync(tab);
  await expect.poll(async () => (await place(phone))?.address).toBe("20 Rue Alibert");
  await expect(phone.getByLabel("Note")).toHaveValue("Ask for the terrace");
  await save(phone);
  await expect
    .poll(() => place(phone))
    .toMatchObject({
      address: "20 Rue Alibert",
      note: "Ask for the terrace",
      tagIds: ["starter-food", "starter-drinks"],
    });
  await close(phone, computer);
});

test("a place deleted elsewhere while its form is filled in is said, kept, and put back when saved", async ({
  browser,
}) => {
  const { phone, computer, tab } = await withSecondTab(browser);
  const original = await place(phone);
  await edit(phone);
  await phone.getByLabel("Note").fill("Closed on Monday");
  await remove(computer);
  await sync(computer);
  await sync(tab);
  await expect(phone.getByText("This place was deleted on another device")).toBeVisible();
  await expect(phone.getByLabel("Note")).toHaveValue("Closed on Monday");
  await expect(phone.getByRole("button", { name: "Delete this place" })).toHaveCount(0);
  expect(await place(phone)).toBeUndefined();
  await save(phone);
  await expect.poll(async () => (await place(phone))?.note).toBe("Closed on Monday");
  const { createdAt, source } = original ?? {};
  expect(await place(phone)).toMatchObject({ createdAt, source });
  await sync(tab);
  await sync(computer);
  expect((await place(computer))?.note).toBe("Closed on Monday");
  await close(phone, computer);
});

test("what changed elsewhere is said before a form replaces it", async ({ browser }) => {
  const page = await newDevice(browser, async () => {});
  await page.goto("./");
  await pinBySearch(page, "petit cambodge", /Le Petit Cambodge/);
  // As a sync does, from another tab.
  const tab = await page.context().newPage();
  await tab.goto("./");
  const write = async (on: Page, note: string) => {
    await edit(on);
    await on.getByLabel("Note").fill(note);
  };
  // The form's page hears of it after the app does: this listener comes second.
  await page.evaluate(() => {
    const heard: string[] = [];
    Object.assign(window, { heard });
    new BroadcastChannel("spots-notebook").addEventListener("message", (e) => heard.push(e.data));
  });
  const heard = (text: string) =>
    expect
      .poll(() => page.evaluate(() => (window as unknown as { heard: string[] }).heard.join()))
      .toContain(text);
  await write(page, "Terrace");
  await write(tab, "Closed on Monday");
  await save(tab);
  await heard("Closed on Monday");
  await save(page);
  await expect(page.getByRole("alert")).toContainText("Closed on Monday");
  expect((await place(page))?.note).toBe("Closed on Monday");
  // Changed once more: said once more.
  await write(tab, "Closed on Tuesday");
  await save(tab);
  await heard("Closed on Tuesday");
  await save(page);
  await expect(page.getByRole("alert")).toContainText("Closed on Tuesday");
  await save(page);
  await expect.poll(async () => (await place(page))?.note).toBe("Terrace");

  // A list, the same.
  await page.goto("./#/lists");
  await page.getByRole("textbox").last().fill("Lisbon");
  await page.getByRole("button", { name: "Create" }).click();
  const describe = async (on: Page, text: string) => {
    await on.goto("./#/lists");
    await on.getByRole("button", { name: /Lisbon/ }).click();
    await on.getByRole("button", { name: "Rename" }).click();
    await on.getByLabel("Description").fill(text);
  };
  const description = async () =>
    Object.values((await stored(page)).lists).find((x) => x.name === "Lisbon")?.description;
  await describe(page, "In May");
  await describe(tab, "In June");
  await save(tab);
  await heard("In June");
  await save(page);
  await expect(page.getByRole("alert")).toContainText("In June");
  expect(await description()).toBe("In June");
  await save(page);
  await expect.poll(description).toBe("In May");
  await close(page);
});

test("a list renamed on two devices, or deleted while it is typed, loses neither", async ({
  browser,
}) => {
  const github = fakeGithub();
  const { page: phone, code } = await first(browser, github);
  await phone.goto("./#/lists");
  await phone.getByRole("textbox").last().fill("Lisbon");
  await phone.getByRole("button", { name: "Create" }).click();
  await sync(phone);
  const computer = await another(browser, github, code);
  const lists = async (page: Page) =>
    Object.values((await stored(page)).lists).filter((x) => x.deletedAt === undefined);
  const rename = async (page: Page, label: string, text: string) => {
    await page.goto("./#/lists");
    await page.getByRole("button", { name: /Lisbon/ }).click();
    await page.getByRole("button", { name: "Rename" }).click();
    await page.getByLabel(label, { exact: true }).fill(text);
  };
  const tab = await phone.context().newPage();
  await tab.goto("./");
  await rename(phone, "Description", "Three days in May");
  await rename(computer, "Name", "Lisbon and Porto");
  await save(computer);
  await sync(computer);
  await sync(tab);
  await save(phone);
  await expect
    .poll(() => lists(phone))
    .toMatchObject([{ name: "Lisbon and Porto", description: "Three days in May" }]);

  await rename(phone, "Description", "Four days in May");
  await sync(tab);
  await sync(computer);
  await computer.goto("./#/lists");
  await computer.getByRole("button", { name: /Lisbon/ }).click();
  await computer.getByRole("button", { name: "Rename" }).click();
  await computer.getByRole("button", { name: "Delete the list" }).click();
  await sync(computer);
  await sync(tab);
  await expect.poll(() => lists(phone)).toEqual([]);
  await expect(phone.getByLabel("Description")).toHaveValue("Four days in May");
  await save(phone);
  await expect.poll(() => lists(phone)).toMatchObject([{ description: "Four days in May" }]);
  await close(phone, computer);
});

test("a notebook that cannot be read whole deletes nothing elsewhere", async ({ browser }) => {
  const github = fakeGithub();
  const { page: phone, code } = await first(browser, github);
  const computer = await another(browser, github, code);
  const before = github.files.get(FILE)?.sha;
  await phone.goto("./robots.txt");
  await phone.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const open = indexedDB.open("spots", 1);
        open.onsuccess = () => {
          const tx = open.result.transaction("notebook", "readwrite");
          tx.objectStore("notebook").put('{"version":1,"places":{"damag', "doc");
          tx.oncomplete = () => {
            open.result.close();
            resolve();
          };
        };
      }),
  );
  await phone.goto("./");
  await expect(rows(phone)).toHaveCount(0);
  await openPanel(phone);
  await syncNow(phone);
  await expect(panel(phone).getByRole("alert")).toContainText("could not be read");
  await expect(phone.getByText("A part of this notebook could not be read")).toBeVisible();
  expect(github.files.get(FILE)?.sha).toBe(before);

  const download = phone.waitForEvent("download");
  await phone.getByRole("button", { name: "Download it" }).click();
  expect((await download).suggestedFilename()).toBe("spots-set-aside.json");
  await phone.getByRole("button", { name: "Go on without it" }).click();
  await expect(panel(phone).getByLabel("Private repository")).toBeVisible();
  await enterSetupCode(phone, code);
  await expectConnected(phone);
  expect(await place(phone)).toBeDefined();
  await sync(computer);
  expect(await place(computer)).toBeDefined();
  await close(phone, computer);
});

test("a place of a later version is left as it is, and told", async ({ browser }) => {
  const github = fakeGithub();
  const { page: phone, code } = await first(browser, github);
  // That version has one more state for a place.
  const later = await newDevice(browser, async (context) => {
    await serveGithub(context, github);
    await context.route(/\.js$/, async (route) => {
      const response = await route.fetch();
      const body = (await response.text()).replaceAll('"favorite"', '"wishlist"');
      await route.fulfill({ response, body });
    });
  });
  await later.goto("./");
  await join(later, code);
  await edit(later);
  await later.getByRole("button", { name: "Favourite" }).click();
  await save(later);
  await sync(later);

  await sync(phone);
  await expect(phone.getByText("One item comes from a later version")).toBeVisible();
  expect((await place(phone))?.state).toBe("try");
  // The rest still syncs, and that place goes back to no one.
  await phone.goto("./#/");
  await pinBySearch(phone, "syndicat", /Le Syndicat/);
  await sync(phone);
  await sync(later);
  expect(await place(later, "Le Syndicat")).toBeDefined();
  expect((await place(later))?.state).toBe("wishlist");
  await close(phone, later);
});

test("what a later version stored here is neither shortened nor sent by this one", async ({
  browser,
}) => {
  const github = fakeGithub();
  const { page: phone, code } = await first(browser, github);
  const computer = await another(browser, github, code);
  // That version ran in this browser, and the page of before is opened again.
  await phone.goto("./robots.txt");
  await phone.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const open = indexedDB.open("spots", 1);
        open.onsuccess = () => {
          const store = open.result.transaction("notebook", "readwrite").objectStore("notebook");
          const get = store.get("doc");
          get.onsuccess = () => {
            const doc = JSON.parse(get.result);
            for (const p of Object.values<Record<string, unknown>>(doc.places))
              Object.assign(p, { state: "wishlist", opensAt: "9:00", updatedAt: Date.now() });
            doc.routes = { r: { id: "r" } };
            store.put(JSON.stringify(doc), "doc").onsuccess = () => {
              open.result.close();
              resolve();
            };
          };
        };
      }),
  );
  const later = { state: "wishlist", opensAt: "9:00" };
  await phone.goto("./");
  await expect(rows(phone)).toHaveCount(1);
  await edit(phone);
  await phone.getByLabel("Note").fill("Ask for the terrace");
  await save(phone);
  await expect.poll(async () => (await place(phone))?.note).toBe("Ask for the terrace");
  expect(await place(phone)).toMatchObject(later);
  expect(await stored(phone)).toMatchObject({ routes: { r: { id: "r" } } });

  await sync(phone);
  await expect(phone.getByText("comes from a later version")).toBeVisible();
  await phone.goto("./#/");
  await pinBySearch(phone, "syndicat", /Le Syndicat/);
  await sync(phone);
  await sync(computer);
  expect(await place(computer, "Le Syndicat")).toBeDefined();
  expect(await place(computer)).toMatchObject({ state: "try", note: "" });
  expect(await place(phone)).toMatchObject(later);
  await close(phone, computer);
});

test("a tab that missed a change does not undo it with its own", async ({ browser }) => {
  const page = await newDevice(browser, async () => {});
  await page.goto("./");
  await pinBySearch(page, "petit cambodge", /Le Petit Cambodge/);
  const deaf = await page.context().newPage();
  await deaf.addInitScript(() => {
    BroadcastChannel.prototype.addEventListener = () => {};
  });
  await deaf.goto("./");
  await edit(deaf);
  await deaf.getByLabel("Note").fill("Ask for the terrace");
  await edit(page);
  await page.getByLabel("Address").fill("20 Rue Alibert");
  await save(page);
  await expect.poll(async () => (await place(page))?.address).toBe("20 Rue Alibert");
  await save(deaf);
  await expect.poll(async () => (await place(page))?.note).toBe("Ask for the terrace");
  expect((await place(page))?.address).toBe("20 Rue Alibert");
  // It holds the change now, and its next one does not undo it either.
  await edit(deaf);
  await expect(deaf.getByLabel("Address")).toHaveValue("20 Rue Alibert");
  await deaf.getByRole("button", { name: "Visited" }).click();
  await save(deaf);
  await expect
    .poll(() => place(page))
    .toMatchObject({ state: "visited", address: "20 Rue Alibert", note: "Ask for the terrace" });
  await close(page);
});

test("a setup that failed is not told as on", async ({ browser }) => {
  const github = fakeGithub();
  const page = await newDevice(browser, (context) => serveGithub(context, github));
  await page.goto("./");
  await pinBySearch(page, "petit cambodge", /Le Petit Cambodge/);
  github.fail = (method) => (method === "PUT" ? 500 : undefined);
  await openPanel(page);
  await connectGithub(page);
  await expect(panel(page).getByRole("alert")).not.toBeEmpty({ timeout: 30_000 });
  await page.goto("./#/menu");
  await expect(page.getByText("Setup not finished")).toBeVisible();
  await page.reload();
  await expect(page.getByText("Setup not finished")).toBeVisible();
  await close(page);
});
