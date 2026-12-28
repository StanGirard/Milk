import { Parser } from "htmlparser2";
import { AppAliasSchema, type AppImport, type Input } from "../../../../packages/core/src/index.js";
import { metricFormats, type MetricFormat } from "../../../../packages/core/src/trends.js";
import type { baseForDraft } from "./drafts.js";
import { fail } from "./errors.js";

type Base = Awaited<ReturnType<typeof baseForDraft>>;
type Card = { name: string; label: string; format?: MetricFormat; start: number; end: number };

// Work only on a directly served page. Use source positions so a new card
// does not serialize the rest of the document (including comments and JS).
function inspect(base: Base) {
  const path = base.manifest.frontend.replace(/\/$/, "") + "/index.html";
  const source = base.source[path];
  let page = "", insert = -1, sdk = false;
  const cards: Card[] = [];
  if (source && source === base.assets["index.html"]) {
    page = Buffer.from(source, "base64").toString("utf8");
    let opening: Omit<Card, "end"> | undefined;
    let main = -1, body = -1, inert = 0;
    const parser = new Parser({
      onopentag(tag, attrs) {
        if (tag === "template" || tag === "noscript") inert++;
        if (inert) return;
        if (tag === "script" && attrs.src === "/sdk.js" && !Object.hasOwn(attrs, "async")) sdk = true;
        if (tag === "milk-exchange" && AppAliasSchema.safeParse(attrs.name).success) {
          const format = metricFormats.find(f => f === attrs["data-format"]);
          opening = { name: attrs.name, label: (attrs["data-label"] ?? "").slice(0, 80),
            ...(format && { format }), start: parser.startIndex };
        }
      },
      onclosetag(tag, implied) {
        if (tag === "template" || tag === "noscript") inert = Math.max(0, inert - 1);
        if (inert || implied) return;
        if (tag === "main") main = parser.startIndex;
        if (tag === "body") body = parser.startIndex;
        if (tag === "milk-exchange" && opening) {
          cards.push({ ...opening, end: parser.endIndex + 1 });
          opening = undefined;
        }
      },
    });
    parser.end(page);
    if (sdk && Buffer.from(page).toString("base64") === source) insert = main < 0 ? body : main;
  }
  return { path, page, insert, cards };
}

export function exchangeLayout(base: Base) {
  const { insert, cards } = inspect(base);
  return { direct: insert >= 0, cards: cards.map(({ name, label, format }) => ({ name, label, ...(format && { format }) })) };
}

export function applyCard(base: Base, action: NonNullable<Input<"createDraft">["importAction"]>) {
  const { card, name, definition } = action;
  const old = base.manifest.services?.imports?.[name];
  if (card === undefined && definition && (!old || (old.type === definition.type &&
      (old.type === "metric" || JSON.stringify(old.fields) === JSON.stringify("fields" in definition && definition.fields)) &&
      old.interactive === definition.interactive))) return;
  const { page, path, insert, cards } = inspect(base);
  const items = cards.filter(entry => entry.name === name);
  const item = items[0];
  const label = card === undefined && definition?.interactive ? item?.label : card;
  if (!item && !label) return;
  if (item && (!old || items.length !== 1 ||
      page.slice(item.start, item.end) !== markup(name, old, item.label, item.format))) {
    // Authors own their code, including any manual edits to a generated card.
    fail(409, "APP_CARD_CHANGED", "Check the customized card before replacing it.");
  }
  if (label && (!definition?.interactive || insert < 0)) {
    fail(400, "APP_CARD_UNAVAILABLE", "Choose direct HTML with the Milk SDK and an interactive operation.");
  }
  const format = card === undefined ? item?.format : action.format;
  const next = label && definition ? markup(name, definition, label, format) : "";
  const result = item ? page.slice(0, item.start) + next + page.slice(item.end) :
    page.slice(0, insert) + next + "\n" + page.slice(insert);
  base.source[path] = base.assets["index.html"] = Buffer.from(result).toString("base64");
}

// An ordinary module in the project's HTML, with one public SDK call and
// no provider IDs. Only validated identifiers and field types enter JS.
// The user-facing title stays in a quoted attribute, then in textContent.
function markup(name: string, operation: AppImport, title: string, format?: MetricFormat) {
  const label = title.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const unit = operation.type === "metric" && format && format !== "number" ? ' data-format="' + format + '"' : "";
  const body = operation.type === "metric" ? metric(name, format) : command(name, operation.fields);
  return `<milk-exchange name="${name}" data-label="${label}"${unit}>
  <script type="module">
    const host = document.querySelector('milk-exchange[name="${name}"]');
    const root = host.attachShadow({ mode: "open" });
    function add(tag, text = "", parent = root) {
      const node = document.createElement(tag);
      node.textContent = text;
      parent.append(node);
      return node;
    }
    add("style", \`
      :host { display:block; min-width:0; margin:22px 0; grid-column:1/-1; color-scheme:light; }
      section { font:500 15px/1.45 system-ui,sans-serif; text-align:left; color:#152951; background:#fff;
        border:1px solid #cad6ef; border-radius:18px; padding:clamp(16px,3vw,26px); overflow-wrap:anywhere; }
      h2 { font:700 19px/1.3 system-ui,sans-serif; margin:0; letter-spacing:-.02em; }
      strong { font-size:clamp(30px,5vw,46px); font-weight:700; font-variant-numeric:tabular-nums; letter-spacing:-.045em; }
      footer { margin-top:16px; display:flex; flex-wrap:wrap; gap:12px; align-items:center; justify-content:space-between; }
      span { font-size:14px; color:#43567c; }
      div { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(215px,100%),1fr)); gap:14px; margin-top:16px; }
      label { display:grid; align-content:start; gap:5px; font-size:14px; font-weight:650; }
      input,button { font:inherit; font-size:16px; min-height:44px; padding:9px 14px; border-radius:10px; box-sizing:border-box; }
      input { width:100%; min-width:0; color:#122551; border:1px solid #8b9bb8; background:#fff; }
      input[type=checkbox] { width:24px; accent-color:#1646ae; margin:0; }
      button { font-weight:650; color:#fff; background:#153f9d; border:none; cursor:pointer; }
      button:hover { background:#002774; } :disabled { opacity:.65; cursor:default; }
      :focus-visible { outline:3px solid #215bc9; outline-offset:3px; }
    \`);
    const panel = add("section");
    const title = add("h2", host.dataset.label, panel);
    title.id = "heading";
    panel.setAttribute("aria-labelledby", title.id);
    const content = add("div", "", panel);
    const footer = add("footer", "", panel);
    const note = add("span", "", footer);
    note.setAttribute("role", "status");
    const button = add("button", "", footer);
    button.type = "button";
    function problem(err) {
      if (err.code === "APP_RATE_LIMIT") return "Trop de demandes. Réessayez plus tard.";
      if (err.code === "APP_FIXTURE_MISSING" || err.code === "APP_FIXTURE_INVALID") return "Exemple à configurer dans le Studio.";
      if (["APP_MODE","APP_NOT_CONNECTED","APP_CONTRACT_CHANGED","FORBIDDEN"].includes(err.code)) return "Échange indisponible. Vérifiez les accès dans le Studio.";
      return "Échec de l’échange. Réessayez.";
    }
${body}
  </script>
</milk-exchange>`;
}

function metric(name: string, format: MetricFormat = "number") {
  const options = format === "eur" || format === "cents"
    ? '{ style: "currency", currency: "EUR" }' : "{ maximumFractionDigits: 8 }";
  const amount = format === "cents" ? "result.value / 100" : "result.value";
  return `    const value = add("strong", "—", content);
    button.textContent = "Actualiser";
    async function refresh() {
      button.disabled = true;
      note.textContent = "Chargement…";
      try {
        const result = await milk.apps.call("${name}");
        value.textContent = new Intl.NumberFormat("fr-FR", ${options}).format(${amount})${format === "percent" ? ' + " %"' : ""};
        note.textContent = result.simulated ? "Valeur d’exemple" : "Actualisé à " + new Date().toLocaleTimeString("fr-FR");
      } catch (err) {
        value.textContent = "—";
        note.textContent = problem(err);
      } finally {
        button.disabled = false;
      }
    }
    button.onclick = refresh;
    refresh();`;
}

function command(name: string, fields: Record<string, string>) {
  const entries = Object.entries(fields).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  return `    const inputs = new Map();
    const fields = ${JSON.stringify(entries)};
    for (const [key, type] of fields) {
      const caption = key.replaceAll("_", " ");
      const label = add("label", caption[0].toUpperCase() + caption.slice(1), content);
      const input = add("input", "", label);
      input.name = key;
      input.type = type === "boolean" ? "checkbox" : type;
      input.required = type !== "boolean";
      if (type === "number") input.step = "any";
      if (type === "text") input.maxLength = 4096;
      inputs.set(key, input);
    }
    let submission, sent = false;
    note.textContent = "Envoi sur confirmation";
    button.textContent = "Envoyer";
    button.onclick = async () => {
      if (sent) {
        for (const input of inputs.values()) {
          input.disabled = input.checked = false;
          input.value = "";
        }
        note.textContent = "";
        button.textContent = "Envoyer";
        sent = false;
        submission = undefined;
        inputs.values().next().value.focus();
        return;
      }
      const payload = {};
      for (const [key, input] of inputs) {
        if (!input.reportValidity()) return;
        payload[key] = input.type === "checkbox" ? input.checked : input.type === "number" ? input.valueAsNumber : input.value;
      }
      const snapshot = JSON.stringify(payload);
      if (submission?.snapshot !== snapshot) submission = { snapshot, id: crypto.randomUUID() };
      button.disabled = true;
      for (const input of inputs.values()) input.disabled = true;
      note.textContent = "Envoi…";
      try {
        const receipt = await milk.apps.call("${name}", payload, { idempotencyKey: submission.id });
        note.textContent = receipt.simulated ? "Envoi simulé · aucune donnée transmise" : "Envoi confirmé · " + receipt.id.slice(0, 8);
        button.textContent = "Nouvelle saisie";
        sent = true;
      } catch (err) {
        note.textContent = problem(err);
        button.textContent = "Réessayer";
        for (const input of inputs.values()) input.disabled = false;
      } finally {
        button.disabled = false;
      }
    };`;
}
