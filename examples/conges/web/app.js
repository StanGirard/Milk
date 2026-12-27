import { holiday } from "./holidays.js";

const { milk } = window;
const get = (id) => document.getElementById(id);
const long = new Intl.DateTimeFormat("fr-FR", { weekday: "long", day: "numeric", month: "long" });
const title = new Intl.DateTimeFormat("fr-FR", { month: "long", year: "numeric" });
const today = new Date();
let shown = new Date(today.getFullYear(), today.getMonth(), 1);
let user;
let ready = false;
// day -> Map(user id -> display name)
let absences = new Map();
let stroke;

const iso = (date) =>
  [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
const add = (date, days) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
const plural = (count, word) => count + " " + word + (count > 1 ? "s" : "");
const away = (day) => absences.get(day) ?? new Map();
const mine = (day) => away(day).has(user?.id);

function element(tag, className, text = "") {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

function mark(day, id, name) {
  if (!absences.has(day)) absences.set(day, new Map());
  absences.get(day).set(id, name);
}

// One colour per person, in the order the team appears in the calendar.
function tint(id) {
  if (id === user?.id) return "me";
  const people = [...new Set([...absences.values()].flatMap((day) => [...day.keys()]))].filter((key) => key !== user?.id);
  return "p" + (people.sort().indexOf(id) % 6);
}

// Absences in a row become one bar. Bars that overlap go on separate lines.
function bars(week) {
  const people = new Map(week.flatMap((date) => [...away(iso(date))]));
  const lines = [];
  const result = [];
  for (const [id, name] of [...people].sort(([a], [b]) => (a === user?.id ? -1 : b === user?.id ? 1 : a < b ? -1 : 1))) {
    let start;
    for (let i = 0; i <= 7; i++) {
      const present = i < 7 && away(iso(week[i])).has(id);
      if (present) start ??= i;
      else if (start !== undefined) {
        let line = lines.findIndex((end) => end <= start);
        if (line < 0) line = lines.length;
        lines[line] = i;
        const bar = element("span", "bar " + tint(id), id === user?.id ? "Vous" : name);
        bar.style.gridArea = `${line + 2} / ${start + 1} / auto / ${i + 1}`;
        result.push(bar);
        start = undefined;
      }
    }
  }
  return { bars: result, lines: lines.length };
}

function render() {
  const focused = document.activeElement?.dataset?.day;
  get("month").textContent = title.format(shown);
  const calendar = get("calendar");
  calendar.replaceChildren();
  let cursor = add(shown, -((shown.getDay() + 6) % 7));
  do {
    const week = Array.from({ length: 7 }, (_, i) => add(cursor, i));
    const row = element("div", "week");
    const { bars: absent, lines } = bars(week);
    row.style.setProperty("--lines", String(Math.max(1, lines)));
    week.forEach((date, i) => {
      const day = iso(date);
      const name = holiday(date);
      const off = i > 4 || name;
      const cell = element(off ? "div" : "button", "day");
      cell.style.gridColumn = String(i + 1);
      cell.append(element("span", "number", String(date.getDate())));
      if (name) cell.append(element("small", "", name));
      cell.classList.toggle("outside", date.getMonth() !== shown.getMonth());
      cell.classList.toggle("off", Boolean(off));
      cell.classList.toggle("today", day === iso(today));
      if (!off) {
        const others = [...away(day)].filter(([id]) => id !== user?.id).map(([, name]) => name);
        cell.dataset.day = day;
        cell.disabled = !ready;
        cell.setAttribute("aria-pressed", String(mine(day)));
        cell.setAttribute("aria-label", long.format(date) + (others.length ? ", absents : " + others.join(", ") : ""));
      }
      row.append(cell);
    });
    row.append(...absent);
    calendar.append(row);
    cursor = add(cursor, 7);
  } while (cursor.getMonth() === shown.getMonth());
  if (focused) calendar.querySelector(`[data-day="${focused}"]`)?.focus();
  if (!ready) return;
  const month = iso(shown).slice(0, 7);
  const count = [...absences.keys()].filter((day) => day.startsWith(month) && mine(day)).length;
  get("status").textContent = count ? plural(count, "jour") + " pour vous ce mois-ci" : "Cliquez sur vos jours d’absence.";
}

async function load() {
  get("retry").hidden = true;
  try {
    user = await milk.auth.getUser();
    const { data, error } = await milk.from("absences").select("day, user_id, display_name");
    if (error) throw error;
    absences = new Map();
    for (const row of data) if (row.day) mark(row.day, row.user_id, row.display_name || "Membre");
    ready = true;
    render();
  } catch {
    ready = false;
    render();
    get("status").textContent = "Calendrier indisponible.";
    get("retry").hidden = false;
  }
}

// A fast pointer skips days, so each move fills the way from the last one.
function paint(day) {
  // Drawing puts a new button under the pointer, which enters it again.
  if (day === stroke.last) return;
  const days = [...get("calendar").querySelectorAll("[data-day]")].map((cell) => cell.dataset.day);
  const [from, to] = [stroke.last ?? day, day].sort();
  stroke.last = day;
  for (const between of days) {
    if (between < from || between > to || mine(between) === stroke.on) continue;
    stroke.days.add(between);
    if (stroke.on) mark(between, user.id, user.name || "Membre");
    else absences.get(between).delete(user.id);
  }
  render();
}

async function save({ on, days }) {
  if (!days.size) return;
  const table = milk.from("absences");
  const results = on
    ? [await table.insert([...days].map((day) => ({ day, display_name: user.name || "Membre" })))]
    : await Promise.all([...days].map((day) => table.delete().eq("day", day).eq("user_id", user.id)));
  if (!results.some((result) => result.error)) return;
  await load();
  get("status").textContent = "Jours non enregistrés. Réessayez.";
}

const target = (event) => (ready ? event.target.closest("[data-day]")?.dataset.day : undefined);
function finish() {
  if (stroke) void save(stroke);
  stroke = undefined;
}
// A mouse paints several days in one stroke. A finger scrolls the page, so
// touch sets one day at a time with a click, like the keyboard.
let mouse = false;
const calendar = get("calendar");
calendar.addEventListener("pointerdown", (event) => {
  mouse = event.pointerType !== "touch";
  const day = target(event);
  if (!day || !mouse || event.button) return;
  stroke = { on: !mine(day), days: new Set() };
  paint(day);
});
calendar.addEventListener("pointerover", (event) => {
  const day = target(event);
  if (stroke && day) paint(day);
});
calendar.addEventListener("click", (event) => {
  const day = target(event);
  if (!day || (mouse && event.detail)) return;
  stroke = { on: !mine(day), days: new Set() };
  paint(day);
  finish();
});
addEventListener("pointerup", finish);
addEventListener("pointercancel", finish);

const turn = (months) => () => {
  shown = new Date(shown.getFullYear(), shown.getMonth() + months, 1);
  render();
};
get("previous").onclick = turn(-1);
get("next").onclick = turn(1);
get("retry").onclick = load;
render();
void load();
