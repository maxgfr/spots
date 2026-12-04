/**
 * The QR pairing payload, format version 2, without any cryptography (so that reading a link
 * does not load pqbox):
 *
 *   version (1 byte, 2) ‖ salt (16 bytes) ‖ pqbox AEAD ciphertext
 *
 * Every parameter of version 2 is a constant here: the key is Argon2id (64 MiB, 3 passes,
 * 1 lane, 32 bytes) of the code and the salt, the cipher XChaCha20-Poly1305, and the additional
 * data `ctx("spots/v2/pairing", salt)`. Costs are never read from a payload. Any other version
 * is refused; changing a parameter makes a new version.
 */

/** 2: Argon2id and XChaCha20-Poly1305 via pqbox. Version 1 (PBKDF2 and AES-GCM) is refused. */
export const PAIR_VERSION = 2;

/** Argon2id costs of version 2: pqbox's defaults, 64 MiB, 3 passes, 1 lane, a 32-byte key. */
export const PAIR_ARGON2ID = Object.freeze({ length: 32, mCost: 65536, tCost: 3, pCost: 1 });

export const PAIR_SALT_BYTES = 16;

/** pqbox's AEAD overhead: its 6-byte header, the 24-byte nonce and the 16-byte tag. */
export const AEAD_OVERHEAD = 6 + 24 + 16;

/** Digits and capitals without 0, O, 1, I and L, so a code reads back without doubt. */
export const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
export const CODE_LENGTH = 8;

/** What the user typed, as a bare code: capitals, no spaces nor dashes. */
export function normalizeCode(input: string): string {
  return input.toUpperCase().replace(/[\s-]/g, "");
}
