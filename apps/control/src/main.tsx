import "./policy.js";
import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { ChevronDown, KeyRound, LayoutGrid, LogOut, Plug, Ticket, Users } from "lucide-react";
import {
  loadOptions, OrganizationScope, OrganizationSwitcher, useLoginProvider, useOptions, useOrganization,
} from "./organizations.js";
import { PasswordDialog } from "./account.js";
import { Recovery } from "./recovery.js";
import { Auth } from "./auth.js";
import { googleFailed, resumeGoogle } from "./google.js";
import { appRoute } from "./routes.js";
import { leave, sessionEvents, request, useAction, useResource } from "./api.js";
import { currentPath, navigate, usePath } from "./navigation.js";
import { Boundary, Brand, Dialog, Failure, Loading } from "./ui.js";
import { Shelf } from "./shelf.js";
import { Members, Tokens } from "./workspace.js";
import { Connections, Player, Studio } from "./features.js";
import type { Actor, Me } from "./model.js";
import "./style.css";

const Guest = lazy(() => import("./guest.js"));
const Home = lazy(async () => {
  const home = await import("./home/index.js");
  await home.lettering();
  return home;
});

let resumedInvitation = resumeGoogle();
const entry = currentPath();
const guestSlug = /^\/acces\/([a-z][a-z0-9]*(?:-[a-z0-9]+)*)$/.exec(entry)?.[1];
const authPage = entry === "/login" || entry === "/register";
function captureInvitation() {
  if (entry !== "/join") return undefined;
  const token = new URLSearchParams(location.hash.slice(1)).get("token");
  history.replaceState(null, "", "/join");
  const invitation = token ?? resumedInvitation ?? "";
  resumedInvitation = undefined;
  return invitation;
}

const pages = ["/", "/login", "/register", "/join", "/reset", "/members", "/tokens", "/connections"];
const known = (path: string) => pages.includes(path) || appRoute(path) !== undefined;

function Lost() {
  return (
    <main className="auth">
      <title>Page introuvable · Milk</title>
      <Brand href="/" />
      <h1>Page introuvable</h1>
      <p>L’adresse contient peut-être une erreur. Vérifiez-la ou repartez de l’accueil.</p>
      <a className="button" href="/">Aller à l’accueil</a>
    </main>
  );
}

// A cached document must not restore an earlier user's workspace or one-time values.
window.addEventListener("pageshow", (event) => {
  if (event.persisted) location.reload();
});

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

function Header({ user, isAdmin, path }: { user: Actor; isAdmin: boolean; path: string }) {
  return (
    <header className="top">
      <div className="wrap">
        <a href="/" aria-label="Accueil Milk">
          <Brand />
        </a>
        <nav aria-label="Espace de travail">
          <a href="/" aria-current={path === "/" ? "page" : undefined}>
            <LayoutGrid />
            Applications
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
        <OrganizationSwitcher />
        <Account key={path} user={user} isAdmin={isAdmin} />
      </div>
    </header>
  );
}

// Anyone may join an open installation, so its front page introduces Milk.
// A private one keeps asking for a sign-in.
function Welcome({ children }: { children: ReactNode }) {
  const options = useOptions();
  const wait = <Loading page error="" retry={() => {}} />;
  if (options === undefined) return wait;
  return options?.signup ? <Suspense fallback={wait}><Home /></Suspense> : children;
}

function Portal({ invitation }: { invitation?: string }) {
  const { data, setData, error, retry } = useResource<Me>("/me");
  const [expired, setExpired] = useState(false);
  useEffect(() => {
    const expire = () => {
      setExpired(true);
      setData({ user: null, isAdmin: false });
    };
    sessionEvents.addEventListener("expired", expire);
    return () => sessionEvents.removeEventListener("expired", expire);
  }, [setData]);
  useEffect(() => {
    if (data?.user && authPage) location.replace("/");
  }, [data]);
  if (!data)
    return (
      <>
        <title>Milk</title>
        <Loading page error={error} retry={retry} />
      </>
    );
  const { user, isAdmin } = data;
  if (!user || invitation !== undefined) {
    const auth = (
      <Auth
        invitation={invitation}
        signedIn={user?.email}
        expired={expired}
        onSuccess={(me) => {
          if (me.user && authPage) return leave(() => location.replace("/"));
          setExpired(false);
          setData(me);
        }}
      />
    );
    if (user) return <OrganizationScope>{auth}</OrganizationScope>;
    if (!known(entry)) return <Lost />;
    return entry === "/" && !expired && !googleFailed ? <Welcome>{auth}</Welcome> : auth;
  }
  if (authPage) return null;
  const workspace = <Workspace user={user} isAdmin={isAdmin} />;
  return <OrganizationScope>{workspace}</OrganizationScope>;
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

function Workspace({ user, isAdmin: legacyAdmin }: { user: Actor; isAdmin: boolean }) {
  const path = usePath();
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
        return ["Mes applications", <Shelf />] as const;
      case "/tokens":
        return ["Jetons CLI", <Tokens />] as const;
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
      <a className="skip" href="#content">
        Aller au contenu
      </a>
      <Header user={user} isAdmin={isAdmin} path={path} />
      <main id="content" tabIndex={-1}>
        <Boundary key={path}>{view}</Boundary>
      </main>
    </>
  );
}

if (authPage || entry === "/join" || entry === "/") void loadOptions();
const root = createRoot(document.getElementById("root")!);
let visit = 0;
function renderVisit() {
  if (guestSlug && guestSlug.length <= 63) {
    const ticket = new URLSearchParams(location.hash.slice(1)).get("ticket") ?? undefined;
    if (location.hash) history.replaceState(null, "", entry);
    root.render(<Boundary key={visit++}><Suspense fallback={<Loading page error="" retry={() => {}} />}>
      <Guest slug={guestSlug} ticket={ticket} />
    </Suspense></Boundary>);
    return;
  }
  if (entry === "/reset") {
    const token = new URLSearchParams(location.hash.slice(1)).get("token") ?? "";
    history.replaceState(null, "", "/reset");
    root.render(<Recovery key={visit++} token={token} />);
    return;
  }
  root.render(<Boundary key={visit++}><Portal invitation={captureInvitation()} /></Boundary>);
}

if (entry === "/join" || entry === "/reset" || guestSlug) window.addEventListener("hashchange", renderVisit);
renderVisit();
