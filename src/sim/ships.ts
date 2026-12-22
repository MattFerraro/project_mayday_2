import { exp } from './exact.ts';
import { type Quat, type Vec3, add, addScaled, attitude, clamp, distance, length, normalize, rotate, scale, sub, unrotate, v3 } from './math.ts';
import type { Team } from './controller.ts';

export interface ShipSpec {
  name: string;
  length: number;
  beam: number;
  /** Deck height above the waterline. */
  deck: number;
  speed: number;
  /** Damage it can absorb. One 450 kg bomb does about 1. */
  toughness: number;
  /** Automatic guns: short range, tracer. Positions are in the ship's frame, bow at -z. */
  lightGuns: Vec3[];
  /** Heavy guns firing time-fused flak shells. */
  heavyGuns: Vec3[];
}
const alongSides = (count: number, halfBeam: number, height: number, from: number, to: number) =>
  Array.from({ length: count }, (_, i) =>
    v3(i % 2 ? halfBeam : -halfBeam, height, from + ((to - from) * Math.floor(i / 2)) / Math.max(1, Math.ceil(count / 2) - 1)));

export const SHIPS = {
  carrier: {
    name: 'Carrier', length: 247, beam: 33, deck: 17, speed: 14, toughness: 4,
    lightGuns: alongSides(16, 15.5, 15, -95, 95), heavyGuns: alongSides(8, 15, 14, -108, 108),
  },
  destroyer: {
    name: 'Destroyer', length: 106, beam: 11, deck: 5.5, speed: 15, toughness: 1.2,
    lightGuns: alongSides(6, 4, 8, -18, 30), heavyGuns: [v3(0, 8, -36), v3(0, 10.5, -28), v3(0, 9, 28), v3(0, 7, 38)],
  },
} satisfies Record<string, ShipSpec>;
export type ShipType = keyof typeof SHIPS;

export interface ShipEntry { team: Team; type: ShipType; position: Vec3; heading: number; /** Degrees per second. */ turnRate?: number }

interface Mount { offset: Vec3; heavy: boolean; ready: number; error: Vec3; reaimAt: number }
export interface Ship {
  id: number;
  team: Team;
  type: ShipType;
  spec: ShipSpec;
  position: Vec3;
  heading: number;
  turnRate: number;
  rotation: Quat;
  velocity: Vec3;
  health: number;
  sunkAt: number;
  mounts: Mount[];
}
/** Ship ids start here so they never clash with aircraft ids. */
export const SHIP_ID = 10000;

export function createShip(e: ShipEntry, index: number, random: () => number): Ship {
  const spec: ShipSpec = SHIPS[e.type];
  const mount = (offset: Vec3, heavy: boolean): Mount => ({ offset, heavy, ready: random() * 2, error: v3(), reaimAt: 0 });
  const rotation = attitude(e.heading);
  return {
    id: SHIP_ID + index, team: e.team, type: e.type, spec, position: { ...e.position, y: 0 }, heading: e.heading,
    turnRate: ((e.turnRate ?? 0) * Math.PI) / 180, rotation, velocity: scale(rotate(rotation, v3(0, 0, -1)), spec.speed),
    health: 1, sunkAt: Infinity,
    mounts: [...spec.lightGuns.map((g) => mount(g, false)), ...spec.heavyGuns.map((g) => mount(g, true))],
  };
}

export function moveShip(s: Ship, time: number, dt: number): void {
  const speed = s.health > 0 ? s.spec.speed * (0.4 + 0.6 * s.health) : s.spec.speed * 0.4 * exp(-(time - s.sunkAt) / 12);
  if (s.health > 0) s.heading += s.turnRate * dt;
  s.rotation = attitude(s.heading);
  s.velocity = scale(rotate(s.rotation, v3(0, 0, -1)), speed);
  s.position = addScaled(s.position, s.velocity, dt);
}

/** Is a point inside the hull (or within `margin` metres of it)? */
export function insideShip(s: Ship, p: Vec3, margin = 0): boolean {
  if (p.y > s.spec.deck + 12 + margin) return false;
  const l = unrotate(s.rotation, sub(p, s.position));
  const taper = clamp((s.spec.length / 2 - Math.abs(l.z)) / (s.spec.length * 0.15) + 0.35, 0.35, 1);
  return l.y <= s.spec.deck + margin && Math.abs(l.z) <= s.spec.length / 2 + margin && Math.abs(l.x) <= (s.spec.beam / 2) * taper + margin;
}

export const LIGHT_GUN = { range: 1700, roundsPerSecond: 5, muzzleSpeed: 850, damage: 1.1, aimError: 0.011 };
export const HEAVY_GUN = { minRange: 700, range: 6000, reload: 3.6, shellSpeed: 640, burstRadius: 24 };

interface Target { position: Vec3; velocity: Vec3 }
export interface GunneryActions {
  round(origin: Vec3, velocity: Vec3): void;
  flak(origin: Vec3, burst: Vec3, delay: number): void;
}

/** Every gun mount picks its own target, leads it imperfectly and fires. */
export function fireGuns(s: Ship, targets: Target[], time: number, random: () => number, act: GunneryActions): void {
  if (s.health <= 0 || !s.mounts.some((m) => time >= m.ready)) return;
  const near = targets.filter((t) => distance(t.position, s.position) < HEAVY_GUN.range + 200);
  if (near.length === 0) {
    for (const m of s.mounts) m.ready = Math.max(m.ready, time + 0.25);
    return;
  }
  const noise = () => random() + random() + random() - 1.5;
  for (const m of s.mounts) {
    if (time < m.ready) continue;
    // Damaged ships fire more slowly.
    m.ready = time + ((m.heavy ? HEAVY_GUN.reload * (0.8 + 0.4 * random()) : 1 / LIGHT_GUN.roundsPerSecond) / (0.4 + 0.6 * s.health));
    const origin = add(s.position, rotate(s.rotation, m.offset));
    let best: Target | null = null, bestRange: number = m.heavy ? HEAVY_GUN.range : LIGHT_GUN.range;
    for (const t of near) {
      const r = distance(t.position, origin);
      if (r < bestRange && !(m.heavy && r < HEAVY_GUN.minRange)) { best = t; bestRange = r; }
    }
    if (!best) { m.ready = time + 0.25; continue; }
    if (m.heavy) {
      let delay = bestRange / HEAVY_GUN.shellSpeed;
      const predicted = addScaled(best.position, best.velocity, delay);
      delay = distance(predicted, origin) / HEAVY_GUN.shellSpeed;
      const spread = 12 + bestRange * 0.022;
      act.flak(origin, add(addScaled(best.position, best.velocity, delay), v3(noise() * spread, noise() * spread, noise() * spread)), delay);
    } else {
      if (time >= m.reaimAt) {
        m.error = scale(v3(noise(), noise(), noise()), LIGHT_GUN.aimError * 2);
        m.reaimAt = time + 0.4 + 0.5 * random();
      }
      const flight = bestRange / (LIGHT_GUN.muzzleSpeed * 0.8);
      const aim = addScaled(best.position, best.velocity, flight);
      aim.y += 4.905 * flight * flight;
      const dir = normalize(add(normalize(sub(aim, origin)), m.error));
      if (dir.y > -0.05) act.round(origin, scale(dir, LIGHT_GUN.muzzleSpeed));
    }
  }
}
export const shipDistance = (s: Ship, p: Vec3) => length(sub(p, s.position));
