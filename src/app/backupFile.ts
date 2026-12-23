/** The notebook as a file: a backup to keep, or its places for another map app. */
import { exportBackup } from "../import/backup";
import { gpxName, toGpx } from "../share/gpx";
import type { Place } from "../store/model";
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

export function downloadGpx(title: string, places: readonly Place[]): void {
  downloadText(gpxName(title), toGpx(title, places, doc.value.tags), "application/gpx+xml");
}
