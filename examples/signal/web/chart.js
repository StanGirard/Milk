// Use the actual plot width so labels remain legible in a narrow column.
export function draw(chart, rows, index) {
  const width = chart.clientWidth;
  const step = (width - 54) / (rows.length - 1);
  const x = (i) => 36 + i * step;
  const y = (height) => 191 - height * 40;
  const point = x(index);
  const selected = rows[index];
  const path = rows.map((row, i) => x(i) + "," + y(row.height)).join(" ");
  const ticks = width < 550 ? 3 : 6;
  let grid = "";
  for (let i = 0; i <= 4; i++) {
    grid += `<path d="M36 ${y(i)}H${width - 12}"/><text x="4" y="${y(i) + 4}">${i} m</text>`;
  }
  for (let i = 0; i <= ticks; i++) {
    const pos = Math.round((i * (rows.length - 1)) / ticks);
    grid += `<path d="M${x(pos)} 31V191"/><text text-anchor="middle" x="${x(pos)}" y="300">${rows[pos].time.slice(11, 13)} h</text>`;
  }
  const barWidth = Math.max(2, Math.min(12, step * 0.58));
  const bars = rows
    .map(
      (row, i) =>
        `<rect x="${x(i) - barWidth / 2}" y="${280 - row.period * 4}" width="${barWidth}" height="${row.period * 4}" fill="${i === index ? "#ffcd78" : "#539b85"}"/>`,
    )
    .join("");
  chart.innerHTML = `<svg viewBox="0 0 ${width} 310" aria-hidden="true">
    <defs><linearGradient id="wash" x2="0" y2="1">
    <stop stop-color="#74ffbe" stop-opacity=".46"/><stop offset="1" stop-color="#74ffbe" stop-opacity=".02"/>
    </linearGradient></defs>
    <g stroke="#26483e">${grid}</g>
    <text x="0" y="13">HAUTEUR</text>
    <polygon points="36,191 ${path} ${x(rows.length - 1)},191" fill="url(#wash)"/>
    <polyline points="${path}" fill="none" stroke="#97ffd1" stroke-width="2.5" stroke-linejoin="round"/>
    <text x="0" y="219">PÉRIODE (s)</text>
    <text x="4" y="245">10</text><path stroke="#365c50" stroke-dasharray="3 4" d="M36 240H${width - 12}"/>
    ${bars}
    <path stroke="#ffcd78" stroke-dasharray="4 4" d="M${point} 22V281"/>
    <circle cx="${point}" cy="${y(selected.height)}" r="5" fill="#ffcd78" stroke="#122e26" stroke-width="2"/>
  </svg>`;
  chart.setAttribute("aria-valuemax", rows.length);
  chart.setAttribute("aria-valuenow", index + 1);
}
