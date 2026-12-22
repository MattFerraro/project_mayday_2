import { acos, asin, atan2, cos, hypot } from '../sim/exact.ts';
import type { Command, Contact, SelfState } from '../sim/controller.ts';
import { FLAP_INCIDENCE, GRAVITY, TRIM_ALPHA, airDensity, stallAlpha, stallSpeed, stickPerAlpha, wingSlope } from '../sim/flight.ts';
import { type Vec3, add, addScaled, clamp, dot, length, normalize, scale, smoothstep, square, sub } from '../sim/math.ts';

const STILL: Vec3 = { x: 0, y: 0, z: 0 };

/**
 * Point the nose along a world-space direction (unit vector) and hold it there. Works out the acceleration needed
 * to turn that way while also carrying the aircraft's weight, then rolls to put lift along it and pulls.
 * Used by the baseline bots, by mouse-aim, and later as the autopilot for LLM pilots.
 *
 */
export interface SteerOptions {
  /** Most g to pull. */
  maxG?: number;
  /** Extra upward g; bots raise it near the sea so hard turns never cost height there. */
  liftBias?: number;
  /** How fast `direction` itself is moving, per second. Without it the nose trails behind a moving target. */
  rate?: Vec3;
}
export function steer(self: SelfState, direction: Vec3, { maxG = 7.5, liftBias = 0, rate = STILL }: SteerOptions = {}): Pick<Command, 'pitch' | 'roll' | 'yaw'> {
  const { spec, omega } = self;
  const speed = Math.max(self.speed, 30);
  const pressure = 0.5 * airDensity(self.altitude) * speed * speed;
  const mass = spec.mass + self.bombs * (spec.bombs?.mass ?? 0);
  const gPerAlpha = (pressure * spec.wingArea * wingSlope(spec)) / (mass * GRAVITY);
  // Flaps lift more at every angle, and let the wing fly a little further before it stalls.
  const flapped = 0.03 + FLAP_INCIDENCE * self.flaps;
  const stall = stallAlpha(spec) * 0.9;
  const limit = Math.min(maxG, gPerAlpha * (stall + flapped));

  const off = acos(clamp(dot(direction, self.forward), -1, 1));
  // Directly behind, any roll angle is as good as another: keep pulling rather than hunting left and right.
  const behind = smoothstep(2.3, 2.9, off);
  const x = dot(direction, self.right) * (1 - behind), y = dot(direction, self.up) * (1 - behind) + behind;
  const side = hypot(x, y) || 1;

  // Desired load factor, in the body's right/up plane: weight first, then as much turn as the wing has left.
  const weight = 1 + liftBias;
  const spare = Math.sqrt(Math.max(limit * limit - weight * weight, 0.3));
  // Ailerons and rudder weaken with speed, so near the stall everything has to be asked for more slowly.
  const brisk = clamp(speed / 95, 0.3, 1);
  const turn = Math.min((off * 3.5 * brisk * speed) / GRAVITY, spare);
  // Near the target heading, sideways corrections are gentle, because the bank that makes them takes time to build
  // and to take off again. Then add the g needed to keep up with a direction that is itself moving.
  const large = smoothstep(0.1, 0.35, off);
  const rateX = dot(rate, self.right), rateY = dot(rate, self.up);
  const near = 1 - large;
  const sideways = clamp(((x * 1.5 * brisk * brisk + rateX) * speed) / GRAVITY, -spare, spare) * near + (x / side) * turn * large;
  const liftX = sideways + self.right.y * weight;
  const liftY = (y / side) * turn + clamp((rateY * speed) / GRAVITY, -spare, spare) * near + self.up.y * weight;

  // Nearly weightless demands have no meaningful roll angle, so fade the correction out.
  const rollError = atan2(liftX, liftY) * smoothstep(0.1, 0.6, hypot(liftX, liftY));
  const fullStickRate = (spec.aileronPower * speed) / (spec.wingSpan * 0.43);
  const wantedRate = clamp(rollError * 4 * brisk, -3, 3);
  const roll = wantedRate / fullStickRate + (wantedRate + omega.z) * 0.12;

  const g = clamp(liftY, -1.5, limit);
  const pitchRate = ((g - self.up.y) * GRAVITY) / speed;
  const alpha = clamp(g / gPerAlpha - flapped, -stall, stall);
  const damping = (spec.tailArm / speed / 0.22) * pitchRate;
  const pitch = (alpha - TRIM_ALPHA) * stickPerAlpha(spec) + damping + (pitchRate - omega.x) * 0.45 + (alpha - self.alpha) * 0.8;

  // Rudder: cancel sideslip, help with the last fraction of a degree, and damp yaw. Too little damping lets the
  // aircraft fall into a Dutch roll, rocking its wings for ever.
  const slip = dot(self.airVelocity, self.right) / speed;
  const yaw = slip * 1.5 + (off < 0.15 ? x * 4 : 0) + (omega.y * 1.5) / brisk;
  return { pitch: clamp(pitch, -1, 1), roll: clamp(roll, -1, 1), yaw: clamp(yaw, -1, 1) };
}

/**
 * Limit how steeply a direction may descend, tightening smoothly as height runs out and ending in a climb.
 * Being continuous matters: an on/off check makes the aircraft flip between two manoeuvres all the way down.
 */
export function avoidSea(self: SelfState, direction: Vec3, floor = 120): Vec3 {
  const sink = Math.max(0, -self.velocity.y);
  const dive = asin(clamp(sink / Math.max(self.speed, 1), 0, 1));
  // Plan on well under the g the wing can really give, leaving room for rolling upright first.
  const available = clamp(0.6 * square(self.speed / stallSpeed(self.spec, airDensity(self.altitude))) - 1, 0.6, 3);
  const pullOut = ((self.speed * self.speed) / (GRAVITY * available)) * (1 - cos(dive)) + sink * 1.2 + floor;
  const lowest = clamp((pullOut - self.altitude) / (self.speed * 3), -1, 0.5);
  // Committed to a recovery: pull out along the current heading, whatever the pilot wanted. Even a direction that
  // points up is dangerous here if it lies behind, because reversing towards it costs height.
  const recover = smoothstep(-0.05, 0.2, lowest) * smoothstep(0.08, 0.3, dive);
  if (direction.y >= lowest && recover === 0) return direction;
  const y = Math.max(direction.y, lowest) * (1 - recover) + Math.max(lowest, 0.15) * recover;
  const flat = hypot(direction.x, direction.z) || 1, course = hypot(self.velocity.x, self.velocity.z) || 1;
  const x = (direction.x / flat) * (1 - recover) + (self.velocity.x / course) * recover;
  const z = (direction.z / flat) * (1 - recover) + (self.velocity.z / course) * recover;
  const n = Math.sqrt(1 - y * y) / (hypot(x, z) || 1);
  return { x: x * n, y, z: z * n };
}

/**
 * Turn stick positions (-1..1) into control movements the way a well-trimmed aircraft responds: pulling asks for g,
 * leaning asks for roll rate, and letting go holds the attitude at any speed, instead of needing constant re-trimming.
 */
export function flyByStick(self: SelfState, stick: { pitch: number; roll: number; yaw: number }): Pick<Command, 'pitch' | 'roll' | 'yaw'> {
  const { spec, omega } = self, speed = Math.max(self.speed, 30), brisk = clamp(speed / 95, 0.3, 1);
  const mass = spec.mass + self.bombs * (spec.bombs?.mass ?? 0);
  const gPerAlpha = (0.5 * airDensity(self.altitude) * speed * speed * spec.wingArea * wingSlope(spec)) / (mass * GRAVITY);
  const flapped = 0.03 + FLAP_INCIDENCE * self.flaps, stall = stallAlpha(spec);
  // The last tenth of back stick goes past the stall: a pilot is allowed to make that mistake.
  const most = Math.min(8, gPerAlpha * (stall * 1.12 + flapped)), least = Math.max(-3, -gPerAlpha * stall * 0.7);
  const level = self.up.y;
  const g = stick.pitch >= 0 ? level + stick.pitch * Math.max(most - level, 0) : level + stick.pitch * Math.max(level - least, 0);
  const pitchRate = ((g - level) * GRAVITY) / speed;
  const alpha = clamp(g / gPerAlpha - flapped, -stall, stall * 1.12);
  const pitch = (alpha - TRIM_ALPHA) * stickPerAlpha(spec) + (spec.tailArm / speed / 0.22) * pitchRate + (pitchRate - omega.x) * 0.45 + (alpha - self.alpha) * 0.8;
  const fullStickRate = (spec.aileronPower * speed) / (spec.wingSpan * 0.43);
  const roll = stick.roll + (stick.roll * fullStickRate + omega.z) * 0.12;
  const slip = dot(self.airVelocity, self.right) / speed;
  const yaw = stick.yaw + (1 - Math.abs(stick.yaw)) * (slip * 1.5 + (omega.y * 1.5) / brisk);
  return { pitch: clamp(pitch, -1, 1), roll: clamp(roll, -1, 1), yaw: clamp(yaw, -1, 1) };
}

/** Extra upward g to hold when low, for `steer`. */
export const seaBias = (self: SelfState, floor = 120): number =>
  2 * (1 - smoothstep(floor * 0.5, floor * 2 + Math.max(0, -self.velocity.y) * 4, self.altitude));

const SPACING = 36;
/** Bend a direction away from any aircraft that would otherwise pass dangerously close in the next few seconds. */
export function avoidTraffic(self: SelfState, contacts: Contact[], direction: Vec3): Vec3 {
  let result = direction;
  for (const c of contacts) {
    if (c.range > 700) break; // nearest first
    const d = sub(c.position, self.position), v = sub(c.velocity, self.velocity);
    const t = clamp(-dot(d, v) / Math.max(dot(v, v), 1), 0, 2.5);
    const miss = addScaled(d, v, t);
    const gap = length(miss);
    if (gap > SPACING) continue;
    // Steer to the opposite side of the predicted miss; break symmetry to the right, as in the real rules.
    const away = gap > 3 ? scale(miss, -1 / gap) : self.right;
    result = normalize(addScaled(result, add(away, scale(self.right, 0.3)), (1 - gap / SPACING) * (1.4 - t * 0.4)));
  }
  return result;
}
