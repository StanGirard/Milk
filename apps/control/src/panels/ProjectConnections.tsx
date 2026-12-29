import { useState } from "react";
import { ArrowUpRight, Code2, KeyRound, Plus, Search } from "lucide-react";
import type { AppConfig, Connector } from "../../../../packages/core/src/index.js";
import { CopyLine, Loading } from "../ui.js";
import { call, useLoad } from "./api.js";
import { DraftButton, type DraftProps } from "./Draft.js";
import { Install } from "./Install.js";
import { IntegrationCard, Snippet } from "./IntegrationAccess.js";
import { ApprovalLink } from "./Release.js";
import { Mark } from "./IntegrationEditor.js";
import { localDemo } from "./local.js";
import "./integrations.css";

type Access = AppConfig["actions"][number];
function state(action: Access, config: AppConfig) {
  if (!action.enabled) return { text: "En pause", tag: "" };
  if (!action.authorized) return config.requested.includes(action.name)
    ? { text: "Accès demandé", tag: "pending" } : { text: "Sur demande", tag: "" };
  if (config.declared.includes(action.name)) return { text: "En service", tag: "live" };
  return config.requested.includes(action.name) ? { text: "À publier", tag: "pending" } : { text: "Autorisée", tag: "live" };
}

function Actions({ config, admin, ...draft }: DraftProps & { config: AppConfig; admin: boolean }) {
  const [filter, search] = useState("");
  const missing = config.requested.filter(name => !config.actions.some(a => a.name === name));
  const actions = config.actions.filter(action => [action.title, action.name, action.label].join(" ").toLowerCase().includes(filter.toLowerCase()));
  const priority = (a: Access) => config.requested.includes(a.name) ? a.authorized && a.enabled ? 1 : 2 : 0;
  const sorted = actions.sort((a, b) => priority(b) - priority(a));
  return <section className="sheet api-actions">
    <div className="row flow">
      <h3>Actions disponibles</h3>
      <a className="text-link" href="/connections#api">Connexions de l’équipe <ArrowUpRight /></a>
    </div>
    <p>Déclarez une action dans un brouillon. Une fois l’accès accordé, publiez la version pour l’utiliser.</p>
    {missing.map(name => <p key={name} className="api-warning">
      L’action <code>{name}</code> est demandée par cette app. Ajoutez une connexion ou vérifiez l’identifiant avec l’équipe.
    </p>)}
    {!config.actions.length && !missing.length && <small>L’équipe n’a pas encore connecté d’API. Ajoutez-en une ou choisissez un service de l’organisation.</small>}
    {config.actions.length > 6 && <label className="search"><Search />
      <input type="search" aria-label="Rechercher une action" value={filter} onChange={event => search(event.target.value)} placeholder="Rechercher une action…" />
    </label>}
    {!actions.length && !!filter && <small>Aucune action trouvée.</small>}
    {sorted.map(action => {
      const current = state(action, config);
      const requested = config.requested.includes(action.name);
      const approval = draft.app.review?.actions.find(a => a.name === action.name)?.approvalUrl;
      return <article className="api-line" key={action.name}>
        <div className="row flow">
          <div className="api-brand">
            <Mark kind={action.provider} />
            <div><strong>{action.title}</strong>
              <small>{action.label} · {action.source === "team" ? "Organisation" : "Cette app"} · <code>{action.name}</code></small>
            </div>
          </div>
          <div className="actions">
            <span className={"tag " + current.tag}>{current.text}</span>
            {action.enabled && !requested && <DraftButton {...draft} api={action.name} />}
            {action.enabled && requested && !action.authorized && admin && !approval &&
              <a className="button" href="/connections#api">Examiner <ArrowUpRight /></a>}
          </div>
        </div>
        {requested && !action.authorized && action.enabled && <ApprovalLink url={approval} admin={admin} />}
        {requested && !action.authorized && action.enabled && !admin && <small>Un administrateur peut examiner cette demande dans Connexions.</small>}
        {action.execution === "scheduled" ? <small>
          Tâches uniquement · <a className="text-link" href="#taches">Planifier un relevé</a>
        </small> : <details>
          <summary><Code2 /> Code SDK et données de test</summary>
          <Snippet action={action} />
          <small>Pour simuler la réponse, complétez <code>milk/fixtures.json</code>.</small>
          <CopyLine label={"l’exemple de test de " + action.name}
            value={JSON.stringify({ $api: { [action.name]: action.method === "SLACK" ? { sent: true, simulated: true } : {} } }, null, 2)} />
        </details>}
      </article>;
    })}
  </section>;
}

export function ProjectConnections({ admin, ...draft }: DraftProps & { admin: boolean }) {
  const { app } = draft;
  const { slug } = app;
  const owner = app.role === "owner";
  const { data: config, error, retry } = useLoad(signal => call("appConfig", { slug }, {}, signal), { keep: true });
  const [open, create] = useState(false);
  const [notice, setNotice] = useState("");
  const saved = (message: string) => {
    create(false);
    setNotice(message);
    retry();
  };
  if (!config) return <Loading error={error} retry={retry} />;
  return <div className="api-project">
    <div className="row flow">
      <h2>Connexions de l’application</h2>
      {owner && !localDemo && <button className="button primary" onClick={() => create(true)}><Plus /> Ajouter une connexion</button>}
    </div>
    <p>Reliez une API ou un outil à <strong>{app.name}</strong>. Vous pouvez utiliser une clé enregistrée dans <a href="#variables" className="text-link">Variables et secrets</a>.</p>
    {notice && <p role="status">{notice}</p>}
    {localDemo && <small>En local, les API sont simulées à partir de <code>milk/fixtures.json</code>.</small>}
    <Actions {...draft} admin={admin} config={app.review ? { ...config, requested: app.review.actions.map(a => a.name) } : config} />
    {!!config.integrations?.length && <ProjectServices config={config} slug={slug} saved={saved} />}
    <a className="button api-jump" href="#variables"><KeyRound /> Variables et secrets</a>
    {open && <Install saved={saved} close={() => create(false)} slug={slug} projects={[{ slug, name: app.name }]} admin={false} connectors={[]} />}
  </div>;
}

function ProjectServices({ config, slug, saved }: { config: AppConfig; slug: string; saved(message: string): void }) {
  const { data: connectors = [] } = useLoad<Connector[]>(async signal => config.integrations?.some(i => i.definition.kind === "mcp")
    ? (await call("catalog", {}, {}, signal)).connectors : []);
  return <section className="sheet api-private">
    <h3>Connexions de cette app</h3>
    {config.integrations?.map(service => <IntegrationCard key={service.id} service={service} slug={slug} connectors={connectors} saved={saved} />)}
  </section>;
}
