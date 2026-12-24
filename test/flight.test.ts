import { describe, expect, it } from 'vitest';
import { avoidSea, steer } from '../src/bots/autopilot.ts';
import type { Command, Observation } from '../src/sim/controller.ts';
import { stallSpeed } from '../src/sim/flight.ts';
import { dot, length, normalize, v3 } from '../src/sim/math.ts';
import { type AircraftType, SPECS } from '../src/sim/specs.ts';
import { type Aircraft, World } from '../src/sim/world.ts';

function fly(type: AircraftType, altitude: number, speed: number, seconds: number, update: (o: Observation) => Command, watch?: (a: Aircraft) => void) {
  const world = new World({ seed: 1, timeLimit: 1e9, arenaRadius: 1e9, entries: [{ team: 'blue', type, pilot: 'test', create: () => ({ update }), position: v3(0, altitude, 0), heading: 0, speed }] });
  const a = world.aircraft[0];
  while (world.time < seconds && a.status === 'alive') { world.step(); watch?.(a); }
  return a;
}
const level = (o: Observation, altitude: number) => normalize(v3(0, (altitude - o.self.altitude) / 2000, -1));

describe.each(Object.keys(SPECS) as AircraftType[])('%s', (type) => {
  it('has a believable stall speed and top speed', () => {
    expect(stallSpeed(SPECS[type])).toBeGreaterThan(30);
    expect(stallSpeed(SPECS[type])).toBeLessThan(45);
    const a = fly(type, 1000, 100, 100, (o) => ({ ...steer(o.self, level(o, 1000)), throttle: 1 }));
    expect(length(a.velocity)).toBeGreaterThan(type === 'devastator' ? 80 : 95);
    expect(length(a.velocity)).toBeLessThan(140);
    expect(Math.abs(a.position.y - 1000)).toBeLessThan(type === 'devastator' ? 90 : 50);
  });
  it('rolls right on right stick and pitches up on back stick', () => {
    const rolled = fly(type, 3000, 110, 0.4, () => ({ roll: 1 }));
    expect(-rolled.omega.z).toBeGreaterThan(0.6);
    const pulled = fly(type, 3000, 110, 0.4, () => ({ pitch: 1 }));
    expect(pulled.omega.x).toBeGreaterThan(0.1);
    expect(pulled.g).toBeGreaterThan(2.5);
  });
  it('yaws the nose right on right rudder', () => {
    expect(fly(type, 3000, 110, 0.4, () => ({ yaw: 1 })).omega.y).toBeLessThan(-0.03);
  });
  it('keeps g within what an airframe could take, even at full stick', () => {
    for (const speed of [90, 130, 170]) {
      let most = 0;
      fly(type, 3000, speed, 3, () => ({ pitch: 1, throttle: 1 }), (a) => { most = Math.max(most, a.g); });
      expect(most).toBeLessThan(11);
    }
  });
  it('points where the autopilot is told to', () => {
    for (const d of [v3(1, 0, 0), v3(-0.6, 0.4, -0.7), v3(0, -0.5, -0.8)]) {
      const target = normalize(d);
      const a = fly(type, 4000, 130, 12, (o) => { off = dot(o.self.forward, target); return { ...steer(o.self, target), throttle: 1 }; });
      expect(a.status).toBe('alive');
      expect(off).toBeGreaterThan(Math.cos(0.09));
    }
  });
  it('settles with its wings still after a small or medium heading change', () => {
    for (const degrees of [0.5, 5, 20]) {
      const h = (degrees * Math.PI) / 180, target = v3(Math.sin(h), 0, -Math.cos(h));
      let time = 0, tilt = 0;
      fly(type, 2000, 115, 14, (o) => { time = o.time; if (time > 9) tilt = Math.max(tilt, Math.abs(o.self.right.y)); return { ...steer(o.self, target), throttle: 1 }; });
      expect(time).toBeGreaterThan(13);
      expect(tilt).toBeLessThan(0.02); // about one degree
    }
  });
  it('recovers from dives before reaching the sea', () => {
    for (const d of [v3(0, -1, -0.3), v3(1, -1, 0), v3(0, -0.6, 1)]) {
      const a = fly(type, 1200, 110, 40, (o) => ({ ...steer(o.self, avoidSea(o.self, normalize(d))), throttle: 1 }));
      expect(a.status).toBe('alive');
    }
  });
});
let off = 0;
