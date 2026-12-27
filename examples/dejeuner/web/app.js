const { milk } = window;
const get = (id) => document.getElementById(id);
const input = get("name");
let user;
let places = [];
let votes = [];
let busy = true;

function thursday() {
  const date = new Date();
  date.setDate(date.getDate() + ((4 - date.getDay() + 7) % 7));
  return date;
}
const date = thursday();
const week = [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
const when = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "long" }).format(date);

function element(tag, className, text = "") {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}
const voters = (id) => votes.filter((vote) => vote.place === id);
const own = () => votes.find((vote) => vote.user_id === user.id);

function render() {
  const most = Math.max(0, ...places.map(({ id }) => voters(id).length));
  const leaders = places.filter(({ id }) => most && voters(id).length === most);
  const focused = document.activeElement?.dataset?.id;
  get("places").replaceChildren(...places.map((place) => {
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
  get("status").textContent = "Le " + when + ". " + (places.length ? result + "." : "Proposez la première adresse.");
}

async function load() {
  get("retry").hidden = true;
  try {
    user = await milk.auth.getUser();
    const results = await Promise.all([
      milk.from("places").select("id, name, note, created_at"),
      milk.from("votes").select("id, place, user_id, display_name").eq("week", week),
    ]);
    const failed = results.find((result) => result.error);
    if (failed) throw failed.error;
    places = results[0].data.filter((place) => place.name).sort((a, b) => (a.created_at < b.created_at ? -1 : 1));
    votes = results[1].data;
    busy = false;
    render();
  } catch {
    get("status").textContent = "Votes indisponibles.";
    get("retry").hidden = false;
  }
}

async function change(action) {
  busy = true;
  render();
  const { error } = await action();
  busy = false;
  await load();
  if (error) get("status").textContent = "Non enregistré. Réessayez.";
}

// One voice per person and week. It moves, or leaves on a second click.
function vote(place) {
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
  input.value = "";
  await change(() => milk.from("places").insert({ name, note: "Proposé par " + (user.name || "un membre") }));
  input.focus();
}
get("propose").onclick = propose;
input.onkeydown = (event) => {
  if (event.key !== "Enter" || event.isComposing) return;
  event.preventDefault();
  void propose();
};
get("retry").onclick = load;
void load();
