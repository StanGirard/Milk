const { milk } = window;
const get = (id) => document.getElementById(id);
const shown = 18;
let user;
let items = [];
// What people took or put back today.
let movements = [];
// My own changes that are not in `items` yet, by item.
const pending = new Map();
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
const quantity = (item) => (item.quantity ?? 0) + (pending.get(item.id) ?? 0);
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
  const detail = [item.place, lack && "commander " + lack].filter(Boolean).join(" · ");
  text.append(element("strong", "", item.name), element("small", "", detail));
  // One square per part, then an empty one for each part under the minimum.
  const units = element("div", "units");
  units.setAttribute("aria-hidden", "true");
  for (let i = 0; i < Math.min(shown, count); i++) units.append(element("i", ""));
  for (let i = 0; i < Math.min(shown, lack); i++) units.append(element("i", "gap"));
  if (count > shown) units.append(element("span", "", "+" + (count - shown)));
  const less = element("button", "", "−");
  less.setAttribute("aria-label", "Prendre une pièce : " + item.name);
  less.disabled = count < 1;
  less.onclick = () => move(item, -1);
  const more = element("button", "", "+");
  more.setAttribute("aria-label", "Ranger une pièce : " + item.name);
  more.onclick = () => move(item, 1);
  const amount = element("b", "", String(count));
  const step = element("div", "step");
  step.append(less, amount, more);
  line.append(text, units, step);
  return line;
}

function render() {
  const list = get("items");
  const focused = document.activeElement;
  const line = [...list.children].findIndex((element) => element.contains(focused));
  const first = focused === list.children[line]?.querySelector("button");
  update(list, items.map(row));
  if (list.children[line] && !focused.isConnected) {
    // The button that takes a part is disabled at zero. The other one stays.
    const [less, more] = list.children[line].querySelectorAll("button");
    (first && !less.disabled ? less : more).focus();
  }
  const low = items.filter(missing).length;
  get("status").textContent = !items.length ? "Aucune pièce pour le moment."
    : low ? low + (low > 1 ? " pièces" : " pièce") + " à commander" : "Rien à commander";
  const last = movements.at(-1);
  const item = items.find(({ id }) => id === last?.item);
  get("last").textContent = item
    ? `${last.user_id === user.id ? "Vous avez" : last.display_name + " a"} ${last.change < 0 ? "pris" : "rangé"} `
      + `${Math.abs(last.change)} × ${item.name.toLowerCase()}, ${ago(last.created_at)}`
    : "";
  get("open").disabled = false;
}

async function read() {
  try {
    user = await milk.auth.getUser();
    const results = await Promise.all([
      milk.from("items").select("id, name, place, minimum, quantity, created_at"),
      milk.from("movements").select("item, change, user_id, display_name, created_at").eq("day", today()),
    ]);
    const failed = results.find((result) => result.error);
    if (failed) throw failed.error;
    const oldest = (a, b) => (a.created_at < b.created_at ? -1 : 1);
    items = results[0].data.filter((item) => item.name).sort(oldest);
    movements = results[1].data.sort(oldest);
    get("retry").hidden = true;
    render();
  } catch {
    if (items.length) render();
    get("status").textContent = "Stock indisponible.";
    get("retry").hidden = false;
  }
  if (refused) get("status").textContent = refused;
  refused = "";
}

// One request after the other. The last one reads everyone's changes.
let queue = Promise.resolve();
let waiting = 0;
function enqueue(task) {
  waiting += 1;
  queue = queue.then(task).then(() => {
    waiting -= 1;
  });
  return queue;
}
const load = () => enqueue(read);

// Two people can take a part at the same moment. A quantity is only replaced
// if it is still the one this change started from. Otherwise it starts again.
async function count(item, change) {
  const table = milk.from("items");
  let from = item.quantity ?? null;
  for (let attempt = 0; attempt < 5; attempt++) {
    const to = (from ?? 0) + change;
    if (to < 0) return "Il n’en reste plus.";
    const { data, error } = await table.update({ quantity: to }).eq("id", item.id).eq("quantity", from);
    if (error) break;
    if (data.length) {
      item.quantity = to;
      return "";
    }
    const latest = await table.select("quantity").eq("id", item.id);
    if (!latest.data?.length) break;
    from = latest.data[0].quantity;
  }
  return "Mouvement non enregistré. Réessayez.";
}

// Shown at once, then saved. A refused movement brings back the saved stock.
function move({ id }, change) {
  const movement = { item: id, change, display_name: user.name || "Membre" };
  pending.set(id, (pending.get(id) ?? 0) + change);
  const line = { ...movement, user_id: user.id, created_at: new Date().toISOString() };
  movements.push(line);
  render();
  void enqueue(async () => {
    const item = items.find((other) => other.id === id);
    const problem = item ? await count(item, change) : "Cette pièce n’existe plus.";
    pending.set(id, pending.get(id) - change);
    if (problem) {
      refused = problem;
      movements = movements.filter((other) => other !== line);
    } else {
      const { error } = await milk.from("movements").insert({ ...movement, day: today() });
      if (error) refused = "Quantité enregistrée, mais pas dans l’historique.";
    }
    if (waiting === 1) await read();
  });
}

function toggle(open) {
  get("add").hidden = !open;
  get("open").setAttribute("aria-expanded", String(open));
  if (open) get("name").focus();
}
get("open").onclick = () => toggle(get("add").hidden);
get("save").onclick = async () => {
  const name = get("name").value.trim();
  if (!name) return get("name").focus();
  if (!get("minimum").reportValidity()) return;
  get("save").disabled = true;
  const { error } = await milk.from("items").insert({
    name, place: get("place").value.trim() || null, minimum: Number(get("minimum").value) || 0, quantity: 0,
  });
  get("save").disabled = false;
  if (error) {
    get("status").textContent = "Pièce non enregistrée. Réessayez.";
    return;
  }
  get("name").value = get("place").value = "";
  toggle(false);
  await load();
  get("open").focus();
};
get("retry").onclick = load;
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) void load();
});
void load();
