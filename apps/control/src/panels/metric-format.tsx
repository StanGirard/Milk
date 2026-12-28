import { metricFormats, type MetricFormat } from "../../../../packages/core/src/trends.js";

const labels = {
  number: "Nombre", eur: "Euros", cents: "Centimes en euros", percent: "Pourcentage (12 → 12 %)",
};
export function FormatField({ value, change }: { value: MetricFormat; change(next: MetricFormat): void }) {
  return <label>Format de la valeur
    <select value={value} onChange={event => change(event.target.value as MetricFormat)}>
      {metricFormats.map(key => <option key={key} value={key}>{labels[key]}</option>)}
    </select>
  </label>;
}
