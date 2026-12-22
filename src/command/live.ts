import type { Team } from '../sim/controller.ts';
import type { World } from '../sim/world.ts';
import { type Briefing, type LoggedDecision, type Recording, type Setup, campaignWorld } from './campaign.ts';
import { type Admiral, type Decision, type Order, checkDecision } from './orders.ts';
import type { Staff } from './staff.ts';

/** A battle being fought now. A person may give orders at any moment; other admirals are asked when due, and the clock stops while they think. */
export class LiveCampaign {
  readonly world: World;
  readonly staff: Record<Team, Staff>;
  readonly briefing: Record<Team, Briefing>;
  readonly recording: Recording;
  /** Name of an admiral who is thinking, if any. The world must not be stepped until this is null. */
  thinking: string | null = null;
  /** Set when the last answer from an admiral never came. */
  trouble: string | null = null;
  private readonly admirals: Partial<Record<Team, Admiral>> = {};
  private readonly lastAsked: Record<Team, number> = { red: -999, blue: -999 };
  private arrived: LoggedDecision[] = [];

  /** Teams without an entry in `make` are commanded by hand through `order`. */
  constructor(setup: Setup, make: Partial<Record<Team, (b: Briefing) => Admiral>>, person = 'You') {
    ({ world: this.world, staff: this.staff, briefing: this.briefing } = campaignWorld(setup));
    for (const t of ['red', 'blue'] as const) { const m = make[t]; if (m) this.admirals[t] = m(this.briefing[t]); }
    this.recording = { version: 1, setup, admirals: { red: this.admirals.red?.name ?? person, blue: this.admirals.blue?.name ?? person }, decisions: [] };
  }

  /** The staff have had their first look round, and can take orders. */
  get ready(): boolean { return this.world.tick > 0; }

  private accept(team: Team, raw: unknown): LoggedDecision {
    const { decision, problems } = checkDecision(raw), logged = { time: this.world.time, team, decision, replies: this.staff[team].carryOut(decision), problems };
    this.recording.decisions.push(logged);
    return logged;
  }

  /** Give one order by hand, now. Returns the staff's answer. */
  order(team: Team, order: Order): string {
    const d = this.accept(team, { orders: [order], wake_minutes: 20 } satisfies Decision);
    this.arrived.push(d);
    return [...d.replies, ...d.problems].join(' ');
  }

  /** Call before every world step; then step only if `thinking` is null. Returns decisions that have come in. */
  before(): LoggedDecision[] {
    const w = this.world;
    if (!this.thinking && w.tick % 120 === 1) for (const team of ['blue', 'red'] as const) {
      const admiral = this.admirals[team], s = this.staff[team];
      const alive = w.ships.some((x) => x.team === team && x.type === 'carrier' && x.health > 0);
      if (!admiral || !alive || w.time - this.lastAsked[team] < (w.time < 5 ? 1 : 60) || !(s.urgent.length || w.time >= s.wakeAt)) continue;
      this.lastAsked[team] = w.time;
      const answer = admiral.decide(s.report());
      if (!(answer instanceof Promise)) { this.arrived.push(this.accept(team, answer)); continue; }
      this.thinking = admiral.name;
      void answer.then((d) => { this.trouble = null; return d; }).catch((error): Decision => { console.error(`${admiral.name}:`, error); this.trouble = String((error as Error).message || error); return { orders: [], wake_minutes: 3 }; })
        .then((d) => { this.arrived.push(this.accept(team, d)); this.thinking = null; });
      break; // one at a time; the other is asked as soon as this one has answered
    }
    const now = this.arrived;
    this.arrived = [];
    return now;
  }
}
