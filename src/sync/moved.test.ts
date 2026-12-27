import { expect, test } from "bun:test";
import { staysDeleted } from "./moved";

const deletion = { updatedAt: 50, deletedAt: 50 };

test("a deletion of the former sync holds against what it already covered", () => {
  expect(staysDeleted(deletion, { updatedAt: 40 }, { at: 100 })).toBe(true);
  // Edited after it was deleted here, or since the move.
  expect(staysDeleted(deletion, { updatedAt: 60 }, { at: 100 })).toBe(false);
  expect(staysDeleted({ updatedAt: 150, deletedAt: 150 }, { updatedAt: 120 }, { at: 100 })).toBe(
    false,
  );
});

test("without a former sync, or after an erasure of this device, nothing is deleted elsewhere", () => {
  expect(staysDeleted(deletion, { updatedAt: 40 }, {})).toBe(false);
  expect(staysDeleted(deletion, { updatedAt: 40 }, { at: 100, erasedAt: 50 })).toBe(false);
  expect(staysDeleted(deletion, { updatedAt: 40 }, { at: 100, erasedAt: 45 })).toBe(true);
});
