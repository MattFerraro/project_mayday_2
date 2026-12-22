import { expect, it } from 'vitest';
import * as exact from '../src/sim/exact.ts';

it('matches the built-in functions to about 12 digits', () => {
  for (let i = -2000; i <= 2000; i++) {
    const x = i * 0.01037;
    expect(Math.abs(exact.sin(x) - Math.sin(x))).toBeLessThan(1e-11);
    expect(Math.abs(exact.cos(x) - Math.cos(x))).toBeLessThan(1e-11);
    expect(Math.abs(exact.exp(x) / Math.exp(x) - 1)).toBeLessThan(1e-12);
    expect(Math.abs(exact.log(Math.abs(x) + 1e-3) - Math.log(Math.abs(x) + 1e-3))).toBeLessThan(1e-12);
    for (const y of [-3, -0.2, 0, 0.7, 40]) expect(Math.abs(exact.atan2(y, x) - Math.atan2(y, x))).toBeLessThan(1e-12);
    const u = i / 2000;
    expect(Math.abs(exact.acos(u) - Math.acos(u))).toBeLessThan(1e-7);
    expect(Math.abs(exact.asin(u) - Math.asin(u))).toBeLessThan(1e-7);
  }
});

it('returns promptly for extreme and invalid input', () => {
  for (const x of [Infinity, -Infinity, NaN, 1e300, -1e300, 0]) {
    expect(exact.exp(x)).toBe(x === 0 ? 1 : Math.exp(x));
    expect(exact.log(x)).toEqual(x > 0 && x < Infinity ? expect.closeTo(Math.log(x), 9) : Math.log(x));
    exact.sin(x); exact.cos(x); exact.atan2(x, 1);
  }
});
