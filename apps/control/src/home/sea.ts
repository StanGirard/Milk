import { BufferAttribute, BufferGeometry, DynamicDrawUsage } from "three";

const size = 12;
const margin = 26;
const reach = 60;
const speed = 2.1;
// White on white hides gentle slopes, so the light sees them steeper than they are.
const relief = 1.9;

// The milk swells like a small planet, so the horizon stays low while the
// camera looks down on what floats.
const planet = 100;
export const swell = (x: number, z: number) => -(x * x + z * z) / (2 * planet);

// Anything that floats: its outline tells the milk where to climb.
export interface Floating {
  x: number;
  z: number;
  reach: number;
  // Distance to the outline, negative inside.
  distance(x: number, z: number): number;
  // How high the milk clings, from 0 when nothing breaks the surface.
  cling: number;
}

// A height field that carries waves in the middle and stays flat to the horizon.
export class Sea {
  readonly geometry = new BufferGeometry();
  readonly #n: number;
  readonly #step: number;
  readonly #height: Float32Array;
  readonly #speed: Float32Array;
  readonly #lift: Float32Array;
  readonly #edge: Float32Array;
  readonly #position: BufferAttribute;
  readonly #normal: BufferAttribute;

  constructor(cells: number) {
    this.#n = cells;
    this.#step = size / (cells - 1);
    this.#height = new Float32Array(cells * cells);
    this.#speed = new Float32Array(cells * cells);
    this.#lift = new Float32Array(cells * cells);
    this.#edge = new Float32Array(cells * cells);
    const side = cells + margin * 2;
    const position = new Float32Array(side * side * 3);
    const normal = new Float32Array(side * side * 3);
    const index = new Uint32Array((side - 1) * (side - 1) * 6);
    for (let j = 0, at = 0; j < side; j++) {
      for (let i = 0; i < side; i++, at += 3) {
        const x = this.#coordinate(i - margin);
        const z = this.#coordinate(j - margin);
        const length = Math.hypot(x / planet, 1, z / planet);
        position.set([x, swell(x, z), z], at);
        normal.set([x / planet / length, 1 / length, z / planet / length], at);
      }
    }
    for (let j = 0, at = 0; j < side - 1; j++) {
      for (let i = 0; i < side - 1; i++) {
        const a = j * side + i;
        index.set([a, a + side, a + 1, a + 1, a + side, a + side + 1], at);
        at += 6;
      }
    }
    for (let j = 0; j < cells; j++) {
      for (let i = 0; i < cells; i++) {
        const border = Math.min(i, j, cells - 1 - i, cells - 1 - j) / (cells * 0.16);
        this.#edge[j * cells + i] = Math.min(1, border) ** 0.5;
      }
    }
    this.#position = new BufferAttribute(position, 3).setUsage(DynamicDrawUsage);
    this.#normal = new BufferAttribute(normal, 3).setUsage(DynamicDrawUsage);
    this.geometry.setAttribute("position", this.#position);
    this.geometry.setAttribute("normal", this.#normal);
    this.geometry.setIndex(new BufferAttribute(index, 1));
  }

  #coordinate(i: number) {
    if (i < 0) return -size / 2 - reach * (-i / margin) ** 2.2;
    if (i >= this.#n) return size / 2 + reach * ((i - this.#n + 1) / margin) ** 2.2;
    return -size / 2 + i * this.#step;
  }

  // Visit the cells around a point with their distance to it.
  #around(x: number, z: number, reach: number, visit: (cell: number, x: number, z: number) => void) {
    const n = this.#n;
    const low = (v: number) => Math.max(1, Math.floor((v - reach + size / 2) / this.#step));
    const high = (v: number) => Math.min(n - 2, Math.ceil((v + reach + size / 2) / this.#step));
    for (let j = low(z); j <= high(z); j++) {
      for (let i = low(x); i <= high(x); i++) {
        visit(j * n + i, i * this.#step - size / 2, j * this.#step - size / 2);
      }
    }
  }

  push(x: number, z: number, radius: number, amount: number) {
    this.#around(x, z, radius * 2.5, (cell, cx, cz) => {
      this.#speed[cell] += amount * Math.exp(-((cx - x) ** 2 + (cz - z) ** 2) / radius ** 2);
    });
  }

  calm() {
    this.#height.fill(0);
    this.#speed.fill(0);
  }

  at(x: number, z: number) {
    const i = Math.round((x + size / 2) / this.#step);
    const j = Math.round((z + size / 2) / this.#step);
    if (i < 0 || j < 0 || i >= this.#n || j >= this.#n) return 0;
    return this.#height[j * this.#n + i];
  }

  advance(dt: number) {
    const n = this.#n;
    const height = this.#height;
    const velocity = this.#speed;
    const pull = (speed / this.#step) ** 2 * dt;
    const fade = Math.exp(-1.15 * dt);
    for (let j = 1; j < n - 1; j++) {
      for (let cell = j * n + 1, end = cell + n - 2; cell < end; cell++) {
        const slope = height[cell - 1] + height[cell + 1] + height[cell - n] + height[cell + n] - 4 * height[cell];
        // Milk is thicker than water: short waves die first.
        const drag = velocity[cell - 1] + velocity[cell + 1] + velocity[cell - n] + velocity[cell + n] - 4 * velocity[cell];
        velocity[cell] = (velocity[cell] + slope * pull + drag * 0.045 - height[cell] * 1.4 * dt) * fade;
      }
    }
    for (let cell = 0; cell < height.length; cell++) {
      velocity[cell] *= this.#edge[cell];
      height[cell] = (height[cell] + velocity[cell] * dt) * (0.9 + 0.1 * this.#edge[cell]);
    }
  }

  // Add what clings to the floating things, then refresh the mesh.
  settle(bodies: Floating[], pour: { x: number; z: number; flow: number }) {
    const n = this.#n;
    const side = n + margin * 2;
    const lift = this.#lift;
    lift.set(this.#height);
    for (const body of bodies) {
      if (body.cling <= 0) continue;
      this.#around(body.x, body.z, body.reach + 0.7, (cell, x, z) => {
        // Level up to one cell past the outline, so the edge never looks jagged.
        const gap = Math.max(0, body.distance(x, z) - this.#step * 1.5);
        lift[cell] += body.cling * (0.1 * Math.exp(-((gap / 0.13) ** 2)) + 0.05 * Math.exp(-gap / 0.28));
      });
    }
    if (pour.flow > 0) {
      this.#around(pour.x, pour.z, 1, (cell, x, z) => {
        const gap = Math.hypot(x - pour.x, z - pour.z);
        lift[cell] += pour.flow * (0.34 * Math.exp(-((gap / 0.17) ** 2)) + 0.1 * Math.exp(-((gap / 0.42) ** 2)));
      });
    }
    const position = this.#position.array;
    const normal = this.#normal.array;
    const run = 2 * this.#step;
    for (let j = 1; j < n - 1; j++) {
      for (let i = 1; i < n - 1; i++) {
        const cell = j * n + i;
        const at = ((j + margin) * side + i + margin) * 3;
        const x = position[at];
        const z = position[at + 2];
        const dx = (lift[cell - 1] - lift[cell + 1]) * relief + (x / planet) * run;
        const dz = (lift[cell - n] - lift[cell + n]) * relief + (z / planet) * run;
        const length = Math.hypot(dx, run, dz);
        position[at + 1] = lift[cell] + swell(x, z);
        normal[at] = dx / length;
        normal[at + 1] = run / length;
        normal[at + 2] = dz / length;
      }
    }
    this.#position.needsUpdate = true;
    this.#normal.needsUpdate = true;
  }
}
