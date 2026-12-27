import { deadlines, isUrgent, remaining, element } from "./deadlines.js";

export function triage(rows, urgentOnly, noteButton) {
  const view = element("section", "");
  view.className = "milk-triage";
  const lanes = element("div", "");
  const notes = deadlines(rows, urgentOnly);
  view.append(
    element("p", "Opérations / Appels d’offres"),
    element("h2", "File de travail"),
    lanes,
  );
  const columns = [["À traiter", notes.filter(isUrgent)]];
  if (!urgentOnly) columns.push(["À planifier", notes.filter((item) => !isUrgent(item))]);
  for (const [heading, items] of columns) {
    const lane = element("section", "");
    lane.append(element("h3", heading + " · " + items.length));
    for (const row of items) {
      const card = element("article", "");
      card.append(
        element("small", row.client),
        element("strong", row.title),
        element("span", remaining(row.days) + " · " + row.date),
        noteButton(row),
      );
      lane.append(card);
    }
    if (!items.length) lane.append(element("p", "Aucun dossier"));
    lanes.append(lane);
  }
  return view;
}
