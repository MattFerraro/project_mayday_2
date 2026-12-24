import type { Captain, Command, Contact, Controller, ControllerFactory, Observation, SelfState, ShipContact } from '../sim/controller.ts';
import { atan2, cos, hypot, sin } from '../sim/exact.ts';
import { FLAP_INCIDENCE, GRAVITY, airDensity, aspectRatio, stallSpeed, wingSlope } from '../sim/flight.ts';
import { type Vec3, add, addScaled, clamp, dot, normalize, scale, smoothstep, sub, v3 } from '../sim/math.ts';
import { turnTo } from '../sim/ships.ts';
import { avoidTraffic, steer } from './autopilot.ts';

/*
 * Carrier flying. None of this procedure is enforced by the simulation: waiting for a clear deck, spacing out the
 * landings, waving off and turning into the wind are all just what a pilot or captain does to avoid a crash.
 */

/** Where something is relative to a ship: x to starboard, z astern, y up from the water. The bow is at -z. */
export interface DeckFrame { forward: Vec3; right: Vec3; place(p: Vec3): Vec3; motion(v: Vec3): Vec3; headwind: number; crosswind: number }
export function deckFrame(ship: ShipContact, wind: Vec3): DeckFrame {
  const forward = v3(sin(ship.heading), 0, -cos(ship.heading)), right = v3(cos(ship.heading), 0, sin(ship.heading));
  const turn = (d: Vec3) => v3(dot(d, right), d.y, -dot(d, forward));
  const over = sub(ship.velocity, wind);
  return { forward, right, place: (p) => turn(sub(p, ship.position)), motion: (v) => turn(sub(v, ship.velocity)), headwind: dot(over, forward), crosswind: dot(over, right) };
}

const loadOf = (self: SelfState) => self.bombs * (self.spec.bombs?.mass ?? 0);
const stallOf = (self: SelfState, flaps: number) => stallSpeed(self.spec, airDensity(self.altitude), flaps, loadOf(self));

/** Deck length needed to reach flying speed, from what is left of the thrust after drag. */
export function takeoffRun(self: SelfState, headwind: number): number {
  const needed = Math.max(0, stallOf(self, 1) * 1.1 - headwind);
  const pull = (self.spec.staticThrust * 0.82 * (0.4 + 0.6 * self.health.engine)) / (self.spec.mass + loadOf(self));
  return (needed * needed) / (2 * pull) + 12;
}

/**
 * Fly a chosen ground track, climb rate and airspeed: attitude controls the path and throttle the speed.
 * Works close to the stall, where pointing the nose is no longer the same as choosing where to go.
 */
export function flyPath(self: SelfState, wind: Vec3, track: Vec3, climb: number, airspeed: number, maxG = 1.4): Command {
  const { spec } = self, v = Math.max(self.speed, 25), mass = spec.mass + loadOf(self);
  const pressure = 0.5 * airDensity(self.altitude) * v * v * spec.wingArea;
  const cl = (mass * GRAVITY) / pressure;
  const alpha = cl / wingSlope(spec) - 0.03 - FLAP_INCIDENCE * self.flaps;
  const pitch = clamp(climb / v + alpha + clamp((climb - self.velocity.y) * 0.035, -0.08, 0.08), -0.5, 0.45);
  // Turn towards the track a little at a time: a steep bank this slow loses height or stalls.
  const heading = atan2(self.forward.x, -self.forward.z);
  const turn = clamp(turnTo(heading, atan2(track.x - wind.x, -(track.z - wind.z))), -0.3, 0.3);
  const through = v3(sin(heading + turn), 0, -cos(heading + turn));
  const direction = v3(through.x * cos(pitch), sin(pitch), through.z * cos(pitch));
  const drag = pressure * (spec.cd0 + 0.02 * self.gear + 0.05 * self.flaps + (cl * cl) / (Math.PI * aspectRatio(spec) * 0.82));
  const available = Math.min(spec.staticThrust, (0.8 * spec.power) / v) * (0.35 + 0.65 * self.health.engine);
  const throttle = (drag + (mass * GRAVITY * climb) / v) / available + (airspeed - self.speed) * 0.09;
  return { ...steer(self, direction, { maxG }), throttle: clamp(throttle, 0, 1) };
}

interface Intent { mode: string; direction: Vec3 }
type Phase = 'spotted' | 'rolling' | 'climbing' | 'mission' | 'returning' | 'groove' | 'waveoff' | 'stopping' | 'taxiing';
const CENTRE = -2; // a little to port, away from the island
const SLOPE = 0.075;
/** Where to turn in, metres astern, and seconds to leave behind the aircraft ahead so that it can stop and clear the deck. */
const GATE = 1300;
const INTERVAL = 36;
/** Centre of the holding circle, to port of the wake. */
const HOLD = v3(-1150, 0, GATE + 250);
/** After this many failed approaches in a row, climb out of the circuit for a while and let the others land. */
const PATIENCE = 2, ASIDE = 240;

export class CarrierPilot implements Controller {
  intent: Intent = { mode: 'spotted', direction: v3() };
  phase: Phase = 'mission';
  private failed = 0;
  private aside = -1;
  /** Sideways correction learned on the way in: a shot-up aircraft does not fly quite where it is pointed. */
  private lean = 0;
  protected mission: Controller;
  private readonly renew: () => Controller;
  protected readonly id: number;
  private armed = false;
  private stillFor = 0;
  private lift = 0;
  private deckHeading = 0;

  constructor(renew: () => Controller, id: number) { this.renew = renew; this.mission = renew(); this.id = id; }

  update(obs: Observation): Command {
    const { self } = obs;
    const home = this.chooseHome(obs);
    if (self.bombs > 0) this.armed = true;
    if (!home) { this.phase = 'mission'; return this.fight(obs); }
    const frame = deckFrame(home, obs.wind);
    if (self.below) {
      this.phase = 'spotted';
      this.armed = false;
      // Take turns: everyone below sees the same empty lift, and it only holds one aircraft.
      const myTurn = Math.floor(obs.time) % 24 === this.id % 24;
      return { raise: self.ready && (this.told(obs) ?? myTurn) && this.liftClear(obs, home, frame) };
    }
    if (self.onDeck >= 0 && this.phase === 'mission') this.phase = 'spotted';
    this.intent = { mode: this.phase, direction: self.forward };

    const at = frame.place(self.position), going = frame.motion(self.velocity);
    switch (this.phase) {
      case 'spotted': return this.waitToLaunch(obs, home, frame, at);
      case 'rolling': return this.roll(obs, home, frame, at, going);
      case 'climbing': return this.climbAway(obs, frame, at);
      case 'returning': return this.join(obs, home, frame, at);
      case 'groove': return this.approach(obs, home, frame, at, going);
      case 'waveoff': return this.goAround(obs, home, frame, at);
      case 'stopping': return this.stop(obs, home, frame, at, going);
      case 'taxiing': return this.taxi(obs, home, frame, at, going);
      default:
        if (this.wantsHome(self, obs)) { this.phase = 'returning'; return this.join(obs, home, frame, at); }
        return this.fight(obs);
    }
  }

  /** The deck it is on, or else the nearest friendly one fit to land on. */
  protected chooseHome(obs: Observation): ShipContact | undefined {
    const decks = obs.ships.filter((s) => s.team === obs.self.team && s.spec.flightDeck);
    return decks.find((s) => s.id === obs.self.onDeck) ?? decks.find((s) => !s.holes.length) ?? decks[0];
  }
  /** Has someone told this aircraft to go? Undefined when pilots decide for themselves. */
  protected told(_obs: Observation): boolean | undefined { return undefined; }

  protected fight(obs: Observation): Command {
    const command = this.mission.update(obs);
    const intent = (this.mission as { intent?: Intent }).intent;
    if (intent) this.intent = intent;
    return { gear: false, flaps: 0, hook: false, ...command };
  }
  /** Out of ammunition, bomb gone, or badly damaged. Replaceable, for pilots with other reasons to land. */
  wantsHome(self: SelfState, _obs?: Observation): boolean {
    const full = self.spec.guns.positions.length * self.spec.guns.roundsPerGun, h = self.health;
    const worst = Math.min(h.engine, h.controls, h.leftWing, h.rightWing, h.tail);
    return self.rounds < full * 0.08 || (this.armed && self.bombs === 0) || worst < 0.4;
  }

  /** Friends on this deck, or flying close by, in deck coordinates. */
  private neighbours(obs: Observation, home: ShipContact, frame: DeckFrame): { at: Vec3; going: Vec3; onDeck: boolean; contact: Contact }[] {
    return obs.contacts.filter((c) => c.team === obs.self.team && (c.onDeck === home.id || c.range < 4000))
      .map((c) => ({ at: frame.place(c.position), going: frame.motion(c.velocity), onDeck: c.onDeck === home.id, contact: c }));
  }
  private someoneLanding(obs: Observation, home: ShipContact, frame: DeckFrame, within: number): boolean {
    return this.neighbours(obs, home, frame).some((n) => !n.onDeck && n.at.z > 40 && n.at.z < within && Math.abs(n.at.x) < 60 && n.at.y < 110 && n.going.z < -8);
  }
  private liftClear(obs: Observation, home: ShipContact, frame: DeckFrame): boolean {
    const deck = home.spec.flightDeck!, lift = deck.elevators[deck.launchElevator];
    return !this.someoneLanding(obs, home, frame, 900) && !this.neighbours(obs, home, frame).some((n) =>
      n.onDeck && n.at.z > lift.z - 20 && (n.at.z < lift.z + 14 || Math.abs(n.going.z) > 1));
  }

  private waitToLaunch(obs: Observation, home: ShipContact, frame: DeckFrame, at: Vec3): Command {
    const { self } = obs, deck = home.spec.flightDeck!;
    const room = at.z + deck.halfLength - 8;
    const turning = Math.abs(turnTo(this.deckHeading, home.heading)) / obs.dt;
    this.deckHeading = home.heading;
    const windRight = turning < 0.006 && Math.abs(frame.crosswind) < 4 && takeoffRun(self, frame.headwind) * 1.1 < room;
    const blocked = this.neighbours(obs, home, frame).some((n) =>
      (n.onDeck && n.at.z < at.z + 1 && n.contact.id !== self.id) || (!n.onDeck && n.at.z < at.z && n.at.z > -210 && Math.abs(n.at.x) < 40 && n.at.y < 60));
    if (this.told(obs) !== false && windRight && !blocked && !this.craterAhead(home, at) && !this.someoneLanding(obs, home, frame, 550)) this.phase = 'rolling';
    return { throttle: 0, brakes: true, gear: true, flaps: 1, hook: false, pitch: 0, roll: 0, yaw: 0, fire: false };
  }

  private craterAhead(home: ShipContact, at: Vec3): boolean {
    return home.holes.some((h) => h.z < at.z + 4 && Math.abs(h.x - at.x) < 7);
  }

  /** Keep straight on deck with rudder and tail wheel, heading gently for a line down the deck. */
  private track(self: SelfState, home: ShipContact, at: Vec3, line: number): number {
    const heading = atan2(self.forward.x, -self.forward.z);
    const wanted = clamp((line - at.x) / 35, -0.25, 0.25);
    return clamp((wanted - turnTo(home.heading, heading)) * 3 + self.omega.y * 1.5, -1, 1);
  }

  private roll(obs: Observation, home: ShipContact, _frame: DeckFrame, at: Vec3, going: Vec3): Command {
    const { self } = obs;
    if (self.onDeck < 0 && (at.y > home.spec.deck + 4 || at.z < -home.spec.flightDeck!.halfLength)) this.phase = 'climbing';
    const flying = self.speed > stallOf(self, 1) * 1.1;
    const nose = flying ? 0.17 : 0.09;
    const pitch = going.z > -6 ? 0.1 : (nose - self.forward.y) * 4 - self.omega.x * 1.2;
    return {
      throttle: 1, brakes: false, gear: true, flaps: 1, hook: false, fire: false,
      pitch: clamp(pitch, -0.6, 0.8), roll: clamp(self.right.y * 2.5 + self.omega.z * 0.5, -1, 1), yaw: this.track(self, home, at, clamp(at.x, -5, 1)),
    };
  }

  private climbAway(obs: Observation, frame: DeckFrame, at: Vec3): Command {
    const { self } = obs, clean = stallOf(self, 0);
    const speed = self.speed / clean;
    if (self.altitude > 110 && (speed > 1.5 || (speed > 1.3 && self.altitude > 250))) { this.phase = 'mission'; this.mission = this.renew(); }
    // Build speed first, then climb. Edge to one side to leave the slipstream clear for the next aircraft.
    // Once safely up, level off until the flaps are in and the speed is there. A heavily loaded aircraft can otherwise
    // spend all its power on climbing and never get any faster.
    const safe = self.altitude > 110;
    const climb = clamp((speed - 1.0) * 14, self.altitude < 25 ? 0.5 : 0, safe ? 1 : 7);
    const track = addScaled(scale(frame.forward, 60), frame.right, at.z < -250 ? (this.id % 2 ? 14 : -14) : 0);
    return { ...flyPath(self, obs.wind, track, climb, 200), throttle: 1, brakes: false, hook: false, fire: false, gear: at.z > -140 || self.altitude < 24, flaps: speed > (safe ? 1.25 : 1.45) ? 0 : 1 };
  }

  /** Which carrier someone in the air seems to be waiting for: the one they are lined up behind, or else whose holding circle is nearest. */
  private bound(obs: Observation, position: Vec3): number {
    let best = -1, least = Infinity;
    for (const s of obs.ships) {
      if (s.team !== obs.self.team || !s.spec.flightDeck) continue;
      const p = deckFrame(s, obs.wind).place(position);
      const lined = Math.abs(p.x - CENTRE) < 200 && p.z > -100 && p.z < GATE + 900 && p.y < 200;
      const d = lined ? 0 : hypot(p.x - HOLD.x, p.z - HOLD.z);
      if (d < least) { least = d; best = s.id; }
    }
    return best;
  }

  /** Come round to a point astern, wait there if someone else is landing, then turn in. */
  private join(obs: Observation, home: ShipContact, frame: DeckFrame, at: Vec3): Command {
    const { self } = obs;
    const near = hypot(at.x, at.z) < 3500;
    const aligned = dot(normalize(v3(self.velocity.x, 0, self.velocity.z)), frame.forward) > 0.8;
    // Work out the landing schedule the way everyone else in the circuit will: those already on final approach first,
    // then by aircraft number, each a safe interval apart. Leave the holding circle in time for one's own slot.
    // Only wheels-down traffic bound for this deck counts, not a strike forming up overhead or the other carrier's circuit.
    // (Going by who is closest fails: that changes as they circle, and everyone gives way to everyone.)
    const others = this.neighbours(obs, home, frame).filter((n) => !n.onDeck && n.contact.wheels && this.bound(obs, n.contact.position) === home.id && n.at.y < 900 && hypot(n.at.x, n.at.z) < 4500 && (n.at.z > 0 || n.at.y > 160));
    const final = (n: { at: Vec3; going: Vec3 }) => n.at.z > -100 && Math.abs(n.at.x) < 260 && n.at.y < 230 && n.going.z < -5 && n.at.z < GATE + 1300;
    // Seconds to touchdown from final approach, which is fast at first and slow over the last 800 m.
    const remaining = (z: number) => Math.min(z, 800) / 20 + Math.max(0, z - 800) / 33;
    const arrival = (p: Vec3) => Math.max(hypot(p.x - CENTRE, p.z - GATE) / 52, (p.y - 150) / 7) + remaining(GATE) + 10;
    let slot = 0;
    for (const n of others) if (final(n)) slot = Math.max(slot, remaining(n.at.z) + INTERVAL);
    for (const n of others.filter((o) => !final(o) && o.contact.id < self.id).sort((p, q) => p.contact.id - q.contact.id)) slot = Math.max(slot, arrival(n.at)) + INTERVAL;
    const clear = arrival(at) >= slot && !home.holes.some((h) => Math.abs(h.x - CENTRE) < 8);
    const waiting = obs.time < this.aside;
    if (!waiting && clear && aligned && at.z > 800 && at.z < 2600 && Math.abs(at.x - CENTRE) < 200 && self.altitude < 230) { this.phase = 'groove'; this.lean = 0; }

    // Further out, cruise: the last few metres a second cost far more fuel than they are worth.
    const far = hypot(at.x, at.z) > 6000;
    let point: Vec3, height = waiting ? 1000 : far ? (obs.sky.cover > 0.3 ? 450 : 1100) : 135;
    if ((!clear && at.z > 500) || (waiting && !far)) {
      // Hold: circle to port of the ship's wake, stacked so that two holding aircraft do not meet.
      const c = HOLD, out = normalize(v3(at.x - c.x, 0, at.z - c.z));
      const wide = 520 + (this.id % 3) * 130, step = obs.sky.cover > 0.3 ? 20 : 42; // keep the stack below any cloud
      point = add(add(c, scale(out, wide)), v3(-out.z * 500, 0, out.x * 500));
      if (!waiting) height = 220 + (this.id % 14) * step;
    } else if (at.z < GATE && !(aligned && at.z > 800 && Math.abs(at.x) < 300)) point = v3(-900, 0, Math.min(at.z + 800, GATE + 700));
    else if (Math.abs(at.x) > 300) point = v3(CENTRE, 0, Math.min(at.z + 150, GATE + 900));
    else point = v3(CENTRE, 0, at.z - 700);
    const to = v3(point.x - at.x, 0, point.z - at.z);
    const course = normalize(add(scale(frame.right, to.x), scale(frame.forward, -to.z)));
    const cruise = Math.min(84, self.spec.cruise);
    const track = add(scale(course, near ? 58 : cruise), home.velocity);
    const climb = clamp((height - self.altitude) * 0.12, near ? -8 : -12, 6);
    const command = flyPath(self, obs.wind, track, climb, near ? Math.max(58, stallOf(self, 0) * 1.4) : cruise, near ? 1.45 : 2);
    const slow = near && self.speed < 78;
    const path = avoidTraffic(self, obs.contacts.filter((c) => c.onDeck < 0), self.forward);
    const dodge = path === self.forward ? {} : steer(self, path, { maxG: 3 });
    return { ...command, ...dodge, gear: slow, flaps: slow ? 1 : 0, hook: slow, brakes: false, fire: false };
  }

  private approach(obs: Observation, home: ShipContact, frame: DeckFrame, at: Vec3, going: Vec3): Command {
    const { self } = obs, deck = home.spec.flightDeck!;
    if (self.onDeck >= 0) { this.phase = 'stopping'; this.failed = 0; return this.stop(obs, home, frame, at, going); }
    const distance = at.z - deck.wires[0], above = at.y - deck.height;
    const wanted = 1.9 + SLOPE * Math.max(distance, 0);
    const others = this.neighbours(obs, home, frame);
    const foul = others.some((n) => n.onDeck && n.at.z > -96);
    const crowded = others.some((n) => !n.onDeck && n.at.z < at.z && n.at.z > -60 && at.z - n.at.z < 260 && Math.abs(n.at.x) < 120 && n.at.y < 150);
    const offLine = distance < 120 && distance > 25 && (Math.abs(at.x - CENTRE) > 5 || Math.abs(above - wanted) > 5);
    if ((foul && distance < 300) || (crowded && distance > 200) || offLine || distance < -60 || Math.abs(frame.crosswind) > 6 && distance < 800) {
      this.phase = 'waveoff';
      if (++this.failed >= PATIENCE) { this.failed = 0; this.aside = obs.time + ASIDE; }
      return this.goAround(obs, home, frame, at);
    }
    const closing = Math.max(-going.z, 5);
    // Correct for the drift itself, not only for being off the line: with a damaged wing the two never agree.
    const wantedDrift = clamp((CENTRE - at.x) * 0.12, -7, 7);
    this.lean = clamp(this.lean + (wantedDrift - going.x) * 0.3 * obs.dt, -12, 12);
    const sideways = wantedDrift - going.x * 0.2 + this.lean;
    const track = add(add(home.velocity, scale(frame.forward, closing)), scale(frame.right, sideways));
    const climb = clamp(-closing * SLOPE + (Math.min(wanted, 150) - above) * 0.45, -5, 3);
    return { ...flyPath(self, obs.wind, track, climb, stallOf(self, 1) * 1.2 + 12 * smoothstep(700, 1100, distance), 1.3), gear: true, flaps: 1, hook: true, brakes: false, fire: false };
  }

  private goAround(obs: Observation, home: ShipContact, frame: DeckFrame, at: Vec3): Command {
    const { self } = obs;
    if (self.altitude > 100 && (at.z < -350 || at.z > 300)) this.phase = 'returning';
    const sideways = clamp((-75 - at.x) * 0.3, -10, 10);
    const track = add(add(home.velocity, scale(frame.forward, 35)), scale(frame.right, sideways));
    const speed = self.speed / stallOf(self, 1);
    return { ...flyPath(self, obs.wind, track, clamp((speed - 1.0) * 22, 0.5, 6), 200), throttle: 1, gear: true, flaps: 1, hook: false, brakes: false, fire: false };
  }

  /** Wheels are down: wait for a cable, or go round again if every one was missed. */
  private stop(obs: Observation, home: ShipContact, frame: DeckFrame, at: Vec3, going: Vec3): Command {
    const { self } = obs, deck = home.spec.flightDeck!;
    const base = { gear: true, flaps: 1, fire: false, roll: clamp(self.right.y * 2.5, -1, 1), yaw: this.track(self, home, at, CENTRE) };
    if (self.hooked) {
      this.stillFor = Math.abs(going.z) < 1 ? this.stillFor + obs.dt : 0;
      if (this.stillFor > 0.6) { this.phase = 'taxiing'; this.stillFor = 0; }
      return { ...base, throttle: 0, pitch: 0.5, hook: true, brakes: false };
    }
    const last = deck.wires[deck.wires.length - 1];
    if (at.z < last - 8) {
      const clear = !this.neighbours(obs, home, frame).some((n) => n.onDeck && n.at.z < at.z);
      if (clear && -going.z > 9) { this.phase = 'rolling'; return this.roll(obs, home, frame, at, going); }
      if (Math.abs(going.z) < 1.5) this.phase = 'taxiing';
      return { ...base, throttle: 0, pitch: 0.4, hook: false, brakes: true };
    }
    // A slight flare of the stick keeps the tail, and so the hook, on the deck.
    return { ...base, throttle: 0, pitch: clamp((0.2 - self.forward.y) * 4 - self.omega.x, -0.3, 0.8), hook: true, brakes: false };
  }

  /** Roll forward to the bow lift and go below. */
  private taxi(obs: Observation, home: ShipContact, frame: DeckFrame, at: Vec3, going: Vec3): Command {
    const { self } = obs, lifts = home.spec.flightDeck!.elevators;
    // The nearest lift ahead clears the landing area soonest.
    const lift = lifts[1].z < at.z - 6 || (this.lift === 1 && at.z > lifts[1].z - 3.5) ? lifts[1] : lifts[0];
    this.lift = lifts.indexOf(lift);
    const togo = at.z - lift.z, speed = -going.z;
    const queue = this.neighbours(obs, home, frame).filter((n) => n.onDeck && n.at.z < at.z).reduce((d, n) => Math.min(d, at.z - n.at.z - 16), Infinity);
    const room = Math.min(togo, queue), arrived = Math.abs(togo) < 3.5;
    const wanted = arrived ? 0 : clamp(room * 0.4, -0.5, 11);
    const hold = arrived || room < 1 || speed > wanted + 1.5;
    if (togo < -4) { this.phase = 'spotted'; }
    return {
      throttle: hold ? 0 : clamp(0.16 + (wanted - speed) * 0.12, 0, 0.7), brakes: hold, stow: arrived, hook: false, gear: true, flaps: 0, fire: false,
      pitch: 0.4, roll: 0, yaw: this.track(self, home, at, lift.x),
    };
  }
}
/** Give any fighter or bomber pilot the skills to work from a carrier. */
export const fromCarrier = (pilot: ControllerFactory): ControllerFactory => (info) => new CarrierPilot(() => pilot(info), info.id);

/** What the landing signal officer on the stern would tell a pilot, and how far off the ideal path they are (metres). */
export interface Paddles { call: string; high: number; right: number; distance: number }
export function paddles(self: SelfState, ship: ShipContact, wind: Vec3): Paddles | null {
  const deck = ship.spec.flightDeck;
  if (!deck || self.onDeck >= 0) return null;
  const frame = deckFrame(ship, wind), at = frame.place(self.position), going = frame.motion(self.velocity);
  const distance = at.z - deck.wires[0];
  if (distance < 0 || distance > 2600 || Math.abs(at.x) > 500 || going.z > -3) return null;
  const high = at.y - deck.height - 1.9 - SLOPE * distance, right = at.x - CENTRE;
  const fast = self.speed / (stallOf(self, self.flaps) * 1.2), slack = 1.5 + distance * 0.012;
  const call = self.hook < 0.5 || self.gear < 0.9 ? 'Gear, flaps and hook down (L)'
    : fast < 0.93 ? 'Too slow, add power' : high < -slack ? 'You are low' : high > slack ? 'You are high'
    : right > slack ? 'Come left' : right < -slack ? 'Come right' : fast > 1.25 ? 'Too fast, ease the throttle'
    : distance < 45 ? 'Cut the throttle!' : 'Looking good, hold it';
  return { call, high, right, distance };
}

/** Steams into the wind whenever aircraft are on deck, below, or coming home; otherwise holds the original course. */
export const baselineCaptain = (always = false): Captain => {
  const cruise: Record<number, number> = {};
  return ({ wind, ships, aircraft }) => {
    const orders: Record<number, number> = {};
    const flying = always || aircraft.some((a) => a.onDeck >= 0 || a.below || a.gear > 0.5);
    const calm = hypot(wind.x, wind.z) < 0.5;
    for (const s of ships) {
      cruise[s.id] ??= s.heading;
      orders[s.id] = flying && !calm ? atan2(-wind.x, wind.z) : cruise[s.id];
    }
    return orders;
  };
};
