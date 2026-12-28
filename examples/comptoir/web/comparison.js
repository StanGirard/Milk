// Two adjacent periods in the same units. The caller supplies calendar labels,
// fills missing days and chooses the formatter (for example, cents to euros).
const normal = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 2 }).format
const compact = new Intl.NumberFormat("fr-FR", { notation: "compact", maximumFractionDigits: 1 }).format
const isValue = value => Number.isFinite(value) && value >= 0
const clamp = (n, min, max) => Math.min(max, Math.max(min, n))
function node(tag, name, text) {
  const result = document.createElement(tag)
  result.className = name
  if (text !== undefined) result.textContent = text
  return result
}
function svg(tag, attributes) {
  const result = document.createElementNS("http://www.w3.org/2000/svg", tag)
  for (const [key, value] of Object.entries(attributes)) result.setAttribute(key, value)
  return result
}

export function tickStep(peak) {
  if (!isValue(peak)) throw new RangeError("Valeur hors plage")
  if (!peak) return 1
  const raw = peak / 4
  const exponent = 10 ** Math.floor(Math.log10(raw))
  return exponent * [1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find(n => n * exponent >= raw)
}

export function comparison({ label, points, format = normal, tick = compact, onChange, initialIndex,
  current = "Cette période", previous = "Période précédente" }) {
  if (points.length > 366 || points.some(p => !isValue(p.value) || !isValue(p.previous))) {
    throw new RangeError("Série invalide")
  }
  const figure = node("figure", "milk-comparison")
  figure.setAttribute("aria-label", label)
  if (points.length < 2) {
    figure.append(node("p", "", points.length ? format(points[0].value) : "Aucune donnée"))
    return figure
  }
  const last = points.length - 1
  const step = tickStep(Math.max(...points.map(p => Math.max(p.value, p.previous))))
  const x = index => index / last * 100
  const y = value => (1 - value / (4 * step)) * 100
  const surface = node("div", "mc-plot")
  surface.tabIndex = 0
  surface.setAttribute("role", "slider")
  surface.setAttribute("aria-label", label)
  surface.setAttribute("aria-valuemin", "1")
  surface.setAttribute("aria-valuemax", points.length)
  const axis = node("div", "mc-axis")
  for (let i = 4; i >= 0; i--) {
    axis.append(node("span", "", tick(i * step)))
    const rule = node("span", "mc-grid")
    rule.style.top = (4 - i) * 25 + "%"
    surface.append(rule)
  }
  const labels = node("div", "mc-dates")
  const count = Math.min(7, points.length)
  for (let i = 0; i < count; i++) {
    const index = Math.round(i * last / (count - 1))
    const text = node("span", "", points[index].label)
    text.style.left = x(index) + "%"
    labels.append(text)
  }

  const lines = svg("svg", { viewBox: "0 0 100 100", preserveAspectRatio: "none", "aria-hidden": true })
  const gradient = svg("linearGradient", { id: "series-" + crypto.randomUUID(), x1: 0, x2: 0, y1: 0, y2: 1 })
  for (const [offset, opacity] of [[0, .22], [1, .01]]) {
    gradient.append(svg("stop", { offset, "stop-color": "currentColor", "stop-opacity": opacity }))
  }
  lines.append(gradient)
  // Midpoint control points join the measurements without overshooting extrema.
  for (const key of ["previous", "value"]) {
    let line = "M 0 " + y(points[0][key])
    for (let i = 1; i <= last; i++) {
      const mid = (x(i - 1) + x(i)) / 2
      line += " C" + [mid, y(points[i - 1][key]), mid, y(points[i][key]), x(i), y(points[i][key])].join(" ")
    }
    if (key === "value") lines.append(svg("path", { d: line + " V100 H0 Z", fill: "url(#" + gradient.id + ")" }))
    lines.append(svg("path", {
      d: line, class: "mc-" + key, "vector-effect": "non-scaling-stroke", "stroke-linecap": "round", fill: "none",
    }))
  }
  const cursor = node("div", "mc-cursor")
  const point = node("span", "mc-point")
  const bubble = node("div", "mc-readout")
  bubble.setAttribute("aria-hidden", "true")
  cursor.append(point)
  surface.append(lines, cursor, bubble)
  const legend = node("figcaption", "mc-legend")
  legend.append(node("span", "", current), node("span", "", previous))
  figure.append(axis, surface, labels, legend)
  let active = -1
  function select(index) {
    const next = clamp(index, 0, last)
    if (active === next) return
    active = next
    const p = points[active]
    const observed = p.label + " · " + format(p.value)
    const before = (p.previousLabel || previous) + " · " + format(p.previous)
    surface.setAttribute("aria-valuenow", active + 1)
    surface.setAttribute("aria-valuetext", observed + ", " + before)
    cursor.style.left = x(active) + "%"
    point.style.top = y(p.value) + "%"
    bubble.replaceChildren(node("strong", "", observed), node("span", "", before))
    bubble.style.left = "clamp(0px, " + x(active) + "% - 85px, 100% - min(170px, 100%))"
    bubble.style.top = y(p.value) < 48 ? "55%" : "4%"
    onChange?.(p, active)
  }
  function locate(event) {
    const box = surface.getBoundingClientRect()
    if (box.width) select(Math.round((event.clientX - box.left) * last / box.width))
  }
  surface.onpointerdown = event => {
    surface.focus({ preventScroll: true })
    locate(event)
  }
  surface.onpointermove = locate
  surface.onkeydown = event => {
    const steps = { Home: 0, End: last, ArrowLeft: active - 1, ArrowRight: active + 1,
      ArrowUp: active + 1, ArrowDown: active - 1 }
    if (!Object.hasOwn(steps, event.key)) return
    event.preventDefault()
    select(steps[event.key])
  }
  select(Number.isInteger(initialIndex) ? initialIndex : last)
  return figure
}

// Up to eight slices. The labeled list remains usable without the graphic.
export function breakdown({ label, items, format = normal, totalLabel = "Total" }) {
  const total = items.reduce((sum, item) => sum + item.value, 0)
  if (!isValue(total) || items.length > 8 || items.some(item => !isValue(item.value))) {
    throw new RangeError("Répartition invalide")
  }
  const figure = node("figure", "milk-breakdown")
  figure.setAttribute("aria-label", label)
  const ring = node("div", "mc-ring")
  const drawing = svg("svg", { viewBox: "0 0 100 100", "aria-hidden": true })
  const circle = { cx: 50, cy: 50, r: 43, fill: "none", "stroke-width": 11, pathLength: 100 }
  if (!total) drawing.append(svg("circle", { ...circle, stroke: "#e5e7eb" }))
  const readout = node("div", "mc-total")
  const legend = node("ul", "mc-slices")
  let offset = 0
  function show(item) {
    readout.replaceChildren(node("span", "", item?.label ?? totalLabel),
      node("strong", "", item ? Math.round(100 * item.value / (total || 1)) + " %" : format(total)))
  }
  for (const [index, item] of items.entries()) {
    const percent = total ? item.value / total * 100 : 0
    const gap = percent === 100 ? 0 : Math.min(percent * .25, 1)
    const color = "var(--mc-c" + index + ", " + ["#4151cc", "#f67d51", "#18a18c", "#e7b13f",
      "#aa83ea", "#d54574", "#54abec", "#8891a5"][index] + ")"
    const arc = svg("circle", { ...circle, stroke: color,
      "stroke-dasharray": (percent - gap) + " 100", "stroke-dashoffset": -offset - gap / 2 })
    offset += percent
    drawing.append(arc)
    const row = node("li", "")
    const dot = node("span", "")
    dot.style.backgroundColor = color
    row.append(dot, node("span", "", item.label), node("b", "", format(item.value)),
      node("small", "", Math.round(percent) + " %"))
    for (const target of [row, arc]) {
      target.onpointerenter = () => { show(item); row.dataset.active = ""; arc.setAttribute("stroke-width", "13") }
      target.onpointerleave = () => { show(); delete row.dataset.active; arc.setAttribute("stroke-width", "11") }
    }
    legend.append(row)
  }
  show()
  ring.append(drawing, readout)
  figure.append(ring, legend)
  return figure
}
