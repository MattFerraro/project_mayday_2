import { Campaign, DEFAULT_SETUP, type LoggedDecision, type Recording, Replay } from '../command/campaign.ts';
import { ScriptedAdmiral } from '../command/scripted.ts';
import type { Staff } from '../command/staff.ts';
import type { Team } from '../sim/controller.ts';
import type { World } from '../sim/world.ts';
import { LiveCampaign } from '../command/live.ts';
import { RemoteAdmiral } from '../command/remote.ts';
import { Chart } from './chart.ts';
import { CommandDesk } from './command.ts';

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
  /** Set when a person commands the blue fleet. */
  readonly desk: CommandDesk | null = null;
  private readonly live: LiveCampaign | null = null;
  private saved = false;
  savedAs = '';
  constructor(root: HTMLElement, source: Recording | number, opponent?: string) {
    this.root = root;
    const setup = { ...DEFAULT_SETUP, seed: typeof source === 'number' ? source : 0 };
    if (opponent) this.live = new LiveCampaign(setup, { red: (b) => (opponent === 'scripted' ? new ScriptedAdmiral(b.bearing) : new RemoteAdmiral(opponent, b, setup)) });
    const names = this.live ? this.live.recording.admirals : typeof source === 'number' ? { red: 'scripted', blue: 'scripted' } : source.admirals;
    this.driver = this.live ?? (typeof source === 'number'
      ? new Campaign(setup, { red: (b) => new ScriptedAdmiral(b.bearing), blue: (b) => new ScriptedAdmiral(b.bearing) })
      : new Replay(source));
    this.chart = new Chart(root.querySelector('canvas')!);
    for (const team of ['blue', 'red'] as const) { this.part(team, 'name').textContent = proper(names[team]); this.part(team, 'note').textContent = ''; }
    root.hidden = false;
    root.classList.toggle('large', !!this.live);
    root.classList.toggle('commanding', !!this.live);
    if (this.live) {
      const live = this.live, canvas = root.querySelector('canvas')!, desk = (this.desk = new CommandDesk(document.getElementById('desk')!, live, 'blue'));
      this.chart.side = 'blue';
      canvas.onpointermove = (e) => desk.hover(this.chart.locate(e, live.world, live.staff));
      canvas.onpointerleave = () => desk.hover(null);
      canvas.onclick = (e) => { const at = this.chart.locate(e, live.world, live.staff); if (at) desk.click(at, at.contact); };
    }
  }
  /** An admiral is thinking: do not step the world. */
  get waiting(): boolean { return !!this.live?.thinking; }
  /** The side whose knowledge limits what may be shown, while the battle lasts. */
  get fog(): Team | null { return this.live && !this.live.world.result ? 'blue' : null; }

  /** Keep a finished battle, with a link of its own, when the development server is there to store it. */
  private async save(): Promise<void> {
    this.saved = true;
    const live = this.live!;
    live.recording.result = live.world.result!;
    try {
      const r = await fetch('/api/battles', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(live.recording) });
      if (r.ok) this.savedAs = `${location.origin}/?battle=${((await r.json()) as { id: string }).id}`;
    } catch (error) { console.error('Battle not saved:', error); }
  }
  private part(team: Team, what: string): HTMLElement { return this.root.querySelector(`[data-${what}=${team}]`)!; }

  before(): void {
    for (const d of this.driver.before()) {
      if (this.live && d.team === 'red') continue; // their notes are secret until the battle is over
      const orders = d.decision.orders.length ? d.replies.join('. ') : '';
      this.part(d.team, 'note').textContent = d.decision.note ?? orders;
      this.part(d.team, 'time').textContent = `${Math.floor(d.time / 60)} min`;
    }
  }
  /** How many times real speed to run at. */
  speed(): number {
    const w = this.driver.world;
    if (this.desk) return this.desk.speed;
    if (!this.auto) return this.pace;
    if (Math.abs(w.time - this.assessed) < 1) return this.pace;
    this.assessed = w.time;
    const flying = w.aircraft.filter((a) => a.status === 'alive' && a.deck < 0), enemies = (t: Team) => flying.filter((a) => a.team !== t);
    const [red, blue] = [enemies('blue'), enemies('red')];
    let fighting = (w.bombs.length + w.torpedoes.length) * 3 + w.aircraft.filter((a) => a.status === 'falling').length * 2;
    for (const a of blue) if (red.some((b) => Math.abs(a.position.x - b.position.x) < 1500 && Math.abs(a.position.z - b.position.z) < 1500)) fighting++;
    const raided = w.ships.some((s) => s.health > 0 && flying.some((a) => a.team !== s.team && a.bombs > 0 && Math.abs(a.position.x - s.position.x) < 6000 && Math.abs(a.position.z - s.position.z) < 6000));
    this.pace = raided || fighting > 6 ? 1 : fighting > 0 ? 3 : w.time < 60 ? 3 : 40;
    return this.pace;
  }
  draw(focus: number): void {
    this.chart.side = this.fog;
    this.chart.aim = this.desk?.aim ?? null;
    this.chart.draw(this.driver.world, this.driver.staff, focus);
    this.desk?.draw();
    if (this.live?.world.result && !this.saved) void this.save();
  }
  toggleChart(): void { this.root.classList.toggle('large'); }
  close(): void {
    this.root.hidden = true;
    this.root.classList.remove('large', 'commanding');
    this.desk?.close();
    const canvas = this.root.querySelector('canvas')!;
    canvas.onpointermove = canvas.onpointerleave = canvas.onclick = null;
  }
}
