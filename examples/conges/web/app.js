import { holiday } from "./holidays.js";

const { milk } = window;
const get = (id) => document.getElementById(id);
const long = new Intl.DateTimeFormat("fr-FR", { weekday: "long", day: "numeric", month: "long" });
const title = new Intl.DateTimeFormat("fr-FR", { month: "long", year: "numeric" });
const now = new Date();
let shown = new Date(now.getFullYear(), now.getMonth(), 1);
let user;
// What the server holds, by day, then by person. Only for the months in `known`.
const saved = new Map();
const known = new Set();
// My own changes until the server has them all.
const pending = new Map();
let stroke;
let refused = false;

const iso = (date) =>
  [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
const add = (date, days) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
const plural = (count, word) => count + " " + word + (count > 1 ? "s" : "");
const ready = (day) => known.has(day.slice(0, 7));
const mine = (day) => pending.get(day) ?? Boolean(saved.get(day)?.has(user?.id));

function away(day) {
  const people = new Map(saved.get(day));
  if (pending.get(day)) people.set(user.id, user.name);
  else if (pending.has(day)) people.delete(user.id);
  return people;
}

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

// One colour per person, in the order the team appears.
const tints = new Map();
function tint(id) {
  if (id === user?.id) return "me";
  if (!tints.has(id)) tints.set(id, "p" + (tints.size % 6));
  return tints.get(id);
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
  const today = iso(new Date());
  const weeks = [];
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
      cell.classList.toggle("today", day === today);
      if (!off) {
        const others = [...away(day)].filter(([id]) => id !== user?.id).map(([, name]) => name);
        cell.dataset.day = day;
        cell.disabled = !ready(day);
        cell.setAttribute("aria-pressed", String(mine(day)));
        cell.setAttribute("aria-label", long.format(date) + (others.length ? ", absents : " + others.join(", ") : ""));
      }
      row.append(cell);
    });
    row.append(...absent);
    weeks.push(row);
    cursor = add(cursor, 7);
  } while (cursor.getMonth() === shown.getMonth());
  update(calendar, weeks);
  if (focused) calendar.querySelector(`[data-day="${focused}"]`)?.focus();
  const month = iso(shown).slice(0, 7);
  if (!known.has(month)) {
    get("status").textContent = "Chargement…";
    return;
  }
  const count = [...new Set([...saved.keys(), ...pending.keys()])].filter((day) => day.startsWith(month) && mine(day)).length;
  get("status").textContent = count ? plural(count, "jour") + " pour vous ce mois-ci" : "Cliquez sur vos jours d’absence.";
}

// The month on screen and its neighbours, whose days also appear in the grid.
const around = () => [-1, 0, 1].map((n) => iso(new Date(shown.getFullYear(), shown.getMonth() + n, 1)).slice(0, 7));

async function read() {
  try {
    user = await milk.auth.getUser();
    const months = around();
    const results = await Promise.all(
      months.map((month) => milk.from("absences").select("day, user_id, display_name").eq("month", month)),
    );
    const failed = results.find((result) => result.error);
    if (failed) throw failed.error;
    for (const day of [...saved.keys()]) if (months.includes(day.slice(0, 7))) saved.delete(day);
    for (const { day, user_id: id, display_name: name } of results.flatMap((result) => result.data)) {
      if (!saved.has(day)) saved.set(day, new Map());
      saved.get(day).set(id, name || "Membre");
    }
    for (const month of months) known.add(month);
    if (waiting === 1 && !stroke) pending.clear();
    get("retry").hidden = true;
    render();
  } catch {
    known.clear();
    pending.clear();
    render();
    get("status").textContent = "Calendrier indisponible.";
    get("retry").hidden = false;
  }
  if (refused) get("status").textContent = "Jours non enregistrés. Réessayez.";
  refused = false;
}

// One request after the other, so a quick second click never overtakes the
// first. The last one reads the calendar again, with everyone's changes.
let queue = Promise.resolve();
let waiting = 0;
function enqueue(task) {
  waiting += 1;
  queue = queue.then(task).then(() => {
    waiting -= 1;
  });
}
const load = () => enqueue(read);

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
    pending.set(between, stroke.on);
  }
  render();
}

function save({ on, days }) {
  enqueue(async () => {
    const table = milk.from("absences");
    const results = on
      ? [await table.insert([...days].map((day) => ({ month: day.slice(0, 7), day, display_name: user.name || "Membre" })))]
      : await Promise.all([...days].map((day) => table.delete().eq("day", day).eq("user_id", user.id)));
    refused ||= results.some((result) => result.error);
    if (waiting === 1) await read();
  });
}

function target(event) {
  const day = event.target.closest("[data-day]")?.dataset.day;
  return day && ready(day) ? day : undefined;
}
function finish() {
  if (stroke?.days.size) save(stroke);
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
// The page scrolls after all, so the stroke was not meant.
addEventListener("pointercancel", () => {
  for (const day of stroke?.days ?? []) pending.delete(day);
  stroke = undefined;
  render();
});

const turn = (months) => () => {
  shown = new Date(shown.getFullYear(), shown.getMonth() + months, 1);
  render();
  load();
};
get("previous").onclick = turn(-1);
get("next").onclick = turn(1);
get("retry").onclick = load;
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) load();
});
render();
load();
