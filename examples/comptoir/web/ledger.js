const date = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Paris" });
export const today = () => date.format(new Date());
export const shift = (iso, days) => new Date(Date.parse(iso) + days * 86400000).toISOString().slice(0, 10);
export const channels = ["Boutique", "En ligne", "Marchés", "Partenaires"];
const labels = ["Sélection du jour", "Coffret découverte", "Commande atelier", "Assortiment maison",
  "Édition saisonnière", "Box mensuelle", "Carte cadeau", "Commande de groupe"];
const metrics = { total: { op: "sum", column: "centimes" }, volume: "count" };
export const pageSize = 12;

// The demo lives only in memory. It never writes a seed into a shared database.
function example(end) {
  const sales = [];
  const history = [];
  let total = 0;
  let volume = 0;
  for (let i = 0; i < 60; i++) {
    const jour = shift(end, i - 59);
    const count = Math.round(8 + i / 6 + 4 * Math.sin(i * 1.15) + 2.5 * Math.sin(i * 2.66));
    for (let n = 0; n < count; n++) {
      const centimes = 1200 + (i * 197 + n * 1177) % 5300;
      const canal = channels[[0, 1, 0, 3, 0, 1, 2, 0, 1, 2][(i + n) % 10]];
      sales.push({ jour, canal, centimes, libelle: labels[(n + i * 5) % labels.length] });
      total += centimes;
      volume++;
    }
    history.push({ jour, total, volume });
  }
  return { sales: sales.reverse(), history: history.reverse() };
}

function group(rows, key, from, to) {
  const groups = new Map();
  for (const row of rows) {
    if (row.jour < from || row.jour >= to) continue;
    const value = row[key];
    const current = groups.get(value) ?? { group: value, total: 0, volume: 0 };
    current.total += row.centimes;
    current.volume++;
    groups.set(value, current);
  }
  return [...groups.values()];
}

async function unwrap(query) {
  const { data, error } = await query;
  if (error) throw error;
  return data;
}

export async function read({ view, channel, date, page, days, source }) {
  const end = today();
  const to = shift(end, 1);
  const from = shift(to, -days);
  const start = shift(from, -days);
  const count = view === "overview" ? 5 : pageSize;
  const offset = page * count;
  const sales = milk.from("ventes");
  const history = view === "history";
  let rows = [];
  let trend = [];
  let distribution = [];
  if (source !== "example") {
    let list = (history ? milk.from("releves") : sales).select()
      .order("jour", { ascending: false }).order("created_at", { ascending: false });
    if (channel && !history) list = list.eq("canal", channel);
    if (date && !history) list = list.eq("jour", date);
    const requests = [unwrap(list.range(offset, offset + count))];
    if (view === "overview") requests.push(
      unwrap(sales.aggregate(metrics, { groupBy: "jour", window: { column: "jour", from: start, to } })),
      unwrap(sales.aggregate(metrics, { groupBy: "canal", window: { column: "jour", from, to } })),
    );
    [rows, trend = [], distribution = []] = await Promise.all(requests);
  }
  const demo = source === "example" || (source === "auto" && view === "overview" && !rows.length);
  if (demo) {
    const { sales, history: snapshots } = example(end);
    const filtered = history ? snapshots : sales.filter(row => (!channel || row.canal === channel) && (!date || row.jour === date));
    rows = filtered.slice(offset, offset + count + 1);
    trend = group(sales, "jour", start, to);
    distribution = group(sales, "canal", from, to);
  }
  const byDay = new Map(trend.map(row => [row.group, row]));
  const series = Array.from({ length: days * 2 }, (_, index) => {
    const day = shift(start, index);
    const { total = 0, volume = 0 } = byDay.get(day) ?? {};
    return { day, total, volume, average: volume ? total / volume : 0 };
  });
  const shares = channels.map(label => ({ label, value: distribution.find(row => row.group === label)?.total ?? 0 }));
  const others = distribution.filter(row => !channels.includes(row.group));
  if (others.length) shares.push({ label: "Autres", value: others.reduce((sum, row) => sum + row.total, 0) });
  return { demo, end, rows: rows.slice(0, count), more: rows.length > count,
    shares, current: series.slice(days), previous: series.slice(0, days) };
}

export function totals(days) {
  const total = days.reduce((sum, day) => sum + day.total, 0);
  const volume = days.reduce((sum, day) => sum + day.volume, 0);
  return { total, volume, average: volume ? total / volume : 0 };
}

// An edit made from an outdated dialog must never overwrite someone else's.
export async function change(previous, next) {
  const sales = milk.from("ventes");
  if (!previous) return unwrap(sales.insert(next));
  let query = next ? sales.update(next) : sales.delete();
  for (const key of ["id", "libelle", "jour", "centimes", "canal"]) query = query.eq(key, previous[key]);
  const result = await unwrap(query);
  if (!result.length) throw new Error("conflict");
}
