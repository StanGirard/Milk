import { Parser } from "htmlparser2";
import { chartLayout } from "./graphs.js";
import type { Files } from "./project.js";

type Tag = { type: "tag"; name: string; attribs: Record<string, string>; children: Node[]; startIndex: number };
export type Node = Tag | { type: "text"; startIndex: number; endIndex: number; data: string };
export type Range = { start: number; end: number };
type Replacement = Range & { value: string };
export type Field = Range & { index: number; origin: number; parent: number; tag: string; text: string };
type Sheet = Range & { path: string; css: string; media?: string };
type Color = Range & { name: string; hex: string };
export type Page = {
  index: string;
  root: Node[];
  plotStarts: number[];
  fields: Field[];
  sheets: Sheet[];
  colors: Map<string, { name: string; count: number }>;
  inline: Map<number, Range & { style: string }>;
  palette: Map<Sheet, Color[]>;
};
export const textKey = (field: Field) => "text-" + field.index;
export const styleKey = (field: Field, rule: string) => "style-" + field.parent + "-" + rule;
export const colorKey = (hex: string) => "color-" + hex;
export const label = (field: Field, visual: Files) => visual[textKey(field)] ?? field.text;

// Resolve only local files inside the configured front-end directory.
export function localFile(index: string, href: string) {
  try {
    const path = decodeURIComponent(href.trim().split(/[?#]/)[0]).replace(/^(\.\/)+/, "");
    if (/[\\:\0]/.test(path) || path.split("/").some(part => !part || part === "." || part === "..")) return;
    return index.slice(0, index.lastIndexOf("/") + 1) + path;
  } catch { return; }
}

const escape = (raw: string) => raw.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

// Keep byte-for-byte copies of everything outside the edited source ranges.
// Positions returned for text nodes include the last character.
function replace(original: string, patches: Replacement[]) {
  let offset = 0;
  let output = "";
  for (const { start, end, value } of patches.sort((a, b) => a.start - b.start)) {
    output += original.slice(offset, start) + value;
    offset = end;
  }
  return output + original.slice(offset);
}

// Use the streaming tokenizer for both the source ranges and the inert
// outline, grouping adjacent decoded entities back into one text node.
function outline(html: string) {
  const root: Node[] = [];
  const parents: Tag[] = [];
  const inline: Page["inline"] = new Map();
  let current: (Range & { style: string }) | undefined;
  let budget = 12000;
  const children = () => parents.at(-1)?.children ?? root;
  const parser = new Parser({
    onattribute(name, style) {
      if (name === "style" && !current) current = { start: parser.startIndex, end: parser.endIndex, style };
    },
    onopentag(name, attribs) {
      if (--budget <= 0 || parents.length > 64) { budget = 0; parser.pause(); return; }
      const node: Tag = { type: "tag", name, attribs, children: [], startIndex: parser.startIndex };
      if (current) inline.set(node.startIndex, current);
      current = undefined;
      children().push(node);
      parents.push(node);
    },
    ontext(data) {
      const previous = children().at(-1);
      if (previous?.type === "text" && previous.endIndex + 1 === parser.startIndex) {
        previous.data += data;
        previous.endIndex = parser.endIndex;
      } else {
        if (--budget <= 0) { parser.pause(); return; }
        children().push({ type: "text", startIndex: parser.startIndex, endIndex: parser.endIndex, data });
      }
    },
    onclosetag() { parents.pop(); },
  });
  parser.end(html);
  if (budget > 0) return { root, inline };
}

export const validColor = (value: string) => /^#[0-9a-f]{6}$/i.test(value);

// Only plain solid colours. Ignore strings, imports, comments, selectors,
// functions (including data URLs) and text inside generated content.
function findColors(css: string): Color[] {
  const result: Color[] = [];
  let depth = 0;
  let offset = 0;
  for (const token of css.matchAll(/\/\*[\s\S]*?(?:\*\/|$)|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\\.|[();{}]/g)) {
    const part = token[0];
    if (part === "(") depth++;
    if (part === ")") depth = Math.max(0, depth - 1);
    if (depth || (part !== ";" && part !== "{" && part !== "}")) continue;
    const value = css.slice(offset, token.index);
    const match = part !== "{" && /^\s*(--[\w-]+|color|(?:background|border)(?:-color)?|fill|stroke)\s*:\s*(#[a-f\d]{3}(?:[a-f\d]{3})?)\s*(?:!\s*important\s*)?$/i.exec(value);
    if (match) {
      const start = offset + value.indexOf("#");
      const hex = match[2].length === 4 ? match[2].replace(/[\da-f]/gi, "$&$&") : match[2];
      result.push({ name: match[1], start, end: start + match[2].length, hex: hex.toLowerCase() });
      if (result.length >= 10000) return [];
    }
    offset = token.index + 1;
  }
  return result;
}

export function inspect(index: string, files: Files, editable: Set<string>): Page | undefined {
  const html = files[index];
  // Arbitrary files remain available in the text editor. Cap the work done
  // synchronously for a visual outline and for each subsequent repaint.
  if (!html || html.length > 1024 * 1024 || !editable.has(index)) return;
  const parsed = outline(html);
  if (!parsed) return;
  const { root, inline } = parsed;
  const page: Page = {
    index, root, plotStarts: html.includes("<milk-trend") ? chartLayout(html).plots.map(p => p.start) : [],
    fields: [], sheets: [], colors: new Map(), inline, palette: new Map(),
  };
  function addSheet(sheet: Sheet) {
    if (!editable.has(sheet.path) || sheet.css.length > 1024 * 1024) return;
    page.sheets.push(sheet);
    const colors = findColors(sheet.css);
    page.palette.set(sheet, colors);
    for (const { name, hex } of colors) {
      const entry = page.colors.get(hex);
      if (entry) {
        entry.count++;
        if (name.startsWith("--") && !entry.name.startsWith("--")) entry.name = name;
      } else page.colors.set(hex, { name, count: 1 });
    }
  }
  function collect(nodes: Node[], skip: boolean, parent?: Tag) {
    for (const node of nodes) {
      if (node.type === "tag" && node.name === "style") {
        const content = node.children[0];
        if (content?.type === "text") {
          addSheet({ path: index, css: content.data, start: content.startIndex, end: content.endIndex + 1,
            media: node.attribs.media });
        }
      } else if (node.type === "tag") {
        const { name, attribs } = node;
        if (name === "link" && attribs.rel?.toLowerCase() === "stylesheet") {
          const path = localFile(index, attribs.href ?? "");
          if (path && /\.css$/i.test(path) && Object.hasOwn(files, path) && !page.sheets.some(s => s.path === path)) {
            addSheet({ path, css: files[path], start: 0, end: files[path].length, media: attribs.media });
          }
        }
        // Cards are managed by Studio's Exchanges tab. Keep even custom
        // fallback text and inline card styles out of the visual changes.
        if (["milk-exchange", "milk-trend", "script", "template", "noscript", "iframe", "svg", "object", "textarea", "option"].includes(name)) continue;
        const hidden = skip || name === "head" || name === "title" || name === "dialog" ||
          Object.hasOwn(attribs, "hidden") || attribs["aria-hidden"] === "true";
        collect(node.children, hidden, node);
      } else if (!skip && node.type === "text" && parent) {
        const { startIndex: start, endIndex: last } = node;
        if (!node.data.trim() || html.slice(parent.startIndex + 1, parent.startIndex + parent.name.length + 1).toLowerCase() !== parent.name) continue;
        const raw = html.slice(start, last + 1);
        // Keep the author's surrounding indentation, including CRLF.
        const leading = raw.length - raw.trimStart().length;
        const trailing = raw.length - raw.trimEnd().length;
        page.fields.push({ index: page.fields.length, origin: start, parent: parent.startIndex, tag: parent.name,
          start: start + leading, end: last + 1 - trailing, text: node.data.slice(leading, node.data.length - trailing) });
      }
    }
  }
  collect(root, false);
  if (page.fields.length > 3000 || page.colors.size > 1000 || page.sheets.length > 64) return;
  return page;
}

const rules = ["color", "font-size", "font-weight", "margin-bottom", "text-align"] as const;
export type Rule = (typeof rules)[number];

function declaration(rule: Rule, value: string) {
  if (rule === "color") return validColor(value);
  if (rule === "font-weight") return value === "400" || value === "700";
  if (rule === "text-align") return ["left", "center", "right"].includes(value);
  return /^\d{1,3}px$/.test(value);
}

function updateStyle(style: string, rule: Rule, value: string) {
  // Avoid accumulating duplicate properties on repeated Studio edits.
  const append = (style && !style.trimEnd().endsWith(";") ? "; " : style ? " " : "") + rule + ": " + value + ";";
  if (/['"\\/*()]/.test(style)) return style + append;
  const property = new RegExp("(^|;)(\\s*" + rule + "\\s*:\\s*)[^;]*", "gi");
  if (!property.test(style)) return style + append;
  return style.replace(property, (_, before: string, name: string) => before + name + value);
}

export function elementStyle(page: Page, field: Field, visual: Files) {
  const inline = page.inline.get(field.parent);
  let style = inline?.style ?? "";
  for (const rule of rules) {
    const value = visual[styleKey(field, rule)];
    if (value && declaration(rule, value)) style = updateStyle(style, rule, value);
  }
  return style;
}

function restyle(page: Page, field: Field, visual: Files): Replacement | undefined {
  const inline = page.inline.get(field.parent);
  const style = elementStyle(page, field, visual);
  if (style === (inline?.style ?? "")) return;
  const after = field.parent + field.tag.length + 1;
  return { start: inline?.start ?? after, end: inline?.end ?? after,
    value: (inline ? "" : " ") + 'style="' + escape(style).replaceAll('"', "&quot;") + '"' };
}

export function stylesheet(page: Page, sheet: Sheet, visual: Files) {
  const patches: Replacement[] = [];
  for (const color of page.palette.get(sheet) ?? []) {
    const value = visual[colorKey(color.hex)];
    if (value && value !== color.hex && validColor(value)) patches.push({ ...color, value });
  }
  return patches.length ? replace(sheet.css, patches) : sheet.css;
}

function replacements(page: Page, visual: Files) {
  const patches: Replacement[] = [];
  const sheets: Files = {};
  const seen = new Set<number>();
  for (const field of page.fields) {
    const edited = label(field, visual);
    if (edited !== field.text) patches.push({ ...field, value: escape(edited) });
    if (seen.has(field.parent)) continue;
    seen.add(field.parent);
    const patch = restyle(page, field, visual);
    if (patch) patches.push(patch);
  }
  for (const sheet of page.sheets) {
    const css = stylesheet(page, sheet, visual);
    if (css === sheet.css) continue;
    if (sheet.path === page.index) patches.push({ ...sheet, value: css });
    else sheets[sheet.path] = css;
  }
  return { patches, sheets };
}

// Follow the selected text through all preceding HTML changes, including
// newly inserted style attributes and edited entities in earlier elements.
export function locate(page: Page, visual: Files, field: Field): Range {
  let start = field.start;
  let length = field.end - start;
  for (const patch of replacements(page, visual).patches) {
    if (patch.end <= field.start) start += patch.value.length - (patch.end - patch.start);
    else if (patch.start === field.start) length = patch.value.length;
  }
  return { start, end: start + length };
}

export function apply(page: Page, files: Files, visual: Files): Files {
  if (!Object.keys(visual).length) return files;
  const { patches, sheets } = replacements(page, visual);
  const output = { ...files, ...sheets };
  if (patches.length) output[page.index] = replace(files[page.index], patches);
  return output;
}
