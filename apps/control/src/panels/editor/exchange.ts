import type { AppImport } from "../../../../../packages/core/src/exchanges.js";
import { metricFormats, metricFormatter } from "../../../../../packages/core/src/trends.js";
import { exchangeStyle } from "../../../../../packages/sdk/src/exchange-style.js";

// Reproduce the generated layout with inert controls. The canvas only needs
// the declared signature. It never interprets the module nested in the card.
export function exchangeMock(host: HTMLElement, definition: AppImport) {
  const root = host.attachShadow({ mode: "open" });
  function add<K extends keyof HTMLElementTagNameMap>(tag: K, parent: ShadowRoot | HTMLElement, text = "") {
    const node = host.ownerDocument.createElement(tag);
    node.textContent = text;
    parent.append(node);
    return node;
  }
  add("style", root, exchangeStyle);
  const panel = add("section", root);
  add("h2", panel, (host.dataset.label || host.getAttribute("name") || "Échange").slice(0, 80));
  const content = add("div", panel);
  if (definition.type === "metric") {
    const format = metricFormats.find(f => f === host.dataset.format) ?? "number";
    add("strong", content, metricFormatter(format)(format === "cents" ? 8500 : 85));
  } else {
    for (const key of Object.keys(definition.fields).sort()) {
      const field = key.replaceAll("_", " ");
      const label = add("label", content, field[0].toUpperCase() + field.slice(1));
      const input = add("input", label);
      const type = definition.fields[key];
      input.type = type === "boolean" ? "checkbox" : type;
      input.disabled = true;
    }
  }
  const footer = add("footer", panel);
  add("span", footer, definition.type === "metric" ? "Valeur fictive" : "Maquette sans envoi");
  add("button", footer, definition.type === "metric" ? "Actualiser" : "Envoyer").disabled = true;
}
