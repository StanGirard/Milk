// Shared by deployment checks and the browser SDK, without a schema runtime.
export const metricFormats = ["number", "eur", "cents", "percent"] as const;
export type MetricFormat = typeof metricFormats[number];
export const tones = { blue: "#214ec9", green: "#14734d", purple: "#6a36bd", orange: "#b54813" };
export const operations = ["latest", "sum", "avg", "min", "max", "count"] as const;
export type Operation = typeof operations[number];
type Attributes = Record<string, string | undefined>;
type Base = { table: string; label: string; tone: keyof typeof tones; live?: boolean };
type Measurement = Base & { format: MetricFormat; days?: 7 | 30 | 90; freshness?: number; job?: string };
export type Trend = Measurement & { column: string; points: number; operation?: Operation };
export type Indicator = Measurement & { column?: string; operation: Operation; compare: boolean };
export type Grid = Base & { columns: string[]; labels: string[]; size: number; detail?: string[]; action?: string };
export type Documents = {
  label: string; tone: Base["tone"]; visibility: "personal" | "team"; upload: boolean; selectable: boolean;
};

const identifier = /^[a-z][a-z0-9_]{0,62}$/;
export const isSeriesJob = (name: string) => identifier.test(name) && name !== "constructor" && name !== "prototype";
const title = (label: string) => !!label.trim() && label.length <= 80 && !/[\x00-\x1f\x7f]/.test(label);
const flag = (value?: string) => value === undefined || value === "" || value === "true" || value === "false";

function base(attrs: Attributes, fallback?: string): Base | undefined {
  const { table, label = fallback, tone = "blue", live } = attrs;
  if (!table || !identifier.test(table) || !label || !title(label) || !Object.hasOwn(tones, tone) || !flag(live)) return;
  return { table, label: label.trim(), tone: tone as Base["tone"], ...(live !== undefined && live !== "false" && { live: true }) };
}

export function measurementIssue(attrs: Attributes) {
  if (attrs.job !== undefined && !isSeriesJob(attrs.job)) return 'Use the bare job name, for example job="sync_stats".';
  const freshness = attrs["stale-after"] ?? attrs.freshness;
  if (freshness !== undefined && (!/^[1-9]\d{0,5}$/.test(freshness) ||
      (attrs.freshness !== undefined && freshness !== attrs.freshness))) {
    return "Set stale-after or freshness to one whole number of minutes from 1 to 999999.";
  }
}

function measurement(attrs: Attributes): Measurement | undefined {
  const { column, format = "number", period, job, operation } = attrs;
  const freshness = attrs["stale-after"] ?? attrs.freshness;
  const shared = base(attrs, column ?? attrs.table);
  if (!shared || measurementIssue(attrs) || !metricFormats.some(f => f === format) ||
      (operation !== undefined && !operations.some(o => o === operation)) ||
      (period !== undefined && !/^(?:7|30|90)d$/.test(period))) return;
  return { ...shared, format: format as MetricFormat,
    ...(job && { job }), ...(job && attrs.live === undefined && { live: true }),
    ...(period && { days: parseInt(period, 10) as 7 | 30 | 90 }), ...(freshness && { freshness: Number(freshness) }) };
}

export function parseTrend(attrs: Attributes): Trend | undefined {
  const { column, points = "30", operation } = attrs;
  const shared = measurement(attrs);
  if (!shared || !column || !identifier.test(column) || !/^(?:[2-9]|[1-8][0-9]|90)$/.test(points) ||
      attrs.compare !== undefined || (shared.days ? attrs.points !== undefined || operation === "count" : operation !== undefined)) return;
  return { ...shared, column, points: Number(points), ...(shared.days && { operation: (operation ?? "latest") as Operation }) };
}

export function parseMetric(attrs: Attributes): Indicator | undefined {
  const { column, operation } = attrs;
  const shared = measurement(attrs);
  const compare = attrs.compare !== undefined && attrs.compare !== "false";
  if (!shared || !operation || !flag(attrs.compare) || attrs.points !== undefined ||
      (operation === "count" ? column !== undefined : !column || !identifier.test(column)) ||
      (compare && !shared.days && operation !== "latest")) return;
  return { ...shared, ...(column && { column }), operation: operation as Operation, compare };
}

export function parseGrid(attrs: Attributes): Grid | undefined {
  const shared = base(attrs, attrs.table);
  const split = (value: string) => value.split(",").map(key => key.trim());
  const valid = (cols: string[]) => cols.length <= 12 && new Set(cols).size === cols.length &&
    cols.every(key => identifier.test(key) && key !== "user_id");
  const columns = attrs.columns === "auto" || attrs.columns === undefined ? [] : split(attrs.columns);
  const detail = attrs.detail === undefined ? undefined : attrs.detail === "auto" ? [] : split(attrs.detail);
  const labels = attrs.labels?.split("|").map(x => x.trim()) ?? columns.map(k => k.replaceAll("_", " "));
  const size = attrs["page-size"] ?? "10";
  if (!shared || !valid(columns) || (detail && !valid(detail)) ||
      !/^(?:[1-9]|[1-4][0-9]|50)$/.test(size) || labels.length !== columns.length || !labels.every(title)) return;
  const action = attrs["row-action"] ?? (detail ? "Ouvrir" : undefined);
  if (action !== undefined && !title(action)) return;
  return { ...shared, columns, labels, size: Number(size), ...(detail && { detail }), ...(action && { action }) };
}

export function parseDocuments(attrs: Attributes): Documents | undefined {
  const { visibility = "personal", upload, selectable, tone = "blue" } = attrs;
  const label = attrs.label ?? (visibility === "team" ? "Documents de l’équipe" : "Mes documents");
  if ((visibility !== "personal" && visibility !== "team") || !flag(upload) || !flag(selectable) ||
      !title(label) || !Object.hasOwn(tones, tone)) return;
  return { label: label.trim(), tone: tone as Base["tone"], visibility, upload: upload !== undefined && upload !== "false",
    selectable: selectable !== undefined && selectable !== "false" };
}

export function metricFormatter(format: MetricFormat) {
  const money = format === "cents" || format === "eur";
  const number = new Intl.NumberFormat("fr-FR", money
    ? { style: "currency", currency: "EUR" } : { maximumFractionDigits: 8 });
  return (value: number) => number.format(format === "cents" ? value / 100 : value) + (format === "percent" ? " %" : "");
}
