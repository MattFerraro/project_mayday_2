import * as THREE from 'three';
import type { Team } from '../sim/controller.ts';
import { type Quat, type Vec3, add, addScaled, distance, length, rotate, scale, v3 } from '../sim/math.ts';
import { fromShip, hookTip, toShip } from '../sim/deck.ts';
import type { ShipType } from '../sim/ships.ts';
import type { AircraftType } from '../sim/specs.ts';
import { type Aircraft, type SimEvent, TICK, type World } from '../sim/world.ts';
import { type AircraftModel, buildModels } from './aircraftModels.ts';
import { shared, showWeather } from './glsl.ts';
import { MAX_WAKES, wakes } from './environment.ts';
import { Particles } from './particles.ts';
import { buildShips } from './shipModels.ts';

export const TEAM_COLORS: Record<Team, string> = { red: '#ff6a4d', blue: '#58b4ff' };
const PAINT_COLORS: Record<Team, { top: number; accent: number }> = {
  blue: { top: 0x3d6078, accent: 0x2f7fd0 },
  red: { top: 0x55683f, accent: 0xc9281c },
};
const TRACERS: Record<Team, [number, number, number]> = { red: [9, 3.6, 1.0], blue: [8, 5.4, 1.6] };

/** Shared painted-metal material: team camouflage, accents, roundels and panel lines are applied in the shader. */
function paintedMaterial(detail: boolean): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0 });
  m.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        attribute vec3 aSurface; attribute vec3 aTop; attribute vec3 aAccent;
        varying vec3 vSurface, vTop, vAccent, vLocal, vLocalNormal; varying float vWorldY;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vSurface = aSurface; vTop = aTop; vAccent = aAccent; vLocal = position; vLocalNormal = normal;
        vWorldY = (modelMatrix * instanceMatrix * vec4(position, 1.0)).y;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vSurface, vTop, vAccent, vLocal, vLocalNormal; varying float vWorldY;
        float hash1(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float soft(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(hash1(i), hash1(i + vec2(1, 0)), f.x), mix(hash1(i + vec2(0, 1)), hash1(i + vec2(1, 1)), f.x), f.y); }
        float seam(float v, float every, float width) { float d = abs(fract(v / every - 0.5) - 0.5) * every; float w = max(fwidth(v), 1e-4);
          return (1.0 - smoothstep(width, width + w, d)) * clamp(width * 2.5 / w, 0.0, 1.0); }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        if (vWorldY < 0.0) discard;
        float worn = 0.0;
        ${detail ? `if (vSurface.z > 0.5) {
          vec3 p = vLocal, n = normalize(vLocalNormal);
          float mottled = soft(p.xz * 1.7 + 3.0) * 0.6 + soft(p.xz * 6.0) * 0.4;
          vec3 under = vec3(0.42, 0.46, 0.48);
          vec3 paint = mix(under, vTop * (0.82 + 0.36 * mottled), smoothstep(-0.32, -0.18, n.y + (mottled - 0.5) * 0.12));
          bool onWing = abs(p.x) > 1.0 && abs(n.y) > 0.5 && p.z < 2.5;
          if (vSurface.z > 1.5) paint = vAccent;
          if (vSurface.z < 1.5 && p.z > 3.05 && p.z < 3.45 && abs(p.x) < 0.8) paint = vAccent;  // tail band
          if (onWing) {
            float r = length(vec2(abs(p.x) - 4.1, p.z + 0.25));
            float aa = fwidth(r);
            paint = mix(paint, vec3(0.78), 1.0 - smoothstep(0.62, 0.62 + aa, r));
            paint = mix(paint, vAccent, 1.0 - smoothstep(0.47, 0.47 + aa, r));
            float lines = max(seam(p.x, 0.92, 0.006), max(seam(p.z + 0.13, 0.62, 0.006), 0.0));
            float hinge = 1.0 - smoothstep(0.008, 0.008 + fwidth(p.z), abs(p.z - 0.42 + abs(p.x) * 0.03));
            paint *= 1.0 - 0.45 * max(lines, hinge);
          } else paint *= 1.0 - 0.42 * max(seam(p.z, 0.83, 0.006), seam(atan(p.y, p.x) * 0.6, 0.47, 0.005) * step(abs(p.x), 0.9));
          worn = smoothstep(0.62, 0.9, soft(p.xz * 9.0 + p.y * 7.0) * 0.55 + soft(p.zx * 31.0) * 0.45) * 0.35;
          paint = mix(paint, vec3(0.45), worn * 0.35);
          paint *= mix(1.0, 0.55, smoothstep(0.5, 0.0, abs(p.x) - 0.35) * smoothstep(-1.9, -1.2, p.z) * smoothstep(1.8, -0.8, p.z) * step(n.y, 0.1) * 0.7); // exhaust stain
          diffuseColor.rgb = paint;
        }` : `if (vSurface.z > 0.5) diffuseColor.rgb = vAccent;
        diffuseColor.rgb *= 0.86 + 0.2 * soft(vLocal.xz * 0.7) + 0.12 * soft(vec2(vLocal.z * 2.0, vLocal.y * 0.4));
        if (abs(vLocalNormal.x) > 0.5 && vLocal.y < 11.0) diffuseColor.rgb *= 1.0 - 0.18 * seam(vLocal.y, 2.4, 0.03) - 0.12 * seam(vLocal.z, 9.0, 0.03);
        if (vLocalNormal.y > 0.9 && vLocal.y > 17.0 && vLocal.y < 17.2) {
          // Flight deck: planks laid across the ship, with steel strips, tyre marks and years of oil.
          float plank = floor(vLocal.z / 0.16), tone = hash1(vec2(plank, floor(vLocal.x / 3.6 + hash1(vec2(plank, 3.0)))));
          float far = clamp(fwidth(vLocal.z) * 5.0, 0.0, 1.0);
          diffuseColor.rgb *= mix(0.78 + 0.42 * tone, 0.99, far) * (1.0 - 0.35 * seam(vLocal.z, 0.16, 0.008) * (1.0 - far));
          diffuseColor.rgb *= 1.0 - 0.35 * seam(vLocal.z, 1.22, 0.03);
          float worn = soft(vec2(vLocal.x * 0.9, vLocal.z * 0.035)) * smoothstep(9.0, 2.0, abs(vLocal.x + 2.0)) * smoothstep(-40.0, 60.0, vLocal.z);
          diffuseColor.rgb *= 1.0 - 0.45 * worn;
          diffuseColor.rgb *= 1.0 - 0.3 * smoothstep(0.62, 0.8, soft(vLocal.xz * 0.35));
        }
        if (abs(vLocalNormal.x) > 0.9 && vLocal.x > 10.0 && vLocal.y > 18.0 && vLocal.y < 28.0 && vLocal.z < 24.0 && vLocal.z > -22.0) {
          vec2 cell = vec2(fract(vLocal.z / 2.1) - 0.5, fract((vLocal.y - 18.0) / 2.6) - 0.6) * vec2(2.1, 2.6);
          float open = step(0.45, hash1(floor(vec2(vLocal.z / 2.1, (vLocal.y - 18.0) / 2.6))));
          diffuseColor.rgb *= 1.0 - 0.8 * open * (1.0 - smoothstep(0.18, 0.21, length(cell)));
        }
        if (vWorldY < 1.1) diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.10, 0.025, 0.02), 0.8);`}`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = clamp(vSurface.x - worn * 0.3, 0.05, 1.0);')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = clamp(vSurface.y + worn, 0.0, 1.0);');
  };
  m.customProgramCacheKey = () => `painted-${detail}`;
  return m;
}

class Fleet {
  readonly meshes: THREE.InstancedMesh[] = [];
  private readonly top: THREE.InstancedBufferAttribute;
  private readonly accent: THREE.InstancedBufferAttribute;
  count = 0;
  constructor(geometries: THREE.BufferGeometry[], materials: THREE.Material[], capacity: number) {
    this.top = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3), 3);
    this.accent = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3), 3);
    geometries.forEach((g, i) => {
      const geometry = g.clone();
      geometry.setAttribute('aTop', this.top);
      geometry.setAttribute('aAccent', this.accent);
      const mesh = new THREE.InstancedMesh(geometry, materials[i], capacity);
      mesh.frustumCulled = false;
      this.meshes.push(mesh);
    });
  }
  begin(): void { this.count = 0; }
  put(team: Team, matrices: THREE.Matrix4[]): void {
    matrices.forEach((m, i) => this.meshes[i].setMatrixAt(this.count, m));
    const c = new THREE.Color();
    c.set(PAINT_COLORS[team].top).toArray(this.top.array, this.count * 3);
    c.set(PAINT_COLORS[team].accent).toArray(this.accent.array, this.count * 3);
    this.count++;
  }
  end(): void {
    for (const m of this.meshes) { m.count = this.count; m.visible = this.count > 0; m.instanceMatrix.needsUpdate = true; }
    this.top.needsUpdate = this.accent.needsUpdate = true;
  }
}

/** Interpolated position and attitude of one aircraft, ready to draw. */
export interface Pose { position: THREE.Vector3; rotation: THREE.Quaternion }
interface Track { pose: Pose; previous: Vec3; previousRotation: Quat; smokeAt: number; trail: { at: number; left: Vec3; right: Vec3 } | null; spin: number }

export class BattleView {
  readonly group = new THREE.Group();
  readonly particles = new Particles();
  readonly shadowLight = new THREE.DirectionalLight(0xffeed2, 4.6);
  private readonly models: Record<AircraftType, AircraftModel> = buildModels();
  private readonly fleets: Record<AircraftType, Fleet>;
  private readonly ships: Record<ShipType, Fleet>;
  private readonly bombs: THREE.InstancedMesh;
  private tracks: Track[] = [];
  private world: World | null = null;
  private readonly cables: THREE.InstancedMesh;
  private shotCount = 0;
  /** Set when the player looks out of the cockpit, so their own aircraft is not drawn. */
  hiddenAircraft = -1;

  constructor() {
    const painted = paintedMaterial(true), hullPaint = paintedMaterial(false);
    const glass = new THREE.MeshPhysicalMaterial({ color: 0x8fa6b5, roughness: 0.03, metalness: 0, transparent: true, opacity: 0.22, envMapIntensity: 2.2, depthWrite: false });
    const disc = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
      vertexShader: 'varying vec2 vAt; void main() { vAt = position.xy; gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0); }',
      fragmentShader: `varying vec2 vAt; void main() { float r = length(vAt); float a = 0.09 + 0.05 * pow(0.5 + 0.5 * sin(atan(vAt.y, vAt.x) * 3.0), 3.0);
        vec3 c = mix(vec3(0.05), vec3(0.75, 0.55, 0.10), smoothstep(1.36, 1.40, r) * 0.45); gl_FragColor = vec4(c, a * smoothstep(0.1, 0.4, r)); }`,
    });
    const make = (type: AircraftType) => {
      const m = this.models[type];
      return new Fleet([m.airframe, m.propeller, m.glass, m.propDisc, m.gear, m.hook], [painted, painted, glass, disc, painted, painted], 300);
    };
    this.fleets = { wildcat: make('wildcat'), zero: make('zero'), dauntless: make('dauntless'), devastator: make('devastator') };
    const hulls = buildShips();
    this.ships = { carrier: new Fleet([hulls.carrier], [hullPaint], 8), destroyer: new Fleet([hulls.destroyer], [hullPaint], 32), cruiser: new Fleet([hulls.cruiser], [hullPaint], 16), oiler: new Fleet([hulls.oiler], [hullPaint], 8) };
    for (const f of Object.values(this.fleets)) {
      f.meshes[0].castShadow = f.meshes[0].receiveShadow = true;
      f.meshes[1].castShadow = f.meshes[4].castShadow = f.meshes[4].receiveShadow = true;
      f.meshes[2].renderOrder = 2;
      f.meshes[3].renderOrder = 3;
      this.group.add(...f.meshes);
    }
    for (const f of Object.values(this.ships)) { f.meshes[0].castShadow = f.meshes[0].receiveShadow = true; this.group.add(...f.meshes); }
    this.bombs = new THREE.InstancedMesh(new THREE.CapsuleGeometry(0.22, 1.1, 6, 14).rotateX(Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x4c5236, roughness: 0.7 }), 200);
    this.bombs.frustumCulled = false;
    this.cables = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.035, 0.035, 1, 6), new THREE.MeshStandardMaterial({ color: 0x9a9da0, roughness: 0.35, metalness: 0.8 }), 200);
    this.cables.frustumCulled = false;
    this.group.add(this.cables, this.bombs, this.particles.group, this.shadowLight, this.shadowLight.target);
    this.shadowLight.castShadow = true;
    this.shadowLight.shadow.mapSize.set(4096, 4096);
    this.shadowLight.shadow.bias = -0.0004;
    this.shadowLight.shadow.normalBias = 0.03;
  }

  reset(world: World): void {
    this.world = world;
    shared.uWind.value.set(world.wind.x || 2, 0, world.wind.z || (world.wind.x ? 0 : 1));
    showWeather(world.weather);
    this.particles.clear();
    this.tracks = world.aircraft.map((a) => ({
      pose: { position: new THREE.Vector3(a.position.x, a.position.y, a.position.z), rotation: new THREE.Quaternion(a.rotation.x, a.rotation.y, a.rotation.z, a.rotation.w) },
      previous: { ...a.position }, previousRotation: { ...a.rotation }, smokeAt: 0, trail: null, spin: a.id,
    }));
  }
  pose(id: number): Pose { return this.tracks[id].pose; }

  /** Call before each simulation tick, so drawing can interpolate between ticks. */
  beforeTick(world: World): void {
    for (const a of world.aircraft) {
      const t = this.tracks[a.id];
      t.previous = { ...a.position };
      t.previousRotation = { ...a.rotation };
    }
  }

  /** Call after each simulation tick to turn events into effects. */
  afterTick(world: World): void {
    for (const e of world.events) this.effect(world, e);
    if (world.tick % 5 === 0) for (const a of world.aircraft) if (a.status !== 'gone' && a.status !== 'hangar') this.trails(world, a);
    if (world.tick % 24 === 0) this.shipSmoke(world);
    // A line of bubbles is all there is to see of a torpedo.
    if (world.tick % 10 === 0) for (const t of world.torpedoes)
      this.particles.puff(world.time, { position: v3(t.position.x + Math.random() - 0.5, 0.25, t.position.z + Math.random() - 0.5), life: 45, size: [0.9, 3.4], shade: 0.95, opacity: 0.5, drag: 20 });
  }

  private burst(time: number, at: Vec3, velocity: Vec3, count: number, spread: number, make: (i: number) => Omit<Parameters<Particles['puff']>[1], 'position' | 'velocity'>): void {
    for (let i = 0; i < count; i++) {
      const d = v3(Math.random() * 2 - 1, Math.random() * 2 - 1, Math.random() * 2 - 1);
      this.particles.puff(time, { position: addScaled(at, d, spread * 0.12), velocity: addScaled(velocity, d, spread), ...make(i) });
    }
  }

  private effect(world: World, e: SimEvent): void {
    const p = this.particles, t = e.time, r = Math.random;
    switch (e.kind) {
      case 'shot':
        if (this.shotCount++ % 2 === 0) p.tracer(t, e.origin, e.velocity, TRACERS[e.team], e.owner >= 10000 ? 2.1 : 1.5);
        if (e.owner < 10000 && this.shotCount % 3 === 0)
          p.puff(t, { position: e.origin, velocity: addScaled(world.aircraft[e.owner].velocity, e.velocity, 0.006), life: 0.07, size: [0.18, 0.5], shade: 0.5, opacity: 0.5, heat: 14, drag: 0.1 });
        break;
      case 'hit':
        this.burst(t, e.position, scale(e.velocity, 0.85), 2, 9, () => ({ life: 0.12, size: [0.2, 0.7], shade: 0.6, opacity: 0.8, heat: 22, drag: 3 }));
        p.puff(t, { position: e.position, velocity: scale(e.velocity, 0.6), life: 0.8, size: [0.4, 2], shade: 0.35, opacity: 0.5, drag: 2 });
        break;
      case 'ricochet':
        p.puff(t, { position: e.position, life: 0.15, size: [0.3, 1], shade: 0.6, opacity: 0.7, heat: 18 });
        break;
      case 'explosion':
        this.burst(t, e.position, scale(e.velocity, 0.5), 9, 24, () => ({ life: 1.0 + r(), size: [2.5, 8 + r() * 5], shade: 0.10, opacity: 1, heat: 16 + r() * 10, drag: 2.4 }));
        this.burst(t, e.position, scale(e.velocity, 0.4), 10, 15, () => ({ life: 6 + r() * 6, size: [3, 11 + r() * 8], shade: 0.05 + r() * 0.05, opacity: 0.95, heat: 2.5, drag: 1.8, rise: 1.2 }));
        for (let i = 0; i < 6; i++) this.debris(t, e.position, addScaled(scale(e.velocity, 0.75), v3(r() - 0.5, r() - 0.3, r() - 0.5), 70));
        break;
      case 'flak':
        this.burst(t, e.position, v3(), 2, 14, () => ({ life: 0.25, size: [1.5, 5], shade: 0.2, opacity: 1, heat: 26, drag: 4 }));
        this.burst(t, e.position, v3(), 4, 9, () => ({ life: 7 + r() * 5, size: [2, 7 + r() * 4], shade: 0.05 + r() * 0.04, opacity: 0.92, heat: 2, drag: 2.5, rise: 0.4 }));
        break;
      case 'muzzle':
        p.puff(t, { position: addScaled(e.position, e.direction, 6), velocity: scale(e.direction, 14), life: 0.14, size: [1.5, 4], shade: 0.4, opacity: 0.9, heat: 24, drag: 3 });
        p.puff(t, { position: addScaled(e.position, e.direction, 7), velocity: scale(e.direction, 22), life: 2.6, size: [1.5, 6], shade: 0.42, opacity: 0.5, drag: 2.5, rise: 0.6 });
        break;
      case 'touchdown': {
        const wheels = world.aircraft[e.id].spec.wheels.main;
        for (const side of [-1, 1]) for (let i = 0; i < 4; i++)
          p.puff(t, { position: add(e.position, rotate(world.aircraft[e.id].rotation, v3(side * wheels.x, wheels.y + 0.15, wheels.z))), velocity: scale(world.aircraft[e.id].velocity, 0.75), life: 0.7 + r() * 0.5, size: [0.2, 1.1 + r()], shade: 0.6, opacity: 0.4, drag: 3, rise: 0.4 });
        break;
      }
      case 'trap':
        this.burst(t, addScaled(world.aircraft[e.id].position, rotate(world.aircraft[e.id].rotation, hookTip(world.aircraft[e.id].spec)), 1), scale(world.aircraft[e.id].velocity, 0.9), 8, 5, () => ({ life: 0.25, size: [0.05, 0.14], shade: 0.6, opacity: 0.8, heat: 26, drag: 2 }));
        break;
      case 'splash':
        this.column(t, e.position, 1);
        break;
      case 'impact':
        if (e.target === null || e.torpedo) this.column(t, e.position, e.torpedo ? 2.6 : 1.7);
        if (e.target !== null) {
          this.burst(t, e.position, v3(0, 22, 0), 12, 34, () => ({ life: 1.3 + r(), size: [4, 15 + r() * 8], shade: 0.1, opacity: 1, heat: 22 + r() * 10, drag: 2.2 }));
          this.burst(t, e.position, v3(0, 16, 0), 16, 20, () => ({ life: 12 + r() * 10, size: [6, 26 + r() * 16], shade: 0.04 + r() * 0.04, opacity: 0.95, heat: 3, drag: 1.1, rise: 5 }));
          for (let i = 0; i < 8; i++) this.debris(t, e.position, v3((r() - 0.5) * 80, 30 + r() * 60, (r() - 0.5) * 80));
        }
        break;
      default:
    }
  }

  /** A burning fragment: a chain of puffs along a ballistic path. */
  private debris(time: number, from: Vec3, velocity: Vec3): void {
    let p = from, v = velocity;
    for (let i = 0; i < 26 && p.y > 0; i++) {
      this.particles.puff(time + i * 0.07, { position: p, velocity: scale(v, 0.1), life: 1.6 + Math.random(), size: [0.5, 1.8], shade: 0.16, opacity: 0.55 * (1 - i / 28), heat: 9 * (1 - i / 26), drag: 2 });
      p = addScaled(p, v, 0.07);
      v = addScaled(scale(v, 0.965), v3(0, -9.8, 0), 0.07);
    }
  }
  private column(time: number, at: Vec3, size: number): void {
    const r = Math.random;
    for (let i = 0; i < 14; i++)
      this.particles.puff(time, {
        position: v3(at.x + (r() - 0.5) * 4 * size, 0.5, at.z + (r() - 0.5) * 4 * size), velocity: v3((r() - 0.5) * 9 * size, (12 + r() * 34) * size, (r() - 0.5) * 9 * size),
        life: 2.2 + r() * 1.8, size: [1.5 * size, (4 + r() * 4) * size], shade: 0.95, opacity: 0.75, drag: 1.7, rise: -4 * size,
      });
    for (let i = 0; i < 6; i++)
      this.particles.puff(time, { position: v3(at.x, 1, at.z), velocity: v3((r() - 0.5) * 34 * size, 2, (r() - 0.5) * 34 * size), life: 4, size: [2 * size, 9 * size], shade: 0.9, opacity: 0.4, drag: 2.2 });
  }

  private trails(world: World, a: Aircraft): void {
    const track = this.tracks[a.id], time = world.time, r = Math.random;
    // Damage smoke, thicker as things get worse.
    const h = a.health, worst = Math.min(h.engine, h.fuel, h.tail, h.leftWing, h.rightWing);
    const back = rotate(a.rotation, v3(0, 0, 1));
    if (a.status === 'falling' || a.burning) {
      for (let i = 0; i < 2; i++) {
        const at = addScaled(add(a.position, scale(back, 1 + r() * 2)), a.velocity, (-i * TICK * 5) / 2);
        this.particles.puff(time, { position: at, velocity: scale(a.velocity, 0.22), life: 0.35, size: [0.7, 1.9], shade: 0.15, opacity: 0.85, heat: 17, drag: 2.5 });
        this.particles.puff(time, { position: at, velocity: scale(a.velocity, 0.12), life: 5 + r() * 4, size: [0.9, 5.5 + r() * 2], shade: 0.05 + r() * 0.04, opacity: 0.8, drag: 2.5, heat: 0.5, rise: 0.8 });
      }
    } else if (worst < 0.75 && time >= track.smokeAt) {
      track.smokeAt = time + 0.05 + worst * 0.1;
      this.particles.puff(time, { position: addScaled(a.position, back, 2), velocity: scale(a.velocity, 0.1), life: 2.5 + (1 - worst) * 3, size: [0.4, 2 + (1 - worst) * 3], shade: 0.15 + worst * 0.6, opacity: 0.25 + (1 - worst) * 0.45, drag: 3 });
    }
    // Wingtip vapour when pulling hard.
    const tips = a.spec.wingSpan / 2 - 0.1;
    const left = add(a.position, rotate(a.rotation, v3(-tips, 0.35, 0.3))), right = add(a.position, rotate(a.rotation, v3(tips, 0.35, 0.3)));
    const strength = Math.min(1, Math.max(0, (a.g - 3.2) / 3)) * (a.status === 'alive' ? 1 : 0);
    if (strength > 0 && track.trail)
      for (const [from, to] of [[track.trail.left, left], [track.trail.right, right]] as const)
        this.particles.ribbon(track.trail.at, time, from, to, 1.1 + strength * 2.4, 0.05, strength * 0.42, 0.1);
    track.trail = strength > 0 ? { at: time, left, right } : null;
  }

  private shipSmoke(world: World): void {
    for (const s of world.ships) {
      // Carriers let a wisp of steam trail back from the bow, so that pilots can see when the wind is down the deck.
      if (s.spec.flightDeck && s.health > 0 && s.spec.flightDeck.halfLength)
        for (let i = 0; i < 5; i++)
          this.particles.puff(world.time - i * 0.04, { position: fromShip(s, v3(-1.5, s.spec.flightDeck.height + 0.15, -115)), velocity: { ...s.velocity }, life: 3, size: [0.1, 0.9], shade: 0.95, opacity: 0.22, drag: 5, rise: 0.1 });
      const sunkFor = world.time - s.sunkAt;
      if ((s.health > 0 && world.time > s.burningUntil) || sunkFor > 70) continue;
      const damage = 1 - s.health, big = s.type === 'carrier' || s.type === 'oiler' ? 1 : 0.55;
      for (let i = 0; i < 1 + Math.round(damage * 3); i++) {
        const place = ((s.id * 37 + i * 61) % 100) / 100 - 0.5;
        const at = add(s.position, rotate(s.rotation, v3(0, s.spec.deck * 0.9, place * s.spec.length * 0.6)));
        this.particles.puff(world.time, {
          position: at, velocity: v3(2 + Math.random() * 3, 9 + Math.random() * 5, Math.random() * 3), life: 16 + Math.random() * 10,
          size: [3 * big, 30 * big * (0.6 + damage)], shade: 0.035 + Math.random() * 0.04, opacity: 0.85, heat: 3 * damage, drag: 0.12, rise: 2,
        });
      }
    }
  }

  /** How far the hook hangs down: its full swing in the air, less when the deck pushes it up. */
  private hookAngle(a: Aircraft): number {
    const pivot = this.models[a.type].hookPivot, tip = hookTip(a.spec), full = Math.atan2(pivot.y - tip.y, tip.z - pivot.z);
    if (a.deck < 0) return full;
    const ship = this.world!.ships[a.deck], height = toShip(ship, add(a.position, rotate(a.rotation, pivot))).y - ship.spec.flightDeck!.height;
    const back = rotate(a.rotation, v3(0, 0, 1)), reach = Math.hypot(pivot.y - tip.y, tip.z - pivot.z);
    return Math.max(0, Math.min(full, Math.asin(Math.max(-1, Math.min(1, height / reach))) + Math.asin(back.y)));
  }

  /** Work out where everyone is between two ticks. Call before placing the camera. */
  interpolate(world: World, blendFactor: number): void {
    const q = new THREE.Quaternion();
    for (const a of world.aircraft) {
      const t = this.tracks[a.id];
      const p = add(scale(t.previous, 1 - blendFactor), scale(a.position, blendFactor));
      t.pose.position.set(p.x, p.y, p.z);
      t.pose.rotation.set(t.previousRotation.x, t.previousRotation.y, t.previousRotation.z, t.previousRotation.w).slerp(q.set(a.rotation.x, a.rotation.y, a.rotation.z, a.rotation.w), blendFactor);
    }
  }

  /** Update everything drawn. `blendFactor` is how far we are between the previous tick and the current one. */
  update(world: World, blendFactor: number, dt: number, focus: THREE.Vector3): void {
    const one = new THREE.Vector3(1, 1, 1), q = new THREE.Quaternion();
    for (const f of [...Object.values(this.fleets), ...Object.values(this.ships)]) f.begin();
    for (const a of world.aircraft) {
      const t = this.tracks[a.id];
      if (a.status === 'gone' || a.status === 'hangar' || a.id === this.hiddenAircraft) continue;
      const turning = a.status === 'alive' && a.health.engine > 0;
      t.spin += dt * (turning ? 7 + a.surfaces.throttle * 18 : a.parked || a.deck >= 0 ? 0 : 2.5);
      const airframe = new THREE.Matrix4().compose(t.pose.position, t.pose.rotation, one);
      const hub = new THREE.Matrix4().makeTranslation(0, 0, this.models[a.type].hub);
      const spun = airframe.clone().multiply(hub).multiply(new THREE.Matrix4().makeRotationZ(-t.spin));
      const blur = turning ? spun : new THREE.Matrix4().makeScale(0, 0, 0);
      const model = this.models[a.type];
      // The gear folds upwards into the airframe; the hook swings down about its pivot.
      const gear = a.gear < 0.03 ? new THREE.Matrix4().makeScale(0, 0, 0)
        : airframe.clone().multiply(new THREE.Matrix4().makeTranslation(0, (1 - a.gear) * 1.3, 0)).multiply(new THREE.Matrix4().makeScale(1, 0.35 + 0.65 * a.gear, 1));
      const hook = airframe.clone().multiply(new THREE.Matrix4().makeTranslation(model.hookPivot))
        .multiply(new THREE.Matrix4().makeRotationX(-0.03 + a.hook * this.hookAngle(a)));
      this.fleets[a.type].put(a.team, [airframe, spun, airframe, blur, gear, hook]);
    }
    let w = 0;
    for (const s of world.ships) {
      const sink = Math.min(Math.max(0, world.time - s.sunkAt) / 70, 1);
      const from = s.before.position, m = new THREE.Matrix4().compose(
        new THREE.Vector3(from.x, from.y, from.z).lerp(new THREE.Vector3(s.position.x, s.position.y, s.position.z), blendFactor),
        new THREE.Quaternion(s.rotation.x, s.rotation.y, s.rotation.z, s.rotation.w), one);
      if (sink < 1) this.ships[s.type].put(s.team, [m]);
      if (w < MAX_WAKES) {
        const v = length(s.velocity), f = rotate(s.rotation, v3(0, 0, -1));
        wakes.uShips.value[w].set(s.position.x, s.position.z, f.x, f.z);
        wakes.uShipSize.value[w].set(s.spec.length, s.spec.beam, Math.min(1, v / 12) * (1 - sink), 0);
        w++;
      }
    }
    wakes.uShipCount.value = w;
    for (const f of [...Object.values(this.fleets), ...Object.values(this.ships)]) f.end();
    this.bombs.count = Math.min(world.bombs.length, 200);
    world.bombs.slice(0, 200).forEach((b, i) => {
      const fall = v3(b.velocity.x, b.velocity.y - 9.81 * (world.time - b.born), b.velocity.z);
      q.setFromUnitVectors(new THREE.Vector3(0, 0, -1), new THREE.Vector3(fall.x, fall.y, fall.z).normalize());
      this.bombs.setMatrixAt(i, new THREE.Matrix4().compose(new THREE.Vector3(b.position.x, b.position.y, b.position.z), q, b.torpedo ? new THREE.Vector3(1.25, 1.25, 3) : one));
    });
    this.bombs.instanceMatrix.needsUpdate = true;

    this.drawCables(world);

    // Shadows cover whatever the camera is watching: tight for aircraft, wide when near ships.
    const near = world.ships.some((s) => distance(s.position, focus) < 260);
    const reach = near ? 60 : 14, light = this.shadowLight, cam = light.shadow.camera;
    light.target.position.copy(focus);
    light.position.copy(focus).addScaledVector(this.sun, Math.max(120, reach * 3));
    if (cam.right !== reach) {
      cam.left = cam.bottom = -reach; cam.right = cam.top = reach; cam.near = 1; cam.far = Math.max(240, reach * 6);
      cam.updateProjectionMatrix();
    }
    this.particles.flush();
  }
  /** Arrestor cables: straight across the deck, or pulled into a V by an aircraft that has caught one. */
  private drawCables(world: World): void {
    let n = 0;
    const put = (a: Vec3, b: Vec3) => {
      const from = new THREE.Vector3(a.x, a.y, a.z), to = new THREE.Vector3(b.x, b.y, b.z), d = to.clone().sub(from), l = d.length();
      if (n >= 200) return;
      this.cables.setMatrixAt(n++, new THREE.Matrix4().compose(from.add(to).multiplyScalar(0.5), new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize()), new THREE.Vector3(1, l, 1)));
    };
    world.ships.forEach((s, i) => {
      const deck = s.spec.flightDeck;
      if (!deck || s.sunkAt < world.time - 20) return;
      deck.wires.forEach((z, index) => {
        const caught = world.aircraft.find((a) => a.wire?.ship === i && a.wire.index === index);
        const y = deck.height + 0.1, left = fromShip(s, v3(-deck.wireReach, y, z)), right = fromShip(s, v3(deck.wireReach, y, z));
        if (!caught) { put(left, right); return; }
        const p = this.tracks[caught.id].pose, m = this.models[caught.type];
        const angle = -0.03 + this.hookAngle(caught), tip = hookTip(caught.spec), reach = m.hookPivot.distanceTo(new THREE.Vector3(0, tip.y, tip.z));
        const at = m.hookPivot.clone().add(new THREE.Vector3(0, -Math.sin(angle) * reach, Math.cos(angle) * reach)).applyQuaternion(p.rotation).add(p.position);
        put(left, at); put(at, right);
      });
    });
    this.cables.count = n;
    this.cables.instanceMatrix.needsUpdate = true;
  }
  sun = new THREE.Vector3(0, 1, 0);
}
