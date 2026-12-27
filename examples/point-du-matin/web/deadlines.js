export const isUrgent = row => row.days <= 2

export function deadlines(rows, urgentOnly = false) {
  return rows
    .filter(row => Number.isInteger(row.days) && row.days >= 0 && (!urgentOnly || isUrgent(row)))
    .sort((a, b) => a.days - b.days)
}

export function remaining(days) {
  return days === 0 ? "Aujourd’hui" : days === 1 ? "Demain" : "J − " + days
}

export function element(tag, value) {
  const el = document.createElement(tag)
  el.textContent = value
  return el
}
