import { type Vec3, v3 } from './math.ts';

/** Everything the simulation knows about a type of aircraft. Adding an aircraft means adding data here. */
export interface AircraftSpec {
  name: string;
  mass: number;
  wingArea: number;
  wingSpan: number;
  /** CG to tail aerodynamic centre. */
  tailArm: number;
  tailArea: number;
  finArea: number;
  /** Moments of inertia about body x (pitch), y (yaw), z (roll). */
  inertia: Vec3;
  power: number;
  staticThrust: number;
  /** Speed for getting somewhere far away, metres per second through the air. */
  cruise: number;
  /** Throttle needed for that with a full load. */
  cruiseThrottle: number;
  /** Seconds of flight at cruising speed on full tanks. Full throttle burns up to 1.8 times as much. */
  endurance: number;
  /** Altitude above which engine power falls away. */
  criticalAltitude: number;
  cd0: number;
  clMax: number;
  /** Aileron effect, radians of outer wing incidence at full stick. */
  aileronPower: number;
  /** Dynamic pressure (Pa) above which stick forces limit elevator and aileron travel. */
  elevatorStiffening: number;
  aileronStiffening: number;
  guns: { positions: Vec3[]; roundsPerSecond: number; roundsPerGun: number; muzzleSpeed: number; damage: number; convergence: number };
  /** Main wheels (mirrored left and right) and tail wheel, in the body frame. */
  wheels: { main: Vec3; tail: Vec3 };
  propeller: { radius: number; z: number };
  /** Bombs carried, if any. */
  bombs?: { count: number; mass: number; /** Dropped low and slow into the sea, it runs on under its own power. */ torpedo?: boolean };
  hasDiveBrakes?: boolean;
  /** Flexible guns that aim and fire by themselves at enemies inside their arc. */
  turrets?: { position: Vec3; /** Middle of the arc, body frame. */ facing: Vec3; /** Cosine of the half angle. */ arc: number; roundsPerSecond: number; muzzleSpeed: number; damage: number; range: number }[];
  /** Hit volumes: ellipsoids in the body frame. */
  hull: Record<Component, { center: Vec3; radii: Vec3; toughness: number }>;
}
export const COMPONENTS = ['engine', 'controls', 'fuel', 'leftWing', 'rightWing', 'tail'] as const;
export type Component = (typeof COMPONENTS)[number];

const singleEngineHull = (span: number, arm: number, tough: number): AircraftSpec['hull'] => ({
  engine: { center: v3(0, 0, -2.1), radii: v3(0.7, 0.7, 0.95), toughness: 10 * tough },
  controls: { center: v3(0, 0.55, 0.15), radii: v3(0.42, 0.55, 0.7), toughness: 6 * tough },
  fuel: { center: v3(0, -0.2, -0.1), radii: v3(0.6, 0.6, 1.1), toughness: 8 * tough },
  leftWing: { center: v3(-span * 0.27, -0.2, -0.1), radii: v3(span * 0.24, 0.2, 1.05), toughness: 14 * tough },
  rightWing: { center: v3(span * 0.27, -0.2, -0.1), radii: v3(span * 0.24, 0.2, 1.05), toughness: 14 * tough },
  tail: { center: v3(0, 0.2, arm * 0.72), radii: v3(0.45, 0.6, arm * 0.36), toughness: 11 * tough },
});

export const SPECS = {
  /** Rugged, heavily armed, happiest when diving. Roughly F4F-4 numbers. */
  wildcat: {
    name: 'Wildcat', mass: 3400, wingArea: 24.15, wingSpan: 11.6,
    tailArm: 5.6, tailArea: 4.8, finArea: 2.0,
    inertia: v3(8500, 14500, 7000),
    power: 895e3, staticThrust: 13500, cruise: 92, cruiseThrottle: 0.46, endurance: 4200, criticalAltitude: 4000,
    cd0: 0.0255, clMax: 1.5, aileronPower: 0.085, elevatorStiffening: 4300, aileronStiffening: 7000,
    wheels: { main: v3(1.05, -1.78, -0.75), tail: v3(0, -0.45, 4.6) }, propeller: { radius: 1.49, z: -2.99 },
    guns: {
      positions: [2.3, 2.7, 3.5].flatMap((x) => [v3(-x, -0.2, -1.2), v3(x, -0.2, -1.2)]),
      roundsPerSecond: 12, roundsPerGun: 240, muzzleSpeed: 870, damage: 1, convergence: 300,
    },
    hull: singleEngineHull(11.6, 5.6, 0.75),
  },
  /** Light and nimble, but fragile. Roughly A6M2 numbers. */
  zero: {
    name: 'Zero', mass: 2400, wingArea: 22.4, wingSpan: 12,
    tailArm: 5.7, tailArea: 4.5, finArea: 1.8,
    inertia: v3(6200, 10600, 5000),
    power: 700e3, staticThrust: 10800, cruise: 92, cruiseThrottle: 0.4, endurance: 5600, criticalAltitude: 4200,
    cd0: 0.0215, clMax: 1.5, aileronPower: 0.09, elevatorStiffening: 3300, aileronStiffening: 4300,
    wheels: { main: v3(1.75, -1.74, -0.75), tail: v3(0, -0.4, 4.7) }, propeller: { radius: 1.45, z: -3.14 },
    guns: {
      positions: [v3(-0.3, 0.5, -2), v3(0.3, 0.5, -2), v3(-2.4, -0.2, -1.2), v3(2.4, -0.2, -1.2)],
      roundsPerSecond: 11, roundsPerGun: 300, muzzleSpeed: 700, damage: 1.35, convergence: 250,
    },
    hull: singleEngineHull(12, 5.7, 0.5),
  },
  /** Dive bomber: steady, tough, slow, with one big bomb. Roughly SBD-3 numbers. */
  dauntless: {
    name: 'Dauntless', mass: 3650, wingArea: 30.2, wingSpan: 12.66,
    tailArm: 6.1, tailArea: 6.0, finArea: 2.5,
    inertia: v3(10800, 18500, 9000),
    power: 745e3, staticThrust: 12500, cruise: 92, cruiseThrottle: 0.76, endurance: 5000, criticalAltitude: 4000,
    cd0: 0.026, clMax: 1.5, aileronPower: 0.08, elevatorStiffening: 3900, aileronStiffening: 6500,
    wheels: { main: v3(1.55, -1.98, -0.8), tail: v3(0, -0.5, 5.2) }, propeller: { radius: 1.65, z: -3.39 },
    guns: {
      positions: [v3(-0.3, 0.5, -2), v3(0.3, 0.5, -2)],
      roundsPerSecond: 11, roundsPerGun: 360, muzzleSpeed: 870, damage: 1, convergence: 300,
    },
    bombs: { count: 1, mass: 450 }, hasDiveBrakes: true,
    turrets: [{ position: v3(0, 1.0, 1.9), facing: v3(0, 0.45, 0.89), arc: 0.45, roundsPerSecond: 16, muzzleSpeed: 820, damage: 0.28, range: 400 }],
    hull: singleEngineHull(12.66, 6.1, 0.8),
  },
  /** Torpedo bomber: big, slow and vulnerable, but one hit below the waterline is worth two bombs. Roughly TBD-1 numbers. */
  devastator: {
    name: 'Devastator', mass: 3500, wingArea: 37, wingSpan: 13.6,
    tailArm: 6.1, tailArea: 6.6, finArea: 3.3,
    inertia: v3(10800, 19500, 10500),
    power: 670e3, staticThrust: 12800, cruise: 74, cruiseThrottle: 0.77, endurance: 5400, criticalAltitude: 3000,
    cd0: 0.03, clMax: 1.5, aileronPower: 0.08, elevatorStiffening: 3500, aileronStiffening: 5500,
    wheels: { main: v3(1.75, -2.05, -0.8), tail: v3(0, -0.5, 5.2) }, propeller: { radius: 1.6, z: -3.39 },
    guns: {
      positions: [v3(0.3, 0.5, -2)],
      roundsPerSecond: 11, roundsPerGun: 500, muzzleSpeed: 870, damage: 0.6, convergence: 300,
    },
    bombs: { count: 1, mass: 900, torpedo: true },
    turrets: [{ position: v3(0, 1.0, 1.9), facing: v3(0, 0.45, 0.89), arc: 0.45, roundsPerSecond: 9, muzzleSpeed: 820, damage: 0.28, range: 350 }],
    hull: singleEngineHull(13.6, 6.1, 0.75),
  },
} satisfies Record<string, AircraftSpec>;
export type AircraftType = keyof typeof SPECS;
/** Anything without a bomb or torpedo is a fighter. */
export const isFighter = (type: AircraftType): boolean => !(SPECS[type] as AircraftSpec).bombs;
