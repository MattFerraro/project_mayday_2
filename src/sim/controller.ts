import type { Quat, Vec3 } from './math.ts';
import type { AircraftSpec, AircraftType, Component } from './specs.ts';
import type { ShipSpec, ShipType } from './ships.ts';

export type Team = 'red' | 'blue';

/** From headquarters rather than from an aircraft. */
export const HQ = -1;
/** A radio message. The body can be any small JSON value: what it means is up to whoever wrote the pilots and staff. */
export interface RadioMessage { from: number; time: number; body: unknown }
export interface Transmission { /** An aircraft id, HQ, or everyone on the team. */ to: number | 'all'; body: unknown }
export const RADIO = { /** Characters of JSON. */ limit: 900, delay: 2, /** Least time between messages from one aircraft. */ interval: 2 };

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
  /** Wheel brakes on deck; dive brakes in the air, on aircraft that have them. */
  brakes?: boolean;
  gear?: boolean;
  /** 0 up .. 1 fully down. */
  flaps?: number;
  hook?: boolean;
  /** While stopped on a carrier's lift: go down to the hangar to repair, refuel and rearm. */
  stow?: boolean;
  /** While in the hangar and ready: come back up. Whoever is on the lift at the time gets hurt, so look first. */
  raise?: boolean;
  radio?: Transmission;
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
  /** Id of the ship whose deck it is standing on, or -1. */
  onDeck: number;
}

/** Your own ships are always known. Enemy ships appear only when this aircraft can see them. */
export interface ShipContact {
  id: number;
  team: Team;
  type: ShipType;
  position: Vec3;
  velocity: Vec3;
  range: number;
  health: number;
  rotation: Quat;
  /** Compass heading, radians clockwise from north (-z). */
  heading: number;
  spec: ShipSpec;
  /** Craters in the flight deck, in the ship's frame. */
  holes: { x: number; z: number }[];
  /** Anti-aircraft guns still working, and how many it was built with. */
  guns: { working: number; total: number };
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
  /** Speed through the air. */
  speed: number;
  /** Velocity through the air, that is, `velocity` minus the wind. */
  airVelocity: Vec3;
  altitude: number;
  /** Angle of attack, radians. */
  alpha: number;
  g: number;
  throttle: number;
  rounds: number;
  bombs: number;
  /** Seconds of flight left at cruising power. */
  endurance: number;
  /** Condition of each component, 1 = undamaged, 0 = gone. */
  health: Record<Component, number>;
  burning: boolean;
  gear: number;
  flaps: number;
  hook: number;
  /** Id of the ship whose deck the wheels are on, or -1. */
  onDeck: number;
  /** An arrestor cable is holding the hook. */
  hooked: boolean;
  /** In a carrier's hangar. */
  below: boolean;
  /** When below: whether repairs and rearming are finished. */
  ready: boolean;
}

export interface Observation {
  time: number;
  /** Seconds since this controller was last called. */
  dt: number;
  self: SelfState;
  /** The nearest visible aircraft (up to 12 friends and 20 enemies), nearest first. */
  contacts: Contact[];
  /** Messages received since the last call. */
  radio: RadioMessage[];
  /** Own ships, and any enemy ships in sight, nearest first. */
  ships: ShipContact[];
  /** Where the air is going, metres per second. */
  wind: Vec3;
  /** Radius of the battle area around the origin. */
  arenaRadius: number;
}

/** The pilot of one aircraft. A fresh instance is created for every aircraft in every match. */
export interface Controller {
  update(obs: Observation): Command;
}
export type ControllerFactory = (info: { id: number; team: Team; type: AircraftType; random: () => number }) => Controller;

/** What a team's captain sees when deciding where its ships should steer. */
export interface CaptainView {
  time: number;
  wind: Vec3;
  ships: ShipContact[];
  aircraft: { id: number; position: Vec3; velocity: Vec3; onDeck: number; below: boolean; gear: number }[];
}
/** Called once a second. Returns the ordered heading for each ship id; ships not mentioned keep their last order. */
export type Captain = (view: CaptainView) => Record<number, number>;

export interface OwnAircraft {
  id: number; type: AircraftType; position: Vec3; velocity: Vec3; onDeck: number; below: boolean; ready: boolean;
  gear: number; rounds: number; bombs: number; endurance: number; /** Worst component, 0..1. */ condition: number;
}
/** What a team's headquarters knows. Everything about the enemy comes by radio, radar or lookout. */
export interface HeadquartersView {
  time: number;
  wind: Vec3;
  /** Own ships afloat. */
  ships: ShipContact[];
  /** Enemy ships in sight of our own ships. */
  sighted: ShipContact[];
  aircraft: OwnAircraft[];
  /** Enemy aircraft on radar: rough positions only, and nothing that flies low. */
  radar: { x: number; z: number }[];
  radio: RadioMessage[];
}
export interface HeadquartersCommand { /** Ordered heading by ship id. */ helm?: Record<number, number>; radio?: Transmission[] }
/** Runs a team from its flagship. Called once a second. */
export interface Headquarters { update(view: HeadquartersView): HeadquartersCommand }
