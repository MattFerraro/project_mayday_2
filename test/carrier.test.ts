import { describe, expect, it } from 'vitest';
import { drone } from '../src/bots/baseline.ts';
import { baselineCaptain, fromCarrier } from '../src/bots/carrier.ts';
import type { Command, ControllerFactory, Observation } from '../src/sim/controller.ts';
import { type Vec3, v3 } from '../src/sim/math.ts';
import type { AircraftType } from '../src/sim/specs.ts';
import { type SimEvent, World } from '../src/sim/world.ts';

interface Setup { type?: AircraftType; spots: [x: number, z: number][]; pilot: ControllerFactory; wind?: Vec3; heading?: number; captain?: boolean; seconds: number }
function onDeck({ type = 'wildcat', spots, pilot, wind = v3(0, 0, 7), heading = 0, captain = true, seconds }: Setup) {
  const world = new World({
    seed: 1, wind, timeLimit: 1e6, ships: [
      { team: 'blue', type: 'carrier', position: v3(), heading }, { team: 'red', type: 'carrier', position: v3(0, 0, 14000), heading },
    ],
    captains: captain ? { blue: baselineCaptain() } : {},
    entries: spots.map(([x, z]) => ({ team: 'blue' as const, type, pilot: 'test', create: pilot, position: v3(), heading: 0, speed: 0, deck: { ship: 0, x, z } })),
  });
  const events: SimEvent[] = [];
  while (world.time < seconds) { world.step(); events.push(...world.events); }
  const count = (kind: SimEvent['kind']) => events.filter((e) => e.kind === kind).length;
  return { world, events, count };
}
const doing = (update: (o: Observation) => Command): ControllerFactory => () => ({ update });
const sitting = doing(() => ({ brakes: true, throttle: 0 }));
/** Fly for a while, then come home, for ever. */
const circuits = (seconds: number): ControllerFactory => (info) => {
  const pilot = fromCarrier(drone)(info) as unknown as { phase: string; wantsHome: () => boolean; update: (o: Observation) => Command };
  let since = 0;
  pilot.wantsHome = () => { since++; if (since < seconds * 30) return false; since = 0; return true; };
  return pilot;
};

describe('flight deck physics', () => {
  it('holds parked aircraft still on a moving, swaying ship', () => {
    const { world, count } = onDeck({ spots: [[-9, 40], [3.5, 45]], pilot: sitting, seconds: 60 });
    expect(world.aircraft.every((a) => a.status === 'alive' && a.deck === 0)).toBe(true);
    expect(count('takeoff')).toBe(0);
  });
  it('drops an aircraft in the sea if it leaves the bow without flying speed', () => {
    const { world, count } = onDeck({ spots: [[-2, -70]], wind: v3(), pilot: doing(() => ({ throttle: 0.5, brakes: false, pitch: 0 })), seconds: 60 });
    expect(count('splash')).toBe(1);
    expect(world.aircraft[0].status).toBe('gone');
  });
  it('wrecks both aircraft when they touch', () => {
    const { events } = onDeck({ spots: [[-2, 90], [-2, 40]], pilot: ({ id }) => ({ update: () => (id === 0 ? { throttle: 1, brakes: false } : { brakes: true, throttle: 0 }) }), seconds: 20 });
    expect(events.filter((e) => e.kind === 'destroyed' && e.cause === 'collision').length).toBe(2);
  });
  it('makes headwind shorten the take-off run', () => {
    const run = (wind: Vec3) => {
      const { world } = onDeck({ spots: [[-2, 100]], wind, captain: false, pilot: doing(() => ({ throttle: 1, brakes: false, pitch: 0.05 })), seconds: 0.1 });
      let distance = 0;
      while (world.aircraft[0].deck === 0 && world.time < 30) { world.step(); distance = 100 - (world.aircraft[0].position.z - world.ships[0].position.z); }
      return distance;
    };
    expect(run(v3(0, 0, 8))).toBeLessThan(run(v3(0, 0, -4)) * 0.7);
  });
});

describe('carrier pilots', () => {
  it.each(['wildcat', 'zero', 'dauntless'] as const)('launch, land on a cable, rearm and launch again: %s', (type) => {
    const { world, count } = onDeck({ type, spots: [[-9, 40]], pilot: circuits(20), seconds: 420 });
    expect(world.aircraft[0].status).not.toBe('gone');
    expect(count('trap')).toBeGreaterThanOrEqual(1);
    expect(count('takeoff')).toBeGreaterThanOrEqual(2);
  }, 30000);
  it('wait for the ship to turn into the wind', () => {
    const { events, world } = onDeck({ spots: [[-9, 28], [3.5, 33]], heading: 1.6, pilot: fromCarrier(drone), seconds: 110 });
    const first = events.find((e) => e.kind === 'takeoff');
    expect(first!.time).toBeGreaterThan(30);
    expect(world.aircraft.every((a) => a.status === 'alive')).toBe(true);
  });
  it('share a crowded deck without hitting each other', () => {
    const spots = Array.from({ length: 10 }, (_, i): [number, number] => [i % 2 ? 3.5 : -9, 28 + Math.floor(i / 2) * 11 + (i % 2 ? 5.5 : 0)]);
    const { events, count } = onDeck({ spots, pilot: circuits(30), seconds: 420 });
    expect(count('takeoff')).toBeGreaterThanOrEqual(10);
    expect(count('trap')).toBeGreaterThanOrEqual(3);
    expect(events.filter((e) => e.kind === 'destroyed')).toEqual([]);
  }, 60000);
  it('bring shot-up aircraft aboard two carriers, past others circling low overhead', () => {
    const returning = (deck: number): ControllerFactory => (info) => Object.assign(fromCarrier(drone)(info), {
      phase: 'returning', wantsHome: () => true, told: () => false,
      chooseHome: (o: Observation) => o.ships.filter((s) => s.spec.flightDeck).sort((a, b) => a.id - b.id)[deck],
    });
    const world = new World({
      seed: 1, practice: true, timeLimit: 1e6, arenaRadius: 1e6, wind: v3(0, 0, 9), captains: { blue: baselineCaptain(true) },
      ships: [{ team: 'blue', type: 'carrier', position: v3(), heading: 0 }, { team: 'blue', type: 'carrier', position: v3(1188, 0, -2270), heading: 0 }],
      entries: Array.from({ length: 10 }, (_, i) => ({ team: 'blue' as const, type: i % 2 ? 'wildcat' as const : 'dauntless' as const, pilot: 'test', create: i < 2 ? drone : returning(i >> 2 & 1), position: v3((i % 5) * 90 - 180, i < 2 ? 450 : 1100 + i * 25, i < 2 ? 1500 : 7000 + i * 80), heading: 0, speed: 80 })),
    });
    for (const a of world.aircraft) if (a.id % 4 === 3) a.health.leftWing = 0.55;
    while (world.time < 1100 && world.aircraft.slice(2).some((a) => a.status === 'alive')) world.step();
    expect(world.aircraft.slice(2).filter((a) => a.status === 'hangar').length).toBe(8);
  }, 60000);
  it('climbs away with a torpedo and gets on with its mission', () => {
    const { world } = onDeck({ type: 'devastator', spots: [[-2, 60]], pilot: fromCarrier(drone), seconds: 0.1 });
    const a = world.aircraft[0];
    a.bombs = 1; a.load = a.spec.bombs!.mass;
    while (world.time < 240) world.step();
    expect((a.controller as unknown as { phase: string }).phase).toBe('mission');
  });
});
