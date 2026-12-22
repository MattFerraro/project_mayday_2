import type { Quat, Vec3 } from './math.ts';
import type { AircraftSpec, AircraftType, Component } from './specs.ts';
import type { ShipType } from './ships.ts';

export type Team = 'red' | 'blue';

/** What a controller returns. Omitted fields keep their previous value. */
export interface Command {
  /** -1 push .. +1 pull */
  pitch?: number;
  /** -1 left .. +1 right */
  roll?: number;
  /** -1 nose left .. +1 nose right */
  yaw?: number;
  /** 0 .. 1 */
  throttle?: number;
  fire?: boolean;
  /** Release one bomb. */
  drop?: boolean;
  /** Dive brakes, on aircraft that have them. */
  brakes?: boolean;
}

/** Another aircraft that this one can currently see. */
export interface Contact {
  id: number;
  team: Team;
  type: AircraftType;
  position: Vec3;
  velocity: Vec3;
  forward: Vec3;
  up: Vec3;
  range: number;
}

/** Ships are big and slow, so they can be seen from anywhere in the battle area. */
export interface ShipContact {
  id: number;
  team: Team;
  type: ShipType;
  position: Vec3;
  velocity: Vec3;
  range: number;
  health: number;
}

export interface SelfState {
  id: number;
  team: Team;
  type: AircraftType;
  spec: AircraftSpec;
  position: Vec3;
  velocity: Vec3;
  rotation: Quat;
  forward: Vec3;
  up: Vec3;
  right: Vec3;
  /** Body-frame angular velocity: x pitch up, y yaw left, z roll left. */
  omega: Vec3;
  speed: number;
  altitude: number;
  /** Angle of attack, radians. */
  alpha: number;
  g: number;
  throttle: number;
  rounds: number;
  bombs: number;
  /** Condition of each component, 1 = undamaged, 0 = gone. */
  health: Record<Component, number>;
  burning: boolean;
}

export interface Observation {
  time: number;
  /** Seconds since this controller was last called. */
  dt: number;
  self: SelfState;
  /** The nearest visible aircraft (up to 12 friends and 20 enemies), nearest first. */
  contacts: Contact[];
  /** All ships still afloat, nearest first. */
  ships: ShipContact[];
  /** Radius of the battle area around the origin. */
  arenaRadius: number;
}

/** The pilot of one aircraft. A fresh instance is created for every aircraft in every match. */
export interface Controller {
  update(obs: Observation): Command;
}
export type ControllerFactory = (info: { id: number; team: Team; type: AircraftType; random: () => number }) => Controller;
