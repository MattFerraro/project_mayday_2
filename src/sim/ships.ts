import { type Quat, type Vec3, add, addScaled, attitude, clamp, distance, length, normalize, rotate, scale, sub, unrotate, v3 } from './math.ts';
import type { FlightDeck } from './deck.ts';
import { cos, exp, sin } from './exact.ts';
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
  /** How hard it can turn, radians per second. */
  turnRate: number;
  /** Swell: pitch and roll amplitude, radians. */
  sway: { pitch: number; roll: number };
  flightDeck?: FlightDeck;
}
const alongSides = (count: number, halfBeam: number, height: number, from: number, to: number) =>
  Array.from({ length: count }, (_, i) =>
    v3(i % 2 ? halfBeam : -halfBeam, height, from + ((to - from) * Math.floor(i / 2)) / Math.max(1, Math.ceil(count / 2) - 1)));

export const SHIPS = {
  carrier: {
    name: 'Carrier', length: 247, beam: 33, deck: 17, speed: 14, toughness: 5.5,
    lightGuns: alongSides(16, 15.5, 15, -95, 95), heavyGuns: alongSides(8, 15, 14, -108, 108),
    turnRate: 0.028, sway: { pitch: 0.005, roll: 0.008 },
    flightDeck: {
      height: 17.12, halfWidth: 15.2, halfLength: 118,
      island: { min: v3(10.9, 17.5, -22), max: v3(16.2, 40, 24.2) },
      wires: Array.from({ length: 9 }, (_, i) => 103.6 - i * 5.2), wireReach: 13,
      elevators: [{ x: -1.5, z: -72 }, { x: -1.5, z: 8 }, { x: -1.5, z: 66 }], launchElevator: 1,
    },
  },
  destroyer: {
    name: 'Destroyer', length: 106, beam: 11, deck: 5.5, speed: 15, toughness: 1.2,
    lightGuns: alongSides(6, 4, 8, -18, 30), heavyGuns: [v3(0, 8, -36), v3(0, 10.5, -28), v3(0, 9, 28), v3(0, 7, 38)],
    turnRate: 0.045, sway: { pitch: 0.012, roll: 0.03 },
  },
  cruiser: {
    name: 'Cruiser', length: 180, beam: 19, deck: 7.5, speed: 15, toughness: 3.4,
    lightGuns: alongSides(12, 7.5, 11, -45, 50), heavyGuns: alongSides(8, 7.5, 11, -30, 34),
    turnRate: 0.034, sway: { pitch: 0.008, roll: 0.018 },
  },
  /** Slow, unarmoured, and from a distance rather like a carrier: a long flat ship with little on top. */
  oiler: {
    name: 'Oiler', length: 169, beam: 23, deck: 6.5, speed: 8, toughness: 2.2,
    lightGuns: alongSides(6, 9, 9, -55, 60), heavyGuns: [v3(0, 10, -72), v3(0, 11, 74)],
    turnRate: 0.02, sway: { pitch: 0.007, roll: 0.014 },
  },
} satisfies Record<string, ShipSpec>;
export type ShipType = keyof typeof SHIPS;

/** What a ship seems to be. From far off nobody can tell. */
export type Looks = ShipType | 'unknown';
/** Within this distance ships are always recognised for what they are. */
export const RECOGNISED = 9000;
/** What each type is easily mistaken for, and how often. */
const MISTAKES: Record<ShipType, [ShipType, number][]> = {
  carrier: [['oiler', 0.1], ['cruiser', 0.1]], oiler: [['carrier', 0.3]], cruiser: [['carrier', 0.12], ['destroyer', 0.12]], destroyer: [['cruiser', 0.2]],
};
/** A fixed random number, 0..1, for each pair of whole numbers. */
export function chance(a: number, b: number): number {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x7f4a7c15, 0xc2b2ae35);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 13), 0x297a2d39);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
/** What one observer takes a ship to be. Closing in settles it: first no idea, then an opinion, perhaps a wrong one, then certainty. */
export function appearance(type: ShipType, ship: number, observer: number, range: number): Looks {
  if (range < RECOGNISED) return type;
  if (range > 11000 + 8000 * chance(observer, ship * 2)) return 'unknown';
  let u = chance(observer, ship * 2 + 1);
  for (const [other, p] of MISTAKES[type]) { if (u < p) return other; u -= p; }
  return type;
}

export interface ShipEntry { team: Team; type: ShipType; position: Vec3; heading: number; /** Degrees per second. */ turnRate?: number; /** Ordered speed, if slower than she could go. */ pace?: number }

export interface Mount { /** 1 intact .. 0 destroyed. */ health: number; offset: Vec3; heavy: boolean; ready: number; error: Vec3; reaimAt: number }
export interface Ship {
  id: number;
  team: Team;
  type: ShipType;
  spec: ShipSpec;
  position: Vec3;
  heading: number;
  /** Heading the captain has ordered, if any. */
  helm: number | null;
  yawRate: number;
  rotation: Quat;
  /** Pose one tick ago, from which the motion of any point on the ship follows. */
  before: { position: Vec3; rotation: Quat };
  velocity: Vec3;
  /** Ordered speed when undamaged. */
  pace: number;
  health: number;
  sunkAt: number;
  /** Fires are put out by this time. Until then smoke shows for miles and the engines suffer. */
  burningUntil: number;
  /** Bomb craters in the flight deck, in the ship's frame, until they are planked over. */
  holes: { x: number; z: number; until: number }[];
  mounts: Mount[];
}
/** Ship ids start here so they never clash with aircraft ids. */
export const SHIP_ID = 10000;

export function createShip(e: ShipEntry, index: number, random: () => number): Ship {
  const spec: ShipSpec = SHIPS[e.type];
  const mount = (offset: Vec3, heavy: boolean): Mount => ({ health: 1, offset, heavy, ready: random() * 2, error: v3(), reaimAt: 0 });
  const rotation = attitude(e.heading);
  const ship: Ship = {
    id: SHIP_ID + index, team: e.team, type: e.type, spec, position: { ...e.position, y: 0 }, heading: e.heading,
    helm: null, yawRate: ((e.turnRate ?? 0) * Math.PI) / 180, rotation, before: { position: { ...e.position, y: 0 }, rotation }, velocity: scale(rotate(rotation, v3(0, 0, -1)), spec.speed), pace: Math.min(e.pace ?? spec.speed, spec.speed),
    health: 1, sunkAt: Infinity, burningUntil: 0, holes: [],
    mounts: [...spec.lightGuns.map((g) => mount(g, false)), ...spec.heavyGuns.map((g) => mount(g, true))],
  };
  // Settle into the swell before anything stands on the deck, or it would jump on the first tick.
  // Twice, so that the previous pose, used to measure deck motion, is part of the swell too.
  for (const tick of [-2, -1]) moveShip(ship, tick / 120, 1 / 120);
  return ship;
}

/** Difference between two headings, -pi..pi, positive when `to` is clockwise of `from`. */
export const turnTo = (from: number, to: number) => {
  const d = (to - from) / (2 * Math.PI);
  return (d - Math.floor(d + 0.5)) * 2 * Math.PI;
};

export function moveShip(s: Ship, time: number, dt: number): void {
  s.before = { position: s.position, rotation: s.rotation };
  const afloat = s.health > 0, sunkFor = Math.max(0, time - s.sunkAt);
  // Once the fires are out, much of the lost speed comes back.
  const speed = afloat ? s.pace * (time < s.burningUntil ? 0.4 + 0.6 * s.health : 0.65 + 0.35 * s.health) : s.pace * 0.4 * exp(-sunkFor / 12);
  if (s.helm !== null) {
    const wanted = clamp(turnTo(s.heading, s.helm) * 0.12, -s.spec.turnRate, s.spec.turnRate);
    s.yawRate += (wanted - s.yawRate) * (1 - exp(-dt / 5));
  }
  if (afloat) s.heading += s.yawRate * dt;
  // Gentle swell, plus settling by the head and rolling over when sinking.
  const sink = Math.min(sunkFor / 70, 1), phase = s.id * 1.7;
  const pitch = s.spec.sway.pitch * sin(time * 0.55 + phase) - sink * 0.22;
  const roll = s.spec.sway.roll * cos(time * 0.42 + phase * 2) + sink * 0.5;
  s.rotation = attitude(s.heading, pitch, roll);
  s.velocity = scale(rotate(attitude(s.heading), v3(0, 0, -1)), speed);
  s.position = addScaled(s.position, s.velocity, dt);
  s.position.y = -sink * sink * (s.spec.deck + 40);
}

/** Is a point inside the hull (or within `margin` metres of it)? */
export function insideShip(s: Ship, p: Vec3, margin = 0): boolean {
  if (p.y > s.spec.deck + 12 + margin) return false;
  if (s.sunkAt < Infinity && s.position.y < -s.spec.deck) return false;
  const l = unrotate(s.rotation, sub(p, s.position));
  const taper = clamp((s.spec.length / 2 - Math.abs(l.z)) / (s.spec.length * 0.15) + 0.35, 0.35, 1);
  return l.y <= s.spec.deck + margin && Math.abs(l.z) <= s.spec.length / 2 + margin && Math.abs(l.x) <= (s.spec.beam / 2) * taper + margin;
}

export const HOLE_RADIUS = 3.5;
/** Time for damage control to put out the fires after a hit. */
export const FIRE_TIME = 900;
/** Time for a damage control party to plank over a crater. */
export const REPAIR_TIME = 300;
export const LIGHT_GUN = { range: 1700, roundsPerSecond: 5, muzzleSpeed: 850, damage: 0.8, aimError: 0.016 };
export const HEAVY_GUN = { minRange: 700, range: 6000, reload: 3.6, shellSpeed: 640, burstRadius: 24 };

interface Target { position: Vec3; velocity: Vec3 }
export interface GunneryActions {
  round(origin: Vec3, velocity: Vec3): void;
  flak(origin: Vec3, burst: Vec3, delay: number): void;
}

/** How much worse the aim gets when a target sweeps across the gunner's view, at some radians per second. */
export const LEAD_ERROR = 12;
export const sweep = (from: Vec3, at: Vec3, velocity: Vec3): number => {
  const d = sub(at, from), r2 = Math.max(d.x * d.x + d.y * d.y + d.z * d.z, 1), along = (d.x * velocity.x + d.y * velocity.y + d.z * velocity.z) / r2;
  return length(addScaled(velocity, d, -along)) / Math.sqrt(r2);
};

/** Every gun mount picks its own target, leads it imperfectly and fires. */
export function fireGuns(s: Ship, targets: Target[], time: number, random: () => number, act: GunneryActions): void {
  if (s.health <= 0 || !s.mounts.some((m) => time >= m.ready && m.health > 0)) return;
  const near = targets.filter((t) => distance(t.position, s.position) < HEAVY_GUN.range + 200);
  if (near.length === 0) {
    for (const m of s.mounts) m.ready = Math.max(m.ready, time + 0.25);
    return;
  }
  const noise = () => random() + random() + random() - 1.5;
  for (const m of s.mounts) {
    if (time < m.ready || m.health <= 0) continue;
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
      // Shell bursts are set for where the target will be: the further it can wander sideways, the worse the guess.
      const spread = 17 + bestRange * 0.026 + sweep(origin, best.position, best.velocity) * bestRange * delay * 0.05;
      act.flak(origin, add(addScaled(best.position, best.velocity, delay), v3(noise() * spread, noise() * spread, noise() * spread)), delay);
    } else {
      if (time >= m.reaimAt) {
        m.error = scale(v3(noise(), noise(), noise()), LIGHT_GUN.aimError * 2 * (1 + LEAD_ERROR * sweep(origin, best.position, sub(best.velocity, s.velocity))));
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
