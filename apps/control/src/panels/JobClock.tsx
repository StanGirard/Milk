import { useState } from "react";
import type { JobStatus } from "../../../../packages/core/src/index.js";
import { dailyTime } from "./job-draft.js";
import "./services.css";

const zones = ["UTC", ...Intl.supportedValuesOf("timeZone")];
const frequencies = [
  ["0 8 * * *", "Tous les jours à 8 h"], ["0 9 * * 1-5", "En semaine à 9 h"],
  ["0 9 * * 1", "Le lundi à 9 h"], ["0 0 1 * *", "Le 1er du mois à minuit"],
  ["0 * * * *", "Toutes les heures"], ["*/15 * * * *", "Toutes les 15 minutes"],
];
export function JobClock({ current, hourly }: { current?: JobStatus; hourly?: boolean }) {
  const pattern = current?.definition.cron ?? (hourly ? "0 * * * *" : frequencies[0][0]);
  const clock = dailyTime(pattern);
  const [frequency, setFrequency] = useState(frequencies.some(([key]) => key === pattern) ? pattern : clock ? "daily" : "");
  const [time, setTime] = useState(clock ?? "08:00");
  const [expression, setExpression] = useState(pattern);
  return <>
    <div className="job-pair">
      <label>Fréquence
        <select name="preset" autoFocus={!!current} value={frequency} onChange={e => setFrequency(e.target.value)}>
          {frequencies.map(([value, name]) => <option key={value} value={value}>{name}</option>)}
          <option value="daily">Chaque jour à…</option>
          <option value="">Cron personnalisé</option>
        </select>
      </label>
      <label>Fuseau horaire
        <input name="timezone" list="job-zones" required maxLength={100}
          defaultValue={current ? current.definition.timezone ?? "UTC" : Intl.DateTimeFormat().resolvedOptions().timeZone} />
        <datalist id="job-zones">{zones.map(zone => <option key={zone}>{zone}</option>)}</datalist>
      </label>
    </div>
    {frequency === "daily" && <label>Heure d’exécution
      <input type="time" name="dailyTime" required value={time} onChange={event => setTime(event.target.value)} />
    </label>}
    {!frequency && <label>Expression cron à cinq champs
      <input name="cron" placeholder="30 7 * * 1-5" value={expression} onChange={event => setExpression(event.target.value)}
        required maxLength={128} />
      <small>Minutes · heures · jour du mois · mois · jour de la semaine</small>
    </label>}
  </>;
}
