import { useState } from "react";
import { ArrowRight, Building2, PanelsTopLeft } from "lucide-react";
import { providers, type ApiCatalog, type Connector, type ProviderId } from "../../../../packages/core/src/index.js";
import { Dialog, Loading } from "../ui.js";
import { call, useLoad } from "./api.js";
import { Storage } from "./Buckets.js";
import { Email } from "./Resend.js";
import { IntegrationEditor, Providers, type Setup } from "./IntegrationEditor.js";

type Choice = { id: ProviderId; slug?: string };
type Props = Setup & {
  projects: NonNullable<ApiCatalog["projects"]>; admin: boolean; connectors: Connector[];
  initial?: ProviderId; importMcp?: () => void;
};

// All providers have the same scope choice. Email and storage keep their
// native policies, existing settings and SDK when installed from this picker.
export function Install({ projects, slug, initial, admin, close, saved, connectors, importMcp }: Props) {
  const [target, setTarget] = useState(slug ?? (admin ? "" : projects[0]?.slug ?? ""));
  const [choice, choose] = useState<Choice>();
  const mcp = connectors.some(c => c.available !== false);
  function open(id: ProviderId) {
    if (id === "mcp" && !mcp && importMcp) return importMcp();
    choose({ id, slug: target || undefined });
  }
  if (choice) {
    const setup = { slug: choice.slug, close, saved };
    if (choice.id === "resend" || choice.id === "s3") return <Native {...setup} provider={choice.id} />;
    return <IntegrationEditor {...setup} connectors={connectors} provider={choice.id} />;
  }
  return <Dialog title={initial ? "Ajouter " + providers[initial].name : "Ajouter une connexion"} close={close}>
    <div className="api-choose stack">
      <label>Disponible pour
        <select value={target} onChange={event => setTarget(event.target.value)} data-autofocus>
          {admin && <option value="">L’organisation</option>}
          {projects.map(p => <option value={p.slug} key={p.slug}>App · {p.name} (/{p.slug})</option>)}
        </select>
      </label>
      <div className="api-audience">
        {target ? <PanelsTopLeft /> : <Building2 />}
        <small>{target ? "Réservée à cette application. Vous pourrez la gérer dans son Studio." :
          "L’équipe pourra découvrir ce service. Pour les API, vous choisissez les applications et leurs droits."}</small>
      </div>
      {initial ? <button className="button primary" onClick={() => open(initial)}>Continuer <ArrowRight /></button>
        : <Providers mcp={mcp || !importMcp} pick={open} />}
    </div>
  </Dialog>;
}

function Native({ provider, ...setup }: Setup & { provider: "s3" | "resend" }) {
  const { slug } = setup;
  const { data, error, retry } = useLoad(async signal => slug ? call("services", { slug }, {}, signal) : null);
  if (slug && !data) return <Dialog title={providers[provider].name} close={setup.close}><Loading retry={retry} error={error} /></Dialog>;
  if (provider === "resend") return <Email {...setup} settings={data?.email.settings} />;
  return <Storage {...setup} remoteOnly settings={data?.storage.settings} />;
}
