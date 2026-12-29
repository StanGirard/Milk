import { useEffect, useState } from "react";
import { Check, Copy } from "lucide-react";
import { createPortal } from "react-dom";
import { Dialog } from "../ui.js";
import "./agent-copy.css";

// Pass only coordinates and the intended workflow. A page title, a query
// parameter or a user-entered instruction must never become part of this text.
export function AgentCopy({ slug, revision, version, draft, compact }: {
  slug: string; revision: string; version: number; draft: boolean; compact?: boolean;
}) {
  const url = location.origin + "/apps/" + slug + (draft ? "/preview/" + encodeURIComponent(revision) : "");
  const value = [
    "Reprends " + (draft ? "ce brouillon" : "cette version") + " Milk " + url,
    "Avec Milk MCP, lis milk-build puis get_app (slug=" + slug + ", revisionId=" + revision + ").",
    "Vérifie mes changements avec check_app puis utilise update_app avec basedOn=" + revision +
      ", expectedVersion=" + version + " et mode=draft.",
    "Si tu utilises la CLI, pars de cette URL avec milk checkout et vérifie la révision avant de modifier les sources.",
    "Teste le résultat et donne-moi le lien du nouveau brouillon. Attends mon accord pour publier.",
  ].join("\n");
  const [copied, setCopied] = useState("");
  const [manual, setManual] = useState("");
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(""), 3800);
    return () => window.clearTimeout(timer);
  }, [copied]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(value);
    } catch { setManual(value); }
  }
  const label = "Copier pour mon agent";
  return <>
    <button className={compact ? "edit agent-copy" : "button agent-copy"} type="button" onClick={copy}
      aria-label={label} title={label}>
      {copied === value ? <Check /> : <Copy />}<span>{label}</span>
    </button>
    {copied === value && createPortal(<div className="agent-feedback" role="status">
      <Check />Contexte copié. Collez-le dans votre agent avec votre demande.
    </div>, document.body)}
    {manual === value && createPortal(<Dialog title="Pour votre agent" close={() => setManual("")}>
      <p>La copie automatique est indisponible. Copiez ce texte et ajoutez votre demande dans votre agent.</p>
      <textarea className="agent-brief" rows={10} aria-label="Contexte du projet" readOnly value={value}
        onFocus={event => event.currentTarget.select()} data-autofocus />
    </Dialog>, document.body)}
  </>;
}
