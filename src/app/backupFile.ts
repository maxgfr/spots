/** The notebook as a file to keep, from the menu, the import screen and the storage warning. */
import { exportBackup } from "../import/backup";
import { doc } from "../store/store";
import { downloadText } from "../ui/ui";

/** "spots-2026-12-23.json", by the calendar on the wall and not by Greenwich's. */
export function backupName(now: Date): string {
  const two = (n: number) => String(n).padStart(2, "0");
  return `spots-${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}.json`;
}

export function downloadBackup(): void {
  const now = new Date();
  downloadText(backupName(now), exportBackup(doc.value, now.getTime()));
}
