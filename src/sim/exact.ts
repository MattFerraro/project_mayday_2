/**
 * Elementary functions built only from + - * / and sqrt, which IEEE 754 defines exactly. Math.sin, Math.exp,
 * Math.hypot and friends may round differently in each JavaScript engine, and a dogfight amplifies the last bit into
 * a different winner. Everything that affects a match uses these, so a seed replays the same in Node and any browser.
 */
const HALF_PI = Math.PI / 2;
const LN2 = 0.6931471805599453;

const sinCore = (x: number) => {
  const z = x * x;
  return x * (1 + z * (-1 / 6 + z * (1 / 120 + z * (-1 / 5040 + z * (1 / 362880 + z * (-1 / 39916800 + z / 6227020800))))));
};
const cosCore = (x: number) => {
  const z = x * x;
  return 1 + z * (-1 / 2 + z * (1 / 24 + z * (-1 / 720 + z * (1 / 40320 + z * (-1 / 3628800 + z * (1 / 479001600 - z / 87178291200))))));
};
const quadrant = (x: number, shift: number) => {
  const k = Math.floor(x / HALF_PI + 0.5), r = x - k * HALF_PI;
  switch ((((k + shift) % 4) + 4) % 4) {
    case 0: return sinCore(r);
    case 1: return cosCore(r);
    case 2: return -sinCore(r);
    default: return -cosCore(r);
  }
};
export const sin = (x: number) => quadrant(x, 0);
export const cos = (x: number) => quadrant(x, 1);

/** Arctangent for 0 <= x <= 1: halve the angle twice, then a short series. */
const atanCore = (x: number) => {
  const a = x / (1 + Math.sqrt(1 + x * x)), b = a / (1 + Math.sqrt(1 + a * a)), z = b * b;
  return 4 * b * (1 + z * (-1 / 3 + z * (1 / 5 + z * (-1 / 7 + z * (1 / 9 + z * (-1 / 11 + z * (1 / 13 + z * (-1 / 15 + z * (1 / 17 - z / 19)))))))));
};
export function atan2(y: number, x: number): number {
  const ax = Math.abs(x), ay = Math.abs(y);
  if (ax === 0 && ay === 0) return 0;
  let a = ay <= ax ? atanCore(ay / ax) : HALF_PI - atanCore(ax / ay);
  if (x < 0) a = Math.PI - a;
  return y < 0 ? -a : a;
}
export const asin = (x: number) => atan2(x, Math.sqrt(Math.max(0, 1 - x * x)));
export const acos = (x: number) => atan2(Math.sqrt(Math.max(0, 1 - x * x)), x);
export const hypot = (x: number, y: number) => Math.sqrt(x * x + y * y);

export function exp(x: number): number {
  if (Number.isNaN(x)) return NaN;
  if (x < -700) return 0;
  if (x > 709) return Infinity;
  let k = Math.floor(x / LN2 + 0.5);
  const r = x - k * LN2;
  let sum = 1;
  for (let i = 13; i > 0; i--) sum = 1 + (sum * r) / i;
  for (; k > 0; k--) sum *= 2;
  for (; k < 0; k++) sum /= 2;
  return sum;
}
export function log(x: number): number {
  if (!(x > 0)) return x === 0 ? -Infinity : NaN;
  if (x === Infinity) return Infinity;
  let k = 0;
  while (x > 1.4142135623730951) { x /= 2; k++; }
  while (x < 0.7071067811865476) { x *= 2; k--; }
  const s = (x - 1) / (x + 1), z = s * s;
  let sum = 0;
  for (let i = 21; i > 0; i -= 2) sum = sum * z + 1 / i;
  return 2 * s * sum + k * LN2;
}
