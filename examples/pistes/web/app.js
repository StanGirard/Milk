const designs = [
  {
    key: "resonances",
    name: "Résonance",
    alt: "Demi-cercles noirs décalés sur fond vermillon",
    detail: "Le sillon d’un disque se décale, comme un écho.",
  },
  {
    key: "bloom",
    name: "Floraison",
    alt: "Rosace bleue sur lilas, lettres ivoire en italique",
    detail: "Une fleur électrique entoure un mot coupé en deux.",
  },
  {
    key: "phase",
    name: "Phase",
    alt: "Escaliers vert acide sur noir, lettres aux angles opposés",
    detail: "Un rythme en marches d’escalier traverse l’affiche.",
  },
];
const get = (id) => document.getElementById(id);
const dialog = document.querySelector("dialog");
const buttons = [];
let user;
let votes = [];
const label = (index) => "0" + (index + 1) + " / " + designs[index].name;
function element(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}
function poster(index) {
  const image = new Image();
  image.src = "./" + designs[index].key + ".svg";
  image.alt = "Onde · " + designs[index].alt;
  return image;
}

function preview(indices) {
  const pair = indices.length === 2;
  get("mode").textContent = pair ? "Comparaison" : label(indices[0]);
  get("stage").replaceChildren();
  indices.forEach((index, side) => {
    const panel = element("div", "");
    const image = poster(index);
    const caption = element("p", designs[index].detail);
    if (pair) {
      const select = element("select", "");
      select.setAttribute("aria-label", side ? "À droite" : "À gauche");
      designs.forEach((design, i) => select.add(new Option(label(i), i)));
      select.value = index;
      select.onchange = () => {
        const next = Number(select.value);
        if (indices[1 - side] === next) indices[1 - side] = indices[side];
        indices[side] = next;
        preview(indices);
        dialog.querySelectorAll("select")[side].focus();
      };
      panel.append(select);
    }
    panel.append(image, caption);
    get("stage").append(panel);
  });
  if (!dialog.open) dialog.showModal();
}
get("compare").onclick = () => preview([0, 1]);
get("close").onclick = () => dialog.close();

designs.forEach((design, index) => {
  const panel = element("article", "");
  const expand = element("button", "");
  expand.className = "expand";
  expand.setAttribute("aria-label", "Agrandir · " + design.name);
  expand.append(poster(index));
  expand.onclick = () => preview([index]);
  const title = element("h2", design.name);
  title.prepend(element("small", "0" + (index + 1)));
  const button = element("button", "Voter");
  button.disabled = true;
  button.onclick = () => vote(design.key);
  buttons.push(button);
  panel.append(expand, title, element("p", design.detail), button);
  get("gallery").append(panel);
});

get("compare").disabled = false;

function pending(message) {
  get("status").textContent = message;
  get("retry").hidden = true;
  buttons.forEach((button) => (button.disabled = true));
}
async function refresh() {
  pending("Lecture des votes…");
  try {
    user = await window.milk.auth.getUser();
    if (!user?.id) throw new Error();
    const { data, error } = await window.milk
      .from("votes")
      .select("id,user_id,choice,display_name,created_at");
    if (error || !data) throw new Error();
    // If two sessions submitted a first vote together, count the latest per member.
    const latest = new Map();
    for (const row of data) {
      const previous = latest.get(row.user_id);
      if (!previous || row.created_at > previous.created_at) latest.set(row.user_id, row);
    }
    votes = [...latest.values()];
    const body = document.querySelector("tbody");
    body.replaceChildren();
    for (const row of votes) {
      const tr = element("tr", "");
      const index = designs.findIndex((d) => d.key === row.choice);
      tr.append(
        element("td", (row.display_name || "Membre") + (row.user_id === user.id ? " (vous)" : "")),
        element("td", index < 0 ? "Piste inconnue" : label(index)),
      );
      body.append(tr);
    }
    buttons.forEach((button, i) => {
      const rows = votes.filter((row) => row.choice === designs[i].key);
      const mine = rows.some((row) => row.user_id === user.id);
      button.textContent = (mine ? "Mon choix" : "Voter") + " · " + rows.length;
      button.disabled = mine;
      button.setAttribute("aria-pressed", String(mine));
      button.setAttribute("aria-label", button.textContent + " · " + designs[i].name);
    });
    get("status").textContent = votes.length
      ? votes.length + " vote" + (votes.length > 1 ? "s" : "")
      : "Aucun vote pour le moment.";
  } catch {
    get("status").textContent = "Votes indisponibles. Vérifiez votre connexion puis actualisez.";
    document.querySelector("tbody").replaceChildren();
    buttons.forEach((button) => {
      button.removeAttribute("aria-pressed");
      button.removeAttribute("aria-label");
      button.textContent = "Votes indisponibles";
    });
  }
  get("retry").hidden = false;
}

async function vote(choice) {
  pending("Enregistrement…");
  try {
    const existing = votes.find((row) => row.user_id === user.id);
    const table = window.milk.from("votes");
    const { error } = await (existing
      ? table.update({ choice }).eq("id", existing.id).eq("user_id", user.id)
      : table.insert({ choice, display_name: user.name || "Membre" }));
    if (error) throw new Error();
    await refresh();
  } catch {
    get("status").textContent = "Vote non confirmé. Actualisez avant de réessayer.";
    get("status").scrollIntoView({ block: "nearest" });
    get("retry").hidden = false;
  }
}
get("retry").onclick = refresh;
refresh();
