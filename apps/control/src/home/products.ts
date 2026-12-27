import {
  BufferAttribute, CylinderGeometry, DoubleSide, ExtrudeGeometry, Group, LatheGeometry, Mesh, MeshPhysicalMaterial,
  MeshStandardMaterial, Shape, ShapeGeometry, Vector2, type Material, type BufferGeometry,
} from "three";
import { toCreasedNormals } from "three/addons/utils/BufferGeometryUtils.js";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { Coat, coated, milk } from "./coat.js";
import type { Labels } from "./labels.js";
import type { Floating } from "./sea.js";

// The milk line on each product, in its own coordinates.
export class Product implements Floating {
  readonly group = new Group();
  cling = 0;
  x = 0;
  z = 0;
  constructor(
    readonly coat: Coat,
    readonly reach: number,
    readonly outline: (x: number, z: number) => number,
    // Height of the group's origin when it floats, and once it has sunk.
    readonly float: number,
    readonly sunk: number,
  ) {
    this.group.position.y = sunk;
  }
  move(x: number, z: number) {
    this.x = this.group.position.x = x;
    this.z = this.group.position.z = z;
  }
  distance(x: number, z: number) {
    const angle = this.group.rotation.y;
    const dx = x - this.x;
    const dz = z - this.z;
    return this.outline(dx * Math.cos(angle) - dz * Math.sin(angle), dx * Math.sin(angle) + dz * Math.cos(angle));
  }
  add(geometry: BufferGeometry, material: Material | Material[]) {
    const mesh = new Mesh(geometry, material);
    mesh.castShadow = mesh.receiveShadow = true;
    this.group.add(mesh);
    return mesh;
  }
}

const box = (w: number, d: number) => (x: number, z: number) => {
  const dx = Math.abs(x) - w / 2;
  const dz = Math.abs(z) - d / 2;
  return Math.hypot(Math.max(dx, 0), Math.max(dz, 0)) + Math.min(Math.max(dx, dz), 0);
};
const disc = (r: number) => (x: number, z: number) => Math.hypot(x, z) - r;

export function butter(labels: Labels) {
  const [w, h, d] = [2.5, 0.92, 1.22];
  const product = new Product(new Coat(-h / 2, h / 2, 3), 1.5, box(w, d), 0.2, -0.95);
  const { coat } = product;
  const fat = coated(coat, { color: "#ffdf80", roughness: 0.42 });
  product.add(new RoundedBoxGeometry(w - 0.24, h, d, 5, 0.06).translate(-0.12, 0, 0), fat);
  // One slice already cut, leaning away from the block.
  const slice = product.add(new RoundedBoxGeometry(0.17, h, d, 5, 0.05).translate(0, h / 2, 0), fat);
  slice.position.set(w / 2 - 0.05, -h / 2, 0);
  slice.rotation.z = -0.2;
  // The paper stops on a torn edge and lets the butter out.
  const torn = `float torn = .36 + milkNoise(vec2(vMilk.z + vMilk.y, 1.) * 5.) * .1
  + abs(fract((vMilk.z - vMilk.y) * 7.) - .5) * .05 - vMilk.x;
if (torn < 0.) discard;
diffuseColor.rgb = mix(vec3(.96, .94, .9), diffuseColor.rgb, step(.022, torn));`;
  const paper = (map: Labels["top"]) => coated(coat, { map, roughness: 0.55, side: DoubleSide }, torn);
  const long = 2.6;
  const side = paper(labels.side);
  product.add(
    new RoundedBoxGeometry(long, h + 0.035, d + 0.035, 5, 0.075).translate(-0.02, 0, 0),
    [side, paper(labels.fold), paper(labels.top), side, side, side],
  );
  // The print only needs the wrapped part of the block.
  for (const map of [labels.top, labels.side]) {
    map.repeat.set(1.55, 1);
    map.offset.x = 0;
  }
  return product;
}

export function cheese(labels: Labels) {
  const radius = 1.18;
  const height = 0.5;
  const cut = 0.92;
  const start = -1.45;
  const middle = start + cut / 2;
  // The slice is pulled out of the wheel and turned a little towards the camera.
  const slice = { x: Math.cos(middle) * 0.86 + 0.16, z: -Math.sin(middle) * 0.86, turn: middle + 0.34 };
  const wheel = disc(radius);
  const outline = (px: number, pz: number) => {
    const [dx, dz] = [px - slice.x, pz - slice.z];
    const along = dx * Math.cos(slice.turn) - dz * Math.sin(slice.turn);
    const across = Math.abs(dx * Math.sin(slice.turn) + dz * Math.cos(slice.turn));
    const [c, s] = [Math.cos(cut / 2), Math.sin(cut / 2)];
    const edge = Math.min(radius, Math.max(0, along * c + across * s));
    const side = Math.hypot(along - c * edge, across - s * edge) * Math.sign(across * c - along * s);
    return Math.min(wheel(px, pz), Math.max(side, Math.hypot(along, across) - radius));
  };
  const product = new Product(new Coat(0, height, 11), 2.2, outline, -0.12, -0.72);
  const { coat } = product;
  const crust = coated(coat, { color: "#f6f0df", roughness: 0.85 });
  const paste = coated(coat, { color: "#ffe9a6", roughness: 0.5 });

  const wedge = (from: number, to: number, r: number) => {
    const shape = new Shape();
    shape.moveTo(0, 0);
    shape.lineTo(r * Math.cos(from), r * Math.sin(from));
    shape.absarc(0, 0, r, from, to, false);
    shape.lineTo(0, 0);
    return shape;
  };
  const body = (from: number, to: number) => {
    const solid = toCreasedNormals(new ExtrudeGeometry(wedge(from, to, radius - 0.07), {
      depth: height - 0.14, bevelSize: 0.07, bevelThickness: 0.07, bevelSegments: 6, curveSegments: 72,
    }).translate(0, 0, 0.07).rotateX(-Math.PI / 2), 0.7);
    // Faces that look along the cut show the paste, the others keep their crust.
    const normal = solid.getAttribute("normal");
    const position = solid.getAttribute("position");
    solid.clearGroups();
    for (let at = 0; at < normal.count; at += 3) {
      const mx = (position.getX(at) + position.getX(at + 1) + position.getX(at + 2)) / 3;
      const mz = (position.getZ(at) + position.getZ(at + 1) + position.getZ(at + 2)) / 3;
      const out = (normal.getX(at) * mx + normal.getZ(at) * mz) / (Math.hypot(mx, mz) || 1);
      const inside = Math.abs(normal.getY(at)) < 0.5 && out < 0.55;
      solid.addGroup(at, 3, inside ? 1 : 0);
    }
    return solid;
  };
  const sticker = (from: number, to: number) => {
    const flat = new ShapeGeometry(wedge(from, to, radius * 0.86), 72);
    const position = flat.getAttribute("position");
    const uv = new Float32Array(position.count * 2);
    for (let i = 0; i < position.count; i++) {
      uv[i * 2] = position.getX(i) / (radius * 1.72) + 0.5;
      uv[i * 2 + 1] = position.getY(i) / (radius * 1.72) + 0.5;
    }
    flat.setAttribute("uv", new BufferAttribute(uv, 2));
    return flat.rotateX(-Math.PI / 2).translate(0, height + 0.004, 0);
  };
  const paper = coated(coat, { map: labels.round, roughness: 0.6 });
  const rest = [start + cut, start + Math.PI * 2] as const;
  product.add(body(...rest), [crust, paste]);
  product.add(sticker(...rest), paper);
  const piece = new Group();
  piece.add(
    product.add(body(start, start + cut).rotateY(-middle), [crust, paste]),
    product.add(sticker(start, start + cut).rotateY(-middle), paper),
  );
  piece.position.set(slice.x, 0.03, slice.z);
  piece.rotation.set(0, slice.turn, -0.05);
  product.group.add(piece);
  return product;
}

export function yogurt(labels: Labels) {
  const height = 1.62;
  const product = new Product(new Coat(0, height, 23), 0.85, disc(0.6), -0.3, -1.95);
  const { coat } = product;
  const profile = [[0, 0], [0.5, 0], [0.56, 0.05], [0.72, height - 0.08], [0.8, height - 0.07], [0.82, height - 0.02], [0.78, height]];
  product.add(
    new LatheGeometry(profile.map(([r, y]) => new Vector2(r, y)), 80),
    coated(coat, { color: "#f7f5ef", roughness: 0.35 }),
  );
  const band = [0.1, height - 0.13] as const;
  const at = (y: number) => 0.56 + ((y - 0.05) / (height - 0.13)) * 0.16 + 0.006;
  product.add(
    new CylinderGeometry(at(band[1]), at(band[0]), band[1] - band[0], 80, 1, true).translate(0, (band[0] + band[1]) / 2, 0),
    coated(coat, { map: labels.wrap, roughness: 0.38 }),
  );
  // Aluminium lid, slightly crumpled, with its tab.
  const lid = new Shape();
  lid.absarc(0, 0, 0.85, 0.16, Math.PI * 2 - 0.16, false);
  lid.quadraticCurveTo(1.12, -0.12, 1.1, 0);
  lid.quadraticCurveTo(1.12, 0.12, Math.cos(0.16) * 0.85, Math.sin(0.16) * 0.85);
  const foil = new ExtrudeGeometry(lid, {
    depth: 0.012, bevelSize: 0.012, bevelThickness: 0.01, bevelSegments: 2, curveSegments: 80,
  }).rotateX(-Math.PI / 2).translate(0, height + 0.012, 0);
  const cover = product.add(foil, coated(coat, {
    color: "#eef1f6", metalness: 0.85, roughness: 0.34, bumpMap: labels.foil, bumpScale: 3,
  }));
  cover.rotation.y = -0.7;
  return product;
}

export function bottle(labels: Labels) {
  const group = new Group();
  const points = [
    [0, 0], [0.52, 0], [0.6, 0.05], [0.62, 0.14], [0.62, 1.7], [0.6, 1.88], [0.5, 2.12], [0.38, 2.34], [0.31, 2.56],
    [0.29, 2.78], [0.29, 2.9], [0.34, 2.94], [0.35, 3.02], [0.33, 3.08], [0.28, 3.1],
  ];
  const lathe = (inset: number, top: number) => new LatheGeometry(
    points.filter(([, y]) => y <= top).map(([r, y]) => new Vector2(Math.max(0, r - inset), y + (y < 0.1 ? inset : 0))), 72);
  const inside = new Mesh(lathe(0.025, 3.02), milk({ side: DoubleSide }));
  const glass = new Mesh(lathe(0, 4), new MeshPhysicalMaterial({
    color: "#dce8ff", roughness: 0.04, transparent: true, opacity: 0.2, depthWrite: false, clearcoat: 1,
    clearcoatRoughness: 0.03, specularIntensity: 1,
  }));
  const label = new Mesh(
    new CylinderGeometry(0.627, 0.627, 0.78, 48, 1, true, -0.95, 1.9).translate(0, 0.98, 0),
    new MeshStandardMaterial({ map: labels.bottle, transparent: true, roughness: 0.4 }),
  );
  inside.castShadow = true;
  group.add(inside, glass, label);
  return { group, mouth: 3.08 };
}
