import { useLayoutEffect, useRef, useState } from "react";
import { ArrowLeft, ChevronDown, ChevronUp, LogOut, RefreshCw, SlidersHorizontal, PencilRuler } from "lucide-react";
import { PortRequestSchema, ReadySchema, UnwatchSchema, type Output, type PortResponse } from "../../../../packages/core/src/index.js";
import type { PlayerProps } from "../features.js";
import { useAction } from "../api.js";
import { Loading } from "../ui.js";
import { call, FailureResponse, message, useLoad } from "./api.js";
import "./player.css";

function invalidatesPlayer(reason: unknown) {
  return reason instanceof FailureResponse && [401, 403, 404, 409].includes(reason.status);
}

type PublicView = Output<"publicApp">;

export function PublicEntry({ slug, fallback }: { slug: string; fallback: React.ReactNode }) {
  const { data, error, retry } = useLoad(async signal => {
    try {
      return await call("publicApp", { slug }, {}, signal);
    } catch (reason) {
      if (reason instanceof FailureResponse && (reason.status === 403 || reason.status === 404)) return null;
      throw reason;
    }
  });
  if (data === null) return fallback;
  if (!data) return <Loading page error={error} retry={retry} />;
  return <Player slug={slug} visitor={data} user={{ id: "public", name: "Visiteur", email: "" }} refresh={retry} />;
}

type PlayerError = { status?: number; text: string; tryPublic?: boolean };

function mount(
  host: HTMLElement,
  slug: string,
  preview: string | undefined,
  userId: string,
  named: (name: string, editableRevision: string | undefined) => void,
  status: (text: string) => void,
  fail: (error: PlayerError) => void,
  guest?: PlayerProps["guest"],
  visitor?: PublicView,
) {
  const controller = new AbortController();
  const { signal } = controller;
  const frame = document.createElement("iframe");
  frame.sandbox.add("allow-scripts");
  frame.referrerPolicy = "no-referrer";
  let port: MessagePort | undefined;
  let loaded = false;

  function stop() {
    if (signal.aborted) return;
    controller.abort();
    port?.postMessage({ type: "milk:disconnect", v: 1 });
    port?.close();
    frame.remove();
  }
  function end(reason: unknown, tryPublic = false) {
    if (signal.aborted) return;
    stop();
    const status = reason instanceof FailureResponse ? reason.status : undefined;
    // A session check may report a signed-out user with HTTP 200. Destroy
    // the member frame before asking for a fresh anonymous grant.
    const signedOut = status === 401 && !visitor && !guest && preview === undefined;
    fail({ tryPublic: tryPublic || signedOut, status, text: message(reason) });
  }
  let checking: Promise<void> | undefined;
  function checkSession() {
    return checking ??= readSession().finally(() => { checking = undefined; });
  }
  async function readSession() {
    if (visitor) {
      const current = await call("publicApp", { slug }, {}, signal);
      if (visitor.shareId !== current.shareId || visitor.revisionId !== current.revisionId ||
          visitor.version !== current.version) throw new FailureResponse(409);
      return;
    }
    const user = guest
      ? (await call("guestSession", { slug }, {}, signal)).session?.user
      : (await call("me", {}, {}, signal)).user;
    if (signal.aborted) return;
    if (!user) throw new FailureResponse(401);
    if (user.id !== userId) {
      // Re-enter the shell with fresh permissions before loading another actor’s frame.
      stop();
      location.reload();
    }
  }

  async function start() {
    const detail = visitor ? { ...visitor, role: "viewer" as const, revisions: [] } : guest
      ? { ...guest, slug, role: "viewer" as const, revisions: [] }
      : (await Promise.all([call("detail", { slug }, {}, signal).catch(reason => {
        // A denial can fall back to the public site only at initial lookup.
        // Never reopen a navigated or revoked member frame.
        if (preview === undefined && reason instanceof FailureResponse && [403, 404].includes(reason.status)) {
          end(reason, true);
          return;
        }
        throw reason;
      }), checkSession()]))[0];
    if (!detail || signal.aborted) return;
    if (!detail.version && preview === undefined) {
      stop();
      location.replace("/apps/" + slug + "/preview/" + encodeURIComponent(detail.revisionId));
      return;
    }
    const revisionId = preview ?? detail.revisionId;
    if (
      detail.slug !== slug ||
      (preview !== undefined &&
        (detail.role === "viewer" ||
          !detail.revisions.some((r) => r.preview && r.baseVersion === detail.version && r.id === preview)))
    )
      throw new FailureResponse(403);
    const headers: Record<string, string> = {
      ...(guest && { "X-Milk-Guest": "1" }),
      "X-Milk-Actor": userId,
      "X-Milk-Version": String(detail.version),
      "X-Milk-Environment": preview === undefined ? "production" : "preview",
    };
    const { url } = visitor ?? await call("frame", { slug }, { revisionId }, signal, headers);
    if (signal.aborted) return;
    const asset = new URL(url);
    if (!asset.pathname.startsWith("/_milk/")) throw new Error();

    // Record three browser observations, never a click, payload or user ID.
    // These are hints for the reviewer, not a substitute for testing the app.
    const reported = new Set<string>();
    function observe(event: "opened" | "ready" | "used") {
      if (!preview || reported.has(event) || signal.aborted) return;
      reported.add(event);
      void call("observation", { slug, revisionId }, { event }, signal).catch(() => {});
    }

    const watches = new Map<string, AbortController>();
    async function forward(event: MessageEvent<unknown>) {
      if (signal.aborted) return;
      if ((event.data as { type?: unknown } | null)?.type === "milk:unwatch") {
        const cancel = UnwatchSchema.safeParse(event.data);
        if (cancel.success) watches.get(cancel.data.id)?.abort();
        return;
      }
      const result = PortRequestSchema.safeParse(event.data);
      if (!result.success) {
        // Answer at once instead of letting the app wait for its timeout.
        const id = (event.data as { id?: unknown } | null)?.id;
        if (typeof id === "string" && id) {
          port?.postMessage({ id, ok: false, error: { code: "INVALID_REQUEST", message: "Requête invalide." } });
        }
        return;
      }
      const request = result.data;
      const { id } = request;
      if (watches.has(id)) return;
      const watch = request.op === "db.watch" ? new AbortController() : undefined;
      const requestSignal = watch ? AbortSignal.any([signal, watch.signal]) : signal;
      if (watch) watches.set(id, watch);
      let response: PortResponse;
      try {
        if (!visitor) await checkSession();
        if (requestSignal.aborted) return;
        response = visitor
          ? await call("publicRuntime", { slug }, { revisionId, request, shareId: visitor.shareId, version: visitor.version }, requestSignal)
          : await call("runtime", { slug }, { revisionId, request }, requestSignal, headers);
        if (response.id !== id) throw new Error();
        if (response.ok && request.op !== "app.report" && request.op !== "db.watch") observe("used");
      } catch (reason) {
        if (requestSignal.aborted) return;
        const failure = reason instanceof FailureResponse ? reason : undefined;
        response = {
          id,
          ok: false,
          error: failure?.error ?? { code: "UNAVAILABLE", message: message(reason) },
        };
        if (invalidatesPlayer(reason)) {
          port?.postMessage(response);
          end(reason);
          return;
        }
      } finally {
        if (watch) watches.delete(id);
      }
      if (!requestSignal.aborted) port?.postMessage(response);
    }

    const label = visitor ? "Public · Lecture seule" : preview === undefined ? "En ligne · v" + detail.version : "Connexions de test uniquement";
    frame.title = detail.name;
    named(detail.name, detail.role === "viewer" ? undefined : revisionId);
    frame.addEventListener(
      "load",
      () => {
        if (loaded) return end(new FailureResponse(403));
        loaded = true;
        observe("opened");
        if (!port) status(label);
      },
      { signal },
    );
    window.addEventListener(
      "message",
      (event) => {
        if (
          port ||
          !frame.isConnected ||
          event.source !== frame.contentWindow ||
          event.origin !== "null" ||
          event.ports.length ||
          !ReadySchema.safeParse(event.data).success
        )
          return;
        observe("ready");
        const channel = new MessageChannel();
        port = channel.port1;
        port.onmessage = (event) => void forward(event).catch(end);
        port.onmessageerror = end;
        port.addEventListener("close", end, { signal });
        frame.contentWindow!.postMessage({ type: "milk:connect", v: 1 }, "*", [channel.port2]);
        status(preview === undefined && !visitor ? label + " · Connecté" : label);
      },
      { signal },
    );
    frame.src = asset.href;
    host.append(frame);
  }

  window.addEventListener("pagehide", stop, { signal });
  function revalidate() {
    if (document.hidden) return;
    // A failed background check is inconclusive. Each SDK call still checks access.
    void checkSession().catch((reason) => {
      if (invalidatesPlayer(reason)) end(reason);
    });
  }
  window.addEventListener("focus", revalidate, { signal });
  document.addEventListener("visibilitychange", revalidate, { signal });
  if (visitor) {
    const timer = window.setInterval(revalidate, 60000);
    signal.addEventListener("abort", () => window.clearInterval(timer), { once: true });
  }
  void start().catch(end);
  return stop;
}

type RecoveryProps = Pick<PlayerProps, "slug" | "previewRevisionId" | "refresh" | "guest"> & { error: PlayerError };

function Recovery({ error, slug, previewRevisionId, refresh, guest }: RecoveryProps) {
  const preview = previewRevisionId !== undefined;
  const denied = error.status === 403 || error.status === 404;
  let title = preview ? "Aperçu indisponible" : "Application indisponible";
  let description = error.text;
  let action;
  if (error.status === 409) {
    title = "Conflit de version";
    description = preview
      ? "Cet aperçu n’est plus à jour. La version publiée utilise les données réelles."
      : "Ouvrez la version en ligne pour retrouver les dernières modifications.";
    action = (
      <a className="button primary" href={guest ? "/acces/" + slug : `/apps/${encodeURIComponent(slug)}`} referrerPolicy="no-referrer">
        Ouvrir la version en ligne
      </a>
    );
  } else if (error.status === 401) {
    title = "Session expirée";
    description = "Reconnectez-vous pour continuer.";
    action = <button className="button primary" onClick={refresh}>Se reconnecter</button>;
  } else if (!denied) {
    action = <button className="button primary" onClick={refresh}>Recharger la page</button>;
  }

  return (
    <div className="player-recovery" role="alert">
      <div>
        <h1>{title}</h1>
        <p>{description}</p>
        <div className="actions">
          {action}
          {!guest && error.status !== 401 && (
            <a className={denied ? "button primary" : "button"} href="/" referrerPolicy="no-referrer">
              Mes applications
            </a>
          )}
        </div>
      </div>
    </div>
  );
}

type PlayerInput = Pick<PlayerProps, "slug" | "previewRevisionId" | "user" | "refresh" | "guest"> & { visitor?: PublicView };

export function Player({ slug, previewRevisionId, user, refresh, guest, visitor }: PlayerInput) {
  const logout = useAction();
  const host = useRef<HTMLDivElement>(null);
  const [name, setName] = useState(slug);
  const [editor, setEditor] = useState<string>();
  const [status, setStatus] = useState("");
  const [error, setError] = useState<PlayerError>();
  const [open, setOpen] = useState(true);
  const [attempt, setAttempt] = useState(0);
  useLayoutEffect(() => {
    setError(undefined);
    setStatus("Chargement…");
    setEditor(undefined);
    return mount(host.current!, slug, previewRevisionId, user.id, (title, editable) => {
      setName(title);
      setEditor(editable);
    }, setStatus, setError, guest, visitor);
  }, [slug, previewRevisionId, user.id, attempt, guest, visitor]);

  const content = (
    <main className="milk-player">
      <title>{name + " · Milk"}</title>
      <nav aria-label="Application" className={previewRevisionId !== undefined ? "preview" : undefined}>
        {guest ? <button className="guest-leave" disabled={logout.pending} onClick={() => logout.run(async () => {
          await call("guestLeave", { slug }, {});
          refresh();
        }, "La déconnexion a échoué.")}><LogOut /> Se déconnecter</button> : (
          <a className="back" href="/"><ArrowLeft /> Milk</a>
        )}
        {open && !error && <strong className="player-title">{name}</strong>}
        {previewRevisionId !== undefined && (
          <strong className="preview-label">Aperçu{!open && " · Connexions de test"}</strong>
        )}
        {(open || previewRevisionId !== undefined) && (
          <span className="player-info">
            {previewRevisionId !== undefined && <span>Données fictives</span>}
            {open && <span role="status">{error ? "Hors ligne" : status}</span>}
          </span>
        )}
        {editor && open && !error && <>
          <a className="edit edit-app" href={"/studio/" + slug + "?revision=" + encodeURIComponent(editor) + "#editeur"}
            aria-label="Modifier l’application" title="Modifier l’application">
            <PencilRuler /><span>Modifier</span>
          </a>
          <a className="edit" href={"/studio/" + slug + (previewRevisionId ? "?revision=" + encodeURIComponent(editor) : "")}
            aria-label={"Studio de " + name} title="Ouvrir Studio">
            <SlidersHorizontal /><span>Studio</span>
          </a>
        </>}
        {open && (
          <button title="Recharger" aria-label="Recharger" onClick={() => visitor ? refresh() : setAttempt((n) => n + 1)}>
            <RefreshCw />
          </button>
        )}
        <button
          aria-expanded={open}
          aria-label={open ? "Réduire" : "Développer"}
          onClick={() => setOpen(!open)}
        >
          {open ? <ChevronUp /> : <ChevronDown />}
        </button>
      </nav>
      {logout.error && <p role="alert">{logout.error}</p>}
      {error && (
        <Recovery guest={guest} error={error} slug={slug} previewRevisionId={previewRevisionId} refresh={refresh} />
      )}
      <div ref={host} hidden={!!error} />
    </main>
  );
  // A signed-in person outside the audience has the same access as any visitor.
  if (error?.tryPublic) {
    return <PublicEntry slug={slug} fallback={content} />;
  }
  return content;
}
