import { lazy, Suspense, useEffect, useState } from "react";
import { ArrowUpRight, FilePlus2, Terminal } from "lucide-react";
import type { Input } from "../../../packages/core/src/index.js";
import { demoTemplate } from "./routes.js";
import { Cover } from "./art.js";
import { useOrganization } from "./organizations.js";
import "./starters.css";

const Configure = lazy(() => import("./starter-config.js"));

type Template = Input<"starter">["template"];
const templates: Record<Exclude<Template, "vierge">, { name: string; description: string; storage: string }> = {
  dossiers: {
    name: "Dossiers", description: "Fiches clients, budgets et pièces jointes privées.",
    storage: "Les fiches et les fichiers sont personnels. Essayez le brouillon avec des exemples fictifs. Pour les pièces jointes en production, activez le stockage Milk ou S3 dans les services de l’app.",
  },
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
  const [template, setTemplate] = useState<Template | undefined>(() => demoTemplate(location.search));
  useEffect(() => {
    if (demoTemplate(location.search)) history.replaceState(history.state, "", "/");
  }, []);
  const org = useOrganization();
  if (!org) return children;
  if (template) return (
    <Suspense fallback={<p role="status">Ouverture du modèle…</p>}>
      <Configure template={template} {...(template === "vierge" ? {
        name: "Application vierge", storage: "Créez un premier brouillon privé. Donnez son lien à votre agent pour construire l’application avec Milk.",
      } : templates[template])} back={() => setTemplate(undefined)} onBusy={onBusy} />
    </Suspense>
  );
  return (
    <>
      <section className="starters">
        <div className="starter-heading row">
          <h2>Partir d’un modèle</h2>
          <button type="button" className="button primary" onClick={() => setTemplate("vierge")}><FilePlus2 />Créer une app vierge</button>
        </div>
        <div className="starter-list">
          {(Object.keys(templates) as (keyof typeof templates)[]).map(id => (
            <button type="button" key={id} onClick={() => setTemplate(id)}>
              <span className="print"><Cover slug={id} /></span>
              <span className="starter-text">
                <strong>{templates[id].name} <ArrowUpRight /></strong>
                <span>{templates[id].description}</span>
              </span>
            </button>
          ))}
        </div>
      </section>
      <details className="cli-guide">
        <summary><Terminal /> Développer en local avec la CLI</summary>
        {children}
      </details>
    </>
  );
}
