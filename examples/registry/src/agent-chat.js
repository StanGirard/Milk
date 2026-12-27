function element(tag, text = "") {
  const node = document.createElement(tag)
  node.textContent = text
  return node
}

/**
 * @typedef {{role:"user"|"assistant", text:string}} Message
 * @param {{label:string, messages?:Message[],
 * onSend:(text:string, history:Message[])=>Promise<string>}} options
 */
export function agentChat({ label, messages = [], onSend }) {
  const view = element("section")
  view.className = "milk-chat"
  view.setAttribute("aria-label", label)
  const log = element("div")
  log.setAttribute("role", "log")
  log.setAttribute("aria-label", label)
  log.tabIndex = 0
  const history = []
  function add({ role, text }) {
    const message = element("div")
    message.dataset.role = role
    message.append(element("strong", role === "user" ? "Vous" : label), element("p", text))
    log.append(message)
    history.push({ role, text })
  }
  messages.forEach(add)
  const empty = element("p", "Commencez la conversation.")
  if (!history.length) log.append(empty)

  const status = element("p")
  status.setAttribute("role", "status")
  const composer = element("div")
  composer.className = "milk-chat-composer"
  const input = element("textarea")
  input.placeholder = "Écrire un message…"
  input.setAttribute("aria-label", "Message")
  const send = element("button", "Envoyer")
  send.type = "button"
  composer.append(input, send)
  view.append(log, status, composer)
  send.onclick = async () => {
    if (input.readOnly) return
    const text = input.value.trim()
    if (!text) {
      status.textContent = "Saisissez un message."
      input.focus()
      return
    }
    input.readOnly = true
    send.setAttribute("aria-disabled", "true")
    status.textContent = "Réponse en cours…"
    try {
      const reply = await onSend(text, history.map(message => ({ ...message })))
      if (typeof reply !== "string" || !reply.trim()) throw new TypeError()
      empty.remove()
      add({ role: "user", text })
      add({ role: "assistant", text: reply })
      log.scrollTop = log.scrollHeight
      input.value = ""
      status.textContent = ""
    } catch {
      status.textContent = "Envoi impossible. Vérifiez la connexion et réessayez."
    } finally {
      input.readOnly = false
      send.setAttribute("aria-disabled", "false")
      if (document.activeElement === send) input.focus()
    }
  }
  return view
}
