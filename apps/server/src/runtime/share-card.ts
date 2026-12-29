import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { createCanvas, GlobalFonts, type SKRSContext2D } from "@napi-rs/canvas";

const font = "Milk Sans";
const source = "node_modules/@fontsource-variable/dm-sans/files/dm-sans-latin-wght-normal.woff2";
GlobalFonts.registerFromPath(resolve(existsSync("dist/share-font.woff2") ? "dist/share-font.woff2" : source), font);
const palettes = ["#2455cf", "#006950", "#753dc6", "#b5321a", "#114468", "#a22151"];
const ink = "#161c26";

function wrap(ctx: SKRSContext2D, text: string, width: number, max: number) {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/)) {
    if (line && ctx.measureText(line + " " + word).width > width) {
      lines.push(line);
      line = "";
    }
    for (const char of (line ? " " : "") + word) {
      if (ctx.measureText(line + char).width > width) {
        lines.push(line);
        line = "";
      }
      line += char;
      if (lines.length === max) {
        const last = Array.from(lines[max - 1]);
        while (last.length && ctx.measureText(last.join("") + "…").width > width) last.pop();
        lines[max - 1] = last.join("").trimEnd() + "…";
        return lines;
      }
    }
  }
  if (line) lines.push(line);
  return lines;
}

// A typographic poster when the author did not supply artwork. Derive a
// visual identity only from public text. No app execution or sample records.
export async function renderCard(slug: string, card: { title: string; description: string; color?: string }) {
  const canvas = createCanvas(1200, 630);
  const c = canvas.getContext("2d");
  const seed = [...slug].reduce((n, ch) => (n * 31 + ch.charCodeAt(0)) >>> 0, 0);
  const accent = card.color ?? palettes[seed % palettes.length];
  const [r, g, b] = [1, 3, 5].map(i => parseInt(accent.slice(i, i + 2), 16));
  const color = r * .299 + g * .587 + b * .114 > 180 ? palettes[seed % palettes.length] : accent;
  function box(x: number, y: number, w: number, h: number, radius: number, fill: string) {
    c.fillStyle = fill;
    c.beginPath();
    c.roundRect(x, y, w, h, radius);
    c.fill();
  }
  box(0, 0, 1200, 630, 0, "#ffffff");
  box(0, 0, 1200, 630, 0, color + "0a");
  box(69, 64, 72, 72, 20, color);
  c.fillStyle = "#fff";
  c.font = `800 42px "${font}"`;
  c.textAlign = "center";
  c.fillText(slug[0].toUpperCase(), 105, 115);
  c.textAlign = "left";
  c.font = `600 26px "${font}"`;
  c.fillStyle = color;
  c.fillText(slug, 162, 108, 500);
  c.fillStyle = ink;
  const size = card.title.length > 35 ? 62 : card.title.length > 16 ? 77 : 89;
  c.font = `800 ${size}px "${font}"`;
  c.letterSpacing = "-2px";
  const lines = wrap(c, card.title, 642, 3);
  const heading = 346 - (lines.length - 1) * size * .51 - (card.description ? 18 : 0);
  lines.forEach((text, i) => c.fillText(text, 67, heading + i * size * 1.03));
  c.letterSpacing = "0px";
  c.font = `400 30px "${font}"`;
  c.fillStyle = "#505867";
  const y = heading + (lines.length - 1) * size * 1.03 + 59;
  wrap(c, card.description, 594, 2).forEach((text, i) => c.fillText(text, 71, y + i * 40));

  // A small stack of paper in the app's color. Distinct layouts for a
  // dashboard and a list, without implying any real metrics or values.
  const metrics = /stats|report|indicateur|dashboard|analyt|métrique|suivi|tableau de bord|trésorerie|performance/i.test(slug + " " + card.title);
  c.translate(1000, 330);
  c.rotate(-.16);
  box(-193, -237, 433, 453, 42, color + "29");
  c.rotate(.31);
  box(-181, -214, 430, 437, 42, color);
  c.rotate(-.21);
  c.shadowColor = "#14193025";
  c.shadowBlur = 44;
  c.shadowOffsetY = 22;
  box(-218, -178, 405, 381, 35, "#fff");
  c.shadowColor = "transparent";
  box(-177, -133, 95, 14, 7, color);
  box(-177, -99, 174, 11, 6, "#e1e4eb");
  if (metrics) {
    [72, 144, 105, 178, 128, 208].forEach((height, i) =>
      box(-177 + i * 55, 152 - height, 38, height, 9, color + (i === 5 ? "ff" : "55")));
  } else {
    for (let i = 0; i < 3; i++) {
      const row = -38 + i * 72;
      box(-177, row, 40, 40, 13, color + (i === 2 ? "20" : "eb"));
      box(-116, row + 12, 144 + ((seed >>> (i * 3)) % 101), 15, 8, "#dce1ea");
      if (i === 2) continue;
      c.beginPath();
      c.moveTo(-165, row + 20);
      c.lineTo(-159, row + 26);
      c.lineTo(-148, row + 14);
      c.lineWidth = 4;
      c.lineCap = c.lineJoin = "round";
      c.strokeStyle = "#fff";
      c.stroke();
    }
  }
  return canvas.encode("png");
}
