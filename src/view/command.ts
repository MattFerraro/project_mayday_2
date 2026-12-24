import type { LiveCampaign } from '../command/live.ts';
import type { Count, Order, Report } from '../command/orders.ts';
import type { Team } from '../sim/controller.ts';
import { SEPARATION } from '../command/campaign.ts';

type Tool = 'search' | 'strike' | 'arm' | 'patrol' | 'steer';
/** What the chart should sketch under the pointer while an order is being aimed. */
export interface Aim { kind: Tool; bearing: number; distance: number; arc: number }

const HELP: Record<Tool, string> = {
  search: 'Click the chart: scouts will search that way, out to that distance.',
  strike: 'Click an enemy contact, or any spot, to send the strike there.',
  arm: 'Keep this many bombers and torpedo planes armed. Armed planes can go at once, but make any hit on their ship much worse.',
  patrol: 'Fighters circle over your fleet and are sent at radar contacts.',
  steer: 'Click the chart to set your fleet\'s heading.',
};

/** The admiral's desk: ship and aircraft states, orders, running operations and the news. */
export class CommandDesk {
  tool: Tool = 'search';
  aim: Aim | null = null;
  private readonly root: HTMLElement;
  private readonly live: LiveCampaign;
  private readonly team: Team;
  private shown = '';
  /** Clock speed chosen on the desk; 0 is stopped. */
  speed = 30;

  constructor(root: HTMLElement, live: LiveCampaign, team: Team) {
    this.root = root;
    this.live = live;
    this.team = team;
    root.hidden = false;
    this.find('log').replaceChildren();
    this.say(`Intelligence puts the enemy roughly on bearing ${live.briefing[team].bearing}, ${SEPARATION.least / 1000} to ${SEPARATION.most / 1000} km away. You have ${live.briefing[team].fleet}, and so do they.`, true);
    live.staff[team].onNews = (text, urgent) => { this.say(text, urgent); if (urgent) this.setSpeed(1); };
    root.querySelectorAll<HTMLButtonElement>('[data-speed]').forEach((b) => { b.onclick = () => this.setSpeed(Number(b.dataset.speed)); });
    this.setSpeed(8);
    root.querySelectorAll<HTMLButtonElement>('[data-tool]').forEach((b) => { b.onclick = () => this.choose(b.dataset.tool as Tool); });
    (this.find('send') as HTMLButtonElement).onclick = () => this.send(this.tool === 'arm' ? { do: 'arm', bombers: this.number('bombers'), torpedo_planes: this.number('torpedoes') } : { do: 'patrol', fighters: this.number('fighters') });
    this.choose('search');
  }
  close(): void { this.root.hidden = true; this.live.staff[this.team].onNews = null; }

  private find(name: string): HTMLElement { return this.root.querySelector(`[data-part=${name}]`)!; }
  private number(name: string): number { return Number((this.root.querySelector(`input[name=${name}]`) as HTMLInputElement).value) || 0; }

  /** News that matters drops the clock back to normal speed. */
  setSpeed(speed: number): void {
    this.speed = speed;
    this.root.querySelectorAll<HTMLButtonElement>('[data-speed]').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.speed) === speed)));
  }

  private choose(tool: Tool): void {
    this.tool = tool;
    this.aim = null;
    this.root.querySelectorAll<HTMLButtonElement>('[data-tool]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tool === tool)));
    this.root.querySelectorAll<HTMLElement>('[data-for]').forEach((e) => { e.hidden = !e.dataset.for!.split(' ').includes(tool); });
    this.find('help').textContent = HELP[tool];
    this.find('send').textContent = tool === 'arm' ? 'Arm these' : 'Launch patrol';
  }

  /** Pointer over the chart: `at` is relative to the flagship, compass bearing and kilometres. */
  hover(at: { bearing: number; distance: number } | null): void {
    this.aim = at && this.tool !== 'patrol' && this.tool !== 'arm' ? { kind: this.tool, ...at, arc: this.number('arc') } : null;
  }
  click(at: { bearing: number; distance: number }, contact: string | null): void {
    const bearing = Math.round(at.bearing), distance_km = Math.round(at.distance);
    if (this.tool === 'search') this.send({ do: 'search', aircraft: this.number('scouts'), type: 'bomber', bearing, arc: this.number('arc'), distance_km });
    else if (this.tool === 'strike') this.send({ do: 'strike', target: contact ?? { bearing, distance_km }, bombers: this.number('bombers'), torpedo_planes: this.number('torpedoes'), fighters: this.number('fighters'), escort: (this.root.querySelector('select[name=escort]') as HTMLSelectElement).value as 'bombers', wait_minutes: this.number('wait') });
    else if (this.tool === 'steer') this.send({ do: 'steer', heading: bearing });
  }
  private send(order: Order): void {
    if (!this.live.ready || this.live.thinking || this.live.world.result) return;
    this.say(this.live.order(this.team, order), false);
  }

  private say(text: string, urgent: boolean): void {
    const li = document.createElement('li'), time = document.createElement('time');
    time.textContent = `${Math.floor(this.live.world.time / 60)} min`;
    li.append(time, text.replace(/^\d+ min: /, ''));
    if (urgent) li.className = 'urgent';
    const log = this.find('log');
    log.prepend(li);
    while (log.children.length > 60) log.lastChild!.remove();
  }

  draw(): void {
    const thinking = this.live.thinking;
    this.find('thinking').textContent = thinking ? 'The enemy admiral is thinking. The clock is stopped.' : this.live.trouble ? `The enemy admiral could not be reached and has given no orders: ${this.live.trouble.slice(0, 160)}` : '';
    if (!this.live.ready) return;
    const key = `${Math.floor(this.live.world.time)}${this.live.recording.decisions.length}`;
    if (key === this.shown) return;
    this.shown = key;
    if (!this.live.world.ships.some((s) => s.team === this.team && s.health > 0)) return;
    const r = this.live.staff[this.team].report();
    this.states(r);
    this.operations(r);
  }

  private states(r: Report): void {
    const list = (...counts: Count[]) => { const n = (k: keyof Count) => counts.reduce((s, c) => s + c[k], 0); return `${n('fighters')} F, ${n('bombers')} B, ${n('torpedo_planes')} T`; };
    const rows = r.carriers.map((c) => {
      const tr = document.createElement('tr'), cell = (t: string, warn = false) => { const td = document.createElement('td'); td.textContent = t; if (warn) td.className = 'warn'; tr.append(td); };
      cell(c.name);
      cell(`${c.hull}%`, c.hull < 60);
      cell(c.craters ? 'cratered' : c.burning ? 'on fire' : 'clear', c.craters > 0 || c.burning);
      cell(list(c.on_deck, c.ready_below));
      cell(list(c.unarmed_below), false);
      cell(list(c.arming_below, c.refitting_below));
      return tr;
    });
    this.find('carriers').replaceChildren(...rows);
    this.find('wind').textContent = `Wind from ${r.wind.from}, ${r.wind.knots} knots. Steering ${r.flagship.heading}. Lost: ${r.losses.fighters} fighters, ${r.losses.bombers} bombers, ${r.losses.torpedo_planes} torpedo planes. Sky over the fleet: ${r.sky.over_fleet}.`;
  }
  private operations(r: Report): void {
    this.find('operations').replaceChildren(...r.operations.map((o) => {
      const li = document.createElement('li'), text = document.createElement('span');
      text.textContent = `${o.kind[0].toUpperCase()}${o.kind.slice(1)} ${o.op}: ${o.aircraft} aircraft, ${o.state}${o.lost ? `, ${o.lost} lost` : ''}${o.fuel_minutes ? `, fuel ${o.fuel_minutes} min` : ''}`;
      li.append(text);
      if (o.state !== 'returning') {
        const recall = document.createElement('button');
        recall.type = 'button';
        recall.textContent = 'Recall';
        recall.onclick = () => this.send({ do: 'recall', op: o.op });
        li.append(recall);
      }
      return li;
    }));
  }
}
