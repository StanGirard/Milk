import { compact, money, tick, when } from "./balance.js";

const plot = document.querySelector(".plot");
const chart = document.querySelector("#chart");
const explore = document.querySelector("#explore");
const cursor = document.querySelector("#cursor");
const caption = document.querySelector("#caption");
const ns = "http://www.w3.org/2000/svg";
const element = (tag, attributes, text = "") => {
  const node = document.createElementNS(ns, tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  if (text) node.textContent = text;
  return node;
};

let inspect;
let days = 30;
let all = [];

function render() {
  const width = Math.floor(plot.clientWidth);
  if (!width || !all.length) return;
  const height = plot.clientHeight;
  const left = width > 460 ? 68 : 54;
  const right = width - 9;
  const bottom = height - 33;
  const last = all[0].key;
  const first = last - days + 1;
  const points = all.filter(row => row.key >= first).reverse();
  const slots = new Map(points.map(data => [data.key, data]));
  const amounts = points.map(row => row.amount);
  const low = Math.min(...amounts);
  const high = Math.max(...amounts);
  const margin = Math.max((high - low) * 0.12, 1, high === low ? Math.abs(low) * 0.05 : 0);
  const x = key => left + (key - first) / (days - 1) * (right - left);
  const y = amount => 9 + (bottom - 9) * (high + margin - amount) / (high - low + margin * 2);
  const visible = new DocumentFragment();
  chart.setAttribute("viewBox", [0, 0, width, height].join(" "));
  const gradient = element("linearGradient", { id: "fade", x1: 0, x2: 0, y1: 0, y2: 1 });
  gradient.append(element("stop", { offset: 0, "stop-color": "#32ac76", "stop-opacity": .29 }),
    element("stop", { offset: 1, "stop-color": "#32ac76", "stop-opacity": .02 }));
  visible.append(gradient);
  const lines = 4;
  const labels = [];
  for (let i = 0; i <= lines; i++) {
    const amount = Math.round(high + margin - i / lines * (high - low + 2 * margin));
    const label = compact(amount);
    if (labels.includes(label)) continue;
    labels.push(label);
    const top = y(amount);
    visible.append(element("line", { x1: left, x2: right, y1: top, y2: top, class: "grid" }),
      element("text", { x: left - 9, y: top + 4, "text-anchor": "end" }, label));
  }
  const ticks = width > 470 ? 5 : 3;
  for (let i = 0; i < ticks; i++) {
    const key = first + Math.round((days - 1) * i / (ticks - 1));
    visible.append(element("text", { x: x(key), y: height - 5,
      "text-anchor": i === 0 ? "start" : i === ticks - 1 ? "end" : "middle" }, tick(key)));
  }
  // Draw each contiguous group separately. An outage never looks like a
  // measurement or a line connecting the two sides of the gap.
  let segment = [];
  for (let key = first; key <= last + 1; key++) {
    const row = slots.get(key);
    if (row) segment.push(row);
    else if (segment.length) {
      const start = x(segment[0].key);
      const end = x(segment.at(-1).key);
      const d = "M" + segment.map(r => [x(r.key), y(r.amount)].join(",")).join(" L");
      if (segment.length > 1) {
        visible.append(element("path", { d: d + " V" + bottom + " H" + start + " Z", fill: "url(#fade)" }),
          element("path", { d, class: "curve" }));
      }
      for (const point of segment) {
        const cx = x(point.key);
        if (cx === start || cx === end || days === 7) {
          visible.append(element("circle", { cx, cy: y(point.amount), r: point.key === last ? 5 : 3.5, class: "dot" }));
        }
      }
      segment = [];
    }
  }

  const marker = element("g", { visibility: "hidden" });
  const guide = element("line", { class: "guide", y1: 0, y2: bottom });
  const dot = element("circle", { r: 5.5, class: "dot" });
  marker.append(guide, dot);
  visible.append(marker);
  chart.replaceChildren(visible);
  explore.min = "0";
  explore.max = String(days - 1);
  explore.value = explore.max;
  explore.style.left = left + "px";
  explore.style.width = (right - left) + "px";
  inspect = show => {
    const key = first + Number(explore.value);
    const current = slots.get(key);
    const text = current ? when(current.at) + " · " + money(current.amount) : tick(key) + " · Aucun relevé";
    explore.setAttribute("aria-valuetext", text);
    cursor.hidden = !show;
    marker.setAttribute("visibility", show ? "visible" : "hidden");
    if (!show) return;
    guide.setAttribute("x1", x(key));
    guide.setAttribute("x2", x(key));
    dot.setAttribute("visibility", current ? "inherit" : "hidden");
    if (current) {
      dot.setAttribute("cx", x(key));
      dot.setAttribute("cy", y(current.amount));
    }
    cursor.textContent = text;
    cursor.style.left = Math.max(0, Math.min(width - cursor.offsetWidth, x(key) - cursor.offsetWidth / 2)) + "px";
    cursor.style.top = current && y(current.amount) < 70 ? "90px" : "4px";
  };
  inspect(document.activeElement === explore);
  document.querySelector("#date-range").textContent = tick(first) + " – " + tick(last);
  caption.textContent = points.length === 1 ? "Un seul relevé sur cette période." :
    points.length < days ? points.length + " jours renseignés sur " + days + ". Les jours sans relevé restent vides."
      : "Dernier relevé de chaque jour · Heure de Paris";
}

export function chartData(rows) {
  all = rows;
  render();
}

for (const button of document.querySelectorAll("[data-range]")) {
  button.onclick = () => {
    days = Number(button.dataset.range);
    for (const option of document.querySelectorAll("[data-range]")) option.setAttribute("aria-pressed", String(option === button));
    render();
  };
}
explore.addEventListener("input", () => inspect?.(true));
explore.addEventListener("focus", () => inspect?.(true));
explore.addEventListener("blur", () => inspect?.(false));
explore.addEventListener("pointermove", e => {
  if (e.pointerType !== "mouse" || !all.length || e.buttons) return;
  const rect = explore.getBoundingClientRect();
  explore.value = String(Math.round((e.clientX - rect.left) / rect.width * (days - 1)));
  inspect(true);
});
explore.addEventListener("pointerleave", () => { if (document.activeElement !== explore) inspect?.(false); });
new ResizeObserver(render).observe(plot);
