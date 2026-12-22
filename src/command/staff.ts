import { type Spot, type ToAircraft, type ToStaff, CRUISE, ahead, heading } from '../bots/naval.ts';
import type { Headquarters, HeadquartersCommand, HeadquartersView, OwnAircraft, ShipContact, Transmission } from '../sim/controller.ts';
import { atan2, hypot } from '../sim/exact.ts';
import { deckFrame } from '../bots/carrier.ts';
import { SPECS } from '../sim/specs.ts';
import type { Count, Decision, Order, Report, Target } from './orders.ts';

/*
 * The staff turn an admiral's orders into launches, formations and radio calls, and turn scattered reports into a
 * picture of the battle. They decide nothing important: when, where and with how much are the admiral's business.
 */

interface Operation {
  id: number; kind: 'search' | 'patrol' | 'strike'; crew: number[]; started: number; firstOff: number; wait: number;
  state: 'launching' | 'forming' | 'outbound' | 'attacking' | 'returning'; target: Spot | null; track: string | null; aim: 'carriers' | 'escorts';
  /** Crew not yet told to go, in launch order. */
  waiting: number[]; airborne: Set<number>; home: Set<number>; lost: Set<number>;
}
export interface Track { name: string; at: Spot; course: number; carriers: number; escorts: number; hull: number; seen: number }
interface Raid { at: Spot; count: number }

const DEG = 180 / Math.PI;
const degrees = (radians: number) => Math.round(((radians * DEG) % 360 + 360) % 360) % 360;
const isFighter = (a: { type: string }) => a.type !== 'dauntless';
const apart = (a: Spot, b: Spot) => hypot(a.x - b.x, a.z - b.z);
const km = (m: number) => Math.round(m / 100) / 10;

/**
 * Recordings replay by running the battle again, so a change in how staff behave would change old battles. Such changes
 * go behind a new rules number, which each recording carries.
 * 2: a strike counts as coming home only once it is well clear of the target, not when it first sights it.
 */
export const RULES = 2;

export class Staff implements Headquarters {
  private readonly rules: number;
  constructor(rules = RULES) { this.rules = rules; }
  readonly operations: Operation[] = [];
  readonly tracks: Track[] = [];
  raids: Raid[] = [];
  /** Why the admiral should be asked now; empty when nothing is pressing. */
  urgent: string[] = [];
  /** Called with each piece of news as it arrives, for people following along. */
  onNews: ((text: string, urgent: boolean) => void) | null = null;
  wakeAt = 0;
  private news: string[] = [];
  private outgoing: Transmission[] = [];
  private nextOp = 1;
  private course: number | null = null;
  private view: HeadquartersView | null = null;
  private readonly known = new Map<number, OwnAircraft>();
  private readonly homes = new Map<number, number>();
  private readonly names = new Map<number, string>();
  private readonly losses: Count = { fighters: 0, bombers: 0 };
  private hulls = new Map<number, number>();
  private escorts = 0;
  private lastRaid = -999;
  private lastVector = -999;

  private say(to: number | 'all', body: ToAircraft): void { this.outgoing.push({ to, body }); }
  private tell(text: string, urgent = false): void {
    this.news.push(`${Math.floor(this.view!.time / 60)} min: ${text}`);
    if (urgent) this.urgent.push(text);
    this.onNews?.(text, urgent);
  }
  private get flagship(): ShipContact { return this.view!.ships.find((s) => s.type === 'carrier') ?? this.view!.ships[0]; }

  update(view: HeadquartersView): HeadquartersCommand {
    const first = !this.view;
    this.view = view;
    if (first) {
      this.escorts = view.ships.filter((s) => s.type !== 'carrier').length;
      view.ships.filter((s) => s.type === 'carrier').forEach((s, i) => this.names.set(s.id, `CV-${i + 1}`));
      this.course = view.ships[0].heading;
    }
    this.countLosses(view);
    this.watchShips(view);
    this.listen(view);
    this.watchRadar(view);
    for (const op of this.operations) this.manage(op, view);
    for (const s of view.ships) if (s.spec.flightDeck) this.runDeck(s, view);
    const out = this.outgoing;
    this.outgoing = [];
    return { helm: this.steer(view), radio: out };
  }

  // ------------------------------------------------------------------------------------------ keeping the picture

  private countLosses(view: HeadquartersView): void {
    const now = new Map(view.aircraft.map((a) => [a.id, a]));
    let fighters = 0, bombers = 0;
    for (const [id, a] of this.known) if (!now.has(id)) {
      if (isFighter(a)) fighters++; else bombers++;
      for (const op of this.operations) if (op.crew.includes(id)) op.lost.add(id);
    }
    this.losses.fighters += fighters;
    this.losses.bombers += bombers;
    this.known.clear();
    for (const [id, a] of now) this.known.set(id, a);
  }

  private watchShips(view: HeadquartersView): void {
    const afloat = new Set(view.ships.map((s) => s.id));
    for (const [id, name] of this.names) if (this.hulls.has(id) && !afloat.has(id)) { this.hulls.delete(id); this.tell(`${name} has been sunk`, true); }
    for (const s of view.ships) {
      const name = this.names.get(s.id), was = this.hulls.get(s.id) ?? 1;
      if (name && s.health < was - 0.02) this.tell(`${name} hit: hull ${Math.round(s.health * 100)}%${s.holes.length ? ', flight deck cratered' : ''}`, was > 0.98);
      if (name) this.hulls.set(s.id, s.health);
    }
  }

  private listen(view: HeadquartersView): void {
    if (view.sighted.length) this.plot(view.sighted.map((s) => ({ t: s.type, x: s.position.x, z: s.position.z, h: degrees(s.heading), hp: s.health })), 'our own lookouts');
    for (const m of view.radio) {
      const b = m.body as ToStaff;
      if (!b || typeof b !== 'object') continue;
      if ('saw' in b && b.saw === 'ships') this.plot(b.list, `aircraft ${m.from}`);
      else if ('saw' in b) {
        const from = this.flagship.position;
        this.tell(`Aircraft ${m.from} reports ${b.n} or more enemy aircraft bearing ${degrees(heading(from, b))}, ${km(apart(from, b))} km`);
      } else if ('off' in b) this.operations.find((o) => o.id === b.off)?.airborne.add(m.from);
      else if ('attacking' in b) {
        const op = this.operations.find((o) => o.id === b.attacking);
        if (op && op.state !== 'attacking') { op.state = 'attacking'; this.tell(`Operation ${op.id} is attacking`); }
      } else if ('nothing' in b) {
        const op = this.operations.find((o) => o.id === b.nothing);
        if (op) this.tell(op.kind === 'search' ? `Aircraft ${m.from} finished its search leg and saw nothing` : `Operation ${op.id} found nothing at its target`, op.kind === 'strike' && op.state !== 'returning');
        if (op?.kind === 'strike') op.state = 'returning';
      }
    }
  }

  private plot(list: { t: string; x: number; z: number; h: number; hp: number }[], by: string): void {
    if (!list.length) return;
    const carriers = list.filter((s) => s.t === 'carrier'), key = carriers.length ? carriers : list, time = this.view!.time;
    const at = { x: key.reduce((s, c) => s + c.x, 0) / key.length, z: key.reduce((s, c) => s + c.z, 0) / key.length };
    let track = this.tracks.find((t) => apart(t.at, at) < 14000 + (time - t.seen) * 16);
    const from = this.flagship.position, where = `bearing ${degrees(heading(from, at))}, ${km(apart(from, at))} km`;
    const makeup = `${carriers.length} carrier${carriers.length === 1 ? '' : 's'} and ${list.length - carriers.length} escorts`;
    if (!track) {
      track = { name: `E${this.tracks.length + 1}`, at, course: key[0].h, carriers: carriers.length, escorts: list.length - carriers.length, hull: 1, seen: time };
      this.tracks.push(track);
      this.tell(`Enemy ships sighted by ${by}: ${track.name}, ${makeup}, ${where}, steering ${key[0].h}`, true);
    } else {
      if (carriers.length > track.carriers) this.tell(`${track.name} now reported as ${makeup}, ${where}`, true);
      // A distant glimpse may miss ships, so do not write any off until a report finds the carriers again.
      Object.assign(track, { at, course: key[0].h, seen: time, ...(carriers.length ? { carriers: carriers.length, escorts: list.length - carriers.length } : {}) });
    }
    if (carriers.length) track.hull = Math.min(...carriers.map((c) => c.hp));
  }
  /** Where a track should be after some seconds, if it holds its course. */
  private predict(t: Track, inSeconds: number): Spot { return ahead(t.at, t.course / DEG, 14 * Math.min(900, this.view!.time - t.seen + inSeconds)); }

  private watchRadar(view: HeadquartersView): void {
    this.raids = [];
    for (const blip of view.radar) {
      const raid = this.raids.find((r) => apart(r.at, blip) < 5000);
      if (raid) { raid.at = { x: (raid.at.x * raid.count + blip.x) / (raid.count + 1), z: (raid.at.z * raid.count + blip.z) / (raid.count + 1) }; raid.count++; }
      else this.raids.push({ at: { ...blip }, count: 1 });
    }
    const flag = this.flagship?.position;
    if (!flag) return;
    this.raids.sort((a, b) => apart(a.at, flag) - apart(b.at, flag));
    const biggest = this.raids.reduce((m, r) => Math.max(m, r.count), 0);
    if (biggest >= 4 && view.time > this.lastRaid + 420) {
      this.lastRaid = view.time;
      const r = this.raids.find((x) => x.count === biggest)!;
      this.tell(`Radar shows about ${r.count} aircraft bearing ${degrees(heading(flag, r.at))}, ${km(apart(flag, r.at))} km`, true);
    }
    // Send the patrol towards the nearest raid.
    if (this.raids.length && view.time > this.lastVector + 20) {
      this.lastVector = view.time;
      for (const op of this.operations) if (op.kind === 'patrol' && op.state !== 'returning') for (const id of op.airborne) if (!op.home.has(id)) this.say(id, { vector: { x: Math.round(this.raids[0].at.x), z: Math.round(this.raids[0].at.z) } });
    }
  }

  // ------------------------------------------------------------------------------------------ running operations

  private busy(id: number): boolean { return this.operations.some((o) => o.crew.includes(id) && !o.home.has(id) && !o.lost.has(id)); }
  private free(fighters: boolean): OwnAircraft[] {
    const flag = this.view!;
    const depth = (a: OwnAircraft) => { const s = flag.ships.find((x) => x.id === a.onDeck); return a.below || !s ? 1000 : deckFrame(s, flag.wind).place(a.position).z; };
    const fit = [...this.known.values()].filter((a) => isFighter(a) === fighters && a.onDeck >= 0 && (!a.below || a.ready) && !this.busy(a.id) && flag.ships.some((s) => s.id === a.onDeck && !s.holes.length));
    // Whoever is at the front of a deck goes first; then share the launching between the carriers.
    fit.sort((a, b) => depth(a) - depth(b) || a.id - b.id);
    const byShip = new Map<number, OwnAircraft[]>();
    for (const a of fit) byShip.set(a.onDeck, [...(byShip.get(a.onDeck) ?? []), a]);
    const mixed: OwnAircraft[] = [], queues = [...byShip.values()];
    for (let i = 0; queues.some((q) => q.length > i); i++) for (const q of queues) if (q[i]) mixed.push(q[i]);
    return mixed;
  }

  private open(kind: Operation['kind'], crew: number[]): Operation {
    const op: Operation = { id: this.nextOp++, kind, crew, started: this.view!.time, firstOff: -1, wait: 0, state: 'launching', target: null, track: null, aim: 'carriers', waiting: [...crew], airborne: new Set(), home: new Set(), lost: new Set() };
    this.operations.push(op);
    for (const id of crew) this.homes.set(id, this.known.get(id)!.onDeck);
    return op;
  }

  private manage(op: Operation, view: HeadquartersView): void {
    for (const id of op.crew) {
      const a = this.known.get(id);
      if (!a || op.home.has(id)) continue;
      if (a.onDeck < 0 && !a.below) { op.airborne.add(id); op.waiting = op.waiting.filter((w) => w !== id); }
      else if (op.airborne.has(id) && a.below) op.home.add(id);
    }
    const flying = op.crew.filter((id) => op.airborne.has(id) && !op.home.has(id) && !op.lost.has(id));
    if (op.firstOff < 0 && op.airborne.size) op.firstOff = view.time;
    if (op.state === 'launching' && !op.waiting.some((id) => !op.lost.has(id))) op.state = op.kind === 'strike' ? 'forming' : 'outbound';
    if (op.kind === 'strike' && (op.state === 'launching' || op.state === 'forming') && op.firstOff >= 0) {
      const all = op.state === 'forming' && view.time > op.firstOff + 90 && flying.length > 0;
      if (all || view.time > op.firstOff + op.wait) {
        op.state = 'outbound';
        const track = this.tracks.find((t) => t.name === op.track);
        if (track) op.target = this.predict(track, apart(this.flagship.position, track.at) / CRUISE);
        this.say('all', { depart: op.id, target: { x: Math.round(op.target!.x), z: Math.round(op.target!.z) } });
        this.tell(`Operation ${op.id} has formed up and left with ${flying.length} aircraft`);
      }
    } else if (op.kind === 'strike' && op.state === 'outbound' && op.track && view.time % 60 < 1) {
      // Pass on fresh sightings to a strike already on its way.
      const track = this.tracks.find((t) => t.name === op.track), leader = this.known.get(flying[0]);
      if (track && leader && view.time - track.seen < 90) {
        const better = this.predict(track, apart(leader.position, track.at) / CRUISE);
        if (apart(better, op.target!) > 2500) { op.target = better; this.say('all', { op: op.id, target: { x: Math.round(better.x), z: Math.round(better.z) } }); }
      }
    }
    const inFlight = flying.length;
    if (op.state === 'attacking' && view.time % 30 < 1) {
      const enemy = op.target!, still = flying.some((id) => apart(this.known.get(id)!.position, enemy) < (this.rules >= 2 ? 34000 : 22000));
      if (!still) { op.state = 'returning'; this.tell(`Operation ${op.id} is coming home with ${inFlight} aircraft`, true); }
    }
    if (op.airborne.size && !op.waiting.length && !inFlight && op.state !== 'launching') {
      const back = op.home.size;
      this.tell(`Operation ${op.id} (${op.kind}) is over: ${back} aircraft back, ${op.lost.size} lost`, op.kind === 'strike');
      this.operations.splice(this.operations.indexOf(op), 1);
    }
    if (!op.airborne.size && op.crew.every((id) => op.lost.has(id))) this.operations.splice(this.operations.indexOf(op), 1);
  }

  /** The air boss: who launches next, and who has to get out of the way. */
  private runDeck(ship: ShipContact, view: HeadquartersView): void {
    const frame = deckFrame(ship, view.wind), here = view.aircraft.filter((a) => a.onDeck === ship.id);
    const standing = here.filter((a) => !a.below).map((a) => ({ a, z: frame.place(a.position).z }));
    const queue = this.operations.flatMap((o) => o.waiting.filter((id) => !o.lost.has(id))).map((id) => this.known.get(id)).filter((a): a is OwnAircraft => !!a && a.onDeck === ship.id);
    const onDeck = queue.filter((a) => !a.below);
    if (view.time % 5 < 1) for (const a of onDeck) this.say(a.id, { go: true });
    // From the hangar, one at a time, and only once those already standing on deck have gone.
    const next = queue.find((a) => a.below);
    if (next && !onDeck.length && view.time % 5 < 1) this.say(next.id, { go: true });

    const returning = view.aircraft.some((a) => a.onDeck < 0 && this.homes.get(a.id) === ship.id && apart(a.position, ship.position) < 14000 && this.operations.some((o) => o.crew.includes(a.id) && (o.state === 'returning' || a.endurance < 900 || (a.bombs === 0 && o.kind === 'strike' && !isFighter(a)))));
    const front = Math.max(-Infinity, ...standing.filter((s) => onDeck.includes(s.a)).map((s) => s.z));
    if (view.time % 15 < 1) for (const s of standing) {
      if (queue.includes(s.a) || this.busy(s.a.id)) continue;
      // An idle aircraft ahead of one that must launch, or on a deck needed for landing, goes below.
      if (s.z < front || returning) this.say(s.a.id, { stow: true });
    }
  }

  private steer(view: HeadquartersView): Record<number, number> {
    const launching = this.operations.some((o) => o.waiting.some((id) => !o.lost.has(id)));
    const landing = view.aircraft.some((a) => a.onDeck < 0 && (a.gear > 0.5 || (this.flagship && apart(a.position, this.flagship.position) < 7000 && a.position.y < 700 && this.busy(a.id) && !this.operations.some((o) => o.crew.includes(a.id) && (o.state === 'launching' || o.state === 'forming')))));
    const calm = hypot(view.wind.x, view.wind.z) < 0.5;
    const want = (launching || landing) && !calm ? atan2(-view.wind.x, view.wind.z) : this.course!;
    return Object.fromEntries(view.ships.map((s) => [s.id, want]));
  }

  // ------------------------------------------------------------------------------------------ the admiral's side

  private resolve(t: Target): { spot: Spot; track: string | null } | string {
    if (typeof t === 'string') {
      const track = this.tracks.find((e) => e.name.toLowerCase() === t.toLowerCase());
      return track ? { spot: this.predict(track, 0), track: track.name } : `No enemy contact called ${t}`;
    }
    return { spot: ahead(this.flagship.position, t.bearing / DEG, Math.max(5, Math.min(150, t.distance_km)) * 1000), track: null };
  }

  /** Carry out a decision. Returns what the staff have to say about each order. */
  carryOut(d: Decision): string[] {
    const view = this.view!, replies: string[] = [];
    this.wakeAt = view.time + d.wake_minutes * 60;
    this.urgent = [];
    this.news = [];
    for (const o of d.orders) { const r = this.carryOutOne(o); replies.push(r); this.news.push(`Staff: ${r}`); }
    return replies;
  }

  private carryOutOne(o: Order): string {
    const pick = (fighters: boolean, n: number) => this.free(fighters).slice(0, Math.max(0, Math.round(n))).map((a) => a.id);
    const flag = this.flagship.position;
    const assign = (op: Operation, make: (id: number, i: number) => ToAircraft) => op.crew.forEach((id, i) => { this.say(id, { home: this.homes.get(id)! }); this.say(id, make(id, i)); });
    switch (o.do) {
      case 'search': {
        const crew = pick(o.type === 'fighter', Math.min(o.aircraft, 16));
        if (!crew.length) return 'No aircraft free to search';
        const spec = SPECS[this.known.get(crew[0])!.type], reach = ((spec.endurance - 900) * CRUISE) / 2.15;
        const distance = Math.min(Math.max(10, o.distance_km) * 1000, reach), arc = Math.max(0, Math.min(360, o.arc));
        const op = this.open('search', crew);
        assign(op, (_, i) => {
          const bearing = (o.bearing - arc / 2 + (arc * (i + 0.5)) / crew.length) / DEG, step = Math.min(16000, (distance * arc) / DEG / crew.length / 2);
          const far = ahead(flag, bearing, distance), side = ahead(far, bearing + Math.PI / 2, step), back = ahead(side, bearing + Math.PI, distance * 0.85);
          const legs = [far, side, back].map((p) => ({ x: Math.round(p.x), z: Math.round(p.z) }));
          return { task: 'search', op: op.id, legs, alt: 1900 };
        });
        return `Operation ${op.id}: ${crew.length} aircraft will search ${Math.round(arc)} degrees centred on ${degrees(o.bearing / DEG)}, out to ${km(distance)} km${distance < o.distance_km * 1000 ? ' (as far as their fuel allows)' : ''}`;
      }
      case 'patrol': {
        const crew = pick(true, Math.min(o.fighters, 40));
        if (!crew.length) return 'No fighters free for patrol';
        const op = this.open('patrol', crew);
        assign(op, () => ({ task: 'patrol', op: op.id, alt: 2800 }));
        return `Operation ${op.id}: ${crew.length} fighters will patrol over the fleet until they run low on fuel`;
      }
      case 'strike': {
        const to = this.resolve(o.target);
        if (typeof to === 'string') return to;
        const bombers = pick(false, o.bombers), fighters = pick(true, o.fighters), crew = [...bombers, ...fighters];
        if (!crew.length) return 'No aircraft free to strike';
        const op = this.open('strike', crew);
        op.target = to.spot; op.track = to.track; op.aim = o.aim === 'escorts' ? 'escorts' : 'carriers';
        op.wait = Math.max(0, Math.min(25, o.wait_minutes ?? 10)) * 60;
        const at = ahead(flag, heading(flag, to.spot), 4500), round = (p: Spot) => ({ x: Math.round(p.x), z: Math.round(p.z) });
        assign(op, (id) => ({ task: 'strike', op: op.id, crew, at: round(at), alt: 2900, target: round(to.spot), aim: op.aim, role: bombers.includes(id) ? 'bomb' : 'escort' }));
        const distance = apart(flag, to.spot), minutes = Math.round(distance / CRUISE / 60);
        const range = distance * 2 > (SPECS.wildcat.endurance - 660 - op.wait) * CRUISE * 0.95 ? ' Warning: that is at or beyond the fighters\' fuel range.' : '';
        return `Operation ${op.id}: ${bombers.length} bombers and ${fighters.length} fighters will strike ${km(distance)} km away, about ${minutes} minutes' flight once formed.${range}`;
      }
      case 'redirect': {
        const op = this.operations.find((x) => x.id === o.op), to = this.resolve(o.target);
        if (!op || op.kind !== 'strike') return `No strike numbered ${o.op}`;
        if (typeof to === 'string') return to;
        op.target = to.spot; op.track = to.track;
        this.say('all', { op: op.id, target: { x: Math.round(to.spot.x), z: Math.round(to.spot.z) } });
        return `Operation ${op.id} redirected`;
      }
      case 'recall': {
        const op = this.operations.find((x) => x.id === o.op);
        if (!op) return `No operation numbered ${o.op}`;
        this.say('all', { recall: op.id });
        // Anyone still aboard simply stands down.
        for (const id of op.waiting) op.lost.delete(id);
        op.crew = op.crew.filter((id) => !op.waiting.includes(id));
        op.waiting = [];
        op.state = 'returning';
        if (!op.crew.length) this.operations.splice(this.operations.indexOf(op), 1);
        return `Operation ${op.id} recalled`;
      }
      case 'steer':
        this.course = ((o.heading % 360) + 360) % 360 / DEG;
        if (this.course > Math.PI) this.course -= 2 * Math.PI;
        return `Steering ${degrees(this.course)} except when launching or landing`;
    }
  }

  report(): Report {
    const v = this.view!, flag = this.flagship, from = flag.position;
    const count = (list: OwnAircraft[]): Count => ({ fighters: list.filter(isFighter).length, bombers: list.filter((a) => !isFighter(a)).length });
    return {
      minutes: Math.round(v.time / 6) / 10, why: [...this.urgent],
      wind: { from: degrees(atan2(-v.wind.x, v.wind.z)), knots: Math.round(hypot(v.wind.x, v.wind.z) * 1.944) },
      flagship: { east: km(from.x), north: km(-from.z), heading: degrees(flag.heading) },
      carriers: v.ships.filter((s) => s.type === 'carrier').map((s) => {
        const aboard = v.aircraft.filter((a) => a.onDeck === s.id);
        return { name: this.names.get(s.id)!, hull: Math.round(s.health * 100), guns: `${s.guns.working}/${s.guns.total}`, craters: s.holes.length,
          on_deck: count(aboard.filter((a) => !a.below)), ready_below: count(aboard.filter((a) => a.ready)), refitting_below: count(aboard.filter((a) => a.below && !a.ready)) };
      }),
      escorts: { afloat: v.ships.filter((s) => s.type !== 'carrier').length, lost: this.escorts - v.ships.filter((s) => s.type !== 'carrier').length },
      operations: this.operations.map((o) => {
        const flying = o.crew.filter((id) => o.airborne.has(id) && !o.home.has(id)).map((id) => this.known.get(id)).filter((a): a is OwnAircraft => !!a);
        const p = flying[0]?.position ?? from;
        return { op: o.id, kind: o.kind, state: o.state, aircraft: flying.length + o.waiting.length, lost: o.lost.size, bearing: degrees(heading(from, p)), distance_km: km(apart(from, p)),
          fuel_minutes: flying.length ? Math.round(Math.min(...flying.map((a) => a.endurance)) / 60) : 0 };
      }),
      enemy: this.tracks.map((t) => {
        const p = this.predict(t, 0);
        return { name: t.name, bearing: degrees(heading(from, p)), distance_km: km(apart(from, p)), course: t.course, carriers: t.carriers, escorts: t.escorts, worst_carrier_hull: Math.round(t.hull * 100), seen_minutes_ago: Math.round((v.time - t.seen) / 60) };
      }),
      radar: this.raids.slice(0, 6).map((r) => ({ bearing: degrees(heading(from, r.at)), distance_km: km(apart(from, r.at)), aircraft: r.count })),
      news: this.news.slice(-24), losses: { ...this.losses },
    };
  }
}
