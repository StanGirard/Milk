import type { Documents } from "../../core/src/trends.js";
import type { MilkClient } from "./client.js";
import { element, panel, type Block } from "./panel.js";

type FileInfo = Awaited<ReturnType<MilkClient["storage"]["upload"]>>;

export function documentView(host: HTMLElement, spec: Documents, client: MilkClient,
  refresh: () => void, lifetime: AbortSignal): Block {
  const { find, status, button } = panel(host, spec.label, spec.tone, `
    ul{list-style:none;padding:0;margin:15px 0 0}li{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;
      padding:12px 0;border-top:1px solid var(--line);gap:10px}li div{flex:1 1 11em;min-width:0}small{display:block}
    .upload{margin-top:14px}.upload button{background:var(--ink);color:var(--bg);border:none}.upload input{min-width:0;flex:1 1 180px}
    input::file-selector-button{color:inherit;background:none;border:none;font:inherit;cursor:pointer}
    img,pre{display:block;max-height:300px;max-width:100%;margin:12px auto}pre{overflow:auto;white-space:pre-wrap}
    figure{margin:14px 0 0;background:var(--tint);padding:12px;border-radius:10px}
  `, `
    <small></small>
    <div part="toolbar" class="upload tools" hidden>
      <input type="file" aria-label="Choisir un fichier" disabled>
      <button type="button" disabled>Importer</button>
    </div>
    <figure part="preview" hidden><button type="button">Fermer l’aperçu</button><div></div></figure>
    <ul></ul>
    <footer hidden><button type="button">Précédent</button><button type="button">Suivant</button></footer>
  `, refresh);
  const input = find<HTMLInputElement>("input"), send = find<HTMLButtonElement>(".upload button");
  const list = find("ul"), preview = find("figure"), content = find("figure div");
  const prev = find<HTMLButtonElement>("footer button"), next = find<HTMLButtonElement>("footer button:last-child");
  const scope = spec.visibility === "personal" ? "Espace personnel" : "Partagé avec l’équipe";
  find("small").textContent = scope + (spec.upload ? " · 5 Mo maximum par fichier" : "");
  const pages: (string | undefined)[] = [undefined];
  let uploading = false, last = "", generation = 0, selected: HTMLButtonElement | undefined;
  const close = () => { generation++; preview.hidden = true; content.replaceChildren(); };
  find("figure button").onclick = () => { close(); selected?.focus(); };
  prev.onclick = () => { if (pages.length > 1) pages.pop(); refresh(); };
  next.onclick = () => { pages.push(last); refresh(); };
  function clear(message: string) {
    close();
    selected = undefined;
    list.replaceChildren();
    find("footer").hidden = find(".upload").hidden = true;
    input.disabled = send.disabled = true;
    status.textContent = message;
  }
  async function allowed() {
    const { storage } = await client.services.status();
    if (storage !== spec.visibility) {
      if (!lifetime.aborted) clear(storage === "off" ? "Le stockage n’est pas activé." :
        "La visibilité du stockage ne correspond pas à cet espace. Import désactivé.");
      return false;
    }
    return !lifetime.aborted;
  }
  input.onchange = () => { send.disabled = !input.files?.length || uploading; };
  send.onclick = async () => {
    const file = input.files?.[0];
    if (!spec.upload || !file || uploading) return;
    uploading = input.disabled = send.disabled = true;
    status.textContent = "Import en cours…";
    try {
      if (!await allowed()) return;
      const uploaded = await client.storage.upload(file);
      if (lifetime.aborted) return;
      input.value = "";
      pages.length = 1;
      host.dispatchEvent(new CustomEvent("milk-upload", { bubbles: true, composed: true, detail: uploaded }));
      refresh();
    } catch (reason) {
      if (lifetime.aborted) return;
      const code = reason instanceof Error && "code" in reason ? reason.code : "";
      status.textContent = code === "FILE_TOO_LARGE" ? "Ce fichier dépasse 5 Mo." :
        code === "STORAGE_FULL" ? "L’espace de stockage est plein." :
        code === "INVALID_FILE" ? "Fichier vide ou format non pris en charge." :
        "Import non confirmé. Actualisez la liste avant de réessayer.";
    } finally {
      uploading = false;
      input.disabled = find(".upload").hidden;
      send.disabled = input.disabled || !input.files?.length;
    }
  };
  async function open(file: FileInfo, trigger: HTMLButtonElement) {
    close();
    selected = trigger;
    const pending = generation;
    preview.hidden = false;
    find("figure button").focus();
    content.textContent = "Chargement…";
    const current = () => pending === generation && !lifetime.aborted;
    try {
      if (file.type.startsWith("image/")) {
        const image = element("img");
        image.alt = file.name;
        image.src = await client.storage.image(file.id);
        await image.decode();
        if (current()) content.replaceChildren(image);
      } else {
        const blob = await client.storage.download(file.id);
        const text = await blob.slice(0, 65536).text();
        if (current()) content.replaceChildren(element("pre", text + (blob.size > 65536 ? "\n… (extrait)" : "")));
      }
    } catch {
      if (current()) content.textContent = "Aperçu indisponible.";
    }
  }
  function entry(file: FileInfo) {
    const li = element("li", undefined, "row"), info = element("div", file.name);
    info.append(element("small", Math.ceil(file.size / 1024) + " Ko · " + new Date(file.createdAt).toLocaleDateString("fr-FR")));
    li.append(info);
    function control(text: string) {
      const action = element("button", text, "action");
      action.type = "button";
      action.setAttribute("aria-label", text + " · " + file.name);
      li.append(action);
      return action;
    }
    if (/^(image\/|text\/|application\/json$)/.test(file.type)) {
      const action = control("Aperçu");
      action.onclick = () => void open(file, action);
    }
    if (spec.selectable) control("Choisir").onclick = () => {
      host.dispatchEvent(new CustomEvent("milk-file", { detail: { ...file }, bubbles: true, composed: true }));
    };
    return li;
  }
  async function load(signal: AbortSignal) {
    if (!await allowed() || signal.aborted) return;
    const files = await client.storage.list({ before: pages.at(-1), limit: 11 });
    if (signal.aborted) return;
    clear(files.length ? "" : "Aucun document pour le moment.");
    find(".upload").hidden = !spec.upload;
    input.disabled = uploading || !spec.upload;
    send.disabled = input.disabled || !input.files?.length;
    list.append(...files.slice(0, 10).map(entry));
    last = files[9]?.id ?? "";
    next.disabled = files.length <= 10;
    prev.disabled = pages.length === 1;
    find("footer").hidden = prev.disabled && next.disabled;
  }
  return { button, load, clear };
}
