import { describe, expect, it } from 'vitest';
import type { Command, ControllerFactory, Headquarters, HeadquartersView, Observation } from '../src/sim/controller.ts';
import { HQ } from '../src/sim/controller.ts';
import { steer } from '../src/bots/autopilot.ts';
import { drone } from '../src/bots/baseline.ts';
import { v3 } from '../src/sim/math.ts';
import { type Entry, World } from '../src/sim/world.ts';

const cruise = (altitude: number, extra: (o: Observation) => Command = () => ({})): ControllerFactory => () => ({
  update: (o) => ({ ...steer(o.self, v3(0, Math.max(-0.3, Math.min(0.3, (altitude - o.self.altitude) / 800)), -0.95)), throttle: 0.6, ...extra(o) }),
});
const at = (team: 'red' | 'blue', x: number, y: number, z: number, create: ControllerFactory): Entry => ({ team, type: 'wildcat', pilot: 't', create, position: v3(x, y, z), heading: 0, speed: 100 });
const carrier = (team: 'red' | 'blue', z: number) => ({ team, type: 'carrier' as const, position: v3(0, 0, z), heading: 1.5 });

describe('fog of war', () => {
  it('shows enemy ships only within sight, and further from height', () => {
    const seen: Record<number, boolean> = {};
    const look = (id: number, altitude: number) => cruise(altitude, (o) => { if (o.time < 0.1) seen[id] = o.ships.some((s) => s.team === 'red'); return {}; });
    new World({ seed: 1, practice: true, arenaRadius: 1e6, ships: [carrier('red', -15000)], entries: [at('blue', 0, 200, 0, look(0, 200)), at('blue', 0, 3000, 0, look(1, 3000)), at('blue', 0, 3000, 12000, look(2, 3000))] }).step();
    expect(seen).toEqual({ 0: false, 1: true, 2: false });
  });
  it('gives headquarters radar on high flyers but not low ones', () => {
    const views: HeadquartersView[] = [];
    const hq: Headquarters = { update: (v) => { views.push(v); return {}; } };
    new World({ seed: 1, practice: true, arenaRadius: 1e6, headquarters: { red: hq }, ships: [carrier('red', 0)], entries: [at('blue', 0, 2000, 20000, cruise(2000)), at('blue', 500, 100, 20000, cruise(100)), at('blue', 0, 2000, 40000, cruise(2000))] }).step();
    expect(views[0].radar).toHaveLength(1);
  });
});

describe('radio', () => {
  it('carries messages both ways, late, and only to the same team', () => {
    const heard: string[] = [], atHq: unknown[] = [];
    const listen = (name: string, say?: string) => cruise(1500, (o) => { for (const m of o.radio) heard.push(`${name}:${JSON.stringify(m.body)}@${m.from}`); return say && o.time < 0.05 ? { radio: { to: HQ, body: say } } : {}; });
    const hq: Headquarters = { update: (v) => { atHq.push(...v.radio.map((m) => m.body)); return v.time === 0 ? { radio: [{ to: 1, body: { go: true } }, { to: 0, body: 'x'.repeat(2000) }] } : {}; } };
    const w = new World({ seed: 1, practice: true, headquarters: { blue: hq }, ships: [carrier('blue', 0)], entries: [at('blue', 0, 1500, 0, listen('a', 'hello')), at('blue', 300, 1500, 0, listen('b')), at('red', 9000, 1500, 0, listen('c'))] });
    while (w.time < 1) w.step();
    expect(heard).toEqual([]);
    while (w.time < 5) w.step();
    expect(heard).toEqual(['b:{"go":true}@-1']);
    expect(atHq).toEqual(['hello']);
  });
});

describe('ships under attack', () => {
  it('run aircraft out of fuel eventually', () => {
    const w = new World({ seed: 1, practice: true, arenaRadius: 1e9, timeLimit: 1e6, entries: [at('blue', 0, 1000, 0, cruise(1000, () => ({ throttle: 1 })))] });
    w.aircraft[0].tank = 0.01;
    while (w.time < 500 && w.aircraft[0].status === 'alive') w.step();
    expect(w.aircraft[0].tank).toBe(0);
    expect(w.aircraft[0].status).not.toBe('alive');
  });
  it('lose guns and a usable deck to bombs, and burn worse with armed aircraft aboard', () => {
    const hit = (parked: number) => {
      const drop: ControllerFactory = () => ({ update: () => ({ drop: true, throttle: 0.5 }) });
      const w = new World({
        seed: 4, practice: true, ships: [{ ...carrier('red', 0), heading: 0 }],
        entries: [
          { ...at('blue', 0, 400, 330, drop), type: 'dauntless', speed: 50 },
          ...Array.from({ length: parked }, (): Entry => ({ ...at('red', 0, 0, 0, drone), type: 'dauntless', deck: { ship: 0, x: 0, z: 0, below: true } })),
        ],
      });
      for (const m of w.ships[0].mounts) m.ready = 1e9;
      const guns = w.ships[0].mounts.length;
      while (w.time < 15) w.step();
      return { health: w.ships[0].health, holes: w.ships[0].holes.length, lost: guns - w.ships[0].mounts.filter((m) => m.health > 0).length };
    };
    const empty = hit(0), full = hit(16);
    expect(empty.holes).toBe(1);
    expect(empty.lost).toBeGreaterThan(0);
    expect(empty.health).toBeLessThan(1);
    expect(full.health).toBeLessThan(empty.health - 0.1);
  });
});
