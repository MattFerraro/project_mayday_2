import { Campaign, DEFAULT_SETUP, type LoggedDecision, type Recording, Replay } from '../command/campaign.ts';
import { ScriptedAdmiral } from '../command/scripted.ts';
import type { Staff } from '../command/staff.ts';
import type { Team } from '../sim/controller.ts';
import type { World } from '../sim/world.ts';
import { Chart } from './chart.ts';

interface Driver { readonly world: World; readonly staff: Record<Team, Staff>; before(): LoggedDecision[] }
const proper = (name: string) => ({ 'claude-opus-5-6': 'Opus 5.6', 'claude-sonnet-5-6': 'Sonnet 5.6', scripted: 'Scripted admiral' })[name] ?? name;

/** Plays a fleet battle, recorded or freshly simulated: the chart, the admirals' notes, and the pacing. */
export class FleetShow {
  readonly driver: Driver;
  private readonly chart: Chart;
  private readonly root: HTMLElement;
  /** Fast through the quiet stretches, slow when something is happening. */
  auto = true;
  pace = 1;
  private assessed = -9;
  constructor(root: HTMLElement, source: Recording | number) {
    this.root = root;
    const names = typeof source === 'number' ? { red: 'scripted', blue: 'scripted' } : source.admirals;
    this.driver = typeof source === 'number'
      ? new Campaign({ ...DEFAULT_SETUP, seed: source }, { red: (b) => new ScriptedAdmiral(b.bearing), blue: (b) => new ScriptedAdmiral(b.bearing) })
      : new Replay(source);
    this.chart = new Chart(root.querySelector('canvas')!);
    for (const team of ['blue', 'red'] as const) { this.part(team, 'name').textContent = proper(names[team]); this.part(team, 'note').textContent = ''; }
    root.hidden = false;
  }
  private part(team: Team, what: string): HTMLElement { return this.root.querySelector(`[data-${what}=${team}]`)!; }

  before(): void {
    for (const d of this.driver.before()) {
      const orders = d.decision.orders.length ? d.replies.join('. ') : '';
      this.part(d.team, 'note').textContent = d.decision.note ?? orders;
      this.part(d.team, 'time').textContent = `${Math.floor(d.time / 60)} min`;
    }
  }
  /** How many times real speed to run at. */
  speed(): number {
    const w = this.driver.world;
    if (!this.auto) return this.pace;
    if (Math.abs(w.time - this.assessed) < 1) return this.pace;
    this.assessed = w.time;
    const flying = w.aircraft.filter((a) => a.status === 'alive' && a.deck < 0), enemies = (t: Team) => flying.filter((a) => a.team !== t);
    const [red, blue] = [enemies('blue'), enemies('red')];
    let fighting = w.bombs.length * 3 + w.aircraft.filter((a) => a.status === 'falling').length * 2;
    for (const a of blue) if (red.some((b) => Math.abs(a.position.x - b.position.x) < 1500 && Math.abs(a.position.z - b.position.z) < 1500)) fighting++;
    const raided = w.ships.some((s) => s.health > 0 && flying.some((a) => a.team !== s.team && a.bombs > 0 && Math.abs(a.position.x - s.position.x) < 6000 && Math.abs(a.position.z - s.position.z) < 6000));
    this.pace = raided || fighting > 6 ? 1 : fighting > 0 ? 3 : w.time < 60 ? 3 : 40;
    return this.pace;
  }
  draw(focus: number): void { this.chart.draw(this.driver.world, this.driver.staff, focus); }
  toggleChart(): void { this.root.classList.toggle('large'); }
  close(): void { this.root.hidden = true; }
}
