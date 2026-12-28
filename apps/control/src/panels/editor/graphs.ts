import { Parser } from "htmlparser2";
import { parseTrend, type Trend } from "../../../../../packages/core/src/trends.js";

export type Plot = { start: number; end: number; spec: Trend };
export function chartMarkup(spec: Trend) {
  const title = spec.label.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  return '<milk-trend table="' + spec.table + '" column="' + spec.column + '" label="' + title +
    '" points="' + spec.points + '" format="' + spec.format + '" tone="' + spec.tone + '"></milk-trend>';
}

// Locate positions on the HTML after visual edits. Do not reserialize the page,
// or replace a tag if the author added custom attributes or fallback content.
export function chartLayout(html: string) {
  const plots: Plot[] = [];
  let ignored = 0, sdk = false;
  let main = -1, body = -1, mainStart = -1, bodyStart = -1;
  let item: Omit<Plot, "end"> | undefined;
  const parser = new Parser({
    onopentag(name, attrs) {
      if (name === "template" || name === "noscript" || name === "svg") ignored++;
      if (ignored) return;
      if (name === "script" && attrs.src === "/sdk.js") sdk = true;
      if (name === "main") mainStart = parser.endIndex + 1;
      if (name === "body") bodyStart = parser.endIndex + 1;
      if (name === "milk-trend") {
        const spec = parseTrend(attrs);
        item = spec && { spec, start: parser.startIndex };
      }
    },
    onclosetag(name, implied) {
      if (name === "template" || name === "noscript" || name === "svg") ignored = Math.max(0, ignored - 1);
      if (ignored || implied) return;
      if (name === "main") main = parser.startIndex;
      if (name === "body") body = parser.startIndex;
      if (name === "milk-trend" && item) {
        const end = parser.endIndex + 1;
        if (html.slice(item.start, end) === chartMarkup(item.spec)) plots.push({ ...item, end });
        item = undefined;
      }
    },
  });
  parser.end(html);
  return { plots, sdk, top: main >= 0 ? mainStart : bodyStart, bottom: main >= 0 ? main : body };
}
