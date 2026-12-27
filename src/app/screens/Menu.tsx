/**
 * The menu: sync, import and export, the AI, the offline map, language and
 * theme, erasing the notebook, and what leaves the device.
 */
import { useEffect, useState } from "preact/hooks";
import { aiLabel } from "../../ai/settings";
import { fmt, LANGS, type Lang, l, lang, plural, setLang, tr } from "../../i18n";
import { mapRef } from "../../map/MapView";
import { type KeepResult, keepArea, keepOutcome, MAX_TILES } from "../../offline/keep";
import {
  dropSetAside,
  lists,
  places,
  resetNotebook,
  storageError,
  undoReset,
} from "../../store/store";
import { giveUpFormer, waiting } from "../../sync/former";
import { sync } from "../../sync/switch";
import { Icon, type IconName } from "../../ui/icons";
import { ScreenHead, toast } from "../../ui/ui";
import { downloadBackup } from "../backupFile";
import { requestSnap } from "../Sheet";
import { go, type Route, type Theme, theme } from "../state";
import { syncLabel } from "./Sync";

function Item({ icon, title, sub, to }: { icon: IconName; title: string; sub: string; to: Route }) {
  return (
    <li>
      <button type="button" class="menu-item" onClick={() => go(to)}>
        <Icon name={icon} />
        <span class="menu-text">
          <strong>{title}</strong>
          <span>{sub}</span>
        </span>
        <Icon name="next" />
      </button>
    </li>
  );
}

/** Erasing every place, tag and list, after a confirmation that offers a backup first. */
function Reset() {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState(false);
  const count = places.value.length;
  const erase = async () => {
    setBusy(true);
    setRefused(false);
    try {
      // The safety copies of the sync hold what is being erased, whether it is on or not.
      await sync.forget();
      // Nor does what is left to read of the former sync come back after it.
      await giveUpFormer();
    } catch {
      setRefused(true);
      return;
    } finally {
      setBusy(false);
    }
    const before = resetNotebook();
    void dropSetAside().catch(() => {});
    setAsking(false);
    toast(
      tr(l("Notebook erased", "Carnet effacé")),
      { label: tr(l("Undo", "Annuler")), run: () => undoReset(before) },
      10_000,
    );
  };
  return (
    <div class="section stack" style={{ gap: "10px" }}>
      <div class="label">{tr(l("Start over", "Repartir de zéro"))}</div>
      {asking ? (
        <div class="notice stack" style={{ gap: "10px" }} role="alert">
          <p style={{ margin: 0 }}>
            <strong>
              {fmt(
                l(
                  "Erase {places}, {lists} and your tags?",
                  "Effacer {places}, {lists} et tes tags ?",
                ),
                {
                  places: `${count} ${plural(count, l("place", "lieu"), l("places", "lieux"))}`,
                  lists: `${lists.value.length} ${plural(lists.value.length, l("list", "liste"), l("lists", "listes"))}`,
                },
              )}
            </strong>
          </p>
          {sync.isSetUp() && (
            <p class="small" style={{ margin: 0 }}>
              {tr(
                l(
                  "This device stops syncing, and only its own copy is erased. The one on your storage stays, and so do your other devices: get your setup code first if you want to connect it again.",
                  "Cet appareil arrête de se synchroniser, et seule sa copie est effacée. Celle de ton stockage reste, comme tes autres appareils : récupère d'abord ton code de configuration si tu veux le reconnecter.",
                ),
              )}
            </p>
          )}
          {waiting.value && (
            <p class="small" style={{ margin: 0 }}>
              {tr(
                l(
                  "The file of your former sync stays on GitHub. This device forgets it without reading it.",
                  "Le fichier de ton ancienne sync reste sur GitHub. Cet appareil l'oublie sans le lire.",
                ),
              )}
            </p>
          )}
          <button type="button" class="btn" onClick={downloadBackup}>
            <Icon name="download" size={17} />
            {tr(l("Download a backup first", "Télécharger une sauvegarde d'abord"))}
          </button>
          {refused && (
            <p class="error" style={{ margin: 0 }}>
              {tr(
                l(
                  "Nothing was erased: the browser kept the settings and copies of the sync. Close the other tabs of spots, then try again.",
                  "Rien n'a été effacé : le navigateur a gardé les réglages et les copies de la sync. Ferme les autres onglets de spots, puis réessaie.",
                ),
              )}
            </p>
          )}
          <div class="row">
            <button type="button" class="btn danger" disabled={busy} onClick={() => void erase()}>
              {tr(l("Erase everything", "Tout effacer"))}
            </button>
            <button type="button" class="btn" onClick={() => setAsking(false)}>
              {tr(l("Cancel", "Annuler"))}
            </button>
          </div>
        </div>
      ) : (
        <button type="button" class="btn danger" onClick={() => setAsking(true)}>
          {tr(l("Erase all data…", "Effacer toutes les données…"))}
        </button>
      )}
    </div>
  );
}

/** What to say once every tile was asked for. */
const KEPT: Record<ReturnType<typeof keepOutcome>, ReturnType<typeof l>> = {
  kept: l("This area works offline now", "Cette zone fonctionne hors ligne"),
  few: l("Area kept, with a few tiles missing", "Zone gardée, avec quelques tuiles manquantes"),
  holes: l(
    "Area only partly kept: {n} of {total} tiles are missing. Try again with a better connection.",
    "Zone gardée en partie seulement : il manque {n} tuiles sur {total}. Réessaie avec une meilleure connexion.",
  ),
  failed: l(
    "This area was not kept: no tile could be downloaded and stored. Check your connection and the space left, then try again.",
    "Cette zone n'a pas été gardée : aucune tuile n'a pu être téléchargée et stockée. Vérifie ta connexion et l'espace libre, puis réessaie.",
  ),
};

export function Menu() {
  const [keeping, setKeeping] = useState<{ done: number; total: number } | null>(null);
  useEffect(() => {
    requestSnap("full");
  }, []);

  const keep = async () => {
    const map = mapRef.value;
    if (!map) return;
    setKeeping({ done: 0, total: 0 });
    // Offline, the map's own description cannot be read either: nothing was kept.
    const res = await keepArea(map, (done, total) => setKeeping({ done, total })).catch(
      (): KeepResult => ({ ok: true, total: 1, failed: 1 }),
    );
    setKeeping(null);
    if (res.ok) {
      toast(
        fmt(KEPT[keepOutcome(res.total, res.failed)], { n: res.failed, total: res.total }),
        undefined,
        res.failed > 0 ? 8000 : undefined,
      );
    } else if (res.reason === "too-big") {
      toast(
        tr(
          l(
            `This area is too large: zoom in to a city or less (at most ${MAX_TILES} tiles).`,
            `Cette zone est trop grande : zoome sur une ville ou moins (${MAX_TILES} tuiles au plus).`,
          ),
        ),
      );
    } else {
      toast(
        tr(
          l(
            "Offline maps need the installed app: reload the page once, then try again.",
            "La carte hors ligne a besoin de l'app installée : recharge la page une fois, puis réessaie.",
          ),
        ),
      );
    }
  };

  const themes: { id: Theme; label: ReturnType<typeof l> }[] = [
    { id: "system", label: l("Auto", "Auto") },
    { id: "light", label: l("Light", "Clair") },
    { id: "dark", label: l("Dark", "Sombre") },
  ];

  return (
    <div class="stack">
      <ScreenHead title={tr(l("Menu", "Menu"))} noBack />
      {storageError.value && (
        <p class="error" role="alert" style={{ margin: 0 }}>
          {tr(
            l(
              "This browser refused to save your notebook (storage full or disabled). Download a backup now.",
              "Ce navigateur refuse d'enregistrer ton carnet (stockage plein ou désactivé). Télécharge une sauvegarde maintenant.",
            ),
          )}
        </p>
      )}
      <ul class="menu-list">
        <Item
          icon="cloud"
          title={tr(l("Your own storage", "Ton propre stockage"))}
          sub={syncLabel()}
          to={{ name: "sync" }}
        />
        <Item
          icon="upload"
          title={tr(l("Import & export", "Import et export"))}
          sub={tr(
            l("Google Maps, Mapstr, JSON backup, GPX", "Google Maps, Mapstr, sauvegarde JSON, GPX"),
          )}
          to={{ name: "import" }}
        />
        <Item
          icon="sparkles"
          title={tr(l("AI", "IA"))}
          sub={aiLabel()}
          to={{ name: "ai-settings" }}
        />
        <Item
          icon="list"
          title={tr(l("Lists", "Listes"))}
          sub={tr(l("Group and share places", "Regrouper et partager des lieux"))}
          to={{ name: "lists" }}
        />
        <Item
          icon="tag"
          title={tr(l("Tags", "Tags"))}
          sub={tr(l("Names, inks and glyphs", "Noms, encres et pictos"))}
          to={{ name: "tags" }}
        />
        <li>
          <button
            type="button"
            class="menu-item"
            onClick={() => void keep()}
            disabled={keeping !== null}
          >
            <Icon name="keep" />
            <span class="menu-text">
              <strong>{tr(l("Keep this area offline", "Garder cette zone hors ligne"))}</strong>
              <span>
                {keeping
                  ? `${keeping.done} / ${keeping.total || "…"}`
                  : tr(
                      l(
                        "The map you see now, down to street level",
                        "La carte visible, jusqu'au niveau des rues",
                      ),
                    )}
              </span>
            </span>
          </button>
        </li>
      </ul>

      <div class="field">
        <span class="label">{tr(l("Language", "Langue"))}</span>
        <fieldset class="segmented" style={{ gridTemplateColumns: "1fr 1fr" }}>
          {LANGS.map((x) => (
            <button
              key={x.id}
              type="button"
              aria-pressed={lang.value === x.id}
              onClick={() => setLang(x.id as Lang)}
            >
              {x.name}
            </button>
          ))}
        </fieldset>
      </div>
      <div class="field">
        <span class="label">{tr(l("Theme", "Thème"))}</span>
        <fieldset class="segmented">
          {themes.map((x) => (
            <button
              key={x.id}
              type="button"
              aria-pressed={theme.value === x.id}
              onClick={() => {
                theme.value = x.id;
              }}
            >
              {tr(x.label)}
            </button>
          ))}
        </fieldset>
      </div>

      <Reset />

      <div class="section stack small" style={{ gap: "8px" }}>
        <div class="label">{tr(l("What leaves this device", "Ce qui sort de cet appareil"))}</div>
        <p class="muted" style={{ margin: 0 }}>
          {tr(
            l(
              `Your ${places.value.length} places live in this browser. The map loads its tiles from OpenFreeMap; searches go to Photon (komoot) and Nominatim (OpenStreetMap). Only if you turn them on: your notebook goes to a storage of your own, encrypted first, and what you send to the AI goes to the provider you chose.`,
              `Tes ${places.value.length} lieux vivent dans ce navigateur. La carte charge ses tuiles depuis OpenFreeMap ; les recherches vont à Photon (komoot) et Nominatim (OpenStreetMap). Seulement si tu les actives : ton carnet va sur un stockage à toi, chiffré d'abord, et ce que tu envoies à l'IA va au fournisseur choisi.`,
            ),
          )}
        </p>
        <p class="muted" style={{ margin: 0 }}>
          {tr(l("Map data", "Données"))} ©{" "}
          <a
            href="https://www.openstreetmap.org/copyright"
            target="_blank"
            rel="noopener noreferrer"
          >
            OpenStreetMap
          </a>{" "}
          ·{" "}
          <a href="https://openfreemap.org" target="_blank" rel="noopener noreferrer">
            OpenFreeMap
          </a>{" "}
          · © OpenMapTiles ·{" "}
          <a href="https://github.com/maxgfr/spots" target="_blank" rel="noopener noreferrer">
            {tr(l("Source code", "Code source"))}
          </a>{" "}
          ·{" "}
          <a
            href={lang.value === "fr" ? "./about/fr/" : "./about/"}
            target="_blank"
            rel="noopener noreferrer"
          >
            {tr(l("About spots", "À propos de spots"))}
          </a>
        </p>
      </div>
    </div>
  );
}
