import "./shelf.css";
import "./guide.css";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { ArrowUpRight, Command, Eye, FilePenLine, LayoutGrid, List, LockKeyhole, Pin, Plus, Search, Settings, Trash2, X } from "lucide-react";
import { request, useAction, useResource } from "./api.js";
import { warm } from "./features.js";
import { Canvas, ReleasePreview, reviewPath, singleDraft } from "./live-preview.js";
import { Poster } from "./art.js";
import { navigate, useScrollRestoration } from "./navigation.js";
import { useOrganization } from "./organizations.js";
import { demoTemplate } from "./routes.js";
import { Starters } from "./starters.js";
import type { AppSummary } from "../../../packages/core/src/index.js";
import { CopyLine, Dialog, Failure, Loading } from "./ui.js";

const DeleteApp = lazy(() => import("./panels/Lifecycle.js").then(m => ({ default: m.DeleteApp })));

function Guide() {
  return (
    <div className="guide">
      <ol className="steps">
        <li>
          <h3>Installer la CLI et se connecter</h3>
          <p>
            Dans un terminal avec Node.js 22 (dès 22.22) ou 24. La connexion demande un{" "}
            <a className="text-link" href="/tokens">jeton CLI</a>.
          </p>
          <CopyLine
            label="la commande d’installation"
            value={`npm install -g ${location.origin}/downloads/milk-cli.tgz`}
          />
          <CopyLine label="la commande de connexion" value={`milk login ${location.origin}`} />
        </li>
        <li>
          <h3>Créer le projet</h3>
          <p>
            Choisissez un identifiant unique en minuscules. Le projet reçoit un guide de style et le{" "}
            <a className="text-link" href="/registry/">registre public</a> de composants.
          </p>
          <CopyLine
            label="la commande de création"
            value={`milk init mon-app --design --registry ${location.origin}\ncd mon-app`}
          />
        </li>
        <li>
          <h3>Modifier et vérifier le projet</h3>
          <p>Modifiez les fichiers dans <code>web/</code> puis vérifiez le projet avant publication.</p>
          <CopyLine label="la commande de vérification" value="milk deploy --dry-run --json" />
          <details>
            <summary>Tester en local avec Docker Compose (facultatif)</summary>
            <p>
              Lancez <code>milk dev</code> et ouvrez l’URL affichée. Après chaque modification, relancez{" "}
              <code>milk dev</code> pour synchroniser les fichiers, puis actualisez la page.{" "}
              <code>milk stop</code> arrête les services et conserve vos données locales.
            </p>
          </details>
        </li>
        <li>
          <h3>Publier</h3>
          <p>
            Depuis le dossier qui contient <code>milk.yaml</code>. Vous seul y aurez accès au départ.
          </p>
          <CopyLine label="la commande de publication" value="milk deploy --json" />
          <p>Pour tester avant de publier, créez un brouillon avec des données isolées.</p>
          <CopyLine label="la commande pour un brouillon" value="milk deploy --draft --json" />
          <a href="/" className="text-link">
            Actualiser mes applications
          </a>
        </li>
      </ol>
    </div>
  );
}

const publicationDate = new Intl.DateTimeFormat("fr-FR", { dateStyle: "medium" });
const publicationTime = new Intl.DateTimeFormat("fr-FR", { dateStyle: "long", timeStyle: "long" });

function openPath(app: AppSummary, group: Filters["group"]) {
  if (group === "drafts") return reviewPath(app);
  const live = "/apps/" + encodeURIComponent(app.slug);
  if (app.version) return live;
  const draft = singleDraft(app);
  return draft ? live + "/preview/" + encodeURIComponent(draft) : reviewPath(app);
}

function Card({ app, href, toggle, preview, remove, live, userId }: {
  app: AppSummary; href: string; toggle(): void; preview(): void; remove(): void; live?: "live" | "draft"; userId: string;
}) {
  const { pending, error, run } = useAction();
  const [showTime, setShowTime] = useState(false);
  const published = new Date(app.updatedAt);
  const action = app.version ? "Publiée" : "Modifiée";
  const exact = action + " le " + publicationTime.format(published);
  const pin = app.favorite ? "Désépingler" : "Épingler";
  async function update() {
    await request(`/apps/${encodeURIComponent(app.slug)}/favorite`, "PUT", { favorite: !app.favorite });
    toggle();
  }
  return (
    <article className="card" data-draft={!app.version || undefined}>
      <a className="launch" aria-label={app.name} href={href}>
        <span className="print">
          <Poster key={app.revisionId} app={app} />
        </span>
        <h2>{app.name} <ArrowUpRight aria-hidden="true" /></h2>
      </a>
      {live && <Canvas app={app} userId={userId} preview={live === "draft" ? singleDraft(app) : undefined} thumbnail />}
      {app.role !== "viewer" && app.draftCount && (
        <a className="draft-badge" href={reviewPath(app)} title={app.draftCount > 1 ? "Choisir un brouillon" : "Examiner le brouillon"}>
          <FilePenLine />{app.draftCount} brouillon{app.draftCount > 1 ? "s" : ""}
        </a>
      )}
      <div className="byline">
        <div>
          {app.ownerName} <span>· {app.version ? "v" + app.version : "Brouillon"}{app.passwordProtected
            ? <> · <LockKeyhole aria-hidden="true" /> Protégé</> : app.public && " · Public"}</span>
        </div>
        <button type="button" aria-expanded={showTime} onClick={() => setShowTime(!showTime)}>
          <time dateTime={app.updatedAt} title={exact}>
            {showTime ? exact : action + " le " + publicationDate.format(published)}
          </time>
        </button>
      </div>
      <div className="tools">
        <button type="button" className="icon-button peek" aria-haspopup="dialog" aria-label={`Aperçu de ${app.name}`}
          title="Aperçu en direct" onClick={preview}><Eye /></button>
        {app.role !== "viewer" && (
          <a className="icon-button manage" href={`/studio/${app.slug}`} aria-label={`Gérer ${app.name}`} title="Gérer dans le Studio"
            onPointerEnter={() => void warm("/studio/" + app.slug).catch(() => {})}
            onFocus={() => void warm("/studio/" + app.slug).catch(() => {})}>
            <Settings />Gérer
          </a>
        )}
        <button
          className="icon-button"
          title={pin}
          aria-label={`${pin} ${app.name}`}
          aria-pressed={app.favorite}
          disabled={pending}
          onClick={() => run(update, "Impossible de modifier cette épingle. Réessayez.")}
        >
          <Pin fill={app.favorite ? "currentColor" : "none"} />
        </button>
        {app.role === "owner" && (
          <button type="button" className="icon-button delete-app" aria-haspopup="dialog"
            title="Supprimer l’application" aria-label={`Supprimer ${app.name} · ${app.slug}`} onClick={remove}>
            <Trash2 />
          </button>
        )}
      </div>
      <Failure error={error} />
    </article>
  );
}

// Back from an app, this history entry still knows the search it was left with.
interface Filters {
  query: string;
  group: "all" | "favorites" | "drafts";
  list: boolean;
}

function savedFilters(): Filters {
  const { query, group, list } = Object(history.state?.filters);
  return { query: typeof query === "string" ? query : "",
    group: group === "favorites" || group === "drafts" ? group : "all", list: list === true };
}

function Placeholder() {
  return (
    <div className="panel loading">
      <h1 className="heading">Mes applications</h1>
      <p className="sr" role="status">Chargement…</p>
      <div className="shelf" aria-hidden="true">
        {[1, 2, 3, 4, 5, 6].map((key) => <div key={key} className="print blank" />)}
      </div>
    </div>
  );
}

const normalize = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

export function Shelf({ userId }: { userId: string }) {
  const { data, setData, error, retry } = useResource<{ apps: AppSummary[] }>("/apps", { keep: true, refreshMs: 5500 });
  const [peek, setPeek] = useState<string>();
  const [deleting, setDeleting] = useState<AppSummary>();
  const organization = useOrganization();
  const [{ query, group, list }, setFilters] = useState(savedFilters);
  const setQuery = (query: string) => setFilters((filters) => ({ ...filters, query }));
  const setGroup = (group: Filters["group"]) => setFilters(filters => ({ ...filters, group }));
  const setList = (list: boolean) => setFilters(filters => ({ ...filters, list }));
  const [guide, setGuide] = useState(() => !!demoTemplate(location.search));
  const [publishing, setPublishing] = useState(false);
  const search = useRef<HTMLInputElement>(null);

  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (guide || document.querySelector("dialog[open]") || !search.current) return;
      if (event.key.toLowerCase() === "k" && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        search.current.select();
      }
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [guide]);

  useEffect(() => {
    history.replaceState({ ...history.state, filters: { query, group, list } }, "");
  }, [query, group, list]);
  useScrollRestoration(!!data);

  if (error) return <Loading error={error} retry={retry} />;
  if (!data) return <Placeholder />;
  const { apps } = data;
  if (!apps.length)
    return (
      <div className="panel first-app">
        <h1>Votre première application</h1>
        <p className="lead">
          {organization?.isAdmin === false
            ? "Les applications que vos collègues partagent avec vous apparaîtront ici. En attendant, vous pouvez créer la vôtre."
            : "Choisissez un modèle ou ouvrez une page vierge dans le Studio. Chaque application démarre en privé avec la connexion Milk."}
        </p>
        <Starters onBusy={setPublishing}><Guide /></Starters>
      </div>
    );

  const words = normalize(query).split(/\s+/).filter(Boolean);
  const results = apps.filter((app) => {
    if (group === "favorites" && !app.favorite) return false;
    if (group === "drafts" && !app.draftCount && app.version) return false;
    const text = normalize([app.name, app.slug, app.description, app.ownerName].join(" "));
    return words.every((word) => text.includes(word));
  });
  const focused = apps.find(app => app.slug === peek);
  const target = deleting && apps.find(app => app.slug === deleting.slug && app.role === "owner" &&
    app.revisionId === deleting.revisionId);
  // Start at most one recently deployed frame, and only for its own author.
  // Shared apps and older releases stay static until the user asks for an aperçu.
  const recent = !list && !guide && !focused && !target ? results.flatMap(app => {
    const showDraft = group === "drafts" || !app.version;
    if (showDraft && !singleDraft(app)) return [];
    const draft = showDraft ? app.latestDraft : undefined;
    if (app.role === "viewer" || (draft ? !draft.own : !app.ownRelease)) return [];
    const at = Date.parse(draft?.createdAt ?? app.updatedAt);
    return Date.now() - at <= 15 * 60_000
      ? [{ slug: app.slug, mode: draft ? "draft" as const : "live" as const, at }] : [];
  }).sort((a, b) => b.at - a.at)[0] : undefined;
  function updateFavorite(slug: string, favorite: boolean) {
    setData(
      (previous) =>
        previous && {
          apps: previous.apps.map((app) => (app.slug === slug ? { ...app, favorite } : app)),
        },
    );
  }
  return (
    <div className="panel library">
      <div className="row heading">
        <h1>Mes applications <span className="count" aria-hidden="true">{apps.length}</span></h1>
        <button className="button primary" onClick={() => setGuide(true)} aria-haspopup="dialog">
          <Plus />
          <span className="publish-label">
            Créer<span> une application</span>
          </span>
        </button>
      </div>
      <div className="row filters">
        <div className="switcher" role="group" aria-label="Filtrer les applications">
          <button aria-pressed={group === "all"} onClick={() => setGroup("all")}>
            Toutes
          </button>
          <button aria-pressed={group === "favorites"} onClick={() => setGroup("favorites")}>
            <Pin />
            Épinglées
          </button>
          <button aria-pressed={group === "drafts"} onClick={() => setGroup("drafts")}>
            <FilePenLine />
            Brouillons
          </button>
        </div>
        <div className="search">
          <Search />
          <input
            ref={search}
            aria-label="Rechercher une application"
            placeholder="Rechercher…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-keyshortcuts="Control+k Meta+k"
            onKeyDown={(event) => {
              if (event.key === "Escape") setQuery("");
              if (event.key === "Enter" && !event.nativeEvent.isComposing && results.length === 1) {
                navigate(openPath(results[0], group));
              }
            }}
          />
          {query ? (
            <button
              className="icon-button"
              aria-label="Effacer la recherche"
              onClick={() => {
                setQuery("");
                search.current?.focus();
              }}
            >
              <X />
            </button>
          ) : (
            <kbd aria-hidden="true">
              {/Mac|iPhone|iPad/.test(navigator.platform) ? <Command /> : "Ctrl "}K
            </kbd>
          )}
        </div>
        <div className="switcher layout" role="group" aria-label="Affichage">
          <button aria-label="Afficher en grille" title="Grille" aria-pressed={!list} onClick={() => setList(false)}><LayoutGrid /></button>
          <button aria-label="Afficher en liste" title="Liste" aria-pressed={list} onClick={() => setList(true)}><List /></button>
        </div>
      </div>
      <div className={query.trim() && results.length ? "matches" : "sr"} role="status">
        {results.length} résultat{results.length > 1 ? "s" : ""}
      </div>
      <div className={list ? "shelf list" : "shelf"}>
        {results.map((app) => (
          <Card key={app.slug} app={app} href={openPath(app, group)} userId={userId} toggle={() => updateFavorite(app.slug, !app.favorite)}
            live={recent?.slug === app.slug ? recent.mode : undefined} preview={() => setPeek(app.slug)} remove={() => setDeleting(app)} />
        ))}
      </div>
      {focused && <ReleasePreview app={focused} userId={userId} close={() => setPeek(undefined)} />}
      {target && <Suspense fallback={<Loading error="" retry={() => {}} />}>
        <DeleteApp app={target} close={() => setDeleting(undefined)} deleted={() => {
          setDeleting(undefined);
          setData(previous => previous && { apps: previous.apps.filter(app => app.slug !== target.slug) });
          // Restart polling so a list request started before the deletion cannot bring the card back.
          retry();
        }} />
      </Suspense>}
      {!results.length && (
        <div className="notice">
          <h2>{query ? "Aucun résultat" : group === "drafts" ? "Aucun brouillon en cours" : "Aucune application épinglée"}</h2>
          <p>
            {query
              ? "Essayez un autre nom ou vérifiez les filtres."
              : group === "drafts" ? "Créez un brouillon depuis Studio pour essayer vos changements avec des données isolées."
              : "Utilisez l’épingle près d’une application pour la retrouver ici."}
          </p>
          <button
            className="button"
            onClick={() => {
              setFilters({ query: "", group: "all", list });
              search.current?.focus();
            }}
          >
            Tout afficher
          </button>
        </div>
      )}
      {guide && (
        <Dialog title="Créer une application" busy={publishing} close={() => setGuide(false)}>
          <Starters onBusy={setPublishing}><Guide /></Starters>
        </Dialog>
      )}
    </div>
  );
}
