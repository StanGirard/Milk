import { useEffect, useRef, useState } from "react";
import { Command, Pin, Plus, Search, SlidersHorizontal, X } from "lucide-react";
import { request, useAction, useResource } from "./api.js";
import { Cover } from "./art.js";
import { Starters } from "./starters.js";
import type { AppSummary } from "../../../packages/core/src/index.js";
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
        Depuis le dossier parent, créez votre projet avec un identifiant unique en minuscules.
        Cette commande crée <code>DESIGN.md</code> et configure <code>@milk</code> pour le{" "}
        <a className="text-link" href="/registry/">registre public</a>.
      </p>
      <CopyLine
        label="la commande de création"
        value={`milk init mon-app --design --registry ${location.origin}\ncd mon-app`}
      />
      <p>Dans ce dossier, vous pouvez confier la suite à votre agent local.</p>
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
      <p>
        Vérifiez les fichiers, puis publiez depuis le dossier qui contient <code>milk.yaml</code>.
        Vous seul y aurez accès au départ.
      </p>
      <CopyLine label="la commande de publication" value="milk deploy --json" />
      <a href="/" className="text-link">
        Actualiser mes applications
      </a>
    </div>
  );
}

const publicationDate = new Intl.DateTimeFormat("fr-FR", { dateStyle: "medium" });
const publicationTime = new Intl.DateTimeFormat("fr-FR", { dateStyle: "long", timeStyle: "long" });

function Poster({ app }: { app: AppSummary }) {
  const [broken, setBroken] = useState(false);
  if (!app.hasCover || broken) return <Cover slug={app.slug.replace(/-[0-9a-f]{8}$/, "")} />;
  return (
    <img
      className="cover"
      alt=""
      loading="lazy"
      src={`/api/apps/${encodeURIComponent(app.slug)}/cover/${encodeURIComponent(app.revisionId)}`}
      onError={() => setBroken(true)}
    />
  );
}

function Card({ app, toggle }: { app: AppSummary; toggle: () => void }) {
  const { pending, error, run } = useAction();
  const [showTime, setShowTime] = useState(false);
  const published = new Date(app.updatedAt);
  const exact = `Publiée le ${publicationTime.format(published)}`;
  const pin = app.favorite ? "Désépingler" : "Épingler";
  async function update() {
    await request(`/apps/${encodeURIComponent(app.slug)}/favorite`, "PUT", { favorite: !app.favorite });
    toggle();
  }
  return (
    <article className="card">
      <a className="launch" href={`/apps/${app.slug}`}>
        <span className="print">
          <Poster key={app.revisionId} app={app} />
        </span>
        <h2>{app.name}</h2>
      </a>
      <div className="byline">
        <div>
          {app.ownerName} <span>· v{app.version}</span>
        </div>
        <button type="button" aria-expanded={showTime} onClick={() => setShowTime(!showTime)}>
          <time dateTime={app.updatedAt} title={exact}>
            {showTime ? exact : `Publiée le ${publicationDate.format(published)}`}
          </time>
        </button>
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

  if (!data) return <Loading error={error} retry={retry} />;
  const { apps } = data;
  if (!apps.length)
    return (
      <div className="panel first-app">
        <h1>Votre première application</h1>
        <Starters onBusy={setPublishing}><Guide /></Starters>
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
        <Dialog title="Publier une application" busy={publishing} close={() => setGuide(false)}>
          <Starters onBusy={setPublishing}><Guide /></Starters>
        </Dialog>
      )}
    </div>
  );
}
