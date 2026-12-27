import {
  BoxGeometry, BufferGeometry, CylinderGeometry, Float32BufferAttribute, Group, LatheGeometry, Mesh,
  MeshPhysicalMaterial, SRGBColorSpace, CanvasTexture, Vector2, Vector3,
} from "three";
import type { Demo } from "./demos.js";
import { drawLabel, flavours, face, print } from "./labels.js";

// A one-litre gable-top carton. Its width is 1 and it stands on y = 0.
const body = 2.05;
const roof = .62;
const slope = .8;
const seal = .17;
export const cartonHeight = body + roof + seal;
const unit = face / print.height;
const v = (fromTop: number) => 1 - fromTop * unit;
const sides = [[-1, 0, 0, 1], [0, 1, 1, 0], [1, 0, 0, -1], [0, -1, -1, 0]] as const;

function build(triangles: { at: number[]; uv: number[] }[][]) {
  const position: number[] = [], uv: number[] = [];
  for (const triangle of triangles) for (const corner of triangle) {
    position.push(...corner.at);
    uv.push(...corner.uv);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(position, 3));
  geometry.setAttribute("uv", new Float32BufferAttribute(uv, 2));
  geometry.computeVertexNormals();
  return geometry;
}

// The four walls, with softly rounded edges that catch the light.
function walls() {
  const radius = .04;
  const ring: { x: number; z: number; nx: number; nz: number; u: number }[] = [];
  sides.forEach(([nx, nz, tx, tz], i) => {
    for (const s of [radius, .25, .5, .75, 1 - radius]) {
      ring.push({ x: nx * .5 + tx * (s - .5), z: nz * .5 + tz * (s - .5), nx, nz, u: (i + s) / 4 });
    }
    for (let k = 1; k < 5; k++) {
      const angle = k / 5 * Math.PI / 2;
      const ax = nx * Math.cos(angle) + tx * Math.sin(angle);
      const az = nz * Math.cos(angle) + tz * Math.sin(angle);
      ring.push({
        x: (nx + tx) * (.5 - radius) + ax * radius, z: (nz + tz) * (.5 - radius) + az * radius,
        nx: ax, nz: az, u: (i + 1 + (k / 5 - .5) * radius * 2) / 4,
      });
    }
  });
  ring.push({ ...ring[0]!, u: 1 + radius / 4 });
  const levels = [[0, .985], [.02, 1], [body, 1]] as const;
  const position: number[] = [], normal: number[] = [], uv: number[] = [], index: number[] = [];
  levels.forEach(([y, scale], j) => ring.forEach((point, i) => {
    position.push(point.x * scale, y, point.z * scale);
    normal.push(point.nx, 0, point.nz);
    uv.push(point.u, v(slope + seal + body - y));
    if (!j || !i) return;
    const a = j * ring.length + i, b = a - 1, c = a - ring.length, d = c - 1;
    index.push(d, c, a, d, a, b);
  }));
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(position, 3));
  geometry.setAttribute("normal", new Float32BufferAttribute(normal, 3));
  geometry.setAttribute("uv", new Float32BufferAttribute(uv, 2));
  geometry.setIndex(index);
  return geometry;
}

// Two slopes meet at the seal. The end panels fold inwards between them.
function gable() {
  const top = body + roof, low = v(slope + seal), high = v(seal);
  const triangles: { at: number[]; uv: number[] }[][] = [];
  for (const side of [-1, 1]) {
    const i = side < 0 ? 0 : 2;
    const point = (z: number, up: number) => ({
      at: [side * (up ? .022 : .5), up ? top : body, z * .5], uv: [(i + (side < 0 ? z + 1 : 1 - z) / 2) / 4, up ? high : low],
    });
    const [a, b, c, d] = side < 0
      ? [point(-1, 0), point(1, 0), point(1, 1), point(-1, 1)]
      : [point(1, 0), point(-1, 0), point(-1, 1), point(1, 1)];
    triangles.push([a, b, c], [a, c, d]);
  }
  for (const end of [1, -1]) {
    const i = end > 0 ? 1 : 3;
    const left = { at: [-.49 * end, body, end * .495], uv: [i / 4, low] };
    const right = { at: [.49 * end, body, end * .495], uv: [(i + 1) / 4, low] };
    const fold = { at: [0, top - .13, end * .17], uv: [(i + .5) / 4, high] };
    const ridge = { at: [0, top, end * .47], uv: [(i + .5) / 4, high] };
    triangles.push([left, right, fold], [left, fold, ridge], [right, ridge, fold]);
  }
  return build(triangles);
}

function sealed() {
  const geometry = new BoxGeometry(.05, seal, 1);
  geometry.translate(0, body + roof + seal / 2, 0);
  const uv = geometry.getAttribute("uv");
  // Faces of a box in order: right, left, top, bottom, front, back.
  for (let i = 0; i < uv.count; i++) {
    const side = Math.floor(i / 4);
    const u = side === 1 ? uv.getX(i) : side === 0 ? 2 + uv.getX(i) : 1.5;
    uv.setXY(i, u / 4, side < 2 || side > 3 ? v(seal * (1 - uv.getY(i))) : v(0));
  }
  return geometry;
}

function ribbed(radius: number, height: number) {
  const teeth = 48;
  const geometry = new CylinderGeometry(radius, radius, height, teeth * 2, 1, true);
  const position = geometry.getAttribute("position");
  for (let i = 0; i < position.count; i++) {
    const scale = Math.round((geometry.getAttribute("uv").getX(i)) * teeth * 2) % 2 ? .965 : 1;
    position.setX(i, position.getX(i) * scale);
    position.setZ(i, position.getZ(i) * scale);
  }
  geometry.computeVertexNormals();
  return geometry;
}

export function createCarton(demo: Demo, anisotropy: number) {
  const { color } = flavours[demo];
  const map = new CanvasTexture(drawLabel(demo));
  map.colorSpace = SRGBColorSpace;
  map.anisotropy = anisotropy;
  const card = new MeshPhysicalMaterial({ map, roughness: .46, clearcoat: .35, clearcoatRoughness: .3 });
  const roofing = card.clone();
  roofing.side = 2;
  roofing.flatShading = true;
  const plastic = new MeshPhysicalMaterial({ color, roughness: .32, clearcoat: .5, clearcoatRoughness: .2 });
  const white = new MeshPhysicalMaterial({ color: "#fbfbfa", roughness: .35, side: 2 });

  const group = new Group();
  // The spout sits on the left slope and points away from it.
  const neck = new Group();
  neck.position.set(-.262, body + .295, 0);
  neck.rotation.z = Math.atan2(roof, .478);
  neck.add(
    new Mesh(new LatheGeometry([[.2, 0], [.2, .022], [.15, .03], [.15, .1], [.128, .1], [.128, 0]].map(([x, y]) => new Vector2(x, y)), 48), white),
  );
  // French caps stay attached to the carton. This one opens on its hinge.
  const hinge = new Group();
  hinge.position.set(.168, .055, 0);
  const cap = new Group();
  cap.position.set(-.168, -.02, 0);
  const lid = new Mesh(new LatheGeometry([[.168, .12], [.158, .142], [.135, .15], [0, .15]].map(([x, y]) => new Vector2(x, y)), 64), plastic);
  const inside = new Mesh(new LatheGeometry([[.15, 0], [.15, .125], [0, .125]].map(([x, y]) => new Vector2(x, y)), 48), white);
  const skirt = new Mesh(ribbed(.17, .12), plastic);
  skirt.position.y = .06;
  cap.add(lid, inside, skirt);
  hinge.add(cap);
  neck.add(hinge);
  group.add(new Mesh(walls(), card), new Mesh(gable(), roofing), new Mesh(sealed(), card), neck);
  group.traverse(part => { part.castShadow = true; part.receiveShadow = part !== skirt; });
  return {
    group,
    // 0 is closed and 1 is folded back over the roof.
    open(amount: number) {
      cap.rotation.y = -Math.min(1, amount * 3) * 1.2;
      hinge.rotation.z = -Math.max(0, amount - .25) / .75 * 2.5;
    },
    // Where the milk leaves, and the direction it takes.
    spout(lip = new Vector3(), direction = new Vector3()) {
      group.updateMatrixWorld();
      lip.set(-.05, .1, 0).applyMatrix4(neck.matrixWorld);
      direction.set(0, 1, 0).transformDirection(neck.matrixWorld);
      return { lip, direction };
    },
  };
}
export type Carton = ReturnType<typeof createCarton>;
