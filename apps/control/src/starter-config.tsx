import { useState } from "react";
import { LockKeyhole } from "lucide-react";
import { SlugSchema, type Input } from "../../../packages/core/src/index.js";
import { Cover } from "./art.js";
import { useOrganization } from "./organizations.js";
import { call, FailureResponse, message, useLoad } from "./panels/api.js";
import { Failure } from "./ui.js";

export default function Configure({ template, name, storage, back, onBusy }: {
  template: Input<"starter">["template"]; name: string; storage: string; back: () => void; onBusy: (busy: boolean) => void;
}) {
  const blank = template === "vierge";
  const [title, setTitle] = useState("");
  const treasury = template === "tresorerie";
  const [draft, setDraft] = useState(treasury || blank);
  const [balanceAction, setBalance] = useState("");
  const [slackAction, setSlack] = useState("");
  const { data: actions, error: serviceError } = useLoad(async signal => treasury ?
    (await call("integrations", {}, {}, signal)).actions.filter(item => item.enabled) : []);
  const balances = actions?.filter(item => item.provider === "stripe" && item.response === "balance") ?? [];
  const messages = actions?.filter(item => item.method === "SLACK") ?? [];
  const balance = balanceAction || balances[0]?.name || "stripe_solde";
  const [slug, setSlug] = useState(() => (blank ? "mon-app" : template) + "-" + crypto.randomUUID().slice(0, 8));
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const org = useOrganization();
  const valid = SlugSchema.safeParse(slug).success;
  async function create() {
    if (!valid || pending || (blank && !title.trim())) return;
    setPending(true);
    onBusy(true);
    setError("");
    try {
      const result = await call("starter", {}, { template, slug, ...(blank && { title: title.trim() }), ...(draft && { mode: "draft" }),
        ...(treasury && { balanceAction: balance, ...(slackAction && { slackAction }) }),
      });
      if (result.slug !== slug || result.preview !== draft || result.version !== (draft ? 0 : 1)) throw new Error();
      if (blank) return location.assign("/studio/" + slug + "?revision=" + encodeURIComponent(result.revisionId) + "#editeur");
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
      {blank && <label>Nom de l’application
        <input autoFocus required maxLength={80} value={title} onChange={event => setTitle(event.currentTarget.value)}
          disabled={pending} placeholder="Tableau de bord" />
      </label>}
      <label>Adresse de l’application
        <input autoFocus={!blank} required maxLength={63} autoComplete="off" autoCapitalize="none" spellCheck={false}
          aria-describedby="address-help" aria-invalid={!valid} value={slug} disabled={pending}
          onChange={event => { setSlug(event.currentTarget.value); setError(""); }} />
      </label>
      <small id="address-help">{valid ? location.origin + "/apps/" + slug :
        "Commencez par une lettre. Utilisez des minuscules, des chiffres et des tirets simples."}</small>
      {treasury ? <>
        <label>Relevé Stripe · 8 h à Paris
          <select disabled={pending || !balances.length} value={balance} onChange={event => setBalance(event.target.value)}>
            {!balances.length && <option value="stripe_solde">{!actions && !serviceError ? "Chargement…" : "À connecter dans Studio"}</option>}
            {balances.map(item => <option key={item.name} value={item.name}>{item.label} · {item.name}</option>)}
          </select>
        </label>
        <label>Partager le bilan
          <select disabled={pending} value={slackAction} onChange={event => setSlack(event.target.value)}>
            <option value="">Copie manuelle</option>
            {messages.map(item => <option key={item.name} value={item.name}>Slack · {item.label} · {item.name}</option>)}
          </select>
        </label>
        <small>{serviceError ? "Le catalogue est indisponible. Le brouillon demandera stripe_solde." :
          slackAction ? "Chaque envoi vers Slack nécessite une confirmation dans l’application." :
          "Vous pouvez créer le brouillon sans clé. Le relevé Stripe démarrera après publication et activation."}</small>
      </> : !blank && <div className="release-choice" role="group" aria-label="Première version">
        <button type="button" aria-pressed={!draft} disabled={pending} onClick={() => setDraft(false)}>
          <strong>Version privée</strong><small>Conserver les données saisies</small>
        </button>
        <button type="button" aria-pressed={draft} disabled={pending} onClick={() => setDraft(true)}>
          <strong>Brouillon</strong><small>Essayer sans toucher aux données réelles</small>
        </button>
      </div>}
      <p className="privacy"><strong><LockKeyhole />Privé · Connexion Milk</strong>Vous seul y aurez accès{org && " dans " + org.name}.
        {blank ? " Le Studio ouvrira votre premier brouillon." : draft ? " À la publication, la base démarrera vide." : " Réglez ensuite le partage dans Studio."}</p>
      <Failure error={error} />
      <div className="actions">
        <button type="button" className="button" disabled={pending} onClick={back}>Retour</button>
        <button type="submit" className="button primary" disabled={!valid || pending || (blank && !title.trim()) || (treasury && !actions && !serviceError)}>
          {pending ? "Création…" : blank ? "Créer et modifier" : draft ? "Créer le brouillon" : "Créer et ouvrir"}
        </button>
      </div>
    </form>
  );
}
