import { brief } from "./brief.js";
import { triage } from "./triage.js";
import { element, tender } from "./deadlines.js";

const get = (id) => document.getElementById(id);
const toolbar = document.querySelectorAll("main nav button, main .tools button");
const dialog = document.querySelector("dialog");
const field = dialog.querySelector("textarea");
const format = (date, options) => date.toLocaleDateString("fr-FR", options);
get("today").textContent = format(new Date(), { dateStyle: "full" });
let board = false;
let urgent = false;
let samples = false;
let rows = null;
let notes = null;
let current;
let loading = false;

const examples = [
  ["Restauration des jardins du Belvédère", "Ville de Valbrume", 0],
  ["Passerelle cyclable sur l’Orme", "Métropole des Deux Rives", 1],
  ["Identité visuelle du musée du large", "Port-des-Aulnes", 2],
  ["Numérisation des archives municipales", "Commune de Lormontel", 4],
  ["Mobilier des médiathèques de quartier", "Agglomération du Haut-Lac", 6],
  ["Étude paysagère des sentiers côtiers", "Parc naturel des Îles Blanches", 7],
];

function render() {
  toolbar.forEach((button) => (button.disabled = loading));
  document.body.classList.toggle("dark", board);
  for (const [id, active] of Object.entries({ board, review: !board, urgent, week: !urgent })) {
    get(id).setAttribute("aria-pressed", String(active));
  }
  get("source").textContent = samples ? "Retour à Crispy" : "Exemples fictifs";
  get("view").replaceChildren();
  if (loading || !rows) return;
  get("view").append(
    (board ? triage : brief)(rows, urgent, (row) => {
      const note = notes?.find((n) => n.tender === row.key);
      const button = element("button", note ? "Voir ma note" : "+ Note privée");
      button.disabled = !notes;
      button.setAttribute("aria-label", button.textContent + " · " + row.title);
      button.onclick = () => {
        current = { row, confirmDelete: false };
        get("subject").textContent = row.title;
        get("feedback").textContent = "";
        get("remove").hidden = !note;
        get("remove").textContent = "Supprimer";
        field.value = note?.body ?? "";
        dialog.showModal();
        field.focus();
      };
      return button;
    }),
  );
}

async function load({ notesOnly = false } = {}) {
  loading = true;
  get("notice").textContent = "Lecture des dossiers et du carnet…";
  render();
  const now = new Date();
  const messages = [];
  notes = null;
  if (!notesOnly) {
    rows = null;
    try {
      const data = samples
        ? examples.map(([title, buyer, days], index) => {
            const deadline = new Date(now);
            deadline.setDate(now.getDate() + days);
            return { externalId: index, title, buyer, deadline: deadline.toISOString() };
          })
        : (await window.milk.connections.crispy.crispy_find_tenders({ deadline_within_days: 7 }))
            .tenders;
      if (!Array.isArray(data)) throw new Error();
      rows = data.map((item) => tender(item, now, samples)).filter(Boolean);
    } catch {
      messages.push(
        "Crispy indisponible. Vérifiez votre connexion ou ouvrez les exemples fictifs.",
      );
    }
  }
  if (rows)
    messages.push(
      samples
        ? "Exemples fictifs · Hors connexion à Crispy"
        : rows.length
          ? "Crispy · Appels d’offres de la semaine"
          : "Crispy · Aucun marché daté dans les sept jours.",
    );
  try {
    const { data, error } = await window.milk.from("notes").select("id,tender,body");
    if (error || !Array.isArray(data)) throw new Error();
    notes = data;
  } catch {
    messages.push("Carnet indisponible. Actualisez pour réessayer.");
  }
  loading = false;
  get("notice").textContent = messages.join(" ");
  render();
}

async function write(remove) {
  const { row } = current;
  const body = field.value.trim();
  if (!remove && !body) {
    get("feedback").textContent = "Écrivez une note avant d’enregistrer.";
    return;
  }
  const findNote = () => notes.find((entry) => entry.tender === row.key);
  const matches = (note) => (remove ? !note : note?.body === body);
  const controls = [...dialog.querySelectorAll("button,textarea")];
  controls.forEach((control) => (control.disabled = true));
  get("feedback").textContent = "Enregistrement…";
  try {
    // An earlier request may have committed even if its reply never arrived.
    if (!notes) await load({ notesOnly: true });
    if (!notes) {
      get("feedback").textContent = "Carnet indisponible. Réessayez pour vérifier votre note.";
      return;
    }
    const note = findNote();
    if (!matches(note)) {
      const table = window.milk.from("notes");
      const { error } = await (remove
        ? table.delete().eq("id", note.id)
        : note
          ? table.update({ body }).eq("id", note.id)
          : table.insert({ tender: row.key, body }));
      if (error) throw new Error();
    }
    dialog.close();
    await load({ notesOnly: true });
  } catch {
    await load({ notesOnly: true });
    if (notes && matches(findNote())) dialog.close();
    else
      get("feedback").textContent =
        "Échec de la confirmation. Votre texte est conservé. Réessayez.";
  } finally {
    controls.forEach((control) => (control.disabled = false));
  }
}
dialog.oncancel = (event) => {
  if (field.disabled) event.preventDefault();
};
get("save").onclick = () => write(false);
get("remove").onclick = (event) => {
  if (current.confirmDelete) return write(true);
  current.confirmDelete = true;
  event.target.textContent = "Confirmer la suppression";
};
get("close").onclick = () => dialog.close();
get("board").onclick = () => {
  board = true;
  render();
};
get("review").onclick = () => {
  board = false;
  render();
};
get("urgent").onclick = () => {
  urgent = true;
  render();
};
get("week").onclick = () => {
  urgent = false;
  render();
};
get("refresh").onclick = () => load();
get("source").onclick = () => {
  samples = !samples;
  load();
};
load();
