// Kept independent of the schema library so it also fits in the browser SDK.
export const metricFormats = ["number", "eur", "cents", "percent"] as const;
export type MetricFormat = typeof metricFormats[number];
export const tones = { blue: "#214ec9", green: "#14734d", purple: "#6a36bd", orange: "#b54813" };
export type Trend = {
  table: string; column: string; label: string; points: number; format: MetricFormat; tone: keyof typeof tones;
};

const identifier = /^[a-z][a-z0-9_]{0,62}$/;
export function parseTrend(attrs: Record<string, string | undefined>): Trend | undefined {
  const { table, column, label = column, format = "number", tone = "blue", points = "30" } = attrs;
  if (!table || !identifier.test(table) || !column || !identifier.test(column) ||
      !label?.trim() || label.length > 80 || /[\x00-\x1f\x7f]/.test(label) ||
      !/^(?:[2-9]|[1-8][0-9]|90)$/.test(points) ||
      !metricFormats.some(value => value === format) || !Object.hasOwn(tones, tone)) return;
  return { table, column, label: label.trim(), points: Number(points),
    format: format as MetricFormat, tone: tone as Trend["tone"] };
}

export function metricFormatter(format: MetricFormat) {
  const money = format === "cents" || format === "eur";
  const number = new Intl.NumberFormat("fr-FR", money
    ? { style: "currency", currency: "EUR" } : { maximumFractionDigits: 8 });
  return (value: number) => number.format(format === "cents" ? value / 100 : value) + (format === "percent" ? " %" : "");
}
