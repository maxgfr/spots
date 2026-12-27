/**
 * Pinning a new place (from the draft) or editing one: name, address, note,
 * tags, lists, state, stars and link. New tags and lists can be made on the spot.
 */
import { useEffect, useRef, useState } from "preact/hooks";
import { search } from "../../geo/geocode";
import { l, plural, tr } from "../../i18n";
import { showPoint } from "../../map/MapView";
import { mergeItems } from "../../store/merge";
import { type Place, type PlaceState, TAG_COLORS } from "../../store/model";
import {
  addList,
  addPlace,
  addTag,
  deletePlace,
  doc,
  lists,
  restorePlace,
  tags,
  updatePlace,
} from "../../store/store";
import { INKS } from "../../ui/colors";
import { Icon, TagGlyph } from "../../ui/icons";
import {
  inkStyle,
  ScreenHead,
  StarGlyph,
  StateToggles,
  saidElsewhere,
  starKind,
  tagInk,
  toast,
} from "../../ui/ui";
import { requestSnap } from "../Sheet";
import { back, type Draft, draft, go, leftEdit } from "../state";

interface Form extends Draft {
  state: PlaceState;
  rating?: number | undefined;
}

/** The fields of a place that the form changed: the others may have changed elsewhere meanwhile. */
function changesOf(was: Place, now: Partial<Place>, here: Place): Partial<Place> {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(now) as (keyof Place)[])
    if (JSON.stringify(now[k]) !== JSON.stringify(was[k])) out[k] = now[k];
  for (const k of ["tagIds", "listIds"] as const)
    if (k in out) {
      const mine = now[k] ?? [];
      const added = here[k].filter((x) => !was[k].includes(x) && !mine.includes(x));
      out[k] = mergeItems(was[k], mine, here[k]) ?? [...mine, ...added];
    }
  // A position is one thing.
  if ("lat" in out || "lng" in out) Object.assign(out, { lat: now.lat, lng: now.lng });
  return out;
}

/** What this form would replace that changed elsewhere since it was opened. */
function changedElsewhere(was: Place, now: Partial<Place>, here: Place): (keyof Place)[] {
  const changed = (a: unknown, b: unknown) => JSON.stringify(a) !== JSON.stringify(b);
  return (Object.keys(now) as (keyof Place)[]).filter(
    (k) =>
      !Array.isArray(was[k]) &&
      changed(now[k], was[k]) &&
      changed(here[k], was[k]) &&
      changed(now[k], here[k]),
  );
}

const NAMES: { [K in keyof Place]?: ReturnType<typeof l> } = {
  name: l("Name", "Nom"),
  address: l("Address", "Adresse"),
  note: l("Note", "Note"),
  url: l("Link", "Lien"),
  rating: l("Stars", "Étoiles"),
  lat: l("Position", "Position"),
  lng: l("Position", "Position"),
  state: l("State", "État"),
};

export function NewPlace() {
  const d = draft.value;
  if (!d) {
    return (
      <div class="stack">
        <ScreenHead title={tr(l("New place", "Nouveau lieu"))} />
        <p class="muted">
          {tr(
            l(
              "Search a place above, or press and hold the map where it is.",
              "Cherche un lieu en haut, ou appuie longuement sur la carte à son emplacement.",
            ),
          )}
        </p>
      </div>
    );
  }
  // A draft left unsaved and reopened carries the state and the stars too.
  return <PlaceForm key={d.key} initial={{ state: "try", ...d }} />;
}

export function EditPlace({ id }: { id: string }) {
  const p = doc.value.places[id];
  // A form already open stays when the place is deleted elsewhere: saving it brings it back.
  const opened = useRef(leftEdit.peek()?.id === id);
  if (!p || (p.deletedAt !== undefined && !opened.current))
    return <p class="muted">{tr(l("This place no longer exists.", "Ce lieu n'existe plus."))}</p>;
  opened.current = true;
  return (
    <PlaceForm
      id={id}
      from={leftEdit.peek()?.id === id ? (leftEdit.peek()?.from ?? p) : p}
      initial={{
        name: p.name,
        address: p.address,
        lat: p.lat,
        lng: p.lng,
        note: p.note,
        tagIds: p.tagIds,
        listIds: p.listIds,
        ...(p.url ? { url: p.url } : {}),
        source: p.source ?? "map",
        state: p.state,
        ...(p.rating !== undefined ? { rating: p.rating } : {}),
        ...(leftEdit.peek()?.id === id ? leftEdit.peek()?.form : {}),
      }}
    />
  );
}

function PlaceForm({ id, initial, from }: { id?: string; initial: Form; from?: Place }) {
  const [f, setF] = useState<Form>(initial);
  const [newTag, setNewTag] = useState<string | null>(null);
  const [newList, setNewList] = useState<string | null>(null);
  const [locating, setLocating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isNew = id === undefined;
  /** The place as this form opened it: only what differs from it is saved. */
  const opened = useRef(from);
  const gone = id !== undefined && doc.value.places[id]?.deletedAt !== undefined;

  // What was typed and neither saved nor deleted, for whoever leaves by mistake: a tap on the
  // map or on another place closes this form.
  const typed = useRef(id !== undefined && leftEdit.peek()?.id === id);
  const latest = useRef(f);
  latest.current = f;
  useEffect(() => {
    requestSnap("full");
    leftEdit.value = null;
    const onLeave = (e: BeforeUnloadEvent) => typed.current && e.preventDefault();
    window.addEventListener("beforeunload", onLeave);
    return () => {
      window.removeEventListener("beforeunload", onLeave);
      if (!typed.current) return;
      const form = latest.current;
      toast(
        tr(l("Your changes were not saved", "Tes modifications n'ont pas été enregistrées")),
        {
          label: tr(l("Resume", "Reprendre")),
          run: () => {
            if (id === undefined) {
              draft.value = form;
              return go({ name: "new" });
            }
            if (opened.current) leftEdit.value = { id, form, from: opened.current };
            go({ name: "edit", id });
          },
        },
        10_000,
      );
    };
  }, []);

  // The draft keeps moving while this form is open: a dragged pin, an address found late.
  const live = draft.value;
  useEffect(() => {
    if (!isNew || !live || live.key !== initial.key) return;
    setF((cur) => ({
      ...cur,
      lat: live.lat,
      lng: live.lng,
      name: cur.name || live.name,
      address: cur.address || live.address,
      resolving: live.resolving ?? false,
    }));
  }, [live?.lat, live?.lng, live?.name, live?.address, live?.resolving]);

  const set = <K extends keyof Form>(k: K, v: Form[K]) => {
    typed.current = true;
    setF((cur) => ({ ...cur, [k]: v }));
  };
  const toggle = (k: "tagIds" | "listIds", value: string) =>
    set(k, f[k].includes(value) ? f[k].filter((x) => x !== value) : [...f[k], value]);

  const save = (e: Event) => {
    e.preventDefault();
    const name = f.name.trim();
    if (!name) {
      setError(tr(l("Give the place a name.", "Donne un nom au lieu.")));
      return;
    }
    const url = f.url?.trim();
    if (url && !/^https?:\/\//i.test(url)) {
      setError(tr(l("The link must start with https://", "Le lien doit commencer par https://")));
      return;
    }
    const fields = {
      name,
      address: f.address.trim(),
      lat: f.lat,
      lng: f.lng,
      note: f.note.trim(),
      tagIds: f.tagIds,
      listIds: f.listIds,
      state: f.state,
      ...(url ? { url } : {}),
      ...(f.rating !== undefined ? { rating: f.rating } : {}),
    };
    const all = { ...fields, url: url || undefined, rating: f.rating } as Partial<Place>;
    const here = id === undefined ? undefined : doc.value.places[id];
    const was = opened.current;
    if (here && was && !gone) {
      const fresh = changedElsewhere(was, all, here);
      if (fresh.length > 0) {
        // Said once: what is saved after that is chosen over it.
        opened.current = {
          ...was,
          ...Object.fromEntries(fresh.map((k) => [k, here[k]])),
        };
        const told = fresh.map((k): [string, string] => {
          const text = k === "state" || typeof here[k] !== "string" ? "" : here[k];
          return [tr(NAMES[k] ?? l("Place", "Lieu")), text];
        });
        setError(saidElsewhere(told));
        return;
      }
    }
    typed.current = false;
    if (isNew) {
      const p = addPlace({ ...fields, source: f.source });
      draft.value = null;
      go({ name: "place", id: p.id }, { replace: true });
      toast(tr(l("Pinned", "Épinglé")));
    } else {
      // Deleted meanwhile on another device: saving it here means it is wanted, as it was opened.
      if (gone && was) {
        const { url: _url, rating: _rating, ...rest } = was;
        restorePlace({ ...rest, ...fields });
      } else if (here && was) {
        const changes = changesOf(was, all, here);
        if (Object.keys(changes).length > 0) updatePlace(id, changes);
      }
      back({ name: "place", id });
    }
  };

  const remove = () => {
    if (!id) return;
    typed.current = false;
    const gone = deletePlace(id);
    go({ name: "home" }, { replace: true });
    if (gone)
      toast(tr(l("Place deleted", "Lieu supprimé")), {
        label: tr(l("Undo", "Annuler")),
        run: () => restorePlace(gone),
      });
  };

  const findAddress = async () => {
    const q = [f.name, f.address].filter(Boolean).join(" ");
    if (!q.trim()) return;
    setLocating(true);
    setError(null);
    try {
      const [hit] = await search(q, { near: [f.lng, f.lat], zoom: 13, limit: 1 });
      if (hit) {
        setF((cur) => ({
          ...cur,
          lat: hit.lat,
          lng: hit.lng,
          address: cur.address || hit.address,
        }));
        const cur = draft.value;
        // Another place was started while this one was being looked up: its pin is not this one's.
        if (isNew && cur?.key !== initial.key) return;
        if (isNew && cur) draft.value = { ...cur, lat: hit.lat, lng: hit.lng };
        showPoint(hit.lng, hit.lat, 16);
      } else
        setError(tr(l("No match for this address.", "Aucune correspondance pour cette adresse.")));
    } catch {
      setError(
        tr(l("The search service did not answer.", "Le service de recherche n'a pas répondu.")),
      );
    } finally {
      setLocating(false);
    }
  };

  const createTag = () => {
    const name = newTag?.trim();
    if (!name) return setNewTag(null);
    const used = new Set(tags.value.map((t) => t.color));
    const color = TAG_COLORS.find((c) => !used.has(c)) ?? "ink";
    const t = addTag({ name, color, icon: "pin" });
    set("tagIds", [...f.tagIds, t.id]);
    setNewTag(null);
  };

  const createList = () => {
    const name = newList?.trim();
    if (!name) return setNewList(null);
    const x = addList({ name });
    set("listIds", [...f.listIds, x.id]);
    setNewList(null);
  };

  return (
    <form class="stack" onSubmit={save} noValidate>
      <ScreenHead
        title={isNew ? tr(l("New place", "Nouveau lieu")) : tr(l("Edit", "Modifier"))}
        onBack={() => {
          if (isNew) draft.value = null;
          back(id ? { name: "place", id } : { name: "home" });
        }}
      />
      {gone && (
        <p class="notice" role="status" style={{ margin: 0 }}>
          {tr(
            l(
              "This place was deleted on another device or in another tab. Saving it puts it back.",
              "Ce lieu a été supprimé sur un autre appareil ou dans un autre onglet. L'enregistrer le remet.",
            ),
          )}
        </p>
      )}
      {isNew && (
        <p class="hint" style={{ margin: "-8px 0 0" }}>
          {f.resolving
            ? tr(l("Looking up this spot…", "Recherche de l'adresse…"))
            : tr(
                l(
                  "Drag the red pin to adjust the spot.",
                  "Glisse le pin rouge pour ajuster l'emplacement.",
                ),
              )}
        </p>
      )}
      <label class="field">
        <span class="label">{tr(l("Name", "Nom"))}</span>
        <input
          class="input"
          value={f.name}
          onInput={(e) => set("name", e.currentTarget.value)}
          placeholder={tr(l("Le Petit Cambodge", "Le Petit Cambodge"))}
          autoComplete="off"
          required
        />
      </label>
      <label class="field">
        <span class="label">{tr(l("Address", "Adresse"))}</span>
        <div class="row" style={{ flexWrap: "nowrap" }}>
          <input
            class="input"
            value={f.address}
            onInput={(e) => set("address", e.currentTarget.value)}
            autoComplete="off"
          />
          <button
            type="button"
            class="btn"
            onClick={findAddress}
            disabled={locating}
            title={tr(l("Move the pin to this address", "Placer le pin à cette adresse"))}
          >
            <Icon
              name={locating ? "spinner" : "locate"}
              size={17}
              {...(locating ? { class: "spin" } : {})}
            />
            <span class="sr-only">
              {tr(l("Move the pin to this address", "Placer le pin à cette adresse"))}
            </span>
          </button>
        </div>
      </label>

      <div class="field">
        <span class="label">{tr(l("Tags", "Tags"))}</span>
        <div class="chips">
          {tags.value.map((t) => (
            <button
              key={t.id}
              type="button"
              class="chip"
              aria-pressed={f.tagIds.includes(t.id)}
              style={inkStyle(INKS[t.color])}
              onClick={() => toggle("tagIds", t.id)}
            >
              <TagGlyph icon={t.icon} size={15} />
              {t.name}
            </button>
          ))}
          {newTag === null ? (
            <button type="button" class="chip" onClick={() => setNewTag("")}>
              <Icon name="plus" size={15} />
              {tr(l("New tag", "Nouveau tag"))}
            </button>
          ) : (
            <InlineAdd
              value={newTag}
              onInput={setNewTag}
              onDone={createTag}
              onCancel={() => setNewTag(null)}
              label={tr(l("Tag name", "Nom du tag"))}
            />
          )}
        </div>
      </div>

      <div class="field">
        <span class="label">{tr(l("Lists", "Listes"))}</span>
        <div class="chips">
          {lists.value.map((x) => (
            <button
              key={x.id}
              type="button"
              class="chip"
              aria-pressed={f.listIds.includes(x.id)}
              onClick={() => toggle("listIds", x.id)}
            >
              {x.name}
            </button>
          ))}
          {newList === null ? (
            <button type="button" class="chip" onClick={() => setNewList("")}>
              <Icon name="plus" size={15} />
              {tr(l("New list", "Nouvelle liste"))}
            </button>
          ) : (
            <InlineAdd
              value={newList}
              onInput={setNewList}
              onDone={createList}
              onCancel={() => setNewList(null)}
              label={tr(l("List name", "Nom de la liste"))}
            />
          )}
        </div>
      </div>

      <div class="field">
        <span class="label">{tr(l("State", "État"))}</span>
        <StateToggles
          value={f.state}
          ink={tagInk(tags.value.find((t) => f.tagIds.includes(t.id)))}
          onChange={(v) => set("state", v)}
        />
      </div>

      <div class="field">
        <span class="label">{tr(l("Rating", "Étoiles"))}</span>
        <fieldset class="rating" aria-label={tr(l("Rating", "Étoiles"))}>
          {[1, 2, 3, 4, 5].map((n) => (
            <button
              key={n}
              type="button"
              aria-pressed={f.rating === n}
              aria-label={`${n} ${plural(n, l("star", "étoile"), l("stars", "étoiles"))}`}
              // Tapping the rating already given takes it away.
              onClick={() => set("rating", f.rating === n ? undefined : n)}
            >
              <StarGlyph kind={starKind(f.rating, n)} size={26} />
            </button>
          ))}
        </fieldset>
      </div>

      <label class="field">
        <span class="label">{tr(l("Note", "Note"))}</span>
        <textarea
          class="input"
          value={f.note}
          onInput={(e) => set("note", e.currentTarget.value)}
          placeholder={tr(
            l(
              "Who told you, what to order, when to go…",
              "Qui te l'a conseillé, quoi commander, quand y aller…",
            ),
          )}
        />
      </label>
      <label class="field">
        <span class="label">{tr(l("Link", "Lien"))}</span>
        <input
          class="input"
          type="url"
          inputMode="url"
          value={f.url ?? ""}
          onInput={(e) => set("url", e.currentTarget.value)}
          placeholder="https://"
        />
      </label>

      {error && (
        <p class="error" role="alert" style={{ margin: 0 }}>
          {error}
        </p>
      )}
      <button type="submit" class="btn primary block">
        <Icon name="check" size={18} />
        {isNew ? tr(l("Pin it", "Épingler")) : tr(l("Save", "Enregistrer"))}
      </button>
      {!isNew && !gone && (
        <button type="button" class="btn danger block" onClick={remove}>
          <Icon name="trash" size={18} />
          {tr(l("Delete this place", "Supprimer ce lieu"))}
        </button>
      )}
    </form>
  );
}

function InlineAdd({
  value,
  onInput,
  onDone,
  onCancel,
  label,
}: {
  value: string;
  onInput: (v: string) => void;
  onDone: () => void;
  onCancel: () => void;
  label: string;
}) {
  // Enter finishes, and the blur that follows when the field goes away must not finish twice.
  const finished = useRef(false);
  const finish = () => {
    if (finished.current) return;
    finished.current = true;
    onDone();
  };
  return (
    <span class="row" style={{ flexWrap: "nowrap" }}>
      <input
        class="input"
        style={{ minHeight: "36px", padding: "6px 12px", width: "170px" }}
        value={value}
        aria-label={label}
        placeholder={label}
        // biome-ignore lint/a11y/noAutofocus: the field appears because the user asked for it.
        autoFocus
        onInput={(e) => onInput(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            finish();
          }
          if (e.key === "Escape") {
            finished.current = true;
            onCancel();
          }
        }}
        onBlur={finish}
      />
    </span>
  );
}
