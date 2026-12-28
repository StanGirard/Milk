import { change, daily, date, delta, expected, money, sample, summary, time, when } from "./balance.js";
import { chartData } from "./chart.js";
import { slack } from "./delivery.js";

const get = id => document.getElementById(id);
const dialog = document.querySelector("dialog");
const rows = get("rows");
const historySize = 5;
const receipts = new Map();
let snapshots = [];
let page = 0;
let demo = false;
let unavailable = false;
let stop;
let timer;
let generation = 0;
let review;
let sending = false;

function history() {
  const offset = page * historySize;
  const items = snapshots.slice(offset, offset + historySize);
  rows.replaceChildren(...items.map(row => {
    const item = document.createElement("li");
    const day = document.createElement("span");
    const value = document.createElement("strong");
    const clock = document.createElement("small");
    const diff = document.createElement("small");
    const difference = delta(snapshots, row, 1);
    day.textContent = date(row.at);
    clock.textContent = time(row.at);
    value.textContent = money(row.amount);
    diff.textContent = difference === null ? "—" : change(difference);
    diff.className = difference > 0 ? "up" : difference < 0 ? "down" : "";
    day.append(clock);
    value.append(diff);
    item.append(day, value);
    return item;
  }));
  document.querySelector(".pages").hidden = snapshots.length <= historySize;
  get("newer").disabled = page === 0;
  get("older").disabled = offset + historySize >= snapshots.length;
  get("position").textContent = (offset + 1) + " – " + (offset + items.length) + " sur " + snapshots.length;
}

function status() {
  const latest = snapshots[0];
  if (!latest) return;
  const late = latest.at < expected(Date.now());
  const label = unavailable ? "Dernière lecture connue" : late ? "Relevé attendu manquant" : demo ? "Données fictives" : "Dernier relevé";
  get("status").classList.toggle("late", unavailable || late);
  get("status").textContent = label + " · " + when(latest.at) + " (Paris)";
  if (dialog.open) verify();
}

function show(data) {
  const next = daily(data);
  const same = next.length === snapshots.length && next.every((p, i) => p.id === snapshots[i].id);
  unavailable = false;
  get("notice").hidden = true;
  get("empty").hidden = next.length !== 0;
  get("details").hidden = !next.length;
  get("prepare").disabled = !next.length;
  if (!next.length) {
    snapshots = [];
    get("amount").textContent = "—";
    get("status").textContent = "Aucun relevé disponible";
    document.querySelector(".changes").hidden = true;
    if (dialog.open) dialog.close();
    return;
  }
  if (same) return status();
  page = 0;
  snapshots = next;
  const last = next[0];
  const value = money(last.amount);
  get("amount").textContent = value;
  get("amount").classList.toggle("long", value.length > 14);
  document.querySelector(".changes").hidden = false;
  for (const [label, days] of [["day", 1], ["week", 7]]) {
    const amount = delta(next, last, days);
    get(label).textContent = amount === null ? "Indisponible" : change(amount);
    get(label).classList.toggle("loss", amount < 0);
  }
  history();
  chartData(next);
  status();
}

function failed(error) {
  const denied = ["FORBIDDEN", "INVALID_DATA", "STALE_REVISION", "UNAUTHENTICATED"].includes(error?.code);
  if (denied) show([]);
  unavailable = true;
  get("notice").hidden = false;
  get("notice").querySelector("span").textContent = denied ? "Ce relevé est réservé aux membres autorisés du projet." :
    "Actualisation impossible. Vérifiez la connexion ou les droits du projet.";
  if (!snapshots.length) {
    get("status").textContent = "Lecture interrompue";
    get("empty").hidden = true;
  } else status();
  if (dialog.open) verify();
}

async function start() {
  const current = ++generation;
  stop?.();
  clearInterval(timer);
  get("retry").disabled = true;
  try {
    const { environment } = await milk.services.status();
    if (current !== generation) return;
    demo = environment === "preview" || environment === "development";
    get("preview").hidden = !demo;
    if (demo) {
      show(sample(Date.now()));
      return;
    }
    const source = milk.from("releves");
    stop = source.subscribe(async () => {
      const { data, error } = await source.select("id,centimes,devise,created_at")
        .eq("user_id", "job/matin").eq("devise", "eur").order("created_at", { ascending: false }).range(0, 399);
      if (current !== generation) return;
      if (error) throw error;
      show(data);
    }, error => { if (current === generation) failed(error); });
    timer = setInterval(status, 30000);
  } catch (error) {
    if (current === generation) failed(error);
  } finally {
    if (current === generation) get("retry").disabled = false;
  }
}

function verify() {
  const last = snapshots[0];
  if (!last || !review) return false;
  const old = last.id !== review.id || summary(snapshots, Date.now(), demo) !== review.text;
  const blocked = unavailable || old || last.at < expected(Date.now());
  const feedback = receipts.get(review.id) || (old ? "Un relevé a changé. Fermez puis rouvrez le bilan." :
    blocked ? "Actualisez vos données avant tout envoi Slack." : "");
  get("send").disabled = sending || blocked || receipts.has(review.id);
  get("copy").disabled = old;
  if ((!sending && !get("send").hidden && feedback) || old) get("feedback").textContent = feedback;
  return !get("send").disabled;
}

get("prepare").onclick = () => {
  if (!snapshots.length) return;
  review = { id: snapshots[0].id, text: summary(snapshots, Date.now(), demo) };
  get("message").value = review.text;
  get("instructions").textContent = slack ? (demo ? "Simulation uniquement. " : "") +
    "L’action « " + slack.action + " » utilise le canal choisi dans Milk. Vérifiez les montants et la destination." :
    "Vérifiez les chiffres et les destinataires avant de partager ce bilan.";
  get("feedback").textContent = "";
  get("send").hidden = !slack;
  get("send").textContent = demo ? "Simuler l’envoi Slack" : "Envoyer sur Slack";
  verify();
  dialog.showModal();
};
get("close").onclick = () => dialog.close();
dialog.addEventListener("cancel", event => { if (sending) event.preventDefault(); });
get("copy").onclick = () => {
  const text = get("message");
  text.focus();
  text.select();
  let copied = false;
  try { copied = document.execCommand("copy"); } catch { /* selection stays available */ }
  get("feedback").textContent = copied ? "Bilan copié." : "Texte sélectionné. Utilisez la commande Copier de votre appareil.";
};
get("send").onclick = async () => {
  if (!slack || !verify()) return;
  const { id, text } = review;
  get("close").disabled = sending = true;
  get("send").disabled = true;
  get("feedback").textContent = "Envoi en cours…";
  try {
    const result = await slack.send(text);
    if (!result?.sent) throw new Error("Missing receipt");
    receipts.set(id, demo || result.simulated ? "Simulation réussie. Aucun message envoyé." : "Bilan envoyé sur Slack.");
  } catch (error) {
    if (["API_NOT_CONNECTED", "API_CONTRACT_CHANGED", "UNDECLARED_SERVICE", "FORBIDDEN", "SLACK_CHANNEL", "SLACK_TOKEN", "SLACK_SCOPE"].includes(error?.code)) {
      get("feedback").textContent = "Envoi refusé. Vérifiez la connexion et les droits dans Studio.";
    } else {
      receipts.set(id, demo ? "La simulation est indisponible." : "Résultat incertain. Vérifiez le canal Slack avant de réessayer.");
    }
  } finally {
    get("close").disabled = sending = false;
    get("send").disabled = receipts.has(id);
    if (receipts.has(id)) get("feedback").textContent = receipts.get(id);
  }
};
get("newer").onclick = () => { if (page > 0) { page--; history(); } };
get("older").onclick = () => { if ((page + 1) * historySize < snapshots.length) { page++; history(); } };
get("retry").onclick = start;
window.addEventListener("pagehide", () => { generation++; stop?.(); clearInterval(timer); });
window.addEventListener("pageshow", e => { if (e.persisted) void start(); });
void start();
