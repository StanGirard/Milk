// The SDK enforces the app's visibility and permissions. This view never
// needs a public object URL, the name of a bucket or a provider key.
const types = ["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"]
const pageSize = 6
const size = bytes => new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 1 })
  .format(bytes / (bytes < 1048576 ? 1024 : 1048576)) + (bytes < 1048576 ? " Kio" : " Mio")

function el(tag, text) {
  const node = document.createElement(tag)
  if (text !== undefined) node.textContent = text
  if (tag === "button") node.type = "button"
  return node
}

export function mediaLibrary({ label, storage, allowDelete = false, onSelect }) {
  const root = el("section")
  root.className = "milk-media"
  root.setAttribute("aria-label", label)
  const head = el("div")
  const input = el("input")
  input.type = "file"
  input.accept = types.join(",")
  input.hidden = true
  const add = el("button", "Ajouter une image")
  add.className = "mm-primary"
  const refresh = el("button", "Actualiser")
  head.append(el("strong", label), input, refresh, add)
  const status = el("output")
  const grid = el("div")
  grid.className = "mm-grid"
  const foot = el("div")
  const previous = el("button", "Précédent")
  const next = el("button", "Suivant")
  const page = el("span")
  foot.append(previous, page, next)
  const dialog = el("dialog")
  dialog.setAttribute("aria-label", "Aperçu de l’image")
  root.append(head, status, grid, foot, dialog)
  const pages = [undefined]
  let hasNext = false
  let busy = false
  let generation = 0

  function lock(value) {
    busy = value
    grid.inert = value
    grid.setAttribute("aria-busy", String(value))
    add.disabled = refresh.disabled = value
    next.disabled = value || !hasNext
    previous.disabled = value || pages.length === 1
  }

  function preview(file, image) {
    const title = el("strong", file.name)
    const close = el("button", "Fermer")
    close.onclick = () => dialog.close()
    const actions = el("div")
    const message = el("output", file.type + " · " + size(file.size))
    const photo = image.cloneNode()
    photo.alt = file.name
    dialog.replaceChildren(title, photo, message, actions)
    async function apply(task, error) {
      lock(true)
      actions.inert = true
      try {
        await task()
        dialog.close()
      } catch {
        message.textContent = error
      } finally {
        actions.inert = false
        lock(false)
      }
    }
    const remove = el("button", "Supprimer")
    remove.className = "mm-danger"
    remove.onclick = () => {
      const cancel = el("button", "Annuler")
      const confirm = el("button", "Confirmer la suppression")
      confirm.className = "mm-danger"
      cancel.onclick = () => {
        actions.replaceChildren(...options)
        message.textContent = file.type + " · " + size(file.size)
        remove.focus()
      }
      confirm.onclick = () => apply(async () => {
        await storage.remove(file.id)
        dialog.close()
        await load([undefined], "Image supprimée.")
      }, "Suppression impossible. Vérifiez vos droits et réessayez.")
      message.textContent = "Supprimer définitivement cette image ?"
      actions.replaceChildren(cancel, confirm)
      cancel.focus()
    }
    const select = el("button", "Choisir cette image")
    select.className = "mm-primary"
    select.onclick = () => apply(() => onSelect(file), "Sélection impossible. Réessayez.")
    const options = [close]
    if (allowDelete) options.push(remove)
    if (onSelect) options.push(select)
    actions.append(...options)
    dialog.oncancel = event => { if (busy) event.preventDefault() }
    dialog.onclose = () => dialog.replaceChildren()
    dialog.showModal()
  }

  function thumbnail(file) {
    const tile = el("button")
    const name = el("span", file.name)
    const state = el("span", "Chargement…")
    state.className = "mm-state"
    tile.disabled = true
    tile.append(state, name, el("small", size(file.size)))
    grid.append(tile)
    return async function read() {
      tile.disabled = true
      state.textContent = "Chargement…"
      try {
        const image = new Image()
        image.alt = ""
        image.src = await storage.image(file.id)
        await image.decode()
        state.replaceWith(image)
        tile.onclick = () => preview(file, image)
      } catch {
        state.textContent = "Réessayer"
        tile.onclick = read
      } finally {
        tile.disabled = false
      }
    }
  }

  async function load(target, success = "") {
    lock(true)
    status.textContent = "Chargement de la photothèque…"
    try {
      const files = await storage.list({ limit: pageSize + 1, before: target.at(-1), imagesOnly: true })
      const current = ++generation
      pages.splice(0, pages.length, ...target)
      hasNext = files.length > pageSize
      next.onclick = () => load([...pages, files[pageSize - 1].id])
      page.textContent = "Page " + pages.length
      foot.hidden = !hasNext && pages.length === 1
      status.textContent = success || (files.length ? "Sélectionnez une image pour l’agrandir." : "Aucune image sur cette page.")
      grid.replaceChildren()
      const queue = files.slice(0, pageSize).map(thumbnail)
      // At most two full images in flight per page. Drop queued work as
      // soon as another page replaces this one.
      async function fill() {
        while (generation === current && queue.length) await queue.shift()()
      }
      void fill()
      void fill()
    } catch {
      status.textContent = success + " Chargement impossible. Cliquez sur Actualiser."
    } finally {
      lock(false)
    }
  }

  previous.onclick = () => load(pages.slice(0, -1))
  refresh.onclick = () => load([undefined])
  add.onclick = () => input.click()
  input.onchange = async () => {
    const file = input.files[0]
    input.value = ""
    if (!file || busy) return
    if (!types.includes(file.type) || !file.size || file.size > 5 * 1024 * 1024) {
      status.textContent = "Choisissez un JPEG, PNG, GIF, WebP ou AVIF de 5 Mio maximum."
      return
    }
    lock(true)
    status.textContent = "Ajout en cours…"
    try {
      await storage.upload(file)
      await load([undefined], "Image ajoutée.")
    } catch (error) {
      status.textContent = error?.code === "STORAGE_FULL"
        ? "Espace de stockage épuisé."
        : "Ajout impossible. Vérifiez le fichier et réessayez."
      lock(false)
    }
  }
  void load([undefined])
  return root
}
