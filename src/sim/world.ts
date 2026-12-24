import { exp, hypot, log } from './exact.ts';
import { type Wire, aircraftTouch, fromShip, hookTip, pullWire, restingPose, shipPointVelocity, toShip, touchDeck, wireLength } from './deck.ts';
import {
  type Captain, type Command, type Contact, type Headquarters, type HeadquartersView, type RadioMessage, type Transmission, HQ, RADIO,
} from './controller.ts';
import type { Controller, ControllerFactory, ShipContact, Team } from './controller.ts';
import { type FlightState, levelFlight, stepFlight } from './flight.ts';
import {
  type Quat, type Vec3, add, addScaled, attitude, distance, dot, length, makeRng, normalize, multiply, rotate, square, sub, unrotate, v3,
} from './math.ts';
import {
  FIRE_TIME, HEAVY_GUN, LEAD_ERROR, LIGHT_GUN, type Mount, REPAIR_TIME, SHIPS, SHIP_ID, type Ship, type ShipEntry, type ShipSpec, appearance, createShip, fireGuns, insideShip, moveShip, shipDistance, sweep,
} from './ships.ts';
import { type AircraftSpec, type AircraftType, COMPONENTS, type Component, SPECS } from './specs.ts';
import { CLOUD, type Weather } from './weather.ts';

/** Default time to repair and refuel in the hangar. */
export const TURNAROUND = 40;
export const TICK = 1 / 120;
/** Controllers run at 30 Hz, or a tenth of that in the hangar, where nothing moves. */
const CONTROL_INTERVAL = 4;
const BELOW = 10;
const ROUND_DRAG = 0.0008;
const ROUND_LIFE = 2.4;
export const VISUAL_RANGE = 12000;
/** How far away a ship can be seen: a fleet's wakes show up much further from height. */
export const shipSight = (altitude: number) => 8000 + 14000 * Math.min(1, altitude / 2000);
/** Sideways speed error of a released bomb, metres per second (one standard deviation). */
const BOMB_SCATTER = 8.5;
/** Torpedoes: how they run, and what they can stand on the way into the water. */
export const TORPEDO = { speed: 20, reach: 3500, dud: 0.2, maxHeight: 75, maxSpeed: 82, damage: 1.9 };
/** Homing beacon: within this distance of a friendly carrier, crews know exactly where they are. */
const BEACON = 30000;
/** Typical navigation error, as a share of the distance flown beyond the beacon. */
const NAVIGATION = 0.055;
export const RADAR = { range: 30000, floor: 150 };
const CELL = 64;
/** Points for sinking each type of ship, where an aircraft counts one. Damage counts in proportion. */
export const POINTS = { carrier: 20, cruiser: 8, oiler: 8, destroyer: 5 };

export interface Aircraft extends FlightState {
  id: number;
  team: Team;
  type: AircraftType;
  spec: AircraftSpec;
  pilot: string;
  controller: Controller;
  command: Required<Command>;
  /** alive: in action, in the air or on deck. hangar: below decks. falling: wrecked but still there. gone: removed. */
  status: 'alive' | 'hangar' | 'falling' | 'gone';
  /** Index of the ship whose deck the wheels are on, or -1. */
  deck: number;
  /** Standing still with the brakes on: fixed to the deck. */
  parked: { position: Vec3; rotation: Quat } | null;
  wire: Wire | null;
  hookZ: number;
  readyAt: number;
  /** When arming in the hangar will be done; 0 if nobody is at it. */
  armedAt: number;
  /** Which flight this is for this aircraft, and which way its navigator is wrong on it. */
  sortie: number;
  drift: { x: number; z: number };
  claim: 'hit' | 'miss' | null;
  /** Wrecked on deck, to be pushed over the side rather than explode. */
  wreck: boolean;
  health: Record<Component, number>;
  rounds: number;
  bombs: number;
  /** Fuel, 1 full .. 0 dry. */
  tank: number;
  inbox: RadioMessage[];
  radioAt: number;
  gunTimer: number;
  nextGun: number;
  burning: boolean;
  /** When a burning or falling aircraft blows up. */
  fuse: number;
  lastHitBy: number;
  kills: number;
  damageDealt: number;
  outsideFor: number;
}
export interface Round { owner: number; team: Team; damage: number; born: number; origin: Vec3; velocity: Vec3; position: Vec3 }

export interface Bomb { id: number; owner: number; team: Team; origin: Vec3; velocity: Vec3; born: number; position: Vec3; torpedo: boolean }
/** Running just under the surface. */
export interface Torpedo { id: number; owner: number; team: Team; from: Vec3; velocity: Vec3; born: number; position: Vec3; dud: boolean }
interface Shell { team: Team; owner: number; at: number; position: Vec3 }

export type SimEvent =
  | { kind: 'shot'; time: number; team: Team; owner: number; origin: Vec3; velocity: Vec3 }
  | { kind: 'hit'; time: number; target: number; by: number; component: Component; position: Vec3; velocity: Vec3 }
  | { kind: 'destroyed'; time: number; target: number; by: number; cause: string }
  | { kind: 'explosion'; time: number; target: number; position: Vec3; velocity: Vec3 }
  | { kind: 'splash'; time: number; target: number; position: Vec3 }
  | { kind: 'drop'; time: number; bomb: number; owner: number; origin: Vec3; velocity: Vec3 }
  /** A bomb arriving, on a ship (target set) or in the sea. */
  | { kind: 'impact'; time: number; bomb: number; by: number; target: number | null; position: Vec3; torpedo?: boolean }
  | { kind: 'muzzle'; time: number; owner: number; position: Vec3; direction: Vec3 }
  | { kind: 'flak'; time: number; team: Team; position: Vec3 }
  /** An anti-aircraft gun knocked out. */
  | { kind: 'gun'; time: number; ship: number; by: number; position: Vec3 }
  | { kind: 'radio'; time: number; team: Team; from: number; to: number | 'all'; body: unknown }
  | { kind: 'ricochet'; time: number; position: Vec3 }
  | { kind: 'takeoff'; time: number; id: number; ship: number }
  | { kind: 'touchdown'; time: number; id: number; ship: number; sink: number; position: Vec3 }
  | { kind: 'trap'; time: number; id: number; ship: number; wire: number }
  /** A wreck pushed over the side. */
  | { kind: 'cleared'; time: number; target: number; position: Vec3 }
  | { kind: 'sunk'; time: number; target: number; by: number };

export interface Entry {
  team: Team;
  type: AircraftType;
  pilot: string;
  create: ControllerFactory;
  position: Vec3;
  heading: number;
  speed: number;
  /** Start parked on a ship instead: index into `ships`, and place on its deck. */
  deck?: { ship: number; x: number; z: number; /** Start in the hangar, ready to come up. */ below?: boolean };
  /** Start with gear, flaps and hook down. */
  landing?: boolean;
}
export interface WorldOptions { seed: number; entries: Entry[]; ships?: ShipEntry[]; wind?: Vec3; turnaround?: number; /** Seconds to load a bomb or torpedo in the hangar. 0: done as part of the turnaround. */ arming?: number; weather?: Weather; captains?: Partial<Record<Team, Captain>>; headquarters?: Partial<Record<Team, Headquarters>>; /** Nobody to fight: carry on until the time limit. */ practice?: boolean; timeLimit?: number; arenaRadius?: number }
export interface Result { winner: Team | 'draw'; reason: string; time: number }

/** Closed form for quadratic drag plus gravity, shared with the renderer so tracers match real rounds. */
export function roundPosition(origin: Vec3, velocity: Vec3, age: number): Vec3 {
  const speed = length(velocity);
  const p = addScaled(origin, velocity, log(1 + ROUND_DRAG * speed * age) / (ROUND_DRAG * speed));
  p.y -= 4.905 * age * age;
  return p;
}
/** Bombs fall without drag, so where they will land can be computed exactly. */
export const bombPosition = (origin: Vec3, velocity: Vec3, age: number): Vec3 => {
  const p = addScaled(origin, velocity, age);
  p.y -= 4.905 * age * age;
  return p;
};
/** Time for a round to cover a distance, ignoring gravity. */
export const roundFlightTime = (speed: number, dist: number) => (exp(ROUND_DRAG * dist) - 1) / (ROUND_DRAG * speed);

export class World {
  time = 0;
  tick = 0;
  readonly aircraft: Aircraft[] = [];
  readonly ships: Ship[] = [];
  readonly rounds: Round[] = [];
  readonly bombs: Bomb[] = [];
  readonly torpedoes: Torpedo[] = [];
  private shells: Shell[] = [];
  private nextBomb = 0;
  private readonly coarse = new Map<string, Aircraft[]>();
  private coarseTick = -1;
  private sightings: Omit<Contact, 'range'>[] = [];
  private sightingsTick = -1;
  private readonly ranges: number[] = [];
  /** Events from the most recent tick. */
  events: SimEvent[] = [];
  result: Result | null = null;
  readonly timeLimit: number;
  readonly arenaRadius: number;
  readonly seed: number;
  readonly wind: Vec3;
  private readonly practice: boolean;
  private readonly turnaround: number;
  private readonly arming: number;
  readonly weather: Weather | null;
  private readonly captains: Partial<Record<Team, Captain>>;
  private readonly headquarters: Partial<Record<Team, Headquarters>>;
  private waves: { at: number; team: Team; from: number; to: number | 'all'; body: unknown }[] = [];
  private readonly hqInbox: Record<Team, RadioMessage[]> = { red: [], blue: [] };
  private readonly random: () => number;
  private readonly grid = new Map<number, Aircraft[]>();

  constructor(options: WorldOptions) {
    this.seed = options.seed;
    this.timeLimit = options.timeLimit ?? 300;
    this.arenaRadius = options.arenaRadius ?? 15000;
    this.random = makeRng(options.seed);
    this.wind = options.wind ?? v3();
    this.turnaround = options.turnaround ?? TURNAROUND;
    this.arming = options.arming ?? 0;
    this.weather = options.weather ?? null;
    this.practice = options.practice ?? false;
    this.captains = options.captains ?? {};
    this.headquarters = options.headquarters ?? {};
    options.ships?.forEach((e, i) => this.ships.push(createShip(e, i, this.random)));
    options.entries.forEach((e, id) => {
      const spec: AircraftSpec = SPECS[e.type];
      const rotation = attitude(e.heading, 0.01);
      this.aircraft.push({
        ...levelFlight(e.position, rotation, addScaled(this.wind, rotate(rotation, v3(0, 0, -1)), e.speed)),
        id, team: e.team, type: e.type, spec, pilot: e.pilot,
        controller: e.create({ id, team: e.team, type: e.type, random: makeRng((options.seed * 7919 + id * 104729) >>> 0) }),
        command: { pitch: 0, roll: 0, yaw: 0, throttle: 0.8, fire: false, drop: false, brakes: false, gear: false, flaps: 0, hook: false, stow: false, raise: false, arm: false, radio: { to: HQ, body: null } },
        status: 'alive',
        health: { engine: 1, controls: 1, fuel: 1, leftWing: 1, rightWing: 1, tail: 1 },
        rounds: spec.guns.positions.length * spec.guns.roundsPerGun,
        bombs: spec.bombs?.count ?? 0, load: spec.bombs ? spec.bombs.count * spec.bombs.mass : 0,
        gunTimer: 0, nextGun: 0, burning: false, fuse: Infinity, lastHitBy: -1, kills: 0, damageDealt: 0, outsideFor: 0,
        deck: -1, parked: null, wire: null, hookZ: 0, readyAt: 0, armedAt: 0, sortie: 0, drift: { x: 0, z: 0 }, claim: null, wreck: false,
        tank: 1, inbox: [], radioAt: 0,
      });
      if (e.landing) this.aircraft[id].gear = this.aircraft[id].flaps = this.aircraft[id].hook = 1;
      if (e.deck?.below) {
        this.aircraft[id].deck = e.deck.ship;
        this.aircraft[id].status = 'hangar';
        this.aircraft[id].position = { ...this.ships[e.deck.ship].position };
        if (this.arming > 0) this.disarm(this.aircraft[id]);
      } else if (e.deck) this.park(this.aircraft[id], e.deck.ship, e.deck.x, e.deck.z);
    });
  }

  step(): void {
    this.events = [];
    if (this.waves.length) this.deliver();
    if (this.tick % 120 === 0) this.runCaptains();
    if (this.tick % CONTROL_INTERVAL === 0) this.runControllers();
    for (const s of this.ships) {
      moveShip(s, this.time, TICK);
      if (s.holes.length && this.tick % 120 === 0) s.holes = s.holes.filter((h) => h.until > this.time);
    }
    for (const a of this.aircraft) {
      if (a.status === 'alive' || a.status === 'falling') this.fly(a);
      else if (a.status === 'hangar') {
        a.position = { ...this.ships[a.deck].position };
        if (a.armedAt && this.time >= a.armedAt) { a.armedAt = 0; this.load(a); }
      }
    }
    this.collide();
    this.fireShips();
    this.moveRounds();
    this.moveBombs();
    if (this.torpedoes.length) this.moveTorpedoes();
    this.tick++;
    this.time = this.tick * TICK;
    if (!this.result) this.judge();
  }

  /** What an aircraft can see: everything in visual range except a blind cone low behind the tail. */
  contactsFor(a: Aircraft): Contact[] {
    if (this.sightingsTick !== this.tick) {
      // One snapshot per aircraft, shared by everyone who can see it and frozen so nobody can alter it.
      this.sightingsTick = this.tick;
      this.sightings = this.aircraft.filter((b) => b.status === 'alive').map((b) => ({
        id: b.id, team: b.team, type: b.type, onDeck: b.deck < 0 ? -1 : this.ships[b.deck].id, wheels: b.gear > 0.5,
        position: Object.freeze({ ...b.position }), velocity: Object.freeze({ ...b.velocity }),
        forward: Object.freeze(rotate(b.rotation, v3(0, 0, -1))), up: Object.freeze(rotate(b.rotation, v3(0, 1, 0))),
      }));
    }
    const back = rotate(a.rotation, v3(0, 0, 1));
    const blind = normalize(addScaled(back, rotate(a.rotation, v3(0, 1, 0)), -0.45));
    const { x, y, z } = a.position;
    // Keep only the nearest few of each side: enough to fight with, and it keeps huge battles fast.
    const friends: number[] = [], enemies: number[] = [];
    const ranges = this.ranges;
    this.sightings.forEach((s, i) => {
      if (s.id === a.id) return;
      const p = s.position, dx = p.x - x, dy = p.y - y, dz = p.z - z;
      const range = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (this.weather && range > 600 && range < VISUAL_RANGE && range > VISUAL_RANGE * this.weather.clearness(a.position, p, this.time)) return;
      const list = s.team === a.team ? friends : enemies, limit = s.team === a.team ? 12 : 20;
      if (range > VISUAL_RANGE || (list.length === limit && range >= ranges[list[limit - 1]])) return;
      // From the hangar the whole deck can be seen.
      if (a.status !== 'hangar' && dx * blind.x + dy * blind.y + dz * blind.z > 0.9 * range) return;
      ranges[i] = range;
      let k = list.length < limit ? list.length : limit - 1;
      for (; k > 0 && ranges[list[k - 1]] > range; k--) list[k] = list[k - 1];
      list[k] = i;
    });
    const off = this.lost(a);
    return [...friends, ...enemies].sort((p, q) => ranges[p] - ranges[q]).map((i) => {
      const s = this.sightings[i];
      return { ...s, range: ranges[i], ...(off ? { position: add(s.position, off) } : {}) };
    });
  }

  /** How far out a crew's idea of its own position is, or null if they know exactly where they are. */
  private lost(a: Aircraft): Vec3 | null {
    if (a.sortie === 0 || a.deck >= 0) return null;
    let nearest = Infinity;
    for (const s of this.ships) if (s.team === a.team && s.spec.flightDeck && s.health > 0) nearest = Math.min(nearest, hypot(s.position.x - a.position.x, s.position.z - a.position.z));
    if (nearest <= BEACON || nearest === Infinity) return null;
    return v3(a.drift.x * (nearest - BEACON), 0, a.drift.z * (nearest - BEACON));
  }
  /** Where a crew believes itself to be. */
  believed(a: Aircraft): Vec3 { const off = this.lost(a); return off ? add(a.position, off) : { ...a.position }; }

  /** An enemy ship as `observer` sees it: a silhouette, not a file card. */
  private stranger(s: Ship, from: Vec3, observer: number): ShipContact {
    const range = shipDistance(s, from), type = appearance(s.type, s.id, observer, range), spec: ShipSpec = SHIPS[type === 'unknown' ? 'cruiser' : type];
    const guns = spec.lightGuns.length + spec.heavyGuns.length;
    return {
      id: s.id, team: s.team, type, position: { ...s.position }, velocity: { ...s.velocity }, range, health: 1, burning: this.time < s.burningUntil,
      rotation: { ...s.rotation }, heading: s.heading, spec, holes: [], guns: { working: guns, total: guns },
    };
  }
  private shipContact(s: Ship, from: Vec3): ShipContact {
    return {
      id: s.id, team: s.team, type: s.type, position: { ...s.position }, velocity: { ...s.velocity }, range: shipDistance(s, from),
      health: s.health, burning: this.time < s.burningUntil, rotation: { ...s.rotation }, heading: s.heading, spec: s.spec,
      holes: s.holes.map(({ x, z }) => ({ x, z })), guns: { working: s.mounts.filter((m) => m.health > 0).length, total: s.mounts.length },
    };
  }

  private ownShips: ShipContact[] = [];
  private ownShipsTick = -1;
  private shipsInSight(a: Aircraft): ShipContact[] {
    // As with aircraft, one snapshot per ship is shared by everyone.
    if (this.ownShipsTick !== this.tick) {
      this.ownShipsTick = this.tick;
      this.ownShips = this.ships.map((s) => {
        const c = this.shipContact(s, s.position);
        for (const part of [c.position, c.velocity, c.rotation, c.guns, c.holes]) Object.freeze(part);
        return c;
      });
    }
    const list: ShipContact[] = [], sight = shipSight(a.position.y), off = this.lost(a);
    for (const s of this.ships) {
      if (s.health <= 0) continue;
      const range = shipDistance(s, a.position), seen = range < sight && (range < 600 || !this.weather || range < sight * this.weather.clearness(a.position, s.position, this.time));
      if (!seen && s.team !== a.team) continue;
      const c = s.team === a.team ? { ...this.ownShips[s.id - SHIP_ID], range } : this.stranger(s, a.position, a.id * 64 + a.sortie);
      if (seen && off) c.position = add(c.position, off);
      list.push(c);
    }
    return list.sort((p, q) => p.range - q.range);
  }

  /** Put a message on the air. Oversized or unserialisable ones are lost. */
  private transmit(team: Team, from: number, t: Transmission): void {
    let text: string | undefined;
    try { text = JSON.stringify(t.body); } catch { return; }
    if (!text || text.length > RADIO.limit || (t.to !== 'all' && !Number.isInteger(t.to))) return;
    const body: unknown = JSON.parse(text);
    this.waves.push({ at: this.time + RADIO.delay, team, from, to: t.to, body });
    this.events.push({ kind: 'radio', time: this.time, team, from, to: t.to, body });
  }
  private deliver(): void {
    const later: typeof this.waves = [];
    for (const w of this.waves) {
      if (w.at > this.time) { later.push(w); continue; }
      const message: RadioMessage = { from: w.from, time: this.time, body: w.body };
      if (w.to === HQ || w.to === 'all') this.hqInbox[w.team].push(message);
      if (w.to === HQ) continue;
      for (const a of this.aircraft)
        if (a.team === w.team && a.id !== w.from && (w.to === 'all' || w.to === a.id) && (a.status === 'alive' || a.status === 'hangar')) a.inbox.push(message);
    }
    this.waves = later;
  }

  private headquartersView(team: Team): HeadquartersView {
    const ours = this.ships.filter((s) => s.team === team && s.health > 0);
    const inbox = this.hqInbox[team];
    this.hqInbox[team] = [];
    const near = (p: Vec3, range: number, s: Ship) => hypot(p.x - s.position.x, p.z - s.position.z) < range;
    return {
      time: this.time, wind: { ...this.wind }, radio: inbox, ships: ours.map((s) => this.shipContact(s, s.position)),
      sighted: this.ships.filter((s) => s.team !== team && s.health > 0 && ours.some((o) => near(s.position, shipSight(300), o))).map((s) => {
        const o = ours.reduce((best, x) => (shipDistance(x, s.position) < shipDistance(best, s.position) ? x : best));
        return this.stranger(s, o.position, o.id);
      }),
      torpedoes: this.torpedoes.filter((t) => t.team !== team && ours.some((o) => near(t.position, 2500, o))).map((t) => ({ position: { ...t.position }, velocity: { ...t.velocity } })),
      banks: this.weather ? this.weather.banks.map((b) => ({ x: b.x + this.wind.x * this.time, z: b.z + this.wind.z * this.time, radius: b.radius })).filter((b) => near(v3(b.x, 0, b.z), 70000 + b.radius, ours[0])) : [],
      cover: (x, z) => (this.weather && near(v3(x, 0, z), 70000, ours[0]) ? this.weather.cover(x, z, this.time) : 0),
      radar: this.aircraft.filter((a) => a.team !== team && a.status === 'alive' && a.position.y > RADAR.floor && ours.some((o) => o.type === 'carrier' && near(a.position, RADAR.range, o)))
        .map((a) => ({ x: Math.round(a.position.x / 500) * 500, z: Math.round(a.position.z / 500) * 500 })),
      aircraft: this.aircraft.filter((a) => a.team === team && (a.status === 'alive' || a.status === 'hangar')).map((a) => ({
        id: a.id, type: a.type, position: this.believed(a), velocity: { ...a.velocity }, onDeck: a.deck < 0 ? -1 : this.ships[a.deck].id,
        below: a.status === 'hangar', ready: a.status === 'hangar' && this.time >= a.readyAt, arming: a.armedAt ? a.armedAt - this.time : 0, gear: a.gear, rounds: a.rounds, bombs: a.bombs,
        endurance: a.tank * a.spec.endurance, condition: Math.min(...COMPONENTS.map((c) => a.health[c])),
      })),
    };
  }

  private runCaptains(): void {
    for (const team of ['red', 'blue'] as const) {
      const staff = this.headquarters[team];
      if (staff && this.ships.some((s) => s.team === team && s.health > 0)) {
        try {
          const orders = staff.update(this.headquartersView(team));
          for (const s of this.ships) if (s.team === team && Number.isFinite(orders.helm?.[s.id])) s.helm = orders.helm![s.id];
          for (const t of (orders.radio ?? []).slice(0, 200)) this.transmit(team, HQ, t);
        } catch (error) { console.error(`${team} headquarters threw:`, error); }
        continue;
      }
      const captain = this.captains[team];
      if (!captain) continue;
      const ours = this.ships.filter((s) => s.team === team && s.health > 0);
      if (!ours.length) continue;
      const orders = captain({
        time: this.time, wind: { ...this.wind }, ships: ours.map((s) => this.shipContact(s, s.position)),
        aircraft: this.aircraft.filter((a) => a.team === team && (a.status === 'alive' || a.status === 'hangar')).map((a) => ({
          id: a.id, position: { ...a.position }, velocity: { ...a.velocity }, onDeck: a.deck < 0 ? -1 : this.ships[a.deck].id,
          below: a.status === 'hangar', gear: a.gear,
        })),
      });
      for (const s of ours) if (Number.isFinite(orders[s.id])) s.helm = orders[s.id];
    }
  }

  private runControllers(): void {
    // All controllers see the same instant, so the order they run in cannot matter.
    const decisions: [Aircraft, Command][] = [];
    for (const a of this.aircraft) {
      if (a.status !== 'alive' && a.status !== 'hangar') continue;
      const below = a.status === 'hangar';
      if (below && (this.tick / CONTROL_INTERVAL + a.id) % BELOW !== 0) continue;
      let command: Command = {};
      try {
        const air = sub(a.velocity, this.wind);
        command = a.controller.update({
          time: this.time, dt: CONTROL_INTERVAL * TICK * (below ? BELOW : 1), arenaRadius: this.arenaRadius, wind: { ...this.wind }, contacts: this.contactsFor(a),
          radio: a.inbox.splice(0),
          ships: this.shipsInSight(a), sky: { cover: this.weather?.cover(a.position.x, a.position.z, this.time) ?? 0, ...CLOUD },
          self: {
            id: a.id, team: a.team, type: a.type, spec: a.spec,
            position: this.believed(a), velocity: { ...a.velocity }, airVelocity: air, rotation: { ...a.rotation }, omega: { ...a.omega },
            forward: rotate(a.rotation, v3(0, 0, -1)), up: rotate(a.rotation, v3(0, 1, 0)), right: rotate(a.rotation, v3(1, 0, 0)),
            speed: length(air), altitude: a.position.y, alpha: a.alpha, g: a.g, throttle: a.surfaces.throttle,
            rounds: a.rounds, bombs: a.bombs, claim: a.claim, endurance: a.tank * a.spec.endurance, health: { ...a.health }, burning: a.burning,
            gear: a.gear, flaps: a.flaps, hook: a.hook, onDeck: a.deck < 0 ? -1 : this.ships[a.deck].id, hooked: a.wire !== null,
            below: a.status === 'hangar', ready: a.status === 'hangar' && this.time >= a.readyAt,
          },
        }) ?? {};
      } catch (error) {
        // A crashing controller costs that aircraft its inputs, not the whole match.
        console.error(`controller "${a.pilot}" (aircraft ${a.id}) threw:`, error);
      }
      decisions.push([a, command]);
    }
    for (const [a, c] of decisions) {
      for (const k of ['pitch', 'roll', 'yaw', 'throttle', 'flaps'] as const) {
        const value = c[k];
        if (typeof value === 'number' && Number.isFinite(value)) a.command[k] = value;
      }
      for (const k of ['fire', 'brakes', 'gear', 'hook'] as const) if (c[k] !== undefined) a.command[k] = c[k] === true;
      for (const k of ['drop', 'stow', 'raise'] as const) a.command[k] = c[k] === true;
      if (c.radio && this.time >= a.radioAt) { a.radioAt = this.time + RADIO.interval; this.transmit(a.team, a.id, c.radio); }
      if (a.status === 'hangar' && a.spec.bombs && this.arming > 0 && this.time >= a.readyAt) {
        if (c.arm === true && !a.bombs && !a.armedAt) a.armedAt = this.time + this.arming;
        else if (c.arm === false && a.armedAt) a.armedAt = 0;
        else if (c.arm === false && a.bombs) { this.disarm(a); a.readyAt = this.time + this.arming / 2; }
      }
      if (a.status === 'hangar' && a.command.raise && this.time >= a.readyAt && !a.armedAt) {
        const deck = this.ships[a.deck].spec.flightDeck!, lift = deck.elevators[deck.launchElevator];
        this.park(a, a.deck, lift.x, lift.z);
      }
    }
  }

  /** Stand an aircraft on a deck, facing the bow. */
  private park(a: Aircraft, ship: number, x: number, z: number): void {
    const { pitch, height } = restingPose(a.spec), s = this.ships[ship];
    a.status = 'alive';
    a.deck = ship;
    a.parked = { position: v3(x, s.spec.flightDeck!.height + height, z), rotation: attitude(0, pitch) };
    a.gear = a.flaps = 1;
    a.hook = 0;
    a.surfaces = { pitch: 0, roll: 0, yaw: 0, throttle: 0 };
    Object.assign(a.command, { throttle: 0, brakes: true, gear: true, flaps: 1, hook: false, fire: false });
    this.holdOnDeck(a, s);
  }
  private holdOnDeck(a: Aircraft, s: Ship): void {
    a.position = fromShip(s, a.parked!.position);
    a.rotation = multiply(s.rotation, a.parked!.rotation);
    a.velocity = shipPointVelocity(s, a.parked!.position, TICK);
    a.omega = v3();
    a.g = 1;
    a.alpha = 0;
  }

  /** Contact between one aircraft and any ship it is close to. Returns the outside forces for the flight model. */
  private meetShips(a: Aircraft): { force: Vec3; torque: Vec3 } {
    let force = v3(), torque = v3();
    const was = a.deck;
    a.deck = -1;
    if (a.position.y > 60) { a.wire = null; return { force, torque }; }
    this.ships.forEach((s, i) => {
      const deck = s.spec.flightDeck, reach = s.spec.length / 2 + 12;
      if (Math.abs(a.position.x - s.position.x) > reach || Math.abs(a.position.z - s.position.z) > reach) return;
      if (!deck) {
        if (insideShip(s, a.position)) this.crash(a, 'flew into a ship', false);
        return;
      }
      const c = touchDeck(a, a.spec, s, a.command.brakes, TICK);
      force = add(force, c.force);
      torque = add(torque, c.torque);
      if (c.touching) {
        a.deck = i;
        if (was < 0 && a.status === 'alive') {
          const relative = sub(a.velocity, shipPointVelocity(s, toShip(s, a.position), TICK));
          this.events.push({ kind: 'touchdown', time: this.time, id: a.id, ship: s.id, sink: -relative.y, position: { ...a.position } });
        }
      }
      if (c.crash) this.crash(a, c.crash, c.crash !== 'flew into a ship' && c.crash !== 'hit the island');

      // The hook catches a cable if it is touching the deck as it passes over one.
      const tip = toShip(s, add(a.position, rotate(a.rotation, hookTip(a.spec))));
      if (a.hook > 0.9 && !a.wire && a.status === 'alive' && Math.abs(tip.x) < deck.wireReach && tip.y < deck.height + 0.12 && tip.y > deck.height - 1.5) {
        const index = deck.wires.findIndex((z) => a.hookZ > z && tip.z <= z);
        if (index >= 0) {
          a.wire = { ship: i, index, payout: wireLength(s, index, a.spec, a) };
          this.events.push({ kind: 'trap', time: this.time, id: a.id, ship: s.id, wire: index + 1 });
        }
      }
      a.hookZ = tip.z;
      if (a.wire && a.wire.ship === i) {
        if (a.hook < 0.5) a.wire = null;
        else {
          const pull = pullWire(a, a.spec, s, a.wire, TICK);
          force = add(force, pull.force);
          torque = add(torque, pull.torque);
        }
      }
    });
    if (was >= 0 && a.deck < 0 && a.status === 'alive') {
      if (a.position.y > 5) {
        const wrong = () => (this.random() + this.random() + this.random() - 1.5) * 2 * NAVIGATION;
        a.sortie++;
        a.drift = { x: wrong(), z: wrong() };
      }
      this.events.push({ kind: 'takeoff', time: this.time, id: a.id, ship: this.ships[was].id });
    }
    return { force, torque };
  }

  /** Wreck an aircraft. A wreck that stays on a deck blocks it until the crew clears it. */
  private crash(a: Aircraft, cause: string, staysOnDeck: boolean): void {
    if (a.status === 'alive') { a.lastHitBy = -1; this.destroy(a, cause); }
    else if (a.wreck) return;
    a.wreck = staysOnDeck;
    a.fuse = staysOnDeck ? this.time + 15 + 10 * this.random() : this.time;
  }

  private fly(a: Aircraft): void {
    const c = a.command, h = a.health;
    if (a.status === 'falling') Object.assign(c, { pitch: 0, throttle: 0, fire: false, brakes: a.wreck });
    const toward = (now: number, want: number, seconds: number) => now + Math.max(-TICK / seconds, Math.min(TICK / seconds, want - now));
    // The gear cannot fold while the aircraft is standing on it.
    a.gear = toward(a.gear, c.gear || a.deck >= 0 ? 1 : 0, 4);
    a.flaps = toward(a.flaps, Math.max(0, Math.min(1, c.flaps)), 3);
    a.hook = toward(a.hook, c.hook ? 1 : 0, 1);

    if (a.parked) {
      const s = this.ships[a.deck];
      if (c.brakes && c.throttle < 0.15 && s.health > 0) {
        this.holdOnDeck(a, s);
        a.surfaces.throttle = c.throttle;
        const deck = s.spec.flightDeck!, at = a.parked.position;
        if (a.status === 'alive' && c.stow && deck.elevators.some((e) => Math.abs(at.x - e.x) < 5 && Math.abs(at.z - e.z) < 5)) {
          this.strikeBelow(a);
          return;
        }
      } else a.parked = null;
    }
    if (h.engine > 0 && !a.parked) a.tank = Math.max(0, a.tank - ((0.3 + 1.4 * a.surfaces.throttle) * TICK) / ((0.3 + 1.4 * a.spec.cruiseThrottle) * a.spec.endurance));
    if (!a.parked) {
      const outside = this.meetShips(a);
      a.brakes = c.brakes && a.spec.hasDiveBrakes === true && a.deck < 0;
      stepFlight(a, a.spec, c, {
        engine: h.engine > 0 && a.tank > 0 ? 0.35 + 0.65 * h.engine : 0,
        leftWing: h.leftWing, rightWing: h.rightWing, tail: h.tail, controls: a.status === 'alive' ? 0.6 + 0.4 * h.controls : 0,
      }, TICK, { wind: this.wind, ...outside });
      if (a.deck >= 0 && !a.wire && c.brakes && c.throttle < 0.15) {
        const s = this.ships[a.deck], local = toShip(s, a.position);
        const settled = length(sub(a.velocity, shipPointVelocity(s, local, TICK))) < 0.2 && length(a.omega) < 0.08;
        if (settled && s.health > 0) a.parked = { position: local, rotation: multiply({ x: -s.rotation.x, y: -s.rotation.y, z: -s.rotation.z, w: s.rotation.w }, a.rotation) };
      }
    }
    if (a.status === 'alive') {
      this.shoot(a);
      if (a.spec.turrets && a.deck < 0) this.defend(a);
      if (c.drop && a.bombs > 0) this.dropBomb(a);
    }

    if (a.position.y <= 0) {
      if (a.status === 'alive') this.destroy(a, 'hit the sea');
      this.events.push({ kind: 'splash', time: this.time, target: a.id, position: v3(a.position.x, 0, a.position.z) });
      a.status = 'gone';
      return;
    }
    if (this.time >= a.fuse) {
      if (a.status === 'alive') this.destroy(a, 'burned');
      a.status = 'gone';
      if (a.wreck && a.deck >= 0) this.events.push({ kind: 'cleared', time: this.time, target: a.id, position: { ...a.position } });
      else {
        this.events.push({ kind: 'explosion', time: this.time, target: a.id, position: { ...a.position }, velocity: { ...a.velocity } });
        this.blast(a.position, 15, 3, a);
      }
      return;
    }
    if (a.status === 'alive') {
      a.outsideFor = hypot(a.position.x, a.position.z) > this.arenaRadius ? a.outsideFor + TICK : 0;
      if (a.outsideFor > 20) {
        a.lastHitBy = -1;
        this.destroy(a, 'left the battle');
        a.status = 'gone';
      }
    }
  }

  private disarm(a: Aircraft): void { a.bombs = a.load = 0; }
  private load(a: Aircraft): void {
    a.bombs = a.spec.bombs?.count ?? 0;
    a.load = a.spec.bombs ? a.spec.bombs.count * a.spec.bombs.mass : 0;
  }

  private strikeBelow(a: Aircraft): void {
    a.status = 'hangar';
    a.parked = null;
    a.claim = null;
    // An aircraft that has not flown keeps what it carries and can come straight up again.
    if (this.arming > 0 && a.tank > 0.97 && COMPONENTS.every((c) => a.health[c] === 1)) { a.readyAt = this.time + 30; return; }
    a.readyAt = this.time + this.turnaround;
    a.health = { engine: 1, controls: 1, fuel: 1, leftWing: 1, rightWing: 1, tail: 1 };
    a.burning = false;
    a.tank = 1;
    a.fuse = Infinity;
    a.rounds = a.spec.guns.positions.length * a.spec.guns.roundsPerGun;
    if (this.arming > 0) this.disarm(a); else this.load(a);
  }

  /** Splinters and fire around an explosion, which hurt whoever is parked nearby. */
  private blast(at: Vec3, radius: number, strength: number, by: { lastHitBy?: number; owner?: number; team: Team }): void {
    for (const a of this.aircraft) {
      if (a.status !== 'alive') continue;
      const near = 1 - distance(a.position, at) / radius;
      if (near <= 0) continue;
      for (let i = Math.ceil(near * strength * 3 * this.random()); i > 0 && a.status === 'alive'; i--)
        this.damage(a, COMPONENTS[Math.floor(this.random() * COMPONENTS.length)], { owner: by.owner ?? -1, team: by.team, damage: 1.5 + near * strength }, { ...a.position });
    }
  }

  private dropBomb(a: Aircraft): void {
    a.command.drop = false;
    a.bombs--;
    a.load -= a.spec.bombs!.mass;
    a.claim = null;
    const torpedo = a.spec.bombs!.torpedo === true;
    const origin = add(a.position, rotate(a.rotation, v3(0, -1.2, 0)));
    // Bombs never leave the rack quite cleanly; from 700 m up this scatters them by some 40 m.
    const wobble = () => (this.random() + this.random() + this.random() - 1.5) * (torpedo ? 1.5 : BOMB_SCATTER * 2);
    const bomb = { id: this.nextBomb++, owner: a.id, team: a.team, origin, velocity: add(a.velocity, v3(wobble(), 0, wobble())), born: this.time, position: origin, torpedo };
    this.bombs.push(bomb);
    this.events.push({ kind: 'drop', time: this.time, bomb: bomb.id, owner: a.id, origin, velocity: bomb.velocity });
  }

  private moveBombs(): void {
    let kept = 0;
    for (const b of this.bombs) {
      b.position = bombPosition(b.origin, b.velocity, this.time + TICK - b.born);
      const ship = this.ships.find((s) => insideShip(s, b.position));
      if (!ship && b.position.y > 0) { this.bombs[kept++] = b; continue; }
      if (b.torpedo) { this.enterWater(b, ship === undefined); continue; }
      if (ship) this.bombShip(ship, b);
      // From a dive bomber's cockpit a near miss, a wall of water beside the hull, looks much like a hit.
      this.believe(b.owner, ship ? 0.9 : this.ships.some((s) => insideShip(s, b.position, 45)) ? 0.5 : 0);
      if (ship) this.blast(b.position, 38, 6, b);
      else for (const s of this.ships) if (insideShip(s, b.position, 14)) this.damageShip(s, 0.15, b);
      this.events.push({
        kind: 'impact', time: this.time, bomb: b.id, by: b.owner, target: ship?.id ?? null, position: { ...b.position, y: Math.max(0, b.position.y) },
      });
    }
    this.bombs.length = kept;
  }

  private believe(owner: number, likely: number): void {
    const a = this.aircraft[owner];
    if (a.status === 'alive') a.claim = this.random() < likely ? 'hit' : 'miss';
  }

  /** A torpedo reaching the sea. Dropped too high or too fast, it breaks up. */
  private enterWater(b: Bomb, water: boolean): void {
    const flat = hypot(b.velocity.x, b.velocity.z);
    if (!water || b.origin.y > TORPEDO.maxHeight || flat > TORPEDO.maxSpeed) {
      this.events.push({ kind: 'impact', time: this.time, bomb: b.id, by: b.owner, target: null, position: { ...b.position, y: 0 } });
      this.believe(b.owner, 0);
      return;
    }
    const from = v3(b.position.x, -3, b.position.z);
    this.torpedoes.push({ id: b.id, owner: b.owner, team: b.team, from, position: from, velocity: v3((b.velocity.x / flat) * TORPEDO.speed, 0, (b.velocity.z / flat) * TORPEDO.speed), born: this.time, dud: this.random() < TORPEDO.dud });
    this.events.push({ kind: 'splash', time: this.time, target: b.owner, position: v3(from.x, 0, from.z) });
  }
  private moveTorpedoes(): void {
    let kept = 0;
    for (const t of this.torpedoes) {
      const age = this.time + TICK - t.born;
      t.position = addScaled(t.from, t.velocity, age);
      // It takes a while to settle at its depth and arm itself.
      const ship = age * TORPEDO.speed > 180 ? this.ships.find((s) => s.sunkAt === Infinity && Math.abs(s.position.x - t.position.x) < 140 && Math.abs(s.position.z - t.position.z) < 140 && insideShip(s, t.position)) : undefined;
      if (!ship && age * TORPEDO.speed < TORPEDO.reach) { this.torpedoes[kept++] = t; continue; }
      this.believe(t.owner, ship ? 0.9 : 0.15);
      if (!ship || t.dud) continue;
      this.damageShip(ship, TORPEDO.damage * (0.8 + 0.4 * this.random()) + this.tinder(ship) * 0.5, t);
      this.events.push({ kind: 'impact', time: this.time, bomb: t.id, by: t.owner, target: ship.id, position: { ...t.position, y: 0 }, torpedo: true });
    }
    this.torpedoes.length = kept;
  }

  /** What fuel and explosives lying about add to a hit. */
  private tinder(s: Ship): number {
    const index = this.ships.indexOf(s);
    let armed = 0;
    for (const a of this.aircraft) if (a.deck === index && (a.status === 'alive' || a.status === 'hangar') && (a.bombs > 0 || a.armedAt)) armed++;
    return Math.min(1.7, armed * 0.075);
  }

  /** A bomb going off aboard: hull damage, guns knocked out, a crater in the deck, and whatever was armed nearby. */
  private bombShip(s: Ship, b: Bomb): void {
    const at = toShip(s, b.position), index = this.ships.indexOf(s);
    for (const m of s.mounts) {
      const d = distance(m.offset, at);
      if (d < 30) this.hitGun(s, m, 2.6 * (1 - d / 30) * (0.5 + this.random()), b.owner);
    }
    if (s.spec.flightDeck) s.holes.push({ x: at.x, z: at.z, until: this.time + REPAIR_TIME });
    const tinder = this.tinder(s);
    for (const a of this.aircraft) {
      if (a.deck === index && a.status === 'hangar' && this.random() < 0.12) {
        a.status = 'gone';
        this.events.push({ kind: 'destroyed', time: this.time, target: a.id, by: b.owner, cause: 'burned in the hangar' });
      }
    }
    this.damageShip(s, 0.8 + 0.4 * this.random() + tinder, b);
  }
  private hitGun(s: Ship, m: Mount, amount: number, by: number): void {
    if (m.health <= 0) return;
    m.health -= amount;
    if (m.health <= 0) this.events.push({ kind: 'gun', time: this.time, ship: s.id, by, position: fromShip(s, m.offset) });
  }

  private damageShip(s: Ship, amount: number, b: { owner: number }): void {
    if (s.health <= 0) return;
    if (amount > 0.5) s.burningUntil = this.time + FIRE_TIME;
    s.health = Math.max(0, s.health - amount / s.spec.toughness);
    if (s.health > 0) return;
    s.sunkAt = this.time;
    for (const a of this.aircraft)
      if (a.status === 'hangar' && this.ships[a.deck] === s) {
        a.status = 'gone';
        this.events.push({ kind: 'destroyed', time: this.time, target: a.id, by: b.owner, cause: 'lost with the ship' });
      }
    this.events.push({ kind: 'sunk', time: this.time, target: s.id, by: b.owner });
  }

  /** Fire the ships' guns and burst any flak shells that are due. */
  private fireShips(): void {
    for (const s of this.ships) {
      const targets = this.aircraft.filter((a) => a.status === 'alive' && a.team !== s.team
        && (!this.weather || a.position.y < CLOUD.base || Math.abs(a.position.x - s.position.x) > 6500 || this.weather.clearness(s.position, a.position, this.time) > 0.3));
      fireGuns(s, targets, this.time, this.random, {
        round: (origin, velocity) => {
          this.rounds.push({ owner: s.id, team: s.team, damage: LIGHT_GUN.damage, born: this.time, origin, velocity, position: { ...origin } });
          this.events.push({ kind: 'shot', time: this.time, team: s.team, owner: s.id, origin, velocity });
        },
        flak: (origin, position, delay) => {
          this.shells.push({ team: s.team, owner: s.id, at: this.time + delay, position });
          this.events.push({ kind: 'muzzle', time: this.time, owner: s.id, position: origin, direction: normalize(sub(position, origin)) });
        },
      });
    }
    if (this.shells.length === 0) return;
    const pending: Shell[] = [];
    for (const f of this.shells) {
      if (f.at > this.time) { pending.push(f); continue; }
      if (f.position.y <= 5) continue;
      this.events.push({ kind: 'flak', time: this.time, team: f.team, position: f.position });
      for (const a of this.aircraft) {
        if (a.status !== 'alive' || a.team === f.team) continue;
        const near = 1 - distance(a.position, f.position) / HEAVY_GUN.burstRadius;
        if (near <= 0) continue;
        // Splinters: a few hits on random parts, more the closer the burst.
        for (let i = Math.ceil(near * 6 * this.random()); i > 0 && a.status === 'alive'; i--) {
          const part = COMPONENTS[Math.floor(this.random() * COMPONENTS.length)];
          this.damage(a, part, { owner: f.owner, team: f.team, damage: 1.3 }, { ...a.position });
        }
      }
    }
    this.shells = pending;
  }

  /** Rear gunners and turrets pick the nearest enemy in their arc, lead it imperfectly, and fire. */
  private defend(a: Aircraft): void {
    a.spec.turrets?.forEach((gun, i) => {
      if ((this.tick + a.id * 7 + i) % Math.round(1 / TICK / gun.roundsPerSecond) !== 0) return;
      const mount = add(a.position, rotate(a.rotation, gun.position)), facing = rotate(a.rotation, gun.facing);
      let target: Aircraft | null = null, best = gun.range;
      for (const list of this.near(a.position)) for (const b of list) {
        if (b.team === a.team || b.status !== 'alive') continue;
        const d = sub(b.position, mount), r = length(d);
        if (r < best && dot(d, facing) > gun.arc * r) { best = r; target = b; }
      }
      if (!target) return;
      const flight = best / gun.muzzleSpeed, aim = addScaled(target.position, sub(target.velocity, a.velocity), flight);
      aim.y += 4.905 * flight * flight;
      const wild = 0.024 * (1 + LEAD_ERROR * sweep(mount, target.position, sub(target.velocity, a.velocity)));
      const shake = () => (this.random() + this.random() - 1) * wild, dir = normalize(sub(aim, mount));
      const velocity = addScaled(a.velocity, normalize(v3(dir.x + shake(), dir.y + shake(), dir.z + shake())), gun.muzzleSpeed);
      this.rounds.push({ owner: a.id, team: a.team, damage: gun.damage, born: this.time, origin: mount, velocity, position: { ...mount } });
      this.events.push({ kind: 'shot', time: this.time, team: a.team, owner: a.id, origin: mount, velocity });
    });
  }
  /** Aircraft in a coarse grid, for quick "who is around here" questions. */
  private near(p: Vec3): Aircraft[][] {
    if (this.coarseTick !== this.tick) {
      this.coarseTick = this.tick;
      this.coarse.clear();
      for (const b of this.aircraft) {
        if (b.status !== 'alive') continue;
        const k = `${Math.floor(b.position.x / 500)},${Math.floor(b.position.z / 500)}`, list = this.coarse.get(k);
        if (list) list.push(b); else this.coarse.set(k, [b]);
      }
    }
    const x = Math.floor(p.x / 500), z = Math.floor(p.z / 500), found: Aircraft[][] = [];
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) { const list = this.coarse.get(`${x + i},${z + j}`); if (list) found.push(list); }
    return found;
  }

  private shoot(a: Aircraft): void {
    const guns = a.spec.guns;
    a.gunTimer = Math.max(a.gunTimer - TICK, a.command.fire ? -1 : 0);
    const interval = 1 / (guns.roundsPerSecond * guns.positions.length);
    while (a.command.fire && a.rounds > 0 && a.gunTimer <= 0) {
      const muzzle = guns.positions[a.nextGun];
      a.nextGun = (a.nextGun + 1) % guns.positions.length;
      a.rounds--;
      a.gunTimer += interval;
      // Guns converge on the boresight at the harmonisation range, allowing for drop.
      const drop = 4.905 * square(roundFlightTime(guns.muzzleSpeed + 110, guns.convergence));
      const aim = normalize(sub(v3(0, drop, -guns.convergence), muzzle));
      const spread = 0.0028;
      aim.x += (this.random() + this.random() - 1) * spread;
      aim.y += (this.random() + this.random() - 1) * spread;
      const origin = add(a.position, rotate(a.rotation, muzzle));
      const velocity = addScaled(a.velocity, rotate(a.rotation, aim), guns.muzzleSpeed);
      this.rounds.push({ owner: a.id, team: a.team, damage: guns.damage, born: this.time, origin, velocity, position: { ...origin } });
      this.events.push({ kind: 'shot', time: this.time, team: a.team, owner: a.id, origin, velocity });
    }
  }

  private cell(x: number, y: number, z: number): number {
    return ((x & 0x3ff) << 20) | ((y & 0x3ff) << 10) | (z & 0x3ff);
  }

  private collide(): void {
    this.grid.clear();
    for (const a of this.aircraft) {
      if (a.status === 'gone' || a.status === 'hangar') continue;
      const { x, y, z } = a.position;
      const r = a.spec.wingSpan * 0.6 + 4;
      for (let i = Math.floor((x - r) / CELL); i <= Math.floor((x + r) / CELL); i++)
        for (let j = Math.floor((y - r) / CELL); j <= Math.floor((y + r) / CELL); j++)
          for (let k = Math.floor((z - r) / CELL); k <= Math.floor((z + r) / CELL); k++) {
            const key = this.cell(i, j, k);
            const bucket = this.grid.get(key);
            if (!bucket) { this.grid.set(key, [a]); continue; }
            for (const b of bucket) {
              if ((a.parked && b.parked) || !aircraftTouch(a, a.spec, b, b.spec)) continue;
              // Aircraft that touch are wrecked. On a deck the wreckage stays put and is in the way.
              for (const c of [a, b]) this.crash(c, 'collision', c.deck >= 0);
            }
            bucket.push(a);
          }
    }
  }

  private moveRounds(): void {
    const next = this.time + TICK;
    let kept = 0;
    for (const r of this.rounds) {
      const from = r.position;
      const to = roundPosition(r.origin, r.velocity, next - r.born);
      r.position = to;
      if (next - r.born > ROUND_LIFE || to.y < 0) continue;
      const struck = to.y < 30 && r.owner < SHIP_ID ? this.ships.find((s) => insideShip(s, to, 0.8)) : undefined;
      if (struck) {
        // Machine guns cannot hurt a hull, but they can silence a gun crew's position.
        const local = toShip(struck, to), gun = struck.mounts.find((m) => distance(m.offset, local) < 3.2);
        if (gun && struck.team !== r.team) this.hitGun(struck, gun, 0.13 * r.damage, r.owner);
        this.events.push({ kind: 'ricochet', time: this.time, position: to });
        continue;
      }
      const bucket = this.grid.get(this.cell(Math.floor(to.x / CELL), Math.floor(to.y / CELL), Math.floor(to.z / CELL)));
      if (bucket && this.strike(r, from, to, bucket)) continue;
      this.rounds[kept++] = r;
    }
    this.rounds.length = kept;
  }

  private strike(r: Round, from: Vec3, to: Vec3, bucket: Aircraft[]): boolean {
    let best = Infinity, victim: Aircraft | null = null, part: Component = 'fuel';
    for (const a of bucket) {
      // Ship gunners hold their fire around friends; aircraft get no such protection.
      if (a.id === r.owner || a.status === 'gone' || a.status === 'hangar' || (r.owner >= SHIP_ID && r.team === a.team)) continue;
      // Work in the target's frame, taking its own movement during the tick into account.
      const p0 = unrotate(a.rotation, sub(from, addScaled(a.position, a.velocity, -TICK)));
      const p1 = unrotate(a.rotation, sub(to, a.position));
      for (const name of COMPONENTS) {
        const { center: c, radii: e } = a.spec.hull[name];
        const ox = (p0.x - c.x) / e.x, oy = (p0.y - c.y) / e.y, oz = (p0.z - c.z) / e.z;
        const dx = (p1.x - p0.x) / e.x, dy = (p1.y - p0.y) / e.y, dz = (p1.z - p0.z) / e.z;
        const A = dx * dx + dy * dy + dz * dz, B = ox * dx + oy * dy + oz * dz, C = ox * ox + oy * oy + oz * oz - 1;
        const disc = B * B - A * C;
        if (disc < 0) continue;
        const t = C <= 0 ? 0 : (-B - Math.sqrt(disc)) / A;
        if (t >= 0 && t <= 1 && t < best) { best = t; victim = a; part = name; }
      }
    }
    if (!victim) return false;
    this.damage(victim, part, r, addScaled(from, sub(to, from), best));
    return true;
  }

  private damage(a: Aircraft, part: Component, r: Pick<Round, 'owner' | 'team' | 'damage'>, position: Vec3): void {
    this.events.push({ kind: 'hit', time: this.time, target: a.id, by: r.owner, component: part, position, velocity: { ...a.velocity } });
    if (a.status !== 'alive') return;
    const amount = (r.damage * (0.7 + 0.6 * this.random())) / a.spec.hull[part].toughness;
    if (r.team !== a.team && r.owner >= 0 && r.owner < SHIP_ID) this.aircraft[r.owner].damageDealt += Math.min(amount, a.health[part]);
    a.health[part] = Math.max(0, a.health[part] - amount);
    a.lastHitBy = r.owner;
    if (part === 'fuel' && !a.burning && a.health.fuel < 0.5 && this.random() < 0.3) {
      a.burning = true;
      a.fuse = this.time + 6 + 8 * this.random();
    }
    if (a.health[part] > 0) return;
    if (part === 'fuel') { this.destroy(a, 'exploded'); a.fuse = this.time; }
    else if (part === 'controls') this.destroy(a, 'lost control');
    else if (part === 'tail') this.destroy(a, 'lost its tail');
    else if (part !== 'engine') this.destroy(a, 'lost a wing');
  }

  private destroy(a: Aircraft, cause: string): void {
    a.status = 'falling';
    a.burning = true;
    a.fuse = Math.min(a.fuse, this.time + 5 + 12 * this.random());
    a.wire = null;
    a.command.roll = this.random() * 2 - 1;
    a.command.yaw = this.random() * 2 - 1;
    const by = a.lastHitBy;
    if (by >= 0 && by < SHIP_ID && this.aircraft[by].team !== a.team) this.aircraft[by].kills++;
    this.events.push({ kind: 'destroyed', time: this.time, target: a.id, by, cause });
  }

  private judge(): void {
    if (this.practice) {
      if (this.time >= this.timeLimit) this.result = { winner: 'draw', reason: 'time limit', time: this.time };
      return;
    }
    const alive = { red: 0, blue: 0 }, dealt = { red: 0, blue: 0 };
    for (const a of this.aircraft) {
      if (a.status === 'alive' || a.status === 'hangar') alive[a.team]++;
      dealt[a.team] += a.damageDealt;
    }
    const lead = (s: { red: number; blue: number }, by = 0): Team | null =>
      s.red > s.blue + by ? 'red' : s.blue > s.red + by ? 'blue' : null;
    const finish = (winner: Team | 'draw', reason: string) => { this.result = { winner, reason, time: this.time }; };

    if (this.ships.length === 0) {
      if (alive.red === 0 || alive.blue === 0) finish(lead(alive) ?? 'draw', 'elimination');
      else if (this.time >= this.timeLimit) finish(lead(alive) ?? lead(dealt, 0.1) ?? 'draw', 'time limit');
      return;
    }
    // Fleet actions: lose all your carriers and you lose. Otherwise compare damage.
    const afloat = { red: 0, blue: 0 }, points = { red: 0, blue: 0 };
    for (const s of this.ships) {
      if (s.type === 'carrier' && s.health > 0) afloat[s.team]++;
      points[s.team === 'red' ? 'blue' : 'red'] += (1 - s.health) * POINTS[s.type];
    }
    for (const a of this.aircraft) if (a.status === 'falling' || a.status === 'gone') points[a.team === 'red' ? 'blue' : 'red']++;
    const hadCarrier = (t: Team) => this.ships.some((s) => s.team === t && s.type === 'carrier');
    const lost = (t: Team) => hadCarrier(t) && afloat[t] === 0;
    if (this.bombs.length > 0 || this.torpedoes.length > 0) return; // let bombs in the air land first
    // In a campaign, a strike already in the air still gets its chance after its own carriers have gone.
    const armed = (t: Team) => this.headquarters[t] !== undefined && this.aircraft.some((a) => a.team === t && a.status === 'alive' && a.deck < 0 && a.bombs > 0);
    if ((lost('red') && !armed('red')) || (lost('blue') && !armed('blue'))) finish(lost('red') && lost('blue') ? lead(points) ?? 'draw' : lost('red') ? 'blue' : 'red', lost('red') && lost('blue') ? 'all carriers sunk, decided on points' : 'carriers sunk');
    else if (alive.red + alive.blue === 0 || this.time >= this.timeLimit) finish(lead(points) ?? 'draw', 'points');
  }
}
