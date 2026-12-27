/**
 * The phone's side of a pairing QR code: the link opened here carries the setup code of the
 * computer's storage, encrypted; the code shown beside the QR opens it, and the phone connects to
 * the same storage. From a computer not updated yet it is the access to the former sync, which is
 * read once.
 */
import type { KeepErrorCode } from "localkeep";
import { useEffect, useState } from "preact/hooks";
import { fmt, l, tr } from "../../i18n";
import { readFrom } from "../../sync/former";
import { GitHubError } from "../../sync/github";
import {
  type FormerAccess,
  isCode,
  openPairing,
  PairError,
  type PairErrorCode,
} from "../../sync/pair";
import { saveRepoTarget } from "../../sync/repoBackup";
import { sync, syncStatus } from "../../sync/switch";
import { Icon } from "../../ui/icons";
import { ScreenHead, toast } from "../../ui/ui";
import { requestSnap } from "../Sheet";
import { go } from "../state";
import { FORMER_ERRORS } from "./Moved";

const PAIR_ERRORS: Record<PairErrorCode, ReturnType<typeof l>> = {
  "bad-code": l(
    "This is not the code shown under the QR code. Check it and try again.",
    "Ce n'est pas le code affiché sous le QR code. Vérifie-le et réessaie.",
  ),
  expired: l(
    "This QR code has expired. On your computer, open “Your own storage” and show a new one.",
    "Ce QR code a expiré. Sur ton ordinateur, ouvre « Ton propre stockage » et affiche-en un nouveau.",
  ),
  malformed: l(
    "This link is incomplete. On your computer, show a new QR code and scan it again.",
    "Ce lien est incomplet. Sur ton ordinateur, affiche un nouveau QR code et scanne-le à nouveau.",
  ),
};

/** What the storage answered. Its own screen has the details, and the way out. */
const SETUP_ERRORS: Partial<Record<KeepErrorCode, ReturnType<typeof l>>> = {
  offline: l("This device is offline.", "Cet appareil est hors ligne."),
  network: l("Your storage could not be reached.", "Ton stockage est injoignable."),
  auth: l("Your storage refused its credentials.", "Ton stockage a refusé ses identifiants."),
  data: l(
    "This device could not read or save its notebook, so nothing was sent.",
    "Cet appareil n'a pas pu lire ou enregistrer son carnet : rien n'a été envoyé.",
  ),
};
const SETUP_FAILED = l(
  "This device could not be connected to your storage. Try again.",
  "Cet appareil n'a pas pu être connecté à ton stockage. Réessaie.",
);

class SetupError extends Error {
  constructor(readonly code: KeepErrorCode) {
    super(code);
  }
}

/** Connects to the storage of the computer. False when it waits for an answer on its screen. */
async function connect(setup: string): Promise<boolean> {
  const { keep } = await sync.load();
  const result = await keep.useSetupCode(setup);
  if (result.status === "error") throw new SetupError(result.error.code);
  return result.status === "done";
}

function errorOf(err: unknown): string {
  if (err instanceof PairError) return tr(PAIR_ERRORS[err.code]);
  if (err instanceof GitHubError) return tr(FORMER_ERRORS[err.code]);
  return tr((err instanceof SetupError && SETUP_ERRORS[err.code]) || SETUP_FAILED);
}

export function Pair({ payload }: { payload: string }) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** From a device with an old version, while this one syncs: asked before anything is read. */
  const [former, setFormer] = useState<FormerAccess | null>(null);
  useEffect(() => {
    requestSnap("full");
  }, []);

  const linked = sync.isSetUp();

  const who = syncStatus.value?.storage || tr(l("your storage", "ton stockage"));

  const submit = async (e: Event) => {
    e.preventDefault();
    if (!isCode(code)) return;
    setBusy(true);
    setError(null);
    try {
      const access = former ?? (await openPairing(payload, code, Date.now()));
      if ("setup" in access) {
        const done = await connect(access.setup);
        if (done) toast(tr(l("Linked: your places are here", "Connecté : tes lieux sont là")));
        return go({ name: done ? "home" : "sync" }, { replace: true });
      }
      if (linked && !former) return setFormer(access);
      await readFrom(access);
      // Its places are here: a backup that cannot be remembered does not undo that.
      if (access.backup) await saveRepoTarget(access.backup).catch(() => false);
      toast(
        linked
          ? tr(l("Its places are here", "Ses lieux sont là"))
          : tr(
              l(
                "Your places are here. That device has an old version: set up sync again",
                "Tes lieux sont là. L'autre appareil a une ancienne version : configure la sync à nouveau",
              ),
            ),
      );
      go({ name: "sync" }, { replace: true });
    } catch (err) {
      setError(errorOf(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form class="stack" onSubmit={submit}>
      <ScreenHead
        title={tr(l("Link this device", "Connecter cet appareil"))}
        onBack={() => go({ name: "home" }, { replace: true })}
      />
      {former ? (
        <div class="notice stack" role="status" style={{ gap: "10px" }}>
          <strong>
            {tr(l("That device has an old version", "L'autre appareil a une ancienne version"))}
          </strong>
          <p style={{ margin: 0 }}>
            {fmt(
              l(
                "It cannot share your storage until it is updated. What can be done here is to bring in a copy of its places, once: they join those of this device, and go to {who} too. To keep them out of it, cancel, and disconnect this device first.",
                "Il ne peut pas partager ton stockage avant d'être mis à jour. Tu peux en revanche récupérer ici une copie de ses lieux, une fois : ils rejoignent ceux de cet appareil, et vont aussi sur {who}. Pour les en garder à l'écart, annule, et déconnecte d'abord cet appareil.",
              ),
              { who },
            )}
          </p>
        </div>
      ) : (
        <Code linked={linked} who={who} code={code} onCode={setCode} />
      )}
      {error && (
        <p class="error" role="alert" style={{ margin: 0 }}>
          {error}
        </p>
      )}
      <button type="submit" class="btn primary block" disabled={busy || !isCode(code)}>
        <Icon name={busy ? "spinner" : "link"} size={18} {...(busy ? { class: "spin" } : {})} />
        {former
          ? tr(l("Bring in its places", "Récupérer ses lieux"))
          : linked
            ? tr(l("Continue", "Continuer"))
            : tr(l("Link this device", "Connecter cet appareil"))}
      </button>
      {former && (
        <button
          type="button"
          class="btn block"
          disabled={busy}
          onClick={() => go({ name: "sync" }, { replace: true })}
        >
          {tr(l("Cancel", "Annuler"))}
        </button>
      )}
    </form>
  );
}

function Code({
  linked,
  who,
  code,
  onCode,
}: {
  linked: boolean;
  who: string;
  code: string;
  onCode: (code: string) => void;
}) {
  return (
    <>
      <p class="muted" style={{ margin: 0 }}>
        {tr(
          l(
            "Type the code shown under the QR code on your computer. This device then joins your sync, on the same storage.",
            "Tape le code affiché sous le QR code sur ton ordinateur. Cet appareil rejoint alors ta sync, sur le même stockage.",
          ),
        )}
      </p>
      {linked && (
        <div class="notice" role="status">
          {fmt(
            l(
              "This device already syncs with {who}. Linking it replaces that connection; the places on this device are kept.",
              "Cet appareil se synchronise déjà avec {who}. Le connecter remplace cette connexion ; les lieux de cet appareil sont gardés.",
            ),
            { who },
          )}
        </div>
      )}
      <label class="field">
        <span class="label">{tr(l("Pairing code", "Code d'appairage"))}</span>
        <input
          class="input pair-input"
          autoComplete="one-time-code"
          autoCapitalize="characters"
          spellcheck={false}
          value={code}
          onInput={(e) => onCode(e.currentTarget.value)}
          placeholder="XXXX-XXXX"
        />
      </label>
    </>
  );
}
