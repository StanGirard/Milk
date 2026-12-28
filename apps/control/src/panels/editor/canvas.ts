import type { AppImport } from "../../../../../packages/core/src/exchanges.js";
import { parseTrend } from "../../../../../packages/core/src/trends.js";
import { trendView } from "../../../../../packages/sdk/src/trend.js";
import { elementStyle, label, localFile, stylesheet, type Field, type Node, type Page } from "./design.js";
import { exchangeMock } from "./exchange.js";
import type { Files } from "./project.js";

// The frame contains a trusted, fixed skeleton. Its sandbox grants the editor
// DOM access but no script execution. Never use application HTML as srcdoc.
export const skeleton = `<!doctype html><html lang="fr"><head>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="no-referrer">
<title>Maquette statique</title>
</head><body></body></html>`;

const tags = new Set([
  "html", "body", "main", "section", "header", "nav", "footer", "article", "aside", "div", "p", "span", "a", "small",
  "b", "s", "i", "u", "em", "strong", "h1", "h2", "h3", "h4", "h5", "h6", "mark", "del", "sub", "sup", "time",
  "address", "blockquote", "q", "hr", "br", "code", "pre", "kbd", "details", "summary", "img", "figure", "figcaption",
  "picture", "label", "fieldset", "legend", "button", "input", "select", "option", "textarea", "output", "form",
  "dl", "dt", "dd", "ul", "li", "ol", "table", "caption", "thead", "tbody", "tfoot", "tr", "th", "td",
]);
const svgTags = new Set(["svg", "path", "g", "line", "rect", "polyline", "polygon", "ellipse", "circle", "text", "tspan",
  "defs", "lineargradient", "radialgradient", "stop", "pattern", "clippath", "mask"]);
const svgCase: Record<string, string> = {
  lineargradient: "linearGradient", radialgradient: "radialGradient", clippath: "clipPath",
  viewbox: "viewBox", preserveaspectratio: "preserveAspectRatio", patternunits: "patternUnits",
  patterntransform: "patternTransform", gradientunits: "gradientUnits",
};
const svgAttrs = new Set(["viewbox", "preserveaspectratio", "fill", "fill-rule", "opacity", "fill-opacity", "stroke",
  "stroke-width", "stroke-linecap", "stroke-linejoin", "stroke-opacity", "stroke-dasharray", "d", "clip-path",
  "x", "y", "x1", "y1", "x2", "y2", "rx", "ry", "cx", "cy", "r", "points", "patternunits", "patterntransform",
  "gradientunits", "transform", "stop-color", "stop-opacity", "offset", "text-anchor"]);
const safe = new Set(["class", "id", "style", "lang", "dir", "hidden", "width", "height", "alt", "placeholder",
  "colspan", "rowspan", "open", "checked", "selected", "rows", "cols", "aria-pressed", "aria-current", "aria-expanded"]);
const decorations = `
*, *::before, *::after { animation: none !important; transition: none !important; }
input, textarea, select { pointer-events: none !important; }
/* Give the page's own grid rules precedence, as in the actual shadow hosts. */
:where([data-milk-card]) { display: grid; margin: 22px 0; grid-column: 1 / -1; }
[data-milk-card] {
  min-width: 0; gap: 5px;
  background: #f5f8ff; border: 1px dashed #8499c3; border-radius: 16px; padding: 18px;
  overflow-wrap: anywhere; color: #172f5b; font: 650 18px/1.35 system-ui, sans-serif; text-align: left;
}
[data-milk-card]::after {
  display: block; content: "Échange · À essayer dans le brouillon";
  font: 500 14px/1.4 system-ui, sans-serif; color: #465f8a;
}
[data-milk-choice] { cursor: pointer !important; }
[data-milk-choice]:hover { outline: 1.5px dashed #214fc6 !important; outline-offset: 3px !important; }
[data-milk-selection] { outline: 2px solid #214fc6 !important; outline-offset: 3px !important;
  box-shadow: 0 0 0 3px #fff9, 0 0 0 6px #fff9 !important; }
`;

// Do not even initiate stylesheet, font or background image requests.
// Keep simple SVG paint servers from this document. The frame CSP remains
// authoritative for every URL, including browser-specific CSS syntax.
export function offlineCss(value: string) {
  return value.replace(/\\|@import\b|url\(\s*#[a-z0-9_-]+\s*\)|(?:url|image-set|image|src)\s*\(/gi,
    token => token.includes("#") ? token : token === "\\" ? "\ufffd" :
      token.startsWith("@") ? "@milk-disabled" : "milk-disabled-" + token);
}

function image(path: string, source: Files) {
  const match = /\.(png|jpe?g|gif|webp|svg)$/i.exec(path);
  if (!match || !Object.hasOwn(source, path)) return;
  const mime = match[1].toLowerCase().replace(/^jpg$/, "jpeg").replace(/^svg$/, "svg+xml");
  return "data:image/" + mime + ";base64," + source[path];
}

export type Format = { color: string; size: number; margin: number; bold: boolean; align: string };
export const plain: Format = { color: "#162345", size: 16, margin: 0, bold: false, align: "left" };

function format(style: CSSStyleDeclaration): Format {
  const rgb = style.color.match(/^rgba?\((\d+),\s*(\d+),\s*(\d+)/);
  return {
    color: rgb ? "#" + rgb.slice(1).map(v => Number(v).toString(16).padStart(2, "0")).join("") : plain.color,
    size: Math.round(parseFloat(style.fontSize)) || 16,
    margin: Math.round(parseFloat(style.marginBottom)) || 0,
    bold: Number(style.fontWeight) >= 600,
    align: ["left", "center", "right"].includes(style.textAlign) ? style.textAlign : "left",
  };
}

// Copy a small vocabulary of presentational nodes, never executable markup,
// navigable URLs, IDs on forms that can shadow DOM properties or event handlers.
export function mountCanvas(doc: Document, page: Page, source: Files, pick: (field: Field) => void,
  selectPlot: (index: number) => void, imports?: Record<string, AppImport>) {
  const fields = new Map(page.fields.map(f => [f.origin, f]));
  const plots = new Map<number, HTMLElement>();
  const texts = new Map<Field, { text: Text; before: string; after: string }>();
  const targets = new Map<Element, Field>();
  const styles = page.sheets.map(sheet => {
    const style = doc.createElement("style");
    if (sheet.media) style.media = sheet.media;
    doc.head.append(style);
    return style;
  });
  const marks = doc.createElement("style");
  marks.textContent = decorations;
  doc.head.append(marks);
  // Keep the host selector intact so a page's grid and ordering still apply.
  // The trusted skeleton has an empty element registry and no executable scripts.
  function placeholder(name: "milk-trend" | "milk-exchange", attrs: Record<string, string>) {
    const host = doc.createElement(name);
    for (const key of ["name", "table", "column", "label", "tone", "format", "points", "class", "id", "data-label", "data-format"]) {
      if (Object.hasOwn(attrs, key)) host.setAttribute(key, attrs[key]);
    }
    if (attrs.style) host.setAttribute("style", offlineCss(attrs.style));
    return host;
  }
  let trends = 0, exchanges = 0;
  function paint(current: Element, nodes: Node[], svg = false) {
    for (const node of nodes) {
      if (node.type === "text") {
        const field = fields.get(node.startIndex ?? -1);
        const text = doc.createTextNode(node.data);
        current.append(text);
        if (field) {
          const before = node.data.slice(0, field.start - field.origin);
          const after = node.data.slice(before.length + field.text.length);
          texts.set(field, { text, before, after });
          if (!targets.has(current)) targets.set(current, field);
          current.setAttribute("data-milk-choice", "");
        }
        continue;
      }
      if (node.type !== "tag") continue;
      const { name, attribs } = node;
      if (!svg && name === "milk-trend") {
        const spec = parseTrend(attribs);
        if (!spec || ++trends > 32) continue;
        const card = placeholder(name, attribs);
        // A text edit can shift source offsets, but does not reorder charts.
        const index = page.plotStarts.indexOf(node.startIndex);
        if (index >= 0) {
          plots.set(index, card);
          card.setAttribute("data-milk-plot", String(index));
          card.setAttribute("data-milk-choice", "");
        }
        current.append(card);
        const sample = [27, 38, 29, 42, 48, 41, 47, 59, 56, 64, 71, 66, 75, 85].slice(-spec.points);
        trendView(card, spec).show(sample.map((value, i) => ({
          value: spec.format === "cents" ? value * 100 : value, time: new Date(2026, 0, i + 1, 8),
        })), "Exemple de tracé · données fictives");
        continue;
      }
      if (!svg && name === "milk-exchange") {
        const card = placeholder(name, attribs);
        const definition = imports && Object.hasOwn(imports, attribs.name) ? imports[attribs.name] : undefined;
        if (definition?.interactive && ++exchanges <= 32) exchangeMock(card, definition);
        else {
          card.setAttribute("data-milk-card", "");
          card.textContent = (attribs["data-label"] || attribs.name || "Échange entre applications").slice(0, 80);
        }
        current.append(card);
        continue;
      }
      const vector = svg || name === "svg";
      if (!(vector ? svgTags : tags).has(name)) continue;
      const root = name === "html" || name === "body";
      const child = name === "html" ? doc.documentElement : name === "body" ? doc.body : vector
        ? doc.createElementNS("http://www.w3.org/2000/svg", svgCase[name] ?? name)
        : doc.createElement(name);
      for (const [k, value] of Object.entries(attribs)) {
        if (safe.has(k) || (vector && svgAttrs.has(k)) || /^data-(?!milk-)[a-z0-9_-]+$/.test(k))
          child.setAttribute(vector ? svgCase[k] ?? k : k, vector || k === "style" ? offlineCss(value) : value);
      }
      if (name === "img" && attribs.src) {
        const path = localFile(page.index, attribs.src);
        const url = path && image(path, source);
        if (url) child.setAttribute("src", url);
      }
      if (name === "button") child.setAttribute("type", "button");
      if (["button", "summary", "input", "textarea", "select"].includes(name)) child.setAttribute("tabindex", "-1");
      if (["input", "textarea", "select"].includes(name)) child.setAttribute("disabled", "");
      if (!root) current.append(child);
      paint(root ? doc.body : child, node.children, vector);
    }
  }
  paint(doc.body, page.root);
  const pickText = (event: MouseEvent) => {
    event.preventDefault();
    let target: Element | null = event.target as Element;
    while (target) {
      const plot = target.getAttribute("data-milk-plot");
      if (plot !== null) return selectPlot(Number(plot));
      const match = targets.get(target);
      if (match) return pick(match);
      target = target.parentElement;
    }
  };
  doc.addEventListener("click", pickText, true);

  let selected: Field | undefined;
  return {
    refresh(visual: Files, active: Field | undefined, plot?: number) {
      for (const [index, card] of plots) card.toggleAttribute("data-milk-selection", index === plot);
      page.sheets.forEach((s, i) => {
        const css = offlineCss(stylesheet(page, s, visual));
        if (styles[i].textContent !== css) styles[i].textContent = css;
      });
      for (const [field, { text, before, after }] of texts) {
        const next = before + label(field, visual) + after;
        const el = text.parentElement!;
        if (text.data !== next) text.data = next;
        const css = offlineCss(elementStyle(page, field, visual));
        if (css !== (el.getAttribute("style") ?? "")) el.setAttribute("style", css);
        el.toggleAttribute("data-milk-selection", active?.parent === field.parent);
      }
      const target = active && texts.get(active)?.text.parentElement;
      if (!target || !doc.defaultView) return plain;
      if (selected !== active) target.scrollIntoView({ block: "nearest", inline: "nearest" });
      selected = active;
      return format(doc.defaultView.getComputedStyle(target));
    },
    remove() {
      doc.removeEventListener("click", pickText, true);
      doc.body.replaceChildren();
      for (const node of [doc.documentElement, doc.body]) {
        for (const attribute of node.getAttributeNames()) if (attribute !== "lang") node.removeAttribute(attribute);
      }
      styles.forEach(style => style.remove());
      marks.remove();
    },
  };
}
