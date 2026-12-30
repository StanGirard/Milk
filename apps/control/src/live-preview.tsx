import { useLayoutEffect, useRef, useState } from "react";
import { ArrowUpRight, Monitor, RotateCw, Settings, Smartphone } from "lucide-react";
import type { AppSummary } from "../../../packages/core/src/index.js";
import { Dialog } from "./ui.js";
import "./live-preview.css";

type Screen = { app: AppSummary; userId: string; preview?: string; phone?: boolean; thumbnail?: boolean; inline?: boolean };

// The library's latestDraft is a shortcut only when there is no choice to make.
// On older servers a published app's revisionId always points to production.
export function singleDraft(app: AppSummary) {
  if (app.role === "viewer" || app.draftCount !== 1) return;
  return app.latestDraft?.revisionId ?? (!app.version ? app.revisionId : undefined);
}

export function reviewPath(app: AppSummary, revision = singleDraft(app)) {
  return "/studio/" + encodeURIComponent(app.slug) + (revision ? "?revision=" + encodeURIComponent(revision) : "");
}

// Only the selected release consumes a frame. Keep the application viewport
// stable while resizing its container so its responsive layout stays faithful.
export function Canvas({ app, userId, preview, phone, thumbnail, inline }: Screen) {
  const box = useRef<HTMLDivElement>(null);
  const scene = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [attempt, retry] = useState(0);
  const { slug, version, revisionId } = app;
  useLayoutEffect(() => {
    // In Studio use the available width so the app itself can switch to its phone layout.
    if (inline) return;
    const target = box.current!;
    const host = scene.current!;
    const width = phone ? 390 : 1280;
    const height = phone ? 844 : 800;
    function fit() {
      const ratio = Math.min(target.clientWidth / width, target.clientHeight / height);
      host.style.transform = "translate(-50%, -50%) scale(" + ratio + ")";
    }
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(target);
    return () => observer.disconnect();
  }, [phone, inline]);

  useLayoutEffect(() => {
    const host = scene.current!;
    let active = true;
    let stop: (() => void) | undefined;
    function failed() {
      if (!active) return;
      active = false;
      clearTimeout(timer);
      stop?.();
      setState("error");
    }
    const timer = window.setTimeout(failed, 18000);
    setState("loading");
    void import("./panels/Player.js").then(({ mount }) => {
      if (!active) return;
      stop = mount(host, slug, preview, userId, () => {}, () => {}, failed, undefined, undefined, {
        version, revisionId: preview ?? revisionId,
        loaded() {
          clearTimeout(timer);
          if (active) setState("ready");
        },
      });
    }).catch(failed);
    return () => { active = false; clearTimeout(timer); stop?.(); };
  }, [slug, preview, version, revisionId, userId, attempt]);
  return <div ref={box} className={thumbnail ? "release-canvas thumbnail" : "release-canvas"} data-state={state}
    data-phone={phone || undefined} aria-hidden={thumbnail || undefined}>
    <div className="release-scene" ref={scene} inert />
    {!thumbnail && state === "loading" && <span role="status">Chargement de l’aperçu…</span>}
    {!thumbnail && state === "error" && <div>
      <p role="status">Impossible de charger cette version.</p>
      <button className="button" onClick={() => retry(n => n + 1)}><RotateCw /> Réessayer</button>
    </div>}
  </div>;
}

export function ReleasePreview({ app, userId, close }: {
  app: AppSummary; userId: string; close(): void;
}) {
  const [phone, setPhone] = useState(false);
  const [source, setSource] = useState<"draft" | "live">("draft");
  const proposal = singleDraft(app);
  const revision = source === "live" && app.version ? undefined : proposal;
  const label = revision ? "Brouillon · " + revision.slice(0, 8) : "En ligne · v" + app.version;
  const link = "/apps/" + app.slug + (revision ? "/preview/" + encodeURIComponent(revision) : "");
  const choice = !proposal && (!!app.draftCount || !app.version)
    ? <a className="button" href={reviewPath(app)}>Choisir un brouillon</a> : null;
  if (!app.version && !revision) return <Dialog title={app.name} close={close}>{choice}</Dialog>;
  return <Dialog title={app.name} close={close}>
    <div className="release-view">
      <div className="release-controls">
        {app.version > 0 && proposal ? <div className="switcher" role="group" aria-label="Version affichée">
          <button aria-pressed={!revision} onClick={() => setSource("live")}>v{app.version}</button>
          <button aria-pressed={!!revision} onClick={() => setSource("draft")}>Brouillon</button>
        </div> : <strong className="release-label" data-draft={!!revision}>{label}</strong>}
        <div className="switcher" role="group" aria-label="Format de l’aperçu">
          <button aria-pressed={!phone} aria-label="Ordinateur" title="Ordinateur" onClick={() => setPhone(false)}><Monitor /></button>
          <button aria-pressed={phone} aria-label="Téléphone" title="Téléphone" onClick={() => setPhone(true)}><Smartphone /></button>
        </div>
      </div>
      <Canvas app={app} userId={userId} preview={revision} phone={phone} />
      <div className="release-controls">
        <small aria-live="polite">{label} · Lecture seule</small>
        <div className="actions">
          {choice ?? (revision ? <a className="button" href={reviewPath(app, revision)}>Examiner</a>
            : app.role !== "viewer" && <a className="icon-button" href={"/studio/" + app.slug}
              aria-label="Réglages de l’application" title="Réglages"><Settings /></a>)}
          <a className="button primary" href={link}>Ouvrir <ArrowUpRight /></a>
        </div>
      </div>
    </div>
  </Dialog>;
}
