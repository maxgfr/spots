/**
 * The notebook on a storage of the person's own: localkeep's panel, in the colours of the app
 * (`app.css`), and the QR code that links a phone. Nothing of it is loaded before it is asked for.
 */
import { effect } from "@preact/signals";
import { useEffect, useRef, useState } from "preact/hooks";
import { fmt, l, lang, locale, plural, tr } from "../../i18n";
import { dropSetAside, setAside } from "../../store/store";
import { sync, syncLoaded, syncStatus } from "../../sync/switch";
import { Icon } from "../../ui/icons";
import { downloadText, ScreenHead, toast } from "../../ui/ui";
import { requestSnap } from "../Sheet";
import { FormerCopies } from "./FormerCopies";
import { LinkFromDevice } from "./LinkFromDevice";
import { LinkPhone } from "./LinkPhone";
import { Moved } from "./Moved";

export function syncLabel(): string {
  const s = syncStatus.value;
  if (!s) {
    if (!sync.isSetUp())
      return tr(l("Off: only on this device", "Désactivé : seulement sur cet appareil"));
    return syncLoaded.value
      ? tr(l("Setup not finished", "Configuration à terminer"))
      : tr(l("On", "Activé"));
  }
  if (s.state === "syncing") return tr(l("Syncing…", "Synchronisation…"));
  if (s.state === "question") return tr(l("Waiting for your answer", "Attend ta réponse"));
  if (s.state === "error") return tr(l("The last sync failed", "La dernière sync a échoué"));
  const at = s.last?.toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" });
  return at
    ? fmt(l("{storage}, synced at {at}", "{storage}, synchronisé à {at}"), {
        storage: s.storage,
        at,
      })
    : s.storage;
}

export function Sync() {
  const [open, setOpen] = useState(sync.isSetUp());
  const [failed, setFailed] = useState(false);
  /** Raised when the settings are forgotten under the panel: it is then mounted again. */
  const [round, setRound] = useState(0);
  const [storage, setStorage] = useState<string | undefined>();
  const [left, setLeft] = useState(0);
  const parent = useRef<HTMLDivElement>(null);
  const language = lang.value;

  useEffect(() => {
    requestSnap("full");
  }, []);

  useEffect(() => {
    if (!open) return;
    let active = true;
    let stop = () => {};
    sync.load().then(
      ({ keep, leftAlone, mountPanel }) => {
        if (!active || !parent.current) return;
        const unmount = mountPanel(parent.current, keep, {
          lang: language,
          heading: 3,
          // The backup file of "Import & export" is the one of spots.
          files: false,
        });
        const told = () => setStorage(keep.state.target?.kind);
        told();
        const leave = keep.subscribe(told);
        const unfollow = effect(() => setLeft(leftAlone.value));
        stop = () => {
          unmount();
          leave();
          unfollow();
        };
      },
      () => {
        if (!active) return;
        setFailed(true);
        setOpen(false);
      },
    );
    return () => {
      active = false;
      stop();
    };
  }, [open, language, round]);

  return (
    <div class="stack">
      <ScreenHead title={tr(l("Your own storage", "Ton propre stockage"))} />
      <p class="muted" style={{ margin: 0 }}>
        {tr(
          l(
            "Off unless you set it up. Your notebook can also be kept on a storage of yours, and shared between your devices: GitHub, GitLab, Codeberg, S3, WebDAV, or a folder of yours, synced by Google Drive or iCloud for example. It is encrypted here first.",
            "Désactivé tant que tu ne le configures pas. Ton carnet peut aussi être gardé sur un stockage à toi, et partagé entre tes appareils : GitHub, GitLab, Codeberg, S3, WebDAV, ou un dossier à toi, synchronisé par Google Drive ou iCloud par exemple. Il est d'abord chiffré ici.",
          ),
        )}
      </p>
      <Moved />
      <SetAside onDropped={() => setRound((n) => n + 1)} />
      {!open && (
        <button
          type="button"
          class="btn primary block"
          onClick={() => {
            setFailed(false);
            setOpen(true);
          }}
        >
          <Icon name="cloud" size={18} />
          {tr(l("Set up your storage", "Configurer ton stockage"))}
        </button>
      )}
      {failed && (
        <p class="error" role="alert" style={{ margin: 0 }}>
          {tr(
            l(
              "This part of spots could not be loaded. Check the connection, or reload the page.",
              "Cette partie de spots n'a pas pu être chargée. Vérifie la connexion, ou recharge la page.",
            ),
          )}
        </p>
      )}
      <div class="storage" ref={parent} />
      {left > 0 && (
        <p class="notice" role="status" style={{ margin: 0 }}>
          {plural(
            left,
            l(
              "One item comes from a later version of spots: it was left as it is, and is not synced here. Reload the page to get that version.",
              "Un élément vient d'une version plus récente de spots : il a été laissé tel quel, et n'est pas synchronisé ici. Recharge la page pour avoir cette version.",
            ),
            l(
              `${left} items come from a later version of spots: they were left as they are, and are not synced here. Reload the page to get that version.`,
              `${left} éléments viennent d'une version plus récente de spots : ils ont été laissés tels quels, et ne sont pas synchronisés ici. Recharge la page pour avoir cette version.`,
            ),
          )}
        </p>
      )}
      {/* The code of a folder holds the key alone: it is copied from the panel. */}
      {storage && storage !== "disk" && <LinkPhone />}
      {!storage && <LinkFromDevice />}
      <FormerCopies />
    </div>
  );
}

/** What could not be read of the notebook stops the sync: it would pass for deleted everywhere. */
function SetAside({ onDropped }: { onDropped: () => void }) {
  const [text, setText] = useState<string | undefined>();
  useEffect(() => {
    void setAside().then(setText, () => {});
  }, []);
  if (text === undefined) return null;
  const drop = async () => {
    try {
      // What this device last synced goes too, so that nothing passes for deleted here.
      await sync.forget();
      await dropSetAside();
      setText(undefined);
      onDropped();
    } catch {
      toast(tr(l("The browser refused. Try again.", "Le navigateur a refusé. Réessaie.")));
    }
  };
  return (
    <section class="notice stack" style={{ gap: "10px" }}>
      <strong>
        {tr(
          l(
            "A part of this notebook could not be read",
            "Une partie de ce carnet n'a pas pu être lue",
          ),
        )}
      </strong>
      <p style={{ margin: 0 }}>
        {tr(
          l(
            "It is damaged, or comes from a later version of spots. It was set aside, and nothing syncs until you decide: what is missing here would pass for deleted. Going on without it also disconnects your storage: connect it again with your setup code, and what it holds comes back.",
            "Elle est abîmée, ou vient d'une version plus récente de spots. Elle a été mise de côté, et rien ne se synchronise tant que tu n'as pas décidé : ce qui manque ici passerait pour supprimé. Continuer sans elle déconnecte aussi ton stockage : reconnecte-le avec ton code de configuration, et ce qu'il contient revient.",
          ),
        )}
      </p>
      <div class="row">
        <button
          type="button"
          class="btn"
          onClick={() => downloadText("spots-set-aside.json", text)}
        >
          <Icon name="download" size={17} />
          {tr(l("Download it", "La télécharger"))}
        </button>
        <button type="button" class="btn danger" onClick={() => void drop()}>
          {tr(l("Go on without it", "Continuer sans elle"))}
        </button>
      </div>
    </section>
  );
}
