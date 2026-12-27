const { milk } = window;
const get = (id) => document.getElementById(id);
const input = get("name");
let user;
let places = [];
let votes = [];
let busy = true;
// The week on screen changes together with its votes.
let date = thursday();
let latest = 0;

function thursday() {
  const date = new Date();
  date.setDate(date.getDate() + ((4 - date.getDay() + 7) % 7));
  return date;
}
const iso = (day) => [day.getFullYear(), day.getMonth() + 1, day.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
const long = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "long" });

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
const voters = (id) => votes.filter((vote) => vote.place === id);
const own = () => votes.find((vote) => vote.user_id === user.id);

function render() {
  const most = Math.max(0, ...places.map(({ id }) => voters(id).length));
  const leaders = places.filter(({ id }) => most && voters(id).length === most);
  const focused = document.activeElement?.dataset?.id;
  update(get("places"), places.map((place) => {
    const people = voters(place.id);
    const mine = own()?.place === place.id;
    const button = element("button", leaders.includes(place) ? "place lead" : "place");
    button.dataset.id = place.id;
    button.disabled = busy;
    button.setAttribute("aria-pressed", String(mine));
    const text = element("span", "text");
    text.append(element("strong", "", place.name));
    if (place.note) text.append(element("small", "", place.note));
    const names = people.map((vote) => (vote.user_id === user.id ? "Vous" : vote.display_name));
    button.append(text, element("span", "names", names.join(", ")), element("b", "count", String(people.length)));
    button.onclick = () => vote(place.id);
    const item = element("li", "");
    item.append(button);
    return item;
  }));
  if (focused) get("places").querySelector(`[data-id="${CSS.escape(focused)}"]`)?.focus();
  input.disabled = get("propose").disabled = busy;
  const result = leaders.length === 1 ? leaders[0].name + " est en tête" : leaders.length ? "Égalité" : "Aucun vote";
  get("status").textContent = "Le " + long.format(date) + ". " + (places.length ? result + "." : "Proposez la première adresse.");
}

// An answer that a newer request or a vote has overtaken is dropped.
async function load() {
  const turn = ++latest;
  const next = thursday();
  get("retry").hidden = true;
  try {
    const reader = await milk.auth.getUser();
    const results = await Promise.all([
      milk.from("places").select("id, name, note, created_at"),
      milk.from("votes").select("place, user_id, display_name, created_at").eq("week", iso(next)),
    ]);
    if (turn !== latest) return;
    const failed = results.find((result) => result.error);
    if (failed) throw failed.error;
    user = reader;
    date = next;
    const oldest = (a, b) => (a.created_at < b.created_at ? -1 : 1);
    places = results[0].data.filter((place) => place.name).sort(oldest);
    // Two devices can each add a first vote. The latest one counts.
    votes = [...new Map(results[1].data.sort(oldest).map((vote) => [vote.user_id, vote])).values()];
    busy = false;
    render();
  } catch {
    if (turn !== latest) return;
    get("status").textContent = "Votes indisponibles.";
    get("retry").hidden = false;
  }
}

// Resolves to true once saved. The page stays busy until the new votes show.
// Disabled controls lose the focus, so it is given back.
async function change(action) {
  const focused = document.activeElement?.dataset?.id;
  busy = true;
  latest += 1;
  get("retry").hidden = true;
  render();
  const { error } = await action();
  await load();
  if (focused) get("places").querySelector(`[data-id="${CSS.escape(focused)}"]`)?.focus();
  if (error) get("status").textContent = "Non enregistré. Réessayez.";
  return !error;
}

// One voice per person and week. It moves, or leaves on a second click.
function vote(place) {
  const week = iso(date);
  // A page left open since last week shows the new one before anyone votes.
  if (week !== iso(thursday())) return load();
  const table = milk.from("votes");
  const current = own();
  return change(() => {
    if (!current) return table.insert({ week, place, display_name: user.name || "Membre" });
    const mine = (query) => query.eq("week", week).eq("user_id", user.id);
    return current.place === place ? mine(table.delete()) : mine(table.update({ place }));
  });
}

async function propose() {
  const name = input.value.trim();
  if (!name || busy) return input.focus();
  if (await change(() => milk.from("places").insert({ name, note: "Proposé par " + (user.name || "un membre") }))) input.value = "";
  input.focus();
}
get("propose").onclick = propose;
input.onkeydown = (event) => {
  if (event.key !== "Enter" || event.isComposing) return;
  event.preventDefault();
  void propose();
};
get("retry").onclick = load;
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && (!busy || !get("retry").hidden)) void load();
});
void load();
