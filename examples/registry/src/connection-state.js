const messages = {
  disconnected: ["Source déconnectée", "Se connecter"],
  connecting: ["Chargement en cours…", "Chargement…"],
  empty: ["Source connectée · Aucun résultat", "Actualiser"],
  error: ["Échec du chargement", "Réessayer"],
  connected: ["Source connectée · Données disponibles", "Actualiser"]
}

/**
 * The host owns access and rendering. Only the result count affects this block.
 * @param {{label:string, onConnect:()=>PromiseLike<unknown[]|null>|unknown[]|null}} options
 */
export function connectionState({ label, onConnect }) {
  const view = document.createElement("section")
  view.className = "milk-connection"
  view.setAttribute("aria-label", label)

  const details = document.createElement("div")
  const title = document.createElement("strong")
  title.textContent = label
  const status = document.createElement("p")
  status.setAttribute("role", "status")
  status.setAttribute("aria-atomic", "true")
  details.append(title, status)

  const button = document.createElement("button")
  button.type = "button"
  view.append(details, button)

  function show(state) {
    const [message, action] = messages[state]
    view.dataset.state = state
    status.textContent = message
    button.textContent = action
    button.setAttribute("aria-label", action + " · " + label)
    // Keep keyboard focus on the same action while the request is pending.
    button.setAttribute("aria-disabled", String(state === "connecting"))
  }

  button.addEventListener("click", async () => {
    if (view.dataset.state === "connecting") return
    show("connecting")
    try {
      const rows = await onConnect()
      if (rows === null) show("disconnected")
      else if (!Array.isArray(rows)) show("error")
      else show(rows.length ? "connected" : "empty")
    } catch {
      show("error")
    }
  })

  show("disconnected")
  return view
}
