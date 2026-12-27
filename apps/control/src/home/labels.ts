import { CanvasTexture, NoColorSpace, SRGBColorSpace } from "three";

const drop = "M19 1C17 8 1 14 1 24a14.5 13 0 0 0 29 0C30 17 24 6 19 1ZM6 24c.5-4 4-7 7-8-2 3-3 5-3 8 0 2 1 4 0 5s-4-1-4-5Z";

export type Posters = Record<"pistes" | "matin" | "signal", SVGSVGElement>;

// The labels are the real covers of the apps, drawn from the same SVG as the portal.
async function poster(svg: SVGSVGElement, viewBox: string, width: number, height: number) {
  const copy = svg.cloneNode(true) as SVGSVGElement;
  copy.setAttribute("viewBox", viewBox);
  copy.setAttribute("preserveAspectRatio", "xMidYMid slice");
  copy.setAttribute("width", String(width));
  copy.setAttribute("height", String(height));
  const image = new Image();
  image.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(new XMLSerializer().serializeToString(copy));
  await image.decode();
  return image;
}

function print(width: number, height: number, draw: (context: CanvasRenderingContext2D) => void) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Canvas unavailable");
  draw(context);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

// The lid is crimped along its rim and stamped with the Milk drop, as a height map.
function foil() {
  const texture = print(512, 512, (c) => {
    c.fillStyle = "#808080";
    c.fillRect(0, 0, 512, 512);
    c.filter = "blur(1.5px)";
    c.translate(256, 256);
    c.strokeStyle = "#a8a8a8";
    c.lineWidth = 5;
    for (let i = 0; i < 96; i++) {
      c.rotate(Math.PI / 48);
      c.beginPath();
      c.moveTo(172, 0);
      c.lineTo(188, 0);
      c.stroke();
    }
    c.beginPath();
    c.arc(0, 0, 160, 0, 7);
    c.stroke();
    c.rotate(0.7);
    c.scale(4.4, 4.4);
    c.translate(-15.5, -19);
    c.fillStyle = "#b4b4b4";
    c.fill(new Path2D(drop), "evenodd");
  });
  // The lid's coordinates run from about -1.1 to 1.1.
  texture.colorSpace = NoColorSpace;
  texture.repeat.setScalar(0.44);
  texture.offset.setScalar(0.5);
  return texture;
}

export async function drawLabels({ pistes, matin, signal }: Posters) {
  const [top, side, round, wrap] = await Promise.all([
    poster(pistes, "0 0 480 300", 1200, 820),
    poster(pistes, "0 150 480 150", 1200, 560),
    poster(matin, "-28 -104 536 536", 1024, 1024),
    poster(signal, "0 0 480 300", 1088, 680),
  ]);
  return {
    top: print(1200, 820, (c) => c.drawImage(top, 0, 0)),
    side: print(1200, 560, (c) => c.drawImage(side, 0, 0)),
    fold: print(512, 368, (c) => {
      c.fillStyle = "#183fc3";
      c.fillRect(0, 0, 512, 368);
      c.fillStyle = "#1433a3";
      c.beginPath();
      c.moveTo(0, 0); c.lineTo(190, 184); c.lineTo(0, 368);
      c.moveTo(512, 0); c.lineTo(322, 184); c.lineTo(512, 368);
      c.fill();
    }),
    round: print(1024, 1024, (c) => {
      c.fillStyle = "#f8eed7";
      c.fillRect(0, 0, 1024, 1024);
      c.drawImage(round, 0, 0);
      c.lineWidth = 34;
      c.strokeStyle = "#fa4a24";
      c.beginPath();
      c.arc(512, 512, 494, 0, 7);
      c.stroke();
    }),
    wrap: print(2176, 680, (c) => {
      c.fillStyle = "#131617";
      c.fillRect(0, 0, 2176, 680);
      c.drawImage(wrap, 0, 0);
      c.drawImage(wrap, 1088, 0);
    }),
    foil: foil(),
    bottle: print(1024, 672, (c) => {
      c.fillStyle = "#183fc3";
      c.font = "900 330px Arial, sans-serif";
      c.letterSpacing = "-24px";
      c.textAlign = "center";
      c.textBaseline = "middle";
      c.fillText("milk", 500, 350);
    }),
  };
}

export type Labels = Awaited<ReturnType<typeof drawLabels>>;
