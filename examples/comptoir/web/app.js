import { delta, integer, money } from "./format.js";
import { openReport } from "./report.js";
import { breakdown, comparison } from "./comparison.js";
import { change, channels, read, today, totals } from "./ledger.js";

const get = id => document.getElementById(id);
const buttons = name => [...document.querySelectorAll("button[data-" + name + "]")];
const titles = { overview: "Activité des ventes", ledger: "Journal des ventes", history: "Relevés quotidiens" };
const longDay = new Intl.DateTimeFormat("fr-FR", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const shortDay = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short", timeZone: "UTC" });
const compact = new Intl.NumberFormat("fr-FR", { notation: "compact", maximumFractionDigits: 2 });
const day = value => Number.isFinite(Date.parse(value)) ? shortDay.format(Date.parse(value)) : "Date inconnue";
const state = { view: "overview", days: 14, channel: "", date: "", page: 0, source: "auto" };
let visitor = false;
let selectedDay;
let metric = "total";
let data;
let pending = 0;
let unsubscribe;
let edited;
let saving = false;
let removing = false;

function el(tag, text, className) {
  const element = document.createElement(tag);
  element.textContent = text;
  if (className) element.className = className;
  return element;
}

function analytics() {
  const current = totals(data.current);
  const previous = totals(data.previous);
  for (const button of buttons("metric")) {
    const key = button.dataset.metric;
    const value = current[key];
    button.setAttribute("aria-pressed", String(key === metric));
    button.querySelector("strong").textContent = key === "volume" ? integer.format(value) : money(value);
    const trend = button.querySelector("small");
    const { direction, text } = delta(value, previous[key]);
    trend.className = direction;
    trend.textContent = (direction === "up" ? "↗ " : direction === "down" ? "↘ " : "") + text;
  }
  const format = metric === "volume" ? integer.format : money;
  const period = rows => day(rows[0].day) + " – " + day(rows.at(-1).day);
  const focusedDay = data.current.findIndex(row => row.day === selectedDay);
  get("explore").hidden = false;
  const chart = comparison({
    initialIndex: focusedDay < 0 ? undefined : focusedDay,
    onChange(_, index) {
      const row = data.current[index];
      selectedDay = row.day;
      get("drill").textContent = day(row.day) + " · " + integer.format(row.volume) +
        (row.volume > 1 ? " ventes" : " vente") + " →";
    },
    label: document.querySelector("#metrics [aria-pressed=true] span").textContent + " par jour",
    format,
    tick: value => metric === "volume" ? compact.format(value) : compact.format(value / 100) + " €",
    current: period(data.current), previous: period(data.previous),
    points: data.current.map((point, index) => ({
      label: day(point.day), value: point[metric],
      previousLabel: day(data.previous[index].day), previous: data.previous[index][metric],
    })),
  });
  const focused = get("chart").contains(document.activeElement);
  get("chart").classList.remove("placeholder");
  get("chart").replaceChildren(chart);
  if (focused) chart.querySelector("[role=slider]").focus({ preventScroll: true });
  get("channels").replaceChildren(breakdown({
    label: "Chiffre d’affaires par canal", items: data.shares,
    format: value => value >= 1e7 ? compact.format(value / 100) + " €" : money(value),
  }));
}

function records() {
  const history = state.view === "history";
  const overview = state.view === "overview";
  const rows = get("rows");
  get("subtitle").textContent = history ? "Cumuls enregistrés" : overview ? "Dernières ventes" : "Toutes les ventes";
  get("detail").textContent = history
    ? "Le relevé reprend toutes les ventes à l’heure du calcul. Activez « releve » dans Studio → Tâches pour un enregistrement chaque matin à 6 h (Paris)."
    : overview ? "Toutes périodes confondues" : data.demo ? "Exemple en lecture seule" : visitor ? "Lecture seule" : "Sélectionnez une vente pour la corriger.";
  get("more").hidden = !overview;
  get("filters").hidden = overview || history;
  get("reset").hidden = !state.channel && !state.date;
  get("date").max = today();
  get("pages").hidden = overview || (!state.page && !data.more);
  get("prev").disabled = state.page === 0;
  get("next").disabled = !data.more;
  get("page").textContent = "Page " + (state.page + 1);
  if (!data.rows.length) {
    rows.replaceChildren(el("p", history ? "Aucun relevé pour le moment." :
      state.channel || state.date || state.page ? "Aucune vente sur cette page." : "Créez une vente pour commencer à suivre votre activité.", "empty"));
    return;
  }
  const list = document.createDocumentFragment();
  for (const row of data.rows) {
    const canEdit = !visitor && !history && !data.demo;
    const record = el(canEdit ? "button" : "div", "", "record");
    if (history) {
      record.append(el("strong", row.jour), el("span", integer.format(row.volume) + " ventes"),
        el("b", money(row.total)), el("small", row.volume ? money(row.total / row.volume) + " / vente" : "—"));
    } else {
      const index = channels.indexOf(row.canal);
      const badge = el("span", (row.libelle || "?").trim().charAt(0).toUpperCase(), "mark");
      badge.setAttribute("aria-hidden", "true");
      record.dataset.color = String(index);
      const date = el("span", day(row.jour) + " " + (row.jour || "").slice(0, 4), "date");
      record.append(badge, el("strong", row.libelle || "Sans libellé"), date, el("span", row.canal || "Autre", "channel"), el("b", money(row.centimes)));
      if (canEdit) {
        record.onclick = () => openSale(row);
        record.append(el("span", "›", "edit"));
      }
    }
    list.append(record);
  }
  rows.dataset.mode = history ? "history" : "sales";
  rows.replaceChildren(list);
}

function failed() {
  get("error").hidden = false;
  get("connection").textContent = "Actualisation interrompue";
  get("connection").dataset.mode = "error";
}

async function refresh() {
  const request = ++pending;
  const view = state.view;
  get("refresh").disabled = true;
  try {
    const result = await read({ ...state });
    if (request !== pending) return;
    data = result;
    get("error").hidden = true;
    get("today").textContent = longDay.format(Date.parse(result.end));
    get("connection").textContent = result.demo ? "Données d’exemple" : visitor ? "Données publiques" : "Données de l’équipe";
    get("connection").dataset.mode = result.demo ? "demo" : "live";
    get("switch").hidden = visitor;
    get("switch").textContent = result.demo ? "Voir mes données" : "Voir l’exemple";
    get("new").disabled = visitor;
    get("overview").hidden = get("period").hidden = view !== "overview";
    if (view === "overview") analytics();
    records();
    get("records").hidden = false;
  } catch {
    if (request === pending) failed();
  } finally {
    if (request === pending) get("refresh").disabled = false;
  }
}

function listen() {
  unsubscribe?.();
  if (visitor && state.source === "example") {
    void refresh();
    return;
  }
  unsubscribe = milk.from(state.view === "history" ? "releves" : "ventes").subscribe(refresh, failed);
}

function navigate(view, date = "") {
  if (state.source === "auto" && data?.demo && view !== "overview") state.source = "example";
  state.view = view;
  state.page = 0;
  state.channel = get("channel").value = "";
  state.date = get("date").value = date;
  get("notice").textContent = "";
  document.querySelector("h1").textContent = titles[view];
  for (const button of buttons("view")) {
    if (button.dataset.view === view) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }
  get("overview").hidden = get("period").hidden = view !== "overview";
  get("records").hidden = true;
  get("connection").textContent = "Actualisation…";
  pending++;
  listen();
  window.scrollTo(0, 0);
}

const form = get("sale");
const dialog = form.closest("dialog");
const input = name => form.elements.namedItem(name);
function openSale(row) {
  edited = row;
  removing = false;
  form.reset();
  get("heading").textContent = row ? "Modifier la vente" : "Nouvelle vente";
  get("explanation").textContent = data.demo
    ? "Enregistrer cette vente ouvrira les données de l’équipe. Les exemples resteront à part."
    : "Toutes les personnes ayant accès à Comptoir verront cette vente.";
  input("jour").max = today();
  input("jour").value = row?.jour || today();
  input("libelle").value = row?.libelle ?? "";
  input("montant").value = row ? (row.centimes / 100).toFixed(2) : "";
  input("canal").value = row?.canal ?? channels[0];
  get("save").textContent = "Enregistrer";
  for (const field of form.querySelectorAll("input,select")) field.disabled = false;
  get("remove").hidden = !row;
  get("issue").hidden = true;
  dialog.showModal();
}

async function save() {
  if (saving) return;
  const libelle = input("libelle").value.trim();
  if (!removing && !libelle) {
    get("issue").textContent = "Indiquez un libellé.";
    get("issue").hidden = false;
    return;
  }
  saving = true;
  const fields = [...form.elements];
  for (const field of fields) field.disabled = true;
  get("issue").hidden = true;
  try {
    const next = removing ? null : { libelle, jour: input("jour").value, canal: input("canal").value,
      centimes: Math.round(input("montant").valueAsNumber * 100) };
    await change(edited, next);
    dialog.close();
    state.source = "live";
    if (!edited) {
      state.channel = get("channel").value = "";
      state.date = get("date").value = "";
      state.page = 0;
      if (state.view === "history") navigate("overview");
    }
    get("notice").textContent = removing ? "Vente supprimée." : "Vente enregistrée.";
    await refresh();
  } catch (error) {
    get("issue").textContent = error.message === "conflict"
      ? "Cette vente a changé. Fermez la fenêtre et ouvrez sa version à jour."
      : "Enregistrement non confirmé. Vérifiez le journal avant de réessayer.";
    get("issue").hidden = false;
  } finally {
    saving = false;
    for (const field of fields) field.disabled = false;
  }
}
get("save").onclick = () => { if (removing || form.reportValidity()) void save(); };
form.onkeydown = event => {
  if (event.key === "Enter" && !event.isComposing && event.target instanceof HTMLInputElement) {
    event.preventDefault();
    if (!removing) get("save").click();
  }
};
dialog.oncancel = event => { if (saving) event.preventDefault(); };
get("cancel").onclick = get("close").onclick = () => dialog.close();
get("new").onclick = () => openSale();
get("remove").onclick = () => {
  removing = true;
  get("heading").textContent = "Supprimer cette vente ?";
  get("issue").textContent = "Cette suppression est définitive pour toute l’équipe.";
  get("issue").hidden = false;
  get("remove").hidden = true;
  get("save").textContent = "Confirmer la suppression";
  for (const field of form.querySelectorAll("input,select")) field.disabled = true;
  get("cancel").focus();
};
get("switch").onclick = () => {
  state.source = data.demo ? "live" : "example";
  state.page = 0;
  get("notice").textContent = "";
  void refresh();
};
get("more").onclick = () => navigate("ledger");
get("drill").onclick = () => navigate("ledger", selectedDay);
get("report").onclick = () => openReport(data);
get("date").onchange = event => { state.date = event.target.value; state.page = 0; void refresh(); };
get("reset").onclick = () => {
  state.date = get("date").value = "";
  state.channel = get("channel").value = "";
  state.page = 0;
  void refresh();
  get("date").focus();
};
get("refresh").onclick = get("retry").onclick = () => void refresh();
get("prev").onclick = () => { state.page--; void refresh(); };
get("next").onclick = () => { state.page++; void refresh(); };
get("channel").onchange = event => { state.channel = event.target.value; state.page = 0; void refresh(); };
for (const channel of channels) {
  input("canal").add(new Option(channel, channel));
  get("channel").add(new Option(channel, channel));
}
for (const button of buttons("view")) button.onclick = () => navigate(button.dataset.view);
for (const button of buttons("days")) button.onclick = () => {
  state.days = Number(button.dataset.days);
  for (const option of buttons("days")) option.setAttribute("aria-pressed", String(option === button));
  void refresh();
};
for (const button of buttons("metric")) button.onclick = () => {
  metric = button.dataset.metric;
  if (data) analytics();
};
window.addEventListener("pagehide", () => unsubscribe?.());
milk.auth.getUser().then(user => {
  get("name").textContent = user.name;
  get("avatar").textContent = user.name.trim().slice(0, 1).toUpperCase();
  visitor = !!user.publicFields;
  if (visitor) {
    get("new").hidden = true;
    const fields = user.publicFields;
    const sales = ["jour", "centimes", "canal"].every(column => fields.ventes?.includes(column));
    const history = ["jour", "volume", "total"].every(column => fields.releves?.includes(column));
    state.source = sales ? "live" : "example";
    for (const button of buttons("view")) {
      if (button.dataset.view === "history") button.hidden = sales && !history;
    }
  }
  listen();
}).catch(failed);
