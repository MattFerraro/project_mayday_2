import { atan2, cos, exp, sin } from './exact.ts';
import { type Quat, type Vec3, clamp, smoothstep, v3 } from './math.ts';
import type { AircraftSpec } from './specs.ts';

export const GRAVITY = 9.81;
export const airDensity = (altitude: number) => 1.225 * exp(-Math.max(0, altitude) / 9200);

/** Stick and throttle. pitch + pulls the nose up, roll + rolls right, yaw + swings the nose right. */
export interface Controls { pitch: number; roll: number; yaw: number; throttle: number }

export interface FlightState {
  position: Vec3;
  velocity: Vec3;
  rotation: Quat;
  /** Angular velocity in the body frame. */
  omega: Vec3;
  /** Actual surface positions, which lag the commanded ones. */
  surfaces: Controls;
  alpha: number;
  /** Load factor along the body up axis. */
  g: number;
  /** Carried stores, kg. */
  load: number;
  brakes: boolean;
}
/** Remaining effectiveness of each part, 0..1. */
export interface Effectiveness { engine: number; leftWing: number; rightWing: number; tail: number; controls: number }

const WING_INCIDENCE = 0.035;
const DOWNWASH = 0.4;
const DIHEDRAL = 0.07;
const WING_AC = -0.22; // wing lift acts slightly ahead of the CG; the tail provides the stability
const ELEVATOR_POWER = 0.22;
const RUDDER_POWER = 0.2;
const TAIL_SLOPE = 3.6;
const FIN_SLOPE = 2.8;

export const aspectRatio = (s: AircraftSpec) => (s.wingSpan * s.wingSpan) / s.wingArea;
export const wingSlope = (s: AircraftSpec) => (2 * Math.PI) / (1 + 2 / aspectRatio(s));
export const stallAlpha = (s: AircraftSpec) => s.clMax / wingSlope(s) - WING_INCIDENCE;
export const stallSpeed = (s: AircraftSpec, density = 1.225) =>
  Math.sqrt((2 * s.mass * GRAVITY) / (density * s.wingArea * s.clMax));
/** Steady-state stick needed per radian of angle of attack; used by the autopilot. */
export const stickPerAlpha = (s: AircraftSpec) => {
  const tail = s.tailArea * TAIL_SLOPE * s.tailArm;
  return (tail * (1 - DOWNWASH) + s.wingArea * wingSlope(s) * WING_AC) / (tail * ELEVATOR_POWER);
};
/** Angle of attack at which the aircraft flies hands-off. */
export const TRIM_ALPHA = 0.012;

function liftCoefficient(alpha: number, slope: number, clMax: number): number {
  const stall = clMax / slope;
  const separated = smoothstep(stall, stall + 0.12, Math.abs(alpha));
  return clamp(slope * alpha, -clMax, clMax) * (1 - separated) + 0.95 * sin(2 * alpha) * separated;
}

/**
 * Advance one aircraft by dt. Lift and drag are computed separately for four wing panels, the tailplane and
 * the fin, each using its own local airflow, so roll damping, spins and asymmetric damage fall out naturally.
 */
export function stepFlight(s: FlightState, spec: AircraftSpec, cmd: Controls, eff: Effectiveness, dt: number): void {
  const { rotation: q, velocity: vel, omega: w, surfaces: sf } = s;

  // Rotation matrix columns: right, up, back.
  const xx = q.x * q.x, yy = q.y * q.y, zz = q.z * q.z;
  const xy = q.x * q.y, xz = q.x * q.z, yz = q.y * q.z, wx = q.w * q.x, wy = q.w * q.y, wz = q.w * q.z;
  const rx = 1 - 2 * (yy + zz), ry = 2 * (xy + wz), rz = 2 * (xz - wy);
  const ux = 2 * (xy - wz), uy = 1 - 2 * (xx + zz), uz = 2 * (yz + wx);
  const bx = 2 * (xz + wy), by = 2 * (yz - wx), bz = 1 - 2 * (xx + yy);

  const vx = vel.x * rx + vel.y * ry + vel.z * rz;
  const vy = vel.x * ux + vel.y * uy + vel.z * uz;
  const vz = vel.x * bx + vel.y * by + vel.z * bz;
  const speed = Math.sqrt(vx * vx + vy * vy + vz * vz);
  const rho = airDensity(s.position.y);
  const dynamic = 0.5 * rho * speed * speed;

  // Surfaces follow the stick, limited by stick force at speed.
  const maxElevator = Math.min(1, spec.elevatorStiffening / Math.max(dynamic, 1));
  const maxAileron = Math.min(1, spec.aileronStiffening / Math.max(dynamic, 1));
  const lag = 1 - exp(-dt / 0.06);
  sf.pitch += (clamp(cmd.pitch, -maxElevator, maxElevator) * eff.controls - sf.pitch) * lag;
  sf.roll += (clamp(cmd.roll, -maxAileron, maxAileron) * eff.controls - sf.roll) * lag;
  sf.yaw += (clamp(cmd.yaw, -1, 1) * eff.controls - sf.yaw) * lag;
  sf.throttle += (clamp(cmd.throttle, 0, 1) - sf.throttle) * (1 - exp(-dt / 0.5));

  const mass = spec.mass + s.load;
  let fx = 0, fy = 0, fz = 0, mx = 0, my = 0, mz = 0;

  const slope = wingSlope(spec);
  const induced = 1 / (Math.PI * aspectRatio(spec) * 0.82);
  const alpha = atan2(-vy, -vz);

  /** One lifting surface at (px,py,pz) whose lift acts along (nx,ny,0). */
  const surface = (
    px: number, py: number, pz: number, nx: number, ny: number,
    area: number, incidence: number, clSlope: number, clMax: number,
  ) => {
    const lx = vx + w.y * pz - w.z * py;
    const ly = vy + w.z * px - w.x * pz;
    const lz = vz + w.x * py - w.y * px;
    const down = -(lx * nx + ly * ny);
    const fwd = -lz;
    const pressure = 0.5 * rho * (down * down + fwd * fwd) * area;
    if (pressure < 1e-6) return;
    const flow = atan2(down, fwd);
    const a = flow + incidence;
    const cl = liftCoefficient(a, clSlope, clMax);
    const sinA = sin(a);
    const beyond = smoothstep(clMax / clSlope, clMax / clSlope + 0.15, Math.abs(a));
    const cd = induced * cl * cl + beyond * 1.4 * sinA * sinA;
    const c = cos(flow), sn = sin(flow);
    const alongNormal = pressure * (cl * c + cd * sn);
    const alongForward = pressure * (cl * sn - cd * c);
    const ex = nx * alongNormal, ey = ny * alongNormal, ez = -alongForward;
    fx += ex; fy += ey; fz += ez;
    mx += py * ez - pz * ey;
    my += pz * ex - px * ez;
    mz += px * ey - py * ex;
  };

  const panel = spec.wingArea / 4;
  const inner = spec.wingSpan * 0.16, outer = spec.wingSpan * 0.36;
  const cosD = cos(DIHEDRAL), sinD = sin(DIHEDRAL);
  const ail = sf.roll * spec.aileronPower;
  const left = panel * (0.7 + 0.3 * eff.leftWing), right = panel * (0.7 + 0.3 * eff.rightWing);
  surface(-inner, 0, WING_AC, sinD, cosD, left, WING_INCIDENCE, slope, spec.clMax);
  surface(inner, 0, WING_AC, -sinD, cosD, right, WING_INCIDENCE, slope, spec.clMax);
  // Washout: the tips fly at slightly lower incidence so they stall last.
  surface(-outer, 0, WING_AC, sinD, cosD, left, WING_INCIDENCE - 0.012 + ail, slope, spec.clMax);
  surface(outer, 0, WING_AC, -sinD, cosD, right, WING_INCIDENCE - 0.012 - ail, slope, spec.clMax);

  const tail = 0.3 + 0.7 * eff.tail;
  const wash = DOWNWASH * clamp(alpha + WING_INCIDENCE, -0.35, 0.35);
  // Tail incidence that balances the wing at TRIM_ALPHA.
  const trim =
    (-WING_AC * spec.wingArea * slope * (TRIM_ALPHA + WING_INCIDENCE)) / (spec.tailArea * TAIL_SLOPE * spec.tailArm) -
    TRIM_ALPHA + DOWNWASH * (TRIM_ALPHA + WING_INCIDENCE);
  surface(0, 0, spec.tailArm, 0, 1, spec.tailArea * tail, trim - wash - sf.pitch * ELEVATOR_POWER, TAIL_SLOPE, 1.1);
  surface(0, 0.6, spec.tailArm, 1, 0, spec.finArea * tail, -sf.yaw * RUDDER_POWER, FIN_SLOPE, 1.0);

  // Airframe drag along the airflow, plus side force from the fuselage.
  const damageDrag = 1 + 0.5 * (3 - eff.leftWing - eff.rightWing - eff.tail);
  const parasite = 0.5 * rho * speed * spec.wingArea * (spec.cd0 * damageDrag + s.load * 1e-5 + (s.brakes ? 0.075 : 0));
  fx -= vx * parasite + 0.5 * rho * speed * vx * spec.wingArea * 0.25;
  fy -= vy * parasite;
  fz -= vz * parasite;

  const altitudePower = Math.min(1, rho / airDensity(spec.criticalAltitude));
  const thrust = Math.min(spec.staticThrust, (0.8 * spec.power) / Math.max(speed, 1));
  fz -= thrust * altitudePower * sf.throttle * eff.engine;

  s.alpha = alpha;
  s.g = fy / (mass * GRAVITY);

  vel.x += ((fx * rx + fy * ux + fz * bx) / mass) * dt;
  vel.y += ((fx * ry + fy * uy + fz * by) / mass - GRAVITY) * dt;
  vel.z += ((fx * rz + fy * uz + fz * bz) / mass) * dt;
  s.position.x += vel.x * dt;
  s.position.y += vel.y * dt;
  s.position.z += vel.z * dt;

  // Euler's equations, in the body frame.
  const I = spec.inertia;
  const ax = (mx - (I.z - I.y) * w.y * w.z) / I.x;
  const ay = (my - (I.x - I.z) * w.z * w.x) / I.y;
  const az = (mz - (I.y - I.x) * w.x * w.y) / I.z;
  w.x = clamp(w.x + ax * dt, -8, 8);
  w.y = clamp(w.y + ay * dt, -8, 8);
  w.z = clamp(w.z + az * dt, -8, 8);

  const h = dt / 2;
  const qx = q.x + (q.w * w.x + q.y * w.z - q.z * w.y) * h;
  const qy = q.y + (q.w * w.y + q.z * w.x - q.x * w.z) * h;
  const qz = q.z + (q.w * w.z + q.x * w.y - q.y * w.x) * h;
  const qw = q.w - (q.x * w.x + q.y * w.y + q.z * w.z) * h;
  const n = 1 / Math.sqrt(qx * qx + qy * qy + qz * qz + qw * qw);
  q.x = qx * n; q.y = qy * n; q.z = qz * n; q.w = qw * n;
}

export const levelFlight = (position: Vec3, rotation: Quat, velocity: Vec3): FlightState => ({
  position: { ...position }, velocity: { ...velocity }, rotation: { ...rotation }, omega: v3(),
  surfaces: { pitch: 0, roll: 0, yaw: 0, throttle: 0.8 }, alpha: 0, g: 1, load: 0, brakes: false,
});
