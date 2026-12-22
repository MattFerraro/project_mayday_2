import { describe, expect, it } from 'vitest';
import { Campaign, DEFAULT_SETUP, Replay, campaignWorld } from '../src/command/campaign.ts';
import { checkDecision } from '../src/command/orders.ts';
import { ScriptedAdmiral } from '../src/command/scripted.ts';
import type { SimEvent } from '../src/sim/world.ts';

const setup = { ...DEFAULT_SETUP, carriers: 1, fighters: 8, bombers: 8, seed: 11, minutes: 14 };
const fingerprint = (w: Campaign['world']) => JSON.stringify([w.aircraft.map((a) => [a.position, a.status, a.tank]), w.ships.map((s) => [s.position, s.health])]);

describe('campaigns', () => {
  it('launch, search and replay exactly from the recorded decisions', async () => {
    const c = new Campaign(setup, { red: (b) => new ScriptedAdmiral(b.bearing), blue: (b) => new ScriptedAdmiral(b.bearing) });
    while (!c.world.result) await c.step();
    expect(c.world.aircraft.filter((a) => a.status === 'alive' && a.deck < 0).length).toBeGreaterThan(8);
    const r = new Replay(JSON.parse(JSON.stringify(c.recording)));
    while (!r.world.result) { r.before(); r.world.step(); }
    expect(fingerprint(r.world)).toBe(fingerprint(c.world));
  }, 60000);
  it('differ from seed to seed, and keep the fleets apart', () => {
    const seen = new Set<string>();
    for (let seed = 1; seed <= 30; seed++) {
      const { world } = campaignWorld({ ...setup, seed }), [a, b] = ['blue', 'red'].map((t) => world.ships.find((s) => s.team === t && s.type === 'carrier')!.position);
      const d = Math.hypot(a.x - b.x, a.z - b.z);
      expect(d).toBeGreaterThan(60000);
      expect(d).toBeLessThan(110000);
      seen.add(`${Math.round(a.x)},${Math.round(world.wind.x * 10)}`);
    }
    expect(seen.size).toBe(30);
  });
  it('form a strike up before it leaves, rather than trickling out', async () => {
    const order = { decide: () => ({ orders: [{ do: 'strike' as const, target: { bearing: 0, distance_km: 60 }, bombers: 8, fighters: 4, wait_minutes: 12 }], wake_minutes: 20 }), name: 'one strike' };
    const c = new Campaign(setup, { red: () => ({ name: 'idle', decide: () => ({ orders: [], wake_minutes: 20 }) }), blue: () => order });
    const events: SimEvent[] = [];
    let together = 0;
    while (!c.world.result && !together) {
      await c.step();
      events.push(...c.world.events);
      const left = c.world.events.find((e) => e.kind === 'radio' && e.from === -1 && 'depart' in (e.body as object));
      if (left) together = events.filter((e) => e.kind === 'takeoff').length;
    }
    expect(together).toBeGreaterThanOrEqual(11);
  }, 60000);
  it('ignore orders that make no sense', () => {
    const { decision, problems } = checkDecision({ orders: [{ do: 'patrol', fighters: 4 }, { do: 'strike' }, 'attack!', { do: 'steer', heading: 'north' }], wake_minutes: 'soon' });
    expect(decision.orders).toEqual([{ do: 'patrol', fighters: 4 }]);
    expect(problems).toHaveLength(3);
    expect(decision.wake_minutes).toBe(5);
  });
});
