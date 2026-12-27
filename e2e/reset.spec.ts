import { expect, test } from "@playwright/test";
import { english, fakeGeocoder, pinBySearch, stored } from "./helpers";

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
  // The settings and safety copies of the sync go first.
  await expect(page.getByText("Notebook erased")).toBeVisible();
  await page.goto("./");
  await page.reload();
  await expect(page.getByText("Le Petit Cambodge")).toHaveCount(0);
  // The starter tags are back.
  await expect(page.getByRole("button", { name: "Food" }).first()).toBeVisible();
});

test("what is erased or deleted leaves nothing of itself here", async ({ page }) => {
  await page.goto("./");
  await pinBySearch(page, "petit cambodge", /Le Petit Cambodge/);
  await page.getByRole("button", { name: "Edit" }).click();
  await page.getByLabel("Note").fill("The code of the door");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  const text = async () => JSON.stringify(await stored(page));
  await expect.poll(text).toContain("The code of the door");
  await page.goto("./#/menu");
  await page.getByRole("button", { name: "Erase all data…" }).click();
  await page.getByRole("button", { name: "Erase everything" }).click();
  await expect.poll(text).not.toContain("Cambodge");
  expect(await text()).not.toContain("The code of the door");
  expect(await text()).not.toContain("48.87");
  // The deletion itself stays, for another tab.
  expect(await text()).toContain('"deletedAt"');
});
