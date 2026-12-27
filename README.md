# spots

**Pin the places you love on a map, and keep them in your browser.** Restaurants, cafés, bars,
shops, sights, a friend's tip: each one becomes a label on your map, in the colour of its tag.
No account, no server, no API key.

[![Demo: a friend's message about Lisbon becomes four places pinned on the map, each with its tip, and one is marked as a favourite](docs/demo.webp)](https://spots.maxgfr.fr/)

**[Open spots → spots.maxgfr.fr](https://spots.maxgfr.fr/)**

- **Pin in seconds.** Search a place, paste a Google Maps, Apple Maps or OpenStreetMap link (or
  bare coordinates), press and hold the map, or pin where you stand. A found restaurant lands in
  your Food tag on its own.
- **Tags and states.** Each tag has an ink and a glyph, printed on every label of its places and
  usable as a filter. A label's shape says where you stand: a ring for _to try_, filled once
  _visited_, a second ring for a _favourite_.
- **Lists you can share.** Group places for a trip or a city, show one list alone on the map, and
  send it as a link. The link carries the list itself (compressed in the `#fragment`, which no
  server sees); whoever opens it can add it to their own notebook.
- **Bring your Google Maps saves.** Pick the Takeout zip as you get it: starred places and saved
  lists come in, lists stay lists, and places without coordinates are found by name.
- **Take them to another map.** All your places, or one list, as a GPX file that Organic Maps,
  OsmAnd, Google My Maps or a GPS can open (_Menu → Import & export_, or the page of the list).
- **Works offline.** The app is cached after the first visit, the map keeps the areas you have
  seen, and _Keep this area offline_ stores a whole neighbourhood down to street level.
- **Your own storage.** Optional: your notebook can also be kept on a storage of yours, encrypted
  on the device first, and shared between your devices: GitHub, GitLab, Codeberg, S3, WebDAV, or a
  folder of yours, synced by Google Drive or iCloud for example. A phone joins by scanning a QR
  code (except with a folder).
- **AI, with your own provider.** Optional, through
  [llm-connect](https://github.com/maxgfr/llm-models/tree/main/packages/llm-connect) and
  [llm-models](https://github.com/maxgfr/llm-models): paste a friend's message or an article (or
  dictate it) and the AI pins the places it names; ask _"a cheap dinner near me I haven't
  tried?"_ and it answers from your own places. OpenAI, Anthropic, Gemini, Mistral, any
  OpenAI-compatible provider, or a local server (Ollama, LM Studio).
- **English and French**: it opens in English, French is one tap away in the menu. Light and dark, following your system.

## What leaves your device

Your notebook lives in this browser, in IndexedDB. The page talks to:

| Where                         | What for                                                                                  | When                        |
| ----------------------------- | ----------------------------------------------------------------------------------------- | --------------------------- |
| `tiles.openfreemap.org`       | Map tiles, fonts and sprites ([OpenFreeMap](https://openfreemap.org), OpenStreetMap data) | Always, as you move the map |
| `photon.komoot.io`            | Search and reverse lookup ([Photon](https://photon.komoot.io))                            | When you search or pin      |
| `nominatim.openstreetmap.org` | Reverse lookup when Photon finds nothing                                                  | When you press the map      |
| Your own storage              | Your notebook, encrypted                                                                  | Only if you set it up       |
| `api.github.com`, your bucket | Reading what a former version kept there                                                  | Only if you had set it up   |
| Your AI provider              | What you ask the AI to read                                                               | Only if you set up the AI   |

A strict Content-Security-Policy keeps every script, style and font to the site itself; there is
no analytics and no tracking. The AI key and the access to your storage stay in this browser,
encrypted at rest under a random key kept in IndexedDB (by llm-connect's `secureStorage` and by
localkeep). That keeps them out of clear text in storage; it does not hide them from script running
on this origin, so the CSP is what guards them against injected code.

## Your own storage

Off unless you set it up, in _Menu → Your own storage_, where each storage has its own steps.
[localkeep](https://github.com/maxgfr/localkeep) encrypts the notebook on the device, then keeps it
on the storage you chose: a private repository on GitHub, GitLab or Codeberg, an S3 bucket, a WebDAV
folder, or a folder of the device, synced by Google Drive or iCloud for example.

Each place, tag and list is merged on its own. The same place edited on two devices has the edits of
both; when they changed the same thing, such as its note, the last version shows and the other is
set aside whole, for you to put back. A deletion passes on to the other devices, unless the place was
edited meanwhile.

A second device joins by scanning the QR code under _Link a phone_, or with the setup code of the
panel. With a folder there is no QR code, and the setup code holds the key alone: the second device
also needs the folder itself, synced there by its own program, and chooses it. The QR link carries
that setup code in its fragment (never sent to a server), encrypted with XChaCha20-Poly1305 under a
key derived with Argon2id from the one-time 8-character code shown beside it, all through
[pqbox](https://github.com/maxgfr/pqbox); it stops opening in the app after ten minutes. Someone who
gets the link without the code would have to try up to 31⁸ (about 8.5 × 10¹¹) codes, each costing an
Argon2id run with 64 MiB of memory; the ten-minute limit is checked by the app, so it does not slow
such an offline attempt.

The setup code gives access to the storage and to what is kept there: treat it as a password. Keep
it somewhere safe too, since nobody can recover the key it holds.

### Coming from the former GitHub sync

spots used to sync through a readable `spots.json`, in a private repository or a secret gist. A device
that still has that sync reads the file one last time, joins it with its own notebook, then forgets
the token; if the file cannot be read, it keeps everything and tries again at the next start. spots
never writes to that file again, nor deletes it: a device not updated yet can still use it, and it is
yours to delete. Devices sync again once they share a storage as described above.

A backup kept by hand in an S3 bucket or a repository also stays where it is. _Your own storage_ and
_Import & export_ offer to bring it back, until you do or have it forgotten.

## Import from Google Maps

On [takeout.google.com](https://takeout.google.com/), keep only _Maps (your places)_ and
_Saved_, export, and pick the zip in _Menu → Import & export_. `Saved Places.json` (your starred
places) and the CSV of each saved list are read in the browser. A JSON backup of spots imports
the same way and merges with what you have; what it holds and you deleted since comes back.

## Cryptography

Every cryptographic operation goes through [pqbox](https://github.com/maxgfr/pqbox) (npm
`pqbox`), following its
[integration guide](https://github.com/maxgfr/pqbox/blob/main/docs/INTEGRATION.md). Its
WebAssembly loads only when a feature needs it, and the CSP allows `'wasm-unsafe-eval'` for it
(JavaScript `eval` stays blocked).

- **QR pairing** (`src/sync/pairFormat.ts`, `pairCrypto.ts`): format version 2, `version ‖ salt
  (16) ‖ pqbox ciphertext`. The key is Argon2id of the one-time code and the salt (64 MiB,
  3 passes, 1 lane, 32 bytes: constants of version 2, never read from a payload), the cipher
  XChaCha20-Poly1305, the additional data `ctx("spots/v2/pairing", salt)`. The code and the salt
  come from pqbox's random generator. Any other version is refused. It runs in a Web Worker
  (`pair-worker.js`), off the page's thread.
- **Your own storage**: localkeep compresses the notebook, then seals it with XChaCha20-Poly1305
  under a key made on the device ([its security
model](https://github.com/maxgfr/localkeep#security-model)).
- **Stored secrets** (the AI key, and the tokens and S3 key of a former version until they are
  forgotten): llm-connect's `secureStorage`,
  XChaCha20-Poly1305 via pqbox under a random key in IndexedDB (labels and format in
  [llm-connect's README](https://github.com/maxgfr/llm-models/tree/main/packages/llm-connect#cryptography)).
- Labels (`<app>/v<N>/<purpose>`) and the `ctx` encoding live in `src/crypto/pqbox.ts`.

What stays outside pqbox's conventions:

- **AWS Signature V4** (reading the S3 backup of a former version): SHA-256 and HMAC-SHA-256 as the protocol requires, computed by
  pqbox but without a spots label, because AWS fixes their inputs. The secret key never leaves the
  browser, only the signature.
- **TLS** to your storage, the map, the geocoders and the AI provider: the browser's.
- **Storage and provider authentication**: tokens and API keys sent as those APIs require.
- Not cryptographic: record ids from `crypto.randomUUID()`, the build's SHA-256 of its files for
  the service worker's cache version, and shared list links, which are compressed, not encrypted:
  whoever has a link can read the list.

## Develop

```bash
bun install
bun run dev        # rebuilds on change, serves http://localhost:5173/
bun run test       # unit tests
bun run test:e2e   # builds, then Playwright in Chromium
bun run typecheck && bun run lint
bun run build      # dist/, deployed to GitHub Pages by .github/workflows/pages.yml
```

Bun builds `index.html` (Preact and signals, MapLibre GL); `scripts/build.ts` injects the CSP,
copies the MapLibre worker and the fonts, and writes a service worker that precaches the app and
keeps map tiles. The AI code (the AI SDK, zod, the provider SDKs) is only loaded when the AI is
used.

| Path           |                                                                                    |
| -------------- | ---------------------------------------------------------------------------------- |
| `src/store/`   | The notebook (`model.ts`), its persistence (`store.ts`) and its merge (`merge.ts`) |
| `src/map/`     | MapLibre view and the recoloured OpenFreeMap Positron style                        |
| `src/app/`     | Shell, search, sheet and screens                                                   |
| `src/geo/`     | Photon / Nominatim geocoding, maps link parsing                                    |
| `src/share/`   | Lists as compressed links                                                          |
| `src/import/`  | Google Takeout, CSV, JSON backups                                                  |
| `src/sync/`    | Your own storage (localkeep), QR pairing, reading the sync and backups of before   |
| `src/ai/`      | llm-connect settings, extraction and questions                                     |
| `src/offline/` | Keeping an area's tiles                                                            |

## Credits

Map data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, tiles by
[OpenFreeMap](https://openfreemap.org), © OpenMapTiles. Search by [Photon](https://photon.komoot.io)
(komoot) and [Nominatim](https://nominatim.org). Icons by [Lucide](https://lucide.dev). Fonts:
Barlow Condensed and Figtree (SIL Open Font License).

## License

[MIT](LICENSE)
