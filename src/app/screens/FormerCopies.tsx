/**
 * The backups a former version kept on demand, in an S3 bucket or a GitHub repository: the way to
 * bring the copy there back, until it is used or dismissed. Nothing is read before it is asked for.
 */
import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import { fmt, l, plural, tr } from "../../i18n";
import { GitHubError } from "../../sync/github";
import { repoFileUrl } from "../../sync/repo";
import {
  forgetRepoTarget,
  importFromRepo,
  loadRepoTarget,
  repoTarget,
} from "../../sync/repoBackup";
import type { ImportCounts } from "../../sync/restore";
import { endpointHost, S3Error, type S3ErrorCode } from "../../sync/s3";
import { forgetS3Target, importFromS3, loadS3Target, s3Target } from "../../sync/s3Backup";
import { Icon } from "../../ui/icons";
import { toast } from "../../ui/ui";
import { FORMER_ERRORS } from "./Moved";

type Text = ReturnType<typeof l>;

const S3_ERRORS: Record<S3ErrorCode, Text> = {
  auth: l(
    "S3 refused its keys, which may have been revoked.",
    "S3 a refusé ses clés, qui ont peut-être été révoquées.",
  ),
  "not-found": l(
    "The copy, or its bucket, is no longer there.",
    "La copie, ou son bucket, n'est plus là.",
  ),
  network: l(
    "The bucket could not be reached: you are offline, or its CORS settings no longer let this site in.",
    "Le bucket est injoignable : tu es hors ligne, ou ses réglages CORS n'autorisent plus ce site.",
  ),
  "bad-config": l("The bucket's address no longer works.", "L'adresse du bucket ne marche plus."),
  "not-a-backup": l(
    "The file is not a backup this version can read.",
    "Le fichier n'est pas une sauvegarde que cette version sait lire.",
  ),
  server: l("S3 ran into an error.", "S3 a rencontré une erreur."),
};

function errorText(err: unknown): string {
  if (err instanceof S3Error) return tr(S3_ERRORS[err.code]);
  return tr(FORMER_ERRORS[err instanceof GitHubError ? err.code : "storage"]);
}

export function FormerCopies() {
  useEffect(() => {
    void loadS3Target();
    void loadRepoTarget();
  }, []);
  const s3 = s3Target.value;
  const repo = repoTarget.value;
  const host = s3 && endpointHost(s3);
  return (
    <>
      {s3 && (
        <Copy
          title={tr(l("Your backup on S3", "Ta sauvegarde sur S3"))}
          bringBack={() => importFromS3(s3)}
          forget={forgetS3Target}
        >
          {s3.bucket}/{s3.key}
          {host && ` · ${host}`}
        </Copy>
      )}
      {repo && (
        <Copy
          title={tr(l("Your backup on GitHub", "Ta sauvegarde sur GitHub"))}
          bringBack={() => importFromRepo(repo)}
          forget={forgetRepoTarget}
        >
          <a href={repoFileUrl(repo)} target="_blank" rel="noopener noreferrer">
            {repo.owner}/{repo.repo} · {repo.path}
          </a>
        </Copy>
      )}
    </>
  );
}

function Copy({
  title,
  children,
  bringBack,
  forget,
}: {
  title: string;
  children: ComponentChildren;
  bringBack: () => Promise<ImportCounts>;
  forget: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const use = async () => {
    setBusy(true);
    setError(null);
    try {
      const { places, lists, whole } = await bringBack();
      if (!whole) {
        // It stays remembered: only its owner can tell whether the rest is worth the trouble.
        return setError(
          tr(
            l(
              "A part of the copy could not be read: it is damaged. The rest was brought back.",
              "Une partie de la copie n'a pas pu être lue : elle est abîmée. Le reste a été récupéré.",
            ),
          ),
        );
      }
      toast(
        fmt(
          l(
            "Copy brought back: it holds {places} and {lists}",
            "Copie récupérée : elle contient {places} et {lists}",
          ),
          {
            places: `${places} ${plural(places, l("place", "lieu"), l("places", "lieux"))}`,
            lists: `${lists} ${plural(lists, l("list", "liste"), l("lists", "listes"))}`,
          },
        ),
      );
      await forget().catch(() => {});
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const drop = () =>
    forget().then(
      () => toast(tr(l("Forgotten. The copy stays there.", "Oubliée. La copie reste à sa place."))),
      () => setError(tr(l("The browser refused. Try again.", "Le navigateur a refusé. Réessaie."))),
    );

  return (
    <section class="notice stack" style={{ gap: "10px" }}>
      <strong>{title}</strong>
      <p style={{ margin: 0 }}>
        {children}
        <br />
        {tr(
          l(
            "spots no longer saves there: a storage of yours, encrypted, takes over. The copy is as you left it, readable. Bringing it back joins it with your notebook, and what you deleted since comes back. Its credentials are then forgotten on this device.",
            "spots n'y enregistre plus rien : un stockage à toi, chiffré, prend le relais. La copie est telle que tu l'as laissée, lisible. La récupérer la fusionne avec ton carnet, et ce que tu as supprimé depuis revient. Ses identifiants sont ensuite oubliés sur cet appareil.",
          ),
        )}
      </p>
      {error && (
        <p class="error" role="alert" style={{ margin: 0 }}>
          {error}
        </p>
      )}
      <div class="row">
        <button type="button" class="btn shell" disabled={busy} onClick={() => void use()}>
          <Icon
            name={busy ? "spinner" : "download"}
            size={17}
            {...(busy ? { class: "spin" } : {})}
          />
          {tr(l("Bring back the copy", "Récupérer la copie"))}
        </button>
        <button type="button" class="btn" disabled={busy} onClick={() => void drop()}>
          {tr(l("Forget it", "L'oublier"))}
        </button>
      </div>
    </section>
  );
}
