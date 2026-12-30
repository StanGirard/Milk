const { milk } = window;
const get = (id) => document.getElementById(id);
const shown = 18;
const time = new Intl.DateTimeFormat("fr-FR", { hour: "2-digit", minute: "2-digit" });
let user;
let items = [];
// Most recent first. Read one extra row to distinguish a complete day.
const historySize = 20;
let movements = [];
// My own changes that are not in `items` yet, by item.
const pending = new Map();
let waiting = 0;
let saving = false;
let uncertain = "";
let refused = "";

function element(tag, className, text = "") {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

// Lines that did not change stay in place, so a refresh never swallows a click.
function update(list, lines) {
  lines.forEach((line, i) => {
    const old = list.children[i];
    if (!old) list.append(line);
    else if (!old.isEqualNode(line)) old.replaceWith(line);
  });
  while (list.children.length > lines.length) list.lastElementChild.remove();
}
const quantity = (item) => Math.max(0, (item.quantity ?? 0) + (pending.get(item.id) ?? 0));
const missing = (item) => Math.max(0, (item.minimum ?? 0) - quantity(item));

function today() {
  const date = new Date();
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
}

function ago(time) {
  const minutes = Math.round((Date.now() - Date.parse(time)) / 60000);
  if (!(minutes >= 1)) return "à l’instant";
  if (minutes < 60) return "il y a " + minutes + " min";
  return "il y a " + Math.round(minutes / 60) + " h";
}

function row(item) {
  const count = quantity(item);
  const lack = missing(item);
  const line = element("li", lack ? "low" : "");
  line.dataset.id = item.id;
  const text = element("div", "text");
  const detail = [item.place, lack && lack + " à commander"].filter(Boolean).join(" · ");
  text.append(element("strong", "", item.name), element("small", "", detail));
  // One square per part, then an empty one for each part under the minimum.
  const units = element("div", "units");
  units.setAttribute("aria-hidden", "true");
  for (let i = 0; i < Math.min(shown, count); i++) units.append(element("i", ""));
  for (let i = 0; i < Math.min(shown, lack); i++) units.append(element("i", "gap"));
  if (count > shown) units.append(element("span", "", "+" + (count - shown)));
  const less = element("button", "", "−");
  less.setAttribute("aria-label", "Prendre une pièce : " + item.name);
  less.disabled = count < 1 || !!uncertain;
  less.onclick = () => move(item, -1);
  const more = element("button", "", "+");
  more.setAttribute("aria-label", "Ranger une pièce : " + item.name);
  more.disabled = count >= Number.MAX_SAFE_INTEGER || !!uncertain;
  more.onclick = () => move(item, 1);
  const amount = element("b", "", String(count));
  amount.setAttribute("aria-label", count + " en stock, minimum " + (item.minimum ?? 0));
  const step = element("div", "step");
  step.append(less, amount, more);
  line.append(text, units, step);
  return line;
}

function describe(movement, detailed = false) {
  const item = items.find(({ id }) => id === movement.item);
  const member = movement.user_id === user.id ? "Vous" : movement.display_name || "Un membre";
  const part = Math.abs(movement.change) + " × " + (item?.name.toLowerCase() ?? "pièce retirée");
  if (detailed) {
    const type = movement.change < 0 ? "Sortie" : "Entrée";
    return `${type} · ${part} · ${member} à ${time.format(new Date(movement.created_at))}`;
  }
  const who = movement.user_id === user.id ? "Vous avez" : member + " a";
  const what = movement.change < 0 ? "pris" : "rangé";
  return `${who} ${what} ${part}, ${ago(movement.created_at)}`;
}

function render(changed) {
  const list = get("items");
  const focused = document.activeElement;
  const line = [...list.children].findIndex((element) => element.contains(focused));
  const first = focused === list.children[line]?.querySelector("button");
  if (changed) {
    const index = items.findIndex(item => item.id === changed);
    if (index >= 0) list.children[index].replaceWith(row(items[index]));
  } else update(list, items.map(row));
  if (list.children[line] && !focused.isConnected) {
    // The button that takes a part is disabled at zero. The other one stays.
    const [less, more] = list.children[line].querySelectorAll("button");
    (first && !less.disabled ? less : more).focus();
  }
  const low = items.filter(missing).length;
  get("status").textContent = !items.length ? "Aucune pièce pour le moment."
    : low ? low + (low > 1 ? " références" : " référence") + " à commander" : "Rien à commander";
  get("history").hidden = !movements.length;
  get("last").textContent = movements.length ? describe(movements[0]) : "";
  get("heading").textContent = movements.length > historySize ? historySize + " derniers mouvements du jour"
    : movements.length + (movements.length > 1 ? " mouvements" : " mouvement") + " aujourd’hui";
  update(get("movements"), movements.slice(0, historySize).map(entry => element("li", "", describe(entry, true))));
  get("open").disabled = !user || saving || !!uncertain;
  get("save").disabled = saving || !!uncertain;
}

async function inventory() {
  const rows = [];
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await milk.from("items").select("id, name, place, minimum, quantity")
      .order("created_at").range(offset, offset + 999);
    if (error) throw error;
    rows.push(...data.filter(item => item.name));
    if (data.length < 1000) return rows;
  }
}

async function read(confirmation = "", retry = false) {
  let warning = "";
  try {
    const [viewer, rows, history] = await Promise.all([
      milk.auth.getUser(), inventory(),
      milk.from("movements").select("item, change, user_id, display_name, created_at")
        .eq("day", today()).order("created_at", { ascending: false }).range(0, historySize),
    ]);
    if (history.error) throw history.error;
    user = viewer;
    items = rows;
    movements = history.data;
    if (retry) uncertain = "";
  } catch {
    warning = confirmation ? confirmation + " Actualisation impossible." : "Stock indisponible.";
  }
  render();
  const message = uncertain || refused || warning;
  if (message) get("status").textContent = message;
  get("retry").hidden = !warning && !uncertain;
  refused = "";
}

// The failed write is already out of the queue. Drop every later optimistic
// change and block the controls before waiting for a potentially slow read.
function pause(message) {
  const cancelled = waiting + Number(saving);
  pending.clear();
  waiting = 0;
  saving = false;
  uncertain = message + " Actualisez le stock." + (cancelled === 0 ? "" : cancelled === 1
    ? " Le geste en attente reste à refaire après vérification."
    : " " + cancelled + " gestes en attente restent à refaire après vérification.");
  render();
  get("status").textContent = uncertain;
  get("retry").hidden = false;
}

// Serialize this tab's gestures and reads. Only an explicit refresh after
// a lost reply can release the remaining controls.
let queue = Promise.resolve();
function enqueue(task) {
  queue = queue.then(task).catch(() => pause("Résultat inconnu."));
  return queue;
}
const load = () => enqueue(() => read());

function move({ id }, change) {
  if (uncertain) return;
  const table = milk.from("items");
  if (typeof table.increment !== "function") {
    get("status").textContent = "Cette version de Milk ne permet pas d’enregistrer les mouvements.";
    return;
  }
  const values = { item: id, change, display_name: user.name || "Membre", day: today() };
  waiting++;
  pending.set(id, (pending.get(id) ?? 0) + change);
  render(id);
  void enqueue(async () => {
    if (uncertain) return;
    let confirmation = "";
    let lost = false;
    try {
      const { data, error } = await table.increment("quantity", change, {
        id, min: 0, max: Number.MAX_SAFE_INTEGER, append: { table: "movements", values },
      }).select("quantity");
      if (error) throw error;
      const item = items.find(item => item.id === id);
      if (!data.length) {
        refused = change < 0 ? "Il n’en reste plus." : "Ajout impossible. Vérifiez la quantité.";
        if (item && change < 0) item.quantity = 0;
      } else {
        // Keep both confirmed effects if the following refresh fails.
        if (item) item.quantity = data[0].quantity;
        movements.unshift({ ...values, user_id: user.id, created_at: new Date().toISOString() });
        confirmation = "Mouvement enregistré.";
      }
    } catch (error) {
      if (["FORBIDDEN", "INVALID_DATA", "INVALID_QUERY", "INVALID_VALUE"].includes(error?.code)) {
        refused = "Mouvement refusé. Le stock reste inchangé.";
      } else lost = true;
    } finally {
      const remaining = (pending.get(id) ?? 0) - change;
      if (remaining) pending.set(id, remaining);
      else pending.delete(id);
      waiting--;
    }
    if (lost) pause("Mouvement non confirmé.");
    if (!waiting) await read(confirmation);
  });
}

function toggle(open) {
  get("add").hidden = !open;
  get("open").setAttribute("aria-expanded", String(open));
  if (open) get("name").focus();
}
get("open").onclick = () => toggle(get("add").hidden);
get("save").onclick = () => {
  if (uncertain || saving) return;
  const name = get("name").value.trim();
  if (!name) return get("name").focus();
  if (!get("quantity").reportValidity() || !get("minimum").reportValidity()) return;
  const values = {
    name, place: get("place").value.trim() || null,
    minimum: get("minimum").valueAsNumber, quantity: get("quantity").valueAsNumber,
  };
  saving = true;
  get("save").disabled = get("open").disabled = true;
  void enqueue(async () => {
    if (uncertain) return;
    let confirmation = "";
    let lost = false;
    try {
      const { data, error } = await milk.from("items").insert(values);
      if (error || !data.length) throw error;
      items.push(data[0]);
      confirmation = "Pièce enregistrée.";
      get("name").value = get("place").value = "";
      get("quantity").value = "0";
      toggle(false);
    } catch (error) {
      if (["FORBIDDEN", "INVALID_DATA", "INVALID_QUERY", "INVALID_VALUE"].includes(error?.code)) {
        refused = "Pièce non enregistrée. Vérifiez la saisie.";
      } else lost = true;
    } finally {
      saving = false;
    }
    if (lost) pause("Ajout non confirmé.");
    await read(confirmation);
    if (confirmation) get("open").focus();
  });
};
get("retry").onclick = () => {
  // An older refresh queued before the failure cannot acknowledge it.
  const retry = !!uncertain;
  return enqueue(() => read("", retry));
};
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) void load();
});
void load();
