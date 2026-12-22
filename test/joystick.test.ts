import { describe, expect, it } from 'vitest';
import { flyByStick } from '../src/bots/autopilot.ts';
import { v3 } from '../src/sim/math.ts';
import { World } from '../src/sim/world.ts';
import { Calibration, hatAngle, lever, shape } from '../src/view/joystick.ts';

describe('joystick readings', () => {
  const twist = { axis: 5, rest: -0.129, low: -1, high: 1 };
  it('rests at zero even when the centre is off, and still reaches both ends', () => {
    expect(shape(-0.129, twist, 0.04)).toBe(0);
    expect(shape(-0.12, twist, 0.04)).toBe(0);
    expect(shape(1, twist, 0.04)).toBeCloseTo(1);
    expect(shape(-1, twist, 0.04)).toBeCloseTo(-1);
  });
  it('handles axes and levers that run backwards', () => {
    expect(shape(-1, { axis: 0, rest: 0, low: 1, high: -1 }, 0.04)).toBeCloseTo(1);
    expect(lever(1, { axis: 6, rest: 1, low: 1, high: -1 })).toBe(0);
    expect(lever(-1, { axis: 6, rest: 1, low: 1, high: -1 })).toBe(1);
  });
  it('reads the hat, including when released', () => {
    expect(hatAngle(-1.286)).toBeNull();
    expect(hatAngle(-1)).toBe(0);
    expect(hatAngle(-1 + 4 / 7)).toBeCloseTo(Math.PI / 2);
  });
});

describe('joystick setup', () => {
  it('works out the layout of a Raider FX Advanced from the way it moves', () => {
    const c = new Calibration(), rest = [0, 0, 0, 0, 0, -0.129, 1, 0, 0, -1.286], buttons = Array<boolean>(7).fill(false);
    let time = 0;
    const hold = (axes: number[], seconds: number, down = -1) => { for (let i = 0; i < seconds * 60; i++) c.feed((time += 1 / 60), axes, buttons.map((_, k) => k === down)); };
    const move = (axis: number, to: number, base = rest) => {
      const from = base[axis];
      for (let i = 1; i <= 20; i++) hold(base.map((v, k) => (k === axis ? from + ((to - from) * i) / 20 : v)), 1 / 60);
      hold(base.map((v, k) => (k === axis ? to : v)), 0.5);
    };
    hold(rest, 1.5);
    // Hesitate at 60% on the first sweep, then go the rest of the way.
    move(0, -1); move(0, 0.6, [-1, ...rest.slice(1)]); move(0, 1, [0.6, ...rest.slice(1)]);
    for (const axis of [1, 5]) { move(axis, -1); move(axis, 1, rest.map((v, k) => (k === axis ? -1 : v))); }
    hold(rest, 0.5);
    move(6, -1);
    const lifted = rest.map((v, k) => (k === 6 ? -1 : v));
    expect(c.step?.kind).toBe('rest');
    hold(lifted.map((v, k) => (k === 0 ? 0.02 : v)), 1.5);
    for (let b = 0; b < 6; b++) { hold(lifted, 0.2, b); hold(lifted, 0.2); }
    expect(c.step).toBeNull();
    expect(c.profile.roll).toMatchObject({ axis: 0, low: -1, high: 1 });
    expect(c.profile.pitch).toMatchObject({ axis: 1, low: -1, high: 1 });
    expect(c.profile.yaw).toMatchObject({ axis: 5, low: -1, high: 1 });
    expect(c.profile.yaw!.rest).toBeCloseTo(-0.129);
    expect(c.profile.throttle).toMatchObject({ axis: 6, low: 1, high: -1 });
    expect(c.profile.buttons).toEqual({ fire: 0, drop: 1, landing: 2, view: 3, brakes: 4, behind: 5 });
  });
});

describe('flying by stick', () => {
  const fly = (stick: { pitch: number; roll: number; yaw: number }, speed: number, seconds: number, landing = false) => {
    const w = new World({ seed: 1, timeLimit: 1e6, entries: [{ team: 'blue', type: 'wildcat', pilot: 't', create: () => ({ update: (o) => ({ ...flyByStick(o.self, stick), throttle: landing ? 0.35 : 0.8, gear: landing, flaps: landing ? 1 : 0 }) }), position: v3(0, 1500, 0), heading: 0, speed, landing }] });
    let g = 0;
    while (w.time < seconds) { w.step(); g = Math.max(g, w.aircraft[0].g); }
    return { a: w.aircraft[0], g };
  };
  it('holds attitude hands off, at combat speed and on approach', () => {
    for (const [speed, landing] of [[110, false], [44, true]] as const) {
      const { a } = fly({ pitch: 0, roll: 0, yaw: 0 }, speed, 10, landing);
      expect(Math.abs(a.position.y - 1500)).toBeLessThan(90);
      expect(Math.abs(a.position.x)).toBeLessThan(20);
    }
  });
  it('pulls g with back stick and rolls right with right stick', () => {
    expect(fly({ pitch: 0.7, roll: 0, yaw: 0 }, 130, 1.5).g).toBeGreaterThan(4);
    expect(-fly({ pitch: 0, roll: 1, yaw: 0 }, 110, 0.6).a.omega.z).toBeGreaterThan(1);
  });
});
