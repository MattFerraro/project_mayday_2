import { type Spot, type ToAircraft, type ToStaff, ahead, heading } from '../bots/naval.ts';
import type { Headquarters, HeadquartersCommand, HeadquartersView, OwnAircraft, ShipContact, Transmission } from '../sim/controller.ts';
import { atan2, hypot } from '../sim/exact.ts';
import { deckFrame } from '../bots/carrier.ts';
import type { Looks } from '../sim/ships.ts';
import { turnTo } from '../sim/ships.ts';
import { SPECS, isFighter } from '../sim/specs.ts';
import type { Count, Decision, Order, Report, Target } from './orders.ts';

/*
 * The staff turn an admiral's orders into launches, formations and radio calls, and turn scattered reports into a
 * picture of the battle. They decide nothing important: when, where and with how much are the admiral's business.
 * They believe what they are told, so the picture is only as good as the reports.
 */

type Kind = keyof Count;
const kindOf = (a: { type: OwnAircraft['type'] }): Kind => (isFighter(a.type) ? 'fighters' : a.type === 'devastator' ? 'torpedo_planes' : 'bombers');
/** Aircraft of one type flying together. */
interface Squadron { kind: Kind; crew: number[]; left: boolean; /** Came to the spot and found no ships. */ empty: boolean }
interface Operation {
  id: number; kind: 'search' | 'patrol' | 'strike'; crew: number[]; started: number; firstOff: number; wait: number;
  state: 'arming' | 'launching' | 'forming' | 'outbound' | 'attacking' | 'returning'; target: Spot | null; track: string | null; aim: 'carriers' | 'escorts';
  squadrons: Squadron[]; escorting: Kind; /** When the torpedo planes left. */ slowLeft: number;
  claims: Map<Looks, number>; dropped: number;
  /** Crew not yet told to go, in launch order. */
  waiting: number[]; airborne: Set<number>; home: Set<number>; lost: Set<number>;
}
type Makeup = Partial<Record<Looks, number>>;
/** A group of enemy ships, as reported. */
export interface Track { name: string; at: Spot; course: number; makeup: Makeup; carriers: number; by: string; burning: number; seen: number; claimed: number; cloud: boolean; told: number; reports: { time: number; text: string }[] }
interface Raid { at: Spot; count: number }

const DEG = 180 / Math.PI;
/** Seconds to load a bomb or torpedo in the hangar. */
export const ARMING = 600;
const degrees = (radians: number) => Math.round(((radians * DEG) % 360 + 360) % 360) % 360;
const apart = (a: Spot, b: Spot) => hypot(a.x - b.x, a.z - b.z);
const km = (m: number) => Math.round(m / 100) / 10;
const count = (list: OwnAircraft[]): Count => ({ fighters: 0, bombers: 0, torpedo_planes: 0, ...Object.fromEntries((['fighters', 'bombers', 'torpedo_planes'] as const).map((k) => [k, list.filter((a) => kindOf(a) === k).length])) });
const plural = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;
const NAMES: [Looks, string][] = [['carrier', 'carrier'], ['cruiser', 'cruiser'], ['destroyer', 'destroyer'], ['oiler', 'oiler'], ['unknown', 'unidentified ship']];
export const describe = (m: Makeup) => NAMES.filter(([k]) => m[k]).map(([k, name]) => plural(m[k]!, name)).join(', ');
/** Typical speed of a fleet, for guessing where one has got to. */
const FLEET = 13;
/** Enemy ships' torpedoes are avoided from this many seconds away. */
const COMB = 75;

export class Staff implements Headquarters {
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
  /** The oiler and her escort, which sail on their own. */
  private support = new Set<number>();
  private supportCourse = 0;
  /** How many the admiral wants kept armed; null to leave things as they are. */
  private wantArmed: { bombers: number; torpedo_planes: number } | null = null;
  private view: HeadquartersView | null = null;
  private readonly known = new Map<number, OwnAircraft>();
  private readonly homes = new Map<number, number>();
  private readonly names = new Map<number, string>();
  private readonly losses: Count = { fighters: 0, bombers: 0, torpedo_planes: 0 };
  private hulls = new Map<number, number>();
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
      for (const [type, code] of [['carrier', 'CV'], ['cruiser', 'CA'], ['oiler', 'AO']] as const) view.ships.filter((s) => s.type === type).forEach((s, i) => this.names.set(s.id, `${code}-${i + 1}`));
      this.course = this.supportCourse = this.flagship.heading;
      for (const s of view.ships) if (apart(s.position, this.flagship.position) > 12000) this.support.add(s.id);
    }
    this.countLosses(view);
    this.watchShips(view);
    this.listen(view);
    this.watchRadar(view);
    for (const op of [...this.operations]) this.manage(op, view);
    this.keepArmed(view);
    for (const s of view.ships) if (s.spec.flightDeck) this.runDeck(s, view);
    const out = this.outgoing;
    this.outgoing = [];
    return { helm: this.steer(view), radio: out };
  }

  // ------------------------------------------------------------------------------------------ keeping the picture

  private countLosses(view: HeadquartersView): void {
    const now = new Map(view.aircraft.map((a) => [a.id, a]));
    for (const [id, a] of this.known) if (!now.has(id)) {
      this.losses[kindOf(a)]++;
      for (const op of this.operations) if (op.crew.includes(id)) op.lost.add(id);
    }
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
    if (view.sighted.length) this.plot(view.sighted.map((s) => ({ t: s.type, x: s.position.x, z: s.position.z, h: degrees(s.heading), ...(s.burning ? { fire: 1 as const } : {}) })), 'our own lookouts', Math.min(...view.sighted.map((s) => s.range)), false);
    for (const m of view.radio) {
      const b = m.body as ToStaff;
      if (!b || typeof b !== 'object') continue;
      if ('saw' in b && b.saw === 'ships') this.plot(b.list, `aircraft ${m.from}`, b.from, !!b.cloud);
      else if ('saw' in b) {
        const from = this.flagship.position;
        this.tell(`Aircraft ${m.from} reports ${b.n} or more enemy aircraft bearing ${degrees(heading(from, b))}, ${km(apart(from, b))} km`);
      } else if ('off' in b) this.operations.find((o) => o.id === b.off)?.airborne.add(m.from);
      else if ('attacking' in b) {
        const op = this.operations.find((o) => o.id === b.attacking);
        if (op && op.state !== 'attacking') { op.state = 'attacking'; this.tell(`Operation ${op.id} is attacking`); }
      } else if ('claim' in b) {
        const op = this.operations.find((o) => o.id === b.claim);
        if (!op) continue;
        op.dropped++;
        if (!b.hit) continue;
        op.claims.set(b.on, (op.claims.get(b.on) ?? 0) + 1);
        const track = this.tracks.find((t) => t.name === op.track);
        if (track) track.claimed++;
      } else if ('nothing' in b) {
        const op = this.operations.find((o) => o.id === b.nothing);
        if (op?.kind === 'search') this.tell(`Aircraft ${m.from} finished its search leg and saw nothing`);
        const s = op?.squadrons.find((q) => q.crew.includes(m.from));
        if (!op || !s || s.empty) continue;
        s.empty = true;
        if (s.kind === 'fighters') continue;
        this.tell(`The ${s.kind.replace('_', ' ')} of operation ${op.id} found no enemy at the target and are giving up`, true);
        if (op.squadrons.every((q) => q.empty || q.kind === 'fighters')) op.state = 'returning';
      }
    }
  }

  private plot(list: { t: Looks; x: number; z: number; h: number; fire?: 1 }[], by: string, from: number, cloud: boolean): void {
    if (!list.length) return;
    const carriers = list.filter((s) => s.t === 'carrier'), key = carriers.length ? carriers : list, time = this.view!.time;
    const at = { x: key.reduce((s, c) => s + c.x, 0) / key.length, z: key.reduce((s, c) => s + c.z, 0) / key.length };
    // Reports from about the same place are taken to be about the same ships. Navigators being what they are, that is sometimes wrong.
    const near = this.tracks.filter((t) => apart(this.predict(t, 0), at) < 13000 + Math.min(12000, (time - t.seen) * 8)).sort((p, q) => apart(this.predict(p, 0), at) - apart(this.predict(q, 0), at));
    let track = near[0];
    const makeup: Makeup = {};
    for (const s of list) makeup[s.t] = (makeup[s.t] ?? 0) + 1;
    const burning = list.filter((s) => s.fire).length, flag = this.flagship.position;
    const text = `${by}, from ${Math.round(from / 1000)} km: ${describe(makeup)}${burning ? `, ${burning} burning` : ''}${cloud ? ', under heavy cloud' : ''}`;
    const where = `bearing ${degrees(heading(flag, at))}, ${km(apart(flag, at))} km, steering ${key[0].h}`;
    if (!track) {
      track = { name: `E${this.tracks.length + 1}`, at, course: key[0].h, makeup, carriers: carriers.length, by, burning, seen: time, claimed: 0, cloud, told: time, reports: [{ time, text }] };
      this.tracks.push(track);
      this.tell(`New contact ${track.name}, ${where}. Reported by ${text}`, true);
      return;
    }
    const total = (m: Makeup) => Object.values(m).reduce((s, n) => s + n, 0), doubt = (m: Makeup) => (m.unknown ?? 0) / total(m);
    // Take a new description over the old if it is at least as definite, and either from the same crew or about as complete.
    const better = doubt(makeup) <= doubt(track.makeup) && (by === track.by || total(makeup) >= total(track.makeup) * 0.6);
    const changed = better && (carriers.length !== track.carriers || (doubt(track.makeup) > 0 && doubt(makeup) === 0));
    Object.assign(track, { at, course: key[0].h, seen: time, burning, cloud, ...(better ? { makeup, carriers: carriers.length, by } : {}) });
    // A crew's running commentary is boiled down: their latest word replaces what they said a moment ago, unless it changes the picture.
    const before = track.reports.filter((q) => q.text.startsWith(`${by},`)).pop();
    if (before && !changed && time - before.time < 240 || before && before.text.split(': ')[1] === text.split(': ')[1]) Object.assign(before, better || before.time < time - 240 ? { time, text } : {});
    else track.reports.push({ time, text });
    if (track.reports.length > 6) track.reports.shift();
    if (changed || time - track.told > 240) { track.told = time; this.tell(`${track.name}, ${where}. Reported by ${text}`, changed); }
  }
  /** Where a track should be after some seconds, if it holds its course. */
  private predict(t: Track, inSeconds: number): Spot { return ahead(t.at, t.course / DEG, FLEET * Math.min(2400, this.view!.time - t.seen + inSeconds)); }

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
  /** Aircraft of one kind that could be given a mission, best first: those with, or without, a bomb or torpedo aboard. */
  private free(kind: Kind, armed = true): OwnAircraft[] {
    const view = this.view!;
    const depth = (a: OwnAircraft) => { const s = view.ships.find((x) => x.id === a.onDeck); return a.below || !s ? 1000 : deckFrame(s, view.wind).place(a.position).z; };
    const fit = [...this.known.values()].filter((a) => kindOf(a) === kind && a.onDeck >= 0 && (!a.below || a.ready) && !this.busy(a.id) && view.ships.some((s) => s.id === a.onDeck && !s.holes.length));
    // Whoever is at the front of a deck goes first; then share the launching between the carriers.
    const rank = (a: OwnAircraft) => (kind === 'fighters' ? 0 : (a.bombs > 0) === armed ? 0 : a.arming > 0 && armed ? 1 : 2);
    fit.sort((a, b) => rank(a) - rank(b) || depth(a) - depth(b) || a.id - b.id);
    const byShip = new Map<number, OwnAircraft[]>();
    for (const a of fit) byShip.set(a.onDeck, [...(byShip.get(a.onDeck) ?? []), a]);
    const mixed: OwnAircraft[] = [], queues = [...byShip.values()];
    for (let i = 0; queues.some((q) => q.length > i); i++) for (const q of queues) if (q[i]) mixed.push(q[i]);
    return mixed.sort((a, b) => rank(a) - rank(b));
  }

  private open(kind: Operation['kind'], crew: number[]): Operation {
    // On each deck those in front must go first, and everyone on deck before anyone from the hangar.
    const op: Operation = { id: this.nextOp++, kind, crew, started: this.view!.time, firstOff: -1, wait: 0, state: 'launching', target: null, track: null, aim: 'carriers', squadrons: [], escorting: 'bombers', slowLeft: -1, claims: new Map(), dropped: 0, waiting: [...crew], airborne: new Set(), home: new Set(), lost: new Set() };
    this.operations.push(op);
    for (const id of crew) this.homes.set(id, this.known.get(id)!.onDeck);
    return op;
  }

  /** Load or unload aircraft in the hangar to keep the number the admiral asked for. */
  private keepArmed(view: HeadquartersView): void {
    if (!this.wantArmed || view.time % 10 >= 1) return;
    for (const kind of ['bombers', 'torpedo_planes'] as const) {
      const idle = [...this.known.values()].filter((a) => kindOf(a) === kind && a.onDeck >= 0 && !this.busy(a.id));
      const armed = idle.filter((a) => a.bombs > 0 || a.arming > 0), short = this.wantArmed[kind] - armed.length;
      if (short > 0) for (const a of idle.filter((x) => x.below && x.ready && !x.bombs && !x.arming).slice(0, short)) this.say(a.id, { arm: true });
      else for (const a of armed.filter((x) => x.below).sort((p, q) => q.arming - p.arming).slice(0, -short)) this.say(a.id, { arm: false });
    }
  }

  private manage(op: Operation, view: HeadquartersView): void {
    for (const id of op.crew) {
      const a = this.known.get(id);
      if (!a || op.home.has(id)) continue;
      if (a.onDeck < 0 && !a.below) { op.airborne.add(id); op.waiting = op.waiting.filter((w) => w !== id); }
      else if (op.airborne.has(id) && a.below) op.home.add(id);
    }
    const inAir = (id: number) => op.airborne.has(id) && !op.home.has(id) && !op.lost.has(id);
    const flying = op.crew.filter(inAir);
    if (op.firstOff < 0 && op.airborne.size) op.firstOff = view.time;
    if (op.state === 'arming') {
      const empty = op.crew.map((id) => this.known.get(id)).filter((a): a is OwnAircraft => !!a && !isFighter(a.type) && !a.bombs);
      if (!empty.length) { op.state = 'launching'; this.tell(`Operation ${op.id} is armed and launching`); }
      else if (view.time % 10 < 1) for (const a of empty) if (!a.arming) this.say(a.id, { arm: true });
    }
    if (op.state === 'launching' && !op.waiting.some((id) => !op.lost.has(id))) op.state = op.kind === 'strike' ? 'forming' : 'outbound';
    if (op.kind === 'strike' && op.firstOff >= 0 && op.state !== 'returning') this.sendOff(op, inAir);
    // A strike sent to a bare spot on the chart takes the first ships reported near it as its target.
    if (op.kind === 'strike' && !op.track) op.track = this.tracks.filter((t) => t.seen > op.started && apart(t.at, op.target!) < 25000).sort((p, q) => q.seen - p.seen)[0]?.name ?? null;
    if (op.kind === 'strike' && (op.state === 'outbound' || op.state === 'attacking') && op.track && view.time % 60 < 1) {
      // Pass on fresh sightings to a strike already on its way.
      const track = this.tracks.find((t) => t.name === op.track), leader = this.known.get(flying[0]);
      if (track && leader && view.time - track.seen < 90) {
        const better = this.predict(track, apart(leader.position, track.at) / SPECS[leader.type].cruise);
        if (apart(better, op.target!) > 2500) { op.target = better; this.say('all', { op: op.id, target: { x: Math.round(better.x), z: Math.round(better.z) } }); }
      }
    }
    const inFlight = flying.length;
    if (op.state === 'attacking' && view.time % 30 < 1) {
      const enemy = op.target!, still = flying.some((id) => apart(this.known.get(id)!.position, enemy) < 34000);
      if (!still) { op.state = 'returning'; this.tell(`Operation ${op.id} is coming home with ${inFlight} aircraft. ${this.claims(op)}`, true); }
    }
    if (op.airborne.size && !op.waiting.length && !inFlight && op.state !== 'launching') {
      const back = op.home.size;
      this.tell(`Operation ${op.id} (${op.kind}) is over: ${back} aircraft back, ${op.lost.size} lost${op.kind === 'strike' ? `. ${this.claims(op)}` : ''}`, op.kind === 'strike');
      this.operations.splice(this.operations.indexOf(op), 1);
    }
    if (!op.airborne.size && op.crew.every((id) => op.lost.has(id))) this.operations.splice(this.operations.indexOf(op), 1);
  }

  private claims(op: Operation): string {
    const hits = [...op.claims].map(([on, n]) => `${plural(n, 'hit')} on ${on === 'unknown' ? 'an unidentified ship' : on === 'oiler' ? 'an oiler' : `a ${on}`}`);
    return !op.dropped ? 'No crew has reported dropping anything' : `Of ${op.dropped} crews who dropped, claims are: ${hits.join(', ') || 'no hits'}`;
  }

  /**
   * Squadrons leave one by one. Torpedo planes are slowest, so they go as soon as they are together, and the dive
   * bombers follow just late enough to arrive with them, if everyone finds the way.
   */
  private sendOff(op: Operation, inAir: (id: number) => boolean): void {
    const now = this.view!.time, out = now > op.firstOff + op.wait, distance = apart(this.flagship.position, op.target!);
    const slow = op.squadrons.find((s) => s.kind === 'torpedo_planes'), lag = slow && op.slowLeft >= 0 ? distance / SPECS.devastator.cruise - distance / SPECS.dauntless.cruise : 0;
    for (const s of op.squadrons) {
      if (s.left) continue;
      const living = s.crew.filter((id) => !op.lost.has(id)), up = living.filter(inAir);
      if (!living.length) { s.left = true; continue; }
      if (!up.length) continue;
      const together = up.length === living.length && now > op.firstOff + 90;
      const ward = op.squadrons.find((q) => q.kind === op.escorting && q !== s);
      const free = s === slow || !slow || slow.left && now >= op.slowLeft + lag;
      const go = s.kind === 'fighters' && ward ? ward.left && (together || out || now > op.slowLeft + lag) : (together || out) && free;
      if (!go) continue;
      s.left = true;
      if (s === slow) op.slowLeft = now;
      if (op.state === 'launching' || op.state === 'forming') op.state = 'outbound';
      const track = this.tracks.find((t) => t.name === op.track);
      if (track) op.target = this.predict(track, apart(this.flagship.position, track.at) / SPECS[this.known.get(up[0])!.type].cruise);
      const target = { x: Math.round(op.target!.x), z: Math.round(op.target!.z) };
      for (const id of living) this.say(id, { depart: op.id, target });
      this.tell(`Operation ${op.id}: ${plural(up.length, s.kind.replace('_', ' ').replace(/s$/, ''))} formed up and left`);
    }
  }

  /** The air boss: who launches next, and who has to get out of the way. */
  private runDeck(ship: ShipContact, view: HeadquartersView): void {
    const frame = deckFrame(ship, view.wind), here = view.aircraft.filter((a) => a.onDeck === ship.id);
    const standing = here.filter((a) => !a.below).map((a) => ({ a, z: frame.place(a.position).z }));
    const queue = this.operations.filter((o) => o.state !== 'arming').flatMap((o) => o.waiting.filter((id) => !o.lost.has(id))).map((id) => this.known.get(id)).filter((a): a is OwnAircraft => !!a && a.onDeck === ship.id);
    const onDeck = queue.filter((a) => !a.below);
    if (view.time % 5 < 1) for (const a of onDeck) this.say(a.id, { go: true });
    // From the hangar, one at a time, and only once those already standing on deck have gone.
    const next = queue.find((a) => a.below);
    if (next && !onDeck.length && view.time % 5 < 1) this.say(next.id, { go: true });

    const returning = view.aircraft.some((a) => a.onDeck < 0 && this.homes.get(a.id) === ship.id && apart(a.position, ship.position) < 14000 && this.operations.some((o) => o.crew.includes(a.id) && (o.state === 'returning' || a.endurance < 900 || (a.bombs === 0 && o.kind === 'strike' && !isFighter(a.type)))));
    const front = Math.max(-Infinity, ...standing.filter((s) => onDeck.includes(s.a)).map((s) => s.z));
    if (view.time % 15 < 1) for (const s of standing) {
      if (queue.includes(s.a) || this.busy(s.a.id)) continue;
      // An idle aircraft ahead of one that must launch, or on a deck needed for landing, goes below.
      if (s.z < front || returning) this.say(s.a.id, { stow: true });
    }
  }

  private steer(view: HeadquartersView): Record<number, number> {
    const launching = this.operations.some((o) => o.state !== 'arming' && o.waiting.some((id) => !o.lost.has(id)));
    const landing = view.aircraft.some((a) => a.onDeck < 0 && (a.gear > 0.5 || (this.flagship && apart(a.position, this.flagship.position) < 7000 && a.position.y < 700 && this.busy(a.id) && !this.operations.some((o) => o.crew.includes(a.id) && (o.state === 'launching' || o.state === 'forming' || o.squadrons.some((q) => !q.left && q.crew.includes(a.id)))))));
    const calm = hypot(view.wind.x, view.wind.z) < 0.5;
    const want = (launching || landing) && !calm ? atan2(-view.wind.x, view.wind.z) : this.course!;
    return Object.fromEntries(view.ships.map((s) => [s.id, this.dodge(s, view) ?? (this.support.has(s.id) ? this.supportCourse : want)]));
  }
  /** Captains turn to run along the path of a torpedo that would hit them, whichever way round is quicker. */
  private dodge(s: ShipContact, view: HeadquartersView): number | null {
    let soonest = COMB, course: number | null = null;
    for (const t of view.torpedoes) {
      const d = { x: s.position.x - t.position.x, z: s.position.z - t.position.z }, v = { x: t.velocity.x - s.velocity.x, z: t.velocity.z - s.velocity.z };
      const when = (d.x * v.x + d.z * v.z) / Math.max(1, v.x * v.x + v.z * v.z);
      if (when <= 0 || when > soonest || hypot(d.x - v.x * when, d.z - v.z * when) > s.spec.length) continue;
      soonest = when;
      const along = atan2(t.velocity.x, -t.velocity.z);
      course = Math.abs(turnTo(s.heading, along)) < Math.PI / 2 ? along : along + Math.PI;
    }
    return course;
  }

  // ------------------------------------------------------------------------------------------ the admiral's side

  private resolve(t: Target): { spot: Spot; track: string | null } | string {
    if (typeof t === 'string') {
      const track = this.tracks.find((e) => e.name.toLowerCase() === t.toLowerCase());
      return track ? { spot: this.predict(track, 0), track: track.name } : `No enemy contact called ${t}`;
    }
    return { spot: ahead(this.flagship.position, t.bearing / DEG, Math.max(5, Math.min(220, t.distance_km)) * 1000), track: null };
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
    const pick = (kind: Kind, n: number | undefined, armed = true) => this.free(kind, armed).slice(0, Math.max(0, Math.round(n ?? 0))).map((a) => a.id);
    const flag = this.flagship.position;
    const assign = (op: Operation, make: (id: number, i: number) => ToAircraft) => op.crew.forEach((id, i) => { this.say(id, { home: this.homes.get(id)! }); this.say(id, make(id, i)); });
    switch (o.do) {
      case 'search': {
        // Scouts travel light: use aircraft without bombs aboard if there are any.
        const crew = pick(o.type === 'fighter' ? 'fighters' : 'bombers', Math.min(o.aircraft, 16), false);
        if (!crew.length) return 'No aircraft free to search';
        const spec = SPECS[this.known.get(crew[0])!.type], reach = ((spec.endurance - 900) * spec.cruise) / 2.15;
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
        const crew = pick('fighters', Math.min(o.fighters, 40));
        if (!crew.length) return 'No fighters free for patrol';
        const op = this.open('patrol', crew);
        assign(op, () => ({ task: 'patrol', op: op.id, alt: 2800 }));
        return `Operation ${op.id}: ${crew.length} fighters will patrol over the fleet until they run low on fuel`;
      }
      case 'strike': {
        const to = this.resolve(o.target);
        if (typeof to === 'string') return to;
        const torpedo = pick('torpedo_planes', o.torpedo_planes), bombers = pick('bombers', o.bombers), fighters = pick('fighters', o.fighters), crew = [...torpedo, ...bombers, ...fighters];
        if (!crew.length) return 'No aircraft free to strike';
        const view = this.view!, op = this.open('strike', crew), deck = (id: number) => { const a = this.known.get(id)!; return a.below ? 1000 : deckFrame(view.ships.find((s) => s.id === a.onDeck)!, view.wind).place(a.position).z; };
        op.waiting = [...crew].sort((a, b) => deck(a) - deck(b));
        op.target = to.spot; op.track = to.track; op.aim = o.aim === 'escorts' ? 'escorts' : 'carriers';
        op.wait = Math.max(0, Math.min(40, o.wait_minutes ?? 15)) * 60;
        op.escorting = (o.escort === 'torpedo_planes' && torpedo.length) || !bombers.length ? 'torpedo_planes' : 'bombers';
        op.squadrons = ([['torpedo_planes', torpedo], ['bombers', bombers], ['fighters', fighters]] as const).filter(([, c]) => c.length).map(([kind, c]) => ({ kind, crew: c, left: false, empty: false }));
        const out = heading(flag, to.spot), round = (p: Spot) => ({ x: Math.round(p.x), z: Math.round(p.z) }), ward = op.squadrons.find((s) => s.kind === op.escorting);
        for (const s of op.squadrons) {
          const at = round(ahead(flag, out, s.kind === 'torpedo_planes' ? 7500 : 4500)), escort = s.kind === 'fighters';
          const alt = s.kind === 'torpedo_planes' || (escort && op.escorting === 'torpedo_planes') ? 1400 : 2900;
          for (const id of s.crew) {
            this.say(id, { home: this.homes.get(id)! });
            this.say(id, { task: 'strike', op: op.id, crew: s.crew, at, alt: escort ? alt + 500 : alt, target: round(to.spot), aim: op.aim, role: escort ? 'escort' : 'bomb', ...(escort && ward ? { with: ward.crew.slice(0, 10) } : {}) });
          }
        }
        const distance = apart(flag, to.spot), minutes = Math.round(distance / (torpedo.length ? SPECS.devastator : SPECS.dauntless).cruise / 60);
        const unarmed = [...torpedo, ...bombers].filter((id) => !this.known.get(id)!.bombs), wait = Math.max(0, ...unarmed.map((id) => this.known.get(id)!.arming || ARMING));
        if (unarmed.length) op.state = 'arming';
        const reach = [...(fighters.length ? [['fighters', SPECS.wildcat, op.wait * 0.5] as const] : []), ...(torpedo.length ? [['torpedo planes', SPECS.devastator, op.wait * 0.5] as const] : []), ...(bombers.length ? [['bombers', SPECS.dauntless, op.wait * 0.5] as const] : [])]
          .filter(([, spec, idle]) => distance * 2 > (spec.endurance - 900 - idle) * spec.cruise).map(([name]) => name);
        return `Operation ${op.id}: ${bombers.length} bombers, ${torpedo.length} torpedo planes and ${fighters.length} fighters will strike ${km(distance)} km away, about ${minutes} minutes' flight.`
          + (unarmed.length ? ` ${unarmed.length} of them must be armed first, so launching starts in about ${Math.ceil(wait / 60)} minutes; ${crew.length - unarmed.length} could have gone at once.` : '')
          + (reach.length ? ` Warning: that is at or beyond the fuel range of the ${reach.join(' and ')}.` : '');
      }
      case 'arm': {
        this.wantArmed = { bombers: Math.max(0, Math.round(o.bombers)), torpedo_planes: Math.max(0, Math.round(o.torpedo_planes)) };
        const all = (n: number, what: string) => (n >= 99 ? `all ${what}` : `${n} ${what}`);
        return `Will keep ${all(this.wantArmed.bombers, 'bombers')} and ${all(this.wantArmed.torpedo_planes, 'torpedo planes')} armed. Arming takes ${ARMING / 60} minutes, disarming half that`;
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
      case 'steer': {
        let course = ((o.heading % 360) + 360) % 360 / DEG;
        if (course > Math.PI) course -= 2 * Math.PI;
        if (o.group === 'support') { this.supportCourse = course; return `The support group will steer ${degrees(course)}`; }
        this.course = course;
        return `Steering ${degrees(course)} except when launching or landing`;
      }
    }
  }

  report(): Report {
    const v = this.view!, flag = this.flagship, from = flag.position;
    const sky = (cover: number) => (cover > 0.55 ? 'overcast' : cover > 0.25 ? 'broken cloud' : 'clear');
    const afloat = (type: string) => v.ships.filter((s) => s.type === type).length, group = v.ships.find((s) => this.support.has(s.id));
    return {
      minutes: Math.round(v.time / 6) / 10, why: [...this.urgent],
      wind: { from: degrees(atan2(-v.wind.x, v.wind.z)), knots: Math.round(hypot(v.wind.x, v.wind.z) * 1.944) },
      flagship: { east: km(from.x), north: km(-from.z), heading: degrees(flag.heading) },
      carriers: v.ships.filter((s) => s.type === 'carrier').map((s) => {
        const aboard = v.aircraft.filter((a) => a.onDeck === s.id), below = aboard.filter((a) => a.below), plain = (a: OwnAircraft) => !isFighter(a.type) && !a.bombs;
        return { name: this.names.get(s.id)!, hull: Math.round(s.health * 100), guns: `${s.guns.working}/${s.guns.total}`, craters: s.holes.length, burning: s.burning,
          on_deck: count(aboard.filter((a) => !a.below)), ready_below: count(below.filter((a) => a.ready && !plain(a) && !a.arming)), arming_below: count(below.filter((a) => a.arming > 0)), unarmed_below: count(below.filter((a) => a.ready && plain(a) && !a.arming)), refitting_below: count(below.filter((a) => !a.ready)) };
      }),
      other_ships: { cruisers: afloat('cruiser'), destroyers: afloat('destroyer'), oilers: afloat('oiler') },
      ...(group ? { support_group: { bearing: degrees(heading(from, group.position)), distance_km: km(apart(from, group.position)), heading: degrees(group.heading) } } : {}),
      sky: { over_fleet: sky(v.cover(from.x, from.z)), cloud_banks: v.banks.map((b) => ({ bearing: degrees(heading(from, b)), distance_km: km(apart(from, b)), radius_km: Math.round(b.radius / 1000) })).sort((a, b) => a.distance_km - b.distance_km).slice(0, 6) },
      operations: this.operations.map((o) => {
        const flying = o.crew.filter((id) => o.airborne.has(id) && !o.home.has(id)).map((id) => this.known.get(id)).filter((a): a is OwnAircraft => !!a);
        const p = flying[0]?.position ?? from;
        return { op: o.id, kind: o.kind, state: o.state, aircraft: flying.length + o.waiting.length, lost: o.lost.size, bearing: degrees(heading(from, p)), distance_km: km(apart(from, p)),
          fuel_minutes: flying.length ? Math.round(Math.min(...flying.map((a) => a.endurance)) / 60) : 0 };
      }),
      enemy: this.tracks.map((t) => {
        const p = this.predict(t, 0);
        return { name: t.name, bearing: degrees(heading(from, p)), distance_km: km(apart(from, p)), course: t.course, seems_to_be: describe(t.makeup), carriers: t.carriers, seen_burning: t.burning, hits_claimed: t.claimed, seen_minutes_ago: Math.round((v.time - t.seen) / 60),
          reports: t.reports.map((q) => `${Math.floor(q.time / 60)} min: ${q.text}`) };
      }),
      radar: this.raids.slice(0, 6).map((r) => ({ bearing: degrees(heading(from, r.at)), distance_km: km(apart(from, r.at)), aircraft: r.count })),
      news: this.news.slice(-24), losses: { ...this.losses },
    };
  }
}
