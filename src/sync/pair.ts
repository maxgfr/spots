/**
 * Linking a phone with a QR code: a notebook does not fit in one, so the code carries the
 * sync access instead. The computer encrypts the GitHub token (and, for a repository, where
 * the file is) under a one-time pairing code it shows beside the QR; the phone opens the
 * link, is asked for the code and connects to the same sync. The payload rides in the URL
 * fragment, so it never reaches a server, and it stops working after ten minutes.
 *
 * Payload: base64url of the format in pairFormat.ts (version 2: Argon2id and
 * XChaCha20-Poly1305 via pqbox) around the JSON `{ token, exp, target?, backup? }`. `target` is
 * the repository file; without it the sync is the account's gist. `backup` is the repository
 * the computer backs up to by hand (`{ token?, owner, repo, branch, path }`, the token left out
 * when it is the sync's own, to keep the QR code light).
 *
 * The cryptography (pairCrypto.ts) runs in a Web Worker, `pair-worker.js`, so neither pqbox's
 * WebAssembly nor the Argon2id derivation touch the page's thread; without workers (tests) it
 * runs inline.
 */
import { fromBase64Url, toBase64Url } from "../share/share";
import type { PairCryptoRequest, PairCryptoResponse } from "./pairCrypto";
import {
  AEAD_OVERHEAD,
  CODE_ALPHABET,
  CODE_LENGTH,
  normalizeCode,
  PAIR_SALT_BYTES,
  PAIR_VERSION,
} from "./pairFormat";
import { cleanPath, parseRepo, type RepoTarget } from "./repo";

export {
  CODE_ALPHABET,
  CODE_LENGTH,
  normalizeCode,
  PAIR_ARGON2ID,
  PAIR_VERSION,
} from "./pairFormat";

/** How long a QR code works once shown. */
export const PAIR_TTL_MS = 10 * 60_000;

/** The worker's file, beside the page (scripts/build.ts builds it). */
export const PAIR_WORKER_FILE = "pair-worker.js";

/** Runs one request in a fresh worker, so its 64 MiB go away with it. */
function inWorker(req: PairCryptoRequest): Promise<PairCryptoResponse> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL(PAIR_WORKER_FILE, document.baseURI), { type: "module" });
    const done = () => worker.terminate();
    worker.onmessage = (
      event: MessageEvent<{ ok: boolean; res?: PairCryptoResponse; error?: string }>,
    ) => {
      done();
      if (event.data.ok && event.data.res) resolve(event.data.res);
      else reject(new Error(event.data.error ?? "pairing worker failed"));
    };
    worker.onerror = (event) => {
      done();
      reject(new Error(event.message || "pairing worker failed"));
    };
    worker.postMessage(req);
  });
}

async function runPairCrypto(req: PairCryptoRequest): Promise<PairCryptoResponse> {
  if (typeof Worker !== "undefined" && typeof document !== "undefined") return inWorker(req);
  const { handlePairRequest } = await import("./pairCrypto");
  return handlePairRequest(req);
}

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

/** Where spots was before it had its own domain: a device still open there shows links to it. */
const FORMER_BASE = "https://maxgfr.github.io/spots/";

/**
 * The payload of a spots pairing link, or null when `input` is not one: a link to this app
 * (`base`, its address without the fragment, or its former address) whose fragment is
 * `#pair=<payload>`.
 */
export function readPairLink(input: string, base: string): string | null {
  let url: URL;
  let apps: URL[];
  try {
    url = new URL(input.trim());
    apps = [new URL(base), new URL(FORMER_BASE)];
  } catch {
    return null;
  }
  const page = (u: URL) => u.origin + u.pathname.replace(/index\.html$/, "");
  if (!apps.some((app) => page(app) === page(url))) return null;
  const payload = url.hash.match(/^#pair=([A-Za-z0-9_-]+)$/)?.[1];
  return payload ?? null;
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

/** The backup as the payload carries it: only its fields, the token left out when it is the sync's. */
function backupField({ token, owner, repo, branch, path }: PairBackup, syncToken: string) {
  return { ...(token === syncToken ? {} : { token }), owner, repo, branch, path };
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
  const plain = new TextEncoder().encode(
    JSON.stringify({
      token,
      exp: now + PAIR_TTL_MS,
      ...(target ? { target } : {}),
      ...(backup ? { backup: backupField(backup, token) } : {}),
    }),
  );
  const res = await runPairCrypto({ op: "create", plain });
  if (res.op !== "create") throw new Error("pairing worker answered the wrong request");
  const { code, bytes } = res;
  const payload = toBase64Url(bytes);
  return { url: `${base.replace(/#.*$/, "")}#pair=${payload}`, code, payload };
}

/** The access a pairing carries, or a `PairError` saying why it cannot be had. */
export async function openPairing(payload: string, code: string, now: number): Promise<PairAccess> {
  const bytes = fromBase64Url(payload.trim());
  if (!bytes || bytes.length < 1 + PAIR_SALT_BYTES + AEAD_OVERHEAD + 1) {
    throw new PairError("malformed");
  }
  // Only version 2 is read; any other version, the PBKDF2 and AES-GCM version 1 included, is refused.
  if (bytes[0] !== PAIR_VERSION) throw new PairError("malformed");
  if (!isCode(code)) throw new PairError("bad-code");
  const res = await runPairCrypto({ op: "open", code: normalizeCode(code), bytes });
  if (res.op !== "open") throw new Error("pairing worker answered the wrong request");
  const { plain } = res;
  if (!plain) throw new PairError("bad-code");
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
