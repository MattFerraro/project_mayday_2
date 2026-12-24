import { acos, cos, hypot, sin } from '../sim/exact.ts';
import type { Command, Contact, Controller, ControllerFactory, Observation, SelfState, ShipContact } from '../sim/controller.ts';
import { airDensity, stallSpeed } from '../sim/flight.ts';
import { type Vec3, add, addScaled, clamp, distance, dot, length, normalize, scale, smoothstep, square, sub, v3 } from '../sim/math.ts';
import { TORPEDO, bombPosition, roundFlightTime } from '../sim/world.ts';
import { avoidSea, avoidTraffic, seaBias, steer } from './autopilot.ts';
import { flyPath } from './carrier.ts';

/** Where to point the guns to hit a target, given its recent acceleration. */
export function leadPoint(self: SelfState, target: Contact, acceleration: Vec3): Vec3 {
  let aim = target.position;
  for (let i = 0; i < 3; i++) {
    const t = Math.min(4, roundFlightTime(self.spec.guns.muzzleSpeed + self.speed, distance(aim, self.position)));
    aim = addScaled(addScaled(target.position, target.velocity, t), acceleration, 0.5 * t * t);
    // The guns are already tilted up to cancel drop at their convergence range.
    const { muzzleSpeed, convergence } = self.spec.guns;
    aim.y += 4.905 * (t * t - (distance(target.position, self.position) / convergence) * square(roundFlightTime(muzzleSpeed + 110, convergence)));
    // Rounds also carry any sideways motion of the shooter.
    aim = addScaled(aim, sub(self.velocity, scale(self.forward, dot(self.velocity, self.forward))), -t);
  }
  return aim;
}

/** Typical aiming error, radians. Set so that a patrol stops some of a raid, as in 1942, and not all of it. */
const AIM_ERROR = 0.024;

/** A competent, unimaginative fighter pilot: the yardstick that every model-written controller has to beat. */
class BaselineFighter implements Controller {
  /** What the pilot is trying to do right now, for spectators and debugging. */
  intent = { mode: 'search', direction: v3() };
  private lastDirection = v3();
  private rate = v3();
  private targetId = -1;
  private lastSeen: { contact: Contact; time: number } | null = null;
  private acceleration = v3();
  private patrolHeading: number;
  /** Current evasive break: a fixed world direction, held until it expires. */
  private evade = { until: -1, direction: v3() };
  private readonly random: () => number;
  // Small differences between pilots, so two of them never fly mirror images of each other.
  private readonly pull: number;
  /** Seconds ahead of the target to aim when manoeuvring for position; reconsidered every few seconds. */
  private pursuitLead = 0.8;
  private rethinkAt = 0;
  private readonly thrift: number;
  /** Nobody holds the sight dead on the right spot: how far off the aim is, radians right and up, and where it is wandering to. */
  private wobble = { x: 0, y: 0, toX: 0, toY: 0, until: 0 };

  constructor(random: () => number) {
    this.random = random;
    this.patrolHeading = random() * Math.PI * 2;
    this.pull = 6 + 1.5 * random();
    this.thrift = 1.45 + 0.45 * random();
  }

  update(obs: Observation): Command {
    const { self, contacts } = obs;
    const enemies = contacts.filter((c) => c.team !== self.team);
    // Energy: 1 is just above the stall, 2.3 or more is plenty for a hard turn.
    const energy = self.speed / stallSpeed(self.spec, airDensity(self.altitude));

    const threat = enemies.find((c) => {
      const toMe = normalize(sub(self.position, c.position));
      return c.range < 700 && dot(c.forward, toMe) > 0.96 && dot(toMe, self.forward) > 0.2;
    });
    const target = this.chooseTarget(self, enemies);
    this.track(obs, target);

    let direction: Vec3, maxG = 2 + (this.pull - 2) * smoothstep(this.thrift - 0.4, this.thrift + 0.6, energy), fire = false, mode = 'search';
    if (threat && threat.id !== target?.id || (threat && threat.range < 450)) {
      if (obs.time > this.evade.until) {
        const toThreat = sub(threat.position, self.position), ahead = self.velocity;
        const right = normalize(v3(-ahead.z, 0, ahead.x));
        const side = dot(toThreat, right) >= 0 ? 1 : -1;
        this.evade = {
          until: obs.time + 1.2 + this.random(),
          direction: normalize(add(scale(right, side), addScaled(v3(0, this.random() * 1.1 - 0.6, 0), normalize(ahead), -0.4))),
        };
      }
      direction = this.evade.direction;
      mode = 'evade';
    } else if (target) {
      mode = 'attack';
      if (obs.time > this.rethinkAt) {
        this.rethinkAt = obs.time + 4 + 6 * this.random();
        this.pursuitLead = -0.8 + 3 * this.random();
      }
      const aim = this.unsteady(obs, leadPoint(self, target, this.acceleration));
      const toAim = normalize(sub(aim, self.position));
      direction = target.range < 550 && dot(toAim, self.forward) > 0.8 ? toAim : normalize(sub(addScaled(target.position, target.velocity, this.pursuitLead), self.position));
      if (target.range > 1200 && self.altitude < target.position.y + 200) direction = normalize(add(direction, v3(0, 0.12, 0)));
      const error = acos(clamp(dot(self.forward, toAim), -1, 1));
      fire = target.range < 550 && error < Math.max(0.015, 7 / target.range) && !this.friendInLine(self, contacts, target.range);
    } else {
      direction = this.search(obs);
    }
    // Never climb more steeply than the speed in hand can pay for, and dive to win speed back when it runs low.
    const steepest = clamp((energy - this.thrift) * 0.9, -0.5, 0.9);
    if (direction.y > steepest && dot(direction, self.forward) < 0.985) {
      const flat = hypot(direction.x, direction.z), n = Math.sqrt(1 - steepest * steepest) / (flat || 1);
      direction = flat > 0.2
        ? v3(direction.x * n, steepest, direction.z * n)
        : normalize(v3(self.velocity.x, steepest * self.speed, self.velocity.z)); // target overhead: extend instead
    }
    direction = avoidSea(self, avoidTraffic(self, contacts, direction));
    this.intent = { mode, direction };
    const tooFast = target && target.range < 250 && self.speed > length(target.velocity) + 25;
    return { ...steer(self, direction, { maxG, liftBias: seaBias(self), rate: this.directionRate(direction, obs.dt) }), throttle: tooFast ? 0.2 : 1, fire };
  }

  private unsteady(obs: Observation, aim: Vec3): Vec3 {
    const w = this.wobble, random = () => (this.random() + this.random() + this.random() - 1.5) * 2 * AIM_ERROR;
    if (obs.time > w.until) { w.toX = random(); w.toY = random(); w.until = obs.time + 0.8 + this.random(); }
    const ease = Math.min(1, obs.dt * 2);
    w.x += (w.toX - w.x) * ease;
    w.y += (w.toY - w.y) * ease;
    const range = distance(aim, obs.self.position);
    return addScaled(addScaled(aim, obs.self.right, w.x * range), obs.self.up, w.y * range);
  }

  /** How fast the wanted direction is swinging, ignoring sudden changes of mind. */
  private directionRate(direction: Vec3, dt: number): Vec3 {
    const raw = scale(sub(direction, this.lastDirection), 1 / dt);
    this.lastDirection = direction;
    this.rate = length(raw) > 1 ? v3() : add(scale(this.rate, 0.75), scale(raw, 0.25));
    return this.rate;
  }

  private chooseTarget(self: SelfState, enemies: Contact[]): Contact | undefined {
    let best: Contact | undefined, bestScore = Infinity;
    for (const c of enemies) {
      const angle = acos(clamp(dot(self.forward, normalize(sub(c.position, self.position))), -1, 1));
      const spread = ((c.id * 31 + self.id * 17) % 7) * 0.06; // stop a whole squadron chasing one aircraft
      const score = (c.range + 300) * (1 + angle * 0.6 + spread) * (c.id === this.targetId ? 0.65 : 1);
      if (score < bestScore) { bestScore = score; best = c; }
    }
    return best;
  }

  private track(obs: Observation, target: Contact | undefined): void {
    if (!target) { this.targetId = -1; return; }
    if (target.id === this.targetId && this.lastSeen) {
      const dt = Math.max(obs.time - this.lastSeen.time, 1e-3);
      const raw = scale(sub(target.velocity, this.lastSeen.contact.velocity), 1 / dt);
      this.acceleration = add(scale(this.acceleration, 0.8), scale(raw, 0.2));
    } else this.acceleration = v3();
    this.targetId = target.id;
    this.lastSeen = { contact: target, time: obs.time };
  }

  private search(obs: Observation): Vec3 {
    const { self } = obs;
    if (this.lastSeen && obs.time - this.lastSeen.time < 8) {
      const { contact, time } = this.lastSeen;
      return normalize(sub(addScaled(contact.position, contact.velocity, obs.time - time), self.position));
    }
    // Weave so the blind spot gets checked, staying near the middle.
    const out = hypot(self.position.x, self.position.z) / obs.arenaRadius;
    if (out > 0.5) return normalize(v3(-self.position.x, (2000 - self.altitude) * 2, -self.position.z));
    const h = this.patrolHeading + obs.time * 0.12;
    return normalize(v3(sin(h), clamp((2000 - self.altitude) / 2000, -0.2, 0.25), -cos(h)));
  }

  private friendInLine(self: SelfState, contacts: Contact[], range: number): boolean {
    return contacts.some((c) =>
      c.team === self.team && c.range < range + 100 && dot(self.forward, normalize(sub(c.position, self.position))) > 1 - Math.min(0.02, 200 / (c.range * c.range)));
  }
}

const DIVE_FROM = 3000;
/** Distance at which a ship's guns stop mattering. */
export const CLEAR = 6500;
/** Height for working under a cloud layer. */
export const UNDER_CLOUD = 420;
/** Get clear of the guns: low, fast and weaving, directly away from a ship. */
export function escape(obs: Observation, from: ShipContact): Pick<Command, 'pitch' | 'roll' | 'yaw' | 'throttle'> {
  const { self } = obs;
  const away = normalize(v3(self.position.x - from.position.x + self.velocity.x * 5, 0, self.position.z - from.position.z + self.velocity.z * 5));
  const weave = sin(obs.time * 1.3) * 0.35;
  const direction = normalize(v3(away.x - away.z * weave, clamp((140 - self.altitude) / 400, -0.15, 0.3), away.z + away.x * weave));
  return { ...steer(self, avoidSea(self, avoidTraffic(self, obs.contacts, direction), 80), { maxG: 6, liftBias: seaBias(self, 80) }), throttle: 1 };
}
const juiciest = (obs: Observation): ShipContact | undefined => obs.ships.filter((s) => s.team !== obs.self.team)
  .sort((a, b) => Number(b.type === 'carrier') - Number(a.type === 'carrier') || a.range - b.range)[0];

/** Goes in low, half from each side so that turning away from one is turning into the other, and drops when close. */
class BaselineTorpedo implements Controller {
  private phase: 'approach' | 'run' | 'done' = 'approach';
  private readonly fallback: BaselineFighter;
  private readonly side: number;
  constructor(random: () => number, id: number) { this.fallback = new BaselineFighter(random); this.side = id % 2 ? 1 : -1; }

  update(obs: Observation): Command {
    const { self } = obs, target = juiciest(obs);
    if (self.bombs === 0) this.phase = 'done';
    if (!target) return { ...this.fallback.update(obs), brakes: false };
    if (this.phase === 'done') return target.range > CLEAR ? { ...this.fallback.update(obs), brakes: false, drop: false } : { ...escape(obs, target), brakes: false, drop: false };

    const to = (p: Vec3) => v3(p.x - self.position.x, 0, p.z - self.position.z), flat = length(to(target.position));
    const course = normalize(v3(target.velocity.x, 0, target.velocity.z)), beam = v3(-course.z, 0, course.x);
    let aim = to(addScaled(addScaled(target.position, course, 1300), beam, 2300 * this.side));
    if (this.phase === 'approach' && (length(aim) < 700 || flat < 2400)) this.phase = 'run';
    let speed = 82, drop = false;
    if (this.phase === 'run') {
      // Where the ship and a torpedo dropped now would meet, if she held her course.
      let meet = to(target.position);
      for (let i = 0; i < 4; i++) meet = to(addScaled(target.position, target.velocity, length(meet) / TORPEDO.speed));
      aim = meet;
      if (flat < 2200) speed = 66;
      const track = normalize(v3(self.velocity.x, 0, self.velocity.z));
      drop = length(meet) < 1000 && length(meet) > 350 && dot(track, meet) > 0 && Math.abs(track.x * meet.z - track.z * meet.x) < 35 && self.altitude < 60 && self.speed < 78;
      if (length(meet) < 330) this.phase = 'done'; // overshot: do not fly into her side
    }
    const height = flat > 9000 ? 180 : 38, climb = clamp((height - self.altitude) * 0.2, self.altitude > 200 ? -12 : -5, 5);
    const command = flyPath(self, obs.wind, scale(normalize(aim), speed), climb, speed, 2.5);
    const path = avoidTraffic(self, obs.contacts, self.forward);
    return { ...command, ...(path === self.forward ? {} : steer(self, avoidSea(self, path, 40), { maxG: 3 })), brakes: false, drop };
  }
}

/** Flies to a point above the most valuable enemy ship, dives, bombs, then fights its way home. */
class BaselineBomber implements Controller {
  private phase: 'approach' | 'dive' | 'glide' | 'done' = 'approach';
  private readonly fallback: BaselineFighter;
  constructor(random: () => number) { this.fallback = new BaselineFighter(random); }

  update(obs: Observation): Command {
    const { self } = obs;
    const target = juiciest(obs);
    if (self.bombs === 0 && this.phase !== 'done') this.phase = 'done';
    if (!target) return { ...this.fallback.update(obs), brakes: false };
    if (this.phase === 'done') return this.egress(obs, target);

    // No diving through solid cloud: go in underneath it instead, which is less accurate and more dangerous.
    if (this.phase === 'approach' && obs.sky.cover > 0.5) this.phase = 'glide';
    if (this.phase === 'glide') return this.glide(obs, target);
    const flat = hypot(target.position.x - self.position.x, target.position.z - self.position.z);
    if (this.phase === 'approach') {
      // Peel off one at a time: let anyone close by with a lower number go first.
      const following = obs.contacts.some((c) => c.team === self.team && c.type === self.type && c.id < self.id && c.range < 330 && c.position.y > 900);
      if (flat < 650 && self.altitude > 1800 && !following) this.phase = 'dive';
      const ahead = addScaled(target.position, target.velocity, 14);
      const d = sub(ahead, self.position);
      const direction = normalize(v3(d.x, clamp((DIVE_FROM - self.altitude) / 1500, -0.2, 0.2) * hypot(d.x, d.z), d.z));
      return { ...steer(self, avoidSea(self, avoidTraffic(self, obs.contacts, direction)), { maxG: 4 }), throttle: 1, brakes: false };
    }

    // Dive: steer so that a bomb released now would land on the ship.
    const vy = self.velocity.y;
    const fall = (vy + Math.sqrt(vy * vy + 4 * 4.905 * Math.max(self.altitude - 12, 1))) / 9.81;
    const landing = bombPosition(self.position, self.velocity, fall);
    const ship = addScaled(target.position, target.velocity, fall);
    const miss = v3(ship.x - landing.x, 0, ship.z - landing.z);
    const point = addScaled(v3(ship.x, 12 + 4.905 * fall * fall, ship.z), miss, 1.2);
    const direction = avoidTraffic(self, obs.contacts, normalize(sub(point, self.position)));
    if (self.altitude < 560) this.phase = 'done'; // too low: break off
    return {
      ...steer(self, direction, { maxG: 5 }), throttle: 0.1, brakes: true,
      drop: self.altitude < 950 && length(miss) < (self.altitude < 700 ? 40 : 12),
    };
  }

  private glide(obs: Observation, target: ShipContact): Command {
    const { self } = obs;
    if (obs.sky.cover < 0.25 && target.range > 6000) this.phase = 'approach';
    const vy = self.velocity.y, fall = (vy + Math.sqrt(vy * vy + 4 * 4.905 * Math.max(self.altitude - 12, 1))) / 9.81;
    const landing = bombPosition(self.position, self.velocity, fall), ship = addScaled(target.position, target.velocity, fall);
    const miss = hypot(ship.x - landing.x, ship.z - landing.z), d = sub(ship, self.position);
    if (hypot(d.x, d.z) < 200) this.phase = 'done';
    const direction = normalize(v3(d.x, clamp((UNDER_CLOUD - self.altitude) / 700, -0.4, 0.2) * hypot(d.x, d.z), d.z));
    return { ...steer(self, avoidSea(self, avoidTraffic(self, obs.contacts, direction)), { maxG: 4 }), throttle: 1, brakes: false, drop: miss < 22 && self.altitude < 600 };
  }

  private egress(obs: Observation, target: ShipContact): Command {
    if (target.range > CLEAR) return { ...this.fallback.update(obs), brakes: false, drop: false };
    return { ...escape(obs, target), brakes: false, drop: false };
  }
}

export const baseline: ControllerFactory = ({ id, type, random }) =>
  type === 'devastator' ? new BaselineTorpedo(random, id) : type === 'dauntless' ? new BaselineBomber(random) : new BaselineFighter(random);

/** Target practice: flies gentle circles and never shoots. */
export const drone: ControllerFactory = ({ id }) => ({
  update({ self, time }) {
    const h = time * (id % 2 ? 0.06 : -0.06) + id;
    return { ...steer(self, avoidSea(self, normalize(v3(sin(h), clamp((1500 - self.altitude) / 1000, -0.2, 0.2), -cos(h)))), { maxG: 3 }), throttle: 0.7 };
  },
});
