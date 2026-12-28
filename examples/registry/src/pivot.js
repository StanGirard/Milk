// Each observation names a row and a column. Aggregate matching pairs
// without mutating the input, keeping zero distinct from no observations.
const number = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 2 }).format
const percent = new Intl.NumberFormat("fr-FR", { style: "percent", maximumFractionDigits: 1 }).format
const name = value => typeof value === "string" && value.trim().length > 0
const add = (point, value) => {
  point.count++
  point.sum += value
  if (!Number.isFinite(point.sum)) throw new RangeError("Total invalide")
}
const empty = () => ({ count: 0, sum: 0 })

export function summarize(entries, transpose = false) {
  const horizontal = new Map(), vertical = new Map()
  const cells = new Map(), total = empty()
  for (const entry of entries) {
    const row = transpose ? entry.column : entry.row
    const column = transpose ? entry.row : entry.column
    const { value } = entry
    if (!name(row) || !name(column) || !Number.isFinite(value) || value < 0) throw new RangeError("Observation invalide")
    if (!horizontal.has(column)) horizontal.set(column, empty())
    if (!vertical.has(row)) {
      vertical.set(row, empty())
      cells.set(row, new Map())
    }
    const line = cells.get(row)
    if (!line.has(column)) line.set(column, empty())
    add(line.get(column), value)
    add(horizontal.get(column), value)
    add(vertical.get(row), value)
    add(total, value)
  }
  return { cells, horizontal, vertical, total }
}

function node(tag, value) {
  const element = document.createElement(tag)
  if (value !== undefined) element.textContent = value
  return element
}

// Returns a self-contained, keyboard-operable heatmap. onSelect receives
// the original axes even when the user has transposed the display.
export function pivot({ label, rowName, columnName, entries, format = number, onSelect }) {
  const view = node("section")
  view.className = "milk-pivot"
  view.setAttribute("aria-label", label)
  const head = node("div")
  const metric = node("select")
  metric.setAttribute("aria-label", "Mesure à afficher")
  for (const [key, title] of [["sum", "Somme"], ["count", "Effectif"], ["mean", "Moyenne"], ["share", "Part du total"]]) {
    metric.add(new Option(title, key))
  }
  const flip = node("button", "Permuter les axes")
  flip.type = "button"
  flip.setAttribute("aria-pressed", "false")
  head.append(node("strong", label), metric, flip)
  const scroll = node("div")
  scroll.className = "mp-scroll"
  const table = node("table")
  table.setAttribute("aria-label", label)
  scroll.append(table)
  const detail = node("output")
  view.append(head, scroll, detail)
  let transpose = false
  let data = summarize(entries)
  if (!data.total.count) {
    view.replaceChildren(node("p", "Aucune donnée à comparer."))
    return view
  }
  if (Math.max(data.vertical.size, data.horizontal.size) > 100 || data.vertical.size * data.horizontal.size > 2000) {
    throw new RangeError("Regroupez les données avant de les afficher")
  }
  const measure = item => {
    if (metric.value === "count") return item.count
    if (metric.value === "mean") return item.sum / item.count
    if (metric.value === "share") return data.total.sum ? item.sum / data.total.sum : 0
    return item.sum
  }
  const show = item => (metric.value === "count" ? number : metric.value === "share" ? percent : format)(measure(item))
  let selection
  function render() {
    const { horizontal, vertical, cells, total } = data
    const header = node("thead")
    const row = node("tr")
    const axis = transpose ? columnName : rowName
    const other = transpose ? rowName : columnName
    for (const key of [axis + " / " + other, ...horizontal.keys(), "Total"]) {
      const col = node("th", key)
      col.scope = "col"
      row.append(col)
    }
    header.append(row)
    const body = node("tbody")
    let peak = 0
    for (const line of cells.values()) for (const item of line.values()) peak = Math.max(peak, measure(item))
    const buttons = []
    let active
    const markers = new Map()
    for (const [y, [rowLabel, line]] of [...cells].entries()) {
      const tr = node("tr")
      const title = node("th", rowLabel)
      title.scope = "row"
      tr.append(title)
      for (const [x, columnLabel] of [...horizontal.keys()].entries()) {
        const td = node("td")
        const item = line.get(columnLabel)
        if (!item) {
          td.textContent = "—"
          td.setAttribute("aria-label", "Aucune observation")
        } else {
          const button = node("button", show(item))
          button.type = "button"
          button.tabIndex = -1
          const row = transpose ? columnLabel : rowLabel
          const column = transpose ? rowLabel : columnLabel
          button.dataset.tone = String(peak ? Math.ceil(measure(item) / peak * 5) : 0)
          button.setAttribute("aria-label", rowLabel + ", " + columnLabel + ", " + show(item))
          button.setAttribute("aria-pressed", "false")
          const select = notify => {
            if (active) {
              active.tabIndex = -1
              active.setAttribute("aria-pressed", "false")
            }
            selection = { row, column }
            active = button
            button.tabIndex = 0
            button.setAttribute("aria-pressed", "true")
            detail.textContent = row + " · " + column + "  —  " + show(item) + " · " + number(item.count)
              + (item.count > 1 ? " observations" : " observation")
            if (notify) onSelect?.({ row, column, ...item })
          }
          button.onclick = () => select(true)
          button.onfocus = () => select(false)
          button.onkeydown = event => {
            const direction = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key]
            if (event.key === "Home" || event.key === "End") {
              event.preventDefault()
              buttons.at(event.key === "Home" ? 0 : -1).focus()
            } else if (direction) {
              event.preventDefault()
              const [dx, dy] = direction
              let a = x + dx, b = y + dy
              while (a >= 0 && b >= 0 && a < horizontal.size && b < vertical.size) {
                const next = markers.get(a + "," + b)
                if (next) return next.focus()
                a += dx
                b += dy
              }
            }
          }
          markers.set(x + "," + y, button)
          buttons.push(button)
          if (selection?.row === row && selection.column === column) select(false)
          td.append(button)
        }
        tr.append(td)
      }
      tr.append(node("td", show(vertical.get(rowLabel))))
      body.append(tr)
    }
    const footer = node("tfoot")
    const tr = node("tr")
    tr.append(node("th", "Total"))
    for (const value of [...horizontal.values(), total]) tr.append(node("td", show(value)))
    footer.append(tr)
    table.replaceChildren(header, body, footer)
    if (!active) buttons[0].onfocus()
  }
  flip.onclick = () => {
    transpose = !transpose
    data = summarize(entries, transpose)
    flip.setAttribute("aria-pressed", String(transpose))
    render()
  }
  metric.onchange = render
  render()
  return view
}
