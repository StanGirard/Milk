import { useEffect, useRef, useState } from "react";
import { Command, Pin, Plus, Search, SlidersHorizontal, X } from "lucide-react";
import { request, useAction, useResource } from "./api.js";
import { Cover } from "./art.js";
import type { AppSummary } from "./model.js";
import { CopyLine, Dialog, Failure, Loading } from "./ui.js";

function Guide() {
  return (
    <div className="guide">
      <p>
        Dans un terminal avec Node.js 22 (dès 22.22) ou 24, installez Milk puis connectez-vous avec un{" "}
        <a className="text-link" href="/tokens">
          jeton CLI
        </a>
        .
      </p>
      <CopyLine
        label="la commande d’installation"
        value={`npm install -g ${location.origin}/downloads/milk-cli.tgz`}
      />
      <CopyLine label="la commande de connexion" value={`milk login ${location.origin}`} />
      <p>
        Créez un projet. Remplacez <code>mon-app</code> par un identifiant unique en minuscules.
      </p>
      <CopyLine label="la commande de création" value="milk init mon-app" />
      <p>
        Depuis le dossier qui contient <code>milk.yaml</code>, publiez votre application. Vous seul y aurez
        accès au départ.
      </p>
      <CopyLine label="la commande de publication" value="milk deploy --json" />
      <a href="/" className="text-link">
        Actualiser mes applications
      </a>
    </div>
  );
}

function Card({ app, toggle }: { app: AppSummary; toggle: () => void }) {
  const { pending, error, run } = useAction();
  const pin = app.favorite ? "Désépingler" : "Épingler";
  async function update() {
    await request(`/apps/${encodeURIComponent(app.slug)}/favorite`, "PUT", { favorite: !app.favorite });
    toggle();
  }
  return (
    <article className="card">
      <a className="launch" href={`/apps/${app.slug}`}>
        <span className="print">
          <Cover slug={app.slug} />
        </span>
        <h2>{app.name}</h2>
      </a>
      <div className="byline">
        {app.ownerName}
        <span>·</span>v{app.version}
      </div>
      <div className="tools">
        {app.role !== "viewer" && (
          <a className="studio" href={`/studio/${app.slug}`} aria-label={`Studio de ${app.name}`}>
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

const normalize = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

export function Shelf() {
  const { data, setData, error, retry } = useResource<{ apps: AppSummary[] }>("/apps");
  const [query, setQuery] = useState("");
  const [pinned, setPinned] = useState(false);
  const [guide, setGuide] = useState(false);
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

  if (!data) return <Loading error={error} retry={retry} />;
  const { apps } = data;
  if (!apps.length)
    return (
      <div className="panel narrow">
        <h1>Votre première application</h1>
        <p>Vos applications et celles que l’équipe partage avec vous apparaîtront ici.</p>
        <Guide />
      </div>
    );

  const results = apps.filter(
    (app) =>
      (!pinned || app.favorite) &&
      normalize([app.name, app.slug, app.description, app.ownerName].join(" ")).includes(
        normalize(query.trim()),
      ),
  );
  function updateFavorite(slug: string, favorite: boolean) {
    setData(
      (previous) =>
        previous && {
          apps: previous.apps.map((app) => (app.slug === slug ? { ...app, favorite } : app)),
        },
    );
  }
  return (
    <div className="panel">
      <div className="row heading">
        <h1>Mes applications</h1>
        <button className="button primary" onClick={() => setGuide(true)} aria-haspopup="dialog">
          <Plus />
          <span className="publish-label">
            Publier<span> une application</span>
          </span>
        </button>
      </div>
      <div className="row filters">
        <div className="switcher" role="group" aria-label="Filtrer les applications">
          <button aria-pressed={!pinned} onClick={() => setPinned(false)}>
            Toutes
          </button>
          <button aria-pressed={pinned} onClick={() => setPinned(true)}>
            <Pin />
            Épinglées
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
                location.assign("/apps/" + results[0].slug);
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
      </div>
      <div className="sr" role="status">
        {results.length} résultat{results.length === 1 ? "" : "s"}
      </div>
      <div className="shelf">
        {results.map((app) => (
          <Card key={app.slug} app={app} toggle={() => updateFavorite(app.slug, !app.favorite)} />
        ))}
      </div>
      {!results.length && (
        <div className="notice">
          <h2>{query ? "Aucun résultat" : "Aucune application épinglée"}</h2>
          <p>
            {query
              ? "Essayez un autre nom ou vérifiez les filtres."
              : "Utilisez l’épingle près d’une application pour la retrouver ici."}
          </p>
          <button
            className="button"
            onClick={() => {
              setPinned(false);
              setQuery("");
            }}
          >
            Tout afficher
          </button>
        </div>
      )}
      {guide && (
        <Dialog title="Publier une application" close={() => setGuide(false)}>
          <Guide />
        </Dialog>
      )}
    </div>
  );
}
