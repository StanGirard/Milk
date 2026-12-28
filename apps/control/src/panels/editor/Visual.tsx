import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { AlignCenter, AlignLeft, AlignRight, Bold, Check, CodeXml, Minus, Monitor, MousePointer2, Palette,
  ChartSpline, Plus, RotateCcw, Smartphone, Type } from "lucide-react";
import type { AppImport } from "../../../../../packages/core/src/exchanges.js";
import { Charts, type ChartsProps } from "./Charts.js";
import { mountCanvas, plain, skeleton } from "./canvas.js";
import { colorKey, label, locate, styleKey, textKey, validColor, type Field, type Page, type Range, type Rule } from "./design.js";
import type { Files } from "./project.js";

type Choice = { name: string; color: string; change(color: string): void };

function Color({ name, color, change }: Choice) {
  const [hex, setHex] = useState<string>();
  const value = hex ?? color;
  return <div className="ed-color">
    <label className="ed-swatch" style={{ backgroundColor: color }}>
      <input type="color" aria-label={"Choisir " + name} value={color}
        onChange={event => change(event.target.value)} />
    </label>
    <input type="text" aria-label={name} spellCheck={false} autoComplete="off" maxLength={7}
      value={value} onFocus={event => event.target.select()} onBlur={() => {
        if (hex && /^#?[\da-f]{3}$/i.test(hex))
          change("#" + hex.replace("#", "").toLowerCase().replace(/./g, "$&$&"));
        setHex(undefined);
      }}
      onChange={event => {
        const input = event.target.value;
        const next = input.startsWith("#") ? input : "#" + input;
        if (validColor(next)) { setHex(undefined); change(next.toLowerCase()); }
        else setHex(input);
      }} />
  </div>;
}

function Measure({ title, value, min, change }: {
  title: string; value: number; min: number; change(px: string): void;
}) {
  const [partial, type] = useState<string>();
  const next = (number: number) => change(Math.min(200, Math.max(min, Math.round(number))) + "px");
  return <div className="ed-measure">
    <span>{title}</span>
    <div>
      <button type="button" aria-label={"Réduire · " + title} disabled={value <= min} onClick={() => next(value - 1)}><Minus /></button>
      <label>
        <input aria-label={title + " en pixels"} type="number" min={min} max="200" inputMode="numeric"
          value={partial ?? value} onFocus={event => event.target.select()} onBlur={() => {
            if (partial) next(Number(partial));
            type(undefined);
          }} onChange={event => {
            const n = event.target.valueAsNumber;
            if (Number.isInteger(n) && n >= min && n <= 200) { type(undefined); next(n); }
            else type(event.target.value);
          }} />
        <span aria-hidden="true">px</span>
      </label>
      <button type="button" aria-label={"Augmenter · " + title} disabled={value >= 200} onClick={() => next(value + 1)}><Plus /></button>
    </div>
  </div>;
}

const nameOf = (field: Field) => /^h[1-6]$/.test(field.tag) ? "Titre " + field.tag.slice(1)
  : field.tag === "button" ? "Bouton" : field.tag === "a" ? "Lien" : field.tag === "label" ? "Libellé" : "Texte";

type Props = {
  charts: ChartsProps;
  imports?: Record<string, AppImport>;
  page: Page;
  source: Files;
  visual: Files;
  update(values: Files, key?: string): void;
  openFile(path: string, range?: Range): void;
};

const colorNames = new Map([
  ["--accent", "Accent"], ["--ink", "Texte principal"], ["--paper", "Fond de page"], ["--muted", "Texte secondaire"],
  ["--line", "Séparateurs"], ["--rule", "Séparateurs"], ["--mc-previous", "Période précédente"],
  ["--mc-c0", "Graphique 1"], ["--mc-c1", "Graphique 2"], ["--mc-c2", "Graphique 3"], ["--mc-c3", "Graphique 4"],
  ["color", "Texte"], ["background", "Fond"], ["background-color", "Fond"], ["border-color", "Contour"],
  ["fill", "Remplissage"], ["stroke", "Tracé"],
]);
const priority = (name: string) => name === "--accent" ? 0 : name.startsWith("--") ? 1 : 2;

export function Visual({ page, source, visual, update, openFile, charts, imports }: Props) {
  const [narrow, resize] = useState(false);
  const [tab, show] = useState<"field" | "palette" | "charts">("field");
  const [selection, select] = useState<number>();
  // Canvas clicks and dropdown changes share one selection across tool tabs.
  const [plot, setPlot] = useState(0);
  const [scene, setScene] = useState<Document>();
  const [format, style] = useState(plain);
  const canvas = useRef<ReturnType<typeof mountCanvas>>(null);
  const inspector = useRef<HTMLDivElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const active = page.fields[selection ?? -1] ?? page.fields.find(field => field.tag === "h1") ?? page.fields[0];
  const colors = [...page.colors.entries()].sort(([, a], [, b]) => priority(a.name) - priority(b.name));
  const usePalette = !active || tab === "palette";
  const pick = useCallback((field: Field) => {
    select(field.index);
    show("field");
    if (inspector.current) inspector.current.scrollTop = 0;
    if (matchMedia("(pointer:fine)").matches) requestAnimationFrame(() => area.current?.select());
  }, []);
  const selectPlot = useCallback((index: number) => {
    setPlot(index);
    show("charts");
    if (inspector.current) inspector.current.scrollTop = 0;
  }, []);
  useLayoutEffect(() => {
    if (!scene) return;
    const painted = mountCanvas(scene, page, source, pick, selectPlot, imports);
    canvas.current = painted;
    return () => { painted.remove(); canvas.current = null; };
  }, [scene, page, source, pick, selectPlot, imports]);
  useLayoutEffect(() => {
    const current = canvas.current;
    if (!current) return;
    function refresh() {
      style(tab === "charts" ? current!.refresh(visual, undefined, plot) : current!.refresh(visual, active));
    }
    refresh();
    const observer = new ResizeObserver(refresh);
    if (scene?.defaultView?.frameElement) observer.observe(scene.defaultView.frameElement);
    return () => observer.disconnect();
  }, [scene, page, source, imports, visual, active, narrow, tab, plot]);
  function set(key: string, value: string) { update({ ...visual, [key]: value }, key); }
  function change(rule: Rule, value: string) { set(styleKey(active, rule), value); }
  const relevant = (key: string) => usePalette ? key.startsWith("color-")
    : key.startsWith("style-" + active.parent + "-") || key === textKey(active);
  return <div className="ed-design">
    <div className="ed-board">
      <div className="ed-device">
        <span>Maquette statique</span>
        <span className="ed-tip">{tab === "charts" ? "Données fictives" : active ? "Touchez un texte" : "Sans script"}</span>
        <div className="ed-buttons" role="group" aria-label="Format de la maquette">
          <button type="button" aria-label="Largeur disponible" title="Largeur disponible"
            aria-pressed={!narrow} onClick={() => resize(false)}><Monitor /></button>
          <button type="button" aria-label="Format téléphone" title="Format téléphone"
            aria-pressed={narrow} onClick={() => resize(true)}><Smartphone /></button>
        </div>
      </div>
      <div className="ed-stage" data-narrow={narrow}>
        <iframe title="Maquette de l’application" srcDoc={skeleton} sandbox="allow-same-origin" referrerPolicy="no-referrer"
          tabIndex={-1} onLoad={event => {
            const doc = event.currentTarget.contentDocument;
            if (doc?.querySelector("meta[http-equiv]")) setScene(doc);
          }} />
      </div>
      <small><MousePointer2 />{tab === "charts" ? "Les valeurs affichées sont fictives. " : active ? "Sélectionnez un texte. " : ""}Testez les interactions et les données dans le brouillon.</small>
    </div>
    <div className="ed-inspector">
      <div className="ed-buttons" role="group" aria-label="Outils visuels">
        <button type="button" aria-pressed={tab === "field" && !!active} disabled={!active} onClick={() => show("field")}><Type />Élément</button>
        <button type="button" aria-pressed={tab !== "charts" && usePalette} onClick={() => show("palette")}><Palette />Palette</button>
        <button type="button" aria-pressed={tab === "charts"} onClick={() => show("charts")}><ChartSpline />Courbes</button>
      </div>
      <div className="ed-controls" ref={inspector} key={tab}>
        {tab === "charts" ? <Charts {...charts} scene={scene} index={plot} select={setPlot} /> : <>
        {usePalette ? <>
          <h3>Couleurs de la page</h3>
          {!active && <small>L’interface peut être créée par JavaScript. Modifiez le texte dynamique dans les fichiers.</small>}
          <small>{colors.length ? "Chaque teinte s’applique aux déclarations CSS qui partagent ce code."
            : "Aucune couleur unie en hexadécimal dans les feuilles de style modifiables."}</small>
          {colors.map(([hex, token]) => <div className="ed-property" key={hex}>
            <span><strong title={token.name}>{colorNames.get(token.name) ?? token.name}</strong><small>{token.count} {token.count > 1 ? "déclarations" : "déclaration"}</small></span>
            <Color name={"Couleur " + hex} color={visual[colorKey(hex)] ?? hex} change={value => set(colorKey(hex), value)} />
          </div>)}
        </> : <>
          <select aria-label="Élément de la maquette" value={active.index} onChange={event => select(Number(event.target.value))}>
            {page.fields.map(field => <option key={field.index} value={field.index}>
              {nameOf(field)} · {label(field, visual).trim().slice(0, 60) || "Vide"}
            </option>)}
          </select>
          <label>Texte
            <textarea ref={area} aria-label="Texte" key={active.index} rows={3} value={label(active, visual)}
              onChange={event => set(textKey(active), event.target.value)} />
          </label>
          <div className="ed-type-row">
            <div className="ed-buttons" role="group" aria-label="Alignement">
              {([["left", "À gauche", AlignLeft], ["center", "Centrer", AlignCenter], ["right", "À droite", AlignRight]] as const)
                .map(([value, name, Icon]) => <button key={value} type="button" aria-label={name} title={name}
                  aria-pressed={format.align === value} onClick={() => change("text-align", value)}><Icon /></button>)}
            </div>
            <div className="ed-buttons">
              <button type="button" aria-pressed={format.bold} aria-label="Gras" title="Gras"
                onClick={() => change("font-weight", format.bold ? "400" : "700")}><Bold /></button>
            </div>
          </div>
          <div className="ed-property">
            <span>Couleur</span>
            <Color key={active.index} name="Couleur du texte" color={format.color} change={value => change("color", value)} />
          </div>
          <div className="ed-ink" role="group" aria-label="Couleurs rapides">
            {["#162345", "#214ec9", "#6a36bd", "#af2961", "#ba481c", "#14734d", "#ffffff"].map(hex =>
              <button type="button" key={hex} aria-label={"Appliquer " + hex} aria-pressed={format.color === hex}
                onClick={() => change("color", hex)}><span style={{ background: hex }}>{format.color === hex && <Check />}</span></button>)}
          </div>
          <Measure key={"size" + active.index} title="Taille" min={8} value={format.size} change={value => change("font-size", value)} />
          <Measure key={"gap" + active.index} title="Espace après" min={0} value={format.margin} change={value => change("margin-bottom", value)} />
          <small>La mise en forme concerne la balise <code>{"<" + active.tag + ">"}</code> du texte choisi.</small>
        </>}
        {Object.keys(visual).some(relevant) && <button className="button" type="button"
          onClick={() => update(Object.fromEntries(Object.entries(visual).filter(([key]) => !relevant(key))))}>
          <RotateCcw />{usePalette ? "Rétablir la palette" : "Rétablir l’élément"}
        </button>}
        <button className="ed-view-file" type="button"
          onClick={() => openFile(page.index, usePalette ? undefined : locate(page, visual, active))}>
          <CodeXml />{usePalette ? "Ouvrir le fichier HTML" : "Voir dans le fichier HTML"}
        </button>
        </>}
      </div>
    </div>
  </div>;
}
