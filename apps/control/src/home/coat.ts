import { Matrix4, MeshStandardMaterial, type MeshStandardMaterialParameters } from "three";

export const milkColor = "#fffdf8";

// What one product shares between its materials: how much milk still covers it.
export class Coat {
  readonly amount = { value: 1 };
  readonly frame = { value: new Matrix4() };
  constructor(readonly low: number, readonly high: number, readonly seed: number) {}
}

const noise = /* glsl */ `
float milkHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float milkNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3. - 2. * f);
  return mix(mix(milkHash(i), milkHash(i + vec2(1, 0)), f.x),
    mix(milkHash(i + vec2(0, 1)), milkHash(i + vec2(1, 1)), f.x), f.y);
}`;

// Everything rises out of the milk white. The milk then runs off and uncovers the label.
export function coated(coat: Coat, parameters: MeshStandardMaterialParameters, discard = "") {
  const material = new MeshStandardMaterial(parameters);
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, {
      milkAmount: coat.amount,
      milkFrame: coat.frame,
      milkRange: { value: [coat.low, coat.high, coat.seed] },
    });
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nuniform mat4 milkFrame;\nvarying vec3 vMilk;")
      .replace("#include <project_vertex>",
        "#include <project_vertex>\nvMilk = (milkFrame * modelMatrix * vec4(transformed, 1.)).xyz;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>
uniform float milkAmount;
uniform vec3 milkRange;
varying vec3 vMilk;
${noise}
float milkDepth() {
  // Constant along the height, so the edge runs down the sides in streaks.
  float run = milkNoise(vMilk.xz * 2.4 + milkRange.z) * .46 + milkNoise(vMilk.xz * 6.5 + milkRange.z) * .38
    + milkNoise(vMilk.xz * 15. + milkRange.z) * .16;
  float level = mix(milkRange.x - .32, milkRange.y + .75, milkAmount) + (run - .5) * (.42 + milkAmount * .7);
  return level - vMilk.y;
}`)
      .replace("#include <map_fragment>", `#include <map_fragment>
${discard}
float milkFilm = milkDepth();
float milkMask = smoothstep(-fwidth(milkFilm), fwidth(milkFilm), milkFilm);
diffuseColor.rgb = mix(diffuseColor.rgb, vec3(1., .985, .955), milkMask);`)
      .replace("#include <roughnessmap_fragment>",
        "#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, .2, milkMask);")
      .replace("#include <metalnessmap_fragment>",
        "#include <metalnessmap_fragment>\nmetalnessFactor *= 1. - milkMask;")
      // A rounded lip where the film ends makes it read as liquid instead of paint.
      .replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>
{
  float lip = smoothstep(0., .11, milkFilm) * .034;
  vec3 px = dFdx(vViewPosition), py = dFdy(vViewPosition);
  vec3 rx = cross(py, normal), ry = cross(normal, px);
  float det = dot(px, rx) * faceDirection;
  vec3 slope = sign(det) * (dFdx(lip) * rx + dFdy(lip) * ry);
  normal = normalize(abs(det) * normal + slope);
}`);
  };
  material.customProgramCacheKey = () => "coated" + discard;
  return material;
}

// Light spreads inside milk, so even its shaded side glows a little.
export function milk(parameters: MeshStandardMaterialParameters = {}) {
  return new MeshStandardMaterial({ color: milkColor, roughness: 0.24, emissive: "#ffffff", emissiveIntensity: 0.05, ...parameters });
}
