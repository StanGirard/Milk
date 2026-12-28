import { useState } from "react";
import { ArrowUpRight, LockKeyhole, Terminal } from "lucide-react";
import { SlugSchema, type Input } from "../../../packages/core/src/index.js";
import { Cover } from "./art.js";
import { useOrganization } from "./organizations.js";
import { call, FailureResponse, message } from "./panels/api.js";
import { Failure } from "./ui.js";
import "./starters.css";

type Template = Input<"starter">["template"];
const templates: Record<Template, { name: string; description: string; storage: string }> = {
  comptoir: {
    name: "Comptoir", description: "Ventes en direct, graphiques et relevés quotidiens.",
    storage: "Les ventes sont partagées. Les exemples disparaissent dès la première saisie. Activez le relevé quotidien dans Studio pour conserver les cumuls.",
  },
  conges: {
    name: "Congés", description: "Chacun pose ses jours, l’équipe voit le mois.",
    storage: "Toutes les personnes invitées voient le calendrier et y posent leurs jours.",
  },
  dejeuner: {
    name: "Déjeuner du jeudi", description: "L’équipe propose des adresses et vote.",
    storage: "Les personnes invitées partagent les adresses. Les votes repartent de zéro chaque semaine.",
  },
  stock: {
    name: "Stock de l’atelier", description: "Ce qu’il reste, ce qui manque, qui a pris quoi.",
    storage: "Les personnes invitées partagent le stock. Chaque mouvement garde leur nom.",
  },
  pistes: {
    name: "Pistes", description: "Vote en équipe pour l’affiche d’un festival.",
    storage: "Les personnes invitées pourront voter et voir les résultats.",
  },
  signal: {
    name: "Signal", description: "Tableau de bord et journal de bord partagé.",
    storage: "Les mesures sont fictives. Les observations sont partagées entre les membres de l’application.",
  },
  "point-du-matin": {
    name: "Point du matin", description: "Veille des appels d’offres et notes privées.",
    storage: "Chacun garde ses propres notes. Les appels d’offres nécessitent une connexion personnelle à Crispy.",
  },
};

function Configure({ template, back, onBusy }: {
  template: Template; back: () => void; onBusy: (busy: boolean) => void;
}) {
  const [draft, setDraft] = useState(false);
  const [slug, setSlug] = useState(() => template + "-" + crypto.randomUUID().slice(0, 8));
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const org = useOrganization();
  const { name, storage } = templates[template];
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
      <span className="print"><Cover slug={template} miniature /></span>
      <h2>{name}</h2>
      <p>{storage}</p>
      <label>Adresse de l’application
        <input autoFocus required maxLength={63} autoComplete="off" autoCapitalize="none" spellCheck={false}
          aria-describedby="address-help" aria-invalid={!valid} value={slug} disabled={pending}
          onChange={event => { setSlug(event.currentTarget.value); setError(""); }} />
      </label>
      <small id="address-help">{valid ? location.origin + "/apps/" + slug :
        "Commencez par une lettre. Utilisez des minuscules, des chiffres et des tirets simples."}</small>
      <div className="release-choice" role="group" aria-label="Première version">
        <button type="button" aria-pressed={!draft} disabled={pending} onClick={() => setDraft(false)}>
          <strong>Version privée</strong><small>Conserver mes données</small>
        </button>
        <button type="button" aria-pressed={draft} disabled={pending} onClick={() => setDraft(true)}>
          <strong>Brouillon</strong><small>Tester avec des données isolées</small>
        </button>
      </div>
      <p className="privacy"><LockKeyhole />Vous seul y aurez accès{org && " dans " + org.name}.
        Le partage se règle ensuite dans Studio.</p>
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

export function Starters({ onBusy, children }: {
  onBusy: (busy: boolean) => void; children: React.ReactNode;
}) {
  const [template, setTemplate] = useState<Template>();
  const org = useOrganization();
  if (!org) return children;
  if (template) return <Configure template={template} back={() => setTemplate(undefined)} onBusy={onBusy} />;
  return (
    <>
      <section className="starters">
        <h2>Partir d’un modèle</h2>
        <p>Chaque copie est privée et possède sa propre base. Votre agent pourra en modifier le code.</p>
        <div className="starter-list">
          {(Object.keys(templates) as Template[]).map(id => (
            <button type="button" key={id} onClick={() => setTemplate(id)}>
              <span className="print"><Cover slug={id} miniature /></span>
              <span className="starter-text">
                <strong>{templates[id].name} <ArrowUpRight /></strong>
                <span>{templates[id].description}</span>
              </span>
            </button>
          ))}
        </div>
      </section>
      <section className="agent-guide">
        <h2><Terminal /> Avec votre agent local</h2>
        {children}
      </section>
    </>
  );
}
