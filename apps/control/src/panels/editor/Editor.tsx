import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, ArrowRight, ArrowUpRight, Check, CircleAlert, CodeXml, FileCheck2, PencilRuler,
  Redo2, Save, Undo2 } from "lucide-react";
import { MAX_FILE_BYTES, MAX_SOURCE_BYTES, validateFiles, type DeployResult, type Output } from "../../../../../packages/core/src/index.js";
import { Dialog, Loading } from "../../ui.js";
import { call, FailureResponse, message, useLoad } from "../api.js";
import { workingId, type DraftProps } from "../Draft.js";
import { apply, inspect, type Range } from "./design.js";
import { FilesPanel } from "./FilesPanel.js";
import { changed, changesToSend, readText, record, start, travel, type Files } from "./project.js";
import { Visual } from "./Visual.js";
import "./editor.css";

type Props = DraftProps & { close(): void };
type Project = Output<"editor">;

function Sheet({ children, leave }: { children: ReactNode; leave(): void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const element = ref.current!;
    element.showModal();
    element.querySelector<HTMLElement>(".ed-identity h2")?.focus({ preventScroll: true });
    return () => element.close();
  }, []);
  return <dialog className="milk-editor" aria-label="Modifier l’application" ref={ref}
    onCancel={event => {
      event.preventDefault();
      if (event.target === event.currentTarget) leave();
    }}>
    {children}
  </dialog>;
}

export function Editor(props: Props) {
  const { app, close } = props;
  const revisionId = workingId(app);
  const { data, error, retry } = useLoad(async signal => {
    const project = await call("editor", { slug: app.slug, revisionId }, {}, signal);
    if (app.version !== project.version || project.revisionId !== revisionId || project.manifest.app !== app.slug)
      throw new FailureResponse(409);
    return project;
  });
  if (!data) return <Sheet leave={close}>
    <div className="ed-fallback">
      <button className="button" onClick={close}><ArrowLeft />Retour aux versions</button>
      <Loading error={error} retry={retry} />
    </div>
  </Sheet>;
  return <Workspace key={revisionId} {...props} project={data} />;
}

function failure(reason: unknown) {
  if (reason instanceof FailureResponse) {
    switch (reason.code) {
      case "INVALID_EDIT": return "Vérifiez que chaque fichier modifié est éditable dans cette révision.";
      case "INVALID_MANIFEST": return "Vérifiez milk.yaml. L’adresse de l’app et le dossier frontend doivent rester identiques.";
      case "INVALID_ARCHIVE": return "Vérifiez les fichiers, le schéma et les données de test. Les secrets doivent rester dans Variables.";
      case "INCOMPATIBLE_SCHEMA": return "Ajoutez des tables ou des colonnes sans retirer ni transformer les données déjà publiées.";
      case "VERSION_CONFLICT": return "La version a changé. Copiez vos modifications avant de reprendre une version actuelle.";
      case "INVALID_INPUT": return "Vérifiez la taille et le contenu des fichiers modifiés.";
    }
    if (reason.status === 413) return "Les fichiers sont trop volumineux. Réduisez la taille des modifications.";
  }
  return message(reason);
}

// Native dialogs block the shell's controls, but the browser can still leave
// the document or step back to another route in the same history stack.
function useProtection(dirty: boolean, confirm: () => void) {
  useEffect(() => {
    if (!dirty) return;
    const url = location.href;
    const state = history.state;
    const unload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    const back = (event: Event) => {
      if (location.href === url) return;
      event.stopImmediatePropagation();
      history.pushState(state, "", url);
      confirm();
    };
    window.addEventListener("beforeunload", unload);
    window.addEventListener("popstate", back, true);
    window.addEventListener("hashchange", back, true);
    return () => {
      window.removeEventListener("beforeunload", unload);
      window.removeEventListener("popstate", back, true);
      window.removeEventListener("hashchange", back, true);
    };
  }, [dirty, confirm]);
}

function Workspace({ app, project, close, drafted }: Props & { project: Project }) {
  const root = project.manifest.frontend.replace(/\/$/, "") + "/";
  const index = root + "index.html";
  const editable = useMemo(() => new Set(project.editable), [project]);
  const original = useMemo(() => readText(project.source), [project]);
  const [history, update] = useState(start);
  const [design, visualMode] = useState(project.direct);
  const [file, choose] = useState(project.direct ? index : "milk.yaml");
  const [highlight, focus] = useState<Range>();
  const [error, fail] = useState("");
  const [busy, saving] = useState(false);
  const [saved, success] = useState<DeployResult>();
  const [confirm, ask] = useState(false);
  const { code, visual } = history.present.contents;
  const base = useMemo(() => ({ ...original, ...code }), [original, code]);
  const images = useMemo(() => {
    const svg = Object.entries(code).filter(([path]) => /\.svg$/i.test(path));
    return svg.length && design ? { ...project.source, ...changesToSend(Object.fromEntries(svg)) } : project.source;
  }, [code, project.source, design]);
  const render = project.direct && (design || !!Object.keys(visual).length);
  const page = useMemo(() => render ? inspect(index, base, editable) : undefined, [render, index, base, editable]);
  const files = useMemo(() => page ? apply(page, base, visual) : base, [page, base, visual]);
  const changes = useMemo(() => changed(original, files), [original, files]);
  const count = Object.keys(changes).length;
  const dirty = count > 0 && !saved;
  const protect = useMemo(() => () => { if (!busy) ask(true); }, [busy]);
  useProtection(dirty, protect);

  function openFile(path: string, range?: Range) { choose(path); focus(range); visualMode(false); }
  function changeVisual(next: Files, key?: string) {
    fail("");
    update(record(history, { code, visual: next }, key));
  }
  function write(path: string, value: string, restore = false) {
    if (!editable.has(path) || files[path] === value) return;
    fail("");
    focus(undefined);
    // Materialize the visual changes before changing source offsets.
    const next = { ...changes, [path]: value };
    if (value === original[path]) delete next[path];
    update(record(history, { code: next, visual: {} }, restore ? undefined : "file-" + path));
  }
  function move(direction: "undo" | "redo") {
    focus(undefined);
    fail("");
    update(current => travel(current, direction));
  }
  async function save() {
    if (busy || !dirty) return;
    saving(true);
    fail("");
    try {
      const files = Object.values(changes).some(text => text.length > MAX_FILE_BYTES) ? null : changesToSend(changes);
      if (!files || !validateFiles({ ...project.source, ...files }, "source")) {
        fail("Limitez chaque fichier à " + MAX_FILE_BYTES / 1048576 + " Mo et l’ensemble des sources à " +
          MAX_SOURCE_BYTES / 1048576 + " Mo.");
        return;
      }
      const result = await call("editDraft", { slug: app.slug }, {
        revisionId: workingId(app), version: app.version, files,
      });
      if (!result.preview || result.slug !== app.slug || result.version !== app.version) throw new FailureResponse(409);
      success(result);
    } catch (reason) { fail(failure(reason)); }
    finally { saving(false); }
  }
  function leave() {
    if (saved) return drafted("Brouillon " + saved.revisionId.slice(0, 8) + " enregistré.", saved.revisionId);
    if (dirty) return protect();
    close();
  }
  const preview = !app.version || app.review?.state === "draft";
  return <Sheet leave={leave}>
    {saved ? <Saved result={saved} leave={leave} count={count} /> : <div className="ed-window" onKeyDown={event => {
      if (confirm || event.nativeEvent.isComposing || !(event.metaKey || event.ctrlKey) || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key === "s") {
        event.preventDefault();
        if (!event.repeat) void save();
      }
      if (key === "z" || key === "y") {
        event.preventDefault();
        if (!busy) move(key === "y" || event.shiftKey ? "redo" : "undo");
      }
    }}>
      <div className="ed-bar">
        <div className="ed-identity">
          <button type="button" className="icon-button" disabled={busy} onClick={leave} aria-label="Fermer l’éditeur" title="Retour aux versions"><ArrowLeft /></button>
          <div>
            <h2 tabIndex={-1}>{project.manifest.name ?? app.name}</h2>
            <small>{preview ? "Brouillon · " + project.revisionId.slice(0, 8) : "En ligne · v" + app.version}</small>
          </div>
        </div>
        <div className="ed-buttons ed-modes" role="group" aria-label="Mode d’édition">
          {project.direct && <button aria-pressed={design} onClick={() => { focus(undefined); visualMode(true); }}><PencilRuler />Visuel</button>}
          <button aria-pressed={!design} onClick={() => visualMode(false)}><CodeXml />Fichiers</button>
        </div>
        <div className="ed-history">
          <small role="status">{count ? count + (count === 1 ? " fichier modifié" : " fichiers modifiés") : "Aucune modification"}</small>
          <button className="icon-button" onClick={() => move("undo")} disabled={busy || !history.past.length}
            aria-label="Annuler la modification" title="Annuler"><Undo2 /></button>
          <button className="icon-button" onClick={() => move("redo")} disabled={busy || !history.future.length}
            aria-label="Rétablir la modification" title="Rétablir"><Redo2 /></button>
        </div>
        <button className="button primary ed-save" aria-label="Enregistrer un brouillon" onClick={save} disabled={!dirty || busy}>
          <Save /><span>{busy ? "Enregistrement…" : <>Enregistrer<span> un brouillon</span></>}</span>
        </button>
      </div>
      {error && <div role="alert" className="ed-alert"><CircleAlert />{error}</div>}
      <div className="ed-main" inert={busy}>
        {design ? page ? <Visual page={page} source={images} visual={visual} update={changeVisual}
          openFile={openFile} imports={project.manifest.services?.imports}
          charts={{ app, html: files[index], replace: html => write(index, html, true) }} />
          : <div className="ed-fallback"><h3>Maquette indisponible</h3>
            <p>Cette page est vide ou trop complexe pour la maquette. Vous pouvez l’ouvrir dans les fichiers.</p>
            <button type="button" className="button" onClick={() => openFile(index)}>Modifier le HTML</button>
          </div>
          : <FilesPanel highlight={highlight} source={project.source} original={original} path={file} root={root} editable={editable}
            files={files} changes={changes} direct={project.direct} openFile={openFile} write={write} />}
      </div>
      {confirm && <Dialog title="Quitter l’éditeur ?" close={() => ask(false)}>
        <p>Les modifications locales seront perdues. Votre version en ligne restera inchangée.</p>
        <div className="actions">
          <button className="button" data-autofocus onClick={() => ask(false)}>Continuer à modifier</button>
          <button className="button destructive" onClick={close}>Quitter sans enregistrer</button>
        </div>
      </Dialog>}
    </div>}
  </Sheet>;
}

function Saved({ result, leave, count }: { result: DeployResult; leave(): void; count: number }) {
  const title = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => title.current?.focus(), []);
  const id = encodeURIComponent(result.revisionId);
  const errors = result.diagnostics?.filter(item => item.severity === "error") ?? [];
  const preview = "/apps/" + result.slug + "/preview/" + id;
  return <div className="ed-saved">
    <article>
      <span className="ed-stamp">{errors.length ? <FileCheck2 /> : <Check />}</span>
      <small>{result.slug} · {result.revisionId.slice(0, 8)}</small>
      <h2 ref={title} tabIndex={-1}>Brouillon enregistré</h2>
      <p>{count === 1 ? "Un fichier modifié." : count + " fichiers modifiés."} {result.version
        ? "La version en ligne reste inchangée." : "L’application n’est pas encore publiée."} Les données de test sont isolées.</p>
      {!!errors.length && <div className="ed-issues">
        <h3>À corriger avant publication</h3>
        {errors.slice(0, 3).map((item, i) => <p key={i}><strong>{item.file} · ligne {item.line}</strong><br />{item.message}</p>)}
      </div>}
      <div className="actions">
        <a className="button" href={preview} target="_blank" rel="noopener noreferrer">Essayer le brouillon <ArrowUpRight /></a>
        <button className="button primary" onClick={leave}>Examiner le brouillon <ArrowRight /></button>
      </div>
      <a className="text-link" href={"/studio/" + result.slug + "?revision=" + id + "#editeur"}>Continuer à modifier</a>
    </article>
  </div>;
}
