import { PortRequestSchema, ReadySchema, type PortResponse } from "../../../../packages/core/src/index.js";

// The apps on the front page are the ones in examples/, with the real SDK.
// This file stands in for the server: a team, some rows and no storage.
export type Demo = "conges" | "dejeuner" | "stock";
type Row = Record<string, unknown>;
type Tables = Record<string, Row[]>;

const visitor = { id: "visitor", name: "vous", email: "vous@example.com" };
const day = 864e5;
const iso = (date: Date) =>
  [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(n => String(n).padStart(2, "0")).join("-");

let sequence = 0;
function row(user: string, values: Row, age = 0): Row {
  return {
    id: "demo-" + ++sequence, user_id: user.toLowerCase(),
    created_at: new Date(Date.now() - age + sequence).toISOString(), ...values,
  };
}

const seeds: Record<Demo, () => Tables> = {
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
          day: iso(new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + week * 7 + from + i)),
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
      ["Chambres à air 700", "Bac A1", 6, 12], ["Patins de frein", "Bac A3", 8, 5],
      ["Câbles de dérailleur", "Tiroir 2", 4, 9], ["Chaînes 9 vitesses", "Tiroir 4", 3, 1],
      ["Huile de chaîne", "Étagère du bas", 2, 3],
    ];
    const items = parts.map(([name, place, minimum]) => row("Jeanne", { name, place, minimum }, 40 * day));
    return {
      items,
      movements: [
        ...parts.map(([,,, count], i) => row("Jeanne", { item: items[i]!.id, change: count, display_name: "Jeanne" }, 6 * day)),
        row("Tom", { item: items[0]!.id, change: -2, display_name: "Tom" }, 12 * 60000),
      ],
    };
  },
};

function query(tables: Tables, { table, action, columns, values, filters = [] }: {
  table: string; action: string; columns?: string; values?: Row | Row[]; filters?: { column: string; value?: unknown }[];
}): Row[] {
  const rows = tables[table];
  if (!rows) throw new Error();
  const found = rows.filter(item => filters.every(({ column, value }) => item[column] === value));
  if (action === "insert") {
    const added = [values ?? []].flat().map(value => row(visitor.id, value));
    rows.push(...added);
    return added;
  }
  if (action === "update") for (const item of found) Object.assign(item, values);
  if (action === "delete") tables[table] = rows.filter(item => !found.includes(item));
  const keys = columns?.split(",").map(key => key.trim());
  return found.map(item => keys ? Object.fromEntries(keys.map(key => [key, item[key] ?? null])) : { ...item });
}

// Answers one frame until it is removed.
export function serve(frame: HTMLIFrameElement, demo: Demo) {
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
        response = { id, ok: true, data: op === "db.query" ? query(tables, args as never) : op === "auth.user" ? visitor : null } as PortResponse;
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
    for (const port of ports) port.close();
  };
}
