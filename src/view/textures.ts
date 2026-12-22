import * as THREE from 'three';
import { FULLSCREEN_VERTEX } from './glsl.ts';

/** Tiling 3D noise rendered on the GPU: r = billowy Perlin-Worley, gba = Worley at rising frequency. */
export function makeNoise(renderer: THREE.WebGLRenderer, size = 128): THREE.Texture {
  const target = new THREE.WebGL3DRenderTarget(size, size, size, { depthBuffer: false });
  target.texture.wrapS = target.texture.wrapT = target.texture.wrapR = THREE.RepeatWrapping;
  target.texture.minFilter = target.texture.magFilter = THREE.LinearFilter;
  const material = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3, depthTest: false, depthWrite: false, uniforms: { z: { value: 0 } }, vertexShader: FULLSCREEN_VERTEX,
    fragmentShader: /* glsl */ `
      in vec2 vUv; out vec4 color; uniform float z;
      vec3 hash(vec3 p, float f) {
        p = mod(p, f);
        uvec3 q = uvec3(ivec3(p) + 7) * uvec3(1597334673u, 3812015801u, 2798796415u);
        q = (q.x ^ q.y ^ q.z) * uvec3(1597334673u, 3812015801u, 2798796415u);
        return vec3(q) / 4294967295.0;
      }
      float worley(vec3 p, float f) {
        p *= f; vec3 i = floor(p), u = fract(p); float d = 1.0;
        for (int x = -1; x <= 1; x++) for (int y = -1; y <= 1; y++) for (int k = -1; k <= 1; k++) {
          vec3 o = vec3(x, y, k), r = o + hash(i + o, f) - u; d = min(d, dot(r, r));
        }
        return 1.0 - sqrt(d);
      }
      float perlin(vec3 p, float f) {
        p *= f; vec3 i = floor(p), u = fract(p), w = u * u * u * (u * (u * 6.0 - 15.0) + 10.0);
        #define G(o) dot(hash(i + o, f) * 2.0 - 1.0, u - o)
        return mix(mix(mix(G(vec3(0,0,0)), G(vec3(1,0,0)), w.x), mix(G(vec3(0,1,0)), G(vec3(1,1,0)), w.x), w.y),
                   mix(mix(G(vec3(0,0,1)), G(vec3(1,0,1)), w.x), mix(G(vec3(0,1,1)), G(vec3(1,1,1)), w.x), w.y), w.z);
      }
      float worleyFbm(vec3 p, float f) { return clamp(worley(p, f) * 0.625 + worley(p, f * 2.0) * 0.25 + worley(p, f * 4.0) * 0.125, 0.0, 1.0); }
      void main() {
        vec3 p = vec3(vUv, z);
        float n = 0.0, a = 1.0, f = 4.0, s = 0.0;
        for (int i = 0; i < 5; i++) { n += a * perlin(p, f); s += a; a *= 0.55; f *= 2.0; }
        n = clamp(n / s * 1.5 + 0.5, 0.0, 1.0);
        float w = worleyFbm(p, 4.0);
        color = vec4(clamp(mix(n, w, 0.45) * 1.15 - 0.05, 0.0, 1.0), w, worleyFbm(p, 8.0), worleyFbm(p, 14.0));
      }`,
  });
  const scene = new THREE.Scene(), camera = new THREE.Camera();
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  quad.frustumCulled = false;
  scene.add(quad);
  for (let i = 0; i < size; i++) {
    material.uniforms.z.value = (i + 0.5) / size;
    renderer.setRenderTarget(target, i);
    renderer.render(scene, camera);
  }
  renderer.setRenderTarget(null);
  material.dispose();
  return target.texture;
}

/** Tiling ocean surface slopes (rg) and height (b), built from random travelling waves. */
export function makeWaves(size = 256): THREE.DataTexture {
  const slopeX = new Float32Array(size * size), slopeY = new Float32Array(size * size), height = new Float32Array(size * size);
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const waves = Array.from({ length: 70 }, () => {
    const k = 2 + Math.floor(34 * random() ** 1.7), angle = (random() - 0.5) * 2.6;
    return { kx: Math.round(k * Math.cos(angle)), ky: Math.round(k * Math.sin(angle)), phase: random() * 6.283, amp: 1 / (k + 1.5) ** 1.15 };
  });
  for (const w of waves)
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const p = (6.28318 * (w.kx * x + w.ky * y)) / size + w.phase, c = Math.cos(p) * w.amp, i = y * size + x;
      slopeX[i] += c * w.kx; slopeY[i] += c * w.ky; height[i] += Math.sin(p) * w.amp;
    }
  let ms = 0, mh = 0;
  for (let i = 0; i < size * size; i++) { ms = Math.max(ms, Math.abs(slopeX[i]), Math.abs(slopeY[i])); mh = Math.max(mh, Math.abs(height[i])); }
  const data = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++)
    data.set([127.5 + (127.5 * slopeX[i]) / ms, 127.5 + (127.5 * slopeY[i]) / ms, 127.5 + (127.5 * height[i]) / mh, 255], i * 4);
  const t = new THREE.DataTexture(data, size, size);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 8;
  t.needsUpdate = true;
  return t;
}
