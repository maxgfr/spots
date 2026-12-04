/**
 * The pairing's cryptography off the page's thread: the Argon2id derivation takes 64 MiB and
 * a noticeable moment in WebAssembly. Built as `pair-worker.js` beside the page.
 */
import { handlePairRequest, type PairCryptoRequest } from "./pairCrypto";

self.onmessage = (event: MessageEvent<PairCryptoRequest>) => {
  try {
    self.postMessage({ ok: true, res: handlePairRequest(event.data) });
  } catch (error) {
    self.postMessage({ ok: false, error: error instanceof Error ? error.message : String(error) });
  }
};
