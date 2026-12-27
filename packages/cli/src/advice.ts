import { posix } from "node:path";
import type { DeployInput, Files } from "../../core/src/index.js";

// The player runs a page in an opaque sandbox that only loads the app's own
// files. These problems show up as a blank page or a dead button, without an
// error the author would see. Warn before publishing; never block.
const served = /\.(?:html?|css|m?js|json|png|jpe?g|gif|webp|avif|svg|ico|woff2?|[ot]tf|mp[34]|webm|ogg|wasm)$/i;
const external = /^(?:https?:)?\/\//i;
const text = (data: string) => Buffer.from(data, "base64").toString("utf8");
// Keep offsets, so line numbers survive.
const blank = (value: string) => value.replace(/[^\n]/g, " ");
// As in a browser, an unclosed HTML comment runs to the end of the page.
const withoutNotes = (html: string) => html.replace(/<!--[^]*?(?:-->|$)/g, blank);
const withoutComments = (code: string) => code
  .replace(/\/\*[^]*?\*\//g, blank)
  .replace(/(^|[\s;,{}()])\/\/[^\n]*/g, (match, before: string) => before + blank(match.slice(before.length)));

function list(values: Iterable<string>) {
  const all = [...new Set(values)];
  return all.slice(0, 4).join(", ") + (all.length > 4 ? " and " + (all.length - 4) + " more" : "");
}

type Reference = { from: string; url: string };
const imports = /(?:\bfrom|\bimport)\s*\(?\s*["']((?:\.{0,2}\/|https?:)[^"'\n]+)["']/g;
const scripts = (page: string) => [...page.matchAll(/<script\b([^>]*)>([^]*?)<\/script>/gi)];

function references(assets: Files): Reference[] {
  const found: Reference[] = [];
  for (const [from, data] of Object.entries(assets)) {
    if (/\.html?$/i.test(from)) {
      const html = withoutNotes(text(data));
      for (const [, attributes, body] of scripts(html)) {
        const mapped = /\btype\s*=\s*["']?importmap/i.test(attributes) ? /:\s*"((?:\.{0,2}\/|https?:)[^"]+)"/g : imports;
        for (const match of withoutComments(body).matchAll(mapped)) found.push({ from, url: match[1] });
      }
      const page = html.replace(/(<script\b[^>]*>)[^]*?<\/script>/gi, "$1");
      for (const [tag, name] of page.matchAll(/<(script|link|img|source|video|audio|iframe)\b(?:"[^"]*"|'[^']*'|[^'">]){0,2000}>/gi)) {
        if (/^link$/i.test(name) && !/\brel\s*=\s*["']?[^"'>]*(?:stylesheet|icon|preload|manifest)/i.test(tag)) continue;
        const value = /\s(?:src|href)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(tag);
        const url = (value?.[1] ?? value?.[2] ?? value?.[3])?.trim();
        if (url) found.push({ from, url });
      }
    }
    if (/\.m?js$/i.test(from)) {
      for (const match of withoutComments(text(data)).matchAll(imports)) found.push({ from, url: match[1] });
    }
    if (/\.(?:css|html?)$/i.test(from)) {
      const css = /\.css$/i.test(from) ? text(data)
        : [...text(data).matchAll(/<style\b[^>]*>([^]*?)<\/style>/gi)].map(match => match[1]).join("\n");
      for (const match of css.replace(/\/\*[^]*?\*\//g, "").matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^\s"')]+))\s*\)|@import\s+["']([^"']+)["']/gi)) {
        found.push({ from, url: match[1] ?? match[2] ?? match[3] ?? match[4] });
      }
    }
  }
  return found.filter(({ url }) => url && !/^(?:#|data:|blob:|about:|javascript:)/i.test(url));
}

function loading(assets: Files, hidden: string[], frontend: string) {
  const absolute: string[] = [], remote: string[] = [], missing: string[] = [], renamed: string[] = [];
  const names = Object.keys(assets);
  for (const { from, url } of references(assets)) {
    if (url === "/sdk.js") continue;
    const at = from + " → " + url;
    if (external.test(url)) remote.push(at);
    else if (url.startsWith("/")) absolute.push(at);
    else {
      let path = url.replace(/[?#].*$/, "");
      try {
        path = decodeURIComponent(path);
      } catch { /* Keep a literal percent sign. */ }
      path = posix.join(posix.dirname(from), path).normalize("NFC");
      if (!path || path === "." || Object.hasOwn(assets, path)) continue;
      const other = names.find(name => name.toLowerCase() === path.toLowerCase());
      if (hidden.some(name => name.normalize("NFC") === frontend + "/" + path)) renamed.push(path);
      else missing.push(at + (other ? " (the file is named " + other + ")" : ""));
    }
  }
  const warnings: string[] = [];
  if (absolute.length) {
    warnings.push("The app is served below a path, so root-absolute URLs do not load: " + list(absolute) +
      ". Set base: \"./\" in vite.config and rebuild, or write relative URLs. Only /sdk.js stays absolute.");
  }
  if (remote.length) {
    warnings.push("Other websites are blocked in the player: " + list(remote) +
      ". Install the package and bundle it, or copy the script, style, font or image into the app.");
  }
  if (renamed.length) {
    warnings.push("The page loads files that are never published because their name is reserved for credentials or private data: " +
      list(renamed) + ". Rename them, for example tokens.css to theme.css.");
  }
  if (missing.length) warnings.push("The page loads files that are not in " + frontend + "/: " + list(missing) + ".");
  return warnings;
}

const outgoing = /<a\b[^>]{0,400}?\bhref\s*=\s*["'{`]*\s*(?:https?:|mailto:|tel:|\/|\.\.?\/|[\w-]+\.html)/gi;
const rules: { pattern: RegExp; advice: string }[] = [
  { pattern: /\b(?:localStorage|sessionStorage|indexedDB)\b|\bdocument\.cookie\b/g,
    advice: "Browser storage throws an error in the player. Keep state in memory, or save it in a personal table with milk.from()" },
  { pattern: /(?<![.\w$]|function\s+)(?:window\.)?(?:alert|confirm|prompt|print)\s*\(/g,
    advice: "alert, confirm, prompt and print do nothing in the player, and confirm returns false. Ask in the page, for example with a <dialog>" },
  { pattern: /\bonSubmit\s*=|\bonsubmit\s*=|addEventListener\(\s*["'`]submit["'`]/g,
    advice: "The player blocks form submission before this handler runs. Use a <button type=\"button\"> with a click handler and form.reportValidity()" },
  { pattern: /\bwindow\.open\s*\(|\btarget\s*=\s*["'{`]*_blank/g,
    advice: "New windows and tabs are blocked. Show the address as text to copy" },
  { pattern: outgoing,
    advice: "Leaving the page closes the app, including mailto and links to another page of the app. Use #anchors or views inside one page, and show outside addresses as text to copy" },
  { pattern: /(?<![\w$.])(?:window\.|document\.)?location(?:\.href)?\s*=(?!=)|\blocation\.(?:assign|replace|reload)\s*\(/g,
    advice: "Navigating or reloading closes the app. Render the next state, or use location.hash" },
  { pattern: /<a\b[^>]{0,400}\sdownload\b|\.download\s*=(?!=)|\bcreateObjectURL\s*\(/g,
    advice: "Downloads and blob: URLs are blocked. Show the text in a <textarea> to copy" },
  { pattern: /\bnavigator\.clipboard\b/g,
    advice: "navigator.clipboard is blocked. Select the text and call document.execCommand(\"copy\") from the click" },
  { pattern: /\bnew\s+(?:Shared)?Worker\s*\(|\bserviceWorker\b/g,
    advice: "Workers are blocked. Do the work in the page, in small steps" },
  { pattern: /=>\s*import\s*\(/g,
    advice: "The app's files answer 404 five minutes after the page opens, so a module loaded later fails. Import it at the start" },
  { pattern: /\bfetch\(\s*["'`](?:https?:|\/)|\bnew\s+(?:WebSocket|EventSource|XMLHttpRequest)\b/g,
    advice: "The page can only fetch its own files with relative URLs. Use milk.from() for data and a connection in milk.yaml for services" },
];
const code = /\.(?:html?|[cm]?[jt]sx?|vue|svelte)$/i;
// Tests and configuration do not run in the player, and third-party files
// are not the author's to change.
const support = /(?:^|\/)(?:tests?|__tests__|e2e|scripts|docs|vendor)\/|\.min\.|\.(?:test|spec|config|d)\.[cm]?[jt]sx?$|^milk\/client\.ts$/i;

function behaviour(source: Files) {
  const places = new Map<string, string[]>();
  for (const [path, data] of Object.entries(source)) {
    if (!code.test(path) || support.test(path)) continue;
    const content = withoutComments(/\.html?$/i.test(path) ? withoutNotes(text(data)) : text(data));
    for (const { pattern, advice } of rules) {
      for (const match of content.matchAll(pattern)) {
        // A project may define its own confirm() or print().
        const name = /(alert|confirm|prompt|print)\s*\($/.exec(match[0])?.[1];
        if (name && !match[0].startsWith("window.") &&
            new RegExp("\\b(?:function|const|let|var|import)\\b[^=;(\"']*\\b" + name + "\\b").test(content)) continue;
        const line = content.slice(0, match.index).split("\n").length;
        places.set(advice, [...places.get(advice) ?? [], path + ":" + line]);
      }
    }
  }
  return [...places].map(([advice, found]) => advice + ": " + list(found) + ".");
}

export function advise({ manifest, source, assets }: DeployInput, hidden: string[]) {
  const frontend = manifest.frontend.replace(/\/$/, "");
  const warnings = loading(assets, hidden, frontend);
  const pages = Object.keys(assets).filter(path => /\.html?$/i.test(path));
  const sdk = pages.some(path => /<script\b[^>]*\bsrc\s*=\s*["']?\/sdk\.js/i.test(text(assets[path])));
  const services = [manifest.services?.database && "the database", manifest.connections && "connections"].filter(Boolean);
  if (!sdk && services.length) {
    warnings.push("milk.yaml declares " + services.join(" and ") + ", but " + frontend +
      "/index.html does not load the SDK. Add <script src=\"/sdk.js\"></script> first in <head>.");
  }
  // Only files the app mentions: a stray README is harmless.
  const mentions = Object.entries({ ...source, ...assets }).filter(([path]) => code.test(path)).map(([, data]) => text(data));
  const refused = Object.keys(assets).filter(path => !served.test(path) && !/\.(?:map|d\.[cm]?ts)$/i.test(path) &&
    mentions.some(content => content.includes(posix.basename(path))));
  if (refused.length) {
    warnings.push("The player answers 404 for these file types: " + list(refused) +
      ". It serves HTML, CSS, JavaScript, JSON, images, fonts, audio, video and WebAssembly. Convert data to .json or a module.");
  }
  return [...warnings, ...behaviour(source)];
}
