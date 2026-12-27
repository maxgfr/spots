import { type Browser, expect, type Page, test } from "@playwright/test";
import { sealPairing } from "../src/sync/pairCrypto";
import {
  connectGithub,
  expectConnected,
  type FakeGithub,
  fakeGithub,
  panel,
  serveGithub,
} from "./fake-github";
import { former, hasToken, type Remote, serveFormer } from "./former";
import { english, fakeGeocoder, newDevice, pinBySearch } from "./helpers";

test.beforeEach(async ({ page }) => {
  await fakeGeocoder(page);
  await english(page);
});

/** Pins a place, sets the storage up and shows the QR code: its link and the code beside it. */
async function showQr(page: Page, github: FakeGithub) {
  await serveGithub(page.context(), github);
  await page.goto("./");
  await pinBySearch(page, "petit cambodge", /Le Petit Cambodge/);
  await page.goto("./#/sync");
  await expect(page.getByRole("button", { name: "Link a phone" })).toHaveCount(0);
  await page.getByRole("button", { name: "Set up your storage" }).click();
  await connectGithub(page);
  await expectConnected(page);
  // The pairing's cryptography (pqbox, Argon2id) runs in its worker, off the page's thread.
  const worker = page.waitForEvent("worker", (w) => w.url().endsWith("/pair-worker.js"));
  await page.getByRole("button", { name: "Link a phone" }).click();
  await worker;
  const qr = page.getByRole("img", { name: "QR code to link a phone" });
  await expect(qr).toBeVisible();
  return {
    qr,
    url: (await qr.getAttribute("data-url")) ?? "",
    code: (await page.locator(".pair-code").textContent()) ?? "",
  };
}

const phoneOn = (browser: Browser, github: FakeGithub) =>
  newDevice(browser, (context) => serveGithub(context, github));

test("a phone joins the sync by scanning the QR code and typing its code", async ({
  page,
  browser,
}) => {
  const github = fakeGithub();
  const { qr, url, code } = await showQr(page, github);
  expect(url).toMatch(/^http:\/\/localhost:\d+\/#pair=[\w-]+$/);
  expect(code).toMatch(/^[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}$/);

  const phone = await phoneOn(browser, github);
  await phone.goto(url);
  await expect(phone.getByRole("heading", { name: "Link this device" })).toBeVisible();
  // The payload left the address bar as soon as it was read.
  expect(phone.url()).not.toContain("pair=");

  const field = phone.getByLabel("Pairing code");
  const wrong = `${code[0] === "A" ? "B" : "A"}${code.slice(1)}`;
  await field.fill(wrong);
  await phone.getByRole("button", { name: "Link this device" }).click();
  await expect(phone.getByRole("alert")).toContainText("not the code shown under the QR code");

  // Typed in lowercase, without the dash. The storage does not answer at first.
  github.fail = () => 500;
  await field.fill(code.replace("-", "").toLowerCase());
  await phone.getByRole("button", { name: "Link this device" }).click();
  await expect(phone.getByRole("alert")).toContainText("could not be connected to your storage");
  github.fail = () => undefined;
  await phone.getByRole("button", { name: "Link this device" }).click();
  await expect(phone.getByText("Linked: your places are here")).toBeVisible();
  await expect(phone.getByText("Le Petit Cambodge")).toBeVisible();
  // The same file, not a new one.
  expect([...github.files.keys()]).toEqual(["localkeep/spots.lk"]);
  await phone.goto("./#/sync");
  await expect(panel(phone).getByText("Connected to GitHub")).toBeVisible();

  // Hidden, then shown again: a fresh pairing each time.
  await page.getByRole("button", { name: "Hide" }).click();
  await expect(qr).toHaveCount(0);
  await page.getByRole("button", { name: "Link a phone" }).click();
  await expect(qr).toBeVisible();
  expect(await qr.getAttribute("data-url")).not.toBe(url);
  await phone.context().close();
});

test("a device not linked yet opens a pasted pairing link", async ({ page, browser }) => {
  const github = fakeGithub();
  const { url, code } = await showQr(page, github);
  const phone = await phoneOn(browser, github);
  await phone.goto("./#/sync");
  await expect(phone.getByText("Link from another device")).toBeVisible();
  await expect(phone.getByRole("button", { name: "Scan the QR code" })).toBeVisible();

  const field = phone.getByLabel("Or paste its link");
  await field.fill(url.replace(/^http:\/\/localhost:\d+/, "https://example.com"));
  await phone.getByRole("button", { name: "Open the link" }).click();
  await expect(phone.getByRole("alert")).toContainText("This is not a spots pairing link");

  await field.fill(` ${url} `);
  await phone.getByRole("button", { name: "Open the link" }).click();
  await expect(phone.getByRole("heading", { name: "Link this device" })).toBeVisible();
  expect(phone.url()).not.toContain("pair=");
  await phone.getByLabel("Pairing code").fill(code);
  await phone.getByRole("button", { name: "Link this device" }).click();
  await expect(phone.getByText("Linked: your places are here")).toBeVisible();
  await expect(phone.getByText("Le Petit Cambodge")).toBeVisible();
  await phone.context().close();
});

/** The link of a device not updated yet, which opens with ABCD-EFGH. */
function formerLink(access: object): string {
  const plain = { token: "good-token", exp: Date.now() + 60_000, ...access };
  const bytes = sealPairing("ABCDEFGH", new TextEncoder().encode(JSON.stringify(plain)));
  return `./#pair=${Buffer.from(bytes).toString("base64url")}`;
}

test("a device that syncs is asked before the copy of an old one goes to its storage", async ({
  page,
  browser,
}) => {
  const github = fakeGithub();
  const { url, code } = await showQr(page, github);
  const phone = await phoneOn(browser, github);
  await phone.goto(url);
  await phone.getByLabel("Pairing code").fill(code);
  await phone.getByRole("button", { name: "Link this device" }).click();
  await expect(phone.getByText("Linked: your places are here")).toBeVisible();

  const remote: Remote = { calls: [], content: former("gist").remote };
  await phone.context().unrouteAll();
  await serveFormer(phone.context(), remote);
  await phone.goto(formerLink({}));
  await phone.reload();
  await phone.goto("./");
  await phone.goto(formerLink({}));
  await phone.getByLabel("Pairing code").fill("ABCD-EFGH");
  await phone.getByRole("button", { name: "Continue" }).click();
  await expect(phone.getByText("That device has an old version")).toBeVisible();
  await expect(phone.getByText("go to GitHub too")).toBeVisible();
  const read = () => remote.calls.filter((call) => call.startsWith("GET /gists"));
  expect(read()).toEqual([]);
  await phone.getByRole("button", { name: "Bring in its places" }).click();
  await expect(phone.getByRole("heading", { name: "Your own storage" })).toBeVisible();
  expect(read()).not.toEqual([]);
  await phone.goto("./#/");
  await expect(phone.locator(".place-row")).toHaveCount(3);
  await phone.context().close();
});

for (const [name, access] of [
  ["a gist", {}],
  [
    "a repository",
    {
      target: { kind: "repo", owner: "tester", repo: "notes", branch: "main", path: "spots.json" },
    },
  ],
] as const) {
  test(`the QR code of a device not updated yet, synced with ${name}, brings its places`, async ({
    browser,
  }) => {
    const remote: Remote = { calls: [], content: former("gist").remote };
    const phone = await newDevice(browser, (context) => serveFormer(context, remote));
    const backup = { owner: "tester", repo: "notes", branch: "main", path: "spots.json" };
    await phone.goto(formerLink({ ...access, backup }));
    await phone.getByLabel("Pairing code").fill("ABCD-EFGH");
    await phone.getByRole("button", { name: "Link this device" }).click();
    await expect(phone.getByRole("heading", { name: "Your own storage" })).toBeVisible();
    await expect(phone.getByText("Sync has moved to your own storage")).toBeVisible();
    // Its token is not kept, and nothing was written there.
    expect(await hasToken(phone)).toBe(false);
    expect(remote.calls.filter((call) => !call.startsWith("GET "))).toEqual([]);
    // The repository it backs up to can still be read here.
    await expect(phone.getByText("Your backup on GitHub")).toBeVisible();
    await phone.goto("./#/");
    await expect(phone.locator(".place-row")).toHaveCount(2);
    await phone.context().close();
  });
}

test("a refused camera says so, and the link can still be pasted", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      configurable: true,
      value: () => Promise.reject(new DOMException("Permission denied", "NotAllowedError")),
    });
  });
  await page.goto("./#/sync");
  const scan = page.getByRole("button", { name: "Scan the QR code" });
  await scan.click();
  await expect(page.getByRole("alert")).toContainText("Camera access was refused");
  await expect(scan).toBeFocused();
  await expect(page.getByLabel("Or paste its link")).toBeVisible();
});
