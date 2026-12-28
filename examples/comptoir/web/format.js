const euros = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" });
export const integer = new Intl.NumberFormat("fr-FR");
export const money = value => euros.format(value / 100);
export function delta(value, previous) {
  const change = previous > 0 ? Math.round((value / previous - 1) * 100) : null;
  const direction = change > 0 ? "up" : change < 0 ? "down" : "";
  const text = change === null ? "Sans référence" : change === 0 ? "Stable" :
    (change > 0 ? "+" : "") + integer.format(change) + " %";
  return { direction, text };
}
