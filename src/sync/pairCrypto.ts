/**
 * The cryptography of a QR pairing, all pqbox: the code and the salt from its random generator,
 * the key from Argon2id, the payload sealed with XChaCha20-Poly1305 (see pairFormat.ts).
 *
 * It runs in a Web Worker in the browser (pairWorker.ts), so the Argon2id derivation (64 MiB)
 * does not freeze the page, and inline where there is no worker (tests).
 */
import { decrypt, encrypt, generateKey, passwordDeriveKey, passwordGenerateSalt } from "pqbox";
import { ctx, LABELS } from "../crypto/pqbox";
import {
  CODE_ALPHABET,
  CODE_LENGTH,
  normalizeCode,
  PAIR_ARGON2ID,
  PAIR_SALT_BYTES,
  PAIR_VERSION,
} from "./pairFormat";

export type PairCryptoRequest =
  /** A fresh code and the payload bytes sealing `plain` under it. */
  | { op: "create"; plain: Uint8Array }
  /** The plaintext of a version 2 payload, or null for a wrong code or an altered payload. */
  | { op: "open"; code: string; bytes: Uint8Array };

export type PairCryptoResponse =
  | { op: "create"; code: string; bytes: Uint8Array }
  | { op: "open"; plain: Uint8Array | null };

/** The additional data of a version 2 payload: `ctx("spots/v2/pairing", salt)`. */
export function pairAad(salt: Uint8Array): Uint8Array {
  return ctx(LABELS.pairing, salt);
}

/** The key of version 2 for a code and a salt. */
export function pairKey(code: string, salt: Uint8Array): Uint8Array {
  return passwordDeriveKey(normalizeCode(code), salt, PAIR_ARGON2ID);
}

/**
 * A fresh random code, each character drawn without bias from the alphabet (rejection
 * sampling) out of 32-byte blocks of pqbox randomness.
 */
export function newCode(): string {
  const n = CODE_ALPHABET.length;
  const limit = 256 - (256 % n);
  let out = "";
  while (out.length < CODE_LENGTH) {
    const block = generateKey();
    for (const b of block) {
      if (b < limit && out.length < CODE_LENGTH) out += CODE_ALPHABET[b % n];
    }
    block.fill(0);
  }
  return out;
}

/** `version ‖ salt ‖ encrypt(key, plain, ctx(label, salt))` under a key from `code`. */
export function sealPairing(code: string, plain: Uint8Array): Uint8Array {
  const salt = passwordGenerateSalt();
  const key = pairKey(code, salt);
  const sealed = encrypt(key, plain, { aad: pairAad(salt) });
  key.fill(0);
  const bytes = new Uint8Array(1 + PAIR_SALT_BYTES + sealed.length);
  bytes[0] = PAIR_VERSION;
  bytes.set(salt, 1);
  bytes.set(sealed, 1 + PAIR_SALT_BYTES);
  return bytes;
}

/** The plaintext of a version 2 payload, or null when the code is wrong or the payload altered. */
export function openPairingBytes(code: string, bytes: Uint8Array): Uint8Array | null {
  if (bytes[0] !== PAIR_VERSION) return null;
  const salt = bytes.subarray(1, 1 + PAIR_SALT_BYTES);
  let key: Uint8Array | null = null;
  try {
    key = pairKey(code, salt);
    return decrypt(key, bytes.subarray(1 + PAIR_SALT_BYTES), { aad: pairAad(salt) });
  } catch {
    // A wrong code and an altered payload look the same to an AEAD.
    return null;
  } finally {
    key?.fill(0);
  }
}

export function handlePairRequest(req: PairCryptoRequest): PairCryptoResponse {
  if (req.op === "create") {
    const code = newCode();
    return { op: "create", code, bytes: sealPairing(code, req.plain) };
  }
  return { op: "open", plain: openPairingBytes(req.code, req.bytes) };
}
