// Headless matches: node cli/match.ts --red baseline --blue baseline --fighters 1 --games 20
import { parseArgs } from 'node:util';
import { PILOTS } from '../src/bots/pilots.ts';
import { baselineCaptain } from '../src/bots/carrier.ts';
import { battle } from '../src/sim/scenarios.ts';
import { type AircraftType, SPECS } from '../src/sim/specs.ts';
import { World } from '../src/sim/world.ts';

const { values: o } = parseArgs({
  options: {
    red: { type: 'string', default: 'baseline' }, blue: { type: 'string', default: 'baseline' },
    'red-type': { type: 'string', default: 'wildcat' }, 'blue-type': { type: 'string', default: 'wildcat' },
    fighters: { type: 'string', default: '1' }, bombers: { type: 'string', default: '0' },
    ships: { type: 'boolean', default: false }, games: { type: 'string', default: '1' }, seed: { type: 'string', default: '1' },
    verbose: { type: 'boolean', short: 'v', default: false },
  },
});
const side = (name: string, type: string) => {
  if (!PILOTS[name]) throw new Error(`Unknown pilot "${name}". Available: ${Object.keys(PILOTS).join(', ')}`);
  if (!(type in SPECS)) throw new Error(`Unknown aircraft "${type}". Available: ${Object.keys(SPECS).join(', ')}`);
  return { pilot: { name, create: PILOTS[name] }, fighters: Number(o.fighters), bombers: Number(o.bombers), type: type as AircraftType, ships: o.ships };
};
const wins: Record<string, number> = { red: 0, blue: 0, draw: 0 };
const causes: Record<string, number> = {};
let simulated = 0;
const started = performance.now();
for (let g = 0; g < Number(o.games); g++) {
  const world = new World(battle(Number(o.seed) + g, { red: side(o.red, o['red-type']), blue: side(o.blue, o['blue-type']) }, undefined, { red: baselineCaptain(), blue: baselineCaptain() }));
  while (!world.result) {
    world.step();
    for (const e of world.events) {
      if (e.kind === 'destroyed') causes[e.cause] = (causes[e.cause] ?? 0) + 1;
      if (o.verbose && (e.kind === 'destroyed' || e.kind === 'sunk' || e.kind === 'impact')) console.log(e.time.toFixed(1), JSON.stringify(e));
    }
  }
  wins[world.result.winner]++;
  simulated += world.time;
  const left = (t: string) => world.aircraft.filter((a) => a.team === t && a.status === 'alive').length;
  const ships = world.ships.length ? `  carriers red ${pct(world, 'red')} blue ${pct(world, 'blue')}` : '';
  console.log(`seed ${world.seed}: ${world.result.winner} (${world.result.reason}, ${world.time.toFixed(0)}s)  left: red ${left('red')} blue ${left('blue')}${ships}`);
}
function pct(w: World, t: string) { return `${Math.round(100 * w.ships.find((s) => s.team === t && s.type === 'carrier')!.health)}%`; }
const wall = (performance.now() - started) / 1000;
console.log({ wins, causes, realTimeFactor: Math.round(simulated / wall) });
