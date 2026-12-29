// Pass columns from await milk.from("…").describe(). The caller owns the
// write. A field that was not edited is never sent back to the database.
/**
 * @param {{columns: Record<string,string>, row?: Record<string,unknown>, labels?: Record<string,string>,
 *   choices?: Record<string,string[]>, required?: string[], multiline?: string[], omit?: string[],
 *   label?: string}} options
 */
export function recordForm({ columns, row = {}, labels = {}, choices = {}, required = [],
  multiline = [], omit = [], label = "Fiche" }) {
  const view = document.createElement("fieldset")
  view.className = "milk-record"
  view.setAttribute("aria-label", label)
  const fields = new Map()
  // Keep the designer’s order for named fields. A new column automatically
  // gets a control even if the labels have not been customized yet.
  for (const key of new Set([...Object.keys(labels), ...Object.keys(columns).sort()])) {
    if (!Object.hasOwn(columns, key) || omit.includes(key)) continue
    const type = columns[key]
    if (!["text", "number", "boolean", "json"].includes(type)) throw new TypeError("Unsupported column " + key)
    const original = Object.hasOwn(row, key) ? row[key] : null
    const name = Object.hasOwn(labels, key) ? labels[key] : key[0].toUpperCase() + key.slice(1).replaceAll("_", " ")
    const group = document.createElement("label")
    group.textContent = name + (required.includes(key) ? " *" : "")
    const menu = type === "text" && Object.hasOwn(choices, key) ? choices[key] : null
    const long = type === "json" || type === "text" && (multiline.includes(key) || String(original).includes("\n"))
    const input = document.createElement(type === "boolean" || menu ? "select" : long ? "textarea" : "input")
    if (input instanceof HTMLSelectElement) {
      input.add(new Option("Non renseigné", ""))
      if (menu) {
        const items = new Set(menu)
        if (typeof original === "string" && original) items.add(original)
        for (const item of items) input.add(new Option(item, item))
      } else {
        input.add(new Option("Oui", "true"))
        input.add(new Option("Non", "false"))
      }
    } else if (input instanceof HTMLTextAreaElement) {
      input.rows = 4
      group.className = "mr-wide"
    } else if (input instanceof HTMLInputElement && type === "number") {
      input.type = "number"
      input.step = "any"
    }
    input.name = key
    input.required = required.includes(key)
    input.value = original == null ? "" : type === "json" ? JSON.stringify(original, null, 2) : String(original)
    input.oninput = () => input.setCustomValidity("")
    fields.set(key, { input, type, initial: input.value })
    group.append(input)
    view.append(group)
  }
  function changes() {
    const patch = Object.create(null)
    for (const [key, { input, type, initial }] of fields) {
      const value = input.value
      input.setCustomValidity(input.required && !value.trim() ? "Renseignez ce champ." : "")
      if (!input.reportValidity()) return null
      if (value === initial) continue
      try {
        patch[key] = value === "" ? null : type === "boolean" ? value === "true"
          : type === "number" ? input.valueAsNumber : type === "json" ? JSON.parse(value) : value
      } catch {
        input.setCustomValidity("Vérifiez le format JSON.")
        input.reportValidity()
        return null
      }
    }
    return patch
  }
  return Object.assign(view, { changes, isDirty: () =>
    Array.from(fields.values()).some(({ input, initial }) => input.value !== initial || input.validity.badInput) })
}
