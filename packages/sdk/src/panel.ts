import { tones } from "../../core/src/trends.js";

export type Block = {
  button: HTMLButtonElement;
  load(signal: AbortSignal): Promise<void>;
  clear(message: string): void;
};
export function element<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, part?: string) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (part) node.setAttribute("part", part);
  return node;
}

// Only package-owned templates reach innerHTML. App labels and all returned
// values are set as text or properties. The page owns layout and typography.
export function panel(host: HTMLElement, label: string, tone: keyof typeof tones, style: string,
  content: string, refresh?: () => void) {
  const root = host.shadowRoot ?? host.attachShadow({ mode: "open" });
  root.innerHTML = `<style>
    :host{display:block;min-width:0;color-scheme:inherit}
    *{box-sizing:border-box} [hidden]{display:none!important}
    section{--bg:var(--milk-surface,light-dark(#fff,#181a1f));--fg:var(--milk-text,light-dark(#19202c,#f4f4f5));
      --dim:var(--milk-muted,light-dark(#596579,#b3baca));--line:var(--milk-border,light-dark(#dde2ea,#393e49));
      --ink:var(--milk-accent,var(--hue));--tint:color-mix(in srgb,var(--ink) 7%,var(--bg));
      font:inherit;font-size:var(--milk-size,14px);line-height:1.45;color:var(--fg);text-align:left;
      background:var(--bg);padding:var(--milk-space,clamp(16px,2.4vw,25px));border:1px solid var(--line);
      border-radius:var(--milk-radius,16px);overflow-wrap:anywhere;min-width:0;height:100%}
    header,footer,.tools{display:flex;align-items:center;justify-content:space-between;gap:8px 14px;flex-wrap:wrap}
    h2,h3{font:inherit;font-weight:650;letter-spacing:-.025em;font-size:1.12em;margin:0}h2{flex:1 1 128px}
    button,input,select{min-height:40px;max-width:100%;border-radius:var(--milk-control-radius,9px);font:inherit;
      color:inherit;background:var(--bg);border:1px solid var(--line);padding:6px 12px}
    button{cursor:pointer;font-weight:550;letter-spacing:-.01em}button:hover:enabled{color:var(--ink);background:var(--tint)}
    button:disabled{opacity:.52;cursor:default}
    header button{font-size:.88em;color:var(--dim);display:flex;align-items:center;gap:7px;min-height:36px;padding:5px 10px}
    :focus-visible{outline:2px solid var(--ink);outline-offset:2px}
    output,footer,time,small{color:var(--dim);font-size:.92em}output:not(:empty){display:block;padding:12px 0 2px}
    output[data-error]{color:var(--milk-error,light-dark(#a33022,#fda696))}
    footer{margin-top:14px}table{width:100%;border-collapse:collapse;font:inherit;font-variant-numeric:tabular-nums}
    td,th{border-top:1px solid var(--line);padding:9px 0;text-align:left}th{font-weight:550;color:var(--dim)}
    @media(pointer:coarse){button,header button,select,input{min-height:44px}}
    ${style}
  </style>
  <section part="panel" aria-labelledby="heading">
    <header part="header"><h2 part="title" id="heading"></h2>
      <button part="refresh" type="button" aria-label="Actualiser">
        <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor"
          stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M14 6A6 6 0 1 0 14 10M14 2v4h-4"/></svg>
        <span>Actualiser</span>
      </button>
      <slot name="actions"></slot>
    </header>
    <output role="status" part="status"></output>${content}
  </section>`;
  function find<T extends Element = HTMLElement>(selector: string) { return root.querySelector<T>(selector)!; }
  find("section").style.setProperty("--hue", "light-dark(" + tones[tone] + ",color-mix(in srgb," + tones[tone] + " 44%,white))");
  find("h2").textContent = label;
  const button = find<HTMLButtonElement>("header button");
  const status = find("output");
  button.hidden = !refresh;
  button.onclick = refresh ?? null;
  return { root, find, button, status };
}
