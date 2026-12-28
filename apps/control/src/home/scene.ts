import {
  AmbientLight, BackSide, Color, DirectionalLight, DoubleSide, Group, Mesh, MeshBasicMaterial, NeutralToneMapping,
  VSMShadowMap, PMREMGenerator, PerspectiveCamera, PlaneGeometry, Scene, ShadowMaterial, SphereGeometry,
  CanvasTexture, Vector3, WebGLRenderer, type Object3D, type Texture,
} from "three";
import { cartonHeight, createCarton } from "./carton.js";
import type { Demo } from "./demos.js";
import { createStream } from "./stream.js";
import { createTank, type Tank } from "./tank.js";

// Seconds from the moment the carton leaves its place.
const start = .95, end = 3.15, full = 3.3, last = 4.5;
const rest = .62;

const clamp = (x: number) => Math.min(1, Math.max(0, x));
const ease = (from: number, to: number, x: number) => {
  const t = clamp((x - from) / (to - from));
  return t * t * t * (t * (t * 6 - 15) + 10);
};
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

// A small photo studio: two large lamps and a bright ceiling.
function surroundings(renderer: WebGLRenderer) {
  const room = new Scene();
  room.add(new Mesh(new SphereGeometry(20, 32, 16), new MeshBasicMaterial({ color: "#aab4c4", side: BackSide })));
  const lamp = (x: number, y: number, z: number, width: number, height: number, power: number) => {
    const light = new Mesh(new PlaneGeometry(width, height), new MeshBasicMaterial({ side: DoubleSide }));
    light.material.color = new Color(power, power, power);
    light.position.set(x, y, z);
    light.lookAt(0, 0, 0);
    room.add(light);
  };
  lamp(0, 14, 2, 18, 12, 3.4);
  lamp(-13, 4, 7, 6, 12, 4.6);
  lamp(13, 3, 4, 3, 12, 3.2);
  lamp(0, 2, 16, 14, 8, 1.1);
  const generator = new PMREMGenerator(renderer);
  const { texture } = generator.fromScene(room, .025);
  generator.dispose();
  return texture;
}

function blot() {
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const pen = canvas.getContext("2d")!;
  // Safari has no canvas filter, so the blur is computed.
  const picture = pen.createImageData(size, size);
  const side = (at: number) => ease(4, 58, Math.min(at, size - 1 - at));
  for (let i = 0; i < size * size; i++) {
    picture.data.set([255, 255, 255, 255 * side(i % size) * side(Math.floor(i / size))], i * 4);
  }
  pen.putImageData(picture, 0, 0);
  return new CanvasTexture(canvas);
}

export type Place = { host: HTMLElement; still: HTMLCanvasElement; pane: HTMLElement; slot: HTMLElement; demo: Demo };

function createSet(place: Place, environment: Texture, soft: Texture, anisotropy: number) {
  const scene = new Scene();
  scene.environment = environment;
  const camera = new PerspectiveCamera();
  const carton = createCarton(place.demo, anisotropy);
  carton.group.rotation.order = "ZYX";
  scene.add(carton.group, new AmbientLight("#ffffff", .35));
  const key = new DirectionalLight("#fffaf2", 1.5);
  key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  key.shadow.radius = 11;
  key.shadow.blurSamples = 20;
  key.shadow.bias = -.0004;
  scene.add(key, key.target);
  const floor = new Mesh(new PlaneGeometry(1, 1), new ShadowMaterial({ color: "#0b1a45", opacity: .17 }));
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  const contact = () => {
    const mesh = new Mesh(new PlaneGeometry(1, 1), new MeshBasicMaterial({ color: "#0b1a45", map: soft, transparent: true, depthWrite: false }));
    mesh.rotation.x = -Math.PI / 2;
    return mesh;
  };
  const under = contact(), beside = contact();
  scene.add(floor, under, beside);

  let stage: Group | undefined;
  let tank!: Tank;
  let stream!: ReturnType<typeof createStream>;
  let size = { width: 0, height: 0 };
  let scale = 1, gravity = 1, landed = 0, turn = 0;
  const home = new Vector3(), target = new Vector3(), lip = new Vector3(), direction = new Vector3(), offset = new Vector3();

  function layout() {
    const box = place.host.getBoundingClientRect();
    const pane = place.pane.getBoundingClientRect(), slot = place.slot.getBoundingClientRect();
    size = { width: box.width, height: box.height };
    const { width: w, height: h } = size;
    // The lens is shifted instead of tilted: the front of the tank stays flat
    // and matches the page to the pixel, while its top remains in view.
    const distance = Math.max(1500, h * 2.6), lift = distance * .3;
    camera.position.set(w / 2, -h / 2 + lift, distance);
    const near = distance / 10, far = distance * 3, k = near / distance;
    camera.projectionMatrix.makePerspective(-w / 2 * k, w / 2 * k, -camera.position.y * k, (-h - camera.position.y) * k, near, far);
    camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();

    if (stage) {
      scene.remove(stage);
      dispose(stage);
    }
    stage = new Group();
    tank = createTank(pane.width, pane.height, 18);
    const left = pane.left - box.left, bottom = pane.bottom - box.top;
    tank.group.position.set(left + pane.width / 2, -bottom, 0);
    scale = slot.height / cartonHeight;
    gravity = scale * 17;
    stream = createStream(scale, gravity);
    tank.group.add(stream.drops);
    stage.add(tank.group, stream.mesh);
    scene.add(stage);
    carton.group.scale.setScalar(scale);
    const ground = -bottom - 14;
    const onTank = slot.bottom < pane.top + 40;
    home.set(slot.left - box.left + slot.width / 2, onTank ? -(slot.bottom - box.top) : ground, -tank.depth / 2);
    target.set(
      Math.min(left + pane.width * .8, w - scale * 2.5), -(pane.top - box.top) + scale * .32, -tank.depth / 2,
    );
    // The floor ends before the reach of the lamp, whose edge would show.
    floor.position.set(w / 2, ground, -h * .2);
    floor.scale.set(w * 2, h * 1.4, 1);
    under.position.set(left + pane.width / 2, ground + .5, -tank.depth / 2);
    under.scale.set(pane.width * 1.75, tank.depth * 2.1, 1);
    under.material.opacity = .5;
    beside.position.set(home.x, home.y + 1, home.z);
    beside.scale.set(scale * 2.2, scale * 2.2, 1);
    beside.visible = !onTank;
    key.target.position.set(w / 2, -h / 2, 0);
    key.position.set(w / 2 - h * .55, -h / 2 + h * 1.5, h * 1.15);
    const range = Math.max(w, h) * 1.25;
    Object.assign(key.shadow.camera, { left: -range, right: range, top: range, bottom: -range, near: 1, far: h * 5 });
    key.shadow.camera.updateProjectionMatrix();
    landed = 0;
  }

  // Everything but the milk depends only on the time, so any moment can be drawn.
  function pose(time: number) {
    const up = ease(0, .95, time) * (1 - ease(end + .05, last - .15, time));
    const tilt = ease(.25, start + .2, time) * (1 - ease(end - .1, end + .75, time));
    const glug = Math.sin(time * 15) * .012 * clamp((time - start) * 3) * clamp((end - time) * 3);
    carton.group.rotation.set(0, mix(rest + turn, .3, up), tilt * 1.74 + glug);
    carton.group.position.set(0, 0, 0);
    carton.spout(offset);
    const aim = target.clone().sub(offset);
    const lifted = Math.sin(clamp(up) * Math.PI) * scale * .35;
    carton.group.position.lerpVectors(home, aim, up);
    carton.group.position.y += lifted;
    // It touches down and gives a little.
    const landing = time - (last - .15);
    const squash = landing > 0 ? Math.exp(-landing * 16) * Math.sin(landing * 42) * .02 : 0;
    carton.group.scale.set(scale * (1 + squash / 2), scale * (1 - squash), scale * (1 + squash / 2));
    carton.open(ease(.1, .8, time) * (1 - ease(end + .5, last - .3, time)));
    const height = clamp((carton.group.position.y - home.y) / (scale * 1.2));
    beside.material.opacity = .5 * (1 - height) ** 2;
  }

  return {
    place, scene, camera, layout, pose,
    get size() { return size; },
    turn(by: number) { turn += by; },
    advance(time: number, dt: number) {
      pose(time);
      carton.spout(lip, direction);
      const level = (x: number) => tank.group.position.y + tank.at(x - tank.group.position.x);
      const x = stream.flow(lip, direction, Math.max(0, time - end), time - start, level, time);
      if (x !== undefined) landed ||= time;
      const progress = landed ? clamp((time - landed) / (end + .1 - landed)) : 0;
      const pouring = x !== undefined && progress < 1;
      const spot = (x ?? target.x) - tank.group.position.x;
      const goal = tank.height * (progress * .82 + progress ** 2 * .18);
      tank.step(dt, goal, spot, pouring ? scale * 60 : 0);
      if (time > end) tank.settle(clamp(dt * 7), progress >= 1 ? tank.height : undefined);
      if (pouring && progress < .93 && Math.random() < dt * 40) stream.splash(spot, tank.at(spot), -tank.depth / 2);
      stream.fly(dt, place.pane.clientWidth / 2, tank.depth, tank.at);
      tank.update();
    },
    before() {
      stream.clear();
      landed = 0;
      tank.settle(1, 0);
      pose(0);
      tank.update();
    },
    after() {
      stream.clear();
      pose(last + 1);
      tank.settle(1);
      tank.update();
    },
    dispose() { dispose(scene, soft); },
  };
}

function dispose(object: Object3D, soft?: Texture) {
  object.traverse((part) => {
    if (!(part instanceof Mesh)) return;
    part.geometry.dispose();
    for (const material of [part.material].flat()) {
      if (material.map !== soft) material.map?.dispose();
      material.dispose();
    }
  });
}

// One renderer serves every stage. It leaves a picture behind when it moves on.
export async function createStudio(places: Place[], still: boolean, lost: () => void) {
  const renderer = new WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
  renderer.toneMapping = NeutralToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = VSMShadowMap;
  const canvas = renderer.domElement;
  canvas.setAttribute("aria-hidden", "true");
  const fail = (event: Event) => { event.preventDefault(); lost(); };
  canvas.addEventListener("webglcontextlost", fail);
  const environment = surroundings(renderer), soft = blot();
  const sets = places.map(place => createSet(place, environment, soft, renderer.capabilities.getMaxAnisotropy()));
  // The hero opens as a working calendar, with pouring available on demand.
  const played = new Set<number>([0]);
  let sharpness = Math.min(2, devicePixelRatio);
  let live = -1, frame = 0, done: (() => void) | undefined;
  let swing = 0, gone = false;

  function draw(i: number) {
    const { scene, camera, size } = sets[i]!;
    renderer.setPixelRatio(sharpness);
    renderer.setSize(size.width, size.height, false);
    renderer.render(scene, camera);
  }
  function leave(i: number) {
    const { still: picture } = sets[i]!.place;
    picture.width = canvas.width;
    picture.height = canvas.height;
    picture.getContext("2d")!.drawImage(canvas, 0, 0);
    picture.hidden = false;
  }
  function enter(i: number) {
    if (live === i) return;
    if (live >= 0) {
      draw(live);
      leave(live);
    }
    live = i;
    draw(i);
    sets[i]!.place.host.append(canvas);
    sets[i]!.place.still.hidden = true;
  }
  function finish() {
    cancelAnimationFrame(frame);
    if (live >= 0 && done) {
      sets[live]!.after();
      draw(live);
      done();
    }
    done = undefined;
  }
  function prepare(i: number) {
    const set = sets[i]!;
    set.layout();
    if (played.has(i)) set.after();
    else set.before();
    draw(i);
    if (i !== live) leave(i);
  }
  function arrange() {
    finish();
    sets.forEach((_, i) => prepare(i));
    if (live >= 0) draw(live);
  }
  // The first pictures can be slow. Let the page breathe between them.
  for (const i of sets.keys()) {
    prepare(i);
    await new Promise(resolve => setTimeout(resolve));
  }

  enter(0);

  // Without a graphics card the show would crawl. Skip to its last picture.
  function play(i: number, filled: () => void, replay = false) {
    if (gone || (played.has(i) && !replay)) return;
    finish();
    if (replay) sets[i]!.before();
    played.add(i);
    enter(i);
    if (still) {
      done = filled;
      return finish();
    }
    let previous = performance.now(), time = 0, slow = 0, told = false;
    done = () => { if (!told) filled(); told = true; };
    const tick = (now: number) => {
      const passed = (now - previous) / 1000;
      previous = now;
      // A tab that comes back brings one long frame, which says nothing of the speed.
      if (passed > .045) slow += Math.min(passed, .25);
      if (slow > .5 && sharpness > 1) { sharpness = 1; slow = 0; }
      if (slow > 1) return finish();
      const dt = Math.min(.045, passed * 1.35);
      time += dt;
      sets[i]!.advance(time, dt);
      draw(i);
      if (time > full) done?.();
      if (time > last + .5) {
        sets[i]!.after();
        draw(i);
        done = undefined;
        return;
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
  }

  // The carton can be turned by hand to read its other sides.
  function turn(i: number, by: number, throwing = 0) {
    if (gone || done) return;
    enter(i);
    cancelAnimationFrame(frame);
    const set = sets[i]!;
    set.turn(by);
    set.pose(played.has(i) ? last + 1 : 0);
    draw(i);
    swing = throwing;
    let previous = performance.now();
    const settle = (now: number) => {
      const dt = Math.min(.05, (now - previous) / 1000);
      previous = now;
      swing *= Math.exp(-dt * 4);
      set.turn(swing * dt);
      set.pose(played.has(i) ? last + 1 : 0);
      draw(i);
      if (Math.abs(swing) > .02) frame = requestAnimationFrame(settle);
    };
    if (swing && !still) frame = requestAnimationFrame(settle);
  }

  return {
    play, turn, arrange,
    dispose() {
      gone = true;
      cancelAnimationFrame(frame);
      canvas.removeEventListener("webglcontextlost", fail);
      canvas.remove();
      for (const set of sets) set.dispose();
      environment.dispose();
      soft.dispose();
      renderer.dispose();
    },
  };
}
export type Studio = Awaited<ReturnType<typeof createStudio>>;
