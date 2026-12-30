import { useState } from "react";
import { ArrowLeft, ArrowRight, ArrowUpRight, Code2, FilePlus2, KeyRound, Plus, Search } from "lucide-react";
import type { AppConfig, Connector, RevisionReview } from "../../../../packages/core/src/index.js";
import { CopyLine, Dialog, Failure, Loading } from "../ui.js";
import { call, FailureResponse, useLoad } from "./api.js";
import { makeDraft, Source, workingId, type DraftProps } from "./Draft.js";
import { Install } from "./Install.js";
import { IntegrationCard, Snippet } from "./IntegrationAccess.js";
import { ApprovalLink } from "./Release.js";
import { Mark } from "./IntegrationEditor.js";
import { localDemo } from "./local.js";
import { useMutation } from "./shared.js";
import "./integrations.css";

type Action = AppConfig["actions"][number];
type Review = RevisionReview["actions"][number];
type Directory = Pick<AppConfig, "actions" | "declared"> & { reviewed: Review[] };
const sources = { all: "Toutes", team: "Organisation", app: "Cette app" };
const normalize = (text: string) => text.trim().toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");

function ActionName({ action, id }: { action: Action; id?: string }) {
  return <div className="api-brand" id={id}>
    <Mark kind={action.provider} />
    <div><strong>{action.title}</strong>
      <small>{action.label} · {sources[action.source]} · <code>{action.name}</code></small>
    </div>
  </div>;
}

function status(action: Action, live: boolean, review?: Review) {
  if (review?.status === "simulated") return { text: "Simulation locale", tone: "" };
  if (!action.enabled || review?.status === "paused") return { text: "En pause", tone: "", paused: true };
  if (review?.status === "changed") return { text: "Action modifiée", tone: "pending" };
  if (review ? review.status === "denied" : !action.authorized) return { text: "À faire autoriser", tone: "pending" };
  if (!review) return { text: "Déjà autorisée", tone: "live" };
  return live ? { text: "En service", tone: "live" } : { text: "À publier", tone: "pending" };
}

function AddAction({ action, close, ...draft }: DraftProps & { action: Action; close(): void }) {
  const { busy, run, error } = useMutation();
  return <Dialog title="Ajouter au brouillon" close={close} busy={busy}>
    <form className="api-reuse" onSubmit={event => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      void run(async () => {
        await makeDraft(draft, form, { api: action.name });
        close();
      });
    }}>
      <ActionName action={action} />
      <Source app={draft.app} />
      <p>Milk déclarera cette action dans un nouveau brouillon de <strong>{draft.app.name}</strong>.
        La version en ligne et les droits resteront inchangés.</p>
      {!action.authorized && <small className="api-warning">Un administrateur de l’organisation devra autoriser cette action avant la publication.</small>}
      {action.execution === "scheduled" && <small>Cette action est réservée aux tâches. Vous pourrez planifier un relevé dans ce brouillon.</small>}
      {(action.method === "POST" || action.method === "SLACK") &&
        <small className="api-warning">Cette action peut envoyer des données. Créer le brouillon ne déclenche aucun envoi.</small>}
      <Failure error={error} />
      <button className="button primary" disabled={busy}><FilePlus2 /> {busy ? "Création…" : "Créer le brouillon"}</button>
    </form>
  </Dialog>;
}

function ActionRow({ action, review, live, admin, choose }: {
  action: Action; review?: Review; live: boolean; admin: boolean; choose(): void;
}) {
  const changed = review?.status === "changed";
  const approval = action.source === "team" && review?.status === "denied";
  const { text, tone, paused } = status(action, live, review);
  const id = "api-action-" + action.name;
  return <article className="api-line" aria-label={action.title + " · " + action.name}>
    <div className="row flow">
      <ActionName action={action} id={id} />
      <div className="actions">
        <span className={"tag " + tone}>{text}</span>
        {!paused && (!review || changed) && <button className="button" aria-describedby={id} onClick={choose}>
          <FilePlus2 /> {changed ? "Créer un nouveau brouillon" : "Ajouter au brouillon"}
        </button>}
      </div>
    </div>
    {paused ? <small>{action.source === "team"
      ? "Un administrateur peut réactiver cette connexion pour l’organisation."
      : "Le propriétaire peut réactiver cette connexion pour l’app."}</small>
      : changed ? <small>Les paramètres de l’action ont changé. Vérifiez-les avant de créer un nouveau brouillon.</small>
      : approval && <>
        <small>{admin ? "Vérifiez les droits demandés pour cette révision." : "Transmettez la demande à un administrateur de l’organisation."}</small>
        <ApprovalLink url={review.approvalUrl} admin={admin} />
      </>}
    {action.execution === "scheduled" ? <small>
      Tâches uniquement{!paused && <> · <a className="text-link" href="#taches">Planifier un relevé</a></>}
    </small> : <details>
      <summary><Code2 /> Code SDK et données de test</summary>
      <Snippet action={action} />
      <small>Pour simuler la réponse, complétez <code>milk/fixtures.json</code>.</small>
      <CopyLine label={"l’exemple de test de " + action.name}
        value={JSON.stringify({ $api: { [action.name]: action.method === "SLACK" ? { sent: true, simulated: true } : {} } }, null, 2)} />
    </details>}
  </article>;
}

function Actions({ config, admin, ...draft }: DraftProps & { config: Directory; admin: boolean }) {
  const [filter, search] = useState("");
  const [source, select] = useState<keyof typeof sources>("all");
  const [chosen, choose] = useState<Action>();
  const { actions, declared, reviewed } = config;
  const mixed = actions.some(a => a.source === "team") && actions.some(a => a.source === "app");
  const searchable = actions.length > 6 || !!filter;
  const requested = new Map(reviewed.map(r => [r.name, r]));
  const missing = reviewed.filter(r => !actions.some(a => a.name === r.name));
  const query = normalize(filter);
  const matches = actions.filter(a => (!mixed || source === "all" || source === a.source) &&
    normalize([a.title, a.name, a.label, a.method].join(" ")).includes(query));
  const unused = matches.filter(a => !requested.has(a.name));
  const available = unused.filter(a => a.enabled).sort((a, b) => Number(a.source === "app") - Number(b.source === "app"));
  const paused = unused.filter(a => !a.enabled);
  const current = matches.filter(a => requested.has(a.name))
    .sort((a, b) => Number(requested.get(a.name)?.status === "ready") - Number(requested.get(b.name)?.status === "ready"));
  const row = (action: Action) => <ActionRow key={action.name} action={action} review={requested.get(action.name)}
    live={draft.app.version > 0 && declared.includes(action.name)} admin={admin} choose={() => choose(action)} />;
  return <section className="sheet api-actions" aria-label="Actions disponibles">
    <div className="row flow">
      <h3>Réutiliser une action</h3>
      <a className="text-link" href="#services">E-mails et stockage <ArrowRight /></a>
    </div>
    {actions.length > 0 && <p>Ajoutez une action sans saisir de clé ni modifier les droits.</p>}
    {!actions.length && !missing.length && <p>Aucune action disponible. L’organisation peut en partager une avec vous.
      {draft.app.role === "owner" && !localDemo && " Vous pouvez aussi configurer une connexion pour cette app."}</p>}
    {(mixed || searchable) && <div className="api-filters row flow">
      {mixed && <div className="switcher" role="group" aria-label="Origine de l’action">
        {(["all", "team", "app"] as const).map(key => <button key={key} aria-pressed={key === source} onClick={() => select(key)}>
          {sources[key]}
        </button>)}
      </div>}
      {searchable && <label className="search"><Search />
        <input type="search" aria-label="Rechercher une action" value={filter} onChange={event => search(event.target.value)} placeholder="Action ou connexion…" />
      </label>}
    </div>}
    {missing.map(({ name, status }) => <p key={name} className="api-warning">
      <code>{name}</code> · {status === "simulated" ? "Simulation locale" : "Connexion introuvable. Vérifiez l’identifiant avec l’équipe."}
    </p>)}
    {current.length > 0 && <>
      <h4>{draft.app.review?.state === "draft" ? "Dans ce brouillon" : "Dans la version en ligne"}</h4>
      {current.map(row)}
    </>}
    {available.length > 0 && <>
      <h4>À ajouter au brouillon</h4>
      {available.map(row)}
    </>}
    {paused.length > 0 && <>
      <h4>Connexions en pause</h4>
      {paused.map(row)}
    </>}
    {!!actions.length && !matches.length && <p role="status">Aucune action trouvée.{" "}
      <button className="text-link" onClick={() => { search(""); select("all"); }}>Effacer les filtres</button>
    </p>}
    {!localDemo && <a className="text-link api-directory-link" href="/connections#api" target="_blank" rel="noreferrer">
      Connexions de l’organisation <ArrowUpRight /><span className="sr">Nouvel onglet</span>
    </a>}
    {chosen && <AddAction {...draft} action={chosen} close={() => choose(undefined)} />}
  </section>;
}

export function ProjectConnections({ admin, ...draft }: DraftProps & { admin: boolean }) {
  const { app } = draft;
  const { slug } = app;
  const owner = app.role === "owner";
  const [open, create] = useState(false);
  const [notice, setNotice] = useState("");
  const { data: config, error, retry } = useLoad(async signal => {
    const { actions, declared, integrations } = await call("appConfig", { slug }, {}, signal);
    // AppConfig.requested combines every open draft. Only the working revision can supply its approval links.
    const revisionId = workingId(app);
    const review = (app.review?.actions.length ?? declared.length)
      ? await call("review", { slug, revisionId }, {}, signal) : undefined;
    if (review && (review.revisionId !== revisionId || review.version !== app.version ||
        review.state !== (app.review?.state ?? "live"))) throw new FailureResponse(409);
    const reviewed = review?.actions ?? [];
    return {
      actions: actions.filter(a => !reviewed.some(r => r.name === a.name && r.status === "missing")),
      declared, integrations, reviewed,
    };
  }, { keep: true });
  const saved = (message: string) => {
    create(false);
    setNotice(message);
    retry();
  };
  if (!config) return <Loading error={error} retry={retry} />;
  return <div className="api-project">
    <div className="row flow">
      <h2>Connexions de l’application</h2>
      <a className="text-link api-back" href={"/studio/" + encodeURIComponent(slug) + "?revision=" + encodeURIComponent(workingId(app))}>
        <ArrowLeft /> {app.review?.state === "draft" ? "Revenir au brouillon" : "Voir les versions"}
      </a>
    </div>
    {notice && <p role="status">{notice}</p>}
    {localDemo && <small>En local, les API sont simulées à partir de <code>milk/fixtures.json</code>.</small>}
    <Actions {...draft} admin={admin} config={config} />
    {owner && !localDemo && <ProjectServices config={config} slug={slug} saved={saved} create={() => create(true)} />}
    <a className="button api-jump" href="#variables"><KeyRound /> Variables et secrets</a>
    {open && <Install saved={saved} close={() => create(false)} slug={slug} projects={[{ slug, name: app.name }]} admin={false} connectors={[]} />}
  </div>;
}

function ProjectServices({ config, slug, saved, create }: {
  config: Pick<AppConfig, "integrations">; slug: string; saved(message: string): void; create(): void;
}) {
  const { data: connectors = [] } = useLoad<Connector[]>(async signal => config.integrations?.some(i => i.definition.kind === "mcp")
    ? (await call("catalog", {}, {}, signal)).connectors : []);
  return <section className="sheet api-private">
    <div className="row flow">
      <h3>Connexions de cette app</h3>
      <button className="button" onClick={create}><Plus /> Ajouter une connexion</button>
    </div>
    {!config.integrations?.length && <small>Pour un service réservé à cette app, ajoutez une connexion ici. Vous pourrez choisir un secret déjà enregistré.</small>}
    {config.integrations?.map(service => <IntegrationCard key={service.id} service={service} slug={slug} connectors={connectors} saved={saved} />)}
  </section>;
}
