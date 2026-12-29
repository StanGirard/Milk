import { recordForm } from "./milk-ui/record-form.js";

const get = id => document.getElementById(id);
const table = milk.from("dossiers");
const list = document.querySelector("milk-table");
const sheet = document.querySelector(".sheet");
let generation = 0;
let current, fields, attachment, saving = false;

function theme(dark) {
  document.documentElement.classList.toggle("dark", dark);
  get("theme").setAttribute("aria-pressed", String(dark));
}
theme(matchMedia("(prefers-color-scheme: dark)").matches);
get("theme").onclick = () => theme(!document.documentElement.classList.contains("dark"));

function showList(message = "") {
  generation++;
  current = fields = attachment = undefined;
  get("editor").hidden = sheet.hidden = get("discard").hidden = true;
  for (const id of ["fields", "library", "attachment"]) get(id).replaceChildren();
  get("home").hidden = false;
  get("saved").textContent = message;
  get("new").focus({ preventScroll: true });
  window.scrollTo(0, 0);
}

function showAttachment(file) {
  if (saving) return;
  attachment = file;
  const section = get("attachment");
  if (!file) {
    section.textContent = "Aucun fichier associé.";
    return;
  }
  const title = document.createElement("strong");
  title.textContent = file.name;
  const remove = document.createElement("button");
  remove.type = "button";
  remove.textContent = "Détacher";
  remove.onclick = () => showAttachment(null);
  section.replaceChildren(title, remove);
  const image = file.type?.startsWith("image/");
  if (!image && !["text/plain", "text/csv", "application/json"].includes(file.type)) return;
  const preview = document.createElement("button");
  preview.type = "button";
  preview.textContent = "Aperçu";
  section.append(preview);
  preview.onclick = async () => {
    const content = document.createElement(image ? "img" : "pre");
    preview.disabled = true;
    try {
      if (image) {
        content.alt = file.name;
        content.src = await milk.storage.image(file.id);
      } else {
        const blob = await milk.storage.download(file.id);
        content.textContent = await blob.slice(0, 65536).text() + (blob.size > 65536 ? "\n… (extrait)" : "");
      }
      preview.replaceWith(content);
    } catch {
      preview.textContent = "Aperçu indisponible";
      preview.disabled = false;
    }
  };
}

async function edit(id) {
  const opening = ++generation;
  get("home").hidden = true;
  get("editor").hidden = false;
  get("heading").textContent = id ? "Fiche du dossier" : "Nouveau dossier";
  get("heading").focus();
  window.scrollTo(0, 0);
  get("notice").textContent = "Ouverture…";
  get("result").textContent = "";
  try {
    const [model, result] = await Promise.all([
      table.describe(),
      id ? table.select().eq("id", id).maybeSingle() : { data: { statut: "À lancer" } },
    ]);
    if (opening !== generation) return;
    if (result.error || model.visibility !== "personal") throw new Error();
    if (!result.data) {
      get("notice").textContent = "Ce dossier n’est plus disponible.";
      return;
    }
    current = result.data;
    if (id) get("heading").textContent = current.titre || "Fiche du dossier";
    // The deployed schema drives the page. Extra columns get fields without
    // changing this layout. A file has a dedicated personal picker.
    fields = recordForm({
      columns: model.columns, row: current, label: "Informations du dossier",
      labels: { titre: "Dossier", client: "Client", statut: "Statut", budget: "Budget (€)", notes: "Notes" },
      required: ["titre"], multiline: ["notes"], omit: ["piece"],
      choices: { statut: ["À lancer", "En cours", "En revue", "Livré"] },
    });
    get("fields").replaceChildren(fields);
    get("library").replaceChildren(get("files").content.cloneNode(true));
    showAttachment(current.piece);
    get("notice").textContent = "";
    sheet.hidden = false;
    if (!id) fields.querySelector("input")?.focus({ preventScroll: true });
  } catch {
    if (opening === generation) get("notice").textContent = "Ouverture impossible. Revenez au répertoire pour réessayer.";
  }
}

async function save() {
  if (!fields || saving) return;
  const patch = fields.changes();
  if (!patch) return;
  if (attachment?.id !== current.piece?.id) patch.piece = attachment ?? null;
  if (!current.id) patch.statut ??= fields.querySelector('[name="statut"]')?.value || "À lancer";
  if (!Object.keys(patch).length) return showList();
  get("result").textContent = "Enregistrement…";
  saving = fields.disabled = get("save").disabled = get("back").disabled = true;
  get("library").inert = get("attachment").inert = true;
  try {
    const request = current.id ? table.update(patch).eq("id", current.id) : table.insert(patch);
    const { error } = await request.select("id").single();
    if (error) throw new Error();
    showList("Dossier enregistré.");
  } catch {
    get("result").textContent = "Enregistrement non confirmé. Vérifiez le répertoire avant de réessayer.";
  } finally {
    saving = get("save").disabled = get("back").disabled = false;
    if (fields) fields.disabled = false;
    get("library").inert = get("attachment").inert = false;
  }
}

get("new").onclick = () => edit();
list.addEventListener("milk-row", event => edit(event.detail.id));
get("save").onclick = save;
for (const name of ["milk-upload", "milk-file"]) {
  get("library").addEventListener(name, ({ detail }) => {
    showAttachment({ id: detail.id, name: detail.name, type: detail.type });
  });
}
get("back").onclick = () => {
  if (!fields?.isDirty() && attachment?.id === current?.piece?.id) return showList();
  sheet.hidden = true;
  get("discard").hidden = false;
  get("stay").focus();
};
get("stay").onclick = () => {
  sheet.hidden = false;
  get("discard").hidden = true;
  get("save").focus();
};
get("leave").onclick = () => showList();
