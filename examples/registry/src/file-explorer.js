function element(tag, text = "") {
  const node = document.createElement(tag)
  node.textContent = text
  if (tag === "button") node.type = "button"
  return node
}

/**
 * @typedef {{id:string, name:string, detail?:string, children?:Entry[]}} Entry
 * @param {{label:string, entries:Entry[], onOpen:(file:Entry)=>Promise<void>}} options
 */
export function fileExplorer({ label, entries, onOpen }) {
  const view = element("section")
  view.className = "milk-files"
  view.setAttribute("aria-label", label)
  const path = [{ name: label, children: entries }]
  const crumbs = element("nav")
  crumbs.setAttribute("aria-label", "Chemin")
  const search = element("input")
  search.type = "search"
  search.placeholder = "Rechercher dans ce dossier…"
  search.setAttribute("aria-label", "Rechercher dans ce dossier")
  const status = element("p")
  status.setAttribute("role", "status")
  const list = element("ul")
  view.append(crumbs, search, status, list)
  let opening = false

  function navigate() {
    crumbs.replaceChildren()
    path.forEach(({ name }, index) => {
      const button = element("button", name)
      if (index === path.length - 1) button.setAttribute("aria-current", "page")
      button.onclick = () => {
        if (opening) return
        path.length = index + 1
        navigate()
        search.focus()
      }
      crumbs.append(button)
    })
    search.value = ""
    render()
  }

  async function open(entry) {
    if (opening) return
    if (entry.children) {
      path.push(entry)
      navigate()
      search.focus()
      return
    }
    opening = search.readOnly = true
    status.textContent = "Ouverture…"
    try {
      await onOpen(entry)
      status.textContent = "Fichier ouvert · " + entry.name
    } catch {
      status.textContent = "Ouverture impossible. Réessayez."
    } finally {
      opening = search.readOnly = false
    }
  }

  function render() {
    list.replaceChildren()
    const query = search.value.trim().toLocaleLowerCase("fr")
    const matches = path.at(-1).children.filter(entry =>
      entry.name.toLocaleLowerCase("fr").includes(query))
    status.textContent = matches.length ? matches.length + (matches.length === 1 ? " élément" : " éléments") :
      query ? "Aucun résultat" : "Dossier vide"
    for (const entry of matches) {
      const item = element("li")
      const button = element("button")
      button.append(element("small", entry.children ? "Dossier" : "Fichier"), element("strong", entry.name))
      if (entry.detail) button.append(element("span", entry.detail))
      button.onclick = () => open(entry)
      item.append(button)
      list.append(item)
    }
  }
  search.oninput = render
  navigate()
  return view
}
