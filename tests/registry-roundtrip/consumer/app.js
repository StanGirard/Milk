import { brief } from "./milk-ui/brief.js";
import { triage } from "./milk-ui/triage.js";

const tenders = [
  { title: "Réseau cyclable", client: "Ville du Lac", days: 7 },
  { title: "École de musique", client: "Ville des Pins", days: 2 },
  { title: "Ancien marché", client: "Ville du Lac", days: -1 },
  { title: "Jardin partagé", client: "Ville des Prés", days: 0 },
  { title: "Médiathèque", client: "Ville du Lac", days: 3 },
];
const [review, board] = document.querySelectorAll("button");
const urgent = document.querySelector("input");
const buyer = document.querySelector("select");
for (const client of new Set(tenders.map(row => row.client))) buyer.add(new Option(client));
let view = brief;

function render() {
  review.setAttribute("aria-pressed", String(view === brief));
  board.setAttribute("aria-pressed", String(view === triage));
  const rows = tenders.filter(row => !buyer.value || row.client === buyer.value);
  document.querySelector("main").replaceChildren(view(rows, urgent.checked));
}

review.onclick = () => { view = brief; render(); };
board.onclick = () => { view = triage; render(); };
urgent.onchange = render;
buyer.onchange = render;
render();
