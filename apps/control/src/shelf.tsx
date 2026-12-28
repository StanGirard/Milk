import "./shelf.css";
import "./guide.css";
import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, Command, FilePenLine, LayoutGrid, List, Pin, Plus, Search, SlidersHorizontal, X } from "lucide-react";
import { request, useAction, useResource } from "./api.js";
import { warm } from "./features.js";
import { Cover } from "./art.js";
import { navigate, useScrollRestoration } from "./navigation.js";
import { useOrganization } from "./organizations.js";
import { Starters } from "./starters.js";
import type { AppSummary } from "../../../packages/core/src/index.js";
import { CopyLine, Dialog, Failure, Loading } from "./ui.js";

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
          <h3>Confier la suite à l’agent</h3>
          <p>Ouvrez votre agent dans ce dossier et adaptez cette consigne à votre idée.</p>
          <CopyLine
            label="la consigne pour l’agent"
            value="Lis DESIGN.md. Crée dans web/ un carnet de notes en français avec des données fictives hors ligne. Ajoute web/milk-cover.png (960 × 600). Vérifie avec milk deploy --dry-run --json sans publier."
          />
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

function Poster({ app }: { app: AppSummary }) {
  const [broken, setBroken] = useState(false);
  if (!app.hasCover || broken) return <Cover slug={app.slug} />;
  return (
    <img
      className="cover"
      alt=""
      loading="lazy"
      decoding="async"
      src={`/api/apps/${encodeURIComponent(app.slug)}/cover/${encodeURIComponent(app.revisionId)}`}
      onError={() => setBroken(true)}
    />
  );
}

function openPath(app: AppSummary) {
  return "/apps/" + app.slug + (app.version ? "" : "/preview/" + encodeURIComponent(app.revisionId));
}

function Card({ app, toggle }: { app: AppSummary; toggle: () => void }) {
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
      <a className="launch" aria-label={app.name} href={openPath(app)}>
        <span className="print">
          <Poster key={app.revisionId} app={app} />
        </span>
        <h2>{app.name} <ArrowUpRight aria-hidden="true" /></h2>
      </a>
      {app.version > 0 && app.draftCount && (
        <a className="draft-badge" href={"/studio/" + app.slug} title="Voir les brouillons dans Studio">
          <FilePenLine />{app.draftCount} brouillon{app.draftCount > 1 ? "s" : ""}
        </a>
      )}
      <div className="byline">
        <div>
          {app.ownerName} <span>· {app.version ? "v" + app.version : "Brouillon"}</span>
        </div>
        <button type="button" aria-expanded={showTime} onClick={() => setShowTime(!showTime)}>
          <time dateTime={app.updatedAt} title={exact}>
            {showTime ? exact : action + " le " + publicationDate.format(published)}
          </time>
        </button>
      </div>
      <div className="tools">
        {app.role !== "viewer" && (
          <a className="studio" href={`/studio/${app.slug}`} aria-label={`Studio de ${app.name}`}
            onPointerEnter={() => void warm("/studio/" + app.slug).catch(() => {})}
            onFocus={() => void warm("/studio/" + app.slug).catch(() => {})}>
            <SlidersHorizontal />
            Studio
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

export function Shelf() {
  const { data, setData, error, retry } = useResource<{ apps: AppSummary[] }>("/apps", { keep: true });
  const organization = useOrganization();
  const [{ query, group, list }, setFilters] = useState(savedFilters);
  const setQuery = (query: string) => setFilters((filters) => ({ ...filters, query }));
  const setGroup = (group: Filters["group"]) => setFilters(filters => ({ ...filters, group }));
  const setList = (list: boolean) => setFilters(filters => ({ ...filters, list }));
  const [guide, setGuide] = useState(false);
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
            : "Choisissez un modèle ou confiez votre idée à un agent. Chaque application démarre en privé avec sa propre base de données."}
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
            Publier<span> une application</span>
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
                navigate(openPath(results[0]));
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
          <Card key={app.slug} app={app} toggle={() => updateFavorite(app.slug, !app.favorite)} />
        ))}
      </div>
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
        <Dialog title="Publier une application" busy={publishing} close={() => setGuide(false)}>
          <Starters onBusy={setPublishing}><Guide /></Starters>
        </Dialog>
      )}
    </div>
  );
}
