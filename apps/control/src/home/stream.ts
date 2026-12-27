import {
  BufferGeometry, Float32BufferAttribute, IcosahedronGeometry, InstancedMesh, Matrix4, Mesh, Quaternion, Vector3,
} from "three";
import { milk } from "./tank.js";

const rings = 56, around = 16;

// Milk in the air: one stream that falls freely, and the drops it throws up.
export function createStream(scale: number, gravity: number) {
  const position = new Float32Array(rings * around * 3), normal = new Float32Array(rings * around * 3);
  const index: number[] = [];
  for (let j = 1; j < rings; j++) for (let i = 0; i < around; i++) {
    const a = j * around + i, b = j * around + (i + 1) % around;
    index.push(a - around, b - around, b, a - around, b, a);
  }
  const geometry = new BufferGeometry();
  const at = new Float32BufferAttribute(position, 3), facing = new Float32BufferAttribute(normal, 3);
  at.array = position;
  facing.array = normal;
  geometry.setAttribute("position", at);
  geometry.setAttribute("normal", facing);
  geometry.setIndex(index);
  const mesh = new Mesh(geometry, milk());
  mesh.frustumCulled = false;
  mesh.castShadow = true;
  mesh.visible = false;

  const most = 90;
  const drops = new InstancedMesh(new IcosahedronGeometry(1, 3), milk(), most);
  drops.frustumCulled = false;
  drops.count = 0;
  const flying: { at: Vector3; speed: Vector3; size: number }[] = [];
  const matrix = new Matrix4(), aim = new Quaternion(), heading = new Vector3(), shape = new Vector3(), up = new Vector3(0, 1, 0);
  const start = new Vector3(), speed = new Vector3();

  return {
    // The stream moves in the scene, the drops in the tank they fall into.
    mesh, drops,
    // `from` and `to` are the ages of the newest and oldest milk in the air.
    // Returns where it lands, or nothing while it is still falling.
    flow(lip: Vector3, direction: Vector3, from: number, to: number, floor: (x: number) => number, time: number) {
      mesh.visible = to > from;
      if (!mesh.visible) return;
      start.copy(lip);
      speed.copy(direction).multiplyScalar(scale * 1.5);
      const falling = (age: number) => start.y + speed.y * age - gravity * age * age / 2;
      let landing = 0;
      while (landing < 2 && falling(landing) > floor(start.x + speed.x * landing) - 4) landing += .004;
      const oldest = Math.min(to, landing);
      if (from >= oldest) { mesh.visible = false; return; }
      for (let j = 0; j < rings; j++) {
        const age = from + (oldest - from) * j / (rings - 1);
        const vy = speed.y - gravity * age;
        const fast = Math.hypot(speed.x, vy);
        let radius = scale * .118 * Math.sqrt(scale * 1.5 / Math.max(scale * 1.5, fast)) ** 1.1;
        radius *= 1 + .09 * Math.sin(age * 46 - time * 31) + .06 * Math.sin(age * 83 - time * 47 + 1);
        // Round both free ends.
        if (to < landing) radius *= Math.sqrt(Math.min(1, (oldest - age) * fast / (scale * .16) + .001));
        if (from > .001) radius *= Math.sqrt(Math.min(1, (age - from) * fast / (scale * .5) + .001));
        const sway = Math.sin(age * 19 - time * 12) * scale * .018 * Math.min(1, age * 6);
        const x = start.x + speed.x * age, y = start.y + speed.y * age - gravity * age * age / 2;
        const tx = speed.x / fast, ty = vy / fast;
        for (let i = 0; i < around; i++) {
          const angle = i / around * Math.PI * 2, c = Math.cos(angle), s = Math.sin(angle);
          const k = (j * around + i) * 3;
          // The section is perpendicular to the fall, and a little flat at the lip.
          const flat = 1 + .5 * Math.max(0, 1 - age * 12);
          position[k] = x + -ty * c * radius;
          position[k + 1] = y + tx * c * radius;
          position[k + 2] = start.z + (s * flat * radius) + sway;
          normal[k] = -ty * c;
          normal[k + 1] = tx * c;
          normal[k + 2] = s;
        }
      }
      at.needsUpdate = facing.needsUpdate = true;
      return to >= landing ? start.x + speed.x * landing : undefined;
    },
    splash(x: number, y: number, z: number) {
      if (flying.length === most) return;
      const angle = Math.random() * 7, out = scale * (.35 + Math.random() * 1.15);
      flying.push({
        at: new Vector3(x + Math.cos(angle) * scale * .1, y + 2, z + Math.sin(angle) * scale * .08),
        speed: new Vector3(Math.cos(angle) * out, scale * (1.6 + Math.random() * 2.6), Math.sin(angle) * out * .4),
        size: scale * (.007 + Math.random() ** 3 * .022),
      });
    },
    fly(dt: number, half: number, depth: number, level: (x: number) => number) {
      for (let i = flying.length - 1; i >= 0; i--) {
        const { at: place, speed: velocity, size } = flying[i]!;
        velocity.y -= gravity * .8 * dt;
        place.addScaledVector(velocity, dt);
        if (Math.abs(place.x) > half - size) { velocity.x *= -.4; place.x = Math.sign(place.x) * (half - size); }
        if (Math.abs(place.z + depth / 2) > depth / 2 - size) velocity.z *= -.4;
        if (velocity.y < 0 && place.y < level(place.x) - size) flying.splice(i, 1);
      }
      flying.forEach(({ at: place, speed: velocity, size }, i) => {
        // Fast drops stretch along their path.
        const stretch = 1 + Math.min(1.6, velocity.length() / (scale * 2.4));
        aim.setFromUnitVectors(up, heading.copy(velocity).normalize());
        drops.setMatrixAt(i, matrix.compose(place, aim, shape.set(size, size * stretch, size)));
      });
      drops.count = flying.length;
      drops.instanceMatrix.needsUpdate = true;
      return flying.length;
    },
    clear() {
      flying.length = drops.count = 0;
      mesh.visible = false;
    },
  };
}
