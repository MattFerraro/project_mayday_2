import { cos, sin } from './exact.ts';
import type { FlightState } from './flight.ts';
import { type Vec3, add, addScaled, clamp, cross, dot, length, normalize, rotate, scale, sub, unrotate, v3 } from './math.ts';
import { HOLE_RADIUS, type Ship } from './ships.ts';
import type { AircraftSpec } from './specs.ts';

/*
 * What happens where aircraft touch ships: wheels, hooks, cables, and things that should not touch at all.
 * Only contact is modelled here. Nothing in the engine knows about "a busy deck" or "permission to land".
 */

/** Everything below is in the ship's frame: x right, y up from the waterline, bow at -z. */
export interface FlightDeck {
  height: number;
  halfWidth: number;
  halfLength: number;
  island: { min: Vec3; max: Vec3 };
  /** Arrestor cables stretched across the deck, from the stern forward, and the half distance between their ends. */
  wires: number[];
  wireReach: number;
  /** Lifts to and from the hangar. Aircraft can be struck below on any of them. */
  elevators: { x: number; z: number }[];
  /** Which lift brings aircraft up again. */
  launchElevator: number;
}

export const toShip = (s: Ship, p: Vec3): Vec3 => unrotate(s.rotation, sub(p, s.position));
export const fromShip = (s: Ship, p: Vec3): Vec3 => add(s.position, rotate(s.rotation, p));
/** Velocity of a point fixed to the ship, including turning, pitching and rolling. */
export const shipPointVelocity = (s: Ship, local: Vec3, dt: number): Vec3 =>
  scale(sub(fromShip(s, local), add(s.before.position, rotate(s.before.rotation, local))), 1 / dt);
const overDeck = (d: FlightDeck, l: Vec3) => Math.abs(l.x) <= d.halfWidth && Math.abs(l.z) <= d.halfLength;

/** Where the hook drags when it is down, and where it pulls on the airframe. */
export const hookTip = (spec: AircraftSpec): Vec3 => v3(0, spec.wheels.tail.y - 0.75, spec.wheels.tail.z + 0.9);
const hookMount = (spec: AircraftSpec): Vec3 => v3(0, spec.wheels.tail.y + 0.3, spec.wheels.tail.z);

/** Pitch and height of an aircraft at rest on its three wheels. */
export function restingPose(spec: AircraftSpec): { pitch: number; height: number } {
  const { main, tail } = spec.wheels;
  const rise = (tail.y - main.y) / (tail.z - main.z);
  const s = rise / Math.sqrt(1 + rise * rise), c = 1 / Math.sqrt(1 + rise * rise);
  return { pitch: rise - (rise * rise * rise) / 3 + (rise * rise * rise * rise * rise) / 5, height: -(main.y * c - main.z * s) - 0.1 };
}

export interface Contact {
  /** World frame, newtons. */
  force: Vec3;
  /** Body frame, newton metres. */
  torque: Vec3;
  /** Any wheel touching. */
  touching: boolean;
  /** Set when something broke. */
  crash: string | null;
}

const MAIN_SPRING = 125000, MAIN_DAMPER = 13000, TAIL_SPRING = 45000, TAIL_DAMPER = 5000;

/** Wheel forces, and collisions between the airframe and the ship's structure. */
export function touchDeck(a: FlightState, spec: AircraftSpec, s: Ship, brakes: boolean, dt: number): Contact {
  const deck = s.spec.flightDeck!;
  const result: Contact = { force: v3(), torque: v3(), touching: false, crash: null };
  const up = rotate(s.rotation, v3(0, 1, 0));
  const { main, tail } = spec.wheels;

  const wheel = (p: Vec3, spring: number, damper: number, isTail: boolean) => {
    const arm = rotate(a.rotation, p), local = toShip(s, add(a.position, arm));
    const depth = deck.height - local.y;
    if (!overDeck(deck, local) || depth <= 0 || depth > 1.6) return;
    if (s.holes.some((h) => (h.x - local.x) * (h.x - local.x) + (h.z - local.z) * (h.z - local.z) < HOLE_RADIUS * HOLE_RADIUS)) { result.crash = 'ran into a bomb crater'; return; }
    const slide = sub(add(a.velocity, rotate(a.rotation, cross(a.omega, p))), shipPointVelocity(s, local, dt));
    const sinking = -dot(slide, up);
    if (!isTail && sinking > 6.5) result.crash = 'hit the deck too hard';
    if (depth > 0.75) result.crash = 'collapsed its landing gear';
    const load = Math.max(0, spring * depth + damper * sinking);
    let ahead = rotate(a.rotation, v3(0, 0, -1));
    if (isTail) {
      // Steerable tail wheel: right rudder swings the tail left. It turns less as speed builds.
      const angle = a.surfaces.yaw * 0.5 * (1 - 0.7 * clamp(length(slide) / 20, 0, 1));
      ahead = rotate(a.rotation, v3(-sin(angle), 0, -cos(angle)));
    }
    ahead = normalize(addScaled(ahead, up, -dot(ahead, up)));
    const side = cross(ahead, up);
    const grip = (spec.mass + a.load) * (isTail ? 1.5 : 5);
    const rolling = isTail ? 0.02 : brakes ? 0.5 : 0.02;
    const force = addScaled(
      addScaled(scale(up, load), side, -clamp(dot(slide, side) * grip, -0.8 * load, 0.8 * load)),
      ahead, -clamp(dot(slide, ahead) * grip, -rolling * load, rolling * load),
    );
    result.touching = true;
    result.force = add(result.force, force);
    result.torque = add(result.torque, cross(p, unrotate(a.rotation, force)));
  };
  if (a.gear > 0.95) {
    wheel(v3(-main.x, main.y, main.z), MAIN_SPRING, MAIN_DAMPER, false);
    wheel(main, MAIN_SPRING, MAIN_DAMPER, false);
  }
  wheel(tail, TAIL_SPRING, TAIL_DAMPER, true);

  // Parts that must stay clear of the deck, the island and the hull.
  const tip = spec.wingSpan / 2;
  const airframe: [Vec3, string][] = [
    [v3(0, -spec.propeller.radius, spec.propeller.z), 'struck the deck with its propeller'],
    [v3(0, -0.72, 0), 'landed on its belly'], [v3(-tip, 0.2, 0), 'caught a wing'], [v3(tip, 0.2, 0), 'caught a wing'],
    [v3(0, 0.2, spec.tailArm), 'caught its tail'],
  ];
  const { min, max } = deck.island;
  for (const [p, cause] of airframe) {
    const l = toShip(s, add(a.position, rotate(a.rotation, p)));
    if (l.x > min.x && l.x < max.x && l.y > min.y && l.y < max.y && l.z > min.z && l.z < max.z) result.crash = 'hit the island';
    else if (overDeck(deck, l) && l.y < deck.height - 0.1) result.crash = l.y < deck.height - 2.5 || a.velocity.y < -14 ? 'flew into a ship' : cause;
  }
  return result;
}

export interface Wire { ship: number; index: number; payout: number }

/** Pull from a caught cable. The tension is nearly constant plus a term for how fast the cable is running out. */
export function pullWire(a: FlightState, spec: AircraftSpec, s: Ship, wire: Wire, dt: number): { force: Vec3; torque: Vec3 } {
  const deck = s.spec.flightDeck!, mount = hookMount(spec);
  const at = toShip(s, add(a.position, rotate(a.rotation, mount)));
  const z = deck.wires[wire.index];
  let paid = 0, pull = v3();
  for (const x of [-deck.wireReach, deck.wireReach]) {
    const leg = sub(v3(x, deck.height, z), at);
    paid += length(leg);
    pull = add(pull, normalize(leg));
  }
  const rate = (paid - wire.payout) / dt;
  wire.payout = paid;
  const tension = rate > 0.05 ? 15000 + 1050 * Math.min(rate, 60) : 800;
  const force = rotate(s.rotation, scale(pull, tension));
  return { force, torque: cross(mount, unrotate(a.rotation, force)) };
}
export const wireLength = (s: Ship, index: number, spec: AircraftSpec, a: FlightState): number => {
  const deck = s.spec.flightDeck!, at = toShip(s, add(a.position, rotate(a.rotation, hookMount(spec))));
  return [-1, 1].reduce((sum, side) => sum + length(sub(v3(side * deck.wireReach, deck.height, deck.wires[index]), at)), 0);
};

/** Rough outline of an aircraft as spheres [x, y, z, radius], for contact between aircraft. */
const outline = (spec: AircraftSpec): [Vec3, number][] => {
  const w = spec.wingSpan;
  return [
    [v3(0, 0, -2), 0.8], [v3(0, 0, 0.6), 0.8], [v3(0, 0.2, spec.tailArm * 0.8), 0.7],
    [v3(-w * 0.17, 0, -0.1), 0.8], [v3(w * 0.17, 0, -0.1), 0.8], [v3(-w * 0.32, 0.1, -0.1), 0.8], [v3(w * 0.32, 0.1, -0.1), 0.8],
    [v3(-w * 0.45, 0.2, -0.1), 0.6], [v3(w * 0.45, 0.2, -0.1), 0.6],
  ];
};
const outlines = new Map<AircraftSpec, [Vec3, number][]>();
export function aircraftTouch(a: FlightState, as: AircraftSpec, b: FlightState, bs: AircraftSpec): boolean {
  if (length(sub(a.position, b.position)) > (as.wingSpan + bs.wingSpan) / 2 + 1) return false;
  const place = (s: FlightState, spec: AircraftSpec) => {
    if (!outlines.has(spec)) outlines.set(spec, outline(spec));
    return outlines.get(spec)!.map(([p, r]) => [add(s.position, rotate(s.rotation, p)), r] as const);
  };
  const others = place(b, bs);
  return place(a, as).some(([p, r]) => others.some(([q, k]) => length(sub(p, q)) < r + k));
}
