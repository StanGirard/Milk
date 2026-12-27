export const isUrgent = (row) => row.days <= 2;

export function deadlines(rows, urgentOnly = false) {
  return rows
    .filter((row) => Number.isInteger(row.days) && row.days >= 0 && (!urgentOnly || isUrgent(row)))
    .sort((a, b) => a.days - b.days);
}

export function remaining(days) {
  return days === 0 ? "Aujourd’hui" : days === 1 ? "Demain" : "J − " + days;
}

export function element(tag, value) {
  const el = document.createElement(tag);
  el.textContent = value;
  return el;
}

function localDay(date) {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000;
}

export function tender(item, now, samples = false) {
  const deadline = item?.deadline;
  if (typeof deadline !== "string") return null;
  const date = new Date(/^\d{4}-\d{2}-\d{2}$/.test(deadline) ? deadline + "T00:00:00" : deadline);
  const days = localDay(date) - localDay(now);
  if (!(days >= 0 && days <= 7)) return null;
  const title = String(item.title || "Marché sans titre");
  const client = String(item.buyer?.name || item.buyer || "Acheteur non précisé");
  const id =
    [item.externalId, item.opportunityId].find(
      (value) => (typeof value === "string" && value.trim()) || Number.isFinite(value),
    ) ?? JSON.stringify([title, client, deadline]);
  return {
    key: (samples ? "sample:" : "crispy:") + id,
    title,
    client,
    days,
    date: date.toLocaleDateString("fr-FR", { day: "numeric", month: "short" }),
  };
}
