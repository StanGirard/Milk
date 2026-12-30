import "./shell.css";
import { Suspense, useState, useEffect, useRef } from "react";
import { BookOpen, ChevronDown, KeyRound, LayoutGrid, LogOut, Plug, Ticket, Users } from "lucide-react";
import { OrganizationScope, OrganizationSwitcher, useLoginProvider, useOrganization } from "./organizations.js";
import { PasswordDialog } from "./account.js";
import { appRoute } from "./routes.js";
import { leave, sessionEvents, request, useAction } from "./api.js";
import { currentPath, navigate, usePath } from "./navigation.js";
import { Boundary, Brand, Dialog, Failure, Loading } from "./ui.js";
import { routes, warm } from "./features.js";
import type { Actor, Me } from "./model.js";

function Account({ user, isAdmin }: { user: Actor; isAdmin: boolean }) {
  const google = useLoginProvider() === "google";
  const [open, setOpen] = useState<"menu" | "password" | null>(null);
  const { run, pending, error } = useAction();
  const initials = user.name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => word[0])
    .join("");
  return (
    <>
      <button
        className="account"
        aria-label={`Compte de ${user.name}`}
        aria-haspopup="dialog"
        onClick={() => setOpen("menu")}
      >
        <span aria-hidden="true" className="avatar" data-initials={initials} />
        <span>{user.name}</span>
        <ChevronDown />
      </button>
      {open === "password" && (
        <PasswordDialog
          email={user.email}
          close={(changed) => {
            setOpen(null);
            if (changed && currentPath() === "/tokens") location.reload();
          }}
        />
      )}
      {open === "menu" && (
        <Dialog title="Mon compte" close={() => setOpen(null)} busy={pending}>
          <p>
            <strong>{user.name}</strong> · {isAdmin ? "Administration" : "Membre"}
            <br />
            {user.email}
          </p>
          <div className="stack">
            {google ? <p>Votre connexion est gérée par Google.</p> : (
              <button className="button" disabled={pending} onClick={() => setOpen("password")}>
                <KeyRound />
                Changer mon mot de passe
              </button>
            )}
            <a className="button" href="/connections#comptes">
              <Plug />
              Mes connexions personnelles
            </a>
            <a className="button" href="/tokens">
              <Ticket />
              Jetons CLI
            </a>
            <button
              className="button"
              disabled={pending}
              onClick={() =>
                run(async () => {
                  await request("/logout", "POST");
                  return leave(() => location.replace("/login"));
                }, "La déconnexion a échoué.")
              }
            >
              <LogOut />
              Se déconnecter
            </button>
          </div>
          <Failure error={error} />
        </Dialog>
      )}
    </>
  );
}

function prefetch(event: { target: EventTarget }) {
  const link = event.target instanceof Element && event.target.closest("a");
  if (link) void warm(link.pathname).catch(() => {});
}

function Header({ user, isAdmin, path }: { user: Actor; isAdmin: boolean; path: string }) {
  return (
    <header className="top">
      <div className="wrap">
        <a href="/" aria-label="Accueil Milk">
          <Brand />
        </a>
        <OrganizationSwitcher />
        <nav aria-label="Espace de travail" onPointerOver={prefetch} onFocus={prefetch}>
          <a href="/" aria-current={path === "/" || appRoute(path) ? "page" : undefined}>
            <LayoutGrid />
            Applications
          </a>
          <a href="/variables" aria-label="Variables et secrets" aria-current={path === "/variables" ? "page" : undefined}>
            <KeyRound />
            <span className="nav-wide">Variables et secrets</span>
            <span className="nav-short">Secrets</span>
          </a>
          <a href="/connections" aria-current={path === "/connections" ? "page" : undefined}>
            <Plug />
            Connexions
          </a>
          {isAdmin && (
            <a href="/members" aria-current={path === "/members" ? "page" : undefined}>
              <Users />
              Équipe
            </a>
          )}
        </nav>
        <a className="icon-button components" title="Catalogue de composants" aria-label="Catalogue de composants" href="/registry/">
          <BookOpen />
        </a>
        <Account key={path} user={user} isAdmin={isAdmin} />
      </div>
    </header>
  );
}

// A tab left open can outlive its session or change account elsewhere.
// Find out when it comes back, before the next action fails.
function useSessionCheck(user: Actor) {
  useEffect(() => {
    let last = Date.now();
    async function check() {
      if (document.hidden || Date.now() - last < 5000 || appRoute(currentPath())?.panel === "player") return;
      last = Date.now();
      const me = await request<Me>("/me").catch(() => undefined);
      if (me && !me.user) sessionEvents.dispatchEvent(new Event("expired"));
      else if (me && me.user?.id !== user.id) location.reload();
    }
    document.addEventListener("visibilitychange", check);
    return () => document.removeEventListener("visibilitychange", check);
  }, [user.id]);
}

export default function Shell({ user, isAdmin }: { user: Actor; isAdmin: boolean }) {
  useEffect(() => { void warm(currentPath()).catch(() => {}); }, []);
  return <OrganizationScope><Workspace user={user} isAdmin={isAdmin} /></OrganizationScope>;
}

function Workspace({ user, isAdmin: legacyAdmin }: { user: Actor; isAdmin: boolean }) {
  const content = useRef<HTMLElement>(null);
  const path = usePath();
  const { Player, Studio, Shelf, Tokens, Resources, Connections, Members } = routes;
  const isAdmin = useOrganization()?.isAdmin ?? legacyAdmin;
  useSessionCheck(user);
  const props = { user, isAdmin, navigate, refresh: () => location.reload() };
  const route = appRoute(path);
  if (route?.panel === "player") {
    return <Player {...props} slug={route.slug} previewRevisionId={route.previewRevisionId} />;
  }
  const page = () => {
    if (route?.panel === "studio") return ["Studio", <Studio key={route.slug} {...props} slug={route.slug} />] as const;
    switch (path) {
      case "/":
        return ["Mes applications", <Shelf userId={user.id} />] as const;
      case "/tokens":
        return ["Jetons CLI", <Tokens />] as const;
      case "/variables":
        return ["Variables et secrets", <Resources />] as const;
      case "/connections":
        return ["Connexions", <Connections {...props} />] as const;
      case "/members":
        if (isAdmin) return ["Équipe", <Members user={user} />] as const;
    }
    return [
      "Page indisponible",
      <div className="panel">
        <h1>Page indisponible</h1>
        <p>Cette page n’existe pas ou vous n’y avez pas accès.</p>
        <a className="button" href="/">
          Mes applications
        </a>
      </div>,
    ] as const;
  };
  const [title, view] = page();
  return (
    <>
      <title>{title + " · Milk"}</title>
      <a className="skip" href="#content" onClick={event => {
        if (!content.current) return;
        event.preventDefault();
        content.current.focus();
        content.current.scrollIntoView({ block: "start" });
      }}>
        Aller au contenu
      </a>
      <Header user={user} isAdmin={isAdmin} path={path} />
      <main ref={content} id="content" tabIndex={-1}>
        <Boundary key={path}>
          <Suspense fallback={<Loading error="" retry={() => {}} />}>{view}</Suspense>
        </Boundary>
      </main>
    </>
  );
}
