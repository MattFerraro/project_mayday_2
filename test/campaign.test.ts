import { describe, expect, it } from 'vitest';
import { Campaign, DEFAULT_SETUP, SEPARATION, Replay, campaignWorld } from '../src/command/campaign.ts';
import { LiveCampaign } from '../src/command/live.ts';
import { type Report, checkDecision } from '../src/command/orders.ts';
import { ScriptedAdmiral } from '../src/command/scripted.ts';
import type { SimEvent } from '../src/sim/world.ts';

const setup = { ...DEFAULT_SETUP, carriers: 1, fighters: 8, bombers: 8, torpedoes: 4, seed: 11, minutes: 14 };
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
      expect(d).toBeGreaterThan(SEPARATION.least - 5000);
      expect(d).toBeLessThan(SEPARATION.most + 5000);
      seen.add(`${Math.round(a.x)},${Math.round(world.wind.x * 10)}`);
    }
    expect(seen.size).toBe(30);
  });
  it('form a strike up before it leaves, rather than trickling out', async () => {
    const order = { decide: () => ({ orders: [{ do: 'strike' as const, target: { bearing: 0, distance_km: 60 }, bombers: 8, torpedo_planes: 0, fighters: 4, wait_minutes: 12 }], wake_minutes: 20 }), name: 'one strike' };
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
  it('arm a strike before it launches, and leave aircraft unarmed otherwise', async () => {
    const idle = { name: 'idle', decide: () => ({ orders: [], wake_minutes: 20 }) };
    const order = { name: 'torpedoes', decide: () => ({ orders: [{ do: 'strike' as const, target: { bearing: 0, distance_km: 60 }, bombers: 0, torpedo_planes: 4, fighters: 0 }], wake_minutes: 20 }) };
    const c = new Campaign({ ...setup, minutes: 13 }, { red: () => idle, blue: () => order });
    let first = 0;
    while (!c.world.result) { await c.step(); if (!first && c.world.events.some((e) => e.kind === 'takeoff')) first = c.world.time; }
    expect(first).toBeGreaterThan(600);
    const planes = (team: string) => c.world.aircraft.filter((a) => a.team === team && a.type === 'devastator');
    expect(planes('blue').every((a) => a.bombs === 1)).toBe(true);
    expect(planes('red').every((a) => a.bombs === 0)).toBe(true);
  }, 60000);
  it('fought by hand against a slow-thinking admiral replay exactly too', async () => {
    const slow = (b: { bearing: number }) => { const a = new ScriptedAdmiral(b.bearing); return { name: 'slow', decide: async (r: Report) => { await new Promise((done) => setTimeout(done, 2)); return a.decide(r); } }; };
    const live = new LiveCampaign({ ...setup, minutes: 8 }, { red: slow });
    let stopped = 0;
    while (!live.world.result) {
      live.before();
      if (live.thinking) { stopped++; await new Promise((done) => setTimeout(done, 1)); continue; }
      live.world.step();
      if (live.world.tick === 700) live.order('blue', { do: 'patrol', fighters: 3 });
      if (live.world.tick === 9001) live.order('blue', { do: 'search', aircraft: 3, bearing: 40, arc: 60, distance_km: 50 });
    }
    expect(stopped).toBeGreaterThan(0);
    expect(live.recording.decisions.filter((d) => d.team === 'blue')).toHaveLength(2);
    const r = new Replay(JSON.parse(JSON.stringify(live.recording)));
    while (!r.world.result) { r.before(); r.world.step(); }
    expect(fingerprint(r.world)).toBe(fingerprint(live.world));
  }, 60000);
  it('ignore orders that make no sense', () => {
    const { decision, problems } = checkDecision({ orders: [{ do: 'patrol', fighters: 4 }, { do: 'strike' }, 'attack!', { do: 'steer', heading: 'north' }], wake_minutes: 'soon' });
    expect(decision.orders).toEqual([{ do: 'patrol', fighters: 4 }]);
    expect(problems).toHaveLength(3);
    expect(decision.wake_minutes).toBe(5);
  });
});
