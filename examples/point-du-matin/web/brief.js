import { deadlines, remaining, element } from "./deadlines.js";

export function brief(rows, urgentOnly, noteButton) {
  const view = element("section", "");
  view.className = "milk-brief";
  const list = element("ol", "");
  const notes = deadlines(rows, urgentOnly);
  view.append(element("h2", "Les échéances · " + notes.length), list);
  for (const [i, row] of notes.entries()) {
    const item = element("li", "");
    const text = element("div", "");
    text.append(element("small", row.client), element("strong", row.title));
    const date = element("div", "");
    date.append(element("span", remaining(row.days)), element("time", row.date));
    item.append(element("em", String(i + 1).padStart(2, "0")), text, date, noteButton(row));
    list.append(item);
  }
  if (!notes.length) view.append(element("p", "Aucune échéance sur cette période."));
  return view;
}
