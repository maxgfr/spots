/**
 * What becomes of the former sync, on GitHub and readable: that it was read one last time and where
 * its file is, until the person dismisses it; or that it could not be read yet, and why.
 */
import { useState } from "preact/hooks";
import { l, tr } from "../../i18n";
import { type FormerError, finishFormer, giveUpFormer, waiting } from "../../sync/former";
import { dismissMove, type FormerFile, moved } from "../../sync/moved";
import { sync } from "../../sync/switch";
import { Icon } from "../../ui/icons";
import { toast } from "../../ui/ui";
import { go } from "../state";

type Text = ReturnType<typeof l>;

/** Why the file of a former version could not be read from GitHub. */
export const FORMER_ERRORS: Record<FormerError, Text> = {
  auth: l(
    "GitHub refused its token, which may have expired.",
    "GitHub a refusé son jeton, qui a peut-être expiré.",
  ),
  forbidden: l(
    "Its token no longer gives access to the file.",
    "Son jeton ne donne plus accès au fichier.",
  ),
  "not-found": l(
    "The file was not found: it was deleted or renamed, or its token no longer gives access to it.",
    "Le fichier est introuvable : il a été supprimé ou renommé, ou son jeton n'y donne plus accès.",
  ),
  "rate-limit": l("GitHub asks to wait a little.", "GitHub demande d'attendre un peu."),
  network: l("GitHub could not be reached.", "GitHub est injoignable."),
  server: l("GitHub ran into an error.", "GitHub a rencontré une erreur."),
  "not-a-backup": l(
    "The file is not a notebook this version can read.",
    "Le fichier n'est pas un carnet que cette version sait lire.",
  ),
  incomplete: l(
    "A part of the file could not be read: it is damaged. The rest is on this device.",
    "Une partie du fichier n'a pas pu être lue : elle est abîmée. Le reste est sur cet appareil.",
  ),
  storage: l(
    "This browser did not store what it holds: its storage is full or blocked.",
    "Ce navigateur n'a pas enregistré son contenu : son stockage est plein ou bloqué.",
  ),
};

/** `home`: only what is worth interrupting the person for, with the way to the sync screen. */
export function Moved({ home }: { home?: boolean }) {
  const late = waiting.value;
  if (late && (!home || (late.error !== undefined && late.error !== "network")))
    return <Waiting {...late} />;
  const { file } = moved.value;
  return file ? <Done file={file} home={home === true} /> : null;
}

function FileLink({ file }: { file: FormerFile }) {
  return (
    <a href={file.url} target="_blank" rel="noopener noreferrer">
      {tr(
        file.kind === "gist"
          ? l("Open the old gist", "Ouvrir l'ancien gist")
          : l("Open the old file", "Ouvrir l'ancien fichier"),
      )}
    </a>
  );
}

function Done({ file, home }: { file: FormerFile; home: boolean }) {
  return (
    <section class="notice stack" style={{ gap: "10px" }}>
      <strong>
        {tr(l("Sync has moved to your own storage", "La sync passe par ton propre stockage"))}
      </strong>
      {!sync.isSetUp() && (
        <p style={{ margin: 0 }}>
          {tr(
            l(
              "Your places are all on this device, and no longer synced. To sync them again, set up a storage of yours, the same GitHub repository for example: they are now encrypted before they leave, so only your devices can read them. Then link your other devices to it.",
              "Tes lieux sont tous sur cet appareil, et ne sont plus synchronisés. Pour reprendre la sync, configure un stockage à toi, le même dépôt GitHub par exemple : ils sont maintenant chiffrés avant de partir, et seuls tes appareils peuvent les lire. Connecte ensuite tes autres appareils.",
            ),
          )}
        </p>
      )}
      <p style={{ margin: 0 }}>
        {tr(
          l(
            "The old file is still on GitHub, readable as before. spots no longer writes there. Once all your devices are up to date, you can delete it yourself.",
            "L'ancien fichier est toujours sur GitHub, lisible comme avant. spots n'y écrit plus. Quand tous tes appareils seront à jour, tu pourras le supprimer toi-même.",
          ),
        )}{" "}
        {file.isPublic &&
          tr(
            l("It is public: anyone can read it.", "Il est public : n'importe qui peut le lire."),
          )}{" "}
        <FileLink file={file} />
      </p>
      <div class="row">
        {home && !sync.isSetUp() && (
          <button type="button" class="btn shell" onClick={() => go({ name: "sync" })}>
            {tr(l("Set up sync", "Configurer la sync"))}
          </button>
        )}
        <button type="button" class="btn" onClick={dismissMove}>
          {tr(l("Got it", "J'ai compris"))}
        </button>
      </div>
    </section>
  );
}

function Waiting({
  file,
  reading,
  error,
}: {
  file: FormerFile;
  reading: boolean;
  error?: FormerError;
}) {
  const [asking, setAsking] = useState(false);
  const giveUp = () =>
    giveUpFormer().then(
      () =>
        toast(
          tr(l("Forgotten. The file stays on GitHub.", "Oublié. Le fichier reste sur GitHub.")),
        ),
      () => toast(tr(l("The browser refused. Try again.", "Le navigateur a refusé. Réessaie."))),
    );
  if (reading) {
    return (
      <p class="notice row" role="status" style={{ margin: 0 }}>
        <Icon name="spinner" size={17} class="spin" />
        {tr(l("Reading your former sync one last time…", "Dernière lecture de ton ancienne sync…"))}
      </p>
    );
  }
  return (
    <section class="notice stack" style={{ gap: "10px" }}>
      <strong>
        {tr(
          l(
            "Your former sync could not be read one last time",
            "Ton ancienne sync n'a pas pu être lue une dernière fois",
          ),
        )}
      </strong>
      <p class="error" role="alert" style={{ margin: 0 }}>
        {tr(FORMER_ERRORS[error ?? "server"])}
      </p>
      <p style={{ margin: 0 }}>
        {tr(
          l(
            "Sync no longer goes through that file: it moves to your own storage, encrypted. What your other devices saved there and this one has not seen yet is missing here. spots tries again each time it starts.",
            "La sync ne passe plus par ce fichier : elle passe par ton propre stockage, chiffrée. Ce que tes autres appareils y ont enregistré et que celui-ci n'a pas encore vu manque ici. spots réessaie à chaque démarrage.",
          ),
        )}{" "}
        <FileLink file={file} />
      </p>
      {asking ? (
        <>
          <p style={{ margin: 0 }}>
            {tr(
              l(
                "This device then forgets the file and its token. Your places here stay, and so does the file on GitHub.",
                "Cet appareil oublie alors le fichier et son jeton. Tes lieux restent ici, et le fichier reste sur GitHub.",
              ),
            )}
          </p>
          <div class="row">
            <button type="button" class="btn danger" onClick={() => void giveUp()}>
              {tr(l("Forget it", "L'oublier"))}
            </button>
            <button type="button" class="btn" onClick={() => setAsking(false)}>
              {tr(l("Cancel", "Annuler"))}
            </button>
          </div>
        </>
      ) : (
        <div class="row">
          <button type="button" class="btn shell" onClick={() => void finishFormer()}>
            {tr(l("Try again", "Réessayer"))}
          </button>
          <button type="button" class="btn" onClick={() => setAsking(true)}>
            {tr(l("Stop trying…", "Ne plus essayer…"))}
          </button>
        </div>
      )}
    </section>
  );
}
