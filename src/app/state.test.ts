import { expect, test } from "bun:test";

test("a theme chosen in another tab is not written over when the map moves here", async () => {
  const listeners = new Map<string, (e: object) => void>();
  let stored: string | null = null;
  const real = {
    window: globalThis.window,
    document: globalThis.document,
    localStorage: globalThis.localStorage,
    history: globalThis.history,
    location: globalThis.location,
  };
  Object.assign(globalThis, {
    window: { addEventListener: (type: string, run: () => void) => listeners.set(type, run) },
    document: { documentElement: { dataset: {} } },
    localStorage: { getItem: () => stored, setItem: (_: string, v: string) => (stored = v) },
    history: { state: null, replaceState() {} },
    location: { hash: "" },
  });
  try {
    const { lastView, theme } = (await import(`${"./state"}?tab`)) as typeof import("./state");
    // What another tab stores, and the event the browser sends here.
    stored = JSON.stringify({ theme: "dark", view: { lng: 1, lat: 1, zoom: 5 } });
    listeners.get("storage")?.({ key: "spots:prefs", newValue: stored });
    expect(theme.value).toBe("dark");
    lastView.value = { lng: 2.35, lat: 48.86, zoom: 12 };
    expect(JSON.parse(stored)).toEqual({
      theme: "dark",
      view: { lng: 2.35, lat: 48.86, zoom: 12 },
    });
  } finally {
    Object.assign(globalThis, real);
  }
});
