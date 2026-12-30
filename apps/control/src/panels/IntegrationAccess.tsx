import { useState } from "react";
import { ArrowLeft, Check, KeyRound, ListChecks, LockKeyhole, Settings2, Users } from "lucide-react";
import {
  isStripePreset, providerOf, type ApiCatalog, type Connector, type Integration, type IntegrationInfo,
} from "../../../../packages/core/src/index.js";
import { CopyLine, Dialog, Failure } from "../ui.js";
import { call } from "./api.js";
import { IntegrationEditor, Mark, SecretField, type Setup } from "./IntegrationEditor.js";
import { useAccountCheck } from "./Secrets.js";
import { Confirm, date, useMutation } from "./shared.js";

type TeamApp = NonNullable<ApiCatalog["management"]>["apps"][number];
type Action = ApiCatalog["actions"][number];
type Card = { service: IntegrationInfo; connectors: Connector[]; apps?: TeamApp[]; slug?: string; saved(message: string): void };

function destination(def: Integration) {
  return def.kind === "mcp" ? def.connector : def.kind === "slack" ? "Slack · Envoi de messages" : def.origin;
}
function target(action: Integration["actions"][number]) {
  if (action.method === "SLACK") return "Canal " + action.channel;
  if (action.method === "MCP") return action.tool;
  if (action.mcpTool) return "MCP · " + action.mcpTool + " · POST " + action.path + " · Tâches uniquement";
  const mode = action.execution === "scheduled" ? "Tâches uniquement" : action.execution ? "App et tâches" : "App uniquement";
  return action.method + " " + (action.dynamic ? "· Tous les chemins du domaine" : action.path) + " · " + mode;
}

export function Snippet({ action }: { action: Action }) {
  const values = action.dynamic ? { path: action.method === "GET" ? "/v1/stats" : "/graphql",
    ...(action.method === "POST" && { body: { query: "…" } }) } : Object.fromEntries(action.fields.map(name => [name,
    name === "limit" ? 10 : name === "page" ? 1 : name === "deadline_within_days" ? 7 : "exemple"]));
  const args = Object.keys(values).length ? ", " + JSON.stringify(values) : "";
  return <>
    <CopyLine label={"la déclaration de " + action.name} value={"services:\n  api: [" + action.name + "]"} />
    {action.execution === "scheduled" ?
      <small>Réservée aux tâches. Dans le Studio, choisissez « Tâches » puis « Synchroniser une API ».</small> :
      <CopyLine label={"l’appel à " + action.name} value={'await milk.api.call("' + action.name + '"' + args + ')'} />}
    {["POST", "SLACK"].includes(action.method) && <small className="api-warning">Cette action envoie des données. Demandez confirmation avant l’envoi.</small>}
  </>;
}

type Request = { app: TeamApp; service: IntegrationInfo; revisionId: string; live: boolean; names: string[] };
function Grant({ service, apps, initial, saved, close, request }: Setup & {
  service: IntegrationInfo; apps: TeamApp[]; initial?: TeamApp; request?: Request;
}) {
  const [id, select] = useState(initial?.id ?? "");
  const { busy, run, error } = useMutation();
  const app = apps.find(a => a.id === id);
  const existing = service.grants.find(g => g.appId === id)?.allow ?? [];
  const [selected, setSelected] = useState<string[]>(initial ? existing : []);
  const removed = existing.filter(name => !selected.includes(name));
  const added = selected.filter(name => !existing.includes(name));
  const changed = request ? added.length > 0 : !!(removed.length || added.length);
  const revokeAll = removed.length > 0 && selected.length === 0;
  const choices = service.definition.actions.filter(action => !request || request.names.includes(action.name));
  const label = (target: TeamApp) => target.name + " · /" + target.slug;
  return <Dialog title={"Accès à " + service.label} close={close} busy={busy}>
    {apps.length === 0 ? <p>Créez un premier brouillon pour pouvoir lui accorder l’accès.</p> :
    <form className="api-grant" onSubmit={event => {
      event.preventDefault();
      if (!app || !changed) return;
      void run(async () => {
        await call("grantApi", { integration: service.id, slug: app.slug },
          { appId: app.id, allow: selected, revision: service.revision,
            ...(request && { request: { revisionId: request.revisionId, name: added[0] } }) });
        saved(selected.length ? "Accès mis à jour pour " + app.name + "." : "Accès retiré pour " + app.name + ".");
      });
    }}>
      {request ? <div>
        <strong>{label(request.app)}</strong> · {request.live ? "En ligne" : "Brouillon"} · <code>{request.revisionId.slice(0, 8)}</code>
        <small>Cochez les actions à autoriser pour ce projet. L’accès s’applique à toutes ses versions qui les déclarent.</small>
      </div> : <label>Application
        <select data-autofocus value={id} required disabled={busy} onChange={event => {
          const value = event.target.value;
          select(value);
          setSelected(service.grants.find(g => g.appId === value)?.allow ?? []);
        }}>
          <option value="">Choisir une application…</option>
          {apps.map(a => <option value={a.id} key={a.id}>{label(a)}</option>)}
        </select>
      </label>}
      {app && <>
        <div className="api-audience">
          <Users />
          <div><strong>{app.audience} membre{app.audience > 1 ? "s" : ""} {app.organization ? "· toute l’organisation" : "avec accès"}</strong>
            <small>Propriétaire · {app.ownerName}</small>
            <small>Les actions utilisables dans l’app seront aussi accessibles aux futurs membres. Les invités et le public sont exclus.</small>
          </div>
        </div>
        <div className="api-checks">
          {choices.map(action => <label key={action.name}>
            <input type="checkbox" disabled={busy} checked={selected.includes(action.name)} onChange={event =>
              setSelected(event.target.checked ? [...selected, action.name] : selected.filter(n => n !== action.name))} />
            <span>{action.title}<small>{target(action)}</small>
              <small><code>{action.name}</code>{(request?.names ?? app.requested).includes(action.name) && " · demandée par l’app"}</small></span>
          </label>)}
        </div>
        {choices.some(action => selected.includes(action.name) && ["POST", "SLACK"].includes(action.method)) &&
          <small className="api-warning">Ces actions peuvent envoyer des données ou les modifier chez le fournisseur.</small>}
        {request && existing.length > 0 && <small>Accès conservés · <code>{existing.join(", ")}</code></small>}
        {!request && existing.length > 0 && <button className="text-link" type="button" disabled={busy} onClick={() => setSelected([])}>Tout retirer</button>}
        {removed.length > 0 && <div className="api-warning" role="status">
          <strong>Retrait immédiat pour /{app.slug}</strong>
          <p>Les prochains appels à <code>{removed.join(", ")}</code> seront bloqués, y compris dans les tâches.
            La connexion et les accès des autres apps seront conservés.</p>
        </div>}
        <small>{!service.enabled ? "La connexion reste en pause." :
          "Seules les actions déclarées dans la version publiée peuvent être utilisées. La clé reste sur le serveur."}</small>
        <Failure error={error} />
        <button className={revokeAll ? "button destructive" : "button primary"} disabled={!changed || busy}>
          <Check />{busy ? "Enregistrement…" : revokeAll ? "Retirer les accès" : "Enregistrer les accès"}
        </button>
      </>}
    </form>}
  </Dialog>;
}

function Rotate({ service, slug, saved, close }: Setup & { service: IntegrationInfo }) {
  const { busy, run, error } = useMutation();
  const account = useAccountCheck();
  return <Dialog title={"Remplacer la clé · " + service.label} close={close} busy={busy}>
    <form autoComplete="off" onChange={account.edited} onSubmit={event => {
      event.preventDefault();
      const key = String(new FormData(event.currentTarget).get("key") ?? "").trim();
      void run(async () => {
        await account.verify(() => call("changeIntegration", { integration: service.id },
          { key, revision: service.revision, ...(slug && { app: slug }), ...account.input }));
        saved(account.warning && !slug ? "Clé remplacée. Vérifiez les accès avant de les accorder à nouveau." : "Clé remplacée.");
      });
    }}>
      <p>Vérifiez la destination avant de remplacer la clé. Cette modification s’appliquera immédiatement
        {slug ? " à cette app." : " aux applications déjà autorisées."}</p>
      <code>{destination(service.definition)}</code>
      {isStripePreset(service.definition) && <small>Milk vérifiera les lectures Stripe avec la nouvelle clé.</small>}
      <SecretField mcp={service.definition.kind === "mcp"} />
      {account.warning}
      <Failure error={error} />
      <button className="button primary" disabled={busy}>{busy ? "Vérification…" : "Remplacer la clé"}</button>
    </form>
  </Dialog>;
}

function pending(management: NonNullable<ApiCatalog["management"]>): Request[] {
  const requests: Request[] = [];
  for (const app of management.apps) for (const proposal of app.requests) {
    for (const service of management.integrations) {
      const grant = service.grants.find(g => g.appId === app.id);
      const names = proposal.names.filter(name =>
        service.definition.actions.some(a => a.name === name) && !grant?.allow.includes(name));
      if (names.length) requests.push({ ...proposal, app, service, names });
    }
  }
  return requests;
}

export function Requests({ management, saved }: { management: NonNullable<ApiCatalog["management"]>; saved(message: string): void }) {
  const items = pending(management);
  const [query] = useState(() => new URL(location.href).searchParams);
  const name = query.get("action") ?? "";
  const match = items.find(row => row.app.slug === query.get("app") && row.revisionId === query.get("revision") && row.names.includes(name));
  const [dialog, open] = useState<Request | undefined>(() => match && { ...match, names: [name] });
  const [back, setBack] = useState(() => ({ slug: query.get("app"), revision: query.get("revision") }));
  const project = management.apps.find(app => app.slug === back.slug && app.requests.some(r => r.revisionId === back.revision));
  const [resolved, finish] = useState(false);
  const close = () => {
    open(undefined);
    if (query.has("revision")) history.replaceState(history.state, "", location.pathname + "#api");
  };
  if (!items.length && !query.has("revision") && !project) return null;
  return <section className="api-requests">
    {query.has("revision") && !match && !resolved && <p>Cette demande a déjà été traitée ou n’est plus disponible dans l’organisation active.</p>}
    {project && back.revision && <a className="text-link" href={"/studio/" + encodeURIComponent(project.slug) + "?revision=" + encodeURIComponent(back.revision)}>
      <ArrowLeft /> Revenir à la révision
    </a>}
    {items.length > 0 && <h2><ListChecks /> Accès à examiner · {items.length}</h2>}
    {items.map(item => <div className="api-pending row flow" key={item.service.id + item.revisionId}>
      <div><strong>{item.app.name} · {item.service.label}</strong>
        <small>/{item.app.slug} · {item.live ? "En ligne" : "Brouillon"} {item.revisionId.slice(0, 8)} · {item.names.join(", ")}</small>
      </div>
      <button className="button" onClick={() => open(item)}>Examiner</button>
    </div>)}
    {dialog && <Grant request={dialog} initial={dialog.app} service={dialog.service} apps={[dialog.app]} close={close}
      saved={message => {
        setBack({ slug: dialog.app.slug, revision: dialog.revisionId });
        close();
        finish(true);
        saved(message);
      }} />}
  </section>;
}

export function IntegrationCard({ service, apps, connectors, slug, saved }: Card) {
  const [dialog, open] = useState<"grant" | "edit" | "rotate" | TeamApp>();
  const { id, definition, enabled, actions, revision } = { ...service, actions: service.definition.actions };
  const kind = providerOf(definition);
  const count = service.grants.length;
  const scope = slug ? { app: slug } : {};
  const setup = { slug, close: () => open(undefined), saved: (message: string) => {
    open(undefined);
    saved(message);
  } };
  return <article className="api-account">
    <div className="row flow">
      <div className="api-brand">
        <Mark kind={kind} />
        <div><strong>{service.label}</strong>
          <small>{destination(definition)}</small>
        </div>
      </div>
      <div className="actions">
        <span className={enabled && actions.length ? "tag live" : "tag"}>{!enabled ? "En pause" : !actions.length ? "Clé seule" : "Active"}</span>
        {apps && actions.length > 0 && <button className="button" onClick={() => open("grant")}>
          <Users /> Gérer les accès{count > 0 && " · " + count}
        </button>}
        <button className="button" onClick={() => open("edit")}><Settings2 /> {actions.length ? "Modifier" : "Définir les actions"}</button>
      </div>
    </div>
    <details>
      <summary>{actions.length} action{actions.length > 1 ? "s" : ""} · {service.calls} appel{service.calls !== 1 ? "s" : ""} sur 24 h
        {!!service.failures && " · " + service.failures + " en échec"}
        {!!service.uncertain && " · " + service.uncertain + " à vérifier"}</summary>
      {!!service.uncertain && <p className="api-warning">Le service n’a pas confirmé certains envois. Vérifiez la destination avant toute nouvelle tentative.</p>}
      {actions.map(a => <div key={a.name} className="api-meta">
        <div><strong>{a.title}</strong><small>{target(a)}</small></div>
        <code>{a.name}</code>
      </div>)}
      {apps && service.grants.map(grant => {
        const app = apps.find(a => a.id === grant.appId);
        return app && <div className="api-meta" key={app.id}>
          <div><strong>{app.name}</strong><small>/{app.slug} · {grant.allow.join(", ")}</small></div>
          <button className="text-link" onClick={() => open(app)}>Revoir les accès</button>
        </div>;
      })}
      <small>Modifiée le {date(service.updatedAt)} · 5 000 appels par jour, 30 par minute et par membre.</small>
    </details>
    <div className="api-maintenance">
      {service.secretId ? <a className="text-link" href={slug ? "#variables" : "/variables#"+service.secretId}><KeyRound /> Secret lié</a> :
        <button className="text-link" onClick={() => open("rotate")}><KeyRound /> Remplacer la clé</button>}
      <Confirm label={enabled ? "Suspendre" : "Réactiver"} title={enabled ? "Suspendre la connexion ?" : "Réactiver la connexion ?"}
        action={async () => {
          await call("changeIntegration", { integration: id }, { revision, enabled: !enabled, ...scope });
          saved(enabled ? "Connexion suspendue." : "Connexion réactivée.");
        }}>
        <p>{enabled
          ? (slug ? "Les appels de cette app" : "Les appels de toutes les apps liées") +
            " seront bloqués immédiatement. Les autorisations et la clé seront conservées."
          : "Les appels autorisés pourront reprendre. Vérifiez les horaires des tâches restées en pause."}</p>
      </Confirm>
      <Confirm label="Supprimer" danger title={"Supprimer " + service.label + " ?"} action={async () => {
        await call("removeIntegration", { integration: id }, { revision, ...scope });
        saved(service.secretId ? "Connexion et autorisations supprimées. Secret conservé." : "Clé et autorisations supprimées.");
      }}>
        <p>{service.secretId ? "Le secret lié sera conservé. Cette connexion et ses accès seront supprimés." :
          "La clé et toutes les autorisations seront supprimées de Milk."} Les appels déjà publiés échoueront.
          Pour révoquer également la clé chez le fournisseur, utilisez son tableau de bord.</p>
      </Confirm>
    </div>
    {dialog === "edit" && <IntegrationEditor {...setup} provider={kind} source={service} connectors={connectors} />}
    {dialog === "rotate" && <Rotate service={service} {...setup} />}
    {apps && (dialog === "grant" || typeof dialog === "object") &&
      <Grant {...setup} initial={dialog === "grant" ? undefined : dialog} service={service} apps={apps} />}
  </article>;
}

export function Catalog({ actions }: { actions: Action[] }) {
  if (!actions.length) return null;
  return <details className="api-reference">
    <summary><LockKeyhole /> Utiliser ces actions dans le SDK <span className="tag">{actions.length}</span></summary>
    {actions.map(action => <article key={action.name}>
      <strong>{action.label} · {action.title}</strong>
      <small>{action.enabled ? "Ajoutez l’action au brouillon et demandez l’accès à un administrateur." : "Cette action est en pause."}</small>
      <Snippet action={action} />
    </article>)}
    <small>Retrouvez les actions disponibles avec <code>milk integrations --json</code>.</small>
  </details>;
}
