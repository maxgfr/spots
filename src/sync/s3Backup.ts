/**
 * The JSON backup a former version kept in an S3 bucket, on demand. The bucket and its keys are
 * remembered on this device, the secret key encrypted, until the copy there was brought back or its
 * owner has them forgotten. The bucket itself is left as it is.
 */
import { signal } from "@preact/signals";
import { secureStorage } from "llm-connect";
import { unlessErased } from "../store/store";
import { type ImportCounts, restoreFile } from "./restore";
import { getObject, type S3Credentials, S3Error, type S3Target } from "./s3";

export type S3Link = S3Target & S3Credentials;

type Prefs = Partial<Omit<S3Link, "secretAccessKey">>;

/** The secret key as it was kept, encrypted at rest by llm-connect's secureStorage. */
const vault = secureStorage<Prefs>({ prefsKey: "spots:s3", dbName: "spots-s3" });

/** The remembered bucket; undefined until it is loaded. */
export const s3Target = signal<S3Link | null | undefined>(undefined);

/** Loads the remembered bucket once, into `s3Target`. */
export async function loadS3Target(): Promise<void> {
  if (s3Target.value !== undefined) return;
  const saved = await vault.loadDraft?.().catch(() => null);
  const { endpoint, region, bucket, key, pathStyle, accessKeyId } = saved ?? {};
  s3Target.value =
    saved?.apiKey && region && bucket && key && accessKeyId
      ? {
          endpoint: String(endpoint ?? ""),
          region,
          bucket,
          key,
          pathStyle: pathStyle === true,
          accessKeyId,
          secretAccessKey: saved.apiKey,
        }
      : null;
}

/** Forgets the bucket and its keys on this device. The object stays in the bucket. */
export async function forgetS3Target(): Promise<void> {
  await vault.clear();
  s3Target.value = null;
}

/** Joins the backup object with the notebook, and resolves to what it holds once that is stored. */
export async function importFromS3(l: S3Link): Promise<ImportCounts> {
  const file = await unlessErased(() => getObject(l, l));
  if (!file) throw new S3Error("not-found", "The object is not in the bucket");
  const counts = await restoreFile(file.content);
  if (!counts) throw new S3Error("not-a-backup", "The object is not a spots backup");
  return counts;
}
