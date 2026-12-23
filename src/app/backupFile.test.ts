import { expect, test } from "bun:test";
import { backupName } from "./backupFile";

test("a backup is named by the local day", () => {
  // Half past midnight on the 2nd: still the 1st in Greenwich for whoever lives east of it.
  expect(backupName(new Date(2026, 2, 2, 0, 30))).toBe("spots-2026-03-02.json");
  expect(backupName(new Date(2026, 11, 31, 23, 59))).toBe("spots-2026-12-31.json");
});
