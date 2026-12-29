import "./panels.css";
import "./connections.css";
import { lazy, Suspense, useEffect, useState } from "react";
import { ArrowUpRight, Braces, Cloud, Globe2, KeyRound, LockKeyhole, Mail, Plus, RefreshCw, UserRound } from "lucide-react";
import type { ApiCatalog, Connector, Output, ProviderId } from "../../../../packages/core/src/index.js";
import type { PanelProps } from "../features.js";
import { useOptions } from "../options.js";
import { Loading } from "../ui.js";
import { call, useLoad } from "./api.js";
import { localDemo } from "./local.js";
import { Providers } from "./IntegrationEditor.js";
import { Install } from "./Install.js";
import { Catalog, IntegrationCard, Requests } from "./IntegrationAccess.js";
import { TeamSenders } from "./Resend.js";
import { TeamBuckets } from "./Buckets.js";
import { MilkStorage } from "./MilkStorage.js";

const TeamZones = lazy(() => import("./Zones.js").then(m => ({ default: m.TeamZones })));
const PersonalAccounts = lazy(() => import("./PersonalAccounts.js").then(m => ({ default: m.PersonalAccounts })));

const groups = [
  ["api", "API et outils", Braces], ["resend", "E-mails", Mail], ["s3", "Stockage", Cloud],
  ["domaines", "Domaines", Globe2], ["comptes", "Mes comptes", UserRound],
] as const;
type Group = typeof groups[number][0];
const group = () => groups.find(([id]) => "#" + id === location.hash)?.[0] ??
  (new URLSearchParams(location.search).has("personal") ? "comptes" : "api");

export function Connections({ isAdmin }: PanelProps) {
  const options = useOptions();
  const [tab, choose] = useState<Group>(group);
  const [notice, setNotice] = useState("");
  const [provider, begin] = useState<ProviderId | "select">();
  const [generation, reload] = useState(0);
  useEffect(() => {
    const changed = () => { choose(group()); setNotice(""); };
    window.addEventListener("hashchange", changed);
    return () => window.removeEventListener("hashchange", changed);
  }, []);
  const { data: services, error, retry } = useLoad(async signal =>
    localDemo ? null : call("integrations", {}, {}, signal), { keep: true });
  const accounts = useLoad(signal => call("connections", {}, {}, signal), { keep: true });
  const management = services?.management;
  const projects = services?.projects ?? [];
  const personal = tab === "comptes" || accounts.data?.connections.length || accounts.data?.inactive?.length;
  const legacy = management?.integrations.some(i => i.definition.kind === "mcp");
  const domains = isAdmin && !!options?.domains;
  const view = tab === "domaines" && !domains ? "api" : tab;
  const tabs = groups.filter(([id]) => id === "comptes" ? personal : !localDemo && (id !== "domaines" || domains));
  function done(text: string, next?: Group) {
    begin(undefined);
    if (next && next !== view) {
      history.replaceState(history.state, "", location.pathname + "#" + next);
      choose(next);
    }
    setNotice(text);
    reload(i => i + 1);
    retry();
    accounts.retry();
  }
  return <section className="panel workbench connectors">
    <div className="row heading">
      <h1>Connexions</h1>
      <div className="actions">
        <button className="icon-button" aria-label="Actualiser" onClick={() => done("")}><RefreshCw /></button>
        {(isAdmin || !!projects.length) && !localDemo && <button className="button primary"
          disabled={!services} onClick={() => begin("select")}><Plus /> Ajouter une connexion</button>}
      </div>
    </div>
    <p className="api-lead">Connectez un service pour l’organisation ou pour une application.
      {" "}Pour garder une clé sans choisir de service, ouvrez <a href="/variables" className="text-link">Variables et secrets <KeyRound size={15} /></a>.
    </p>
    {localDemo && <p>Les e-mails et les connexions sont simulés en local. Configurez les services sur votre instance.</p>}
    {!!tabs.length && <nav className="connection-tabs" aria-label="Types de connexions">
      {tabs.map(([id, label, Icon]) => <a href={"#" + id} key={id} aria-current={id === view ? "page" : undefined}>
        <Icon size={17} />{label}
      </a>)}
    </nav>}
    {notice && <p role="status">{notice}</p>}
    <Suspense fallback={<p role="status">Ouverture…</p>}>
      {!localDemo && view === "api" && (!services ? <Loading error={error} retry={retry} /> : <>
        {management && <Requests management={management} saved={done} />}
        {legacy ? <WithCatalog services={services} begin={begin} done={done} /> :
          <Directory services={services} begin={begin} done={done} connectors={[]} />}
        {!!projects.length && <ProjectLinks projects={projects} />}
      </>)}
      {!localDemo && view === "resend" && <TeamSenders key={generation} admin={isAdmin} />}
      {!localDemo && view === "s3" && <>
        <MilkStorage projects={projects} />
        <TeamBuckets key={generation} admin={isAdmin} />
      </>}
      {view === "domaines" && domains && <TeamZones />}
      {view === "comptes" && (accounts.data ? <Accounts key={generation} {...accounts.data} done={done} /> :
        <Loading error={accounts.error} retry={accounts.retry} />)}
      {provider && services && <Install connectors={[]} initial={provider === "select" ? undefined : provider}
        projects={projects} admin={!!management}
        eligible={management?.apps.flatMap(a => a.ownerId ? [{ ...a, ownerId: a.ownerId }] : [])}
        close={() => begin(undefined)} saved={done} />
      }
    </Suspense>
  </section>;
}

type DirectoryProps = { services: ApiCatalog; begin(kind: ProviderId): void; done(message: string): void };
function WithCatalog(props: DirectoryProps) {
  const { data, error, retry } = useLoad(signal => call("catalog", {}, {}, signal));
  return data ? <Directory {...props} connectors={data.connectors} /> : <Loading error={error} retry={retry} />;
}

function Directory({ services, begin, done, connectors }: DirectoryProps & { connectors: Connector[] }) {
  const { management, actions } = services;
  return <section className="sheet team-api" id="api" aria-labelledby="team-api-heading">
    <div className="row flow">
      <h2 id="team-api-heading">Services de l’organisation</h2>
      <small className="trust"><LockKeyhole /> Les clés restent sur le serveur.</small>
    </div>
    {management && !management.integrations.length && <>
      <p>Choisissez un service et les projets qui pourront l’utiliser. Vous pourrez modifier les accès à tout moment.</p>
      <Providers choices={["http", "stripe", "slack"]} pick={begin} />
    </>}
    {management?.integrations.map(service => <IntegrationCard key={service.id} service={service}
      apps={management.apps} connectors={connectors} saved={done} />)}
    {!management && !actions.length && <p>Les services partagés par votre organisation apparaîtront ici. Vous pouvez aussi configurer vos propres projets.</p>}
    {!management && actions.length > 0 && <div className="api-tags">
      {actions.map(action => <span className="tag" key={action.name}>
        {action.label} · {action.title}{!action.enabled && " · En pause"}
      </span>)}
    </div>}
    <Catalog actions={actions} />
  </section>;
}

function ProjectLinks({ projects }: { projects: NonNullable<ApiCatalog["projects"]> }) {
  const [chosen, select] = useState("");
  const slug = projects.find(p => p.slug === chosen)?.slug ?? projects[0].slug;
  return <section className="sheet connection-project">
    <div>
      <h2>Connexions d’un projet</h2>
      <small>Gérez ses clés privées, ses autorisations et ses actions dans le Studio.</small>
    </div>
    <div className="actions">
      <select aria-label="Choisir un projet" value={slug} onChange={event => select(event.target.value)}>
        {projects.map(p => <option value={p.slug} key={p.slug}>{p.name} (/{p.slug})</option>)}
      </select>
      <a className="button" href={"/studio/" + slug + "#api"}>Ouvrir le Studio <ArrowUpRight /></a>
    </div>
  </section>;
}

// Existing personal integrations are reachable from their app or a saved
// account. A fresh organization never has to configure a personal connector.
function Accounts({ done, connections, inactive = [] }: Output<"connections"> &
  { done(message: string): void }) {
  const { data, error, retry } = useLoad(signal => call("catalog", {}, {}, signal));
  if (!data) return <Loading error={error} retry={retry} />;
  const requested = new URLSearchParams(location.search).getAll("personal");
  const connectors = data.connectors.filter(c => requested.includes(c.id) || inactive.includes(c.id) ||
    connections.some(account => account.connector === c.id) || (!requested.length && c.available !== false));
  return <PersonalAccounts data={{ connectors, connections, inactive }} done={done} />;
}
