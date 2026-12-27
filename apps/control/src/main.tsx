import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { ChevronDown, KeyRound, LayoutGrid, LogOut, Plug, Ticket, Users } from "lucide-react";
import { OrganizationScope, OrganizationSwitcher, useLoginProvider, useOrganization } from "./organizations.js";
import { PasswordDialog } from "./account.js";
import { Recovery } from "./recovery.js";
import { Auth } from "./auth.js";
import { resumeGoogle } from "./google.js";
import { appRoute } from "./routes.js";
import { sessionEvents, request, useAction, useResource } from "./api.js";
import { Brand, Dialog, Failure, Loading } from "./ui.js";
import { Shelf } from "./shelf.js";
import { Members, Tokens } from "./workspace.js";
import { Connections, Player, Studio } from "./features.js";
import type { Actor, Me } from "./model.js";
import "./style.css";

let resumedInvitation = resumeGoogle();
const path = location.pathname.replace(/\/+$/, "") || "/";
const authPage = path === "/login" || path === "/register";
function captureInvitation() {
  if (path !== "/join") return undefined;
  const token = new URLSearchParams(location.hash.slice(1)).get("token");
  history.replaceState(null, "", "/join");
  const invitation = token ?? resumedInvitation ?? "";
  resumedInvitation = undefined;
  return invitation;
}

// A cached document must not restore an earlier user's workspace or one-time values.
window.addEventListener("pageshow", (event) => {
  if (event.persisted) location.reload();
});

function navigate(target: string) {
  const url = new URL(target, location.origin);
  if (url.origin === location.origin) location.assign(url);
}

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
            if (changed && path === "/tokens") location.reload();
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
                  location.replace("/login");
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

function Header({ user, isAdmin }: { user: Actor; isAdmin: boolean }) {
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
        <Account user={user} isAdmin={isAdmin} />
      </div>
    </header>
  );
}

function Portal({ invitation }: { invitation?: string }) {
  const { data, setData, error, retry } = useResource<Me>("/me");
  useEffect(() => {
    const expire = () => setData({ user: null, isAdmin: false });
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
        <Loading error={error} retry={retry} />
      </>
    );
  const { user, isAdmin } = data;
  if (!user || invitation !== undefined) {
    const auth = (
      <>
        <title>{invitation === undefined ? "Connexion · Milk" : "Invitation · Milk"}</title>
        <Auth
          invitation={invitation}
          signedIn={user?.email}
          onSuccess={(me) => {
            if (me.user && authPage) location.replace("/");
            else setData(me);
          }}
        />
      </>
    );
    return user ? <OrganizationScope>{auth}</OrganizationScope> : auth;
  }
  if (authPage) return null;
  const workspace = <Workspace user={user} isAdmin={isAdmin} />;
  return <OrganizationScope>{workspace}</OrganizationScope>;
}

function Workspace({ user, isAdmin: legacyAdmin }: { user: Actor; isAdmin: boolean }) {
  const isAdmin = useOrganization()?.isAdmin ?? legacyAdmin;
  const props = { user, isAdmin, navigate, refresh: () => location.reload() };
  const route = appRoute(path);
  if (route?.panel === "player") {
    return (
      <>
        <title>{route.slug + " · Milk"}</title>
        <Player {...props} slug={route.slug} previewRevisionId={route.previewRevisionId} />
      </>
    );
  }
  const page = () => {
    if (route?.panel === "studio") return ["Studio", <Studio {...props} slug={route.slug} />] as const;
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
      <Header user={user} isAdmin={isAdmin} />
      <main id="content">{view}</main>
    </>
  );
}

const root = createRoot(document.getElementById("root")!);
let visit = 0;
function renderVisit() {
  if (path === "/reset") {
    const token = new URLSearchParams(location.hash.slice(1)).get("token") ?? "";
    history.replaceState(null, "", "/reset");
    root.render(<Recovery key={visit++} token={token} />);
    return;
  }
  root.render(<Portal key={visit++} invitation={captureInvitation()} />);
}

if (path === "/join" || path === "/reset") window.addEventListener("hashchange", renderVisit);
renderVisit();
