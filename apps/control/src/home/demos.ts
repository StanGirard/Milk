import "../policy.js";
import { PortRequestSchema, ReadySchema, type DbQuery, type PortResponse } from "../../../../packages/core/src/port.js";

// The apps on the front page are the ones in examples/, with the real SDK.
// This file stands in for the server: a team, some rows and no storage.
export type Demo = "conges" | "dejeuner" | "stock";
type Example = Demo | "comptoir";
type Row = Record<string, unknown>;
type Tables = Record<string, Row[]>;

const visitor = { id: "visitor", name: "vous", email: "vous@example.com" };
const iso = (date: Date) =>
  [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(n => String(n).padStart(2, "0")).join("-");

const dated = (date: Date) => ({ month: iso(date).slice(0, 7), day: iso(date) });

let sequence = 0;
function row(user: string, values: Row, age = 0): Row {
  return {
    id: "00000000-0000-4000-8000-" + String(++sequence).padStart(12, "0"), user_id: user.toLowerCase(),
    created_at: new Date(Date.now() - age + sequence).toISOString(), ...values,
  };
}

const seeds: Record<Example, () => Tables> = {
  comptoir: () => ({ ventes: [], releves: [] }),
  conges() {
    const today = new Date();
    const monday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - (today.getDay() + 6) % 7);
    // Weeks from this one, then the days off in that week.
    const plan: [string, number, number, number][] = [
      ["Inès", -3, 0, 4], ["Karim", -2, 2, 4], ["Tom", -1, 0, 1], ["Jeanne", -1, 1, 4],
      ["Inès", 0, 3, 4], ["Tom", 0, 0, 4], ["Karim", 1, 0, 4], ["Jeanne", 1, 4, 4],
      ["Inès", 2, 1, 2], ["Tom", 3, 3, 4], ["Karim", 4, 0, 1], ["Jeanne", 4, 0, 4], ["Inès", 5, 2, 4],
    ];
    return {
      absences: plan.flatMap(([name, week, from, to]) => Array.from({ length: to - from + 1 }, (_, i) =>
        row(name, {
          ...dated(new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + week * 7 + from + i)),
          display_name: name,
        }))),
    };
  },
  dejeuner() {
    const thursday = new Date();
    thursday.setDate(thursday.getDate() + (4 - thursday.getDay() + 7) % 7);
    const places = [
      row("Inès", { name: "Chez Nadia", note: "Couscous le jeudi, 8 min à pied" }),
      row("Tom", { name: "La crêperie du port", note: "Terrasse, 5 min à pied" }),
      row("Karim", { name: "Wok de la gare", note: "Menu du midi à 13 €" }),
      row("Jeanne", { name: "Sandwichs au parc", note: "S’il fait beau" }),
    ];
    const ballots: [string, number][] = [["Inès", 0], ["Karim", 0], ["Tom", 1], ["Jeanne", 3]];
    return {
      places,
      votes: ballots.map(([name, place]) => row(name, {
        week: iso(thursday), place: places[place]!.id, display_name: name,
      })),
    };
  },
  stock() {
    const parts: [string, string, number, number][] = [
      ["Chambres à air 700", "Bac A1", 6, 10], ["Patins de frein", "Bac A3", 8, 5],
      ["Câbles de dérailleur", "Tiroir 2", 4, 9], ["Chaînes 9 vitesses", "Tiroir 4", 3, 1],
      ["Huile de chaîne", "Étagère du bas", 2, 3],
    ];
    const items = parts.map(([name, place, minimum, quantity]) => row("Jeanne", { name, place, minimum, quantity }));
    return {
      items,
      movements: [row("Tom", { day: iso(new Date()), item: items[0]!.id, change: -2, display_name: "Tom" }, 12 * 60000)],
    };
  },
};

// The dashboard uses two grouped sums over ISO calendar dates. Run those
// operations here on the temporary rows just entered by this visitor.
function ledger(rows: Row[], groupBy: string | undefined, window: DbQuery["window"]) {
  if (!window || (groupBy !== "jour" && groupBy !== "canal")) throw new Error();
  const grouped = new Map<string, { group: string; total: number; volume: number }>();
  for (const row of rows) {
    const group = String(row[groupBy]);
    const day = String(row.jour);
    if (day < String(window.from) || day >= String(window.to)) continue;
    const point = grouped.get(group) ?? { group, total: 0, volume: 0 };
    point.total += Number(row.centimes);
    point.volume++;
    grouped.set(group, point);
  }
  return [...grouped.values()];
}

function query(tables: Tables, { table, action, columns, values, filters = [], page, groupBy, window, increment }: DbQuery): Row[] {
  const rows = tables[table];
  if (!Array.isArray(rows)) throw new Error();
  let found = rows.filter(item => filters.every(({ column, value }) => item[column] === value));
  if (action === "aggregate") return ledger(found, groupBy, window);
  if (action === "increment") {
    if (table !== "items" || increment?.column !== "quantity" || increment.append?.table !== "movements") throw new Error();
    const { id, by, min, max, append } = increment;
    const item = rows.find(row => row.id === id);
    if (!item) return [];
    const quantity = Number(item.quantity) + by;
    if (quantity === item.quantity || (min !== undefined && quantity < min) || (max !== undefined && quantity > max)) return [];
    tables.movements.push(row(visitor.id, append.values));
    item.quantity = quantity;
    found = [item];
  }
  if (page) {
    found.sort((a, b) => {
      for (const { column, ascending } of page.order ?? []) {
        const d = String(a[column]).localeCompare(String(b[column]));
        if (d) return ascending ? d : -d;
      }
      return 0;
    });
    found = found.slice(page.offset, page.offset + page.limit);
  }
  if (action === "insert") {
    const added = [values ?? []].flat().map(value => row(visitor.id, value as Row));
    rows.push(...added);
    return added;
  }
  if (action === "update") for (const item of found) Object.assign(item, values);
  if (action === "delete") tables[table] = rows.filter(item => !found.includes(item));
  const keys = columns?.split(",").map(key => key.trim());
  return found.map(item => keys ? Object.fromEntries(keys.map(key => [key, item[key] ?? null])) : { ...item });
}

// Answers one frame until it is removed.
export function serve(frame: HTMLIFrameElement, demo: Example) {
  const waits = new Set<number>();
  const tables = seeds[demo]();
  const ports: MessagePort[] = [];
  function connect(event: MessageEvent<unknown>) {
    if (event.source !== frame.contentWindow || !ReadySchema.safeParse(event.data).success) return;
    // On a busy page the app can ask twice before it hears the answer. It
    // keeps the first port, so an earlier one must stay open.
    const channel = new MessageChannel();
    ports.push(channel.port1);
    channel.port1.onmessage = ({ data }) => {
      const parsed = PortRequestSchema.safeParse(data);
      if (!parsed.success) return;
      const { id, op, args } = parsed.data;
      let response: PortResponse;
      try {
        // The only writer here is the demo itself, which refreshes after
        // every save. A second watch waits instead of spinning in a loop.
        if (op === "db.watch" && args.cursor) {
          const timer = window.setTimeout(() => {
            waits.delete(timer);
            channel.port1.postMessage({ id, ok: true, data: { cursor: "0" } });
          }, 12000);
          waits.add(timer);
          return;
        }
        response = { id, ok: true, data: op === "db.query" ? query(tables, args) : op === "db.watch"
          ? { cursor: "0" } : op === "auth.user" ? visitor : op === "services.status"
          ? { environment: "preview", email: "off", storage: "off" } : null } as PortResponse;
      } catch {
        response = { id, ok: false, error: { code: "INVALID_QUERY", message: "Requête invalide." } };
      }
      channel.port1.postMessage(response);
    };
    frame.contentWindow!.postMessage({ type: "milk:connect", v: 1 }, "*", [channel.port2]);
  }
  addEventListener("message", connect);
  return () => {
    removeEventListener("message", connect);
    for (const timer of waits) clearTimeout(timer);
    for (const port of ports) port.close();
  };
}
