import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUpRight, Bot, Terminal } from "lucide-react";
import type { Input } from "../../../packages/core/src/index.js";
import { demoTemplate } from "./routes.js";
import { Cover } from "./art.js";
import { useOrganization } from "./organizations.js";
import "./starters.css";

const Brief = lazy(() => import("./agents.js").then(m => ({ default: m.NewBrief })));
const Configure = lazy(() => import("./starter-config.js"));

type Template = Input<"starter">["template"];
const templates: Record<Template, { name: string; description: string; storage: string }> = {
  comptoir: {
    name: "Comptoir", description: "Ventes en direct, graphiques et bilans quotidiens.",
    storage: "Les ventes sont partagées. Les exemples disparaissent dès la première saisie. Activez le relevé quotidien dans Studio pour conserver les cumuls.",
  },
  tresorerie: {
    name: "Trésorerie", description: "Solde Stripe à 8 h, historique et bilan à partager.",
    storage: "Suivez le solde disponible en euros. Essayez le brouillon avec des données fictives, puis autorisez Stripe et activez le relevé quotidien dans Studio.",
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
    name: "Signal", description: "Mesures de démonstration et journal partagé.",
    storage: "Les mesures sont fictives. Les observations sont partagées entre les membres de l’application.",
  },
  "point-du-matin": {
    name: "Point du matin", description: "Veille des appels d’offres et notes privées.",
    storage: "Chacun garde ses propres notes. Les appels d’offres nécessitent une connexion personnelle à Crispy.",
  },
};

export function Starters({ onBusy, children }: {
  onBusy: (busy: boolean) => void; children: React.ReactNode;
}) {
  const [describe, setDescribe] = useState(false);
  const [template, setTemplate] = useState<Template | undefined>(() => demoTemplate(location.search));
  useEffect(() => {
    if (demoTemplate(location.search)) history.replaceState(history.state, "", "/");
  }, []);
  const guide = useRef<HTMLHeadingElement>(null);
  const org = useOrganization();
  if (!org) return children;
  if (describe) return <Suspense fallback={<p role="status">Ouverture…</p>}>
    <Brief back={() => setDescribe(false)} />
  </Suspense>;
  if (template) return (
    <Suspense fallback={<p role="status">Ouverture du modèle…</p>}>
      <Configure template={template} {...templates[template]} back={() => setTemplate(undefined)} onBusy={onBusy} />
    </Suspense>
  );
  return (
    <>
      <section className="starters">
        <div className="starter-heading row">
          <h2>Partir d’un modèle</h2>
          <button type="button" className="button primary" onClick={() => setDescribe(true)}><Bot />Décrire mon application</button>
        </div>
        <div className="starter-list">
          {(Object.keys(templates) as Template[]).map(id => (
            <button type="button" key={id} onClick={() => setTemplate(id)}>
              <span className="print"><Cover slug={id} /></span>
              <span className="starter-text">
                <strong>{templates[id].name} <ArrowUpRight /></strong>
                <span>{templates[id].description}</span>
              </span>
            </button>
          ))}
          <button type="button" className="starter-blank" onClick={() => {
            guide.current?.focus({ preventScroll: true });
            guide.current?.scrollIntoView({ block: "start" });
          }}>
            <span className="print"><Terminal /></span>
            <span className="starter-text">
              <strong>Projet sur mesure <ArrowDown /></strong>
              <span>Démarrez un projet en local avec votre agent et la CLI.</span>
            </span>
          </button>
        </div>
      </section>
      <section className="agent-guide">
        <h2 ref={guide} tabIndex={-1}><Terminal /> Avec votre agent local</h2>
        {children}
      </section>
    </>
  );
}
