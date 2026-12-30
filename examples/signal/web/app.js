import { archive } from "./measurements.js";
import { draw } from "./chart.js";

const get = (id) => document.getElementById(id);
const chart = get("chart");
const body = document.querySelector("tbody");
const ranges = document.querySelectorAll("[data-hours]");
const field = get("body");
const drafts = new Map();
const pageSize = 10;
const addedAt = new Intl.DateTimeFormat("fr-FR", {
  dateStyle: "medium", timeStyle: "short", timeZone: "UTC",
});
let rows;
let index;
let selectedTime;
let counts;
let page = 0;
let lastPage = 0;
let request = 0;
let writing = false;
const hour = (row) => row.time.slice(11, 13) + " h";
const stamp = (row) => row.time.slice(8, 10) + " mai · " + hour(row);
const metres = (row) => row.height.toFixed(2).replace(".", ",");
function element(tag, value) {
  const node = document.createElement(tag);
  node.textContent = value;
  return node;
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
  if (selectedTime !== row.time) {
    selectedTime = row.time;
    if (!writing) readJournal();
  }
}

function showCounts() {
  for (const [i, tr] of [...body.rows].entries()) {
    const time = rows[rows.length - 1 - i].time;
    tr.lastChild.textContent = counts ? counts.get(time) ?? 0 : "—";
  }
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
      element("td", "—"),
    );
    body.prepend(tr);
  });
  showCounts();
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
field.oninput = () => {
  drafts.set(selectedTime, field.value);
  get("receipt").textContent = get("message").textContent = "";
};

function busy(message) {
  get("save").disabled = field.disabled = get("refresh").disabled = true;
  get("retry").hidden = get("pages").hidden = true;
  get("entries").replaceChildren();
  get("message").textContent = message;
}
function unavailable(message) {
  counts = null;
  showCounts();
  get("pages").hidden = true;
  get("message").textContent = message;
  get("retry").hidden = false;
}

async function readJournal(next = 0) {
  const current = ++request;
  const offset = next * pageSize;
  busy("Lecture du journal…");
  try {
    const journal = window.milk.from("observations");
    const [summary, notes] = await Promise.all([
      journal.aggregate({ total: "count" }, {
        groupBy: "measured_at",
        window: {
          column: "measured_at", from: archive[0].time,
          to: new Date(Date.parse(archive.at(-1).time) + 3600000).toISOString(),
        },
      }),
      journal.select("body,created_at").eq("measured_at", selectedTime)
        .order("created_at", { ascending: false }).range(offset, offset + pageSize - 1),
    ]);
    // A slower response for a previous hour must never replace this selection.
    if (current !== request) return;
    if (summary.error || notes.error) throw new Error();
    counts = new Map(summary.data.map(({ group, total }) => [group, total]));
    showCounts();
    if (next && !notes.data.length) return readJournal();
    page = next;
    lastPage = Math.max(0, Math.ceil((counts.get(selectedTime) ?? 0) / pageSize) - 1);
    get("first").disabled = get("newer").disabled = page === 0;
    get("last").disabled = get("older").disabled = page >= lastPage;
    get("page").textContent = (page + 1) + " / " + (lastPage + 1);
    get("pages").hidden = !lastPage;
    const entries = notes.data.map((note) => {
      const item = element("li", note.body ?? "Texte indisponible.");
      item.title = "Ajout du " + addedAt.format(new Date(note.created_at)) + " UTC";
      return item;
    });
    if (!entries.length) entries.push(element("li", "Aucune observation à cette heure."));
    get("entries").replaceChildren(...entries);
    get("message").textContent = "";
    get("save").disabled = field.disabled = get("refresh").disabled = false;
  } catch {
    if (current !== request) return;
    unavailable(get("receipt").textContent
      ? "Journal indisponible. Inutile de ressaisir l’observation."
      : "Journal indisponible. Vérifiez la connexion.");
  }
}

get("save").onclick = async () => {
  const text = field.value.trim();
  if (!text) {
    get("message").textContent = "Saisissez une observation.";
    return;
  }
  const row = rows[index];
  writing = true;
  get("receipt").textContent = "";
  busy("Enregistrement…");
  try {
    const { data, error } = await window.milk.from("observations")
      .insert({ measured_at: row.time, body: text });
    if (error || data?.length !== 1) throw new Error();
  } catch {
    unavailable("Ajout non confirmé. Relisez le journal avant de réessayer.");
    return;
  } finally {
    writing = false;
  }
  drafts.delete(row.time);
  if (selectedTime === row.time) field.value = "";
  get("receipt").textContent = "Observation enregistrée pour le " + stamp(row) + " UTC.";
  await readJournal();
};
get("retry").onclick = get("refresh").onclick = () => readJournal();
get("first").onclick = () => readJournal();
get("newer").onclick = () => readJournal(page - 1);
get("older").onclick = () => readJournal(page + 1);
get("last").onclick = () => readJournal(lastPage);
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
