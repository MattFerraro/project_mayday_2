import {
  type Command, type Contact, type Controller, type ControllerFactory, HQ, type Observation, type SelfState, type ShipContact, type Transmission,
} from '../sim/controller.ts';
import { atan2, cos, hypot, sin } from '../sim/exact.ts';
import { addScaled, clamp, dot, normalize, sub, v3 } from '../sim/math.ts';
import type { AircraftType } from '../sim/specs.ts';
import { avoidSea, avoidTraffic, steer } from './autopilot.ts';
import { CLEAR, baseline } from './baseline.ts';
import { CarrierPilot, flyPath } from './carrier.ts';

/*
 * Naval aviators: carrier pilots who fly missions given to them over the radio by the staff in staff.ts.
 * The message formats below are private to the two of them. The simulation neither knows nor cares what they mean.
 */
export interface Spot { x: number; z: number }
export type Task =
  | { task: 'search'; op: number; legs: Spot[]; alt: number }
  | { task: 'patrol'; op: number; alt: number }
  /** `crew` lists the formation in order, leader first. */
  | { task: 'strike'; op: number; crew: number[]; at: Spot; alt: number; target: Spot; aim: 'carriers' | 'escorts'; role: 'bomb' | 'escort' };
export type ToAircraft = Task | { go: true } | { depart: number; target: Spot } | { target: Spot; op: number } | { recall: number } | { vector: Spot } | { home: number } | { stow: true };
export type ToStaff =
  | { saw: 'ships'; list: { t: 'carrier' | 'destroyer'; x: number; z: number; h: number; hp: number }[] }
  | { saw: 'aircraft'; n: number; x: number; z: number }
  | { off: number } | { attacking: number } | { nothing: number };

export const CRUISE = 92;
const WEAVE = 6;
/** Place in formation relative to the leader: lines abreast of six, stacked down to the rear. */
const slot = (i: number) => {
  const column = [0, 1, -1, 2, -2, 3][i % WEAVE], row = Math.floor(i / WEAVE);
  return { right: column * 48, back: row * 130 + Math.abs(column) * 40, down: row * 14 };
};

class NavalAviator extends CarrierPilot {
  task: Task | null = null;
  private cleared = false;
  private flown = false;
  private homeId = -1;
  private stage: 'going' | 'forming' | 'outbound' | 'attack' | 'searching' | 'done' = 'going';
  private leg = 0;
  private attackSince = 0;
  private quietSince = 0;
  private searchSince = 0;
  /** Where enemy ships were last in sight. */
  private seen: Spot | null = null;
  private vector: { at: Spot; until: number } | null = null;
  private lastReport = -99;
  private lastPlanes = -99;
  private outgoing: Transmission[] = [];
  private fighter: Controller;
  private readonly makeFighter: () => Controller;
  private readonly type: AircraftType;

  constructor(make: () => Controller, id: number, type: AircraftType) {
    super(() => ({ update: () => ({}) }), id);
    this.makeFighter = make;
    this.fighter = make();
    this.type = type;
  }

  override update(obs: Observation): Command {
    for (const m of obs.radio) if (m.from === HQ && m.body && typeof m.body === 'object') this.hear(m.body as ToAircraft);
    if (obs.self.below && this.flown) { this.stand(); this.flown = false; }
    if (obs.self.onDeck < 0 && !obs.self.below) this.flown = true;
    const command = super.update(obs);
    if (obs.self.onDeck < 0 && !obs.self.below) this.lookout(obs);
    const radio = this.outgoing.shift();
    return radio ? { ...command, radio } : command;
  }

  private hear(m: ToAircraft): void {
    if ('task' in m) { this.stand(); this.task = m; }
    else if ('go' in m) this.cleared = true;
    else if ('depart' in m) { if (this.task?.op === m.depart && this.task.task === 'strike') { this.task.target = m.target; this.stage = 'outbound'; } }
    else if ('target' in m) { if (this.task?.op === m.op && this.task.task === 'strike') { this.task.target = m.target; if (this.stage === 'searching') this.stage = 'outbound'; } }
    else if ('recall' in m) { if (this.task?.op === m.recall) this.stage = 'done'; }
    else if ('vector' in m) this.vector = { at: m.vector, until: -1 };
    else if ('home' in m) this.homeId = m.home;
    else if ('stow' in m) { if (this.phase === 'spotted' && !this.task) this.phase = 'taxiing'; }
  }
  /** Forget the last mission. */
  private stand(): void { this.task = null; this.cleared = false; this.stage = 'going'; this.leg = 0; this.attackSince = 0; this.seen = null; this.vector = null; this.fighter = this.makeFighter(); }

  protected override told(): boolean { return this.cleared && this.task !== null; }
  protected override chooseHome(obs: Observation): ShipContact | undefined {
    const decks = obs.ships.filter((s) => s.team === obs.self.team && s.spec.flightDeck);
    const usable = decks.filter((s) => !s.holes.length);
    return decks.find((s) => s.id === obs.self.onDeck) ?? usable.find((s) => s.id === this.homeId) ?? usable[0] ?? decks[0];
  }
  override wantsHome(self: SelfState, obs: Observation): boolean {
    if (!this.task || this.stage === 'done') return true;
    const home = this.chooseHome(obs);
    const distance = home ? hypot(home.position.x - self.position.x, home.position.z - self.position.z) : 0;
    if (self.endurance < (distance / (CRUISE - hypot(obs.wind.x, obs.wind.z))) * 1.2 + 600) return true;
    // Get out from under the guns, low and fast, before thinking about the way home.
    const danger = obs.ships.find((s) => s.team !== self.team && s.range < CLEAR);
    if (danger && this.stage === 'attack') return false;
    const h = self.health;
    if (Math.min(h.engine, h.controls, h.leftWing, h.rightWing, h.tail) < 0.4) return true;
    if (this.type === 'dauntless') return this.task.task === 'strike' && self.bombs === 0;
    return self.rounds < self.spec.guns.positions.length * self.spec.guns.roundsPerGun * 0.08;
  }

  /** Report ships the moment they are seen, then keep the plot fresh; mention big groups of aircraft too. */
  private lookout(obs: Observation): void {
    // In a formation only the first few speak; thirty pilots saying the same thing helps nobody.
    if (this.task?.task === 'strike' && this.task.crew.indexOf(obs.self.id) > 1) return;
    const ships = obs.ships.filter((s) => s.team !== obs.self.team);
    if (ships.length && obs.time > this.lastReport + 45) {
      this.lastReport = obs.time;
      const round = (v: number) => Math.round(v / 100) * 100;
      this.outgoing.push({ to: HQ, body: {
        saw: 'ships', list: [...ships].sort((a, b) => Number(b.type === 'carrier') - Number(a.type === 'carrier')).slice(0, 9)
          .map((s) => ({ t: s.type, x: round(s.position.x), z: round(s.position.z), h: Math.round(((s.heading * 180) / Math.PI + 720) % 360), hp: Math.round(s.health * 10) / 10 })),
      } satisfies ToStaff });
    }
    const planes = obs.contacts.filter((c) => c.team !== obs.self.team);
    if (planes.length >= 3 && obs.time > this.lastPlanes + 60) {
      this.lastPlanes = obs.time;
      this.outgoing.push({ to: HQ, body: { saw: 'aircraft', n: planes.length, x: Math.round(planes[0].position.x), z: Math.round(planes[0].position.z) } satisfies ToStaff });
    }
  }

  protected override fight(obs: Observation): Command {
    const task = this.task;
    if (!task) return super.fight(obs);
    const command = task.task === 'search' ? this.search(obs, task) : task.task === 'patrol' ? this.patrol(obs, task) : this.strike(obs, task);
    this.intent = { mode: task.task === 'strike' ? this.stage : task.task, direction: obs.self.forward };
    return { gear: false, flaps: 0, hook: false, fire: false, brakes: false, ...command };
  }

  private flyTo(obs: Observation, to: Spot, altitude: number, speed = CRUISE): Command {
    const { self } = obs, dx = to.x - self.position.x, dz = to.z - self.position.z, d = hypot(dx, dz) || 1;
    const track = v3((dx / d) * speed + obs.wind.x, 0, (dz / d) * speed + obs.wind.z);
    const command = flyPath(self, obs.wind, track, clamp((altitude - self.altitude) * 0.1, -9, 6), speed, 2);
    return this.dodge(obs, command);
  }
  private dodge(obs: Observation, command: Command): Command {
    const { self } = obs, path = avoidTraffic(self, obs.contacts, self.forward);
    return path === self.forward ? command : { ...command, ...steer(self, avoidSea(self, path), { maxG: 3 }) };
  }
  private near(self: SelfState, p: Spot, range: number): boolean { return hypot(p.x - self.position.x, p.z - self.position.z) < range; }

  private search(obs: Observation, task: Task & { task: 'search' }): Command {
    const { self } = obs;
    const found = obs.ships.filter((s) => s.team !== self.team);
    if (found.length) {
      // Shadow from a distance for as long as the fuel lasts: a fresh position is worth more than one more attacker.
      const s = found[0], away = normalize(v3(self.position.x - s.position.x, 0, self.position.z - s.position.z));
      const orbit = v3(s.position.x + away.x * 17000 - away.z * 6000, 0, s.position.z + away.z * 17000 + away.x * 6000);
      return this.flyTo(obs, orbit, 2600);
    }
    const threat = obs.contacts.find((c) => c.team !== self.team && c.type !== 'dauntless' && c.range < 2500);
    if (threat && self.type !== 'dauntless') return this.fighter.update(obs);
    const next = task.legs[this.leg];
    if (!next) { this.outgoing.push({ to: HQ, body: { nothing: task.op } satisfies ToStaff }); this.stage = 'done'; return {}; }
    if (this.near(self, next, 1500)) this.leg++;
    return this.flyTo(obs, next, task.alt);
  }

  private patrol(obs: Observation, task: Task & { task: 'patrol' }): Command {
    const { self } = obs;
    const enemies = obs.contacts.filter((c) => c.team !== self.team);
    const home = obs.ships.find((s) => s.team === self.team && s.id === this.homeId) ?? obs.ships.find((s) => s.team === self.team);
    const station = home ? home.position : v3();
    if (this.vector && this.vector.until < 0) this.vector.until = obs.time + 240;
    if (this.vector && obs.time > this.vector.until) this.vector = null;
    // Engage what can be seen, but do not get lured far from the ships.
    if (enemies.length && enemies[0].range < 9000 && this.near(self, station, 28000)) {
      if (enemies[0].range < 6000) return this.fighter.update(obs);
      return this.flyTo(obs, addScaled(enemies[0].position, enemies[0].velocity, 20), enemies[0].position.y + 300, 125);
    }
    if (this.vector) {
      if (this.near(self, this.vector.at, 2500)) this.vector = null;
      else return this.flyTo(obs, this.vector.at, Math.max(task.alt, 2500), 125);
    }
    const angle = obs.time * 0.028 + (this.id * 2.4);
    return this.flyTo(obs, v3(station.x + sin(angle) * 3500, 0, station.z - cos(angle) * 3500), task.alt + (this.id % 4) * 60);
  }

  private strike(obs: Observation, task: Task & { task: 'strike' }): Command {
    const { self } = obs;
    const index = Math.max(0, task.crew.indexOf(self.id));
    const enemyShips = obs.ships.filter((s) => s.team !== self.team), enemies = obs.contacts.filter((c) => c.team !== self.team);
    if (this.stage === 'going') { this.stage = 'forming'; this.outgoing.push({ to: HQ, body: { off: task.op } satisfies ToStaff }); }

    if (this.stage === 'forming') {
      const angle = obs.time * (CRUISE / 1700) + index * 0.12;
      return this.flyTo(obs, v3(task.at.x + sin(angle) * 1700, 0, task.at.z - cos(angle) * 1700), task.alt * 0.55 + (index % 8) * 40);
    }
    if (enemyShips.length) this.seen = { x: enemyShips[0].position.x, z: enemyShips[0].position.z };
    const prey = enemyShips.some((s) => s.type === (task.aim === 'carriers' ? 'carrier' : 'destroyer'));
    // Sighting an escort first is usual: press on towards it until the ships that matter come into view.
    if (enemyShips.length && !prey && this.stage === 'outbound' && this.seen) return this.keepFormation(obs, task, index, this.seen);
    if (this.stage !== 'attack' && this.stage !== 'done' && (prey || (enemyShips.length && this.stage === 'searching' && obs.time - this.searchSince > 180))) {
      this.stage = 'attack';
      this.attackSince = this.quietSince = obs.time;
      if (index === 0 || index === 1) this.outgoing.push({ to: HQ, body: { attacking: task.op } satisfies ToStaff });
    }
    if (this.stage === 'attack') {
      if (task.role === 'escort' && self.rounds < 100 || this.battered(self)) return this.leave(obs);
      if (task.role === 'bomb' && !enemyShips.length && self.bombs > 0) {
        // Lost them: go back to where they were last seen, and look.
        this.stage = 'searching';
        this.searchSince = obs.time;
        if (this.seen) task.target = this.seen;
        return this.flyTo(obs, task.target, task.alt);
      }
      if (task.role === 'bomb') return this.fighter.update({ ...obs, ships: this.pickTargets(obs, enemyShips, task, index) });
      // Escorts fight whatever threatens the bombers; with nothing to fight they shoot up the gun positions.
      if (enemies.some((c) => c.range < 7000)) { this.quietSince = obs.time; return this.fighter.update(obs); }
      if (obs.time - this.attackSince > 420 || (obs.time - this.quietSince > 60 && !enemyShips.length)) this.stage = 'done';
      const ship = this.pickTargets(obs, enemyShips, task, index).find((s) => s.team !== self.team);
      if (ship) return this.strafe(obs, ship);
      return this.flyTo(obs, task.target, task.alt);
    }
    // On the way, escorts take on fighters that come close and leave everyone else alone. Chasing the enemy's own
    // strike would mean leaving these bombers naked.
    if (task.role === 'escort' && enemies.some((c) => c.type !== 'dauntless' && c.range < 2800)) return this.fighter.update({ ...obs, contacts: obs.contacts.filter((c) => c.team === self.team || c.type !== 'dauntless') });

    if (this.stage === 'outbound') {
      if (this.near(self, task.target, 3000)) { this.stage = 'searching'; this.searchSince = obs.time; }
      return this.keepFormation(obs, task, index, task.target);
    }
    // Nothing where the enemy was supposed to be: spiral outwards for a while, then give up.
    const t = obs.time - this.searchSince;
    if (t > 600) { this.stage = 'done'; this.outgoing.push({ to: HQ, body: { nothing: task.op } satisfies ToStaff }); }
    const r = 5000 + t * 32, a = (t * CRUISE) / Math.max(r, 5000);
    return this.keepFormation(obs, task, index, { x: task.target.x + sin(a) * r, z: task.target.z - cos(a) * r });
  }

  private battered(self: SelfState): boolean { const h = self.health; return Math.min(h.engine, h.controls, h.leftWing, h.rightWing, h.tail) < 0.4; }
  /** Run for it: directly away from the nearest enemy ship, low, weaving. */
  private leave(obs: Observation): Command {
    const { self } = obs, ship = obs.ships.find((s) => s.team !== self.team);
    if (!ship) return this.flyTo(obs, addScaled(self.position, self.velocity, 60), 400, 125);
    const away = normalize(v3(self.position.x - ship.position.x + self.velocity.x * 5, 0, self.position.z - ship.position.z + self.velocity.z * 5)), weave = sin(obs.time * 1.3) * 0.35;
    const out = normalize(v3(away.x - away.z * weave, clamp((140 - self.altitude) / 400, -0.15, 0.3), away.z + away.x * weave));
    return { ...steer(self, avoidSea(self, avoidTraffic(self, obs.contacts, out), 80), { maxG: 6 }), throttle: 1 };
  }

  /** The leader navigates. Everyone else keeps station on the first member of the crew they can see. */
  private keepFormation(obs: Observation, task: Task & { task: 'strike' }, index: number, to: Spot): Command {
    const { self } = obs;
    let guide: Contact | undefined, place = 0;
    for (let i = 0; i < index && !guide; i++) { guide = obs.contacts.find((c) => c.id === task.crew[i] && c.onDeck < 0 && c.range < 9000); place = i; }
    const altitude = task.alt + (task.role === 'escort' ? 500 : 0);
    // Leading: go a little slowly so that others can catch up.
    if (!guide) return this.flyTo(obs, to, altitude, CRUISE - 6);
    const mine = slot(index), theirs = slot(place);
    const course = normalize(v3(guide.velocity.x, 0, guide.velocity.z)), right = v3(-course.z, 0, course.x);
    const spot = addScaled(addScaled(guide.position, right, mine.right - theirs.right), course, theirs.back - mine.back);
    const off = sub(spot, self.position), along = dot(off, course), across = dot(off, right);
    if (hypot(along, across) > 2500) return this.flyTo(obs, addScaled(spot, guide.velocity, 12), altitude, 120);
    const want = addScaled(addScaled(v3(guide.velocity.x, 0, guide.velocity.z), course, clamp(along * 0.07, -22, 38)), right, clamp(across * 0.09, -28, 28));
    const climb = clamp((guide.position.y + theirs.down - mine.down - self.altitude) * 0.12 + guide.velocity.y, -9, 7);
    return this.dodge(obs, flyPath(self, obs.wind, want, climb, hypot(want.x - obs.wind.x, want.z - obs.wind.z), 2));
  }

  /** Share the targets out between the attackers instead of all diving on the nearest ship. */
  private pickTargets(obs: Observation, enemy: ShipContact[], task: Task & { task: 'strike' }, index: number): ShipContact[] {
    const type = task.aim === 'carriers' ? 'carrier' : 'destroyer';
    const wanted = enemy.filter((s) => s.type === type).sort((a, b) => a.id - b.id), pool = wanted.length ? wanted : [...enemy].sort((a, b) => a.id - b.id);
    const chosen = pool[Math.floor(index / 3) % Math.max(pool.length, 1)];
    return [...obs.ships.filter((s) => s.team === obs.self.team), ...(chosen ? [chosen] : [])];
  }

  /** Shallow gun run along the ship's side, breaking off low. */
  private strafe(obs: Observation, ship: ShipContact): Command {
    const { self } = obs;
    const flat = hypot(ship.position.x - self.position.x, ship.position.z - self.position.z);
    const aim = v3(ship.position.x + ship.velocity.x * 1.5, ship.spec.deck + 4, ship.position.z + ship.velocity.z * 1.5);
    const to = normalize(sub(aim, self.position)), ahead = dot(to, self.forward);
    if (flat < 420 || (flat < 2200 && ahead < 0.3)) {
      const out = normalize(v3(self.velocity.x, 45, self.velocity.z));
      return { ...steer(self, avoidSea(self, out, 60), { maxG: 5 }), throttle: 1 };
    }
    if (flat > 2600) return this.flyTo(obs, ship.position, 900, 125);
    return { ...steer(self, avoidSea(self, to, 40), { maxG: 5 }), throttle: 0.9, fire: flat < 1100 && ahead > 0.9995 };
  }
}
export const heading = (from: Spot, to: Spot) => atan2(to.x - from.x, -(to.z - from.z));
export const ahead = (from: Spot, bearing: number, distance: number): Spot => ({ x: from.x + sin(bearing) * distance, z: from.z - cos(bearing) * distance });

export const navalAviator: ControllerFactory = (info) => new NavalAviator(() => baseline(info), info.id, info.type);
