import "./panels.css";
import "./integrations.css";
import "./resources.css";
import { lazy, Suspense, useEffect, useState } from "react";
import {
  ArrowRight, ArrowUpRight, Braces, Building2, CheckCircle2, ChevronDown, Code2, KeyRound, LockKeyhole,
  PanelsTopLeft, Plus, Search, ShieldCheck,
} from "lucide-react";
import type { Output } from "../../../../packages/core/src/index.js";
import { CopyLine, Loading } from "../ui.js";
import { call, useLoad } from "./api.js";
import { localDemo } from "./local.js";
import { SecretEditor, destinationLabel } from "./Secrets.js";
import { VariableEditor, type Variable } from "./VariableEditor.js";
import { Confirm, date } from "./shared.js";

const UseSecret = lazy(() => import("./Install.js").then(m => ({ default: m.UseSecret })));
type Inventory = Output<"resources">;
type Secret = Inventory["secrets"][number];
type Key = Inventory["serviceKeys"][number];
type Item = { type: "secret"; item: Secret } | { type: "variable"; item: Variable } | { type: "inline"; item: Key };
type Edit = { mode: "secret"; secret?: Secret } | { mode: "use"; secret: Secret } | { mode: "variable"; variable?: Variable };
type Save = (note: string, created?: { app?: string; name: string }) => void;
const nameOf = (item: Item["item"]) => "name" in item ? item.name : item.label;
function serviceLink(slug?: string, kind = "api") {
  return slug ? "/studio/" + slug + (kind === "api" ? "#api" : "#services")
    : "/connections#" + (kind === "email" ? "resend" : kind === "storage" ? "s3" : "api");
}
function isShared(variable: Variable, id: string) {
  return !variable.app && (variable.allowed === null || !!variable.allowed?.includes(id));
}

function Empty({ create }: { create(edit: Edit): void }) {
  return <div className="vault-empty">
    <article>
      <div className="vault-illustration safe" aria-hidden="true">
        <div><KeyRound /><code>LINEAR_API_KEY<span>••••••••••••</span></code><ShieldCheck /></div>
      </div>
      <div><h2>Secrets</h2>
        <p>Enregistrez une clé d’API ou un jeton. Choisissez plus tard le service qui l’utilisera. Seul le serveur lit la valeur.</p>
        <button className="button primary" onClick={() => create({ mode: "secret" })}><KeyRound /> Ajouter un secret</button>
      </div>
    </article>
    <article>
      <div className="vault-illustration setting" aria-hidden="true">
        <div><Braces /><code>SITE_TITLE<span>Tableau des ventes</span></code><Code2 /></div>
      </div>
      <div><h2>Variables</h2>
        <p>Un titre, une URL, une couleur. Partagez une valeur entre vos apps ou personnalisez-la pour un seul projet.</p>
        <button className="button" onClick={() => create({ mode: "variable" })}><Plus /> Ajouter une variable</button>
      </div>
    </article>
  </div>;
}

function Scope({ item, data }: { item: Item["item"]; data: Inventory }) {
  if (item.app) return <span className="scope-label"><PanelsTopLeft /> <span>
    {data.projects.find(project => project.slug === item.app)?.name || item.app}
    <small>/{item.app}</small>
  </span></span>;
  const projects = "allowed" in item && item.allowed !== undefined
    ? item.allowed === null ? "Tous les projets" : !item.allowed.length ? "Aucun projet" :
      data.projects.filter(p => item.allowed?.includes(p.id)).map(p => p.name || p.slug).join(", ")
    : undefined;
  return <span className="scope-label"><Building2 /> <span>Organisation{projects && <small>{projects}</small>}</span></span>;
}

function ResourceRow({ entry, data, saved, edit, slug }: {
  entry: Item; data: Inventory; saved: Save; edit(dialog: Edit): void; slug?: string;
}) {
  const { item } = entry;
  const name = nameOf(item);
  const secret = entry.type === "secret" ? entry.item : undefined;
  const focused = !!secret && location.hash === "#" + secret.id;
  const [expanded, show] = useState(focused);
  useEffect(() => {
    if (focused && secret) document.getElementById(secret.id)?.scrollIntoView({ block: "center" });
  }, [focused, secret?.id]);
  const inline = entry.type === "inline" ? entry.item : undefined;
  const variable = entry.type === "variable" ? entry.item : undefined;
  const project = data.projects.find(p => p.slug === item.app);
  const overrides = !!project && data.variables.some(v => v.name === name && isShared(v, project.id));
  const inherited = !!slug && !item.app;
  const canEdit = !!item.app || (data.admin && !slug);
  const description = inline ? "Clé du service" : secret ? secret.kind === "s3" ? "Paire S3" : "Secret" : "Variable";
  const target = secret?.destination === "resend" ? "email" : secret?.kind === "s3" ? "storage" : "api";
  return <article className="vault-row" id={secret?.id} aria-label={name}>
    <div className="vault-line">
      <button className="vault-name" aria-expanded={expanded} onClick={() => show(!expanded)} aria-label={"Détails de " + name}>
        <span className={variable ? "vault-icon plain" : "vault-icon"}>{variable ? <Braces /> : <KeyRound />}</span>
        <span><strong><code>{name}</code></strong>
          <small>{description}{overrides ? " · Prioritaire" : inherited ? " · Partagée" : ""}</small>
        </span>
        <ChevronDown />
      </button>
      <Scope item={item} data={data} />
      <span className="vault-info">
        {variable ? variable.previewValue !== undefined ? "Production et aperçu" : "Production" :
          secret?.uses.length ? secret.uses.join(", ") : secret ? destinationLabel(secret.destination) : "Gérée par le service"}
      </span>
      <div className="actions">
        {secret && !secret.destination?.startsWith("MCP · ") &&
          <button className="button" onClick={() => edit({ mode: "use", secret })}>Utiliser <ArrowRight /></button>}
        {inline && <a className="button" href={serviceLink(inline.app, inline.service)}>Gérer <ArrowUpRight /></a>}
        {variable && <button className="button" onClick={() => show(!expanded)}><Code2 /> Code</button>}
        {variable && canEdit && <button className="button" onClick={() => edit({ mode: "variable", variable })}>Modifier</button>}
        {secret && <button className="button" onClick={() => edit({ mode: "secret", secret })}>Remplacer</button>}
      </div>
    </div>
    {expanded && <div className="vault-detail">
      {variable && <>
        <dl>
          <div><dt>Production</dt><dd>{variable.value}</dd></div>
          <div><dt>Aperçu</dt><dd>{variable.previewValue ?? "Données de test ou null"}</dd></div>
        </dl>
        <CopyLine label={"le code pour " + name} value={'await milk.env.get("' + name + '")'} />
        {inherited && <small>Variable de l’organisation. Ajoutez une variable du même nom dans ce projet pour la remplacer localement.</small>}
        {canEdit && <Confirm label="Supprimer" danger title={"Supprimer " + name + " ?"} action={async () => {
          const revision = variable.revision;
          if (item.app) await call("removeVariable", { slug: item.app, name }, { revision });
          else await call("removeTeamVariable", { name }, { revision });
          saved(name + " supprimée.");
        }}><p>{overrides ? "La valeur de l’organisation sera à nouveau utilisée." :
          "Cette variable ne sera plus disponible pour les projets qui l’utilisent. Leurs propres valeurs seront conservées."}</p></Confirm>}
      </>}
      {secret && <>
        <small><LockKeyhole /> Valeur chiffrée · Mise à jour le {date(secret.updatedAt)}</small>
        <p>{secret.destination ? "Destination autorisée · " + destinationLabel(secret.destination) :
          "Choisissez « Utiliser » pour associer cette clé à une API, un outil ou un service."}
          {" "}Milk ajoute la clé côté serveur. Le code de l’app n’en reçoit jamais la valeur.</p>
        {overrides && <small>Ce secret masque une variable de même nom partagée par l’organisation.</small>}
        {secret.uses.length ? <a href={serviceLink(secret.app, target)} className="text-link">Gérer les connexions liées <ArrowUpRight /></a>
          : <Confirm label="Supprimer" danger title={"Supprimer " + name + " ?"} action={async () => {
            await call("removeSecret", { secret: secret.id }, { ...(secret.app && { app: secret.app }), revision: secret.revision });
            saved(name + " retiré de Milk.");
          }}><p>La valeur sera effacée de Milk. Pour invalider la clé, révoquez-la aussi auprès de son fournisseur.</p>
            {overrides && <p>La variable de l’organisation sera à nouveau disponible dans cette app.</p>}</Confirm>}
      </>}
      {inline && <p>Cette clé a été saisie directement dans le service. Vous pouvez la remplacer dans ses réglages.</p>}
    </div>}
  </article>;
}

export function Resources() {
  return <section className="panel workbench vault"><InventoryPanel /></section>;
}

export function ProjectResources({ slug, owner }: { slug: string; owner: boolean }) {
  if (!owner || localDemo) return <Names slug={slug} />;
  return <div className="vault project-vault"><InventoryPanel slug={slug} /></div>;
}

function Names({ slug }: { slug: string }) {
  const { data, error, retry } = useLoad(signal => call("appConfig", { slug }, {}, signal));
  if (!data) return <Loading error={error} retry={retry} />;
  return <div className="api-project">
    <h2>Variables et secrets</h2>
    <p>{localDemo ? "Configurez vos secrets sur votre instance Milk. Utilisez des données fictives en local." :
      "Le propriétaire et les administrateurs gèrent les valeurs. Vous pouvez utiliser les variables dans le code de l’app."}</p>
    {data.variables.map(v => <CopyLine key={v.name} label={"le code pour " + v.name} value={'await milk.env.get("' + v.name + '")'} />)}
    <a className="button api-jump" href="#api">Connexions et API <ArrowRight /></a>
  </div>;
}

function InventoryPanel({ slug }: { slug?: string }) {
  const { data, error, retry } = useLoad(signal => call("resources", {}, {}, signal), { keep: true });
  const [dialog, edit] = useState<Edit>();
  const [notice, setNotice] = useState("");
  const [query, search] = useState("");
  const [filter, setFilter] = useState("Tout");
  const [scope, setScope] = useState(slug ?? "*");
  if (!data) return <Loading error={error} retry={retry} />;
  const { admin, projects, owned } = data;
  const own = projects.filter(p => owned.includes(p.slug));
  const project = projects.find(p => p.slug === scope);
  const canCreate = slug ? owned.includes(slug) : admin || owned.length > 0;
  const localNames = new Set([...data.variables, ...data.secrets].filter(v => v.app === scope).map(v => v.name));
  const entries: Item[] = [
    ...data.secrets.map(item => ({ type: "secret" as const, item })),
    ...data.variables.map(item => ({ type: "variable" as const, item })),
    ...data.serviceKeys.map(item => ({ type: "inline" as const, item })),
  ];
  const scoped = entries.filter(({ item, type }) => scope === "*" || (scope === "@team" ? !item.app : item.app === scope ||
    (project && type === "variable" && isShared(item, project.id) && !localNames.has(item.name))));
  const found = scoped.filter(({ item, type }) => (filter === "Tout" || (filter === "Variables") === (type === "variable")) &&
    [nameOf(item), item.app, ...("uses" in item ? item.uses : [])].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  const empty = slug ? !scoped.length : !entries.length;
  const close = () => edit(undefined);
  const saved: Save = (note, created) => {
    close();
    if (created) {
      search("");
      setFilter("Tout");
      if (!slug && scope !== "*") setScope(created.app ?? "@team");
    }
    setNotice(note);
    retry();
  };
  const Title = slug ? "h2" : "h1";
  const target = project && owned.includes(project.slug) ? project.slug : undefined;
  return <>
    <div className="row flow vault-heading">
      <Title>Variables et secrets</Title>
      {!empty && canCreate && <div className="actions">
        <button className="button" onClick={() => edit({ mode: "variable" })}><Plus /> Ajouter une variable</button>
        <button className="button primary" onClick={() => edit({ mode: "secret" })}><KeyRound /> Ajouter un secret</button>
      </div>}
    </div>
    <p className="vault-lead">{slug ? <>Les réglages du projet sont prioritaires. <a className="text-link" href="/variables">Voir l’organisation <ArrowUpRight /></a></> :
      "Conservez vos clés côté serveur et partagez vos réglages avec les projets de votre choix."}</p>
    {notice && <p className="vault-notice" role="status"><CheckCircle2 /> {notice}</p>}
    {empty && canCreate ? <Empty create={edit} /> : empty ? <div className="sheet">
      <h2>Aucun projet à configurer</h2><p>Créez une application pour ajouter vos propres variables et secrets.</p>
      <a className="button primary" href="/">Mes applications</a>
    </div> : <>
      <div className="vault-tools">
        <div className="switcher" role="group" aria-label="Type de réglage">
          {["Tout", "Secrets", "Variables"].map(type => <button key={type} onClick={() => setFilter(type)}
            aria-pressed={type === filter}>{type}</button>)}
        </div>
        <label className="search"><Search />
          <input type="search" aria-label="Rechercher un réglage" placeholder="Rechercher…" value={query} onChange={e => search(e.target.value)} />
        </label>
        {!slug && <select aria-label="Filtrer par projet" value={scope} onChange={e => setScope(e.target.value)}>
          <option value="*">Tout afficher</option>
          <option value="@team">Organisation</option>
          {own.map(p => <option key={p.id} value={p.slug}>{p.name} (/{p.slug})</option>)}
        </select>}
      </div>
      <div className="vault-list">
        {found.map((entry, index) => <ResourceRow key={JSON.stringify([entry.type, entry.item.app, nameOf(entry.item),
          entry.type === "inline" ? [entry.item.service, index] : "id" in entry.item ? entry.item.id : undefined])} entry={entry} data={data} saved={saved} edit={edit} slug={slug} />)}
        {!found.length && <div className="vault-none"><p>Aucun réglage ne correspond à ces filtres.</p>
          <button className="text-link" onClick={() => { search(""); setFilter("Tout"); setScope(slug ?? "*"); }}>Effacer les filtres</button>
        </div>}
      </div>
    </>}
    {slug && <a className="button api-jump" href="#api">Connexions et API de l’app <ArrowRight /></a>}
    {dialog?.mode === "secret" && <SecretEditor saved={saved} close={close} slug={dialog.secret ? dialog.secret.app : target}
      fixed={!!slug} initial={dialog.secret} projects={own} admin={admin} />}
    {dialog?.mode === "variable" && <VariableEditor saved={saved} close={close} slug={target} fixed={!!slug}
      variable={dialog.variable} projects={projects} owned={owned} admin={admin} />}
    {dialog?.mode === "use" && <Suspense fallback={<p role="status">Ouverture…</p>}>
      <UseSecret secret={dialog.secret} slug={dialog.secret.app} close={close} saved={saved} projects={projects} />
    </Suspense>}
  </>;
}
