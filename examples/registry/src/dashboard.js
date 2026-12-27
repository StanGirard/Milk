const day = 86400000
const number = new Intl.NumberFormat("fr")
const dateLabel = new Intl.DateTimeFormat("fr", { day: "numeric", month: "short", timeZone: "UTC" })

// Use calendar days, even for sparse series. Missing days are not observations.
export function dateRange(points, days) {
  const sorted = [...points].sort((a, b) => a.date.localeCompare(b.date))
  if (!sorted.length) return []
  const start = Date.parse(sorted.at(-1).date) - (days - 1) * day
  return sorted.filter(point => Date.parse(point.date) >= start)
}

function element(tag, text = "") {
  const node = document.createElement(tag)
  node.textContent = text
  if (tag === "button") node.type = "button"
  return node
}

/**
 * Daily non-negative counts, one point per ISO date (YYYY-MM-DD).
 * @param {{label:string, metrics:Record<string,string>,
 * points:Array<{date:string, values:Record<string,number>}>}} options
 */
export function dashboard({ label, metrics, points }) {
  const view = element("section")
  view.className = "milk-dashboard"
  view.setAttribute("aria-label", label)
  const keys = Object.keys(metrics)
  let metric = keys[0]
  const invalid = points.some(({ date, values }) =>
    !/^\d{4}-\d\d-\d\d$/.test(date) || !Number.isFinite(Date.parse(date)) ||
    new Date(date).toISOString().slice(0, 10) !== date ||
    keys.some(key => !Number.isFinite(values?.[key]) || values[key] < 0))
  if (!metric || invalid || new Set(points.map(point => point.date)).size !== points.length) {
    throw new RangeError("Série invalide")
  }
  if (!points.length) {
    view.append(element("p", "Aucune donnée sur cette période"))
    return view
  }
  const header = element("div")
  const period = element("strong")
  const range = element("select")
  range.setAttribute("aria-label", "Période")
  for (const days of [7, 14, 30]) range.add(new Option(days + " jours", days))
  range.value = "14"
  range.onchange = render
  header.append(period, range)
  const summary = element("div")
  const chart = element("figure")
  const caption = element("figcaption")
  const bars = element("div")
  const readout = element("output")
  chart.append(caption, bars, readout)
  view.append(header, summary, chart)

  const buttons = new Map()
  for (const [key, name] of Object.entries(metrics)) {
    const button = element("button", name)
    button.append(element("strong"))
    button.onclick = () => { metric = key; render() }
    buttons.set(key, button)
    summary.append(button)
  }

  function render() {
    const data = dateRange(points, Number(range.value))
    const last = data.at(-1)
    const firstYear = data[0].date.slice(0, 4)
    const prefix = firstYear === last.date.slice(0, 4) ? "" : " " + firstYear
    period.textContent = dateLabel.format(Date.parse(data[0].date)) + prefix + " – " +
      dateLabel.format(Date.parse(last.date)) + " " + last.date.slice(0, 4)
    for (const [key, button] of buttons) {
      button.setAttribute("aria-pressed", String(metric === key))
      button.lastChild.textContent = number.format(data.reduce((sum, p) => sum + p.values[key], 0))
    }
    caption.textContent = metrics[metric] + " par jour"
    const peak = Math.max(1, ...data.map(p => p.values[metric]))
    bars.replaceChildren()
    for (const point of data) {
      const value = point.values[metric]
      const name = point.date + " · " + metrics[metric] + " · " + number.format(value)
      const bar = element("button")
      bar.setAttribute("aria-label", name)
      const fill = element("span")
      fill.style.height = (100 * value / peak) + "%"
      bar.append(fill, element("small", point.date.slice(-2)))
      function inspect() {
        bars.querySelector("[aria-current]")?.removeAttribute("aria-current")
        bar.setAttribute("aria-current", "true")
        readout.textContent = name
      }
      bar.onclick = bar.onfocus = bar.onpointerenter = inspect
      bars.append(bar)
      if (point === last) inspect()
    }
    bars.scrollLeft = bars.scrollWidth
  }
  render()
  return view
}
