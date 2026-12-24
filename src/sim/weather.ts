import { cos, hypot, sin } from './exact.ts';
import { type Vec3, clamp, makeRng, smoothstep } from './math.ts';

/** The cloud layer: flat bases, tops of varying height. Drawn and simulated between the same two heights. */
export const CLOUD = { base: 520, top: 1250 };
/** Side of the weather map in cells, and metres to a cell. */
export const MAP = { size: 192, cell: 3000 };

/** One mass of cloud. Positions are at time zero: everything drifts with the wind. */
export interface Bank { x: number; z: number; radius: number }

/** Where the cloud is. Scattered cumulus is only scenery, but a solid bank hides whatever is on its other side. */
export class Weather {
  /** Cover from 0 (clear) to 1 (solid), row by row from north-west, at time zero. */
  readonly map = new Float32Array(MAP.size * MAP.size);
  readonly banks: Bank[] = [];
  readonly wind: Vec3;

  constructor(seed: number, wind: Vec3) {
    this.wind = wind;
    const random = makeRng(seed * 131 + 77), cloudy = random();
    const shapes: { x: number; z: number; long: number; wide: number; cos: number; sin: number; lobes: { n: number; size: number; phase: number }[] }[] = [];
    for (let i = Math.round(9 + 15 * cloudy); i > 0; i--) {
      const angle = random() * 6.2832, out = 150000 * Math.sqrt(random()), wide = 7000 + 11000 * random(), long = wide * (1 + 1.4 * random()), turn = random() * 6.2832;
      shapes.push({ x: cos(angle) * out, z: sin(angle) * out, long, wide, cos: cos(turn), sin: sin(turn), lobes: [2, 3, 5].map((n) => ({ n, size: 0.22 * random(), phase: random() * 6.2832 })) });
      this.banks.push({ x: cos(angle) * out, z: sin(angle) * out, radius: (long + wide) / 2 });
    }
    for (let j = 0; j < MAP.size; j++) for (let i = 0; i < MAP.size; i++) {
      const x = (i + 0.5 - MAP.size / 2) * MAP.cell, z = (j + 0.5 - MAP.size / 2) * MAP.cell;
      let cover = 0;
      for (const s of shapes) {
        const dx = x - s.x, dz = z - s.z;
        if (Math.abs(dx) > s.long * 2 || Math.abs(dz) > s.long * 2) continue;
        const u = (dx * s.cos + dz * s.sin) / s.long, v = (dz * s.cos - dx * s.sin) / s.wide, r = hypot(u, v);
        // A ragged outline: the edge moves in and out with direction.
        let edge = 1;
        if (r > 0.01) for (const l of s.lobes) edge += l.size * sin(l.n * (1.1 * (u / r) + 0.8 * (v / r)) + l.phase);
        cover = Math.max(cover, 1 - smoothstep(edge * 0.7, edge * 1.1, r));
      }
      this.map[j * MAP.size + i] = cover;
    }
  }

  /** Cloud cover overhead at a place and time, 0..1. */
  cover(x: number, z: number, time: number): number {
    const u = (x - this.wind.x * time) / MAP.cell + MAP.size / 2 - 0.5, v = (z - this.wind.z * time) / MAP.cell + MAP.size / 2 - 0.5;
    const i = Math.floor(u), j = Math.floor(v);
    if (i < 0 || j < 0 || i >= MAP.size - 1 || j >= MAP.size - 1) return 0;
    const a = u - i, b = v - j, k = j * MAP.size + i, m = this.map;
    return (m[k] * (1 - a) + m[k + 1] * a) * (1 - b) + (m[k + MAP.size] * (1 - a) + m[k + MAP.size + 1] * a) * b;
  }

  /** How much of the usual sighting distance is left between two points: 1 in clear air, 0 through solid cloud. */
  clearness(from: Vec3, to: Vec3, time: number): number {
    const low = Math.min(from.y, to.y), high = Math.max(from.y, to.y);
    if (high <= CLOUD.base || low >= CLOUD.top) return 1;
    const middle = clamp((CLOUD.base + CLOUD.top) / 2, low, high), t = high - low < 1 ? 0.5 : (middle - from.y) / (to.y - from.y);
    return 1 - smoothstep(0.35, 0.75, this.cover(from.x + (to.x - from.x) * t, from.z + (to.z - from.z) * t, time));
  }
}
