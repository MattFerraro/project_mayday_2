import * as THREE from 'three';
import { type AircraftSpec, type AircraftType, SPECS } from '../sim/specs.ts';
import { hookTip } from '../sim/deck.ts';
import { Builder, body, loft, tube, wing } from './geometry.ts';

/** What the renderer needs for one aircraft type. Replace `airframe` with a loaded model to use real CAD geometry. */
export interface AircraftModel { airframe: THREE.BufferGeometry; glass: THREE.BufferGeometry; propeller: THREE.BufferGeometry; propDisc: THREE.BufferGeometry; /** Propeller position along body z. */ hub: number; /** Drawn with the wheels down; slides up into the airframe. */ gear: THREE.BufferGeometry; /** Pivots at its origin; trails straight back when up. */ hook: THREE.BufferGeometry; hookPivot: THREE.Vector3 }

function undercarriage(spec: AircraftSpec): THREE.BufferGeometry {
  const b = new Builder(), { main, tail } = spec.wheels, r = 0.34;
  for (const side of [1, -1]) {
    const x = side * main.x, y = main.y + r;
    b.add(tube([side * main.x * 0.62, -0.35, main.z + 0.12], [x, y + 0.02, main.z], 0.055, 0.045), 0x9aa0a4, { rough: 0.35, metal: 0.8 });
    b.add(tube([side * main.x * 0.3, -0.5, main.z + 0.5], [x, y + 0.1, main.z], 0.035), 0x9aa0a4, { rough: 0.4, metal: 0.7 });
    b.add(new THREE.TorusGeometry(r - 0.095, 0.095, 12, 28).rotateY(Math.PI / 2).translate(x + side * 0.1, y, main.z), 0x141414, { rough: 0.95 });
    b.add(new THREE.CylinderGeometry(0.17, 0.17, 0.13, 20).rotateZ(Math.PI / 2).translate(x + side * 0.1, y, main.z), 0xb5b8ba, { rough: 0.4, metal: 0.6 });
    b.add(new THREE.BoxGeometry(0.03, r * 1.7, r * 1.5).translate(x + side * 0.2, y + 0.18, main.z), 0, { paint: 'camouflage' });
  }
  b.add(new THREE.TorusGeometry(0.09, 0.05, 10, 20).rotateY(Math.PI / 2).translate(0, tail.y + 0.14, tail.z), 0x141414, { rough: 0.95 });
  b.add(tube([0, 0.05, tail.z - 0.15], [0, tail.y + 0.14, tail.z], 0.035), 0x9aa0a4, { rough: 0.4, metal: 0.7 });
  return b.build();
}
function arrestorHook(length: number): THREE.BufferGeometry {
  const b = new Builder();
  b.add(tube([0, 0, 0], [0, 0, length], 0.03), 0x23262a, { rough: 0.5, metal: 0.6 });
  b.add(tube([0, 0, length], [0, -0.1, length - 0.02], 0.045), 0xd8d2c0, { rough: 0.6 });
  b.add(tube([0, -0.1, length - 0.02], [0, -0.1, length - 0.16], 0.04), 0xd8d2c0, { rough: 0.6 });
  return b.build();
}
const METAL = 0x8a8d90, DARK = 0x17191b, BLACK = 0x0b0b0c;

interface Shape {
  /** Fuselage stations behind the cowling: z, y, half width, up, down, squareness. */
  fuselage: number[][]; cowlRadius: number; cowlFrom: number; cowlTo: number;
  wing: { span: number; root: number; tip: number; sweep: number; dihedral: number; y: number; z: number };
  tail: { span: number; root: number; tip: number; y: number; z: number }; fin: { height: number; root: number; tip: number; y: number; z: number };
  canopy: { from: number; to: number; y: number; width: number; height: number; frames: number };
  propRadius: number; guns: number[]; cowlColor?: number; bomb?: boolean; torpedo?: boolean;
}

function build(s: Shape, spec: AircraftSpec): AircraftModel {
  const b = new Builder(), c = s.cowlRadius, front = s.cowlFrom;
  b.add(body(s.fuselage), 0, { paint: 'camouflage', rough: 0.5 });
  // Cowling: rolled lip, barrel, and cooling flaps standing slightly proud at the back.
  const lip = [[0.10, 0.74], [0.02, 0.80], [0, 0.87], [0.05, 0.94], [0.20, 0.99], [0.45, 1]];
  const profile = [...lip.map(([z, r]) => new THREE.Vector2(r * c, front + z)), new THREE.Vector2(c, s.cowlTo - 0.12), new THREE.Vector2(c * 1.035, s.cowlTo), new THREE.Vector2(c * 0.9, s.cowlTo + 0.01)];
  const cowl = new THREE.LatheGeometry(profile, 40).rotateX(Math.PI / 2);
  flipIfInsideOut(cowl);
  b.add(cowl, s.cowlColor ?? 0, { paint: s.cowlColor === undefined ? 'camouflage' : 'fixed', rough: 0.4 });
  const ring = new THREE.LatheGeometry([new THREE.Vector2(c * 1.004, front + 0.07), new THREE.Vector2(c * 1.012, front + 0.10), new THREE.Vector2(c * 1.012, front + 0.32), new THREE.Vector2(c * 1.0, front + 0.34)], 40).rotateX(Math.PI / 2);
  flipIfInsideOut(ring);
  b.add(ring, 0, { paint: 'accent', rough: 0.4 });
  // Radial engine.
  b.add(new THREE.CircleGeometry(c * 0.92, 32).rotateY(Math.PI).translate(0, 0, front + 0.42), BLACK, { rough: 0.9 });
  for (let i = 0; i < 9; i++) {
    const a = (i / 9) * Math.PI * 2, x = Math.sin(a), y = Math.cos(a);
    b.add(tube([x * 0.14, y * 0.14, front + 0.3], [x * c * 0.82, y * c * 0.82, front + 0.3], c * 0.15, c * 0.13, 10), 0x3a3c3e, { rough: 0.5, metal: 0.7 });
    b.add(tube([x * 0.12 + y * 0.05, y * 0.12, front + 0.16], [x * c * 0.76 + y * 0.07, y * c * 0.76 - x * 0.07, front + 0.17], 0.018), METAL, { rough: 0.3, metal: 0.9 });
  }
  b.add(new THREE.SphereGeometry(0.21, 20, 12).scale(1, 1, 0.9).translate(0, 0, front + 0.18), 0x5b6166, { rough: 0.4, metal: 0.5 });
  for (const side of [1, -1] as const) {
    b.add(tube([side * c * 0.72, -c * 0.62, s.cowlTo - 0.15], [side * c * 0.78, -c * 0.74, s.cowlTo + 0.35], 0.07, 0.075), 0x2b2320, { rough: 0.8, metal: 0.4 });
    b.add(wing({ ...s.wing, side, thickness: 0.145, x: 0.1 }), 0, { paint: 'camouflage', rough: 0.5 });
    b.add(wing({ ...s.tail, side, sweep: (s.tail.root - s.tail.tip) * 0.65, thickness: 0.09 }), 0, { paint: 'camouflage', rough: 0.5 });
    for (const x of s.guns) {
      const lead = s.wing.z + s.wing.sweep * ((x - 0.1) / s.wing.span), y = s.wing.y + s.wing.dihedral * x;
      b.add(tube([side * x, y, lead + 0.25], [side * x, y, lead - 0.28], 0.032), DARK, { rough: 0.35, metal: 0.8 });
    }
  }
  b.add(wing({ span: s.fin.height, root: s.fin.root, tip: s.fin.tip, sweep: (s.fin.root - s.fin.tip) * 0.8, thickness: 0.085, y: s.fin.y, z: s.fin.z, vertical: true, side: 1 }), 0, { paint: 'accent', rough: 0.5 });
  // Cockpit: floor, seat, instrument coaming; then the canopy framing.
  const k = s.canopy, mid = (k.from + k.to) / 2, len = k.to - k.from;
  b.add(new THREE.BoxGeometry(k.width * 1.7, 0.05, len * 0.86).translate(0, k.y + 0.02, mid), BLACK, { rough: 0.95 });
  b.add(new THREE.BoxGeometry(k.width * 1.1, 0.5, 0.09).translate(0, k.y + 0.24, k.from + 1.35), 0x25271f, { rough: 0.9 });
  b.add(new THREE.BoxGeometry(k.width * 1.35, 0.16, 0.14).translate(0, k.y + 0.12, k.from + 0.52), BLACK, { rough: 0.9 });
  const canopyShape = [[k.from, k.y - 0.02, 0.05, 0.02, 0.05, 2], [k.from + 0.42, k.y, k.width * 0.9, k.height * 0.86, 0.06, 2.4], [k.from + 0.9, k.y, k.width, k.height, 0.06, 2.4],
    [k.to - len * 0.3, k.y, k.width * 0.95, k.height * 0.93, 0.06, 2.4], [k.to, k.y - 0.03, k.width * 0.4, 0.05, 0.05, 2]];
  const glass = new Builder().add(body(canopyShape, 6, 28), 0x9fb6c4, { rough: 0.04 }).build();
  for (let i = 0; i < k.frames; i++) {
    const z = k.from + 0.42 + ((k.to - len * 0.3 - k.from - 0.42) * i) / (k.frames - 1);
    const arch = Array.from({ length: 13 }, (_, j) => {
      const a = (j / 12) * Math.PI, h = i === 0 ? k.height * 0.86 : k.height * (0.93 + 0.07 * (1 - i / k.frames));
      return new THREE.Vector3(Math.sign(Math.cos(a)) * Math.abs(Math.cos(a)) ** 0.83 * k.width * (i ? 0.985 : 0.9), k.y + Math.sin(a) ** 0.83 * h, z);
    });
    b.add(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(arch), 20, 0.02, 6), 0, { paint: 'camouflage' });
  }
  b.add(tube([0, k.y + k.height * 0.7, k.to - len * 0.18], [0, k.y + k.height + 0.5, k.to - len * 0.14], 0.018, 0.01, 6), METAL, { rough: 0.5 });
  if (s.bomb) {
    const under = -c * 1.02 - 0.22;
    b.add(body([[-1.35, under, 0.02, 0.02, 0.02, 2], [-1.1, under, 0.17, 0.17, 0.17, 2], [-0.6, under, 0.23, 0.23, 0.23, 2], [0, under, 0.2, 0.2, 0.2, 2], [0.5, under, 0.06, 0.06, 0.06, 2]], 5, 16), 0x4c5236, { rough: 0.7 });
    for (const a of [0, Math.PI / 2]) b.add(new THREE.BoxGeometry(0.55, 0.015, 0.32).rotateZ(a + Math.PI / 4).translate(0, under, 0.42), 0x4c5236, { rough: 0.7 });
  }

  if (s.torpedo) {
    const under = -c * 1.02 - 0.32;
    b.add(body([[-2.4, under, 0.05, 0.05, 0.05, 2], [-2.2, under, 0.2, 0.2, 0.2, 2], [-1.8, under, 0.28, 0.28, 0.28, 2], [1.1, under, 0.28, 0.28, 0.28, 2], [1.9, under, 0.1, 0.1, 0.1, 2]], 5, 18), 0x8b9094, { rough: 0.35, metal: 0.7 });
    for (const a of [0, Math.PI / 2]) b.add(new THREE.BoxGeometry(0.7, 0.02, 0.35).rotateZ(a).translate(0, under, 1.75), 0x5c6165, { rough: 0.5, metal: 0.5 });
  }

  const blades = new Builder();
  blades.add(new THREE.CylinderGeometry(0.11, 0.13, 0.3, 14).rotateX(Math.PI / 2), 0x9a9da0, { rough: 0.3, metal: 0.9 });
  for (let i = 0; i < 3; i++) {
    const rings = [0.1, 0.3, 0.6, 0.85, 0.97, 1].map((t) => {
      const w = [0.05, 0.10, 0.125, 0.10, 0.06, 0.012][[0.1, 0.3, 0.6, 0.85, 0.97, 1].indexOf(t)], twist = 0.95 - 0.65 * t;
      return Array.from({ length: 10 }, (_, j) => {
        const a = (j / 10) * 6.2832, u = Math.cos(a) * w, h = Math.sin(a) * w * 0.16;
        return new THREE.Vector3(u * Math.cos(twist) - h * Math.sin(twist), t * s.propRadius, u * Math.sin(twist) + h * Math.cos(twist));
      });
    });
    blades.add(loft(rings.slice(0, 5)).rotateZ((i / 3) * Math.PI * 2), 0x141517, { rough: 0.45, metal: 0.3 });
    blades.add(loft(rings.slice(4)).rotateZ((i / 3) * Math.PI * 2), 0xc9a21c, { rough: 0.5 });
  }
  const tip = hookTip(spec), hookPivot = new THREE.Vector3(0, spec.wheels.tail.y + 0.28, spec.wheels.tail.z - 0.45);
  return { airframe: b.build(), glass, propeller: blades.build(), propDisc: new THREE.CircleGeometry(s.propRadius, 48), hub: front - 0.14, gear: undercarriage(spec), hook: arrestorHook(hookPivot.distanceTo(new THREE.Vector3(0, tip.y, tip.z))), hookPivot };
}
function flipIfInsideOut(g: THREE.BufferGeometry): void {
  // Lathe winding depends on profile direction; compare the first outward normal with its position.
  const p = g.getAttribute('position'), n = g.getAttribute('normal');
  let sum = 0;
  for (let k = 0; k < p.count; k++) sum += p.getX(k) * n.getX(k) + p.getY(k) * n.getY(k);
  if (sum >= 0) return;
  for (let k = 0; k < n.count; k++) n.setXYZ(k, -n.getX(k), -n.getY(k), -n.getZ(k));
  const index = g.index!;
  for (let k = 0; k < index.count; k += 3) { const t = index.getX(k); index.setX(k, index.getX(k + 1)); index.setX(k + 1, t); }
}

export const buildModels = (): Record<AircraftType, AircraftModel> => ({
  wildcat: build({
    cowlRadius: 0.72, cowlFrom: -2.85, cowlTo: -1.75,
    fuselage: [[-1.85, 0, 0.66, 0.66, 0.68, 2.05], [-1.0, 0.02, 0.66, 0.72, 0.76, 2.2], [0, 0.04, 0.62, 0.80, 0.78, 2.3], [1.1, 0.08, 0.54, 0.80, 0.66, 2.2], [2.6, 0.14, 0.37, 0.56, 0.46, 2.1], [4.2, 0.2, 0.19, 0.33, 0.27, 2], [5.6, 0.25, 0.05, 0.14, 0.1, 2]],
    wing: { span: 5.7, root: 2.5, tip: 1.7, sweep: 0.12, dihedral: 0.085, y: -0.02, z: -1.35 },
    tail: { span: 2.05, root: 1.25, tip: 0.85, y: 0.32, z: 4.35 }, fin: { height: 1.5, root: 1.75, tip: 0.85, y: 0.2, z: 4.0 },
    canopy: { from: -0.85, to: 1.45, y: 0.72, width: 0.37, height: 0.56, frames: 4 }, propRadius: 1.49, guns: [2.3, 2.7, 3.5],
  }, SPECS.wildcat),
  zero: build({
    cowlRadius: 0.62, cowlFrom: -3.0, cowlTo: -1.95, cowlColor: 0x14161a,
    fuselage: [[-2.05, 0, 0.56, 0.57, 0.58, 2.05], [-1.0, 0.02, 0.55, 0.60, 0.62, 2.1], [0, 0.04, 0.51, 0.62, 0.64, 2.1], [1.2, 0.08, 0.43, 0.55, 0.52, 2.1], [2.8, 0.14, 0.29, 0.42, 0.36, 2], [4.4, 0.2, 0.14, 0.27, 0.2, 2], [5.95, 0.24, 0.02, 0.05, 0.05, 2]],
    wing: { span: 5.9, root: 2.5, tip: 1.15, sweep: 0.42, dihedral: 0.1, y: -0.38, z: -1.4 },
    tail: { span: 2.15, root: 1.25, tip: 0.6, y: 0.3, z: 4.35 }, fin: { height: 1.55, root: 1.7, tip: 0.6, y: 0.2, z: 4.05 },
    canopy: { from: -0.75, to: 1.95, y: 0.52, width: 0.36, height: 0.62, frames: 6 }, propRadius: 1.45, guns: [2.4],
  }, SPECS.zero),
  dauntless: build({
    cowlRadius: 0.74, cowlFrom: -3.25, cowlTo: -2.1, bomb: true,
    fuselage: [[-2.2, 0, 0.68, 0.68, 0.7, 2.05], [-1.0, 0.02, 0.66, 0.70, 0.74, 2.2], [0.3, 0.05, 0.61, 0.72, 0.72, 2.3], [1.8, 0.1, 0.51, 0.68, 0.6, 2.2], [3.3, 0.16, 0.36, 0.49, 0.44, 2.1], [4.9, 0.22, 0.18, 0.3, 0.26, 2], [6.4, 0.26, 0.04, 0.1, 0.1, 2]],
    wing: { span: 6.2, root: 2.85, tip: 1.35, sweep: 0.5, dihedral: 0.11, y: -0.5, z: -1.6 },
    tail: { span: 2.45, root: 1.5, tip: 0.8, y: 0.34, z: 4.8 }, fin: { height: 1.6, root: 2.0, tip: 0.85, y: 0.22, z: 4.45 },
    canopy: { from: -1.0, to: 2.7, y: 0.62, width: 0.4, height: 0.62, frames: 7 }, propRadius: 1.65, guns: [],
  }, SPECS.dauntless),
  devastator: build({
    cowlRadius: 0.74, cowlFrom: -3.25, cowlTo: -2.0, torpedo: true,
    fuselage: [[-2.1, 0, 0.7, 0.7, 0.74, 2.1], [-1.0, 0.02, 0.68, 0.74, 0.8, 2.3], [0.3, 0.05, 0.64, 0.76, 0.78, 2.4], [2.2, 0.1, 0.54, 0.74, 0.62, 2.3], [3.6, 0.16, 0.38, 0.52, 0.46, 2.1], [5.0, 0.22, 0.18, 0.3, 0.26, 2], [6.4, 0.26, 0.04, 0.1, 0.1, 2]],
    wing: { span: 6.7, root: 3.1, tip: 1.9, sweep: 0.35, dihedral: 0.09, y: -0.42, z: -1.7 },
    tail: { span: 2.7, root: 1.6, tip: 0.95, y: 0.34, z: 4.7 }, fin: { height: 1.7, root: 2.1, tip: 1.05, y: 0.22, z: 4.35 },
    canopy: { from: -1.1, to: 3.5, y: 0.66, width: 0.42, height: 0.66, frames: 9 }, propRadius: 1.6, guns: [],
  }, SPECS.devastator),
});
