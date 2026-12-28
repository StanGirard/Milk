import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, ChevronUp, CodeXml, Copy, Database, FileText, FolderOpen, LockKeyhole, RotateCcw, Search, X } from "lucide-react";
import type { Range } from "./design.js";
import { withBreaks, type Files } from "./project.js";

type Props = {
  source: Files;
  highlight?: Range;
  original: Files;
  files: Files;
  path: string;
  root: string;
  editable: Set<string>;
  changes: Files;
  direct: boolean;
  openFile(path: string): void;
  write(path: string, value: string, restore?: boolean): void;
};

function matches(text: string, term: string) {
  if (!term) return [];
  const needle = term.toLowerCase();
  const haystack = text.toLowerCase();
  const positions: number[] = [];
  let from = 0;
  while (positions.length < 5000) {
    const next = haystack.indexOf(needle, from);
    if (next === -1) return positions;
    positions.push(next);
    from = next + needle.length;
  }
  return positions;
}

function normalize(value: string) {
  return value.replace(/^\ufeff/, "").replace(/\r\n?/g, "\n");
}

function lineNumber(text: string, end = text.length) {
  let n = 1;
  for (let i = text.indexOf("\n"); i >= 0 && i < end; i = text.indexOf("\n", i + 1)) n++;
  return n;
}

function reveal(field: HTMLTextAreaElement, start: number, end: number) {
  field.setSelectionRange(start, end);
  const text = field.value;
  const line = lineNumber(text, start) - 1;
  const style = getComputedStyle(field);
  const lineHeight = parseFloat(style.lineHeight);
  field.scrollTop = Math.max(0, line * lineHeight - field.clientHeight / 3);
  const column = start - text.lastIndexOf("\n", start - 1);
  const left = column * parseFloat(style.fontSize) * .6;
  field.scrollLeft = left < field.clientWidth - 80 ? 0 : Math.max(0, left - field.clientWidth / 3);
}

function TextFile({ path, value, locked, edit, highlight }: {
  path: string; value: string; locked: boolean; highlight?: Range; edit(value: string): void;
}) {
  const box = useRef<HTMLTextAreaElement>(null);
  const numbers = useRef<HTMLPreElement>(null);
  const find = useRef<HTMLInputElement>(null);
  const [term, setTerm] = useState("");
  const [show, toggle] = useState(false);
  const [position, move] = useState(0);
  const [copied, copy] = useState("");
  const normalized = normalize(value);
  const hits = useMemo(() => matches(normalized, term), [normalized, term]);
  const count = useMemo(() => lineNumber(normalized), [normalized]);
  const lines = useMemo(() => count < 30000
    ? Array.from({ length: count }, (_, n) => n + 1).join("\n") : "", [count]);
  function search() {
    toggle(true);
    requestAnimationFrame(() => { find.current?.focus(); find.current?.select(); });
  }
  useLayoutEffect(() => {
    if (!highlight || !box.current) return;
    box.current.focus({ preventScroll: true });
    const offset = (at: number) => normalize(value.slice(0, at)).length;
    reveal(box.current, offset(highlight.start), offset(highlight.end));
  }, [highlight, value]);
  useLayoutEffect(() => {
    const field = box.current;
    const start = hits[position];
    if (!field || start === undefined || !show) return;
    reveal(field, start, start + term.length);
  }, [term, position, show, hits]);
  async function copyAll() {
    try {
      await navigator.clipboard.writeText(value);
      copy("Copié");
    } catch {
      box.current?.select();
      copy("Texte sélectionné");
    }
  }
  function step(direction: number) {
    if (!hits.length) return;
    move((position + direction + hits.length) % hits.length);
    box.current?.focus({ preventScroll: true });
  }
  function dismiss() {
    setTerm("");
    move(0);
    toggle(false);
    box.current?.focus();
  }
  return <div className="ed-text"
    onKeyDown={event => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") {
        event.preventDefault();
        search();
      }
      if (event.key === "Escape" && show) { event.preventDefault(); event.stopPropagation(); dismiss(); }
    }}>
    <div className="ed-file-tools">
      <code title={path}>{path}</code>
      {locked && <LockKeyhole aria-label="Lecture seule" />}
      <button className="icon-button" aria-label="Rechercher dans ce fichier" title="Rechercher dans ce fichier" onClick={search}><Search /></button>
      <button className="icon-button" aria-label="Copier le fichier" title="Copier le fichier" onClick={copyAll}>
        {copied === "Copié" ? <Check /> : <Copy />}
      </button>
    </div>
    {show && <div className="ed-find">
      <input ref={find} aria-label="Texte à rechercher" placeholder="Rechercher" value={term}
        onChange={event => { setTerm(event.target.value); move(0); }}
        onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); step(event.shiftKey ? -1 : 1); } }} />
      <small role="status">{hits.length ? position + 1 + "/" + hits.length : "0"}</small>
      <button className="icon-button" aria-label="Résultat précédent" disabled={!hits.length} onClick={() => step(-1)}><ChevronUp /></button>
      <button className="icon-button" aria-label="Résultat suivant" disabled={!hits.length} onClick={() => step(1)}><ChevronDown /></button>
      <button className="icon-button" aria-label="Fermer la recherche" onClick={dismiss}><X /></button>
    </div>}
    <div className="ed-buffer">
      {lines && <pre ref={numbers} aria-hidden="true">{lines}</pre>}
      <textarea ref={box} aria-label={"Source de " + path} readOnly={locked} wrap="off"
        spellCheck={false} autoCorrect="off" autoCapitalize="off" autoComplete="off" value={normalized}
        onScroll={event => { if (numbers.current) numbers.current.scrollTop = event.currentTarget.scrollTop; }}
        onChange={event => {
          copy("");
          if (show) dismiss();
          edit(withBreaks(value, event.target.value));
        }} />
    </div>
    <div className="ed-file-foot">
      <span>{locked ? "Lecture seule" : "UTF-8"} · {count} {count > 1 ? "lignes" : "ligne"}</span>
      <span role="status">{copied}</span>
    </div>
  </div>;
}

export function FilesPanel({ source, original, files, path, root, editable, changes, direct, highlight, openFile, write }: Props) {
  const [filter, search] = useState("");
  const paths = useMemo(() => Object.keys(source).sort(), [source]);
  const groups = [
    { title: "Interface", icon: CodeXml, paths: paths.filter(file => file.startsWith(root)) },
    { title: "Serveur et réglages", icon: Database, paths: paths.filter(file => !file.startsWith(root) && editable.has(file)) },
    { title: "Autres sources", icon: FolderOpen, paths: paths.filter(file => !file.startsWith(root) && !editable.has(file)) },
  ];
  const listed = groups.map(group => ({ ...group, paths: group.paths.filter(file =>
    file.toLowerCase().includes(filter.trim().toLowerCase())) })).filter(group => group.paths.length);
  const locked = !editable.has(path);
  return <div className="ed-files">
    <aside className="ed-paths" aria-label="Fichiers du projet">
      <div className="ed-tree">
        <label><Search />
          <input type="search" aria-label="Filtrer les fichiers" placeholder="Filtrer les fichiers"
            value={filter} onChange={event => search(event.target.value)} />
        </label>
        {!listed.length && <small>Aucun fichier trouvé.</small>}
        {listed.map(({ title, icon: Icon, paths }) => <section key={title}>
          <h3><Icon />{title}</h3>
          {paths.map(file => <button key={file} title={file} aria-pressed={path === file} onClick={() => openFile(file)}>
            <span>{file.startsWith(root) ? file.slice(root.length) : file}</span>
            {!editable.has(file) ? <LockKeyhole aria-label="Lecture seule" /> :
              Object.hasOwn(changes, file) && <i aria-label="Modifié" />}
          </button>)}
        </section>)}
      </div>
      <select aria-label="Fichier ouvert" value={path} onChange={event => openFile(event.target.value)}>
        {groups.filter(group => group.paths.length).map(group => <optgroup key={group.title} label={group.title}>
          {group.paths.map(file => <option key={file} value={file}>{file}
            {Object.hasOwn(changes, file) ? " · Modifié" : !editable.has(file) ? " · Lecture seule" : ""}</option>)}
        </optgroup>)}
      </select>
    </aside>
    <div className="ed-source">
      {!direct && <small className="ed-info">L’interface est compilée à part. Pour la modifier, récupérez les sources
        dans Studio → Code et reconstruisez le projet. Les réglages du serveur restent modifiables ici.</small>}
      {locked && direct && <small className="ed-info">Ce fichier est en lecture seule. Seuls les fichiers servis à l’identique et les réglages peuvent être modifiés ici.</small>}
      {Object.hasOwn(files, path)
        ? <TextFile key={path} path={path} highlight={highlight} value={files[path]} locked={locked} edit={value => write(path, value)} />
        : <div className="ed-binary"><FileText /><h3>{path}</h3><small>Ce fichier binaire sera conservé intact dans le brouillon.</small></div>}
      <div className="ed-source-foot">
        <small>{path === "milk.yaml" ? "Conservez l’adresse et le dossier frontend. Utilisez Variables pour les secrets."
          : "Les modifications sont locales jusqu’à l’enregistrement du brouillon."}</small>
        {Object.hasOwn(changes, path) && <button className="button" onClick={() => write(path, original[path], true)}>
          <RotateCcw />Rétablir le fichier
        </button>}
      </div>
    </div>
  </div>;
}
