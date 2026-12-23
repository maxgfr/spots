import { expect, test } from "@playwright/test";
import { connect, english, fakeGeocoder, fakeGitHub, pinBySearch } from "./helpers";

test.beforeEach(async ({ page }) => {
  await fakeGeocoder(page);
  await english(page);
});

test("erasing all data asks first, survives a reload, and can be undone", async ({ page }) => {
  await page.goto("./");
  await pinBySearch(page, "petit cambodge", /Le Petit Cambodge/);
  await page.goto("./#/menu");

  await page.getByRole("button", { name: "Erase all data…" }).click();
  await expect(page.getByText("Erase 1 place, 0 lists")).toBeVisible();
  await page.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: "Erase all data…" }).click();
  await page.getByRole("button", { name: "Erase everything" }).click();
  await page.getByRole("button", { name: "Undo" }).click();
  await page.goto("./");
  await expect(page.getByText("Le Petit Cambodge")).toBeVisible();

  await page.goto("./#/menu");
  await page.getByRole("button", { name: "Erase all data…" }).click();
  await page.getByRole("button", { name: "Erase everything" }).click();
  await page.goto("./");
  await page.reload();
  await expect(page.getByText("Le Petit Cambodge")).toHaveCount(0);
  // The starter tags are back.
  await expect(page.getByRole("button", { name: "Food" }).first()).toBeVisible();
});

test("what is erased or deleted leaves nothing of itself, here or on GitHub", async ({ page }) => {
  const github = fakeGitHub();
  await github.attach(page);
  await page.goto("./");
  await pinBySearch(page, "petit cambodge", /Le Petit Cambodge/);
  await page.getByRole("button", { name: "Edit" }).click();
  await page.getByLabel("Note").fill("The code of the door");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await connect(page, "good-token");
  const remote = () => [...github.gists.values()][0]?.content ?? "";
  await expect.poll(remote).toContain("The code of the door");

  await page.goto("./#/menu");
  await page.getByRole("button", { name: "Erase all data…" }).click();
  await page.getByRole("button", { name: "Erase everything" }).click();
  // The deletion itself still travels.
  await expect.poll(remote, { timeout: 10_000 }).toContain('"deletedAt"');
  expect(remote()).not.toContain("The code of the door");
  expect(remote()).not.toContain("Cambodge");
  expect(remote()).not.toContain("48.87");
  const stored = () =>
    page.evaluate(
      () =>
        new Promise<string>((resolve) => {
          const open = indexedDB.open("spots");
          open.onsuccess = () => {
            const get = open.result.transaction("notebook").objectStore("notebook").get("doc");
            get.onsuccess = () => resolve(get.result as string);
          };
        }),
    );
  await expect.poll(stored).not.toContain("Cambodge");
});
