import type { Admiral, Count, Decision, Order, Report } from './orders.ts';

/** The admiral by the book: patrol overhead, arm everything, search the likely sector, then one massed strike as soon as a carrier is reported.
 * Closes to a distance its aircraft can fly there and back, and no nearer. */
export class ScriptedAdmiral implements Admiral {
  readonly name = 'scripted';
  private readonly bearing: number;
  private searched = -99;
  private struck = -99;
  private armed = false;
  private course = -1;
  /** `bearing`: the rough direction intelligence gives for the enemy. */
  constructor(bearing: number) { this.bearing = bearing; }

  decide(r: Report): Decision {
    const orders: Order[] = [];
    const sum = (kind: keyof Count, unarmed = false) => r.carriers.reduce((s, c) => s + c.on_deck[kind] + c.ready_below[kind] + (unarmed ? c.unarmed_below[kind] : 0), 0);
    const fighters = sum('fighters'), bombers = sum('bombers'), torpedo_planes = sum('torpedo_planes');
    const flying = (kind: string) => r.operations.filter((o) => o.kind === kind && o.state !== 'returning').reduce((s, o) => s + o.aircraft, 0);
    const target = r.enemy.filter((e) => e.carriers > 0 && e.seen_minutes_ago < 25).sort((a, b) => a.seen_minutes_ago - b.seen_minutes_ago)[0];
    const striking = r.operations.some((o) => o.kind === 'strike' && o.state !== 'returning');
    if (flying('patrol') < 4 * r.carriers.length && fighters > 0) orders.push({ do: 'patrol', fighters: 4 * r.carriers.length - flying('patrol') });
    if (target && !striking && bombers + torpedo_planes >= 6 && r.minutes - this.struck > 6) {
      this.struck = r.minutes;
      orders.push({ do: 'strike', target: target.name, bombers, torpedo_planes, fighters: Math.floor(fighters / 2) });
    } else if (!target && !r.operations.some((o) => o.kind === 'search') && r.minutes - this.searched > 8) {
      const again = this.searched > 0;
      this.searched = r.minutes;
      orders.push({ do: 'search', aircraft: 8, type: 'bomber', bearing: this.bearing, arc: again ? 200 : 110, distance_km: 165 });
    }
    // Where the enemy carriers were last known to be, or else where intelligence puts them.
    const last = r.enemy.filter((e) => e.carriers > 0).sort((a, b) => a.seen_minutes_ago - b.seen_minutes_ago)[0];
    const wanted = !last ? (r.minutes < 40 ? this.bearing : this.course) : last.distance_km > 110 ? last.bearing : last.distance_km < 80 ? (last.bearing + 180) % 360 : this.course;
    if (wanted >= 0 && (this.course < 0 || Math.abs(((wanted - this.course + 540) % 360) - 180) > 20)) {
      this.course = wanted;
      orders.push({ do: 'steer', heading: Math.round(wanted) });
    }
    if (!this.armed) { this.armed = true; orders.push({ do: 'arm', bombers: 99, torpedo_planes: 99 }); }
    return { orders, wake_minutes: 4 };
  }
}
