/**
 * Linking a phone with a QR code: a notebook does not fit in one, so the code carries the
 * sync access instead. The computer encrypts the GitHub token (and, for a repository, where
 * the file is) under a one-time pairing code it shows beside the QR; the phone opens the
 * link, is asked for the code and connects to the same sync. The payload rides in the URL
 * fragment, so it never reaches a server, and it stops working after ten minutes.
 *
 * Payload: base64url of version (1 byte) | salt (16) | pqbox ciphertext of the JSON
 * `{ token, exp, target?, backup? }`. All the cryptography is pqbox's: the key is derived from
 * the code and the salt with Argon2id (64 MiB, 3 passes, 1 lane: constants of this version,
 * never read from the payload), the JSON is encrypted with XChaCha20-Poly1305 (random 192-bit
 * nonce, inside the pqbox ciphertext), and its additional data is the label
 * `spots/v<version>/pairing`, which authenticates the version byte. Any other version is refused. The code and the salt come from pqbox's random
 * generator. `target` is the repository file; without it the sync is the account's gist.
 * `backup` is the repository the computer backs up to by hand (`{ token?, owner, repo, branch,
 * path }`, the token left out when it is the sync's own, to keep the QR code light).
 *
 * pqbox (WebAssembly) is imported when a pairing is made or opened, not with the app.
 */
import type * as Pqbox from "pqbox";
import { fromBase64Url, toBase64Url } from "../share/share";
import { cleanPath, parseRepo, type RepoTarget } from "./repo";

/** 2: Argon2id and XChaCha20-Poly1305 via pqbox. Version 1 (PBKDF2 and AES-GCM) is refused. */
export const PAIR_VERSION = 2;

/** Argon2id costs of version 2: pqbox's defaults, 64 MiB, 3 passes, 1 lane. */
export const PAIR_ARGON2ID = Object.freeze({ mCost: 65536, tCost: 3, pCost: 1 });

/** The additional data of a version's payload: `spots/v<version>/pairing`. */
export function pairLabel(version: number = PAIR_VERSION): Uint8Array {
  return new TextEncoder().encode(`spots/v${version}/pairing`);
}

/** How long a QR code works once shown. */
export const PAIR_TTL_MS = 10 * 60_000;

let pqboxModule: Promise<typeof Pqbox> | null = null;
/** pqbox, imported once; a failed import (offline before it was cached) is retried next time. */
function loadPqbox(): Promise<typeof Pqbox> {
  pqboxModule ??= import("pqbox").catch((error: unknown) => {
    pqboxModule = null;
    throw error;
  });
  return pqboxModule;
}

/** Digits and capitals without 0, O, 1, I and L, so a code reads back without doubt. */
export const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
export const CODE_LENGTH = 8;

const SALT = 16;
/** pqbox's AEAD overhead: its 6-byte header, the 24-byte nonce and the 16-byte tag. */
const AEAD_OVERHEAD = 6 + 24 + 16;

export type PairErrorCode =
  /** The code is not the one shown with the QR, or the payload was altered. */
  | "bad-code"
  /** The QR is older than ten minutes. */
  | "expired"
  /** Not a pairing payload. */
  | "malformed";

export class PairError extends Error {
  constructor(readonly code: PairErrorCode) {
    super(`Pairing failed: ${code}`);
  }
}

/** The repository file a pairing points to. */
export interface PairTarget extends RepoTarget {
  kind: "repo";
}

/** The repository backup a pairing hands over, with the token that writes to it. */
export interface PairBackup extends RepoTarget {
  token: string;
}

/**
 * What a pairing hands over: the token, the repository file unless the sync is a gist, and
 * the repository the computer backs up to, when it has one.
 */
export interface PairAccess {
  token: string;
  target?: PairTarget;
  backup?: PairBackup;
}

/** A repository file as it came out of the payload, or null when it is not a well-formed one. */
function readRepoFile(raw: unknown): RepoTarget | null {
  if (!raw || typeof raw !== "object") return null;
  const { owner, repo, branch, path } = raw as Record<string, unknown>;
  if (typeof owner !== "string" || typeof repo !== "string") return null;
  if (typeof branch !== "string" || !branch || typeof path !== "string" || !path) return null;
  const ref = parseRepo(`${owner}/${repo}`);
  if (ref?.owner !== owner || ref.repo !== repo || cleanPath(path) !== path) return null;
  return { owner, repo, branch, path };
}

/** The target as it came out of the payload, or null when it is not a well-formed one. */
function readTarget(raw: unknown): PairTarget | null {
  const file = readRepoFile(raw);
  return file && (raw as { kind?: unknown }).kind === "repo" ? { kind: "repo", ...file } : null;
}

/** The backup as it came out of the payload (no token: the sync's), or null when malformed. */
function readBackup(raw: unknown, syncToken: string): PairBackup | null {
  const file = readRepoFile(raw);
  if (!file) return null;
  const { token } = raw as { token?: unknown };
  if (token === undefined) return { token: syncToken, ...file };
  return typeof token === "string" && token ? { token, ...file } : null;
}

/**
 * The payload of a spots pairing link, or null when `input` is not one: a link to this app
 * (`base`, its address without the fragment) whose fragment is `#pair=<payload>`.
 */
export function readPairLink(input: string, base: string): string | null {
  let url: URL;
  let app: URL;
  try {
    url = new URL(input.trim());
    app = new URL(base);
  } catch {
    return null;
  }
  const page = (p: string) => p.replace(/index\.html$/, "");
  if (url.origin !== app.origin || page(url.pathname) !== page(app.pathname)) return null;
  const payload = url.hash.match(/^#pair=([A-Za-z0-9_-]+)$/)?.[1];
  return payload ?? null;
}

/** What the user typed, as a bare code: capitals, no spaces nor dashes. */
export function normalizeCode(input: string): string {
  return input.toUpperCase().replace(/[\s-]/g, "");
}

/** A code as shown, in two groups: `ABCD-EFGH`. */
export function formatCode(code: string): string {
  const c = normalizeCode(code);
  return c.length > 4 ? `${c.slice(0, 4)}-${c.slice(4)}` : c;
}

/** True when the input normalizes to a code of the right length and alphabet. */
export function isCode(input: string): boolean {
  const c = normalizeCode(input);
  return c.length === CODE_LENGTH && [...c].every((ch) => CODE_ALPHABET.includes(ch));
}

/**
 * A fresh random code, each character drawn without bias from the alphabet (rejection
 * sampling) out of 32-byte blocks of pqbox randomness.
 */
export async function newCode(): Promise<string> {
  const { generateKey } = await loadPqbox();
  const n = CODE_ALPHABET.length;
  const limit = 256 - (256 % n);
  let out = "";
  while (out.length < CODE_LENGTH) {
    for (const b of generateKey()) {
      if (b < limit && out.length < CODE_LENGTH) out += CODE_ALPHABET[b % n];
    }
  }
  return out;
}

/** The backup as the payload carries it: only its fields, the token left out when it is the sync's. */
function backupField({ token, owner, repo, branch, path }: PairBackup, syncToken: string) {
  return { ...(token === syncToken ? {} : { token }), owner, repo, branch, path };
}

/** The 256-bit key for a code and a salt: Argon2id through pqbox, at version 2's costs. */
async function keyFor(code: string, salt: Uint8Array): Promise<Uint8Array> {
  const { passwordDeriveKey } = await loadPqbox();
  return passwordDeriveKey(normalizeCode(code), salt, { length: 32, ...PAIR_ARGON2ID });
}

/**
 * A pairing for `access`: the link to put in the QR (`base` is the app's address, the payload
 * goes in its fragment) and the code to show beside it.
 */
export async function createPairing(
  { token, target, backup }: PairAccess,
  now: number,
  base: string,
): Promise<{ url: string; code: string; payload: string }> {
  const { encrypt, passwordGenerateSalt } = await loadPqbox();
  const code = await newCode();
  const salt = passwordGenerateSalt();
  const head = new Uint8Array([PAIR_VERSION]);
  const plain = new TextEncoder().encode(
    JSON.stringify({
      token,
      exp: now + PAIR_TTL_MS,
      ...(target ? { target } : {}),
      ...(backup ? { backup: backupField(backup, token) } : {}),
    }),
  );
  const sealed = encrypt(await keyFor(code, salt), plain, { aad: pairLabel() });
  const bytes = new Uint8Array(1 + SALT + sealed.length);
  bytes.set(head, 0);
  bytes.set(salt, 1);
  bytes.set(sealed, 1 + SALT);
  const payload = toBase64Url(bytes);
  return { url: `${base.replace(/#.*$/, "")}#pair=${payload}`, code, payload };
}

/** The access a pairing carries, or a `PairError` saying why it cannot be had. */
export async function openPairing(payload: string, code: string, now: number): Promise<PairAccess> {
  const bytes = fromBase64Url(payload.trim());
  if (!bytes || bytes.length < 1 + SALT + AEAD_OVERHEAD + 1 || bytes[0] !== PAIR_VERSION) {
    throw new PairError("malformed");
  }
  if (!isCode(code)) throw new PairError("bad-code");
  const { decrypt } = await loadPqbox();
  const salt = bytes.slice(1, 1 + SALT);
  let plain: Uint8Array;
  try {
    plain = decrypt(await keyFor(code, salt), bytes.slice(1 + SALT), { aad: pairLabel() });
  } catch {
    // A wrong code and an altered payload look the same to an AEAD.
    throw new PairError("bad-code");
  }
  let data: unknown;
  try {
    data = JSON.parse(new TextDecoder().decode(plain));
  } catch {
    throw new PairError("malformed");
  }
  const { token, exp, target, backup } = (data ?? {}) as {
    token?: unknown;
    exp?: unknown;
    target?: unknown;
    backup?: unknown;
  };
  if (typeof token !== "string" || !token || typeof exp !== "number") {
    throw new PairError("malformed");
  }
  // No target: a gist sync.
  const repo = target === undefined ? null : readTarget(target);
  if (target !== undefined && !repo) throw new PairError("malformed");
  // No backup: the computer has none.
  const kept = backup === undefined ? null : readBackup(backup, token);
  if (backup !== undefined && !kept) throw new PairError("malformed");
  if (now > exp) throw new PairError("expired");
  return { token, ...(repo ? { target: repo } : {}), ...(kept ? { backup: kept } : {}) };
}
