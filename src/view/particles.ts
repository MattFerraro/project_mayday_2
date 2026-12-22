import * as THREE from 'three';
import type { Vec3 } from '../sim/math.ts';
import { SKY, shared } from './glsl.ts';

/** A ring buffer of instances whose motion is computed on the GPU: the CPU only writes when something spawns. */
class InstanceRing {
  readonly geometry = new THREE.InstancedBufferGeometry();
  private readonly attributes: THREE.InstancedBufferAttribute[] = [];
  private readonly capacity: number;
  private head = 0;
  private dirtyFrom = 0;
  private dirty = 0;
  constructor(capacity: number, base: THREE.BufferGeometry, layout: Record<string, number>) {
    this.capacity = capacity;
    this.geometry.index = base.index;
    this.geometry.setAttribute('position', base.getAttribute('position'));
    for (const [name, size] of Object.entries(layout)) {
      const a = new THREE.InstancedBufferAttribute(new Float32Array(capacity * size).fill(name === 'aTime' ? -1e6 : 0), size);
      a.setUsage(THREE.DynamicDrawUsage);
      this.geometry.setAttribute(name, a);
      this.attributes.push(a);
    }
    this.geometry.instanceCount = capacity;
  }
  push(...values: number[][]): void {
    this.attributes.forEach((a, i) => (a.array as Float32Array).set(values[i], this.head * a.itemSize));
    this.head = (this.head + 1) % this.capacity;
    this.dirty++;
  }
  flush(): void {
    if (this.dirty === 0) return;
    for (const a of this.attributes) {
      a.clearUpdateRanges();
      const n = Math.min(this.dirty, this.capacity), first = Math.min(n, this.capacity - this.dirtyFrom);
      a.addUpdateRange(this.dirtyFrom * a.itemSize, first * a.itemSize);
      if (n > first) a.addUpdateRange(0, (n - first) * a.itemSize);
      a.needsUpdate = true;
    }
    this.dirtyFrom = this.head;
    this.dirty = 0;
  }
  clear(): void {
    const time = this.geometry.getAttribute('aTime') as THREE.InstancedBufferAttribute;
    (time.array as Float32Array).fill(-1e6);
    time.clearUpdateRanges();
    time.needsUpdate = true;
  }
}
const quad = () => new THREE.PlaneGeometry(2, 2);
const blend = {
  // Premultiplied output lets one draw call hold both smoke (alpha) and fire (additive).
  transparent: true, depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
  blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
} as const;
const mesh = (g: THREE.BufferGeometry, m: THREE.Material, order: number) => {
  const o = new THREE.Mesh(g, m);
  o.frustumCulled = false;
  o.renderOrder = order;
  return o;
};

export interface Puff {
  position: Vec3; velocity?: Vec3; life: number; size: [from: number, to: number];
  /** Grey level of the smoke, 0 black .. 1 white. */
  shade: number; opacity: number;
  /** Fire brightness at birth. */
  heat?: number;
  /** How quickly it slows down, per second. */
  drag?: number; rise?: number;
}

export class Particles {
  readonly group = new THREE.Group();
  private readonly puffs = new InstanceRing(24000, quad(), { aTime: 2, aPosition: 3, aVelocity: 3, aShape: 4, aLook: 4 });
  private readonly tracers = new InstanceRing(14000, quad(), { aTime: 2, aPosition: 3, aVelocity: 3, aColor: 3 });
  private readonly ribbons = new InstanceRing(16000, quad(), { aTime: 3, aFrom: 3, aTo: 3, aLook: 3 });

  constructor() {
    this.group.add(mesh(this.ribbons.geometry, new THREE.ShaderMaterial({
      ...blend, glslVersion: THREE.GLSL3, side: THREE.DoubleSide, uniforms: shared,
      vertexShader: /* glsl */ `
        in vec3 aTime, aFrom, aTo, aLook; out float vAcross; out float vAlpha; uniform float uTime;
        void main() {
          bool end = position.y > 0.0;
          float age = uTime - (end ? aTime.y : aTime.x), life = aTime.z;
          vec3 p = end ? aTo : aFrom, dir = normalize(aTo - aFrom + 1e-5), eye = cameraPosition - p;
          vec3 side = normalize(cross(dir, eye));
          vAcross = position.x;
          vAlpha = aLook.y * clamp(1.0 - age / life, 0.0, 1.0) * smoothstep(0.0, 0.04, age);
          float width = aLook.x + aLook.z * sqrt(max(age, 0.0));
          width = max(width, length(eye) * 0.0007);
          gl_Position = age > life || age < -1.0 ? vec4(2.0, 2.0, 2.0, 1.0) : projectionMatrix * viewMatrix * vec4(p + side * position.x * width, 1.0);
        }`,
      fragmentShader: /* glsl */ `in float vAcross; in float vAlpha; out vec4 color;
        void main() { float a = vAlpha * pow(max(1.0 - vAcross * vAcross, 0.0), 1.5); color = vec4(vec3(1.15, 1.18, 1.22) * a, a); }`,
    }), 5));

    this.group.add(mesh(this.puffs.geometry, new THREE.ShaderMaterial({
      ...blend, glslVersion: THREE.GLSL3, uniforms: shared,
      vertexShader: /* glsl */ `
        in vec2 aTime; in vec3 aPosition, aVelocity; in vec4 aShape, aLook; uniform float uTime; uniform vec3 uWind;
        out vec2 vAt; out float vAge; out vec4 vLook; out float vSeed; out vec3 vRight, vUp, vBack;
        void main() {
          float age = uTime - aTime.x; vAge = age / aTime.y; vLook = aLook; vSeed = fract(aTime.x * 7.31 + aPosition.x * 0.137 + aPosition.z * 0.291) * 40.0;
          if (age < 0.0 || vAge >= 1.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
          float drag = max(aShape.z, 0.01);
          vec3 p = aPosition + aVelocity * (1.0 - exp(-drag * age)) / drag
            // Smoke is dragged along until it moves with the wind.
            + uWind * (age - (1.0 - exp(-drag * age)) / drag) + vec3(0.0, aShape.w, 0.0) * age;
          float size = mix(aShape.x, aShape.y, 1.0 - exp(-vAge * 3.5));
          float spin = vSeed + age * (fract(vSeed) - 0.5) * 0.7; vec2 q = mat2(cos(spin), sin(spin), -sin(spin), cos(spin)) * position.xy;
          vRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]); vUp = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]); vBack = vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]);
          vAt = q; p += (vRight * q.x + vUp * q.y) * size;
          gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        in vec2 vAt; in float vAge; in vec4 vLook; in float vSeed; in vec3 vRight, vUp, vBack; out vec4 color;
        ${SKY}
        void main() {
          float r2 = dot(vAt, vAt);
          if (r2 > 1.0) discard;
          vec3 q = vec3(vAt, sqrt(1.0 - r2));
          vec4 n = texture(uNoise, q * 0.21 + vSeed * 0.173 + vec3(0.0, vAge * 0.08, 0.0));
          vec4 f = texture(uNoise, q * 0.6 + vSeed * 0.31);
          float lump = n.g * 0.65 + f.g * 0.35;
          float d = smoothstep(0.0, 0.42, (1.0 - r2) * 1.25 + lump * 1.35 - 1.12 - vAge * 0.35);
          float a = d * vLook.y * (1.0 - smoothstep(0.35, 1.0, vAge)) * smoothstep(0.0, 0.03, vAge + 0.015);
          // Light it like a lumpy sphere: noise tilts the normal and darkens the creases.
          vec3 normal = normalize(q + (vec3(n.g, f.g, n.b) - 0.5) * 1.7);
          normal = vRight * normal.x + vUp * normal.y + vBack * normal.z;
          float wrap = clamp(dot(normal, uSun) * 0.6 + 0.4, 0.0, 1.0);
          float crease = mix(0.35, 1.0, smoothstep(0.35, 0.75, lump));
          vec3 smoke = vLook.x * (SUN_RADIANCE * 0.30 * wrap * crease + vec3(0.20, 0.27, 0.36) * (0.6 + 0.4 * normal.y));
          float heat = vLook.z * exp(-vAge * vLook.w) * smoothstep(0.45, 1.05, lump + (1.0 - r2) * 0.40);
          vec3 fire = mix(vec3(1.0, 0.13, 0.02), vec3(1.0, 0.55, 0.17), clamp(heat * 0.10, 0.0, 1.0)) * heat;
          color = vec4((smoke + fire) * a, a);
        }`,
    }), 10));

    this.group.add(mesh(this.tracers.geometry, new THREE.ShaderMaterial({
      ...blend, glslVersion: THREE.GLSL3, side: THREE.DoubleSide, uniforms: shared,
      vertexShader: /* glsl */ `
        in vec2 aTime; in vec3 aPosition, aVelocity, aColor; uniform float uTime; out vec2 vAt; out vec3 vColor;
        vec3 at(float t) { float s = length(aVelocity); vec3 p = aPosition + aVelocity * log(1.0 + 0.0008 * s * t) / (0.0008 * s); p.y -= 4.905 * t * t; return p; }
        void main() {
          float age = uTime - aTime.x;
          if (age < 0.0 || age > aTime.y) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
          vec3 head = at(age), tail = at(max(age - 0.022, 0.0)), p = position.y > 0.0 ? head : tail, eye = cameraPosition - p;
          vec3 side = normalize(cross(head - tail + 1e-4, eye));
          float width = max(0.07, length(eye) * 0.0009);
          vAt = position.xy; vColor = aColor * (1.0 - age / aTime.y * 0.6);
          gl_Position = projectionMatrix * viewMatrix * vec4(p + side * position.x * width, 1.0);
        }`,
      fragmentShader: /* glsl */ `in vec2 vAt; in vec3 vColor; out vec4 color;
        void main() { float core = max(1.0 - vAt.x * vAt.x, 0.0); color = vec4(vColor * core * smoothstep(-1.0, 0.8, vAt.y), 0.0); }`,
    }), 12));
  }

  puff(time: number, p: Puff): void {
    const v = p.velocity ?? { x: 0, y: 0, z: 0 };
    this.puffs.push([time, p.life], [p.position.x, p.position.y, p.position.z], [v.x, v.y, v.z],
      [p.size[0], p.size[1], p.drag ?? 1.5, p.rise ?? 0], [p.shade, p.opacity, p.heat ?? 0, Math.max(9, p.life * 3)]);
  }
  tracer(time: number, origin: Vec3, v: Vec3, color: [number, number, number], life: number): void {
    this.tracers.push([time, life], [origin.x, origin.y, origin.z], [v.x, v.y, v.z], color);
  }
  ribbon(t0: number, t1: number, from: Vec3, to: Vec3, life: number, width: number, opacity: number, growth: number): void {
    this.ribbons.push([t0, t1, life], [from.x, from.y, from.z], [to.x, to.y, to.z], [width, opacity, growth]);
  }
  flush(): void { this.puffs.flush(); this.tracers.flush(); this.ribbons.flush(); }
  clear(): void { this.puffs.clear(); this.tracers.clear(); this.ribbons.clear(); }
}
