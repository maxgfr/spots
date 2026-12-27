/** A backup file of a former version, brought back into the notebook. */
import { isWhole, parseBackup } from "../import/backup";
import { alive } from "../store/model";
import { restoreIn, stored } from "../store/store";

export interface ImportCounts {
  places: number;
  lists: number;
  tags: number;
  /** Everything in the file could be read. */
  whole: boolean;
}

/**
 * Joins a backup with the notebook: the newer edit of every record wins, and what was deleted since
 * comes back. Resolves to what the file holds once all of it is stored, to null when it is no backup.
 */
export async function restoreFile(text: string): Promise<ImportCounts | null> {
  const backup = parseBackup(text);
  if (!backup) return null;
  restoreIn(backup);
  await stored();
  return {
    places: alive(backup.places).length,
    lists: alive(backup.lists).length,
    tags: alive(backup.tags).length,
    whole: isWhole(text, backup),
  };
}
