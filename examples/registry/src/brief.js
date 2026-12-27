import { deadlines, remaining, element } from "./deadlines.js"

/**
 * @param {Array<{title:string, client:string, days:number}>} rows
 * @returns {HTMLElement}
 */
export function brief(rows, urgentOnly = false) {
  const view = element("section", "")
  view.className = "milk-brief"
  const title = element("h2", "Le Brief")
  const list = element("ol", "")
  const notes = deadlines(rows, urgentOnly)
  view.append(element("p", "Les appels d’offres     /     Édition du matin"), title, list)
  for (const [i, row] of notes.entries()) {
    const item = element("li", "")
    const text = element("div", "")
    text.append(element("strong", row.title), element("small", row.client))
    item.append(element("em", String(i + 1).padStart(2, "0")), text, element("span", remaining(row.days)))
    list.append(item)
  }
  if (!notes.length) view.append(element("p", "Aucune échéance à venir."))
  return view
}
