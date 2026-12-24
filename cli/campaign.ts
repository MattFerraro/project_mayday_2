// Fleet battles between admirals: node cli/campaign.ts --seed 1 [--blue scripted --red opus] [--save replays/one.json]
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { parseArgs } from 'node:util';
import { type Briefing, Campaign, DEFAULT_SETUP } from '../src/command/campaign.ts';
import type { Admiral } from '../src/command/orders.ts';
import { ClaudeAdmiral } from './claudeAdmiral.ts';
import { ScriptedAdmiral } from '../src/command/scripted.ts';

const { values: o } = parseArgs({ options: {
  seed: { type: 'string', default: '1' }, blue: { type: 'string', default: 'scripted' }, red: { type: 'string', default: 'scripted' },
  carriers: { type: 'string', default: String(DEFAULT_SETUP.carriers) }, minutes: { type: 'string', default: String(DEFAULT_SETUP.minutes) },
  save: { type: 'string' }, calls: { type: 'string', default: '100' }, radio: { type: 'boolean', default: false }, quiet: { type: 'boolean', short: 'q', default: false },
} });
const MODELS: Record<string, string> = { opus: 'claude-opus-5-6', sonnet: 'claude-sonnet-5-6' };
const setup = { ...DEFAULT_SETUP, seed: Number(o.seed), carriers: Number(o.carriers), minutes: Number(o.minutes) };
const models: ClaudeAdmiral[] = [];
const make = (name: string) => (b: Briefing): Admiral => {
  if (name === 'scripted') return new ScriptedAdmiral(b.bearing);
  if (MODELS[name]) { const a = new ClaudeAdmiral(MODELS[name], b, setup, Number(o.calls)); models.push(a); return a; }
  throw new Error(`Unknown admiral "${name}"`);
};
const c = new Campaign(setup, { blue: make(o.blue), red: make(o.red) });
const stamp = (t: number) => `${String(Math.floor(t / 60)).padStart(3)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
const say = (t: number, text: string) => { if (!o.quiet) console.log(stamp(t), text); };
const started = performance.now(), causes: Record<string, number> = {}, count = { drops: 0, hits: 0, traps: 0, takeoffs: 0, guns: 0 };
let summary = 0;
const w = c.world;
for (const team of ['blue', 'red'] as const) c.staff[team].onNews = (text, urgent) => say(w.time, `  ${urgent ? '!' : '-'} ${team} staff: ${text}`);
console.log('fleets', Math.round(Math.hypot(w.ships[0].position.x * 2, w.ships[0].position.z * 2) / 1000), 'km apart');
while (!w.result) {
  await c.step((d) => { say(d.time, `${d.team.toUpperCase()} admiral${d.decision.note ? ` (${d.decision.note})` : ''}`); for (const r of [...d.replies, ...d.problems]) say(d.time, `     ${r}`); });
  for (const e of w.events) {
    if (e.kind === 'destroyed') { const k = `${w.aircraft[e.target].team} ${e.by >= 10000 ? 'shot down by ships' : e.cause}`; causes[k] = (causes[k] ?? 0) + 1; }
    else if (e.kind === 'drop') count.drops++;
    else if (e.kind === 'impact') { if (e.target !== null) { count.hits++; const s = w.ships[e.target - 10000]; say(e.time, `  * ${e.torpedo ? 'torpedo' : 'bomb'} hits ${s.team} ${s.type}: hull ${Math.round(s.health * 100)}%`); } }
    else if (e.kind === 'sunk') say(e.time, `  * ${w.ships[e.target - 10000].team} ${w.ships[e.target - 10000].type} SUNK`);
    else if (e.kind === 'trap') count.traps++;
    else if (e.kind === 'takeoff') count.takeoffs++;
    else if (e.kind === 'gun') count.guns++;
    else if (e.kind === 'radio' && e.from >= 0 && !('off' in (e.body as object)) && o.radio) say(e.time, `  ~ ${e.team} aircraft ${e.from}: ${JSON.stringify(e.body).slice(0, 110)}`);
  }
  if (w.time > summary) {
    summary += 600;
    const n = (t: string, f: (a: (typeof w.aircraft)[number]) => boolean) => w.aircraft.filter((a) => a.team === t && f(a)).length;
    say(w.time, ['blue', 'red'].map((t) => `${t}: ${n(t, (a) => a.status === 'alive' && a.deck < 0)} flying, ${n(t, (a) => a.status === 'alive' && a.deck >= 0)} on deck, ${n(t, (a) => a.status === 'hangar')} below, ${n(t, (a) => a.status === 'gone')} lost`).join('  |  '));
  }
}
const seconds = (performance.now() - started) / 1000;
console.log(JSON.stringify({ seed: c.recording.setup.seed, ...w.result, ...count, causes, tookSeconds: Math.round(seconds), speed: Math.round(w.time / seconds) }));
for (const m of models) console.log(m.name, JSON.stringify({ ...m.usage, seconds: Math.round(m.usage.seconds), listPriceUsd: Math.round(m.usage.listPriceUsd * 100) / 100 }));
if (o.save) { mkdirSync(dirname(o.save), { recursive: true }); writeFileSync(o.save, JSON.stringify(c.recording)); }
