import {
  HalfFloatType, LinearMipmapLinearFilter, Matrix4, PerspectiveCamera, Plane, Vector3, Vector4,
  WebGLRenderTarget, type MeshStandardMaterial, type Object3D, type Scene, type WebGLRenderer,
} from "three";

// What floats is reflected in the milk, softened and bent by its waves.
export class Mirror {
  readonly #target = new WebGLRenderTarget(1, 1, {
    type: HalfFloatType, generateMipmaps: true, minFilter: LinearMipmapLinearFilter,
  });
  readonly #camera = new PerspectiveCamera();
  readonly #matrix = { value: new Matrix4() };
  readonly #plane = new Plane();
  readonly #clip = new Vector4();
  readonly #corner = new Vector4();
  readonly #look = new Vector3();

  resize(width: number, height: number) {
    this.#target.setSize(Math.max(1, Math.round(width / 2)), Math.max(1, Math.round(height / 2)));
  }

  apply(material: MeshStandardMaterial) {
    material.onBeforeCompile = (shader) => {
      shader.uniforms.mirrorMap = { value: this.#target.texture };
      shader.uniforms.mirrorMatrix = this.#matrix;
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nuniform mat4 mirrorMatrix;\nvarying vec4 vMirror;\nvarying vec3 vSea;")
        .replace("#include <project_vertex>", `#include <project_vertex>
vMirror = mirrorMatrix * modelMatrix * vec4(position.x, 0., position.z, 1.);
vSea = objectNormal;`);
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", "#include <common>\nuniform sampler2D mirrorMap;\nvarying vec4 vMirror;\nvarying vec3 vSea;")
        .replace("#include <opaque_fragment>", `
{
  vec2 at = vMirror.xy / vMirror.w + normalize(vSea).xz * vec2(-.16, .22);
  vec4 seen = textureLod(mirrorMap, at, 1.6) * .5 + textureLod(mirrorMap, at + vec2(0., .006), 3.2) * .5;
  float facing = saturate(dot(normalize(vViewPosition), normal));
  float strength = .1 + .5 * pow(1. - facing, 2.2);
  outgoingLight = outgoingLight * (1. - seen.a * strength) + seen.rgb * strength;
}
#include <opaque_fragment>`);
    };
  }

  render(renderer: WebGLRenderer, scene: Scene, camera: PerspectiveCamera, hidden: Object3D[]) {
    const view = this.#camera;
    view.position.copy(camera.position).setY(-camera.position.y);
    camera.getWorldDirection(this.#look);
    this.#look.y *= -1;
    view.up.set(0, 1, 0).applyQuaternion(camera.quaternion);
    view.up.y *= -1;
    view.up.negate();
    view.lookAt(this.#look.add(view.position));
    view.updateMatrixWorld();
    view.projectionMatrix.copy(camera.projectionMatrix);
    view.projectionMatrixInverse.copy(camera.projectionMatrixInverse);
    this.#matrix.value.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1)
      .multiply(view.projectionMatrix).multiply(view.matrixWorldInverse);

    // Cut the view at the surface, so submerged parts are never reflected.
    this.#plane.setFromNormalAndCoplanarPoint(new Vector3(0, 1, 0), new Vector3(0, 0.02, 0))
      .applyMatrix4(view.matrixWorldInverse);
    this.#clip.set(this.#plane.normal.x, this.#plane.normal.y, this.#plane.normal.z, this.#plane.constant);
    const e = view.projectionMatrix.elements;
    this.#corner.set((Math.sign(this.#clip.x) + e[8]) / e[0], (Math.sign(this.#clip.y) + e[9]) / e[5], -1, (1 + e[10]) / e[14]);
    this.#clip.multiplyScalar(2 / this.#clip.dot(this.#corner));
    [e[2], e[6], e[10], e[14]] = [this.#clip.x, this.#clip.y, this.#clip.z + 1, this.#clip.w];

    const shown = hidden.map((object) => object.visible);
    for (const object of hidden) object.visible = false;
    renderer.shadowMap.autoUpdate = false;
    renderer.setRenderTarget(this.#target);
    renderer.clear();
    renderer.render(scene, view);
    renderer.setRenderTarget(null);
    renderer.shadowMap.autoUpdate = true;
    hidden.forEach((object, i) => { object.visible = shown[i]; });
  }

  dispose() {
    this.#target.dispose();
  }
}
