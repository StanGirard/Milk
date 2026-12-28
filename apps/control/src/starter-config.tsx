import { useState } from "react";
import { LockKeyhole } from "lucide-react";
import { SlugSchema, type Input } from "../../../packages/core/src/index.js";
import { Cover } from "./art.js";
import { useOrganization } from "./organizations.js";
import { call, FailureResponse, message } from "./panels/api.js";
import { Failure } from "./ui.js";

export default function Configure({ template, name, storage, back, onBusy }: {
  template: Input<"starter">["template"]; name: string; storage: string; back: () => void; onBusy: (busy: boolean) => void;
}) {
  const [draft, setDraft] = useState(false);
  const [slug, setSlug] = useState(() => template + "-" + crypto.randomUUID().slice(0, 8));
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const org = useOrganization();
  const valid = SlugSchema.safeParse(slug).success;
  async function create() {
    if (!valid || pending) return;
    setPending(true);
    onBusy(true);
    setError("");
    try {
      const result = await call("starter", {}, { template, slug, ...(draft && { mode: "draft" }) });
      if (result.slug !== slug || result.preview !== draft || result.version !== (draft ? 0 : 1)) throw new Error();
      location.assign("/apps/" + slug + (draft ? "/preview/" + encodeURIComponent(result.revisionId) : ""));
    } catch (reason) {
      setError(reason instanceof FailureResponse && reason.error?.code === "SLUG_TAKEN"
        ? "Cette adresse est déjà prise. Choisissez-en une autre." : message(reason));
      setPending(false);
      onBusy(false);
    }
  }
  return (
    <form className="starter-form" onSubmit={event => { event.preventDefault(); void create(); }}>
      <div className="starter-intro">
        <span className="print"><Cover slug={template} /></span>
        <div><h2>{name}</h2><p>{storage}</p></div>
      </div>
      <label>Adresse de l’application
        <input autoFocus required maxLength={63} autoComplete="off" autoCapitalize="none" spellCheck={false}
          aria-describedby="address-help" aria-invalid={!valid} value={slug} disabled={pending}
          onChange={event => { setSlug(event.currentTarget.value); setError(""); }} />
      </label>
      <small id="address-help">{valid ? location.origin + "/apps/" + slug :
        "Commencez par une lettre. Utilisez des minuscules, des chiffres et des tirets simples."}</small>
      <div className="release-choice" role="group" aria-label="Première version">
        <button type="button" aria-pressed={!draft} disabled={pending} onClick={() => setDraft(false)}>
          <strong>Version privée</strong><small>Conserver les données saisies</small>
        </button>
        <button type="button" aria-pressed={draft} disabled={pending} onClick={() => setDraft(true)}>
          <strong>Brouillon</strong><small>Essayer sans toucher aux données réelles</small>
        </button>
      </div>
      <p className="privacy"><LockKeyhole />Vous seul y aurez accès{org && " dans " + org.name}.
        {draft ? " À la publication, la base démarrera vide." : " Réglez ensuite le partage dans Studio."}</p>
      <Failure error={error} />
      <div className="actions">
        <button type="button" className="button" disabled={pending} onClick={back}>Retour</button>
        <button type="submit" className="button primary" disabled={!valid || pending}>
          {pending ? "Création…" : draft ? "Créer le brouillon" : "Créer et ouvrir"}
        </button>
      </div>
    </form>
  );
}
