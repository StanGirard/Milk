const { milk } = window;
const get = (id) => document.getElementById(id);
const shown = 18;
let user;
let items = [];
let movements = [];

function element(tag, className, text = "") {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}
const quantity = (item) => movements.reduce((sum, row) => sum + (row.item === item.id ? row.change ?? 0 : 0), 0);
const missing = (item) => Math.max(0, (item.minimum ?? 0) - quantity(item));

function ago(time) {
  const minutes = Math.round((Date.now() - Date.parse(time)) / 60000);
  if (!(minutes >= 1)) return "à l’instant";
  if (minutes < 60) return "il y a " + minutes + " min";
  const hours = Math.round(minutes / 60);
  return hours < 24 ? "il y a " + hours + " h" : "il y a " + Math.round(hours / 24) + " j";
}

function row(item) {
  const count = quantity(item);
  const lack = missing(item);
  const line = element("li", lack ? "low" : "");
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
  less.onclick = () => move(item, -1, 0);
  const more = element("button", "", "+");
  more.setAttribute("aria-label", "Ranger une pièce : " + item.name);
  more.onclick = () => move(item, 1, 1);
  const amount = element("b", "", String(count));
  const step = element("div", "step");
  step.append(less, amount, more);
  line.append(text, units, step);
  return line;
}

function render(focus) {
  get("items").replaceChildren(...items.map(row));
  if (focus) get("items").children[items.indexOf(focus.item)]?.querySelectorAll("button")[focus.button].focus();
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

async function load() {
  get("retry").hidden = true;
  try {
    user = await milk.auth.getUser();
    const results = await Promise.all([
      milk.from("items").select("id, name, place, minimum, created_at"),
      milk.from("movements").select("item, change, user_id, display_name, created_at"),
    ]);
    const failed = results.find((result) => result.error);
    if (failed) throw failed.error;
    const oldest = (a, b) => (a.created_at < b.created_at ? -1 : 1);
    items = results[0].data.filter((item) => item.name).sort(oldest);
    movements = results[1].data.sort(oldest);
    render();
  } catch {
    get("status").textContent = "Stock indisponible.";
    get("retry").hidden = false;
  }
}

// Shown at once, then saved. A refused movement brings back the saved stock.
async function move(item, change, button) {
  const movement = { item: item.id, change, display_name: user.name || "Membre" };
  movements.push({ ...movement, user_id: user.id, created_at: new Date().toISOString() });
  render({ item, button: change < 0 && quantity(item) < 1 ? 1 : button });
  const { error } = await milk.from("movements").insert(movement);
  if (!error) return;
  await load();
  get("status").textContent = "Mouvement non enregistré. Réessayez.";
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
    name, place: get("place").value.trim() || null, minimum: Number(get("minimum").value) || 0,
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
void load();
