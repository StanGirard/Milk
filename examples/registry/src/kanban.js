function element(tag, text = "") {
  const node = document.createElement(tag)
  node.textContent = text
  return node
}

/**
 * @typedef {{id:string, title:string, column:string, detail?:string}} Task
 * @param {{label:string, columns:Record<string,string>, tasks:Task[],
 * onMove?:(id:string, next:string, previous:string)=>Promise<void>}} options
 */
export function kanban({ label, columns, tasks, onMove }) {
  const lanes = Object.entries(columns)
  if (!lanes.length || tasks.some(task => !Object.hasOwn(columns, task.column))) {
    throw new RangeError("Colonne inconnue")
  }
  const cards = tasks.map(task => ({ ...task }))
  const view = element("section")
  view.className = "milk-kanban"
  view.setAttribute("aria-label", label)
  const board = element("div")
  const status = element("p")
  status.setAttribute("role", "status")
  view.append(board, status)
  const groups = new Map()
  let saving = false

  function updateCounts() {
    for (const { lane, count, empty } of groups.values()) {
      const size = lane.querySelectorAll("article").length
      count.textContent = size
      empty.hidden = size !== 0
    }
  }

  async function move(task, select) {
    const next = select.value
    select.value = task.column
    if (saving || next === task.column) return
    saving = true
    status.textContent = "Enregistrement…"
    board.setAttribute("aria-busy", "true")
    for (const field of board.querySelectorAll("select")) field.setAttribute("aria-disabled", "true")
    try {
      await onMove?.(task.id, next, task.column)
      task.column = next
      select.value = next
      const focused = document.activeElement === select
      groups.get(next).lane.append(select.closest("article"))
      updateCounts()
      if (focused) select.focus()
      status.textContent = task.title + " → " + columns[next]
    } catch {
      status.textContent = "Déplacement impossible. Réessayez."
    } finally {
      board.setAttribute("aria-busy", "false")
      for (const field of board.querySelectorAll("select")) field.removeAttribute("aria-disabled")
      saving = false
    }
  }

  for (const [key, title] of lanes) {
    const lane = element("section")
    const heading = element("h3", title)
    const count = element("span")
    const empty = element("p", "Aucune tâche")
    heading.append(count)
    lane.append(heading, empty)
    groups.set(key, { lane, count, empty })
    board.append(lane)
  }
  for (const task of cards) {
    const card = element("article")
    card.append(element("strong", task.title))
    if (task.detail) card.append(element("small", task.detail))
    const select = element("select")
    select.setAttribute("aria-label", "Déplacer · " + task.title)
    for (const [value, name] of lanes) select.add(new Option(name, value))
    select.value = task.column
    select.onchange = () => move(task, select)
    card.append(select)
    groups.get(task.column).lane.append(card)
  }
  updateCounts()
  return view
}
