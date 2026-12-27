import type { Demo } from "./demos.js";

// Everything printed on a carton, unrolled: front, side, back and side again.
export const face = 512;
export const print = { width: face * 4, height: Math.round(face * 3.02) };
// Distances from the top of the print, in face widths.
const fold = .17;
const shoulder = .97;

export const flavours: Record<Demo, { color: string; dark: string; kind: string }> = {
  conges: { color: "#1746c7", dark: "#0e2f8d", kind: "demi-écrémé" },
  dejeuner: { color: "#d32f22", dark: "#96190f", kind: "entier" },
  stock: { color: "#0f7a43", dark: "#08522b", kind: "écrémé" },
};

const drop = "M19 1C17 8 1 14 1 24a14.5 13 0 0 0 29 0C30 17 24 6 19 1ZM6 24c.5-4 4-7 7-8-2 3-3 5-3 8 0 2 1 4 0 5s-4-1-4-5Z";
const font = (size: number, weight = 700) => `${weight} ${size}px "Bricolage Grotesque Variable", Arial, sans-serif`;

type Pen = CanvasRenderingContext2D;

function calendar(pen: Pen) {
  const off = [3, 4, 9, 10, 11, 12, 13];
  pen.beginPath();
  pen.roundRect(-150, -120, 300, 250, 22);
  pen.fill();
  pen.fillStyle = "#fff";
  for (let i = 0; i < 20; i++) {
    pen.globalAlpha = off.includes(i) ? 1 : .32;
    pen.beginPath();
    pen.roundRect(-128 + i % 5 * 53, -66 + Math.floor(i / 5) * 45, 44, 36, 7);
    pen.fill();
  }
  pen.globalAlpha = 1;
  for (const x of [-80, 80]) {
    pen.beginPath();
    pen.roundRect(x - 9, -142, 18, 48, 9);
    pen.lineWidth = 7;
    pen.strokeStyle = "#fff";
    pen.stroke();
    pen.fillStyle = flavours.conges.color;
    pen.fill();
  }
}

function plate(pen: Pen) {
  pen.beginPath();
  pen.arc(0, 0, 112, 0, 7);
  pen.fill();
  pen.lineWidth = 8;
  pen.strokeStyle = "#fff";
  pen.beginPath();
  pen.arc(0, 0, 76, 0, 7);
  pen.stroke();
  for (let i = 0; i < 4; i++) {
    pen.beginPath();
    pen.roundRect(-188 + i * 15, -118, 8, 78, 4);
    pen.fill();
  }
  pen.beginPath();
  pen.roundRect(-188, -58, 53, 34, [0, 0, 26, 26]);
  pen.roundRect(-169, -40, 15, 166, 7);
  pen.fill();
  pen.beginPath();
  pen.moveTo(146, -118);
  pen.quadraticCurveTo(198, -84, 182, 20);
  pen.lineTo(162, 20);
  pen.lineTo(162, 119);
  pen.arc(154, 119, 8, 0, Math.PI);
  pen.closePath();
  pen.fill();
}

function shelves(pen: Pen) {
  const boxes = [[-150, 62, 84], [-78, 74, 60], [6, 52, 96], [68, 80, 70], [-140, 90, 72], [-38, 58, 92], [30, 58, 56], [98, 50, 88]];
  boxes.forEach(([x, width, height], i) => {
    const floor = i < 4 ? -12 : 118;
    pen.beginPath();
    pen.roundRect(x!, floor - height!, width!, height!, 7);
    pen.fill();
    pen.fillStyle = "#fff";
    pen.fillRect(x! + 12, floor - height! + 16, width! - 24, 7);
    pen.fillStyle = flavours.stock.color;
  });
  for (const y of [-12, 118]) pen.fillRect(-176, y, 352, 14);
}
const pictures = { conges: calendar, dejeuner: plate, stock: shelves };

// The two faces that carry the brand.
function front(pen: Pen, demo: Demo) {
  const { color, kind } = flavours[demo];
  pen.fillStyle = "#fff";
  pen.beginPath();
  pen.moveTo(0, face * 1.98);
  pen.bezierCurveTo(face * .2, face * 1.8, face * .32, face * 1.83, face * .5, face * 1.94);
  pen.bezierCurveTo(face * .68, face * 2.05, face * .82, face * 2.08, face, face * 1.98);
  pen.lineTo(face, print.height);
  pen.lineTo(0, print.height);
  pen.fill();
  pen.textAlign = "center";
  pen.font = font(214, 800);
  pen.letterSpacing = "-7px";
  pen.fillText("milk", face / 2 - 6, face * 1.5);
  // The outlines of this font overlap. A thin stroke hides their seams.
  pen.strokeStyle = "#fff";
  pen.lineWidth = 3;
  pen.strokeText("milk", face / 2 - 6, face * 1.5);
  pen.letterSpacing = "0px";
  pen.font = font(38, 600);
  pen.fillText("la brique de base", face / 2, face * 1.66);
  pen.save();
  pen.translate(face / 2, face * 2.4);
  pen.fillStyle = color;
  pictures[demo](pen);
  pen.restore();
  pen.fillStyle = color;
  pen.font = font(33, 700);
  pen.textAlign = "left";
  pen.fillText(kind, 42, face * 2.91);
  pen.textAlign = "right";
  pen.fillText("1 L", face - 42, face * 2.91);
}

function lines(pen: Pen, text: string, x: number, y: number, width: number, height: number) {
  let line = "";
  for (const word of text.split(" ")) {
    if (line && pen.measureText(line + " " + word).width > width) {
      pen.fillText(line, x, y);
      y += height;
      line = "";
    }
    line += (line && " ") + word;
  }
  pen.fillText(line, x, y);
  return y + height;
}

function recipe(pen: Pen) {
  pen.fillStyle = "#fff";
  pen.textAlign = "left";
  pen.font = font(50, 800);
  pen.fillText("Ingrédients", 46, face * 1.16);
  pen.font = font(33, 500);
  let y = lines(pen, "Base de données PostgreSQL, comptes et invitations, accès par personne, aperçu avant publication, retour à une version précédente, connexions MCP.", 46, face * 1.29, face - 92, 44);
  pen.font = font(33, 700);
  y = lines(pen, "Peut contenir des traces de JavaScript.", 46, y + 22, face - 92, 44);
  const code = [3, 1, 2, 1, 4, 1, 1, 3, 2, 1, 1, 2, 3, 1, 1, 1, 4, 2, 1, 3, 1, 1, 2, 2, 1, 4, 1, 1, 3, 1, 2, 1, 1, 3];
  pen.beginPath();
  pen.roundRect(46, face * 2.5, face - 92, 170, 10);
  pen.fill();
  pen.fillStyle = "#111";
  let x = 82;
  code.forEach((width, i) => {
    if (i % 2 === 0) pen.fillRect(x, face * 2.5 + 20, width * 5.4, 104);
    x += width * 5.4;
  });
  pen.font = font(24, 600);
  pen.textAlign = "center";
  pen.fillText("open source, licence MIT", face / 2, face * 2.5 + 154);
}

function values(pen: Pen) {
  const rows = [["Base de données", "1"], ["Adresse", "1"], ["Environnements", "2"], ["Serveur à écrire", "0"], ["Licence", "MIT"]];
  pen.fillStyle = "#fff";
  pen.font = font(50, 800);
  pen.textAlign = "left";
  pen.fillText("Pour 1 application", 46, face * 1.16);
  pen.fillRect(46, face * 1.22, face - 92, 10);
  rows.forEach(([name, value], i) => {
    const y = face * 1.37 + i * 72;
    pen.font = font(33, 500);
    pen.textAlign = "left";
    pen.fillText(name!, 46, y);
    pen.font = font(33, 800);
    pen.textAlign = "right";
    pen.fillText(value!, face - 46, y);
    pen.fillRect(46, y + 22, face - 92, 2);
  });
  pen.save();
  pen.translate(face / 2 - 80, face * 2.38);
  pen.scale(5, 5);
  pen.fill(new Path2D(drop), "evenodd");
  pen.restore();
}

export function drawLabel(demo: Demo) {
  const canvas = document.createElement("canvas");
  Object.assign(canvas, print);
  const pen = canvas.getContext("2d")!;
  const { color, dark } = flavours[demo];
  pen.fillStyle = color;
  pen.fillRect(0, 0, print.width, print.height);
  [front, front, recipe, values].forEach((draw, i) => {
    pen.save();
    pen.translate(i * face, 0);
    pen.beginPath();
    pen.rect(0, 0, face, print.height);
    pen.clip();
    draw(pen, demo);
    pen.restore();
  });
  // The heat-sealed fold and the creases of the roof.
  pen.fillStyle = dark;
  pen.globalAlpha = .55;
  for (let i = 0; i < 9; i++) pen.fillRect(0, 8 + i * 8, print.width, 2.5);
  pen.globalAlpha = .3;
  pen.fillRect(0, face * fold - 3, print.width, 5);
  pen.fillRect(0, face * shoulder - 3, print.width, 5);
  return canvas;
}
