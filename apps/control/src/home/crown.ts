import {
  BufferAttribute, BufferGeometry, DynamicDrawUsage, Group, InstancedMesh, Matrix4, Mesh, SphereGeometry,
} from "three";
import { milk } from "./coat.js";
import type { Sea } from "./sea.js";

const fingers = 13;
const around = 260;
const up = 13;
const period = 4.5;
const landing = 0.6;

const ease = (value: number) => { const t = Math.min(1, Math.max(0, value)); return t * t * (3 - 2 * t); };
// A fixed irregularity per finger: a splash is never regular.
const chance = (k: number, seed: number) => { const n = Math.sin(k * 91.7 + seed * 47.3) * 4371.3; return n - Math.floor(n); };

// The crown a drop of milk raises when it lands, in slow motion.
export class Crown {
  readonly group = new Group();
  readonly #position = new BufferAttribute(new Float32Array(around * up * 2 * 3), 3).setUsage(DynamicDrawUsage);
  readonly #wall: Mesh;
  readonly #beads = new InstancedMesh(new SphereGeometry(1, 20, 16), milk({ roughness: 0.12, emissiveIntensity: 0.1 }), fingers * 2 + 1);
  readonly #matrix = new Matrix4();
  #clock = 0;
  #landed = false;

  constructor(readonly x: number, readonly z: number) {
    const geometry = new BufferGeometry().setAttribute("position", this.#position);
    const index: number[] = [];
    const rows = up * 2;
    for (let i = 0; i < around; i++) {
      const next = (i + 1) % around;
      for (let j = 0; j < rows - 1; j++) {
        index.push(i * rows + j, i * rows + j + 1, next * rows + j, next * rows + j, i * rows + j + 1, next * rows + j + 1);
      }
    }
    geometry.setIndex(index);
    this.#wall = new Mesh(geometry, milk({ roughness: 0.14, emissiveIntensity: 0.13 }));
    this.#wall.frustumCulled = this.#beads.frustumCulled = false;
    this.#wall.castShadow = this.#beads.castShadow = this.#wall.receiveShadow = true;
    this.#beads.instanceMatrix.setUsage(DynamicDrawUsage);
    this.group.add(this.#wall, this.#beads);
    this.group.position.set(x, 0, z);
  }

  update(dt: number, shown: boolean, still: boolean, sea: Sea) {
    if (!shown && (this.#clock === 0 || still)) { this.group.visible = false; return; }
    this.group.visible = true;
    this.#clock = still ? landing + 1.5 : this.#clock + dt;
    if (this.#clock > period) { this.#clock = 0; this.#landed = false; }
    const since = this.#clock - landing;
    if (since >= 0 && !this.#landed) {
      this.#landed = true;
      sea.push(this.x, this.z, 0.34, -3.2);
    }
    const grown = 1 - (1 - Math.min(1, Math.max(0, since) / 0.9)) ** 3;
    const height = grown * (1 - ease((since - 2.1) / 1.1));
    const open = 0.4 + 0.52 * grown + 0.05 * Math.max(0, since);
    this.#wall.visible = height > 0.01;
    const lean = (y: number) => open + 0.34 * (y / 0.9) ** 1.7;
    const rows = up * 2;

    if (this.#wall.visible) {
      for (let i = 0, at = 0; i < around; i++) {
        const angle = (i / around) * Math.PI * 2;
        const turn = (i / around) * fingers;
        const k = Math.round(turn) % fingers;
        const bend = (turn - Math.round(turn) + (chance(k, 1) - 0.5) * 0.24) * 2;
        const peak = Math.exp(-((bend / 0.36) ** 2)) * (0.26 + chance(k, 2) * 0.3);
        const top = height * (0.5 + peak + Math.sin(angle * 2 + 1) * 0.04);
        for (let j = 0; j < rows; j++, at++) {
          const outer = j < up;
          const s = outer ? j / (up - 1) : (rows - 1 - j) / (up - 1);
          const y = top * (1 - (1 - s) ** 1.35);
          const thick = 0.075 * Math.sqrt(1 - s ** 5) * (1 - 0.35 * s) * Math.min(1, height * 3);
          const foot = Math.exp(-y / 0.075) * (outer ? 0.3 : -0.24) * Math.min(1, height * 4);
          const r = lean(y) + (outer ? thick : -thick) + foot;
          this.#position.setXYZ(at, Math.cos(angle) * r, y - 0.012, Math.sin(angle) * r);
        }
      }
      this.#position.needsUpdate = true;
      this.#wall.geometry.computeVertexNormals();
    }

    for (let k = 0; k < fingers; k++) {
      const angle = ((k - (chance(k, 1) - 0.5) * 0.24) / fingers) * Math.PI * 2;
      const tip = height * (0.5 + 0.26 + chance(k, 2) * 0.3 + Math.sin(angle * 2 + 1) * 0.04);
      const size = (0.042 + chance(k, 3) * 0.034) * Math.min(1, height * 2);
      this.#place(k, Math.cos(angle) * lean(tip), tip + size * 0.2, Math.sin(angle) * lean(tip), size);
      // Every other finger lets a droplet go.
      const free = Math.max(0, since - 0.25);
      const flight = 0.75 + free * (0.62 + chance(k, 4) * 0.3) - free * free * 0.34;
      const loose = k % 2 === 0 && since > 0.25 && flight > 0 ? 0.028 + chance(k, 5) * 0.03 : 0;
      const far = lean(0.9) + free * (0.2 + chance(k, 6) * 0.16);
      this.#place(fingers + k, Math.cos(angle) * far, flight, Math.sin(angle) * far, loose);
    }
    const falling = this.#clock / landing;
    this.#place(fingers * 2, 0, 3.6 * (1 - falling * falling), 0, falling < 1 && !still ? 0.17 : 0, 1.25);
    this.#beads.instanceMatrix.needsUpdate = true;
  }

  #place(i: number, x: number, y: number, z: number, size: number, stretch = 1.08) {
    this.#beads.setMatrixAt(i, this.#matrix.makeScale(size, size * stretch, size).setPosition(x, y, z));
  }
}
