/**
 * The JSON backup a former version kept in a GitHub repository, on demand. The repository and its
 * token are remembered on this device, the token encrypted, until the copy there was brought back
 * or its owner has them forgotten. The repository itself is left as it is.
 */
import { signal } from "@preact/signals";
import { secureStorage } from "llm-connect";
import { unlessErased } from "../store/store";
import { GitHubError } from "./github";
import type { PairBackup } from "./pair";
import { type RepoTarget, readFile } from "./repo";
import { type ImportCounts, restoreFile } from "./restore";

/** The token as it was kept, encrypted at rest by llm-connect's secureStorage. */
const vault = secureStorage<Partial<RepoTarget>>({
  prefsKey: "spots:github-repo",
  dbName: "spots-github-repo",
});

/** The remembered repository; undefined until it is loaded. */
export const repoTarget = signal<PairBackup | null | undefined>(undefined);

/** Loads the remembered repository once, into `repoTarget`. */
export async function loadRepoTarget(): Promise<void> {
  if (repoTarget.value !== undefined) return;
  const saved = await vault.loadDraft?.().catch(() => null);
  const { owner, repo, branch, path } = saved ?? {};
  repoTarget.value =
    saved?.apiKey && owner && repo && branch && path
      ? { token: saved.apiKey, owner, repo, branch, path }
      : null;
}

/** Remembers the repository that a device not updated yet hands over with its QR code. */
export async function saveRepoTarget({ token, ...target }: PairBackup): Promise<boolean> {
  const kept = await vault
    .save({ apiKey: token, model: "", ...target }, { rememberKey: true })
    .catch(() => false);
  repoTarget.value = { token, ...target };
  return kept !== false;
}

/** Forgets the repository and its token on this device. The file stays on GitHub. */
export async function forgetRepoTarget(): Promise<void> {
  await vault.clear();
  repoTarget.value = null;
}

/** Joins the backup file with the notebook, and resolves to what it holds once that is stored. */
export async function importFromRepo({ token, ...target }: PairBackup): Promise<ImportCounts> {
  const file = await unlessErased(() => readFile(token, target));
  if (!file) throw new GitHubError("not-found", "The file is not in the repository");
  const counts = await restoreFile(file.content);
  if (!counts) throw new GitHubError("not-a-backup", "The file is not a spots backup");
  return counts;
}
