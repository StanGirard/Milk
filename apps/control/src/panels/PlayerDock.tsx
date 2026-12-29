import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ArrowLeftRight, ChevronUp, LockKeyhole, LogOut, RefreshCw, X } from "lucide-react";
import { useAction } from "../api.js";
import { Drop, Failure } from "../ui.js";
import { call } from "./api.js";

type Dock = {
  slug: string; name: string; status: string; member: boolean;
  exit?: "guestLeave" | "lockPublic";
  refresh(): void; reload(): void; children?: ReactNode;
};

// The live canvas occupies the entire viewport. The dock can move aside when
// a site's own controls use the same corner. Preview controls stay separate.
export function PlayerDock({ slug, name, status, member, exit, refresh, reload, children }: Dock) {
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  const [left, setLeft] = useState(false);
  const [hidden, setHidden] = useState(false);
  const logout = useAction();
  function close() { panel.current?.hidePopover(); }
  useEffect(() => {
    // A click in the isolated frame does not bubble to the top document.
    window.addEventListener("blur", close);
    return () => window.removeEventListener("blur", close);
  }, []);
  if (hidden) return null;
  return <div role="navigation" aria-label="Application" className="milk-dock" data-left={left}>
    {member ? <a href="/" title="Mes applications"><Drop /><b>Milk</b></a> :
      <a href="/" target="_blank" rel="noreferrer" aria-label="Built with Milk">
        <Drop />Built with <b>Milk</b>
      </a>}
    {member || exit ? <>
      <button className="dock-toggle" type="button" aria-label="Options Milk" title="Options Milk" popoverTarget={id}>
        <ChevronUp />
      </button>
      <div id={id} ref={panel} popover="auto" className="dock-panel">
        <strong>{name}</strong>
        <span role="status">{status}</span>
        {children}
        <button type="button" onClick={() => { close(); reload(); }}><RefreshCw /> Recharger</button>
        <button type="button" onClick={() => { close(); setLeft(!left); }}>
          <ArrowLeftRight /> Déplacer à {left ? "droite" : "gauche"}
        </button>
        {exit && <button type="button" disabled={logout.pending} onClick={() => logout.run(async () => {
          await call(exit, { slug }, {});
          refresh();
        }, "La déconnexion a échoué.")}>
          {exit === "lockPublic" ? <><LockKeyhole /> Verrouiller le lien</> : <><LogOut /> Se déconnecter</>}
        </button>}
        <Failure error={logout.error} />
      </div>
    </> : <button type="button" aria-label="Masquer la mention Milk" className="dock-hide" onClick={() => setHidden(true)}>
      <X />
    </button>}
  </div>;
}
