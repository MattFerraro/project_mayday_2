import { describe, expect, it } from 'vitest';
import { PILOTS } from '../src/bots/pilots.ts';
import type { ControllerFactory } from '../src/sim/controller.ts';
import { steer } from '../src/bots/autopilot.ts';
import { normalize, v3 } from '../src/sim/math.ts';
import { battle } from '../src/sim/scenarios.ts';
import { type SimEvent, World } from '../src/sim/world.ts';

const bot = (name: string) => ({ name, create: PILOTS[name] });
const idle: ControllerFactory = () => ({ update: () => ({ throttle: 0.7 }) });
function play(world: World, seconds = Infinity): SimEvent[] {
  const events: SimEvent[] = [];
  while (!world.result && world.time < seconds) { world.step(); events.push(...world.events); }
  return events;
}

describe('battles', () => {
  it('replay identically from the same seed', () => {
    const run = (seed: number) => {
      const w = new World(battle(seed, { red: { pilot: bot('baseline'), fighters: 6, bombers: 3, ships: true }, blue: { pilot: bot('baseline'), fighters: 6, bombers: 3, ships: true } }));
      play(w, 100);
      return JSON.stringify([w.aircraft.map((a) => [a.position, a.health, a.rounds]), w.ships.map((s) => s.health)]);
    };
    expect(run(5)).toBe(run(5));
    expect(run(5)).not.toBe(run(6));
  }, 30000);
  it('are won by the baseline pilot against a drone, from either side', () => {
    for (const seed of [1, 2, 3]) {
      const a = new World(battle(seed, { red: { pilot: bot('drone'), fighters: 1 }, blue: { pilot: bot('baseline'), fighters: 1 } }));
      play(a);
      expect(a.result?.winner).toBe('blue');
      const b = new World(battle(seed, { red: { pilot: bot('baseline'), fighters: 1 }, blue: { pilot: bot('drone'), fighters: 1 } }));
      play(b);
      expect(b.result?.winner).toBe('red');
    }
  }, 30000);
  it('carry on when a controller throws or returns nonsense', () => {
    const broken: ControllerFactory = ({ id }) => ({ update: () => { if (id % 2) throw new Error('boom'); return { pitch: NaN, roll: Infinity, throttle: 'x' as never }; } });
    const error = console.error;
    console.error = () => {};
    const w = new World(battle(1, { red: { pilot: { name: 'broken', create: broken }, fighters: 2 }, blue: { pilot: { name: 'idle', create: idle }, fighters: 1 } }));
    play(w, 3);
    console.error = error;
    for (const a of w.aircraft) expect(Number.isFinite(a.position.x + a.position.y + a.position.z)).toBe(true);
  });
  it('hide aircraft behind and below the tail', () => {
    const at = (x: number, y: number, z: number, team: 'red' | 'blue') => ({ team, type: 'wildcat' as const, pilot: 'idle', create: idle, position: v3(x, y, z), heading: 0, speed: 110 });
    const w = new World({ seed: 1, entries: [at(0, 2000, 0, 'blue'), at(0, 1750, 500, 'red'), at(0, 2300, 500, 'red'), at(0, 2000, -800, 'red')] });
    expect(w.contactsFor(w.aircraft[0]).map((c) => c.id).sort()).toEqual([2, 3]);
  });
});

describe('ships', () => {
  it('shoot down careless intruders and leave friends alone', () => {
    // Fly back and forth low over the ship.
    const circle: ControllerFactory = () => ({ update: ({ self, ships }) => {
      const s = ships[0].position, dx = s.x - self.position.x, dz = s.z - self.position.z, far = Math.hypot(dx, dz) > 900;
      const d = far ? { x: dx, z: dz } : self.velocity, n = Math.hypot(d.x, d.z) || 1;
      return { ...steer(self, normalize({ x: d.x / n, y: Math.max(-0.2, Math.min(0.2, (800 - self.altitude) / 800)), z: d.z / n }), { maxG: 3 }), throttle: 0.7 };
    } });
    const run = (team: 'red' | 'blue') => {
      const w = new World({
        seed: 2, timeLimit: 400, ships: [{ team: 'blue', type: 'carrier', position: v3(), heading: 0 }],
        entries: Array.from({ length: 4 }, (_, i) => ({ team, type: 'wildcat' as const, pilot: 'x', create: circle, position: v3(i * 200 - 300, 1000, 1500), heading: 0, speed: 100 })),
      });
      const events = play(w, 300);
      return { lost: w.aircraft.filter((a) => a.status !== 'alive').length, hits: events.filter((e) => e.kind === 'hit').length };
    };
    expect(run('red').lost).toBeGreaterThan(0);
    expect(run('blue').hits).toBe(0);
  }, 30000);
  it('are hit by bombs from the baseline dive bomber', () => {
    const w = new World({
      seed: 3, timeLimit: 400, ships: [{ team: 'red', type: 'carrier', position: v3(0, 0, -6000), heading: 1 }],
      entries: Array.from({ length: 8 }, (_, i) => ({ team: 'blue' as const, type: 'dauntless' as const, pilot: 'b', create: PILOTS.baseline, position: v3(i * 90 - 300, 2600, 1000), heading: 0, speed: 100 })),
    });
    const drops = play(w).filter((e) => e.kind === 'impact');
    expect(drops.length).toBeGreaterThan(2);
    expect(w.ships[0].health).toBeLessThan(1);
  }, 30000);
});
