import * as THREE from 'three';
import { SHIPS, type ShipType } from '../sim/ships.ts';
import { Builder, box, loft, tube } from './geometry.ts';

const HULL = 0x4d5963, DECK = 0x3d454b, UPPER = 0x5d6a74, DARK = 0x1d2125, WOOD = 0x5a4a38, LINE = 0xc9c4b4;

/** Plan-view outline scaled along the height, giving a flared hull with a sharp bow. */
function hull(length: number, beam: number, deck: number, flare: number): THREE.BufferGeometry {
  const outline: [number, number][] = [[-0.5, 0.01], [-0.46, 0.2], [-0.38, 0.52], [-0.25, 0.85], [-0.1, 1], [0.2, 1], [0.38, 0.88], [0.47, 0.68], [0.5, 0.5]];
  const ring = (y: number, w: number, l: number, sheer: number) => [
    ...outline.map(([z, x]) => new THREE.Vector3((x * beam * w) / 2, y + sheer * Math.max(0, -z - 0.2) ** 2, z * length * l)),
    ...[...outline].reverse().map(([z, x]) => new THREE.Vector3((-x * beam * w) / 2, y + sheer * Math.max(0, -z - 0.2) ** 2, z * length * l)),
  ];
  return loft([ring(-4, 0.6, 0.93, 0), ring(0, 1 - flare, 0.955, 0), ring(deck * 0.55, 1 - flare * 0.4, 0.98, deck * 2), ring(deck, 1, 1, deck * 4)]).toNonIndexed();
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.computeVertexNormals(); return n; };

function turret(b: Builder, x: number, y: number, z: number, size: number, facing: number, barrels: number): void {
  b.add(flat(new THREE.CylinderGeometry(size * 0.75, size * 0.85, size * 0.35, 14)).translate(x, y, z), DECK);
  b.add(box(size * 1.3, size * 0.75, size * 1.5, x, y + size * 0.5, z), UPPER, { rough: 0.6 });
  for (let i = 0; i < barrels; i++) {
    const o = (i - (barrels - 1) / 2) * size * 0.45;
    b.add(tube([x + o, y + size * 0.55, z + facing * size * 0.6], [x + o, y + size * 1.35, z + facing * size * 2.6], size * 0.09, size * 0.07, 8), DARK, { rough: 0.5, metal: 0.4 });
  }
}
function lightMount(b: Builder, x: number, y: number, z: number): void {
  const out = Math.sign(x) || 1;
  b.add(flat(new THREE.CylinderGeometry(1.6, 1.9, 1.1, 10, 1, false)).translate(x, y - 0.4, z), UPPER);
  for (const d of [-0.35, 0.35]) b.add(tube([x, y + 0.6, z + d], [x + out * 1.7, y + 2.1, z + d], 0.08, 0.06, 6), DARK, { metal: 0.5 });
}

function carrier(): THREE.BufferGeometry {
  const s = SHIPS.carrier, b = new Builder();
  b.add(hull(s.length * 0.98, s.beam * 0.86, 11.5, 0.22), HULL, { rough: 0.65 });
  b.add(box(s.beam * 0.72, 5, s.length * 0.8, 0, 13.5, 6), UPPER, { rough: 0.7 }); // hangar
  for (let z = -86; z <= 98; z += 11.5) for (const x of [-1, 1]) b.add(box(0.7, 3.4, 7, x * s.beam * 0.362, 13.6, z), DARK, { rough: 0.9 });
  b.add(box(s.beam * 0.92, 1, s.length * 0.955, 0, 16.5, 0), DECK);
  b.add(box(s.beam * 0.9, 0.12, s.length * 0.95, 0, 17.05, 0), WOOD, { rough: 0.85 });
  for (let z = -104; z <= 104; z += 13) b.add(box(0.55, 0.05, 7, -1.5, 17.13, z), LINE, { rough: 0.8 });
  for (const x of [-12.5, 10]) b.add(box(0.35, 0.05, s.length * 0.93, x, 17.13, 0), LINE, { rough: 0.8 });
  for (const z of [-72, 8, 66]) b.add(box(14.5, 0.06, 13.5, -1.5, 17.12, z), 0x4b3e30, { rough: 0.9 });
  b.add(box(s.beam * 0.86, 0.06, 5, -0.5, 17.13, -111), 0, { paint: 'accent' });
  // Island.
  const x = 13.4;
  b.add(box(5, 7, 32, x, 20.5, -6), UPPER).add(box(4.4, 4, 15, x, 26, -11), UPPER).add(box(5.4, 1.2, 9, x, 28.4, -12), HULL);
  b.add(box(4.6, 1, 13, x, 26.6, -11), DARK, { rough: 0.2 });
  b.add(box(4.2, 13, 21, x + 0.3, 24.5, 13.5), HULL).add(box(4.3, 1.4, 21.2, x + 0.3, 30.6, 13.5), DARK);
  for (let i = -1; i <= 1; i++) b.add(box(3, 0.7, 4.8, x + 0.3, 31.4, 13.5 + i * 6.6), 0x070707, { rough: 1 });
  b.add(tube([x, 28, -9], [x, 47, -9], 0.5, 0.22), HULL).add(box(5, 0.3, 0.3, x, 40, -9), HULL).add(box(4, 2.6, 0.25, x, 45, -9), DARK);
  for (const [dx, dz] of [[-1.6, -4], [1.6, -4]]) b.add(tube([x + dx, 27, -9 + dz], [x, 40, -9], 0.2, 0.15, 6), HULL);
  for (const p of s.lightGuns) lightMount(b, p.x * 1.03, p.y + 0.6, p.z);
  for (const p of s.heavyGuns) turret(b, p.x * 1.02, p.y, p.z, 2, p.z < 0 ? -1 : 1, 1);
  return b.build();
}

function destroyer(): THREE.BufferGeometry {
  const s = SHIPS.destroyer, b = new Builder();
  b.add(hull(s.length, s.beam, s.deck, 0.2), HULL, { rough: 0.65 });
  b.add(box(s.beam * 0.7, 2.6, 26, 0, 6.8, -14), UPPER).add(box(s.beam * 0.62, 2.6, 9, 0, 9.4, -17.5), UPPER).add(box(s.beam * 0.7, 2.2, 6, 0, 11.6, -18.5), UPPER);
  b.add(box(s.beam * 0.72, 0.8, 6.1, 0, 12, -18.5), DARK, { rough: 0.2 });
  b.add(box(s.beam * 0.55, 2.4, 24, 0, 6.6, 18), UPPER).add(box(4.6, 0.2, 10, 0, 7.95, 26), 0, { paint: 'accent' });
  for (const z of [-5, 8]) {
    b.add(flat(new THREE.CylinderGeometry(1.7, 2, 8, 16)).scale(1, 1, 1.5).rotateX(0.1).translate(0, 11, z), HULL);
    b.add(flat(new THREE.CylinderGeometry(1.74, 1.74, 1, 16)).scale(1, 1, 1.5).rotateX(0.1).translate(0, 14.8, z + 0.4), DARK);
  }
  b.add(tube([0, 12, -13], [0, 28, -11.5], 0.35, 0.12), HULL).add(box(5, 0.2, 0.2, 0, 22, -12), HULL).add(box(2.6, 1.4, 0.2, 0, 26, -11.8), DARK);
  for (const z of [1.5, 14.5]) for (const o of [-1.3, 0, 1.3]) b.add(tube([o, 7.4, z - 3], [o, 7.4, z + 3], 0.36), UPPER, { metal: 0.3 });
  for (const p of s.lightGuns) lightMount(b, p.x, p.y + 0.4, p.z);
  for (const p of s.heavyGuns) turret(b, p.x, p.y - 1.6, p.z, 1.75, p.z < 0 ? -1 : 1, 1);
  return b.build();
}
function cruiser(): THREE.BufferGeometry {
  const s = SHIPS.cruiser, b = new Builder();
  b.add(hull(s.length, s.beam, s.deck, 0.18), HULL, { rough: 0.65 });
  b.add(box(s.beam * 0.62, 3.2, 74, 0, 9, 2), UPPER).add(box(s.beam * 0.5, 3.4, 16, 0, 12.2, -24), UPPER).add(box(s.beam * 0.55, 3, 11, 0, 15.2, -25), UPPER).add(box(s.beam * 0.36, 3, 8, 0, 18.2, -25), UPPER);
  b.add(box(s.beam * 0.57, 0.9, 11.2, 0, 15.9, -25), DARK, { rough: 0.2 });
  b.add(box(s.beam * 0.45, 3.2, 15, 0, 12.2, 28), UPPER).add(box(6, 0.2, 14, 0, 7.75, 70), 0, { paint: 'accent' });
  for (const z of [-7, 11]) {
    b.add(flat(new THREE.CylinderGeometry(2.6, 3, 12, 18)).scale(1, 1, 1.45).rotateX(0.08).translate(0, 16.5, z), HULL);
    b.add(flat(new THREE.CylinderGeometry(2.66, 2.66, 1.3, 18)).scale(1, 1, 1.45).rotateX(0.08).translate(0, 22, z + 0.4), DARK);
  }
  for (const [z, h] of [[-21, 42], [28, 33]]) b.add(tube([0, 14, z], [0, h, z + 1], 0.6, 0.2), HULL).add(box(7, 0.3, 0.3, 0, h * 0.8, z + 0.8), HULL).add(box(3.6, 1.8, 0.3, 0, h * 0.94, z + 1), DARK);
  // Main battery: two triple turrets forward, one aft.
  turret(b, 0, 7.8, -58, 5.2, -1, 3); turret(b, 0, 10.6, -44, 5.2, -1, 3); turret(b, 0, 8, 52, 5.2, 1, 3);
  for (const p of s.lightGuns) lightMount(b, p.x, p.y + 0.4, p.z);
  for (const p of s.heavyGuns) turret(b, p.x, p.y - 0.4, p.z, 1.6, p.z < 0 ? -1 : 1, 1);
  return b.build();
}

/** Bridge forward, engines and funnel aft, and a long low deck of pipes and pumps between. */
function oiler(): THREE.BufferGeometry {
  const s = SHIPS.oiler, b = new Builder();
  b.add(hull(s.length, s.beam, s.deck, 0.08), HULL, { rough: 0.7 });
  b.add(box(s.beam * 0.75, 2.6, 13, 0, 7.8, -30), UPPER).add(box(s.beam * 0.62, 2.6, 10, 0, 10.4, -30), UPPER).add(box(s.beam * 0.7, 2.4, 7, 0, 12.9, -31), UPPER).add(box(s.beam * 0.72, 0.8, 7.1, 0, 13.3, -31), DARK, { rough: 0.2 });
  b.add(box(s.beam * 0.8, 2.8, 36, 0, 7.9, 58), UPPER).add(box(s.beam * 0.6, 2.6, 22, 0, 10.6, 56), UPPER);
  b.add(flat(new THREE.CylinderGeometry(2.4, 2.8, 11, 18)).scale(1, 1, 1.3).translate(0, 17, 58), HULL).add(flat(new THREE.CylinderGeometry(2.45, 2.45, 1.4, 18)).scale(1, 1, 1.3).translate(0, 21.6, 58), DARK);
  b.add(box(2.2, 0.4, 66, 0, 9.4, 8), DECK);
  for (const x of [-5, -3.6, 3.6, 5]) b.add(tube([x, 7.4, -22], [x, 7.4, 38], 0.28), DARK, { metal: 0.3 });
  for (const z of [-14, 2, 18, 34]) {
    for (const x of [-7, 7]) b.add(box(2.6, 1, 2.6, x, 7, z), UPPER);
    b.add(tube([0, 7, z + 5], [0, 21, z + 5], 0.4, 0.25), HULL).add(tube([-8, 19, z + 5], [8, 19, z + 5], 0.22), HULL);
    for (const x of [-1, 1]) b.add(tube([0, 11, z + 5], [x * 8.5, 18, z + 3], 0.16), UPPER);
  }
  b.add(box(5, 0.2, 9, 0, 7.1, -58), 0, { paint: 'accent' });
  for (const p of s.lightGuns) lightMount(b, p.x, p.y + 0.4, p.z);
  for (const p of s.heavyGuns) turret(b, p.x, p.y - 1.6, p.z, 1.6, p.z < 0 ? -1 : 1, 1);
  return b.build();
}
export const buildShips = (): Record<ShipType, THREE.BufferGeometry> => ({ carrier: carrier(), cruiser: cruiser(), destroyer: destroyer(), oiler: oiler() });
