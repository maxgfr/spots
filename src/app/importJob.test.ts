import { afterEach, expect, test } from "bun:test";
import { exportBackup } from "../import/backup";
import { emptyDoc } from "../store/model";
import { replaceDoc, tags } from "../store/store";
import { addFiles, error, reset, run } from "./importJob";

afterEach(() => {
  reset();
  replaceDoc(emptyDoc());
});

test("a backup made before the first place brings its tags back", async () => {
  const tag = { name: "Ramen", color: "plum" as const, icon: "utensils" };
  const doc = {
    ...emptyDoc(),
    tags: { ramen: { ...tag, id: "ramen", createdAt: 1, updatedAt: 1 } },
  };
  await addFiles([new File([exportBackup(doc, 0)], "spots.json")]);
  expect(error.value).toBeNull();
  await run();
  expect(tags.value.map((t) => t.name)).toEqual(["Ramen"]);
});
