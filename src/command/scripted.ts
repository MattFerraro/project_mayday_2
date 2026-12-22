import type { Admiral, Decision, Order, Report } from './orders.ts';

/** The admiral by the book: patrol overhead, search the likely sector, then one massed strike as soon as the enemy is found. */
export class ScriptedAdmiral implements Admiral {
  readonly name = 'scripted';
  private readonly bearing: number;
  private searched = -99;
  private struck = -99;
  /** `bearing`: the rough direction intelligence gives for the enemy. */
  constructor(bearing: number) { this.bearing = bearing; }

  decide(r: Report): Decision {
    const orders: Order[] = [];
    const sum = (pick: (c: Report['carriers'][number]) => number) => r.carriers.reduce((s, c) => s + pick(c), 0);
    const fighters = sum((c) => c.on_deck.fighters + c.ready_below.fighters), bombers = sum((c) => c.on_deck.bombers + c.ready_below.bombers);
    const flying = (kind: string) => r.operations.filter((o) => o.kind === kind && o.state !== 'returning').reduce((s, o) => s + o.aircraft, 0);
    const target = r.enemy.filter((e) => e.carriers > 0 && e.seen_minutes_ago < 25).sort((a, b) => a.seen_minutes_ago - b.seen_minutes_ago)[0];
    const striking = r.operations.some((o) => o.kind === 'strike' && o.state !== 'returning');
    if (flying('patrol') < 4 * r.carriers.length && fighters > 0) orders.push({ do: 'patrol', fighters: 4 * r.carriers.length - flying('patrol') });
    if (target && !striking && bombers >= 6 && r.minutes - this.struck > 6) {
      this.struck = r.minutes;
      orders.push({ do: 'strike', target: target.name, bombers, fighters: Math.floor(fighters / 2), wait_minutes: 14 });
    } else if (!target && !r.operations.some((o) => o.kind === 'search') && r.minutes - this.searched > 8) {
      const again = this.searched > 0;
      this.searched = r.minutes;
      orders.push({ do: 'search', aircraft: 8, type: 'bomber', bearing: this.bearing, arc: again ? 200 : 110, distance_km: 115 });
    }
    return { orders, wake_minutes: 4 };
  }
}
