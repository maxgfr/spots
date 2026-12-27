/**
 * The computer's side of a pairing: a QR code that hands this device's storage over to a phone, so
 * that nothing has to be typed there but the short code shown beside it.
 */
import { useEffect, useState } from "preact/hooks";
import { l, tr } from "../../i18n";
import { createPairing, formatCode, PAIR_TTL_MS } from "../../sync/pair";
import { sync } from "../../sync/switch";
import { Icon } from "../../ui/icons";
import { copyText, toast } from "../../ui/ui";

/** A QR code as inline SVG, dark modules on white, the quiet zone included in `modules`. */
function Qr({ modules, url }: { modules: boolean[][]; url: string }) {
  const n = modules.length;
  // At least three pixels a module, so that a dense code still scans.
  const px = Math.max(240, n * 3);
  let d = "";
  modules.forEach((row, y) => {
    for (let x = 0; x < n; x++) {
      if (!row[x]) continue;
      let w = 1;
      while (row[x + w]) w++;
      d += `M${x} ${y}h${w}v1h-${w}z`;
      x += w;
    }
  });
  return (
    <svg
      class="qr"
      viewBox={`0 0 ${n} ${n}`}
      width={px}
      height={px}
      style={{ width: `${px}px` }}
      role="img"
      aria-label={tr(l("QR code to link a phone", "QR code pour connecter un téléphone"))}
      data-url={url}
      shape-rendering="crispEdges"
    >
      <rect width={n} height={n} fill="#fff" />
      <path d={d} fill="#000" />
    </svg>
  );
}

interface Shown {
  url: string;
  code: string;
  modules: boolean[][];
}

/** The QR code and pairing code a phone needs to join the sync, made afresh each time. */
export function LinkPhone() {
  const [shown, setShown] = useState<Shown | null>(null);
  const [opening, setOpening] = useState(false);
  const [expired, setExpired] = useState(false);

  useEffect(() => {
    if (!shown) return;
    const t = setTimeout(() => setExpired(true), PAIR_TTL_MS);
    return () => clearTimeout(t);
  }, [shown]);

  const show = async () => {
    setOpening(true);
    try {
      const { keep } = await sync.load();
      const setup = await keep.setupCode();
      // The QR encoder loads only when a QR code is shown.
      const [pairing, { encode }] = await Promise.all([
        createPairing(setup, Date.now(), location.origin + location.pathname),
        import("uqr"),
      ]);
      const modules = encode(pairing.url, { ecc: "L", border: 4 }).data;
      setShown({ url: pairing.url, code: pairing.code, modules });
      setExpired(false);
    } catch {
      toast(tr(l("The QR code could not be made", "Le QR code n'a pas pu être créé")));
    } finally {
      setOpening(false);
    }
  };

  const open = (
    <button type="button" class="btn" disabled={opening} onClick={() => void show()}>
      <Icon name={opening ? "spinner" : "qr"} size={17} {...(opening ? { class: "spin" } : {})} />
      {expired
        ? tr(l("Show a new QR code", "Afficher un nouveau QR code"))
        : tr(l("Link a phone", "Connecter un téléphone"))}
    </button>
  );
  if (!shown) return open;

  return (
    <section class="pair-box stack" aria-label={tr(l("Link a phone", "Connecter un téléphone"))}>
      {expired ? (
        <>
          <p class="muted small" style={{ margin: 0 }}>
            {tr(
              l(
                "This QR code has expired: they work for 10 minutes.",
                "Ce QR code a expiré : ils marchent 10 minutes.",
              ),
            )}
          </p>
          {open}
        </>
      ) : (
        <>
          <Qr modules={shown.modules} url={shown.url} />
          <p class="small" style={{ margin: 0 }}>
            {tr(
              l(
                "Scan it with your phone's camera, then type this code:",
                "Scanne-le avec l'appareil photo de ton téléphone, puis tape ce code :",
              ),
            )}
          </p>
          <p class="pair-code">{formatCode(shown.code)}</p>
          <p class="hint" style={{ margin: 0 }}>
            {tr(
              l(
                "Together, the QR code and this code give access to your storage and to what is kept there: only show them to your own devices. They work for 10 minutes.",
                "Ensemble, le QR code et ce code donnent accès à ton stockage et à ce qui y est gardé : ne les montre qu'à tes propres appareils. Ils marchent 10 minutes.",
              ),
            )}
          </p>
        </>
      )}
      <div class="row" style={{ justifyContent: "center" }}>
        {!expired && (
          <button type="button" class="btn" onClick={() => void copyText(shown.url)}>
            <Icon name="copy" size={17} />
            {tr(l("Copy link", "Copier le lien"))}
          </button>
        )}
        <button type="button" class="btn" onClick={() => setShown(null)}>
          {tr(l("Hide", "Masquer"))}
        </button>
      </div>
    </section>
  );
}
