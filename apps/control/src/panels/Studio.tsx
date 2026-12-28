import "./panels.css";
import { useState } from "react";
import { ArrowUpRight, Database, Globe, History, ListChecks, RefreshCw, Clock3, Blocks, Terminal, Users } from "lucide-react";
import type { AppDetail, Diagnostic, Problem, RevisionSummary } from "../../../../packages/core/src/index.js";
import type { StudioProps } from "../features.js";
import { Cover } from "../art.js";
import { CopyLine, Loading } from "../ui.js";
import { call, useLoad } from "./api.js";
import { Confirm, date } from "./shared.js";
import { useOptions, useOrganization } from "../organizations.js";
import { Guests } from "./Guests.js";
import { Audience } from "./Audience.js";
import { Domains } from "./Domains.js";
import { Lifecycle, Takeover, Unavailable } from "./Lifecycle.js";
import { DraftButton } from "./Draft.js";
import { Jobs } from "./Jobs.js";
import { Services } from "./Services.js";
import { Data } from "./Data.js";

const roles = { owner: "Propriétaire", editor: "Éditeur", viewer: "Lecteur" };
const services = {
  ready: "Connecté",
  disabled: "Désactivé",
  disconnected: "À connecter",
  error: "Indisponible",
};
const pages = [
  ["Versions", History],
  ["Données", Database],
  ["Services", Blocks],
  ["Tâches", Clock3],
  ["Code", Terminal],
  ["Accès", Users],
  ["Journal", ListChecks],
  ["Domaines", Globe],
] as const;

export function Studio({ slug, user, isAdmin }: StudioProps) {
  const options = useOptions();
  const organization = useOrganization();
  const { data: app, error, retry } = useLoad((signal) => call("detail", { slug }, {}, signal));
  const [page, setPage] = useState<string>("Versions");
  const [notice, setNotice] = useState("");
  function transferred(text: string) {
    setPage("Versions");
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
        <h1>Accès en lecture</h1>
        {notice && <p role="status">{notice}</p>}
        <p>Vous pouvez ouvrir l’application.</p>
        <a className="button primary" href={live}>
          Ouvrir
        </a>
      </section>
    );
  const owner = app.role === "owner";
  function refresh(text: string) {
    setNotice(text);
    retry();
  }
  return (
    <section className="panel workbench">
      <div className="row heading">
        <div className="app-identity">
          <div className="print">
            <Cover slug={slug} />
          </div>
          <div>
            <small>Studio · {roles[app.role]}</small>
            <h1>{app.name}</h1>
          </div>
        </div>
        <div className="actions">
          <button className="icon-button" aria-label="Actualiser" onClick={() => refresh("")}>
            <RefreshCw />
          </button>
          <DraftButton app={app} drafted={transferred} />
          <a className="button primary" href={live}>
            {app.version ? "Ouvrir la v" + app.version : "Ouvrir le brouillon"} <ArrowUpRight />
          </a>
        </div>
      </div>
      <nav className="sections" aria-label="Studio">
        {pages.map(([label, Icon]) =>
          (label === "Domaines" && (!owner || !options?.domains)) ||
          (!owner && (label === "Accès" || label === "Journal")) ? null : (
            <button
              key={label}
              className={label === "Domaines" ? "domains-tab" : undefined}
              aria-pressed={label === page}
              onClick={() => {
                setPage(label);
                setNotice("");
              }}
            >
              <Icon />
              {label}
            </button>
          ),
        )}
      </nav>
      {notice && <p role="status">{notice}</p>}
      {app.ownerDisabled && <Lifecycle app={app} transferred={transferred} />}
      {page === "Versions" && <Versions app={app} refresh={refresh} />}
      {page === "Données" && <Data app={app} />}
      {page === "Services" && <Services app={app} drafted={transferred} />}
      {page === "Tâches" && <Jobs app={app} drafted={transferred} />}
      {page === "Code" && <Code app={app} />}
      {owner && page === "Accès" && (
        <>
          <h2>Connexion avec Milk</h2>
          <p>Une seule connexion suffit pour toutes vos applications. Le SDK fournit automatiquement
            l’identité du membre connecté via <code>await milk.auth.getUser()</code>, sans second mot de passe.</p>
          {app.version > 0 ? organization && <Audience slug={slug} /> : <p>Seuls les éditeurs peuvent vous aider à préparer la première publication. Les lecteurs pourront ensuite accéder à la version en ligne.</p>}
          {app.version > 0 && <Guests slug={slug} configure={() => setPage("Services")} />}
          <Access app={app} refresh={refresh} />
          <Lifecycle app={app} owner={user.id} transferred={transferred} />
        </>
      )}
      {owner && page === "Domaines" && options?.domains && <Domains slug={slug} />}
      {owner && page === "Journal" && <Audit app={app} />}
    </section>
  );
}

type ChangesProps = { app: AppDetail; refresh: (text: string) => void };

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
      <p>Milk les a relevées dans les navigateurs de votre équipe. Copiez-les à votre agent pour qu’il les corrige.</p>
      <CopyLine label="les erreurs" value={lines.join("\n")} />
    </details>
  );
}

function Checks({ items }: { items?: Diagnostic[] }) {
  if (!items) return null;
  if (!items.length) return <p className="checks-passed">Analyse statique réussie</p>;
  const errors = items.filter(d => d.severity === "error").length;
  return (
    <details className="problems build-checks" open={errors > 0}>
      <summary>{errors ? "Publication bloquée" : "À vérifier"} · {items.length} {items.length > 1 ? "points" : "point"}</summary>
      <p>Ces contrôles portent sur les fichiers déployés. Transmettez le rapport à votre agent.</p>
      <CopyLine label="le diagnostic" value={items.map(d => d.file + ":" + d.line + " [" + d.code + "] " + d.message).join("\n")} />
    </details>
  );
}

function Versions({ app, refresh }: ChangesProps) {
  const report = useLoad((signal) => call("checks", { slug: app.slug }, {}, signal));
  const diagnostics = (id: string) => report.data?.checks.find(c => c.revisionId === id)?.diagnostics;
  // Optional: the page stays complete if this list cannot load.
  const { data } = useLoad((signal) => call("problems", { slug: app.slug }, {}, signal));
  const problems = data?.problems;
  const previews = app.revisions.filter((r) => r.preview);
  const history = app.revisions.filter((r) => !r.preview);
  const preview = (revision: RevisionSummary) =>
    "/apps/" + encodeURIComponent(app.slug) + "/preview/" + encodeURIComponent(revision.id);
  function activate(revision: RevisionSummary) {
    if (app.role !== "owner" || (app.version && revision.id === app.revisionId)) return null;
    if (revision.preview && diagnostics(revision.id)?.some(d => d.severity === "error")) return null;
    const operation = revision.preview ? "promote" : "rollback";
    return (
      <Confirm
        label={revision.preview ? "Publier" : "Restaurer"}
        title={revision.preview ? "Publier cette révision ?" : "Restaurer cette révision ?"}
        action={async () => {
          const result = await call(operation, { revisionId: revision.id }, { version: app.version });
          refresh("Version " + result.version + " en ligne.");
        }}
      >
        {app.version === 0 ? <p>Cette première version restera privée. Les données de test du brouillon seront laissées de côté.</p> : <p>
          La révision <code>{revision.id}</code> remplacera la v{app.version} pour tous les membres. Les
          données en ligne et les membres actuels seront conservés.
        </p>}
        {revision.preview ? (
          <Diff revision={revision} />
        ) : (
          <p>Les droits des connecteurs reviendront à ceux de cette révision.</p>
        )}
      </Confirm>
    );
  }
  return (
    <div className="studio-grid">
      <div>
        <h2>
          Aperçus <span className="count">{previews.length}</span>
        </h2>
        <p>
          Base isolée. Connecteurs désactivés ou alimentés par des données fictives.{" "}
          {app.role === "editor" && "Publication et restauration réservées au propriétaire."}
        </p>
        {!previews.length && (
          <div className="sheet">Aucun aperçu en attente. Retrouvez les commandes dans Code.</div>
        )}
        {previews.map((r) => {
          const stale = r.baseVersion !== app.version;
          return (
            <article className="sheet" key={r.id}>
              <div className="row flow">
                <span className="tag pending">
                  {stale ? "Obsolète" : !r.baseVersion ? "Brouillon" : "En attente"}{r.baseVersion > 0 && " · base v" + r.baseVersion}
                </span>
                <small>{date(r.createdAt)}</small>
              </div>
              <h3>
                {r.authorName} · <code title={r.id}>{r.id.slice(0, 8)}</code>
              </h3>
              <small>Modifications des données et des accès</small>
              <Diff revision={r} />
              <Checks items={diagnostics(r.id)} />
              <Problems revisionId={r.id} all={problems} />
              {stale && (
                <p>Repartez de la v{app.version} dans un nouveau dossier et reportez vos modifications.</p>
              )}
              {!stale && (
                <div className="actions">
                  <a className="button" href={preview(r)}>
                    Voir l’aperçu <ArrowUpRight />
                  </a>
                  {activate(r)}
                </div>
              )}
            </article>
          );
        })}
        {history.length > 0 && <h2 className="subhead">Historique des publications</h2>}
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
      <aside className="sheet">
        {app.version ? <span className="tag live">En ligne · v{app.version}</span> : <span className="tag pending">Aucune publication</span>}
        <h3>{app.name}</h3>
        <small>
          {app.ownerName} · {date(app.updatedAt)}
        </small>
        {app.description && <p>{app.description}</p>}
        {app.version > 0 && <><Checks items={diagnostics(app.revisionId)} /><Problems revisionId={app.revisionId} all={problems} /></>}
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
        <a className="text-link" href="/connections">
          Mes connexions
        </a>
      </aside>
    </div>
  );
}

function Access({ app, refresh }: ChangesProps) {
  const { data, error, retry } = useLoad((signal) => call("members", {}, {}, signal));
  const [target, setTarget] = useState("");
  const [role, setRole] = useState<"editor" | "viewer">(app.version ? "viewer" : "editor");
  if (!data) return <Loading error={error} retry={retry} />;
  const active = data.members.filter(
    (m) => !m.disabled && !app.members.some((a) => a.id === m.id && a.role === "owner"),
  );
  const selected = active.find((m) => m.id === target);
  return (
    <>
      <h2 className="subhead">Partager avec l’équipe</h2>
      <p>
        Un lecteur utilise la version en ligne. Un éditeur peut aussi récupérer le code, consulter ses données
        autorisées et proposer des aperçus.
      </p>
      <div className="row flow sheet">
        <select aria-label="Membre" value={target} onChange={(e) => setTarget(e.target.value)}>
          <option value="">Choisir un membre actif</option>
          {active.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name} · {m.email}
            </option>
          ))}
        </select>
        <select
          aria-label="Rôle"
          value={role}
          onChange={(e) => setRole(e.target.value === "editor" ? "editor" : "viewer")}
        >
          {app.version > 0 && <option value="viewer">Lecteur</option>}
          <option value="editor">Éditeur</option>
        </select>
        {selected && (
          <Confirm
            label="Appliquer"
            title="Confirmer l’accès"
            action={async () => {
              await call("grant", { slug: app.slug, userId: selected.id }, { role });
              refresh("Accès mis à jour.");
            }}
          >
            <p>
              {selected.email} aura le rôle « {roles[role]} » dans {app.name}.
            </p>
          </Confirm>
        )}
      </div>
      <ul className="records">
        {app.members.map((member) => (
          <li key={member.id}>
            <div>
              <strong>{member.name}</strong>
              <small>{member.email}</small>
            </div>
            <span>{roles[member.role]}</span>
            {member.role !== "owner" && (
              <Confirm
                label="Retirer"
                danger
                title="Retirer l’accès ?"
                action={async () => {
                  await call("remove", { slug: app.slug, userId: member.id }, {});
                  refresh("Accès retiré.");
                }}
              >
                <p>
                  Le rôle individuel de {member.email} sera retiré de {app.name}. L’accès par l’organisation reste applicable.
                </p>
              </Confirm>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}

const events: Record<string, string> = {
  deploy: "Première publication",
  preview: "Aperçu proposé",
  promote: "Aperçu publié",
  rollback: "Version restaurée",
  "member.grant": "Accès donné",
  "member.remove": "Accès retiré",
  "audience.update": "Accès de l’organisation modifié",
  "email.put": "Expéditeur Resend modifié",
  "email.delete": "Resend déconnecté",
  "storage.put": "Stockage configuré",
  "storage.delete": "Stockage déconnecté",
  "job.toggle": "Planification modifiée",
  "job.run": "Exécution manuelle",
  "service.toggle.patch": "Activation d’un service modifiée",
  "guest.add": "Adresse invitée autorisée",
  "guest.remove": "Accès invité révoqué",
  "owner.transfer": "Propriété transférée",
};

function Audit({ app }: { app: AppDetail }) {
  const { data, error, retry } = useLoad((signal) => call("audit", { slug: app.slug }, {}, signal));
  if (!data) return <Loading error={error} retry={retry} />;
  return (
    <>
      <h2>Journal d’activité</h2>
      {!data.events.length && <p>Aucun événement.</p>}
      <ul className="records">
        {data.events.map((event) => (
          <li key={event.id}>
            <div>
              <strong>{events[event.action] ?? event.action}</strong>
              <small>
                {app.members.find((m) => m.id === event.actorId)?.name ?? event.actorId ?? "Système"} ·{" "}
                {date(event.createdAt)}
              </small>
              <code>{JSON.stringify(event.details)}</code>
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}

function Code({ app }: { app: AppDetail }) {
  const dir = app.slug + "-v" + app.version;
  const crispy = app.connections.find(
    (entry) => entry.connector === "crispy@1" && entry.allow.includes("crispy_find_tenders"),
  );
  return (
    <div className="studio-grid">
      <div className="guide">
        <h2>{app.version ? "Reprendre la v" + app.version : "Reprendre le brouillon"}</h2>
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
          value={`milk checkout ${location.origin}/apps/${app.slug} --into ${dir}\ncd ${dir}`}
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
