/** What a person made must not be lost: slow or full storage, two tabs, clocks, erasing, leaving. */
import { expect, type Page, test } from "@playwright/test";
import { connect, english, fakeGeocoder, fakeGitHub, pinBySearch } from "./helpers";

test.beforeEach(async ({ page }) => {
  await fakeGeocoder(page);
  await english(page);
});

const rows = (page: Page) => page.locator(".place-row");

function backup(places: Record<string, unknown>[], lists: Record<string, unknown>[] = []) {
  const keyed = (all: Record<string, unknown>[]) =>
    Object.fromEntries(all.map((r) => [r.id, { createdAt: 1, updatedAt: 1, ...r }]));
  const doc = { version: 1, places: keyed(places), tags: {}, lists: keyed(lists) };
  return Buffer.from(JSON.stringify({ app: "spots", version: 1, doc }));
}

async function importBackups(page: Page, ...files: { name: string; buffer: Buffer }[]) {
  await page.goto("./#/import");
  await page
    .locator('input[type="file"]')
    .setInputFiles(files.map((f) => ({ ...f, mimeType: "application/json" })));
  await page.getByRole("button", { name: "Import", exact: true }).click();
}

test("a database slow to open when the page starts does not cost the notebook", async ({
  page,
}) => {
  await page.goto("./");
  await pinBySearch(page, "petit cambodge", /Le Petit Cambodge/);
  await page.goto("./");
  await expect(rows(page)).toHaveCount(1);
  // At the next opening the first request gets no answer, as on a phone short of memory.
  await page.addInitScript(() => {
    if (sessionStorage.getItem("slow")) return;
    sessionStorage.setItem("slow", "1");
    const open = IDBFactory.prototype.open;
    let first = true;
    IDBFactory.prototype.open = function (...args: [string, number?]) {
      if (args[0] !== "spots" || !first) return open.apply(this, args);
      first = false;
      return {} as IDBOpenDBRequest;
    };
  });
  await page.reload();
  await expect(rows(page)).toHaveCount(1, { timeout: 15_000 });
  await page.reload();
  await expect(rows(page)).toHaveCount(1);
});

test("two tabs that cannot hear each other keep both their places", async ({ page, context }) => {
  // An older Safari has no BroadcastChannel; a tab asleep in the background does not listen.
  await context.addInitScript(() => {
    (window as unknown as { BroadcastChannel: unknown }).BroadcastChannel = undefined;
  });
  const second = await context.newPage();
  await fakeGeocoder(second);
  await english(second);
  await page.goto("./");
  await second.goto("./");
  await expect(second.getByRole("heading", { name: "Your notebook is empty" })).toBeVisible();
  await pinBySearch(page, "petit cambodge", /Le Petit Cambodge/);
  await expect(page.getByRole("heading", { level: 1, name: "Le Petit Cambodge" })).toBeVisible();
  await pinBySearch(second, "syndicat", /Le Syndicat/);
  await expect(second.getByRole("heading", { level: 1, name: "Le Syndicat" })).toBeVisible();
  await second.goto("./");
  await expect(rows(second)).toHaveCount(2);
  await page.goto("./");
  await page.reload();
  await expect(rows(page)).toHaveCount(2);
});

test("a backup imported after erasing everything brings it all back", async ({ page }) => {
  await page.goto("./");
  await pinBySearch(page, "petit cambodge", /Le Petit Cambodge/);
  await page.goto("./#/menu");
  await page.getByRole("button", { name: "Erase all data…" }).click();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download a backup first" }).click();
  const file = await (await download).path();
  await page.getByRole("button", { name: "Erase everything" }).click();
  await page.goto("./#/import");
  await page.locator('input[type="file"]').setInputFiles(file);
  await page.getByRole("button", { name: "Import", exact: true }).click();
  await expect(page.getByText("1 place added")).toBeVisible();
  await page.goto("./");
  await expect(rows(page)).toHaveCount(1);
  await page.reload();
  await expect(rows(page)).toHaveCount(1);
});

test("two backups picked together both come in", async ({ page }) => {
  const at = { lat: 48.87, lng: 2.37 };
  await page.goto("./");
  await importBackups(
    page,
    { name: "phone.json", buffer: backup([{ id: "a", name: "From the phone", ...at }]) },
    { name: "computer.json", buffer: backup([{ id: "b", name: "From the computer", ...at }]) },
  );
  await page.goto("./");
  await expect(rows(page)).toHaveCount(2);
});

test("an edit holds against a record stamped by a clock that runs ahead", async ({ page }) => {
  const github = fakeGitHub();
  await github.attach(page);
  await page.goto("./");
  const ahead = Date.now() + 86_400_000;
  await importBackups(page, {
    name: "phone.json",
    buffer: backup([{ id: "a", name: "Holybelly", lat: 48.87, lng: 2.36, updatedAt: ahead }]),
  });
  await connect(page, "good-token");
  await expect(page.getByText("@tester")).toBeVisible();
  await page.goto("./#/p/a");
  await page.getByRole("button", { name: "Visited" }).click();
  await expect
    .poll(() => [...github.gists.values()][0]?.content ?? "", { timeout: 10_000 })
    .toContain('"visited"');
  await expect(page.getByRole("button", { name: "Visited", pressed: true })).toBeVisible();
});

test("a gist this version cannot read is left alone", async ({ page }) => {
  const github = fakeGitHub();
  await github.attach(page);
  const newer = '{"app":"spots","version":2,"doc":{"version":2,"spots":[]}}';
  github.gists.set("g0", {
    description: "spots — my places (https://maxgfr.github.io/spots/)",
    content: newer,
  });
  await page.goto("./");
  await pinBySearch(page, "petit cambodge", /Le Petit Cambodge/);
  await connect(page, "good-token");
  await expect(page.getByText("not a notebook this version can read").first()).toBeVisible();
  expect(github.gists.get("g0")?.content).toBe(newer);
});

test("a full storage is told on every screen, and saves again once there is room", async ({
  page,
}) => {
  await page.clock.install();
  await page.addInitScript(() => {
    const set = Storage.prototype.setItem;
    const put = IDBObjectStore.prototype.put;
    const full = () => sessionStorage.getItem("room") === null;
    const refuse = () => {
      throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
    };
    Storage.prototype.setItem = function (...args) {
      return this === localStorage && full() ? refuse() : set.apply(this, args);
    };
    IDBObjectStore.prototype.put = function (...args) {
      return full() ? refuse() : put.apply(this, args);
    };
  });
  await page.goto("./");
  await pinBySearch(page, "petit cambodge", /Le Petit Cambodge/);
  await expect(page.getByRole("alert")).toContainText("Not saved");
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download a backup" }).click();
  expect((await download).suggestedFilename()).toMatch(/^spots-\d{4}-\d\d-\d\d\.json$/);
  await page.evaluate(() => sessionStorage.setItem("room", "1"));
  await page.clock.fastForward(20_000);
  await expect(page.getByRole("alert")).toHaveCount(0);
  await page.goto("./");
  await page.reload();
  await expect(rows(page)).toHaveCount(1);
});

test("a form left by mistake can be taken up again", async ({ page }) => {
  await page.goto("./");
  await pinBySearch(page, "petit cambodge", /Le Petit Cambodge/);
  await page.getByRole("button", { name: "Edit" }).click();
  await page.getByLabel("Note").fill("Ask for the terrace, the bo bun is enough for two");
  await page.getByRole("button", { name: "spots, back to the map" }).click();
  await page.getByRole("button", { name: "Resume" }).click();
  await expect(page.getByLabel("Note")).toHaveValue(/Ask for the terrace/);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  // Saved, and back on the map it was resumed from.
  await rows(page).first().click();
  await expect(page.getByText("Ask for the terrace")).toBeVisible();
  await expect(page.getByRole("button", { name: "Resume" })).toHaveCount(0);

  // The same for a place not pinned yet.
  await page.getByPlaceholder("Search a place, paste a link…").fill("syndicat");
  await page.getByRole("button", { name: /Le Syndicat/ }).click();
  await page.getByLabel("Note").fill("Cocktails");
  await page.getByRole("button", { name: "4 stars" }).click();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await page.getByRole("button", { name: "Resume" }).click();
  await expect(page.getByLabel("Note")).toHaveValue("Cocktails");
  await expect(page.getByRole("button", { name: "4 stars", pressed: true })).toBeVisible();
  await page.getByRole("button", { name: "Pin it" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Le Syndicat" })).toBeVisible();
});

test("renaming a list just after opening its page keeps its description", async ({ page }) => {
  await page.goto("./");
  await importBackups(page, {
    name: "spots.json",
    buffer: backup([], [{ id: "l", name: "Lisbon", description: "Our week in May" }]),
  });
  await page.goto("./#/list/l");
  await page.reload();
  await page.getByRole("button", { name: "Rename" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Lisbon in May");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Lisbon in May" })).toBeVisible();
  await expect(page.getByText("Our week in May")).toBeVisible();
});

test("a tag or a list deleted by mistake comes back with its places", async ({ page }) => {
  await page.goto("./");
  await pinBySearch(page, "petit cambodge", /Le Petit Cambodge/);
  await page.goto("./#/tags");
  await page.getByRole("button", { name: /^Food/ }).last().click();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.locator(".menu-item", { hasText: "Food" })).toContainText("1 place");

  await page.goto("./#/lists");
  await page.getByLabel("New list name").fill("Weekend");
  await page.getByRole("button", { name: "Create" }).click();
  await page.getByRole("button", { name: "Rename" }).click();
  await page.getByRole("button", { name: "Delete the list" }).click();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByRole("button", { name: /Weekend/ })).toBeVisible();
});

test("changing the language leaves the tags of the notebook as they are", async ({ page }) => {
  await page.goto("./");
  const names = () => page.locator(".filters .filter").allInnerTexts();
  await expect(page.locator(".filters .filter")).toHaveCount(5);
  const before = await names();
  await page.goto("./#/menu");
  await page.getByRole("button", { name: "Français" }).click();
  await page.reload();
  await expect(page.getByText("Ce qui sort de cet appareil")).toBeVisible();
  await page.waitForTimeout(500);
  expect(await names()).toEqual(before);
});
