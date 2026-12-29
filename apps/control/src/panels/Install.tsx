import { useState } from "react";
import { ArrowRight, Building2, PanelsTopLeft } from "lucide-react";
import { providers, type ApiCatalog, type Connector, type ProviderId, type ResourceProject, type SecretInfo } from "../../../../packages/core/src/index.js";
import { Dialog, Loading } from "../ui.js";
import { call, useLoad } from "./api.js";
import { compatible } from "./Secrets.js";
import { ApiKey, apiLabel } from "./ApiKey.js";
import { Storage } from "./Buckets.js";
import { Email } from "./Resend.js";
import { IntegrationEditor, Providers, type Setup } from "./IntegrationEditor.js";

type Choice = { id: ProviderId; slug?: string };
type Props = Omit<Setup, "saved"> & {
  saved(message: string, section?: "s3" | "resend" | "api"): void;
  projects: NonNullable<ApiCatalog["projects"]>; admin: boolean; connectors: Connector[];
  initial?: ProviderId; eligible?: ResourceProject[];
};

// All providers have the same scope choice. Email and storage keep their
// native policies, existing settings and SDK when installed from this picker.
export function Install({ projects, slug, initial, admin, close, saved, connectors, eligible }: Props) {
  const [target, setTarget] = useState(slug ?? (admin ? "" : projects[0]?.slug ?? ""));
  const [choice, choose] = useState<Choice>();
  function open(id: ProviderId) {
    choose({ id, slug: target || undefined });
  }
  if (choice) {
    const setup = { slug: choice.slug, close, saved: (message: string) => {
      const group = choice.id === "resend" || choice.id === "s3" ? choice.id : "api";
      saved(choice.slug ? message + " Projet · /" + choice.slug : message, group);
    } };
    if (choice.id === "resend" || choice.id === "s3") return <Native {...setup} projects={eligible} provider={choice.id} />;
    if (choice.id === "http") return <ApiKey {...setup} eligible={eligible} />;
    return <IntegrationEditor {...setup} eligible={eligible} connectors={connectors} provider={choice.id} />;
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
        : <Providers pick={open} />}
    </div>
  </Dialog>;
}

function Native({ provider, ...setup }: Setup & { provider: "s3" | "resend"; projects?: ResourceProject[] }) {
  const { slug } = setup;
  const { data, error, retry } = useLoad(async signal => slug ? call("services", { slug }, {}, signal) : null);
  if (slug && !data) return <Dialog title={providers[provider].name} close={setup.close}><Loading retry={retry} error={error} /></Dialog>;
  if (provider === "resend") return <Email {...setup} settings={data?.email.settings} />;
  return <Storage {...setup} remoteOnly settings={data?.storage.settings} />;
}

export function UseSecret({ secret, projects, ...props }: Setup & { secret: SecretInfo; projects: ResourceProject[] }) {
  const choices = (["http", "stripe", "slack", "resend", "s3"] as ProviderId[]).filter(kind => compatible(secret, kind));
  const [provider, pick] = useState<ProviderId | undefined>(() => choices.length === 1 ? choices[0] : undefined);
  const setup = { ...props, preset: { id: secret.id, revision: secret.revision } };
  if (provider === "resend" || provider === "s3") return <Native {...setup} projects={projects} provider={provider} />;
  if (provider) return <IntegrationEditor {...setup} suggestedName={provider === "http" ? apiLabel(secret.name) : undefined} eligible={projects} connectors={[]} provider={provider} />;
  return <Dialog title={"Utiliser " + secret.name} close={props.close}>
    <p>Choisissez le service qui recevra cette clé. Une fois associée, la clé restera réservée à cette destination.</p>
    <Providers choices={choices} pick={pick} />
  </Dialog>;
}
