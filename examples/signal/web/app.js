import { archive } from "./measurements.js";
import { draw } from "./chart.js";

const get = (id) => document.getElementById(id);
const chart = get("chart");
const body = document.querySelector("tbody");
const ranges = document.querySelectorAll("[data-hours]");
const field = get("body");
const drafts = new Map();
let rows;
let index;
let observations = null;
const hour = (row) => row.time.slice(11, 13) + " h";
const stamp = (row) => row.time.slice(8, 10) + " mai · " + hour(row);
const metres = (row) => row.height.toFixed(2).replace(".", ",");
const entries = (row) => observations?.filter((entry) => entry.measured_at === row.time);
function element(tag, value) {
  const node = document.createElement(tag);
  node.textContent = value;
  return node;
}

function journal() {
  get("entries").replaceChildren();
  const notes = entries(rows[index]);
  if (!notes) return;
  if (!notes.length) get("entries").append(element("li", "Aucune observation à cette heure."));
  for (const note of notes) get("entries").append(element("li", note.body));
}
function plot() {
  draw(chart, rows, index);
}
function select(next) {
  index = Math.min(rows.length - 1, Math.max(0, next));
  const row = rows[index];
  get("time").textContent = get("stamp").textContent = stamp(row) + " UTC";
  get("height").textContent = metres(row);
  get("direction").textContent = row.direction + "°";
  get("needle").setAttribute("transform", "rotate(" + row.direction + ")");
  get("period").textContent = row.period + " s";
  chart.setAttribute(
    "aria-valuetext",
    stamp(row) + " UTC, " + metres(row) + " m, " + row.period + " s",
  );
  // The table starts at the newest hour, the plot at the oldest.
  const tableIndex = rows.length - 1 - index;
  for (const [i, tr] of [...body.rows].entries()) {
    tr.querySelector("button").setAttribute("aria-current", String(i === tableIndex));
  }
  const scroll = document.querySelector(".scroll");
  const selected = body.rows[tableIndex].getBoundingClientRect();
  const visibleTop = document.querySelector("thead th").getBoundingClientRect().bottom;
  const visibleBottom = scroll.getBoundingClientRect().bottom;
  if (selected.top < visibleTop) scroll.scrollTop -= visibleTop - selected.top;
  else if (selected.bottom > visibleBottom) scroll.scrollTop += selected.bottom - visibleBottom;
  field.value = drafts.get(row.time) ?? "";
  plot();
  journal();
}

function table() {
  body.replaceChildren();
  rows.forEach((row, i) => {
    const tr = element("tr", "");
    const cell = element("td", "");
    const button = element("button", row.time.slice(8, 10) + "/05 " + hour(row));
    button.onclick = () => {
      select(i);
      get("stamp").scrollIntoView({ block: "nearest" });
    };
    cell.append(button);
    tr.append(
      cell,
      element("td", metres(row) + " m"),
      element("td", row.period + " s"),
      element("td", row.direction + "°"),
      element("td", entries(row)?.length ?? "—"),
    );
    body.prepend(tr);
  });
}

function range(hours) {
  const previous = rows?.[index];
  rows = archive.slice(-hours);
  ranges.forEach((button) =>
    button.setAttribute("aria-pressed", String(Number(button.dataset.hours) === hours)),
  );
  get("interval").textContent = stamp(rows[0]) + " → " + stamp(rows.at(-1)) + " UTC · 2026";
  table();
  select(rows.includes(previous) ? rows.indexOf(previous) : rows.length - 1);
}
ranges.forEach((button) => (button.onclick = () => range(Number(button.dataset.hours))));
chart.onclick = (event) => {
  const x = event.clientX - chart.getBoundingClientRect().left;
  select(Math.round(((x - 36) / (chart.clientWidth - 54)) * (rows.length - 1)));
};
chart.onkeydown = (event) => {
  const next = {
    ArrowLeft: index - 1,
    ArrowDown: index - 1,
    ArrowUp: index + 1,
    ArrowRight: index + 1,
    Home: 0,
    End: rows.length - 1,
  }[event.key];
  if (typeof next === "number") {
    event.preventDefault();
    select(next);
  }
};
field.oninput = () => drafts.set(rows[index].time, field.value);

async function sync(observation) {
  get("save").disabled = field.disabled = true;
  get("retry").hidden = true;
  get("status").textContent = observation ? "Enregistrement…" : "Lecture du journal…";
  let writing = Boolean(observation);
  try {
    if (observation) {
      const result = await window.milk.from("observations").insert(observation);
      if (result.error) throw new Error();
      writing = false;
      drafts.delete(observation.measured_at);
      if (rows[index].time === observation.measured_at) field.value = "";
    }
    const { data, error } = await window.milk.from("observations").select("measured_at,body");
    if (error || !data) throw new Error();
    observations = data;
    get("status").textContent = observation ? "Observation enregistrée." : "";
    get("save").disabled = field.disabled = false;
  } catch {
    observations = null;
    get("status").textContent = writing
      ? "Ajout non confirmé. Rechargez le journal avant de réessayer."
      : "Journal indisponible. Vérifiez la connexion.";
    get("retry").hidden = false;
  }
  table();
  select(index);
}
get("save").onclick = () => {
  const text = field.value.trim();
  if (!text) get("status").textContent = "Saisissez une observation.";
  else sync({ measured_at: rows[index].time, body: text });
};
get("retry").onclick = () => sync();
range(24);
ranges.forEach((button) => (button.disabled = false));
document.querySelector(".monitor").inert = false;
// Drawing the SVG can change the chart's height. Only a new width needs a redraw.
let width = chart.clientWidth;
new ResizeObserver(() => {
  if (!chart.clientWidth || chart.clientWidth === width) return;
  width = chart.clientWidth;
  requestAnimationFrame(plot);
}).observe(chart);
sync();
