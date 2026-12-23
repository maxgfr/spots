import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { encrypt, generateKey, passwordGenerateSalt } from "pqbox";
import { ctx } from "../crypto/pqbox";
import { fromBase64Url, toBase64Url } from "../share/share";
import {
  CODE_ALPHABET,
  CODE_LENGTH,
  createPairing,
  formatCode,
  isCode,
  normalizeCode,
  openPairing,
  PAIR_TTL_MS,
  PAIR_VERSION,
  type PairBackup,
  PairError,
  type PairTarget,
  readPairLink,
} from "./pair";
import { newCode, pairAad, pairKey } from "./pairCrypto";
import { PAIR_ARGON2ID } from "./pairFormat";

const BASE = "https://spots.maxgfr.fr/";
const NOW = 1_800_000_000_000;

// Every pairing derives an Argon2id key (64 MiB, 3 passes): give the loops below some room.
setDefaultTimeout(60_000);

/** One salt and its derived key per code, so the loops below derive once per code when sealing. */
const derived = new Map<string, { salt: Uint8Array; key: Uint8Array }>();

/**
 * A payload sealed by hand with pqbox, byte for byte as the format says, around any JSON;
 * `aad` replaces the format's additional data.
 */
function seal(plain: unknown, code: string, version = PAIR_VERSION, aad?: Uint8Array): string {
  let entry = derived.get(code);
  if (!entry) {
    const salt = passwordGenerateSalt();
    entry = { salt, key: pairKey(normalizeCode(code), salt) };
    derived.set(code, entry);
  }
  const { salt, key } = entry;
  const head = new Uint8Array([version]);
  const sealed = encrypt(key, new TextEncoder().encode(JSON.stringify(plain)), {
    aad: aad ?? pairAad(salt),
  });
  return toBase64Url(new Uint8Array([...head, ...salt, ...sealed]));
}

async function failure(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (err) {
    if (err instanceof PairError) return err.code;
    throw err;
  }
  throw new Error("expected a PairError");
}

describe("pairing codes", () => {
  test("are drawn from the unambiguous alphabet", async () => {
    expect(CODE_ALPHABET).not.toMatch(/[01OIL]/);
    expect(new Set(CODE_ALPHABET).size).toBe(CODE_ALPHABET.length);
    for (let i = 0; i < 200; i++) {
      const c = newCode();
      expect(c).toHaveLength(CODE_LENGTH);
      expect(isCode(c)).toBe(true);
    }
  });

  test("format in two groups and read back whatever the case, spaces and dashes", () => {
    expect(formatCode("ABCD2345")).toBe("ABCD-2345");
    expect(normalizeCode(" abcd-2345 ")).toBe("ABCD2345");
    expect(normalizeCode("ab cd 23 45")).toBe("ABCD2345");
    expect(isCode("abcd-2345")).toBe(true);
    expect(isCode("ABCD-234")).toBe(false);
    expect(isCode("ABCD-2340")).toBe(false);
    expect(isCode("OBCD-2345")).toBe(false);
  });
});

describe("pairing", () => {
  test("round trip: the phone gets the token back with the code", async () => {
    const { url, code, payload } = await createPairing({ token: "github_pat_secret" }, NOW, BASE);
    expect(url).toBe(`${BASE}#pair=${payload}`);
    expect(url).not.toContain("github_pat_secret");
    expect(await openPairing(payload, code, NOW + 1000)).toEqual({ token: "github_pat_secret" });
    // Typed in lowercase with the dash, or with spaces.
    expect(await openPairing(payload, formatCode(code).toLowerCase(), NOW)).toEqual({
      token: "github_pat_secret",
    });
    expect(await openPairing(payload, `${code.slice(0, 4)} ${code.slice(4)}`, NOW)).toEqual({
      token: "github_pat_secret",
    });
  });

  test("round trip with a repository: the phone gets the same file", async () => {
    const target: PairTarget = {
      kind: "repo",
      owner: "maxgfr",
      repo: "spots-data",
      branch: "main",
      path: "data/spots.json",
    };
    const { url, code, payload } = await createPairing(
      { token: "github_pat_secret", target },
      NOW,
      BASE,
    );
    expect(url).not.toContain("spots-data");
    expect(await openPairing(payload, code, NOW)).toEqual({ token: "github_pat_secret", target });
  });

  test("a payload without a repository opens as a gist", async () => {
    const code = newCode();
    const payload = seal({ token: "github_pat_old", exp: NOW + PAIR_TTL_MS }, code);
    expect(await openPairing(payload, code, NOW)).toEqual({ token: "github_pat_old" });
  });

  test("a malformed repository target is refused", async () => {
    const code = newCode();
    const good: PairTarget = {
      kind: "repo",
      owner: "me",
      repo: "notes",
      branch: "main",
      path: "spots.json",
    };
    const bad: unknown[] = [
      null,
      "me/notes",
      { ...good, kind: "gist" },
      { ...good, owner: "" },
      { ...good, owner: "me/other" },
      { ...good, repo: "../x" },
      { ...good, repo: 42 },
      { ...good, branch: "" },
      { ...good, path: "" },
      { ...good, path: "/etc/../spots.json" },
    ];
    for (const target of bad) {
      const payload = seal({ token: "t", exp: NOW + PAIR_TTL_MS, target }, code);
      expect(await failure(openPairing(payload, code, NOW))).toBe("malformed");
    }
    const payload = seal({ token: "t", exp: NOW + PAIR_TTL_MS, target: good }, code);
    expect(await openPairing(payload, code, NOW)).toEqual({ token: "t", target: good });
  });

  test("the repository backup comes along, with its own token", async () => {
    const target: PairTarget = {
      kind: "repo",
      owner: "maxgfr",
      repo: "spots-data",
      branch: "main",
      path: "spots.json",
    };
    const backup: PairBackup = {
      token: "github_pat_backup",
      owner: "maxgfr",
      repo: "notes",
      branch: "trunk",
      path: "backups/spots.json",
    };
    const { url, code, payload } = await createPairing(
      { token: "github_pat_sync", target, backup },
      NOW,
      BASE,
    );
    expect(url).not.toContain("github_pat_backup");
    expect(url).not.toContain("notes");
    expect(await openPairing(payload, code, NOW)).toEqual({
      token: "github_pat_sync",
      target,
      backup,
    });
    // Beside a gist sync too.
    const gist = await createPairing({ token: "github_pat_sync", backup }, NOW, BASE);
    expect(await openPairing(gist.payload, gist.code, NOW)).toEqual({
      token: "github_pat_sync",
      backup,
    });
  });

  test("a backup with the sync's own token does not carry it twice", async () => {
    const backup: PairBackup = {
      token: "github_pat_same",
      owner: "me",
      repo: "notes",
      branch: "main",
      path: "spots.json",
    };
    const one = await createPairing({ token: "github_pat_same", backup }, NOW, BASE);
    const two = await createPairing(
      { token: "github_pat_same", backup: { ...backup, token: "github_pat_other" } },
      NOW,
      BASE,
    );
    expect(one.payload.length).toBeLessThan(two.payload.length);
    expect(await openPairing(one.payload, one.code, NOW)).toEqual({
      token: "github_pat_same",
      backup,
    });
  });

  test("a payload without a backup opens without one", async () => {
    const code = newCode();
    const target: PairTarget = {
      kind: "repo",
      owner: "me",
      repo: "notes",
      branch: "main",
      path: "spots.json",
    };
    const payload = seal({ token: "t", exp: NOW + PAIR_TTL_MS, target }, code);
    const access = await openPairing(payload, code, NOW);
    expect(access).toEqual({ token: "t", target });
    expect("backup" in access).toBe(false);
  });

  test("a malformed backup is refused", async () => {
    const code = newCode();
    const good = { token: "b", owner: "me", repo: "notes", branch: "main", path: "spots.json" };
    const bad: unknown[] = [
      null,
      "me/notes",
      42,
      { ...good, token: "" },
      { ...good, token: 7 },
      { ...good, owner: "" },
      { ...good, owner: "me/other" },
      { ...good, repo: "../x" },
      { ...good, branch: "" },
      { ...good, path: "" },
      { ...good, path: "/etc/../spots.json" },
    ];
    for (const backup of bad) {
      const payload = seal({ token: "t", exp: NOW + PAIR_TTL_MS, backup }, code);
      expect(await failure(openPairing(payload, code, NOW))).toBe("malformed");
    }
    const payload = seal({ token: "t", exp: NOW + PAIR_TTL_MS, backup: good }, code);
    expect(await openPairing(payload, code, NOW)).toEqual({ token: "t", backup: good });
  });

  test("a base with a fragment already loses it", async () => {
    const { url, payload } = await createPairing({ token: "t" }, NOW, `${BASE}#/sync`);
    expect(url).toBe(`${BASE}#pair=${payload}`);
  });

  test("each pairing has its own code and payload", async () => {
    const a = await createPairing({ token: "t" }, NOW, BASE);
    const b = await createPairing({ token: "t" }, NOW, BASE);
    expect(a.payload).not.toBe(b.payload);
    expect(a.code).not.toBe(b.code);
  });

  test("a wrong code is refused", async () => {
    const { code, payload } = await createPairing({ token: "t" }, NOW, BASE);
    const other = code[0] === "A" ? `B${code.slice(1)}` : `A${code.slice(1)}`;
    expect(await failure(openPairing(payload, other, NOW))).toBe("bad-code");
    expect(await failure(openPairing(payload, "ABC", NOW))).toBe("bad-code");
    expect(await failure(openPairing(payload, "", NOW))).toBe("bad-code");
  });

  test("the QR stops working after ten minutes", async () => {
    const { code, payload } = await createPairing({ token: "t" }, NOW, BASE);
    expect(await openPairing(payload, code, NOW + PAIR_TTL_MS)).toEqual({ token: "t" });
    expect(await failure(openPairing(payload, code, NOW + PAIR_TTL_MS + 1))).toBe("expired");
  });

  test("an altered payload is refused", async () => {
    const { code, payload } = await createPairing({ token: "t" }, NOW, BASE);
    const bytes = fromBase64Url(payload) as Uint8Array;
    const flip = (i: number) => {
      const b = bytes.slice();
      b[i] = (b[i] ?? 0) ^ 1;
      return toBase64Url(b);
    };
    // The version byte, the salt, pqbox's header, the nonce, the ciphertext and the tag.
    expect(await failure(openPairing(flip(0), code, NOW))).toBe("malformed");
    for (const i of [1, 16, 17, 21, 22, 30, 50, bytes.length - 1]) {
      expect(await failure(openPairing(flip(i), code, NOW))).toBe("bad-code");
    }
    // Cut short, not base64url, or empty.
    expect(await failure(openPairing(payload.slice(0, 30), code, NOW))).toBe("malformed");
    expect(await failure(openPairing("not a payload!", code, NOW))).toBe("malformed");
    expect(await failure(openPairing("", code, NOW))).toBe("malformed");
  });
});

describe("pairing format", () => {
  test("any other version is refused, version 1 (PBKDF2 and AES-GCM) included", async () => {
    const code = newCode();
    for (const version of [0, 1, 3, 255]) {
      const other = seal({ token: "t", exp: NOW + PAIR_TTL_MS }, code, version);
      expect(await failure(openPairing(other, code, NOW))).toBe("malformed");
    }
  });

  test("the Argon2id costs are version 2's constants, pqbox's defaults", () => {
    expect(PAIR_ARGON2ID).toEqual({ length: 32, mCost: 65536, tCost: 3, pCost: 1 });
  });

  test("the additional data is ctx(spots/v2/pairing, salt), and the version is part of it", async () => {
    const salt = new Uint8Array(16).fill(7);
    expect(Array.from(pairAad(salt))).toEqual([
      ...new TextEncoder().encode("spots/v2/pairing"),
      0,
      0,
      0,
      0,
      16,
      ...salt,
    ]);
    const code = newCode();
    // Sealed under another version's label or another salt, then given the current version byte.
    for (const aad of [ctx("spots/v3/pairing", salt), ctx("spots/v2/pairing"), new Uint8Array()]) {
      const payload = seal({ token: "t", exp: NOW + PAIR_TTL_MS }, code, PAIR_VERSION, aad);
      expect(await failure(openPairing(payload, code, NOW))).toBe("bad-code");
    }
  });

  test("a payload under another key is refused", async () => {
    const code = newCode();
    const salt = passwordGenerateSalt();
    const sealed = encrypt(
      generateKey(),
      new TextEncoder().encode(JSON.stringify({ token: "t", exp: NOW + PAIR_TTL_MS })),
      { aad: pairAad(salt) },
    );
    const payload = toBase64Url(new Uint8Array([PAIR_VERSION, ...salt, ...sealed]));
    expect(await failure(openPairing(payload, code, NOW))).toBe("bad-code");
  });

  test("the plaintext is XChaCha20-Poly1305 under pqbox's header", async () => {
    const { payload } = await createPairing({ token: "github_pat_secret" }, NOW, BASE);
    const bytes = fromBase64Url(payload) as Uint8Array;
    expect(bytes[0]).toBe(PAIR_VERSION);
    // "PQB", a format version, type 0x31 (AEAD), cipher 0x01 (XChaCha20-Poly1305).
    expect(new TextDecoder().decode(bytes.slice(17, 20))).toBe("PQB");
    expect([bytes[21], bytes[22]]).toEqual([0x31, 0x01]);
    expect(new TextDecoder().decode(bytes)).not.toContain("github_pat_secret");
  });
});

describe("pairing links", () => {
  test("the payload is read from a link to this app", async () => {
    const { url, payload } = await createPairing({ token: "t" }, NOW, BASE);
    expect(readPairLink(url, BASE)).toBe(payload);
    expect(readPairLink(`  ${url}\n`, BASE)).toBe(payload);
    expect(readPairLink(`${BASE}index.html#pair=${payload}`, BASE)).toBe(payload);
    expect(readPairLink(`${BASE}?from=qr#pair=${payload}`, BASE)).toBe(payload);
    // A device still open at the former address.
    expect(readPairLink(`https://maxgfr.github.io/spots/#pair=${payload}`, BASE)).toBe(payload);
    expect(
      readPairLink(`http://localhost:4317/spots/#pair=abc_-9`, "http://localhost:4317/spots/"),
    ).toBe("abc_-9");
  });

  test("anything else is not a pairing link", () => {
    for (const input of [
      "",
      "ABCD-2345",
      "not a link",
      "https://example.com/spots/#pair=abc",
      "http://spots.maxgfr.fr/#pair=abc",
      "https://spots.maxgfr.fr/other/#pair=abc",
      "http://maxgfr.github.io/spots/#pair=abc",
      "https://maxgfr.github.io/other/#pair=abc",
      "https://maxgfr.github.io/#pair=abc",
      `${BASE}#/sync`,
      `${BASE}#pair=`,
      `${BASE}#pair=abc def`,
      `${BASE}#pair=abc&x=1`,
      `${BASE}#/share/abc`,
    ]) {
      expect(readPairLink(input, BASE)).toBeNull();
    }
  });
});
