import { delta, integer, money } from "./format.js";
import { totals } from "./ledger.js";

const get = id => document.getElementById(id);
const dialog = get("summary");
const send = get("send");
const status = get("delivery");
const dates = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const date = row => dates.format(Date.parse(row.day));
const period = rows => date(rows[0]) + " – " + date(rows.at(-1));
const metrics = [
  ["total", "Chiffre d’affaires", money],
  ["volume", "Ventes", integer.format],
  ["average", "Panier moyen", money],
];
let generation = 0;

function element(tag, text = "") {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

// Build the message and its preview from the same snapshot. A subscription
// may refresh the chart while the person is reading the report.
function render(data) {
  const subject = "Comptoir · " + period(data.current);
  const reference = "Période précédente · " + period(data.previous);
  get("subtitle-report").textContent = period(data.current);
  const lines = [subject, reference, ""];
  const current = totals(data.current);
  const previous = totals(data.previous);
  const stats = get("report-stats");
  stats.replaceChildren();
  for (const [key, label, format] of metrics) {
    const { text, direction } = delta(current[key], previous[key]);
    const value = format(current[key]);
    const row = element("div");
    const trend = element("small", text);
    trend.className = direction;
    row.append(element("span", label), element("strong", value), trend);
    stats.append(row);
    lines.push(label + " · " + value + " (" + text + ")");
  }
  stats.append(element("p", reference));
  const channels = get("report-bars");
  channels.replaceChildren();
  lines.push("", "Chiffre d’affaires par canal");
  for (const { label, value } of data.shares) {
    const share = current.total ? Math.round(value / current.total * 100) : 0;
    const row = element("div");
    const bar = element("span");
    bar.style.setProperty("--share", share + "%");
    row.append(element("span", label), bar, element("b", money(value)));
    channels.append(row);
    lines.push(label + " · " + money(value) + " (" + share + " %)");
  }
  const best = data.current.reduce((a, b) => b.total > a.total ? b : a);
  const highlight = best.volume ? "Meilleure journée · " + date(best) + " avec " + money(best.total) + "."
    : "Aucune vente sur la période.";
  get("report-highlight").textContent = highlight;
  lines.push("", highlight);
  const text = lines.join("\n");
  get("report-text").textContent = text;
  return { subject, text };
}

function busy(value) {
  get("done").disabled = get("dismiss").disabled = send.disabled = value;
}

dialog.oncancel = event => { if (get("done").disabled) event.preventDefault(); };
get("done").onclick = get("dismiss").onclick = () => dialog.close();

export async function openReport(data) {
  const current = ++generation;
  const report = render(data);
  dialog.querySelector("details").open = false;
  send.hidden = true;
  send.onclick = null;
  busy(false);
  status.textContent = data.demo ? "Exemple en lecture seule. Seules les données de l’équipe peuvent être envoyées."
    : "Vérification de l’expéditeur…";
  dialog.showModal();
  dialog.scrollTop = 0;
  if (data.demo) return;
  try {
    const [{ environment, email }, user] = await Promise.all([milk.services.status(), milk.auth.getUser()]);
    if (current !== generation || !dialog.open) return;
    if (email === "off") {
      status.textContent = "Envoi indisponible pour ce compte. Le propriétaire peut activer Resend dans Studio → Services.";
      return;
    }
    const preview = email === "simulated";
    const mode = environment === "development" ? "Démo locale" : "Brouillon";
    status.textContent = preview ? mode + " · Aucun e-mail ne sera envoyé." : "Destinataire · " + user.email;
    send.textContent = preview ? "Simuler l’envoi" : "M’envoyer le bilan";
    const message = { ...report, to: user.email, idempotencyKey: "comptoir/" + crypto.randomUUID() };
    send.hidden = false;
    send.onclick = async () => {
      if (send.disabled || send.hidden) return;
      busy(true);
      status.textContent = preview ? "Simulation…" : "Envoi en cours…";
      try {
        const receipt = await milk.email.send(message);
        send.hidden = true;
        status.textContent = receipt.simulated ? "Envoi simulé. Aucun e-mail n’a été envoyé."
          : "Resend a accepté le bilan pour " + user.email + ".";
      } catch (error) {
        status.textContent = error.code === "EMAIL_QUOTA" ? "Limite d’envoi atteinte. Réessayez plus tard."
          : error.code === "EMAIL_IN_PROGRESS" ? "Envoi en cours. Vérifiez à nouveau dans 30 secondes."
          : error.code === "SERVICE_DISABLED" ? "Resend est désactivé pour cette app."
          : "Envoi non confirmé. Vous pouvez réessayer ici avec le même bilan.";
      } finally {
        busy(false);
        if (send.hidden) get("done").focus();
      }
    };
  } catch {
    if (current === generation) status.textContent = "Expéditeur indisponible. Vous pouvez copier le texte du message.";
  }
}
