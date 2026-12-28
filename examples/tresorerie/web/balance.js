const zone = "Europe/Paris";
const day = 86400000;
const paris = new Intl.DateTimeFormat("sv-SE", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" });
const hour = new Intl.DateTimeFormat("fr-FR", { timeZone: zone, hour: "2-digit", hourCycle: "h23" });
const clock = new Intl.DateTimeFormat("fr-FR", { timeZone: zone, hour: "2-digit", minute: "2-digit" });
const stamp = new Intl.DateTimeFormat("fr-FR", { timeZone: zone, year: "numeric", month: "short", day: "numeric" });
const longDate = new Intl.DateTimeFormat("fr-FR", { timeZone: zone, month: "long", day: "numeric" });
const tickDate = new Intl.DateTimeFormat("fr-FR", { timeZone: "UTC", month: "short", day: "numeric" });
const euro = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR", minimumFractionDigits: 2 });
const shortEuro = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR", notation: "compact", maximumFractionDigits: 1 });
export const money = n => euro.format(n / 100);
export const change = n => (n > 0 ? "+" : "") + money(n);
export const compact = n => shortEuro.format(n / 100);
export const date = time => longDate.format(time);
export const tick = serial => tickDate.format(serial * day);
export const time = ms => clock.format(ms);
export const when = ms => stamp.format(ms) + " à " + time(ms);
export function serial(ms) {
  const values = Object.fromEntries(paris.formatToParts(ms).map(part => [part.type, part.value]));
  return Date.UTC(+values.year, +values.month - 1, +values.day) / day;
}

// For Paris, 08:00 UTC and 08:00 local are always on the same side of
// the DST transition. Derive the offset on the requested calendar day.
export function morning(n) {
  const utc = n * day + 8 * 3600000;
  return utc - (Number(hour.formatToParts(utc).find(part => part.type === "hour").value) - 8) * 3600000;
}

export function expected(now) {
  const today = serial(now);
  return morning(now < morning(today) ? today - 1 : today);
}

export function daily(input) {
  const days = new Map();
  for (const row of input) {
    const at = Date.parse(row.created_at);
    if (!Number.isFinite(at) || !Number.isSafeInteger(row.centimes) || row.devise !== "eur") {
      throw new Error("INVALID_READING");
    }
    const key = serial(at);
    if (!days.has(key) || at > days.get(key).at) {
      days.set(key, { id: row.id, key, at, amount: row.centimes });
    }
  }
  return [...days.values()].sort((a, b) => b.at - a.at);
}

export function delta(rows, current, days) {
  const before = rows.find(row => row.key === current.key - days);
  if (!before) return null;
  const difference = current.amount - before.amount;
  return Number.isSafeInteger(difference) ? difference : null;
}

export function summary(rows, now, demo) {
  const last = rows[0];
  const text = [
    ...(demo ? ["Exemple fictif"] : []),
    "Stripe · Solde disponible en euros",
    money(last.amount) + " le " + when(last.at) + " (Paris)",
  ];
  for (const days of [1, 7]) {
    const diff = delta(rows, last, days);
    if (diff !== null) text.push("Sur " + (days === 1 ? "un jour" : "sept jours") + " · " + change(diff));
  }
  if (last.at < expected(now)) text.push("Relevé attendu manquant. Dernier solde connu.");
  return text.join("\n");
}

// Only for isolated previews. These points are never inserted into storage.
export function sample(now) {
  const first = serial(expected(now)) - 89;
  const recent = [38210, 39127, 38842, 40200, 41770, 41382, 40707, 39193, 39540, 41120,
    43200, 43792, 44380, 44008, 43864, 44230, 42128, 41960, 42802, 43127,
    44312, 43920, 45823, 45740, 46280, 47215, 46100, 45908, 46784.25, 48217.50];
  return Array.from({ length: 90 }, (_, i) => ({
    id: "sample-" + i, devise: "eur", created_at: new Date(morning(first + i)).toISOString(),
    centimes: i < 60 ? Math.round((30320 + i * 139 + 1702 * Math.sin(i / 3) + 652 * Math.cos(i * 3)) * 100)
      : Math.round(recent[i - 60] * 100),
  }));
}
