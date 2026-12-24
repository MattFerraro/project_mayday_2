import { describe, expect, it } from 'vitest';
import { flyPath } from '../src/bots/carrier.ts';
import { PILOTS } from '../src/bots/pilots.ts';
import type { ControllerFactory, Observation } from '../src/sim/controller.ts';
import { v3 } from '../src/sim/math.ts';
import { RECOGNISED, SHIP_ID, appearance } from '../src/sim/ships.ts';
import { CLOUD, Weather } from '../src/sim/weather.ts';
import { type SimEvent, World } from '../src/sim/world.ts';

const watcher = (seen: (o: Observation) => void): ControllerFactory => () => ({ update: (o) => { seen(o); return flyPath(o.self, o.wind, v3(0, 0, -90), Math.max(-5, Math.min(5, (2000 - o.self.altitude) * 0.1)), 90); } });

describe('recognising ships', () => {
  it('goes from no idea, through opinions that may be wrong, to certainty', () => {
    let wrong = 0, unknown = 0;
    for (let observer = 0; observer < 500; observer++) {
      expect(appearance('oiler', SHIP_ID, observer, RECOGNISED - 1)).toBe('oiler');
      expect(appearance('oiler', SHIP_ID, observer, 20000)).toBe('unknown');
      const looks = appearance('oiler', SHIP_ID, observer, 10900);
      if (looks === 'carrier') wrong++;
      if (appearance('oiler', SHIP_ID, observer, 15000) === 'unknown') unknown++;
    }
    expect(wrong / 500).toBeGreaterThan(0.2);
    expect(wrong / 500).toBeLessThan(0.4);
    expect(unknown).toBeGreaterThan(150);
  });
  it('tells a pilot nothing about how badly an enemy ship is hurt', () => {
    let last: Observation | null = null;
    const w = new World({ seed: 1, ships: [{ team: 'red', type: 'carrier', position: v3(0, 0, -7000), heading: 0 }], entries: [{ team: 'blue', type: 'wildcat', pilot: 'x', create: watcher((o) => { last = o; }), position: v3(0, 2000, 0), heading: 0, speed: 90 }] });
    w.ships[0].health = 0.3;
    for (let i = 0; i < 10; i++) w.step();
    const s = last!.ships[0];
    expect([s.type, s.health, s.burning, s.guns.working === s.guns.total]).toEqual(['carrier', 1, false, true]);
  });
});

describe('cloud', () => {
  const weather = new Weather(5, v3(6, 0, 0));
  const bank = weather.banks.find((b) => weather.cover(b.x, b.z, 0) > 0.95)!;
  it('hides what lies beyond it, but not what lies on the same side', () => {
    const over = v3(bank.x, 3000, bank.z), under = v3(bank.x + 500, 0, bank.z), low = v3(bank.x, CLOUD.base - 100, bank.z);
    expect(weather.clearness(over, under, 0)).toBe(0);
    expect(weather.clearness(low, under, 0)).toBe(1);
    expect(weather.clearness(over, v3(bank.x + 5000, 2000, bank.z), 0)).toBe(1);
  });
  it('drifts with the wind', () => {
    expect(weather.cover(bank.x + 6 * 3000, bank.z, 3000)).toBeCloseTo(weather.cover(bank.x, bank.z, 0), 5);
  });
  it('keeps a ship out of sight of an aircraft above it', () => {
    const sees = (y: number) => {
      let count = 0;
      const w = new World({ seed: 1, weather, ships: [{ team: 'red', type: 'carrier', position: v3(bank.x, 0, bank.z - 3000), heading: 0 }], arenaRadius: 1e6, entries: [{ team: 'blue', type: 'wildcat', pilot: 'x', create: watcher((o) => { count = o.ships.length; }), position: v3(bank.x, y, bank.z), heading: 0, speed: 90 }] });
      for (let i = 0; i < 10; i++) w.step();
      return count;
    };
    expect(sees(3000)).toBe(0);
    expect(sees(400)).toBe(1);
  });
});

it('navigation errors grow far from home, and vanish near it', () => {
  const w = new World({ seed: 1, arenaRadius: 1e6, ships: [{ team: 'blue', type: 'carrier', position: v3(), heading: 0 }], entries: [{ team: 'blue', type: 'wildcat', pilot: 'x', create: watcher(() => {}), position: v3(0, 2000, -1000), heading: 0, speed: 90 }] });
  const a = w.aircraft[0], off = () => Math.hypot(w.believed(a).x - a.position.x, w.believed(a).z - a.position.z);
  a.sortie = 1;
  a.drift = { x: 0.05, z: 0 };
  expect(off()).toBe(0);
  a.position = v3(0, 2000, -130000);
  expect(off()).toBeCloseTo(5000, 0);
});

it('torpedo planes hit a ship that holds her course', () => {
  let hits = 0, runs = 0;
  for (const seed of [1, 2]) {
    const w = new World({
      seed, timeLimit: 420, ships: [{ team: 'red', type: 'oiler', position: v3(0, 0, -9000), heading: 1.2 }],
      entries: Array.from({ length: 6 }, (_, i) => ({ team: 'blue' as const, type: 'devastator' as const, pilot: 'b', create: PILOTS.baseline, position: v3(i * 120 - 300, 400, 1000), heading: 0, speed: 74 })),
    });
    const events: SimEvent[] = [];
    while (!w.result) { w.step(); events.push(...w.events); }
    runs += events.filter((e) => e.kind === 'drop').length;
    hits += events.filter((e) => e.kind === 'impact' && e.torpedo).length;
  }
  expect(runs).toBeGreaterThan(5);
  expect(hits).toBeGreaterThan(1);
}, 60000);
