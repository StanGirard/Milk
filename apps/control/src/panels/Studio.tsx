import "./panels.css";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { ArrowUpRight, ChevronDown, ChevronLeft, ChevronRight, Database, Globe, History, ListChecks, CircleCheck, FilePenLine, ShieldAlert, RefreshCw, Clock3, Blocks, Terminal, KeyRound, LockKeyhole, Users, Plug, PencilRuler, ArrowLeftRight } from "lucide-react";
import type { AppDetail, Diagnostic, Problem, RevisionSummary } from "../../../../packages/core/src/index.js";
import type { StudioProps } from "../features.js";
import { Poster } from "../art.js";
import { Canvas, reviewPath } from "../live-preview.js";
import { CopyLine, Loading } from "../ui.js";
import { call, useLoad } from "./api.js";
import { Confirm, date } from "./shared.js";
import { useOptions, useOrganization } from "../organizations.js";
import { Access } from "./Access.js";
import { Lifecycle, Takeover, Unavailable } from "./Lifecycle.js";
import { DraftButton, workingId, type WorkingApp } from "./Draft.js";
import { loadReview, Release, Repair, ReviewSummary } from "./Release.js";
import { AgentCopy } from "./AgentCopy.js";
import "./versions.css";

const Domains = lazy(() => import("./Domains.js").then(m => ({ default: m.Domains })));
const Services = lazy(() => import("./Services.js").then(m => ({ default: m.Services })));
const ProjectResources = lazy(() => import("./Resources.js").then(m => ({ default: m.ProjectResources })));
const ProjectConnections = lazy(() => import("./ProjectConnections.js").then(m => ({ default: m.ProjectConnections })));
const Jobs = lazy(() => import("./Jobs.js").then(m => ({ default: m.Jobs })));
const Data = lazy(() => import("./Data.js").then(m => ({ default: m.Data })));
const Editor = lazy(() => import("./editor/Editor.js").then(m => ({ default: m.Editor })));
const Exchanges = lazy(() => import("./exchanges/Exchanges.js").then(m => ({ default: m.Exchanges })));

const roles = { owner: "Propriétaire", editor: "Éditeur", viewer: "Utilisateur" };
const services = {
  ready: "Connecté",
  disabled: "Désactivé",
  disconnected: "À connecter",
  error: "Indisponible",
};
const groups = ["Application", "Ressources de l’app", "Avancé"] as const;
const pages = [
  ["Versions", History, "versions", "Application"],
  ["Accès", Users, "acces", "Application"],
  ["Tâches", Clock3, "taches", "Application"],
  ["Données", Database, "donnees", "Ressources de l’app"],
  ["Connexions", Plug, "api", "Ressources de l’app"],
  ["Variables et secrets", KeyRound, "variables", "Ressources de l’app"],
  ["Services", Blocks, "services", "Ressources de l’app"],
  ["Domaines", Globe, "domaines", "Avancé"],
  ["Échanges", ArrowLeftRight, "echanges", "Avancé"],
  ["Journal", ListChecks, "journal", "Avancé"],
  ["Code", Terminal, "code", "Avancé"],
  ["Éditeur", PencilRuler, "editeur", "Avancé"],
] as const;
type Page = (typeof pages)[number][0];
const pageFromHash = () => location.hash ? pages.find(([, , key]) => key === location.hash.slice(1))?.[0] : "Versions";

function Sections({ allowed, page, pending, select }: {
  allowed: (typeof pages)[number][]; page: Page; pending: number; select: (label: Page) => void;
}) {
  const active = allowed.find(([label]) => label === page)?.[3];
  const [expanded, setExpanded] = useState(active === "Avancé");
  useEffect(() => { if (active === "Avancé") setExpanded(true); }, [active, page]);
  return <nav className="sections" aria-label="Studio">
    {groups.map(group => {
      const advanced = group === "Avancé";
      return <div key={group} className="section-group">
        {advanced
          ? <button className="advanced-toggle" aria-expanded={expanded} aria-controls="studio-advanced"
              onClick={() => setExpanded(!expanded)}>Avancé <ChevronDown /></button>
          : <div className="group-label">{group}</div>}
        <div className="group-links" hidden={advanced && !expanded} id={advanced ? "studio-advanced" : undefined}>
          {allowed.filter(item => item[3] === group).map(([label, Icon]) =>
            <button key={label} aria-pressed={label === page} onClick={() => select(label)}>
              <Icon />{label}
              {label === "Versions" && pending > 0 && <span aria-hidden="true">{pending}</span>}
            </button>
          )}
        </div>
      </div>;
    })}
  </nav>;
}

function setRevision(id?: string) {
  const next = new URL(location.href);
  if (id) next.searchParams.set("revision", id);
  else next.searchParams.delete("revision");
  history.replaceState(history.state, "", next);
}

async function workspace(slug: string, signal: AbortSignal): Promise<WorkingApp & { unavailable?: boolean }> {
  const detail = await call("detail", { slug }, {}, signal);
  if (detail.role === "viewer") return detail;
  const ids = new URL(location.href).searchParams.getAll("revision");
  const drafts = detail.revisions.filter(r => r.preview && r.baseVersion === detail.version);
  // Before v1 the app pointer follows the latest upload. It is not a selection.
  const requested = ids[0] ?? (!detail.version && drafts.length === 1 ? drafts[0].id : undefined);
  if (requested === undefined) return detail;
  const live = detail.version > 0 && requested === detail.revisionId;
  if (ids.length > 1 || (!live && !drafts.some(r => r.id === requested))) return { ...detail, unavailable: true };
  const review = await loadReview(slug, requested, signal);
  if (!review || review.revisionId !== requested || review.version !== detail.version ||
      (live ? review.state !== "live" : review.state !== "draft" || review.baseVersion !== detail.version)) {
    return { ...detail, unavailable: true };
  }
  return { ...detail, review };
}

export function Studio({ slug, user, isAdmin }: StudioProps) {
  const options = useOptions();
  const organization = useOrganization();
  const search = useRef(location.search);
  const { data: app, error, retry } = useLoad(signal => {
    search.current = location.search;
    return workspace(slug, signal);
  });
  const [selected, select] = useState<Page>(() => pageFromHash() ?? "Versions");
  const [sharedWith, setSharedWith] = useState<{ slug: string; userId: string }>();
  const [notice, setNotice] = useState("");
  useEffect(() => {
    function followSection() {
      const section = pageFromHash();
      if (!section) return;
      select(section);
      setNotice("");
    }
    function restore() {
      // The browser can restore a different revision of the same app while
      // keeping the Studio mounted, even if the section did not change.
      if (search.current !== location.search) {
        setNotice("");
        retry();
        followSection();
      }
    }
    window.addEventListener("hashchange", followSection);
    window.addEventListener("popstate", restore);
    return () => {
      window.removeEventListener("hashchange", followSection);
      window.removeEventListener("popstate", restore);
    };
  }, []);
  function setPage(next: Page) {
    const hash = pages.find(([label]) => label === next)?.[2];
    history.replaceState(history.state, "", location.pathname + location.search + (next === "Versions" ? "" : "#" + hash));
    select(next);
  }
  function transferred(text: string, revisionId?: string) {
    setRevision(revisionId);
    setPage("Versions");
    refresh(text);
  }
  function continueEditing(text: string, revisionId?: string) {
    setRevision(revisionId);
    refresh(text);
  }
  if (!app) {
    return isAdmin && error
      ? <Unavailable slug={slug} error={error} notice={notice} retry={retry} transferred={transferred} />
      : <Loading error={error} retry={retry} />;
  }
  const live = "/apps/" + encodeURIComponent(slug) + (app.version ? "" : "/preview/" + encodeURIComponent(app.revisionId));
  if (app.role === "viewer" && app.ownerDisabled) {
    return <Takeover app={app} live={live} transferred={transferred} />;
  }
  if (app.role === "viewer" || app.slug !== slug)
    return (
      <section className="panel notice">
        <h1>Accès à l’application</h1>
        {notice && <p role="status">{notice}</p>}
        <p>Vous pouvez utiliser la version en ligne et les actions prévues par son créateur. Seuls les éditeurs et le propriétaire accèdent au Studio.</p>
        <a className="button primary" href={live}>
          Ouvrir
        </a>
      </section>
    );
  if (app.unavailable) return <section className="panel notice">
    <h1>Cette révision n’est plus disponible</h1>
    <p>Le brouillon a été écarté ou la version en ligne a changé. Examinez à nouveau les versions avant de publier.</p>
    {!!app.version && <p><a className="text-link" href={live}>Ouvrir la version en ligne · v{app.version}</a></p>}
    <button className="button primary" onClick={() => transferred("")}>Voir les versions</button>
  </section>;
  const owner = app.role === "owner";
  const allowed = pages.filter(([label]) => {
    if (label === "Domaines") return owner && options?.domains;
    return owner || (label !== "Accès" && label !== "Journal");
  });
  const page = allowed.some(([label]) => label === selected) ? selected : "Versions";
  const drafts = app.revisions.filter(r => r.preview && r.baseVersion === app.version);
  const pending = drafts.length;
  const preview = app.review?.state === "draft";
  const working: WorkingApp = preview ? { ...app,
    database: app.review?.schema ? "ready" : "disabled", tables: Object.keys(app.review?.schema?.tables ?? {}),
  } : app;
  const destination = preview ? "/apps/" + encodeURIComponent(slug) + "/preview/" + encodeURIComponent(workingId(app)) : live;
  function choose(revisionId: string) {
    setRevision(revisionId);
    refresh("");
  }
  function refresh(text: string) {
    setNotice(text);
    retry();
  }
  if (!app.version && !preview) return <section className="panel workbench draft-picker">
    <h1>{app.name}</h1>
    {notice && <p role="status">{notice}</p>}
    <div className="section-body">
      <Versions app={app} refresh={transferred} choose={choose} admin={isAdmin} userId={user.id} />
      {(owner || app.ownerDisabled) && <Lifecycle app={app} owner={owner ? user.id : undefined} transferred={transferred} />}
    </div>
  </section>;
  return (
    <section className="panel workbench studio-panel">
      <div className="row heading">
        <div className="app-identity">
          <div className="print">
            <Poster key={app.revisionId} app={app} />
          </div>
          <div>
            <small>Studio · {roles[app.role]}</small>
            <h1>{app.name}</h1>
          </div>
        </div>
        <div className="actions">
          {owner && organization && <button className="button visibility-link" onClick={() => setPage("Accès")}>
            {app.passwordProtected ? <><KeyRound /> Protégé</> : app.public ? <><Globe /> Public</> : <><LockKeyhole /> Privé</>}
          </button>}
          <button className="icon-button" aria-label="Actualiser" onClick={() => refresh("")}>
            <RefreshCw />
          </button>
          <DraftButton app={app} drafted={transferred} />
          <a className="button primary" href={destination}>
            {app.version && !preview ? "Ouvrir la v" + app.version : "Ouvrir le brouillon"} <ArrowUpRight />
          </a>
        </div>
      </div>
      <div className="bench-layout">
        <Sections allowed={allowed} page={page} pending={pending} select={label => {
          setPage(label);
          setNotice("");
        }} />
        <div className="section-body">
          <div className="work-context">
            <select className="studio-section" aria-label="Section du Studio" value={page} onChange={event => {
              const selected = allowed.find(([label]) => label === event.target.value);
              if (selected) setPage(selected[0]);
              setNotice("");
            }}>
              {groups.map(group => <optgroup key={group} label={group}>
                {allowed.filter(item => item[3] === group).map(([label]) => <option key={label} value={label}>{label}</option>)}
              </optgroup>)}
            </select>
            {pending > 0 && <select className="revision-switch" data-draft={preview} aria-label="Révision de travail"
              value={workingId(app)} onChange={event => choose(event.target.value)}>
              {app.version > 0 && <option value={app.revisionId}>En ligne · v{app.version}</option>}
              {drafts.map(r => <option key={r.id} value={r.id}>Brouillon · {r.id.slice(0, 8)} · {r.authorName}</option>)}
            </select>}
          </div>
          {notice && <p role="status"><CircleCheck />{notice}</p>}
          <Suspense fallback={<div className="loading" role="status">Chargement…</div>}>
            {app.ownerDisabled && <Lifecycle app={app} transferred={transferred} />}
            {page === "Versions" && <Versions app={app} refresh={transferred} choose={choose} admin={isAdmin} userId={user.id} />}
            {page === "Éditeur" && <Editor app={working} drafted={transferred} close={() => setPage("Versions")} />}
            {page === "Données" && <Data app={working} drafted={continueEditing} />}
            {page === "Échanges" && <Exchanges app={working} drafted={continueEditing} />}
            {page === "Services" && <Services app={app} drafted={transferred} variables={() => setPage("Variables et secrets")} />}
            {page === "Variables et secrets" && <ProjectResources slug={slug} owner={owner} />}
            {page === "Connexions" && <ProjectConnections app={app} drafted={transferred} admin={isAdmin} />}
            {page === "Tâches" && <Jobs key={workingId(app)} app={working} drafted={transferred} />}
            {page === "Code" && <Code app={app} />}
            {owner && page === "Accès" && (
              <>
                <Access key={app.slug} app={app} owner={user.id} refresh={refresh}
                  target={sharedWith?.slug === app.slug ? sharedWith.userId : ""}
                  select={userId => {
                    setSharedWith(userId ? { slug: app.slug, userId } : undefined);
                    setNotice("");
                  }} />
                <Lifecycle app={app} owner={user.id} transferred={transferred} />
              </>
            )}
            {owner && page === "Domaines" && options?.domains && <Domains slug={slug} />}
            {owner && page === "Journal" && <Audit app={app} />}
          </Suspense>
        </div>
      </div>
    </section>
  );
}

type ChangesProps = { app: WorkingApp; refresh: (text: string, revisionId?: string) => void };

function Diff({ revision }: { revision: RevisionSummary }) {
  if (!revision.changes.length) return <p>Aucun changement de données ou de droits déclaré.</p>;
  return (
    <ul className="changes">
      {revision.changes.map((change, i) => (
        <li key={i} className={change.startsWith("-") ? "danger" : ""}>
          <code>{change}</code>
        </li>
      ))}
    </ul>
  );
}

// Errors that pages of this revision raised in people's browsers.
function Problems({ revisionId, all }: { revisionId: string; all?: Problem[] }) {
  const found = all?.filter((problem) => problem.revisionId === revisionId) ?? [];
  if (!found.length) return null;
  const lines = found.map(({ message, file, line, count }) =>
    message + (file ? ` (${file}${line ? ":" + line : ""})` : "") + (count > 1 ? ` · ${count} fois` : ""));
  return (
    <details className="problems">
      <summary>{found.length > 1 ? `${found.length} erreurs relevées` : "1 erreur relevée"}</summary>
      <p>Ces messages de navigateurs peuvent contenir des données privées. Relisez-les avant toute copie.</p>
      <CopyLine label="les erreurs" value={lines.join("\n")} />
    </details>
  );
}

function Checks({ items }: { items?: Diagnostic[] }) {
  if (!items) return null;
  if (!items.length) return <p className="checks-passed"><CircleCheck />Analyse statique réussie</p>;
  const errors = items.filter(d => d.severity === "error").length;
  return (
    <details className="problems build-checks" data-blocking={errors > 0} open={errors > 0}>
      <summary><ShieldAlert />{errors ? "Publication bloquée" : "À vérifier"} · {items.length} {items.length > 1 ? "points" : "point"}</summary>
      <p>Ces contrôles portent sur les fichiers déployés. Vérifiez le contenu du rapport avant de le transmettre.</p>
      <CopyLine label="le diagnostic" value={items.map(d => d.file + ":" + d.line + " [" + d.severity + " · " + d.code + "] " + d.message).join("\n")} />
    </details>
  );
}

// A review link is safe to pass on only for this exact app and revision.
// Older servers may return a Studio URL without the revision.
function reviewLink(app: WorkingApp, revision: string) {
  const expected = new URL(reviewPath(app, revision), location.origin);
  const url = app.review && URL.parse(app.review.studioUrl);
  return url && url.origin === expected.origin && !url.username && !url.password && !url.hash &&
    url.pathname === expected.pathname && url.searchParams.size === 1 && url.searchParams.get("revision") === revision
    ? url.href : expected.href;
}

function Versions({ app, refresh, choose, admin, userId }: ChangesProps & {
  choose(id: string): void; admin: boolean; userId: string;
}) {
  const [compare, setCompare] = useState(false);
  const [peek, setPeek] = useState<string>();
  const report = useLoad((signal) => call("checks", { slug: app.slug }, {}, signal));
  const diagnostics = (id: string) => app.review?.revisionId === id ? app.review.diagnostics : report.data?.checks.find(c => c.revisionId === id)?.diagnostics;
  // Optional: the page stays complete if this list cannot load.
  const { data } = useLoad((signal) => call("problems", { slug: app.slug }, {}, signal));
  const problems = data?.problems;
  const previews = app.revisions.filter((r) => r.preview);
  const history = app.revisions.filter((r) => !r.preview);
  const pending = previews.filter(r => r.baseVersion === app.version);
  const stale = previews.filter(r => r.baseVersion !== app.version);
  const live = "/apps/" + encodeURIComponent(app.slug);
  const selecting = pending.length > 1 && app.review?.state !== "draft";
  // Two proposals can have identical metadata and differ only on screen.
  // Browsing previews must never select a revision for publication.
  const index = selecting ? pending.findIndex(r => r.id === peek) : -1;
  const browsing = index >= 0;
  const browser = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!browsing || !browser.current) return;
    browser.current.focus({ preventScroll: true });
    const top = browser.current.getBoundingClientRect().top;
    if (top + 600 > window.innerHeight) browser.current.scrollIntoView({ block: "start" });
  }, [browsing]);
  const proposals = browsing ? [pending[index]] : [...pending].sort((a, b) =>
    Number(b.id === app.review?.revisionId) - Number(a.id === app.review?.revisionId));
  const preview = (revision: RevisionSummary) =>
    live + "/preview/" + encodeURIComponent(revision.id);
  function activate(revision: RevisionSummary) {
    if (app.role !== "owner" || (app.version && revision.id === app.revisionId)) return null;
    if (revision.id === app.review?.revisionId && !app.review.canApprove) return null;
    if (revision.preview && diagnostics(revision.id)?.some(d => d.severity === "error")) return null;
    return <Release app={app} revision={revision} admin={admin} done={refresh} />;
  }
  return (
    <div className="studio-grid versions">
      <div>
        <div className="row flow">
          <h2>{selecting ? "Choisir un brouillon" : "Brouillons"} <span className="count">{pending.length}</span></h2>
          {selecting && <button className="button" aria-expanded={browsing}
            onClick={() => setPeek(browsing ? undefined : pending[0].id)}>
            <ArrowLeftRight />{browsing ? "Revenir à la liste" : "Comparer les aperçus"}
          </button>}
          {app.version > 0 && !pending.length && app.role === "owner" &&
            <a className="button primary" href="#acces"><Users />Partager</a>}
        </div>
        {(pending.length > 0 || app.role === "editor") && <p>{selecting ? "Sélectionnez la proposition à examiner. " : ""}
          {pending.length > 0 && "Les données de chaque aperçu restent isolées. Les e-mails sont simulés. "}
          {app.role === "editor" && "Seul le propriétaire peut publier ou restaurer une version."}</p>}
        {!pending.length && (
          <div className="sheet no-preview">
            <FilePenLine />
            <strong>Aucun aperçu en attente</strong>
            <p>Pour préparer un brouillon, transmettez la version en ligne à votre agent avec votre demande.</p>
          </div>
        )}
        {browsing && <div ref={browser} tabIndex={-1} className="browse-drafts" role="group" aria-label="Parcourir les brouillons">
          <button className="icon-button" aria-label="Brouillon précédent"
            onClick={() => setPeek(pending[(index + pending.length - 1) % pending.length].id)}><ChevronLeft /></button>
          <strong aria-live="polite">Aperçu {index + 1} sur {pending.length}</strong>
          <button className="icon-button" aria-label="Brouillon suivant"
            onClick={() => setPeek(pending[(index + 1) % pending.length].id)}><ChevronRight /></button>
        </div>}
        {proposals.map(r => {
          const focused = app.review?.revisionId === r.id;
          const comparing = focused && compare;
          return (
            <article className="sheet proposal" key={r.id} data-focused={focused} aria-label={"Brouillon " + r.id}>
              <div className="row flow">
                <span className="tag pending">
                  {focused ? "En examen" : "Brouillon"}{r.baseVersion > 0 && " · base v" + r.baseVersion}
                </span>
                <small>{date(r.createdAt)}</small>
              </div>
              <h3>{r.authorName} · <code title={r.id}>{r.id.slice(0, 8)}</code></h3>
              {(focused || browsing) && <div className="draft-comparison">
                {focused && app.version > 0 && <div className="switcher" role="group" aria-label="Version à comparer">
                  <button aria-pressed={comparing} onClick={() => setCompare(true)}>En ligne · v{app.version}</button>
                  <button aria-pressed={!comparing} onClick={() => setCompare(false)}>Brouillon · {r.id.slice(0, 8)}</button>
                </div>}
                <Canvas app={app} userId={userId} preview={comparing ? undefined : r.id} inline />
                <div className="row flow">
                  <small>Lecture seule · {comparing ? "Données en ligne" : "Données de test"}</small>
                  {comparing ? <button className="text-link" onClick={() => setCompare(false)}>Revenir au brouillon</button>
                    : <a className="text-link" href={preview(r)}>Voir l’aperçu <ArrowUpRight /></a>}
                  {browsing && <button className="button primary" onClick={() => choose(r.id)}>Examiner</button>}
                </div>
              </div>}
              {!comparing && <>
                {focused && app.review && <ReviewSummary report={app.review} admin={admin} slug={app.slug} />}
                <Diff revision={r} />
                <Checks items={diagnostics(r.id)} />
                <Problems revisionId={r.id} all={problems} />
                <div className="actions">
                  <AgentCopy slug={app.slug} revision={r.id} version={app.version} draft diagnostics={diagnostics(r.id)}
                    incidents={problems?.filter(problem => problem.revisionId === r.id).length} />
                  {!focused && !browsing && <a className="button" href={preview(r)}>Voir l’aperçu <ArrowUpRight /></a>}
                  {!focused && !browsing && <button className={pending.length > 1 ? "button primary" : "button"} onClick={() => choose(r.id)}>Examiner</button>}
                  {(focused || pending.length === 1) && activate(r)}
                </div>
                {focused && <CopyLine label="le lien d’examen" shown="Lien d’examen · équipe d’édition" value={reviewLink(app, r.id)} />}
              </>}
              <div className="draft-tools">
                <details className="draft-checkout">
                  <summary>Reprendre ce brouillon avec un agent</summary>
                  <p>Cette commande copie les fichiers de ce brouillon dans un nouveau dossier.</p>
                  <CopyLine label="la commande du brouillon" value={"milk checkout " + location.origin + preview(r) +
                    " --if-revision " + r.id + " --into " + app.slug + "-" + r.id.slice(0, 8).replace(/[^a-zA-Z0-9_-]/g, "")} />
                </details>
                {!browsing && !comparing && app.role === "owner" && (!!app.version || pending.length > 1) && <div className="draft-dismiss">
                  <Confirm danger label="Écarter" title="Écarter ce brouillon ?" action={async () => {
                    await call("discard", { slug: app.slug, revisionId: r.id }, { version: app.version });
                    refresh("Brouillon écarté.", focused ? undefined : app.review?.revisionId);
                  }}>
                    <p>L’aperçu <code>{r.id.slice(0, 8)}</code>, ses fichiers et ses données de test ne seront plus accessibles. Les autres versions resteront disponibles.</p>
                  </Confirm>
                </div>}
              </div>
            </article>
          );
        })}
        {stale.length > 0 && <details className="superseded">
          <summary>Obsolète{stale.length > 1 ? "s" : ""} · {stale.length} brouillon{stale.length > 1 ? "s" : ""}</summary>
          <p>La version en ligne a changé. Reprenez la v{app.version} dans un nouveau dossier avant de reporter vos modifications.</p>
          {stale.map(r => <div key={r.id}>
            <small>{r.authorName} · {date(r.createdAt)} · <code>{r.id.slice(0, 8)}</code></small>
            <Diff revision={r} />
          </div>)}
        </details>}
        {history.length > 0 && <div className="row flow">
          <h2 className="subhead">Historique des publications</h2>
          {app.role === "owner" && <a className="text-link" href="#journal">Qui a publié ?</a>}
        </div>}
        <ul className="records">
          {history.map((r) => (
            <li key={r.id}>
              <div>
                <strong>{r.authorName}</strong> · <code>{r.id.slice(0, 8)}</code>
                <small>Création le {date(r.createdAt)}</small>
                <details>
                  <summary>Changements à la création</summary>
                  <code>{r.id}</code>
                  <Diff revision={r} />
                </details>
              </div>
              {r.id === app.revisionId ? (
                <span className="tag live">En ligne · v{app.version}</span>
              ) : (
                activate(r)
              )}
            </li>
          ))}
        </ul>
      </div>
      {(!!app.version || !!app.review) && <aside className="sheet release-summary">
        {app.version ? <span className="tag live">En ligne · v{app.version}</span> : <span className="tag pending">Aucune publication</span>}
        <h3>{app.name}</h3>
        <small>
          {app.ownerName} · {date(app.updatedAt)}
        </small>
        {app.description && <p>{app.description}</p>}
        {app.version > 0 && <>
          {app.review?.state === "draft" && <a className="text-link" href={live}>Ouvrir la version en ligne <ArrowUpRight /></a>}
          {app.review?.state !== "draft" && <AgentCopy slug={app.slug} revision={app.revisionId} version={app.version} draft={false} />}
          <Checks items={diagnostics(app.revisionId)} /><Problems revisionId={app.revisionId} all={problems} />
          <Repair app={app} id={app.revisionId} diagnostics={diagnostics(app.revisionId)} problems={problems} /></>}
        <hr />
        {report.error && <div className="report-error">
          <small>Rapport d’analyse indisponible.</small>
          <button type="button" className="text-link" onClick={report.retry}>Recharger l’analyse</button>
        </div>}
        <div className="summary-item"><Database />{app.database === "ready"
          ? app.tables.length + (app.tables.length === 1 ? " table" : " tables")
          : app.database === "disabled" ? "Base désactivée" : "Base indisponible"}</div>
        {app.role === "owner" && <div className="summary-item"><Users />{app.members.length} accès direct{app.members.length > 1 ? "s" : ""}</div>}
        <hr />
        <strong>Connexions personnelles</strong>
        {!app.connections.length && <p>Aucun connecteur demandé.</p>}
        {app.connections.map((c) => (
          <p key={c.alias}>
            <strong>{c.alias}</strong> · {services[c.status]}
            <small>
              {c.connector} · {c.allow.join(", ")}
            </small>
          </p>
        ))}
        <a className="text-link" href={"/connections?" + new URLSearchParams(app.connections.map(c => ["personal", c.connector])) + "#comptes"}>
          Mes connexions
        </a>
      </aside>}
    </div>
  );
}

const events: Record<string, string> = {
  deploy: "Publication directe",
  preview: "Aperçu proposé",
  "draft.discard": "Brouillon écarté",
  promote: "Aperçu publié",
  rollback: "Version restaurée",
  "member.grant": "Accès donné",
  "member.remove": "Accès retiré",
  "public.update": "Accès public modifié",
  "audience.update": "Accès de l’organisation modifié",
  "email.put": "Expéditeur Resend modifié",
  "email.delete": "Resend déconnecté",
  "storage.put": "Stockage configuré",
  "storage.delete": "Stockage déconnecté",
  "exchange.grant": "Partage avec une application modifié",
  "exchange.access": "Autorisation d’échange modifiée",
  "job.toggle": "Planification modifiée",
  "job.monitor": "Suivi de la source modifié",
  "job.run": "Exécution manuelle",
  "job.test": "Test d’une tâche",
  "service.toggle.patch": "Activation d’un service modifiée",
  "guest.add": "Adresse invitée autorisée",
  "guest.remove": "Accès invité révoqué",
  "owner.transfer": "Propriété transférée",
};

function Audit({ app }: { app: AppDetail }) {
  const [filter, select] = useState("all");
  const { data, error, retry } = useLoad((signal) => call("audit", { slug: app.slug }, {}, signal));
  if (!data) return <Loading error={error} retry={retry} />;
  const matches = data.events.filter(({ action }) => filter === "all" ||
    (filter === "jobs" ? action.startsWith("job.") : ["promote", "rollback", "deploy"].includes(action)));
  return (
    <>
      <div className="row flow">
        <h2>Journal d’activité</h2>
        <select aria-label="Filtrer le journal" value={filter} onChange={event => select(event.target.value)}>
          <option value="all">Toutes les activités</option>
          <option value="releases">Publications</option>
          <option value="jobs">Tâches</option>
        </select>
      </div>
      {!matches.length && <p>Aucun événement.</p>}
      <ul className="records">
        {matches.map((event) => (
          <li key={event.id}>
            <div>
              <strong>{events[event.action] ?? event.action}</strong>
              <small>
                {app.members.find((m) => m.id === event.actorId)?.name ?? event.actorId ?? "Système"} ·{" "}
                {date(event.createdAt)}
              </small>
              {typeof event.details.version === "number" && ["promote", "deploy", "rollback"].includes(event.action) &&
                <small>Version {event.details.version}
                  {event.details.via === "browser" ? " · Session web" : event.details.via === "token" ? " · Jeton CLI ou MCP" : ""}
                </small>}
              {typeof event.details.job === "string" && <code>{event.details.job}</code>}
              <details><summary>Détails de l’événement</summary><code>{JSON.stringify(event.details)}</code></details>
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}

function Code({ app }: { app: WorkingApp }) {
  const draft = app.review?.state === "draft";
  const path = location.origin + "/apps/" + app.slug + (draft ? "/preview/" + workingId(app) : "");
  const dir = app.slug + (draft ? "-" + workingId(app).slice(0, 8) : "-v" + app.version);
  const crispy = app.connections.find(
    (entry) => entry.connector === "crispy@1" && entry.allow.includes("crispy_find_tenders"),
  );
  return (
    <div className="studio-grid">
      <div className="guide">
        <h2>{app.version && !draft ? "Reprendre la v" + app.version : "Reprendre le brouillon"}</h2>
        <p>
          Connectez la CLI avec un{" "}
          <a className="text-link" href="/tokens">
            jeton personnel
          </a>
          , puis récupérez les sources dans un nouveau dossier.
        </p>
        <CopyLine label="la connexion" value={"milk login " + location.origin} />
        <CopyLine
          label="les sources"
          value={`milk checkout ${path} --if-revision ${workingId(app)} --into ${dir}\ncd ${dir}`}
        />
        <p>Générez le client typé et lancez le serveur local.</p>
        <CopyLine label="le développement" value={"milk types\nmilk dev"} />
        <p>Après vos modifications, reconstruisez le dossier frontend du projet et proposez un aperçu.</p>
        <CopyLine label="la commande d’aperçu" value="milk deploy --preview --json" />
        {app.role === "owner" && <details><summary>Publier directement une version</summary><p>La publication est immédiate si les contrôles passent.</p><CopyLine label="la publication" value="milk deploy --publish --json" /></details>}
        <h2 className="subhead">Données fictives · local et aperçu</h2>
        <p>
          Pour simuler les connecteurs, ajoutez <code>milk/fixtures.json</code> aux sources, hors du dossier
          frontend. Ce fichier facultatif contient du JSON UTF-8 (256 Kio maximum), classé par alias puis par
          opération. La version en ligne l’ignore.
        </p>
        {crispy && (
          <CopyLine
            label="les données fictives"
            value={JSON.stringify({ [crispy.alias]: { crispy_find_tenders: { count: 0, tenders: [] } } })}
          />
        )}
        <small>
          Sans réponse de test valide, l’aperçu renvoie PREVIEW_DENIED sans contacter le fournisseur.
        </small>
      </div>
      <aside className="sheet">
        <h2>SDK navigateur</h2>
        <p>
          Chargez le SDK avant le module de l’application. Les exemples typés de chaque table figurent dans
          Données.
        </p>
        <CopyLine label="le script SDK" value={'<script src="/sdk.js"></script>'} />
        <CopyLine
          label="le profil"
          value={'import { milk } from "./milk/client";\nconst user = await milk.auth.getUser();'}
        />
        <p>
          <a href="/registry/" className="text-link">
            Parcourir le registre
          </a>
        </p>
      </aside>
    </div>
  );
}
