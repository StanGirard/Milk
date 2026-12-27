import {
  BackSide, BufferAttribute, BufferGeometry, Color, DirectionalLight, DynamicDrawUsage, Group, HemisphereLight,
  InstancedMesh, Matrix4, Mesh, MeshBasicMaterial, NeutralToneMapping, PCFShadowMap, PerspectiveCamera, Plane,
  PlaneGeometry, PMREMGenerator, Raycaster, Scene, SphereGeometry, Vector2, Vector3, WebGLRenderer,
} from "three";
import { milk } from "./coat.js";
import { Crown } from "./crown.js";
import { drawLabels, type Posters } from "./labels.js";
import { Mirror } from "./mirror.js";
import { bottle, butter, cheese, yogurt, type Product } from "./products.js";
import { Sea } from "./sea.js";

const clamp = (value: number, low = 0, high = 1) => Math.min(high, Math.max(low, value));
const ease = (value: number) => { const t = clamp(value); return t * t * (3 - 2 * t); };
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

type Point = [number, number, number];

// Where things stand on a wide and on a tall screen.
const layouts = {
  wide: { products: [[-1.75, 0.3], [0.7, -0.5], [3.3, 0.55]], pour: [0.3, 3.1, -2.1], fov: 44, back: 1 },
  tall: { products: [[-0.35, 0.6], [-0.8, -2], [1.2, -0.8]], pour: [2, 4.35, -2.6], fov: 56, back: 1.22 },
} as const;
const splash = { x: 0.5, z: 2.6 };

// One stop per screen of the page. The camera rests on each and travels in
// between. A stop that follows a product is written from that product.
interface Stop {
  product?: number;
  eye: Point;
  look: Point;
  turns: Point;
  // Part of the screen by which the view leaves room for the text.
  aside: number;
  lift: number;
}
const stops: Stop[] = [
  { eye: [0.2, 3.3, 8.6], look: [0.2, 0.83, 0], turns: [0.5, 0.05, -0.55], aside: 0.07, lift: 0 },
  { product: 0, eye: [-1.35, 2.95, 4], look: [0, 0, 0], turns: [0.35, 0, 0], aside: 0.2, lift: 0.17 },
  { product: 1, eye: [0.95, 3.05, 4.5], look: [0.35, 0, 0.4], turns: [0, 0.1, 0], aside: 0.2, lift: 0.17 },
  { product: 2, eye: [0.9, 1.93, 4.5], look: [0, 0.42, 0], turns: [0, 0, -0.3], aside: 0.2, lift: 0.17 },
  { eye: [0.5, 0.98, 7.5], look: [0.5, 1.28, 2.6], turns: [0, 0, 0], aside: 0.2, lift: -0.13 },
];

function surroundings(renderer: WebGLRenderer) {
  const scene = new Scene();
  const panel = (color: string, strength: number, w: number, h: number, at: [number, number, number]) => {
    const mesh = new Mesh(new PlaneGeometry(w, h), new MeshBasicMaterial({ color: new Color(color).multiplyScalar(strength) }));
    mesh.position.set(...at);
    mesh.lookAt(0, 0, 0);
    scene.add(mesh);
  };
  const sky = new SphereGeometry(20, 32, 24);
  const shade = new Float32Array(sky.getAttribute("position").count * 3);
  const [zenith, horizon, ground] = [new Color("#b9cdff"), new Color("#ffffff"), new Color("#e9ecf5")];
  for (let i = 0, color = new Color(); i < shade.length / 3; i++) {
    const y = sky.getAttribute("position").getY(i) / 20;
    if (y > 0) color.lerpColors(horizon, zenith, Math.min(1, y * 1.6));
    else color.lerpColors(horizon, ground, Math.min(1, -y * 3));
    color.toArray(shade, i * 3);
  }
  sky.setAttribute("color", new BufferAttribute(shade, 3));
  scene.add(new Mesh(sky, new MeshBasicMaterial({ vertexColors: true, side: BackSide })));
  panel("#fff6e6", 9, 7, 5, [-8, 9, -7]);
  panel("#ffffff", 5, 3, 9, [11, 5, 3]);
  panel("#ffffff", 3, 10, 2, [0, 8, 10]);
  const generator = new PMREMGenerator(renderer);
  const { texture } = generator.fromScene(scene, 0.02);
  generator.dispose();
  return texture;
}

// A column of milk that thins as it falls and spreads where it lands.
class Stream {
  readonly #rings = 40;
  readonly #sides = 20;
  readonly #position: BufferAttribute;
  readonly mesh: Mesh;
  constructor() {
    const count = (this.#rings + 1) * (this.#sides + 1);
    this.#position = new BufferAttribute(new Float32Array(count * 3), 3).setUsage(DynamicDrawUsage);
    const geometry = new BufferGeometry().setAttribute("position", this.#position);
    const index: number[] = [];
    for (let i = 0; i < this.#rings; i++) {
      for (let j = 0; j < this.#sides; j++) {
        const a = i * (this.#sides + 1) + j;
        const b = a + this.#sides + 1;
        index.push(a, b, a + 1, a + 1, b, b + 1);
      }
    }
    geometry.setIndex(index);
    this.mesh = new Mesh(geometry, milk({ roughness: 0.12 }));
    this.mesh.castShadow = true;
    this.mesh.frustumCulled = false;
  }
  update(from: Vector3, to: { x: number; z: number }, flow: number, time: number) {
    this.mesh.visible = flow > 0.01;
    if (!this.mesh.visible) return;
    const drop = from.y;
    for (let i = 0, at = 0; i <= this.#rings; i++) {
      const t = i / this.#rings;
      const x = mix(from.x, to.x, 1 - (1 - t) ** 1.7);
      const z = mix(from.z, to.z, t);
      const y = drop * (1 - t ** 1.75) - 0.03 * t;
      const thin = 0.25 / Math.sqrt(1 + t * 5.5) + 0.02;
      const wobble = 1 + Math.sin(t * 17 - time * 13) * 0.05 * t + Math.sin(t * 31 - time * 21) * 0.035 * t;
      const foot = Math.exp(-((1 - t) / 0.055)) * 0.24;
      const radius = (thin * wobble + foot) * flow;
      const sway = Math.sin(time * 1.7 + t * 5) * 0.018 * t;
      for (let j = 0; j <= this.#sides; j++, at++) {
        const angle = (j / this.#sides) * Math.PI * 2;
        const flat = mix(1.35, 1, clamp(t * 4));
        this.#position.setXYZ(at, x + sway + Math.cos(angle) * radius * mix(0.7, 1, clamp(t * 4)), y,
          z + Math.sin(angle) * radius * flat);
      }
    }
    this.#position.needsUpdate = true;
    this.mesh.geometry.computeVertexNormals();
  }
}

class Drops {
  readonly #count = 48;
  readonly #at = new Float32Array(this.#count * 3);
  readonly #speed = new Float32Array(this.#count * 3);
  readonly #size = new Float32Array(this.#count);
  readonly #matrix = new Matrix4();
  #next = 0;
  readonly mesh = new InstancedMesh(new SphereGeometry(1, 16, 12), milk({ roughness: 0.12 }), this.#count);
  constructor() {
    this.mesh.castShadow = true;
    this.mesh.frustumCulled = false;
    this.mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    for (let i = 0; i < this.#count; i++) this.mesh.setMatrixAt(i, this.#matrix.makeScale(0, 0, 0));
  }
  throw(x: number, y: number, z: number, vx: number, vy: number, vz: number, size: number) {
    const i = this.#next++ % this.#count;
    this.#at.set([x, y, z], i * 3);
    this.#speed.set([vx, vy, vz], i * 3);
    this.#size[i] = size;
  }
  update(dt: number, sea: Sea) {
    for (let i = 0; i < this.#count; i++) {
      const [x, y, z] = [i * 3, i * 3 + 1, i * 3 + 2];
      if (this.#size[i] > 0) {
        this.#speed[y] -= 9 * dt;
        for (const axis of [x, y, z]) this.#at[axis] += this.#speed[axis] * dt;
        if (this.#at[y] < -0.05) {
          sea.push(this.#at[x], this.#at[z], 0.1 + this.#size[i], -this.#size[i] * 16);
          this.#size[i] = 0;
        }
      }
      const size = this.#size[i];
      const stretch = 1 + clamp(Math.abs(this.#speed[y]) * 0.05, 0, 0.4);
      this.#matrix.makeScale(size, size * stretch, size).setPosition(this.#at[x], this.#at[y], this.#at[z]);
      this.mesh.setMatrixAt(i, this.#matrix);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}

export interface Stage {
  // Position in the story, counted in screens from the top of the page.
  move(step: number): void;
  dispose(): void;
}

export async function createStage(canvas: HTMLCanvasElement, posters: Posters, still: boolean, lost: () => void): Promise<Stage> {
  const small = Math.min(innerWidth, innerHeight) < 600;
  const renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: "high-performance" });
  renderer.toneMapping = NeutralToneMapping;
  renderer.toneMappingExposure = 1;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;

  const scene = new Scene();
  const camera = new PerspectiveCamera(44, 1, 0.5, 90);
  scene.environment = surroundings(renderer);
  scene.environmentIntensity = 0.62;
  scene.add(new HemisphereLight("#f3f5ff", "#fffaf0", 0.75));
  const sun = new DirectionalLight("#fff5e8", 2.5);
  sun.position.set(-5, 8.5, -2.5);
  sun.castShadow = true;
  sun.shadow.mapSize.setScalar(small ? 1024 : 2048);
  sun.shadow.radius = 6;
  sun.shadow.normalBias = 0.03;
  Object.assign(sun.shadow.camera, { left: -6, right: 6, top: 6, bottom: -6, near: 1, far: 22 });
  scene.add(sun);

  const labels = await drawLabels(posters);
  const sea = new Sea(small ? 130 : 210);
  const mirror = new Mirror();
  const skin = milk();
  mirror.apply(skin);
  const surface = new Mesh(sea.geometry, skin);
  surface.receiveShadow = true;
  surface.frustumCulled = false;
  scene.add(surface);

  const products: Product[] = [butter(labels), cheese(labels), yogurt(labels)];
  const pour = { x: 0, y: 0, z: 0, flow: 0 };
  const crown = new Crown(splash.x, splash.z);
  scene.add(crown.group);
  for (const { group } of products) scene.add(group);
  const jug = bottle(labels);
  const arm = new Group().add(jug.group);
  jug.group.position.y = -jug.mouth;
  scene.add(arm);
  const stream = new Stream();
  const drops = new Drops();
  scene.add(stream.mesh, drops.mesh);

  // How far each product has risen, and how much milk is left on it.
  const rise = products.map(() => 0);
  const dipped = products.map(() => 0);
  let target = 0;
  let step = 0;
  let time = 0;
  let layout: (typeof layouts)["wide" | "tall"] = layouts.wide;
  const pointer = new Vector2(9, 9);
  const last = new Vector3();
  let stirring = false;
  const ray = new Raycaster();
  const level = new Plane(new Vector3(0, 1, 0), 0);
  const [eye, look, nextEye, nextLook, mouth] = Array.from({ length: 5 }, () => new Vector3());

  const sharpest = () => Math.min(devicePixelRatio, small ? 2 : 1.75);
  function resize() {
    const { clientWidth: width, clientHeight: height } = canvas;
    if (!width || !height) return;
    layout = width > height ? layouts.wide : layouts.tall;
    products.forEach((product, i) => product.move(layout.products[i][0], layout.products[i][1]));
    [pour.x, pour.y, pour.z] = layout.pour;
    renderer.setPixelRatio(sharpest());
    renderer.setSize(width, height, false);
    mirror.resize(width, height);
    camera.aspect = width / height;
    camera.fov = layout.fov;
  }

  // Place a stop in the scene, further back when the screen is narrow.
  function aim(stop: Stop, from: Vector3, to: Vector3) {
    from.fromArray(stop.eye);
    to.fromArray(stop.look);
    from.sub(to).multiplyScalar(stop.product === undefined && stop !== stops.at(-1) ? 1 : layout.back).add(to);
    if (stop.product === undefined) return;
    const { x, z } = products[stop.product];
    from.x += x; from.z += z;
    to.x += x; to.z += z;
  }

  function frame(dt: number) {
    time += dt;
    step = still ? Math.round(target) : mix(step, target, 1 - Math.exp(-dt * 7));
    const index = clamp(Math.floor(step), 0, stops.length - 1);
    const [here, there] = [stops[index], stops[Math.min(index + 1, stops.length - 1)]];
    const travel = ease((step - index - 0.12) / 0.76);
    aim(here, eye, look);
    aim(there, nextEye, nextLook);
    camera.position.copy(eye.lerp(nextEye, travel));
    look.lerp(nextLook, travel);
    if (!still) {
      camera.position.x += pointer.x < 2 ? pointer.x * 0.12 : 0;
      camera.position.y += Math.sin(time * 0.5) * 0.02;
    }
    camera.lookAt(look);
    const { clientWidth: width, clientHeight: height } = canvas;
    const wide = layout === layouts.wide;
    camera.setViewOffset(width, height, wide ? -width * mix(here.aside, there.aside, travel) : 0,
      wide ? 0 : height * mix(here.lift, there.lift, travel), width, height);

    // The bottle pours at the top of the page and leaves with the first scroll.
    const away = ease(step * 1.5);
    pour.flow = clamp(ease((time - 0.2) / 1.1) * (1 - clamp(step * 2.6)));
    arm.position.set(pour.x + 0.32 + away * 1.4, pour.y + away * 2.6, pour.z);
    arm.rotation.set(0, 0, mix(2.27, 0.9, away) + (1 - ease(time / 1.2)) * -0.35);
    arm.visible = away < 0.99;
    arm.updateMatrixWorld();
    mouth.set(-0.12, -0.02, 0).applyMatrix4(arm.matrixWorld);
    stream.update(mouth, pour, pour.flow, time);

    products.forEach((product, i) => {
      // All three open the page. Then each has its turn while the others sink.
      const present = step < 0.4 ? still || time > 0.7 + i * 0.35 : Math.abs(step - i - 1) < 0.62;
      const before = rise[i];
      rise[i] = still ? Number(present) : clamp(rise[i] + (present ? dt / 1.4 : -dt / 0.8));
      const dip = dipped[i] > 0 ? Math.sin(clamp((time - dipped[i]) / 1.3) * Math.PI) : 0;
      const up = 1 - (1 - rise[i]) ** 3;
      const { group, coat } = product;
      const sway = still ? 0 : 1;
      group.visible = rise[i] > 0;
      group.position.y = mix(product.sunk, product.float, up) - dip * (product.float - product.sunk) * 0.95
        + sway * Math.sin(time * 0.9 + i * 2.1) * 0.03 + sea.at(product.x, product.z) * 0.3;
      group.rotation.x = sway * Math.sin(time * 0.7 + i) * 0.022;
      group.rotation.z = sway * Math.cos(time * 0.8 + i * 1.7) * 0.026;
      group.rotation.y = mix(here.turns[i], there.turns[i], travel)
        + sway * Math.sin(time * 0.23 + i) * 0.08 + (step - Math.round(step)) * 0.5 * (step > 0.5 ? 1 : 0);
      product.cling = up * (1 - dip);
      if (rise[i] > 0.75) coat.amount.value = still ? 0 : Math.max(0, coat.amount.value - dt * 0.42);
      if (dip > 0.85 || rise[i] === 0) coat.amount.value = 1;
      group.updateMatrixWorld();
      coat.frame.value.copy(group.matrixWorld).invert();
      if (rise[i] !== before) sea.push(product.x, product.z, product.reach * 0.6, (rise[i] - before) * 9);
      if (dip > 0) sea.push(product.x, product.z, product.reach * 0.6, Math.cos(clamp((time - dipped[i]) / 1.3) * Math.PI) * -0.16);
    });
    crown.update(dt, step > 3.45, still, sea);

    if (!still) {
      if (pour.flow > 0.3) {
        sea.push(pour.x + Math.sin(time * 9) * 0.05, pour.z, 0.2, Math.sin(time * 11) * 0.3 - 0.06);
        if (Math.random() < dt * 16) {
          const angle = Math.random() * 6.3;
          const speed = 0.5 + Math.random() * 0.7;
          drops.throw(pour.x + Math.cos(angle) * 0.2, 0.15, pour.z + Math.sin(angle) * 0.2, Math.cos(angle) * speed,
            1.6 + Math.random() * 1.6, Math.sin(angle) * speed, 0.02 + Math.random() * 0.035);
        }
      }
      drops.update(dt, sea);
      if (stirring) stir();
      // Short steps keep the waves stable, whatever the refresh rate.
      for (let left = dt; left > 1e-4; left -= 1 / 60) sea.advance(Math.min(left, 1 / 60));
    }
    sea.settle(products, pour);
    camera.updateMatrixWorld();
    mirror.render(renderer, scene, camera, [surface, drops.mesh]);
    renderer.render(scene, camera);
  }

  function stir() {
    ray.setFromCamera(pointer, camera);
    const hit = ray.ray.intersectPlane(level, new Vector3());
    if (!hit || Math.abs(hit.x) > 6 || Math.abs(hit.z) > 6) return;
    const distance = Math.min(0.5, hit.distanceTo(last));
    if (distance > 0.01) sea.push(hit.x, hit.z, 0.2, -distance * 2.4);
    last.copy(hit);
  }

  const point = (event: PointerEvent) => {
    const { left, top, width, height } = canvas.getBoundingClientRect();
    pointer.set(((event.clientX - left) / width) * 2 - 1, 1 - ((event.clientY - top) / height) * 2);
    stirring = event.pointerType === "mouse" && Math.abs(pointer.y) <= 1;
  };
  // Touching a product dips it again.
  const dip = (event: MouseEvent) => {
    const { left, top, width, height } = canvas.getBoundingClientRect();
    ray.setFromCamera(new Vector2(((event.clientX - left) / width) * 2 - 1, 1 - ((event.clientY - top) / height) * 2), camera);
    const touched = products.findIndex(({ group }) => ray.intersectObject(group, true).length > 0);
    if (touched >= 0 && rise[touched] === 1 && time - dipped[touched] > 1.4) dipped[touched] = time;
    else {
      const hit = ray.ray.intersectPlane(level, new Vector3());
      if (hit) sea.push(hit.x, hit.z, 0.2, -1.6);
    }
  };

  let previous = 0;
  let running = false;
  let request = 0;
  let drawn = 0;
  let late = 0;
  let pace = 1 / 60;
  let tried = 0;
  let settled = false;
  // Add up the time lost to late frames, after those that compile shaders.
  // Then trade sharpness for speed, as long as it helps.
  function adapt(elapsed: number) {
    if (++drawn <= 3) return;
    const lost = Math.min(0.25, elapsed);
    pace = mix(pace, lost, 0.12);
    late = elapsed > (settled ? 0.045 : 0.024) ? late + lost : Math.max(0, late - elapsed / 2);
    if (late < 1) return;
    late = 0;
    const ratio = renderer.getPixelRatio();
    if (pace > 0.1 || (pace > 0.045 && (settled || ratio <= 1))) return freeze();
    if (settled) return;
    if (tried && pace > tried * 0.9) {
      // The screen sets the pace, as on a phone that saves its battery.
      settled = true;
      renderer.setPixelRatio(sharpest());
    } else if (ratio > 1) {
      tried = pace;
      renderer.setPixelRatio(Math.max(1, ratio * 0.8));
    }
  }
  function loop(now: number) {
    const elapsed = (now - previous) / 1000;
    previous = now;
    if (elapsed > 0) {
      frame(Math.min(0.05, elapsed));
      adapt(elapsed);
    }
    if (running) request = requestAnimationFrame(loop);
  }
  function start() {
    if (running || still) return;
    running = true;
    previous = performance.now();
    request = requestAnimationFrame(loop);
  }
  function stop() {
    running = false;
    cancelAnimationFrame(request);
  }
  // Without a graphics card, a still picture beats a stuttering one.
  function freeze() {
    stop();
    still = true;
    time = 10;
    drops.mesh.visible = false;
    sea.calm();
    renderer.setPixelRatio(sharpest());
    frame(0);
  }

  let visible = true;
  const wake = () => (visible && !document.hidden ? start() : stop());
  const watch = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; wake(); });
  const fit = new ResizeObserver(() => { resize(); if (still) frame(0); });
  resize();
  if (still) time = 10;
  canvas.addEventListener("webglcontextlost", lost);
  watch.observe(canvas);
  fit.observe(canvas);
  document.addEventListener("visibilitychange", wake);
  if (!still) {
    addEventListener("pointermove", point, { passive: true });
    canvas.addEventListener("click", dip);
  }

  return {
    move(value) {
      const changed = Math.round(value) !== Math.round(target);
      target = value;
      if (still && changed) frame(0);
    },
    dispose() {
      stop();
      watch.disconnect();
      fit.disconnect();
      document.removeEventListener("visibilitychange", wake);
      removeEventListener("pointermove", point);
      canvas.removeEventListener("click", dip);
      canvas.removeEventListener("webglcontextlost", lost);
      mirror.dispose();
      renderer.dispose();
    },
  };
}
