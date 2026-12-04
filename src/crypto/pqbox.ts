/**
 * Every label spots gives pqbox, the context encoding of pqbox's integration guide, and the
 * lazy import of pqbox itself.
 *
 * Labels follow `<app>/v<N>/<purpose>`; each is used for one purpose only, and its version is
 * the version of the format it belongs to. The S3 request signatures use pqbox's SHA-256 and
 * HMAC-SHA-256 without a label: AWS Signature V4 fixes their inputs.
 */
import type * as Pqbox from "pqbox";

export const LABELS = Object.freeze({
  /** Additional data of a QR pairing payload (field: its salt). Format version 2. */
  pairing: "spots/v2/pairing",
});

/**
 * `ctx(label, field_1, …, field_n) = UTF-8(label) ‖ 0x00 ‖ for each field: u32_be(len) ‖ field`,
 * the encoding of pqbox's integration guide, so that no two inputs give the same bytes.
 */
export function ctx(label: string, ...fields: Uint8Array[]): Uint8Array {
  const head = new TextEncoder().encode(label);
  const out = new Uint8Array(head.length + 1 + fields.reduce((n, f) => n + 4 + f.length, 0));
  out.set(head, 0);
  let i = head.length + 1; // out[head.length] is the 0x00 separator
  const view = new DataView(out.buffer);
  for (const f of fields) {
    view.setUint32(i, f.length); // big-endian
    out.set(f, i + 4);
    i += 4 + f.length;
  }
  return out;
}

let loading: Promise<typeof Pqbox> | null = null;

/**
 * pqbox, imported on first use so that only the features that need it load its WebAssembly;
 * a failed import (offline before it was cached) is retried on the next call.
 */
export function loadPqbox(): Promise<typeof Pqbox> {
  loading ??= import("pqbox").catch((error: unknown) => {
    loading = null;
    throw error;
  });
  return loading;
}
