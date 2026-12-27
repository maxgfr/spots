/** The tags a notebook starts with, before anyone chose anything. */
import { l, tr } from "../i18n";
import { type Doc, emptyDoc, type Tag, type TagColor } from "./model";

/**
 * The tags a new notebook starts with. Fixed ids and a zero timestamp, so two
 * devices that each start a notebook and then sync end up with one set, and any
 * edit wins over the default.
 */
export const STARTER_TAGS: {
  id: string;
  name: ReturnType<typeof l>;
  color: TagColor;
  icon: string;
}[] = [
  { id: "starter-food", name: l("Food", "Resto"), color: "vermilion", icon: "utensils" },
  { id: "starter-coffee", name: l("Coffee", "Café"), color: "green", icon: "coffee" },
  { id: "starter-drinks", name: l("Drinks", "Bar"), color: "plum", icon: "wine" },
  { id: "starter-shops", name: l("Shops", "Boutique"), color: "mustard", icon: "shop" },
  { id: "starter-see", name: l("To see", "À voir"), color: "cobalt", icon: "landmark" },
];

export function starterDoc(): Doc {
  const doc = emptyDoc();
  for (const t of STARTER_TAGS) {
    doc.tags[t.id] = {
      id: t.id,
      name: tr(t.name),
      color: t.color,
      icon: t.icon,
      createdAt: 0,
      updatedAt: 0,
    };
  }
  return doc;
}

/** A starter tag as the app makes it, in either language: after "Erase everything" for example. */
export function isAsMade({ id, name, color, icon, deletedAt }: Tag): boolean {
  const made = STARTER_TAGS.find((t) => t.id === id);
  return (
    made !== undefined &&
    deletedAt === undefined &&
    made.color === color &&
    made.icon === icon &&
    Object.values(made.name).includes(name)
  );
}
