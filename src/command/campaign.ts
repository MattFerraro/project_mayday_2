import { navalAviator } from '../bots/naval.ts';
import type { Team } from '../sim/controller.ts';
import { cos, sin } from '../sim/exact.ts';
import { makeRng, v3 } from '../sim/math.ts';
import { deckSpots } from '../sim/scenarios.ts';
import type { ShipEntry } from '../sim/ships.ts';
import type { AircraftType } from '../sim/specs.ts';
import { Weather } from '../sim/weather.ts';
import { type Entry, World } from '../sim/world.ts';
import { type Admiral, type Decision, checkDecision } from './orders.ts';
import { ARMING, Staff } from './staff.ts';

/**
 * Recordings only replay on the engine that made them. When a change alters battles, raise this number: the viewer
 * then leaves older recordings out, and they can be deleted.
 */
export const SEASON = 3;

export interface Setup { seed: number; carriers: number; /** Per carrier. */ fighters: number; bombers: number; torpedoes: number; minutes: number }
export const DEFAULT_SETUP: Omit<Setup, 'seed'> = { carriers: 2, fighters: 14, bombers: 16, torpedoes: 8, minutes: 150 };
export interface Briefing { /** Roughly where intelligence puts the enemy, compass degrees. */ bearing: number; fleet: string }
/** One admiral's decision, as taken. With the setup, a list of these reproduces the battle exactly. */
export interface LoggedDecision { time: number; team: Team; decision: Decision; replies: string[]; problems: string[] }
export interface Recording { version: 1; setup: Setup; admirals: Record<Team, string>; decisions: LoggedDecision[]; result?: { winner: string; reason: string; time: number } }

/** How far apart the fleets start, metres. */
export const SEPARATION = { least: 90000, most: 135000 };
/** Everything about the battle comes from the seed: distance, direction, wind, cloud, how each fleet is steering and arranged. */
export function campaignWorld(setup: Setup): { world: World; staff: Record<Team, Staff>; briefing: Record<Team, Briefing> } {
  const random = makeRng(setup.seed * 31 + 5), DEG = Math.PI / 180;
  const separation = SEPARATION.least + random() * (SEPARATION.most - SEPARATION.least), axis = random() * 360, wind = random() * 360 * DEG, strength = 4 + random() * 5;
  const staff = { red: new Staff(), blue: new Staff() }, ships: ShipEntry[] = [], entries: Entry[] = [], briefing = {} as Record<Team, Briefing>;
  for (const team of ['blue', 'red'] as const) {
    const side = team === 'blue' ? 0 : 180, toEnemy = axis + side + 180;
    const cx = sin((axis + side) * DEG) * separation / 2, cz = -cos((axis + side) * DEG) * separation / 2;
    const course = random() * 360 * DEG, first = ships.length;
    const place = (right: number, back: number) => v3(cx + cos(course) * right - sin(course) * back, 0, cz + sin(course) * right + cos(course) * back);
    for (let i = 0; i < setup.carriers; i++) ships.push({ team, type: 'carrier', position: place((i - (setup.carriers - 1) / 2) * 2600, (i % 2) * 500), heading: course });
    const screen = 2 + setup.carriers * 3, turn = random() * 360;
    for (let i = 0; i < screen; i++) {
      const a = (turn + (360 * i) / screen) * DEG, wide = 1500 + (setup.carriers - 1) * 1300;
      ships.push({ team, type: i % Math.ceil(screen / 2) ? 'destroyer' : 'cruiser', position: place(sin(a) * wide, -cos(a) * 1700), heading: course, pace: 14 });
    }
    // An oiler and her escort keep well away on the side away from the enemy, more or less.
    const away = (axis + side + (random() - 0.5) * 200) * DEG, far = 28000 + random() * 22000, ox = cx + sin(away) * far, oz = cz - cos(away) * far;
    for (const [type, x, z] of [['oiler', 0, 0], ['cruiser', 900, -700], ['destroyer', -900, -700], ['destroyer', 0, 1300]] as const) ships.push({ team, type, position: v3(ox + x, 0, oz + z), heading: course, pace: 8 });
    for (let c = 0; c < setup.carriers; c++) {
      const spots = deckSpots(14), total = setup.fighters + setup.bombers + setup.torpedoes;
      for (let i = 0; i < total; i++) {
        // Spotted on deck, front first: patrol fighters, then armed dive bombers. Everyone else is below, unarmed.
        const type: AircraftType = i < 4 || i >= total - (setup.fighters - 4) ? 'wildcat' : i < 4 + setup.bombers ? 'dauntless' : 'devastator';
        entries.push({ team, type, pilot: 'naval', create: navalAviator, position: v3(), heading: 0, speed: 0, deck: { ship: first + c, ...((i < 4 + setup.bombers && spots[i]) || { x: 0, z: 0, below: true }) } });
      }
    }
    briefing[team] = {
      bearing: Math.round((((toEnemy + (random() - 0.5) * 70) % 360) + 360) % 360),
      fleet: `${setup.carriers} carriers, 2 cruisers and ${screen - 2} destroyers around them, ${setup.fighters * setup.carriers} fighters, ${setup.bombers * setup.carriers} dive bombers and ${setup.torpedoes * setup.carriers} torpedo planes; and a separate support group of an oiler, a cruiser and 2 destroyers`,
    };
  }
  const blowing = v3(-sin(wind) * strength, 0, cos(wind) * strength);
  const world = new World({
    seed: setup.seed, ships, entries, wind: blowing, weather: new Weather(setup.seed, blowing), headquarters: staff,
    timeLimit: setup.minutes * 60, arenaRadius: 280000, turnaround: 300, arming: ARMING,
  });
  return { world, staff, briefing };
}

/** Runs a battle, stopping the clock whenever an admiral has to think. */
export class Campaign {
  readonly recording: Recording;
  readonly world: World;
  readonly staff: Record<Team, Staff>;
  private readonly admirals: Record<Team, Admiral>;
  private readonly lastAsked: Record<Team, number> = { red: -999, blue: -999 };
  /** Shortest time between two questions to the same admiral, seconds. */
  private readonly patience = 30;

  constructor(setup: Setup, make: Record<Team, (b: Briefing) => Admiral>) {
    const { world, staff, briefing } = campaignWorld(setup);
    this.world = world;
    this.staff = staff;
    this.admirals = { red: make.red(briefing.red), blue: make.blue(briefing.blue) };
    this.recording = { version: 1, setup, admirals: { red: this.admirals.red.name, blue: this.admirals.blue.name }, decisions: [] };
  }

  private due(team: Team): boolean {
    const s = this.staff[team], t = this.world.time;
    return this.world.ships.some((x) => x.team === team && x.type === 'carrier' && x.health > 0) && t - this.lastAsked[team] >= (t < 5 ? 0 : this.patience) && (s.urgent.length > 0 || t >= s.wakeAt);
  }

  /** For admirals who answer at once, such as scripted ones: ask whoever is due. Call before every world step. */
  before(): LoggedDecision[] {
    if (this.world.tick % 120 !== 1) return [];
    return (['blue', 'red'] as const).filter((t) => this.due(t)).map((team) => {
      const answer = this.admirals[team].decide(this.staff[team].report());
      if (answer instanceof Promise) throw new Error(`${this.admirals[team].name} needs time to think: use step()`);
      return this.accept(team, answer);
    });
  }
  private accept(team: Team, answer: Decision): LoggedDecision {
    const { decision, problems } = checkDecision(answer);
    this.lastAsked[team] = this.world.time;
    const logged = { time: this.world.time, team, decision, replies: this.staff[team].carryOut(decision), problems };
    this.recording.decisions.push(logged);
    return logged;
  }

  /** Advance one tick, asking admirals first if they are due. Both decide from the same moment, at the same time. */
  async step(onDecision?: (d: LoggedDecision) => void): Promise<void> {
    const w = this.world;
    if (w.tick % 120 === 1) {
      const teams = (['blue', 'red'] as const).filter((t) => this.due(t));
      if (teams.length) {
        const answers = await Promise.all(teams.map((t) => this.admirals[t].decide(this.staff[t].report())));
        teams.forEach((team, i) => { const d = this.accept(team, answers[i]); onDecision?.(d); });
      }
    }
    w.step();
    if (w.result) this.recording.result = w.result;
  }
}

/** Plays a recording back: the same setup, with each decision given at the moment it was taken. */
export class Replay {
  readonly world: World;
  readonly staff: Record<Team, Staff>;
  private next = 0;
  private readonly recording: Recording;
  constructor(recording: Recording) { this.recording = recording; ({ world: this.world, staff: this.staff } = campaignWorld(recording.setup)); }
  /** Call before every world step. Returns decisions taken at this moment. */
  before(): LoggedDecision[] {
    const now: LoggedDecision[] = [], list = this.recording.decisions;
    while (list[this.next] && list[this.next].time <= this.world.time + 1e-6) {
      const d = list[this.next++];
      this.staff[d.team].carryOut(d.decision);
      now.push(d);
    }
    return now;
  }
}
