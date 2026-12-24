import { expect, test } from "bun:test";
import { emptyDoc } from "../store/model";
import { exportBackup, parseBackup, parseOwnFile } from "./backup";

const list = { id: "l", name: "Paris", description: "", createdAt: 1, updatedAt: 1 };
const doc = { ...emptyDoc(), lists: { l: list } };

test("what spots writes is its own: a backup, a sync file, a bare notebook, an empty one", () => {
  for (const text of [
    exportBackup(doc, 0),
    `\uFEFF${exportBackup(doc, 0)}`,
    JSON.stringify({ app: "spots", version: 1, doc }),
    JSON.stringify({ doc }),
    JSON.stringify(doc),
  ]) {
    expect(parseOwnFile(text)).toEqual(doc);
  }
  expect(parseOwnFile(JSON.stringify(emptyDoc()))).toEqual(emptyDoc());
});

test("anything else is not, however close: it would be written over", () => {
  for (const text of [
    "",
    "null",
    "[]",
    '{"version":1}',
    '{"version":1,"name":"x"}',
    '{"doc":{"version":1}}',
    '{"tags":["a","b"]}',
    '{"lists":{"todo":{"name":"Todo","items":[1]}}}',
    '{"lists":[{"name":"Groceries","updatedAt":1,"items":["milk"]}]}',
    '{"version":1,"places":{},"settings":{}}',
    '{"app":"other","version":1,"doc":{"version":1,"places":{}}}',
    '{"app":"spots","version":2,"doc":{"version":1,"places":{}}}',
  ]) {
    expect(parseOwnFile(text)).toBeNull();
  }
});

test("a file made by hand can still be imported, which writes over nothing", () => {
  const text = '{"lists":{"l":{"name":"Paris"}}}';
  expect(parseOwnFile(text)).toBeNull();
  expect(parseBackup(text)?.lists.l?.name).toBe("Paris");
});
