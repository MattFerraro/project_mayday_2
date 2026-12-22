import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/** How a surface is painted: fixed vertex colour, the team's camouflage, or the team's bright accent. */
export const PAINT = { fixed: 0, camouflage: 1, accent: 2 } as const;
export type Paint = keyof typeof PAINT;

/** Collects parts into one geometry, each with a colour, roughness, metalness and paint scheme. */
export class Builder {
  private readonly parts: THREE.BufferGeometry[] = [];
  add(g: THREE.BufferGeometry, color: number, options: { rough?: number; metal?: number; paint?: Paint } = {}): this {
    const part = g.index ? g.toNonIndexed() : g;
    for (const name of Object.keys(part.attributes)) if (name !== 'position' && name !== 'normal') part.deleteAttribute(name);
    const n = part.getAttribute('position').count, c = new THREE.Color(color);
    const colors = new Float32Array(n * 3), surface = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      colors.set([c.r, c.g, c.b], i * 3);
      surface.set([options.rough ?? 0.55, options.metal ?? 0, PAINT[options.paint ?? 'fixed']], i * 3);
    }
    part.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    part.setAttribute('aSurface', new THREE.BufferAttribute(surface, 3));
    this.parts.push(part);
    return this;
  }
  build(): THREE.BufferGeometry { return mergeGeometries(this.parts); }
}

/** Skin a surface over a stack of rings that all have the same number of points. */
export function loft(rings: THREE.Vector3[][], caps = true): THREE.BufferGeometry {
  const n = rings[0].length, positions: number[] = [], index: number[] = [];
  for (const r of rings) for (const p of r) positions.push(p.x, p.y, p.z);
  for (let i = 0; i + 1 < rings.length; i++)
    for (let j = 0; j < n; j++) {
      const a = i * n + j, b = i * n + ((j + 1) % n), c = a + n, d = b + n;
      index.push(a, c, b, b, c, d);
    }
  if (caps)
    for (const [ring, flip] of [[0, false], [rings.length - 1, true]] as const) {
      const center = positions.length / 3, sum = rings[ring].reduce((s, p) => s.add(p), new THREE.Vector3()).divideScalar(n);
      positions.push(sum.x, sum.y, sum.z);
      for (let j = 0; j < n; j++) {
        const a = ring * n + j, b = ring * n + ((j + 1) % n);
        index.push(center, flip ? b : a, flip ? a : b);
      }
    }
  // Callers may list ring points in either direction: orient the closed surface outwards by its signed volume.
  let volume = 0;
  const [a, b, c] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  for (let i = 0; i < index.length; i += 3) {
    a.fromArray(positions, index[i] * 3); b.fromArray(positions, index[i + 1] * 3); c.fromArray(positions, index[i + 2] * 3);
    volume += a.dot(b.cross(c));
  }
  if (volume < 0) index.reverse();
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}

/** Fuselage section: superellipse with separate top and bottom heights. Rings run nose to tail. */
export function hoop(z: number, y: number, halfWidth: number, up: number, down = up, power = 2, points = 32): THREE.Vector3[] {
  return Array.from({ length: points }, (_, i) => {
    const a = (i / points) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a), e = 2 / power;
    return new THREE.Vector3(Math.sign(c) * Math.abs(c) ** e * halfWidth, y + Math.sign(s) * Math.abs(s) ** e * (s > 0 ? up : down), z);
  });
}

/** Interpolate sparse fuselage stations smoothly: [z, y, halfWidth, up, down, power]. */
export function body(stations: number[][], steps = 6, points = 32): THREE.BufferGeometry {
  const rings: THREE.Vector3[][] = [];
  const at = (i: number) => stations[Math.max(0, Math.min(stations.length - 1, i))];
  for (let i = 0; i + 1 < stations.length; i++)
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      const v = at(i).map((_, k) => {
        const [a, b, c, d] = [at(i - 1)[k], at(i)[k], at(i + 1)[k], at(i + 2)[k]];
        const m1 = (c - a) / 2, m2 = (d - b) / 2, t2 = t * t, t3 = t2 * t;
        return (2 * t3 - 3 * t2 + 1) * b + (t3 - 2 * t2 + t) * m1 + (-2 * t3 + 3 * t2) * c + (t3 - t2) * m2;
      });
      rings.push(hoop(at(i)[0] + (at(i + 1)[0] - at(i)[0]) * t, v[1], v[2], v[3], v[4], v[5], points));
    }
  const e = stations[stations.length - 1];
  rings.push(hoop(e[0], e[1], e[2], e[3], e[4], e[5], points));
  return loft(rings);
}

/** A tapered wing or tail surface with a real aerofoil section and a rounded tip. */
export function wing(o: { span: number; root: number; tip: number; sweep: number; dihedral?: number; thickness: number; x?: number; y?: number; z: number; vertical?: boolean; side: 1 | -1 }): THREE.BufferGeometry {
  const chordPoints = 13, rings: THREE.Vector3[][] = [], stations = [0, 0.25, 0.5, 0.75, 0.88, 0.94, 0.975, 0.993, 1];
  for (const t of stations) {
    const round = t > 0.88 ? Math.sqrt(Math.max(0.0025, 1 - ((t - 0.88) / 0.12) ** 2)) : 1;
    const full = o.root + (o.tip - o.root) * t, chord = full * round;
    const lead = o.z + o.sweep * t + (full - chord) * 0.42;
    const ring: THREE.Vector3[] = [];
    const thickness = o.thickness * (1 - 0.35 * t) * chord;
    for (let i = 0; i < chordPoints * 2 - 2; i++) {
      const k = i < chordPoints ? i / (chordPoints - 1) : 2 - i / (chordPoints - 1);
      const u = (1 - Math.cos(k * Math.PI)) / 2;
      const half = 5 * thickness * (0.2969 * Math.sqrt(u) - 0.126 * u - 0.3516 * u * u + 0.2843 * u ** 3 - 0.1036 * u ** 4);
      const upper = i < chordPoints, h = upper ? half * 1.15 : -half * 0.85, out = (o.x ?? 0) + o.span * t;
      ring.push(o.vertical
        ? new THREE.Vector3(h, (o.y ?? 0) + o.span * t, lead + u * chord)
        : new THREE.Vector3(o.side * out, (o.y ?? 0) + (o.dihedral ?? 0) * o.span * t + h, lead + u * chord));
    }
    rings.push(ring);
  }
  return loft(rings);
}

export const tube = (from: [number, number, number], to: [number, number, number], radius: number, end = radius, segments = 10): THREE.BufferGeometry => {
  const a = new THREE.Vector3(...from), b = new THREE.Vector3(...to), d = b.clone().sub(a);
  const g = new THREE.CylinderGeometry(end, radius, d.length(), segments);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize()));
  return g.translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
};
export const box = (w: number, h: number, l: number, x: number, y: number, z: number) => new THREE.BoxGeometry(w, h, l).translate(x, y, z);
