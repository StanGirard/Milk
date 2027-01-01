import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import { createRoot, hydrateRoot } from "react-dom/client";
import { loadOptions, useOptions } from "./options.js";
import { googleFailed, resumeGoogle } from "./google.js";
import { appRoute, demoQuery } from "./routes.js";
import { leave, sessionEvents, useResource } from "./api.js";
import { currentPath } from "./navigation.js";
import { Boundary, Brand, Entry, Loading } from "./ui.js";
import type { Me } from "./model.js";
import "@fontsource-variable/dm-sans/wght.css";
import "@fontsource-variable/bricolage-grotesque/wght.css";
import "./style.css";
import "./entry.css";

const Auth = lazy(() => import("./auth.js").then(m => ({ default: m.Auth })));
const Recovery = lazy(() => import("./recovery.js").then(m => ({ default: m.Recovery })));
const Shell = lazy(() => import("./shell.js"));

const PublicEntry = lazy(() => import("./panels/Player.js").then(m => ({ default: m.PublicEntry })));
const Guest = lazy(() => import("./guest.js"));
const Home = lazy(() => import("./home/index.js"));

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

const pages = ["/", "/login", "/register", "/join", "/reset", "/members", "/tokens", "/connections", "/variables"];
const known = (path: string) => pages.includes(path) || appRoute(path) !== undefined;

function Lost() {
  return (
    <Entry>
      <title>Page introuvable · Milk</title>
      <Brand href="/" />
      <h1>Page introuvable</h1>
      <p>L’adresse contient peut-être une erreur. Vérifiez-la ou repartez de l’accueil.</p>
      <a className="button" href="/">Aller à l’accueil</a>
    </Entry>
  );
}

// A cached document must not restore an earlier user's workspace or one-time values.
window.addEventListener("pageshow", (event) => {
  if (event.persisted) location.reload();
});

// Anyone may join an open installation, so its front page introduces Milk.
// A private one keeps asking for a sign-in.
function Welcome({ children }: { children: ReactNode }) {
  const options = useOptions();
  const wait = <Loading page error="" retry={() => {}} />;
  if (options === undefined) return wait;
  return options?.signup ? <Suspense fallback={wait}><Home deferPoster /></Suspense> : children;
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
    if (data?.user && authPage) location.replace("/" + demoQuery(location.search));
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
          if (me.user && authPage) return leave(() => location.replace("/" + demoQuery(location.search)));
          setExpired(false);
          setData(me);
        }}
      />
    );
    if (user) return auth;
    if (!known(entry)) return <Lost />;
    const route = appRoute(entry);
    if (route?.panel === "player" && !route.previewRevisionId) {
      return <PublicEntry slug={route.slug} fallback={auth} allowLogin />;
    }
    return entry === "/" && !expired && !googleFailed ? <Welcome>{auth}</Welcome> : auth;
  }
  if (authPage) return null;
  return <Shell user={user} isAdmin={isAdmin} />;
}

const container = document.getElementById("root")!;
const publicHome = entry === "/" && container.hasAttribute("data-home");
if (authPage || entry === "/join" || (entry === "/" && !publicHome)) void loadOptions();
// Overlap known page chunks with session and organization resolution.
if (authPage || entry === "/join") void import("./auth.js").catch(() => {});
else if (appRoute(entry) || ["/connections", "/variables", "/members", "/tokens"].includes(entry)) {
  void import("./shell.js").catch(() => {});
  void import("./features.js").then(m => m.warm(entry)).catch(() => {});
}
let root: ReturnType<typeof createRoot>;
let visit = 0;
function show(page: ReactNode) {
  root.render(<Boundary key={visit++}>
    <Suspense fallback={<Loading page error="" retry={() => {}} />}>{page}</Suspense>
  </Boundary>);
}
function renderVisit() {
  const route = appRoute(entry);
  if (route?.panel === "player" && !route.previewRevisionId && new URLSearchParams(location.search).has("visiteur")) {
    show(<PublicEntry slug={route.slug} fallback={<Lost />} />);
    return;
  }
  if (guestSlug && guestSlug.length <= 63) {
    const ticket = new URLSearchParams(location.hash.slice(1)).get("ticket") ?? undefined;
    if (location.hash) history.replaceState(null, "", entry);
    show(<Guest slug={guestSlug} ticket={ticket} />);
    return;
  }
  if (entry === "/reset") {
    const token = new URLSearchParams(location.hash.slice(1)).get("token") ?? "";
    history.replaceState(null, "", "/reset");
    show(<Recovery token={token} />);
    return;
  }
  show(<Portal invitation={captureInvitation()} />);
}

if (publicHome) {
  // Keep the prerendered page readable even if the home chunk never loads.
  void import("./home/index.js").then(({ default: Home }) => {
    hydrateRoot(container, <Boundary><Home /></Boundary>);
  }, () => {});
} else {
  root = createRoot(container);
  if (entry === "/join" || entry === "/reset" || guestSlug) window.addEventListener("hashchange", renderVisit);
  renderVisit();
}
