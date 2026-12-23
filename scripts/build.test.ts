import { describe, expect, test } from "bun:test";
import { auditHtml, CSP, fontsCss, onlineOnly, serviceWorker } from "./build";

describe("build", () => {
  test("the CSP loads code, styles and fonts from the site only", () => {
    expect(CSP).toContain("script-src 'self' 'wasm-unsafe-eval';");
    expect(CSP).toContain("style-src 'self'");
    expect(CSP).toContain("font-src 'self'");
    expect(CSP).not.toContain("unsafe-inline");
    // WebAssembly compilation (pqbox) only: no JavaScript eval.
    expect(CSP).not.toContain("'unsafe-eval'");
    expect(CSP).toContain("default-src 'none'");
  });

  test("auditHtml refuses inline code and other origins", () => {
    expect(() => auditHtml("<script>alert(1)</script>")).toThrow();
    expect(() => auditHtml("<style>a{}</style>")).toThrow();
    expect(() => auditHtml('<a onclick="x()">x</a>')).toThrow();
    expect(() => auditHtml('<script src="https://cdn.example/x.js"></script>')).toThrow();
    expect(() => auditHtml('<link href="/abs.css" />')).toThrow();
    expect(() => auditHtml('<script type="module" src="./index.js"></script>')).not.toThrow();
  });

  test("auditHtml takes the site's own address and structured data, and nothing near them", () => {
    const canonical = (href: string) => `<link rel="canonical" href="${href}" />`;
    const data = (body: string) => `<script type="application/ld+json">${body}</script>`;
    expect(() => auditHtml(canonical("https://spots.maxgfr.fr/"))).not.toThrow();
    expect(() => auditHtml(canonical("https://spots.maxgfr.fr.example/"))).toThrow();
    expect(() => auditHtml('<link rel="icon" href="https://spots.maxgfr.fr/" />')).toThrow();
    expect(() => auditHtml(data('{"@type":"WebApplication"}'))).not.toThrow();
    expect(() => auditHtml(data("alert(1)"))).toThrow();
  });

  test("what search engines read is never kept by the service worker", () => {
    for (const f of ["about/index.html", "about/fr/index.html", "robots.txt", "og.png"]) {
      expect(onlineOnly(f)).toBe(true);
    }
    expect(onlineOnly("icon.svg")).toBe(false);
  });

  test("the service worker precaches the files and keeps map tiles", () => {
    const sw = serviceWorker(["assets/a.js", "fonts/f.woff2"], "abc");
    expect(sw).toContain('"spots-abc"');
    expect(sw).toContain('"./assets/a.js"');
    expect(sw).toContain("tiles.openfreemap.org");
    expect(sw).toContain('"spots-tiles-kept"');
  });

  test("the service worker reopens a pairing link left in an older version", () => {
    const sw = serviceWorker([], "abc");
    expect(sw).toContain("self.skipWaiting()");
    expect(sw).toContain("self.clients.claim()");
    expect(sw).toContain('c.url.includes("#pair=")');
    expect(sw).toContain("c.navigate(u.href)");
    // The worker stays valid JavaScript.
    expect(() => new Function(sw)).not.toThrow();
  });

  /** Runs the worker's code against a Cache Storage in memory. */
  function runWorker(version: string, kept: string[]) {
    const store = new Map(kept.map((k) => [k, [] as { url: string; cache?: string }[]]));
    const on: Record<string, (e: unknown) => void> = {};
    const caches = {
      open: async (name: string) => {
        if (!store.has(name)) store.set(name, []);
        return {
          addAll: async (all: { url: string; cache?: string }[]) => {
            store.get(name)?.push(...all);
          },
        };
      },
      keys: async () => [...store.keys()],
      delete: async (name: string) => store.delete(name),
    };
    const self = {
      addEventListener: (type: string, f: (e: unknown) => void) => {
        on[type] = f;
      },
      skipWaiting: async () => {},
      clients: { claim: async () => {}, matchAll: async () => [] },
    };
    class FakeRequest {
      cache: string | undefined;
      constructor(
        readonly url: string,
        init?: { cache?: string },
      ) {
        this.cache = init?.cache;
      }
    }
    new Function("self", "caches", "Request", serviceWorker(["assets/a.js"], version))(
      self,
      caches,
      FakeRequest,
    );
    const fire = async (type: string) => {
      let done: Promise<unknown> = Promise.resolve();
      on[type]?.({
        waitUntil: (p: Promise<unknown>) => {
          done = p;
        },
      });
      await done;
    };
    return { store, fire };
  }

  test("a new version is fetched past the browser's cache, which may still hold the old page", async () => {
    const { store, fire } = runWorker("new", []);
    await fire("install");
    const got = store.get("spots-new") ?? [];
    expect(got.map((r) => r.url)).toEqual(["./", "./assets/a.js"]);
    expect(got.every((r) => r.cache === "reload")).toBe(true);
  });

  test("the version before stays for the pages open on it; other sites' caches are left alone", async () => {
    const { store, fire } = runWorker("new", [
      "ways-1",
      "spots-older",
      "spots-old",
      "spots-tiles",
      "spots-tiles-kept",
    ]);
    await fire("install");
    await fire("activate");
    expect([...store.keys()]).toEqual([
      "ways-1",
      "spots-old",
      "spots-tiles",
      "spots-tiles-kept",
      "spots-new",
    ]);
  });

  test("fonts are served from the site", () => {
    expect(fontsCss()).toContain('url("./fonts/');
    expect(fontsCss()).not.toContain("http");
  });
});
