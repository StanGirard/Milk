import {
  BufferGeometry, ExtrudeGeometry, Float32BufferAttribute, Group, Mesh, MeshPhysicalMaterial, Path, PlaneGeometry, Shape,
} from "three";

export function milk() {
  // Light spreads inside milk, so its shaded side still glows a little.
  return new MeshPhysicalMaterial({ color: "#fffdf9", roughness: .2, emissive: "#ffffff", emissiveIntensity: .16, side: 2 });
}

const nx = 96, nz = 12;

// A glass tank the size of an app window. The page shows the app inside it
// once the milk has reached the top. All sizes are CSS pixels.
export function createTank(width: number, height: number, radius: number) {
  const depth = Math.max(70, Math.min(130, width * .2));
  const wall = 9, base = 14;
  const group = new Group();

  const outline = (grow: number, foot: number, rim: number, path: Shape | Path) => {
    const x = width / 2 + grow, r = radius + grow;
    path.moveTo(-x, rim);
    path.lineTo(-x, -foot + r);
    path.absarc(-x + r, -foot + r, r, Math.PI, Math.PI * 1.5, false);
    path.lineTo(x - r, -foot);
    path.absarc(x - r, -foot + r, r, Math.PI * 1.5, Math.PI * 2, false);
    path.lineTo(x, rim);
    return path;
  };
  const rim = height + 7;
  const shape = outline(wall, base, rim, new Shape()) as Shape;
  const inner = outline(0, 0, rim, new Path()).getPoints(24).reverse();
  for (const point of inner) shape.lineTo(point.x, point.y);
  const walls = new ExtrudeGeometry(shape, { depth: depth + 8, bevelEnabled: true, bevelSize: 2, bevelThickness: 2, bevelSegments: 3, curveSegments: 20 });
  walls.translate(0, 0, -depth - 6);
  const glass = new MeshPhysicalMaterial({
    color: "#eef7ff", roughness: .06, clearcoat: 1, transparent: true, opacity: .42, envMapIntensity: 1.5, depthWrite: false,
  });
  const pane = new MeshPhysicalMaterial({ color: "#ffffff", roughness: .1, transparent: true, opacity: .16, depthWrite: false });
  const back = new Mesh(new PlaneGeometry(width, height + 4), pane);
  back.position.set(0, height / 2 + 2, -depth - 2);
  const frame = new Mesh(walls, glass);
  frame.renderOrder = 2;
  group.add(back, frame);

  // The milk is a grid of heights. Its front side follows the round corners.
  const levels = new Float32Array(nx * nz), speed = new Float32Array(nx * nz), drift = new Float32Array(nx * nz);
  const count = nx * nz;
  const position = new Float32Array((count + nx * 2) * 3);
  const index: number[] = [];
  const floor = (x: number) => {
    const over = Math.abs(x) - (width / 2 - radius);
    return over > 0 ? radius - Math.sqrt(Math.max(0, radius * radius - over * over)) : 0;
  };
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const k = (j * nx + i) * 3;
    position[k] = (i / (nx - 1) - .5) * width;
    position[k + 2] = -1 - j / (nz - 1) * (depth - 2);
    if (i && j) {
      const a = j * nx + i;
      index.push(a - nx - 1, a - nx, a, a - nx - 1, a, a - 1);
    }
  }
  for (let i = 0; i < nx; i++) {
    const x = (i / (nx - 1) - .5) * width;
    for (const row of [0, 1]) {
      const k = (count + row * nx + i) * 3;
      position[k] = x;
      position[k + 1] = floor(x);
      position[k + 2] = -1;
    }
    if (i) {
      const a = count + i, b = a + nx;
      index.push(b - 1, b, a, b - 1, a, a - 1);
    }
  }
  const liquid = new BufferGeometry();
  const attribute = new Float32BufferAttribute(position, 3);
  attribute.array = position;
  liquid.setAttribute("position", attribute);
  liquid.setIndex(index);
  const milkMesh = new Mesh(liquid, milk());
  milkMesh.castShadow = true;
  milkMesh.frustumCulled = false;
  group.add(milkMesh);

  let mean = 0;
  return {
    group, depth, height,
    get level() { return mean; },
    at(x: number) {
      const i = Math.max(0, Math.min(nx - 1, Math.round((x / width + .5) * (nx - 1))));
      return levels[(nz >> 1) * nx + i]!;
    },
    // Raises the level to `target`, pouring at `x` with some force.
    step(dt: number, target: number, x: number, force: number) {
      const cell = width / (nx - 1), deep = depth / (nz - 1);
      const steps = Math.max(1, Math.min(10, Math.ceil(dt * 520)));
      const h = dt / steps;
      const middle = (x / width + .5) * (nx - 1), row = (nz - 1) / 2;
      const pushed = Math.max(0, target - mean) * count / steps;
      // Shallow milk is slow, deep milk carries long waves.
      const celerity = 620 + Math.min(500, mean * 2);
      const cx = Math.min(.48, (celerity * h / cell) ** 2), cz = Math.min(.3, (celerity * h / deep) ** 2);
      const spread = (i: number, j: number) => Math.exp(-((i - middle) ** 2) / 30 - ((j - row) ** 2) / 9);
      let weight = 0;
      for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) weight += spread(i, j);
      for (let n = 0; n < steps; n++) {
        for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
          const k = j * nx + i, here = levels[k]!;
          const side = (i ? levels[k - 1]! : here) + (i < nx - 1 ? levels[k + 1]! : here) - 2 * here;
          const cross = (j ? levels[k - nx]! : here) + (j < nz - 1 ? levels[k + nx]! : here) - 2 * here;
          const splash = spread(i, j);
          // The second part is the thickness of milk: it rounds short waves off.
          speed[k] = (speed[k]! + cx * side + cz * cross) * (1 - 3.4 * h) - force * h * h * splash * (.6 + .8 * Math.random());
          drift[k] = .05 * (side + cross) + pushed * splash / weight;
        }
        for (let k = 0; k < count; k++) {
          levels[k]! += speed[k]! + drift[k]!;
          if (levels[k]! < 0) { levels[k] = 0; speed[k] = 0; }
        }
      }
      let sum = 0;
      for (const level of levels) sum += level;
      mean = sum / count;
    },
    // Ends exactly at the height of the window.
    settle(amount: number, target = height) {
      for (let k = 0; k < count; k++) {
        levels[k]! += (target - levels[k]!) * amount;
        speed[k]! *= 1 - amount;
      }
      mean = target;
    },
    update() {
      milkMesh.visible = mean > .5;
      for (let k = 0; k < count; k++) {
        const x = position[k * 3]!;
        position[k * 3 + 1] = Math.max(floor(x), Math.min(height + 26, levels[k]!));
      }
      for (let i = 0; i < nx; i++) position[(count + nx + i) * 3 + 1] = position[i * 3 + 1]!;
      attribute.needsUpdate = true;
      liquid.computeVertexNormals();
    },
  };
}
export type Tank = ReturnType<typeof createTank>;
