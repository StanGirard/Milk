import { Parser } from "htmlparser2";
import { BlockError, kit, registryRevision, selectBlocks } from "./catalog.js";

// Keep the original document byte for byte except at the insertion site.
// Tags in comments, scripts and inert templates do not count as imports.
export function addHead(html: string, styles: string[] = []) {
  let sdk = false, ignored = 0, head: number | undefined, root = 0;
  const links = new Set<string>();
  const parser = new Parser({
    onprocessinginstruction(name) { if (name.toLowerCase() === "!doctype") root = parser.endIndex + 1; },
    onopentag(name, attrs) {
      if (name === "template" || name === "noscript") ignored++;
      if (ignored) return;
      if (name === "html") root = parser.endIndex + 1;
      if (name === "head") head ??= parser.endIndex + 1;
      if (name === "script" && attrs.src === "/sdk.js") sdk = true;
      if (name === "link" && /\bstylesheet\b/i.test(attrs.rel) && attrs.href) {
        links.add(attrs.href.replace(/^\.\//, "").split(/[?#]/)[0]);
      }
    },
    onclosetag(name) { if (name === "template" || name === "noscript") ignored--; },
  });
  parser.end(html);
  const tags = sdk ? [] : ['<script src="/sdk.js"></script>'];
  for (const style of styles) {
    if (!links.has(style)) tags.push('<link rel="stylesheet" href="./' + style + '">');
  }
  if (!tags.length) return html;
  const pos = head ?? root;
  return html.slice(0, pos) + "\n" + tags.join("\n") + "\n" + html.slice(pos);
}

export type InstallInput = { names: string[]; revision?: string; target: string; compiled: boolean };
export function planBlocks({ names, target, revision, compiled }: InstallInput, read: (path: string) => string | undefined) {
  const { tags, items } = selectBlocks(names, revision);
  const writes = new Map<string, string>();
  const preserved: string[] = [], unchanged: string[] = [], styles: string[] = [], imports: string[] = [];
  const copy = (file: string, content: string) => {
    const path = target + "/milk-ui/" + file;
    const existing = read(path);
    if (existing === undefined) writes.set(path, content);
    else if (existing === content) unchanged.push(path);
    else preserved.push(path);
  };
  if (items.length) copy("LICENSE.txt", kit.license);
  for (const item of items) {
    for (const { file, content } of item.files) {
      copy(file, content);
      if (file.endsWith(".css")) styles.push("milk-ui/" + file);
    }
    const fn = item.name.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
    imports.push('import { ' + fn + ' } from "./milk-ui/' + item.name + '.js"');
  }
  if (compiled) {
    for (const file of styles) imports.push('import "./' + file + '"');
  } else {
    const index = target + "/index.html";
    const html = read(index);
    if (html === undefined) throw new BlockError("MISSING_INDEX", "Create " + index + " before adding blocks.");
    const next = addHead(html, styles);
    if (html !== next) writes.set(index, next);
  }
  return {
    writes, metadata: { registryRevision, target, added: [...writes.keys()], preserved, unchanged, imports,
      elements: tags.map(t => t.example), next: compiled
        ? "Use the imports in your src entry. Include /sdk.js once via @milk/vite or index.html. Rebuild before checking."
        : "Use the imports in a module beside index.html. Insert the connected elements in the page with your own table and column names." },
  };
}
