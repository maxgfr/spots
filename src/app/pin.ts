import { reverse } from "../geo/geocode";
import { draft, startDraft } from "./state";

/** Starts a place at a point and fills in what is there, once `look` found it. */
export async function pinPoint(lng: number, lat: number, look = reverse): Promise<void> {
  startDraft({
    name: "",
    address: "",
    lat,
    lng,
    note: "",
    tagIds: [],
    listIds: [],
    source: "map",
    resolving: true,
  });
  const key = draft.value?.key;
  const found = await look(lat, lng).catch(() => null);
  const cur = draft.value;
  // Another place was started meanwhile: it has a lookup of its own.
  if (!cur || cur.key !== key) return;
  // The pin was dragged elsewhere: what was found is not what is there.
  const here = cur.lat === lat && cur.lng === lng ? found : null;
  draft.value = {
    ...cur,
    resolving: false,
    name: cur.name || here?.name || "",
    address: cur.address || here?.address || "",
  };
}
