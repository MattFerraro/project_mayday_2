import * as THREE from 'three';
import { FULLSCREEN_VERTEX, SKY, shared } from './glsl.ts';

const HALF = { type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: false } as const;
const BLOOM_LEVELS = 6;

function pass(fragmentShader: string, uniforms: Record<string, THREE.IUniform>): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3, depthTest: false, depthWrite: false, toneMapped: false, uniforms, vertexShader: FULLSCREEN_VERTEX, fragmentShader,
  });
}

/** Scene (HDR) → half-resolution volumetric clouds with temporal accumulation → bloom → tone mapping. */
export class Pipeline {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.Camera();
  private readonly quad: THREE.Mesh;
  private main!: THREE.WebGLRenderTarget;
  private march!: THREE.WebGLRenderTarget;
  private history!: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget];
  private hdr!: THREE.WebGLRenderTarget;
  private bloom!: THREE.WebGLRenderTarget[];
  private readonly previous = new THREE.Matrix4();
  private frame = 0;
  private fresh = true;

  private readonly view = {
    uDepth: { value: null as THREE.Texture | null }, uInverse: { value: new THREE.Matrix4() }, uEye: { value: new THREE.Vector3() },
    uNear: { value: 1 }, uFar: { value: 1 }, uForward: { value: new THREE.Vector3() },
  };
  private readonly cloudPass = pass(/* glsl */ `
    in vec2 vUv; layout(location = 0) out vec4 color; layout(location = 1) out vec4 info;
    uniform sampler2D uDepth; uniform mat4 uInverse; uniform vec3 uEye; uniform vec3 uForward; uniform float uNear; uniform float uFar; uniform float uFrame;
    ${SKY}
    float phase(float mu, float g) { float g2 = g * g; return (1.0 - g2) / (12.566 * pow(1.0 + g2 - 2.0 * g * mu, 1.5)); }
    float lightDepth(vec3 p) {
      float sum = 0.0, step = 45.0;
      for (int i = 0; i < 5; i++) { p += uSun * step; sum += cloudDensity(p, 0.0) * step; step *= 1.6; }
      return sum;
    }
    void main() {
      vec4 far = uInverse * vec4(vUv * 2.0 - 1.0, 1.0, 1.0);
      vec3 rd = normalize(far.xyz / far.w - uEye);
      float z = texture(uDepth, vUv).r;
      float linear = uNear * uFar / (uFar - z * (uFar - uNear));
      float limit = z >= 1.0 ? 45000.0 : linear / dot(rd, uForward);
      if (rd.y < 0.0) limit = min(limit, uEye.y / -rd.y);
      float a = (uCloudBase - uEye.y) / rd.y, b = (uCloudTop - uEye.y) / rd.y;
      float t = max(min(a, b), 0.0), end = min(max(a, b), limit);
      if (abs(rd.y) < 1e-4) { bool inside = uEye.y > uCloudBase && uEye.y < uCloudTop; t = 0.0; end = inside ? limit : 0.0; }
      color = vec4(0.0); info = vec4(min(limit, 45000.0), 0.0, 0.0, 1.0);
      if (end <= t) return;

      float mu = dot(rd, uSun);
      float ph = mix(phase(mu, 0.75), phase(mu, -0.15), 0.45) + 0.03;
      float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy + 5.588238 * mod(uFrame, 64.0), vec2(0.06711056, 0.00583715))));
      float trans = 1.0, weight = 0.0, depth = 0.0; vec3 light = vec3(0.0);
      float ds = max(26.0, t * 0.022); t += ds * jitter;
      for (int i = 0; i < 110 && t < end && trans > 0.02; i++) {
        ds = max(26.0, t * 0.022);
        vec3 p = uEye + rd * t;
        float d = cloudDensity(p, 1.0 - smoothstep(9000.0, 20000.0, t));
        if (d > 0.002) {
          float h = (p.y - uCloudBase) / (uCloudTop - uCloudBase);
          float tau = lightDepth(p) * 0.016;
          // Two terms: direct light, plus a slow-decaying one standing in for multiple scattering.
          float sun = exp(-tau) * ph * 3.2 + exp(-tau * 0.25) * 0.125 * (0.5 + 0.5 * smoothstep(0.0, 0.5, d * 2.0));
          vec3 ambient = mix(vec3(0.13, 0.20, 0.30), vec3(0.34, 0.46, 0.62), clamp(h * 1.3, 0.0, 1.0)) * 0.75;
          float absorb = exp(-d * 0.013 * ds);
          vec3 s = SUN_RADIANCE * sun + ambient;
          s = mix(hazeColor(rd) * 1.02, s, exp(-t / 24000.0));
          float w = trans * (1.0 - absorb);
          light += s * w; depth += t * w; weight += w; trans *= absorb;
        }
        t += ds;
      }
      float alpha = 1.0 - trans;
      if (alpha < 0.003) return;
      if (trans < 0.02) { light /= alpha; alpha = 1.0; }
      float mean = depth / max(weight, 1e-4);
      float fade = 1.0 - smoothstep(26000.0, 42000.0, mean);
      color = vec4(light, alpha) * fade; info.r = mean;
    }`, { ...shared, ...this.view, uFrame: { value: 0 } });

  private readonly resolvePass = pass(/* glsl */ `
    in vec2 vUv; out vec4 color; uniform sampler2D uNow; uniform sampler2D uInfo; uniform sampler2D uPast;
    uniform mat4 uInverse; uniform mat4 uPrevious; uniform vec3 uEye; uniform float uFresh;
    void main() {
      vec2 px = 1.0 / vec2(textureSize(uNow, 0));
      vec4 c = texture(uNow, vUv), lo = c, hi = c, mean = vec4(0.0);
      for (int x = -1; x <= 1; x++) for (int y = -1; y <= 1; y++) { vec4 s = texture(uNow, vUv + vec2(x, y) * px); lo = min(lo, s); hi = max(hi, s); mean += s / 9.0; }
      vec4 far = uInverse * vec4(vUv * 2.0 - 1.0, 1.0, 1.0);
      vec3 p = uEye + normalize(far.xyz / far.w - uEye) * texture(uInfo, vUv).r;
      vec4 q = uPrevious * vec4(p, 1.0); vec2 uv = q.xy / q.w * 0.5 + 0.5;
      bool lost = uFresh > 0.5 || q.w <= 0.0 || any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)));
      vec4 pad = (hi - lo) * 0.25;
      color = lost ? mean : mix(clamp(texture(uPast, uv), lo - pad, hi + pad), c, 0.08);
    }`, { uNow: { value: null }, uInfo: { value: null }, uPast: { value: null }, uInverse: this.view.uInverse, uPrevious: { value: this.previous }, uEye: this.view.uEye, uFresh: { value: 1 } });

  private readonly combinePass = pass(/* glsl */ `
    in vec2 vUv; out vec4 color; uniform sampler2D uScene; uniform sampler2D uClouds; uniform sampler2D uDepth;
    uniform mat4 uInverse; uniform vec3 uEye; uniform vec3 uForward; uniform float uNear; uniform float uFar;
    ${SKY}
    void main() {
      vec3 col = texture(uScene, vUv).rgb;
      float z = texture(uDepth, vUv).r;
      if (z < 1.0) {
        vec4 far = uInverse * vec4(vUv * 2.0 - 1.0, 1.0, 1.0); vec3 rd = normalize(far.xyz / far.w - uEye);
        float dist = uNear * uFar / (uFar - z * (uFar - uNear)) / dot(rd, uForward);
        col = mix(hazeColor(rd), col, exp(-dist / 26000.0));
      }
      vec4 c = texture(uClouds, vUv);
      color = vec4(max(col * (1.0 - c.a) + c.rgb, 0.0), 1.0);
    }`, { ...shared, ...this.view, uScene: { value: null }, uClouds: { value: null } });

  private readonly downPass = pass(/* glsl */ `
    in vec2 vUv; out vec4 color; uniform sampler2D uImage; uniform float uFirst;
    vec3 tap(vec2 o) { vec3 c = min(texture(uImage, vUv + o / vec2(textureSize(uImage, 0))).rgb, 40.0);
      if (uFirst > 0.5) { float l = max(c.r, max(c.g, c.b)); c *= smoothstep(1.8, 5.0, l); } return c; }
    void main() { color = vec4((tap(vec2(-1.0)) + tap(vec2(1.0)) + tap(vec2(-1.0, 1.0)) + tap(vec2(1.0, -1.0))) * 0.25, 1.0); }`,
    { uImage: { value: null }, uFirst: { value: 0 } });

  private readonly upPass = pass(/* glsl */ `
    in vec2 vUv; out vec4 color; uniform sampler2D uImage;
    void main() { vec2 p = 1.0 / vec2(textureSize(uImage, 0)); vec3 c = texture(uImage, vUv).rgb * 4.0;
      for (int i = 0; i < 4; i++) { vec2 o = i < 2 ? vec2(float(i * 2 - 1), 0.0) : vec2(0.0, float(i * 2 - 5)); c += texture(uImage, vUv + o * p).rgb * 2.0; }
      c += texture(uImage, vUv + p).rgb + texture(uImage, vUv - p).rgb + texture(uImage, vUv + vec2(p.x, -p.y)).rgb + texture(uImage, vUv + vec2(-p.x, p.y)).rgb;
      color = vec4(c / 16.0, 1.0); }`, { uImage: { value: null } });

  private readonly finalPass = pass(/* glsl */ `
    in vec2 vUv; out vec4 color; uniform sampler2D uImage; uniform sampler2D uBloom; uniform float uFrame;
    vec3 aces(vec3 v) {
      v = mat3(0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777) * v;
      v = (v * (v + 0.0245786) - 0.000090537) / (v * (0.983729 * v + 0.4329510) + 0.238081);
      return clamp(mat3(1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602) * v, 0.0, 1.0);
    }
    void main() {
      vec3 c = texture(uImage, vUv).rgb + texture(uBloom, vUv).rgb * 0.16;
      c = aces(c * 1.12);
      c = pow(c, vec3(1.0 / 2.2));
      vec2 q = vUv - 0.5; c *= 1.0 - dot(q, q) * 0.32;
      float n = fract(52.9829 * fract(dot(gl_FragCoord.xy + uFrame, vec2(0.0671, 0.00584)))) - 0.5;
      color = vec4(c + n / 255.0, 1.0);
    }`, { uImage: { value: null }, uBloom: { value: null }, uFrame: { value: 0 } });

  constructor(renderer: THREE.WebGLRenderer) {
    this.renderer = renderer;
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
    this.quad.frustumCulled = false;
    this.scene.add(this.quad);
    this.resize();
  }

  resize(): void {
    const { x: w, y: h } = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    for (const t of [this.main, this.march, this.hdr, ...(this.history ?? []), ...(this.bloom ?? [])]) t?.dispose();
    this.main = new THREE.WebGLRenderTarget(w, h, { ...HALF, depthBuffer: true, samples: 4, depthTexture: new THREE.DepthTexture(w, h, THREE.FloatType) });
    const hw = Math.ceil(w / 2), hh = Math.ceil(h / 2);
    this.march = new THREE.WebGLRenderTarget(hw, hh, { ...HALF, count: 2 });
    this.history = [new THREE.WebGLRenderTarget(hw, hh, HALF), new THREE.WebGLRenderTarget(hw, hh, HALF)];
    this.hdr = new THREE.WebGLRenderTarget(w, h, HALF);
    this.bloom = Array.from({ length: BLOOM_LEVELS }, (_, i) => new THREE.WebGLRenderTarget(Math.max(1, w >> (i + 1)), Math.max(1, h >> (i + 1)), HALF));
    this.fresh = true;
  }
  /** Drop accumulated clouds after a camera cut. */
  cut(): void { this.fresh = true; }

  private draw(material: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget | null, blend = false): void {
    material.blending = blend ? THREE.AdditiveBlending : THREE.NoBlending;
    material.transparent = blend;
    this.quad.material = material;
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.scene, this.camera);
  }

  render(scene: THREE.Scene, camera: THREE.PerspectiveCamera): void {
    const r = this.renderer, v = this.view;
    r.setRenderTarget(this.main);
    r.render(scene, camera);

    camera.updateMatrixWorld();
    const viewProjection = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    v.uInverse.value.copy(viewProjection).invert();
    v.uEye.value.setFromMatrixPosition(camera.matrixWorld);
    camera.getWorldDirection(v.uForward.value);
    v.uNear.value = camera.near;
    v.uFar.value = camera.far;
    v.uDepth.value = this.main.depthTexture;
    this.frame++;

    this.cloudPass.uniforms.uFrame.value = this.frame;
    this.draw(this.cloudPass, this.march);
    const [past, next] = this.history;
    const u = this.resolvePass.uniforms;
    u.uNow.value = this.march.textures[0]; u.uInfo.value = this.march.textures[1]; u.uPast.value = past.texture; u.uFresh.value = this.fresh ? 1 : 0;
    this.draw(this.resolvePass, next);
    this.history = [next, past];
    this.fresh = false;
    this.previous.copy(viewProjection);

    this.combinePass.uniforms.uScene.value = this.main.texture;
    this.combinePass.uniforms.uClouds.value = next.texture;
    this.draw(this.combinePass, this.hdr);

    this.bloom.forEach((target, i) => {
      this.downPass.uniforms.uImage.value = i ? this.bloom[i - 1].texture : this.hdr.texture;
      this.downPass.uniforms.uFirst.value = i ? 0 : 1;
      this.draw(this.downPass, target);
    });
    const auto = r.autoClear;
    r.autoClear = false;
    for (let i = BLOOM_LEVELS - 1; i > 0; i--) {
      this.upPass.uniforms.uImage.value = this.bloom[i].texture;
      this.draw(this.upPass, this.bloom[i - 1], true);
    }
    r.autoClear = auto;
    this.finalPass.uniforms.uImage.value = this.hdr.texture;
    this.finalPass.uniforms.uBloom.value = this.bloom[0].texture;
    this.finalPass.uniforms.uFrame.value = this.frame % 64;
    this.draw(this.finalPass, null);
  }
}
