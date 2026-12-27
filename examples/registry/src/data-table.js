const collator = new Intl.Collator("fr", { numeric: true, sensitivity: "base" })

export function tablePage(rows, keys, query, sort, descending, page, size) {
  const needle = query.trim().toLocaleLowerCase("fr")
  const matches = rows.filter(row => keys.some(key =>
    String(row[key] ?? "").toLocaleLowerCase("fr").includes(needle)))
  if (sort !== null) matches.sort((a, b) => {
    const left = a[sort], right = b[sort]
    const order = typeof left === "number" && typeof right === "number"
      ? left - right : collator.compare(left ?? "", right ?? "")
    return descending ? -order : order
  })
  return { total: matches.length, items: matches.slice(page * size, (page + 1) * size) }
}

function element(tag, text = "") {
  const node = document.createElement(tag)
  node.textContent = text
  if (tag === "button") node.type = "button"
  return node
}

/**
 * @typedef {Record<string, string|number|boolean|null>} Row
 * @param {{label:string, columns:Record<string,string>, rows?:Row[], pageSize?:number,
 * load?:()=>PromiseLike<Row[]|{data:Row[]|null,error:unknown}>}} options
 */
export function dataTable({ label, columns, rows = [], pageSize = 10, load }) {
  const keys = Object.keys(columns)
  if (!keys.length || !Number.isSafeInteger(pageSize) || pageSize < 1) {
    throw new RangeError("Colonnes ou taille de page invalides")
  }
  const view = element("section")
  view.className = "milk-table"
  view.setAttribute("aria-label", label)
  const search = element("input")
  search.type = "search"
  search.placeholder = "Rechercher…"
  search.setAttribute("aria-label", "Rechercher dans " + label)
  const reload = element("button", "Actualiser")
  const toolbar = element("div")
  toolbar.append(search)
  if (load) toolbar.append(reload)

  const scroll = element("div")
  scroll.tabIndex = 0
  scroll.setAttribute("role", "region")
  scroll.setAttribute("aria-label", label)
  const table = element("table")
  table.setAttribute("aria-label", label)
  const header = table.createTHead().insertRow()
  const body = table.createTBody()
  scroll.append(table)
  const controls = element("div")
  const previous = element("button", "Précédent")
  const next = element("button", "Suivant")
  const status = element("span")
  status.setAttribute("role", "status")
  controls.append(previous, status, next)
  view.append(toolbar, scroll, controls)

  let page = 0, sort = null, descending = false
  for (const key of keys) {
    const heading = element("th")
    heading.scope = "col"
    const button = element("button", columns[key])
    button.onclick = () => {
      descending = sort === key && !descending
      sort = key
      page = 0
      render()
    }
    heading.append(button)
    header.append(heading)
  }

  function render(message) {
    const { items, total } = tablePage(rows, keys, search.value, sort, descending, page, pageSize)
    keys.forEach((key, index) => {
      const cell = header.cells[index]
      if (key === sort) cell.setAttribute("aria-sort", descending ? "descending" : "ascending")
      else cell.removeAttribute("aria-sort")
    })
    body.replaceChildren()
    for (const item of items) {
      const row = body.insertRow()
      for (const key of keys) row.insertCell().textContent = item[key] ?? "—"
    }
    status.textContent = message || (total
      ? (page * pageSize + 1) + "–" + (page * pageSize + items.length) + " sur " + total
      : "Aucun résultat")
    const focused = document.activeElement
    previous.disabled = page === 0
    next.disabled = (page + 1) * pageSize >= total
    if (focused === next && next.disabled && !previous.disabled) previous.focus()
    if (focused === previous && previous.disabled && !next.disabled) next.focus()
    search.disabled = Boolean(message)
    scroll.hidden = Boolean(message)
  }

  previous.onclick = () => { page--; render() }
  next.onclick = () => { page++; render() }
  search.oninput = () => { page = 0; render() }
  async function refresh() {
    if (reload.getAttribute("aria-disabled") === "true") return
    reload.setAttribute("aria-disabled", "true")
    rows = []
    page = 0
    render("Chargement…")
    try {
      const result = await load()
      const data = Array.isArray(result) ? result : result?.data
      if (result?.error || !Array.isArray(data) || data.some(row => !row || typeof row !== "object" || Array.isArray(row))) {
        throw new TypeError()
      }
      rows = data
      render()
      reload.textContent = "Actualiser"
    } catch {
      rows = []
      render("Chargement impossible")
      reload.textContent = "Réessayer"
    } finally {
      reload.setAttribute("aria-disabled", "false")
    }
  }
  reload.onclick = refresh
  if (load) refresh()
  else render()
  return view
}
