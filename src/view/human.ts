import type { Command, Controller, Observation, SelfState } from '../sim/controller.ts';
import { type Vec3, clamp, cross, normalize, scale, add, v3 } from '../sim/math.ts';
import type { StickInput } from './joystick.ts';
import { stallSpeed } from '../sim/flight.ts';
import { turnTo } from '../sim/ships.ts';
import { flyByStick, steer } from '../bots/autopilot.ts';

/**
 * Mouse and keyboard flying. The mouse moves an aim point in the world and the same autopilot the bots use flies
 * the aircraft towards it; keys override individual axes. A joystick flies the aircraft itself.
 */
export class HumanPilot implements Controller {
  aim: Vec3 = v3(0, 0, -1);
  throttle = 1;
  fire = false;
  latest: Observation | null = null;
  /** Latest joystick reading, refreshed by the game every frame. */
  stick: StickInput | null = null;
  /** Whichever was moved last flies the aircraft. */
  source: 'mouse' | 'stick' = 'mouse';
  private leverAt: number | null = null;
  private mouseTravel = 0;
  readonly keys = new Set<string>();
  private dropRequested = false;
  private started = false;
  private down = false;
  private hook = false;
  private stopped = 0;

  private readonly startDown: boolean;
  /** `landing`: begin on approach, with gear, flaps and hook already down. */
  constructor(landing = false) { this.startDown = this.hook = landing; }

  look(dx: number, dy: number, sensitivity = 0.0016): void {
    if (this.source === 'stick') {
      // A nudge of the desk should not snatch control away from the stick.
      this.mouseTravel += Math.abs(dx) + Math.abs(dy);
      if (this.mouseTravel < 60) return;
      this.source = 'mouse';
    }
    const right = normalize(cross(this.aim, v3(0, 1, 0)));
    const up = cross(right, this.aim);
    this.aim = normalize(add(this.aim, add(scale(right, dx * sensitivity), scale(up, -dy * sensitivity))));
    // Keep clear of straight up and down, where left and right lose their meaning.
    if (Math.abs(this.aim.y) > 0.985) {
      const flat = Math.hypot(this.aim.x, this.aim.z), k = Math.sqrt(1 - 0.985 ** 2) / flat;
      this.aim = v3(this.aim.x * k, 0.985 * Math.sign(this.aim.y), this.aim.z * k);
    }
  }
  /** G: drop a bomb in the air; on deck, ride the lift down to the hangar or back up. */
  dropBomb(): void { this.dropRequested = true; }
  /** L: gear, flaps and hook, all together. */
  toggleLanding(): void {
    this.down = !this.down;
    this.hook = this.down;
  }

  update(obs: Observation): Command {
    const { self } = obs, onDeck = self.onDeck >= 0;
    if (!this.started) {
      this.aim = normalize({ ...self.forward, y: onDeck ? 0.04 : self.forward.y });
      this.throttle = onDeck ? 0 : self.throttle;
      this.down = onDeck || this.startDown;
      this.started = true;
    }
    this.latest = obs;
    const k = (code: string) => (this.keys.has(code) ? 1 : 0);
    if (self.below) {
      this.throttle = 0;
      this.hook = false;
      this.down = true;
      const raise = this.dropRequested && self.ready;
      if (raise) this.dropRequested = false;
      return { raise };
    }
    this.throttle = clamp(this.throttle + (k('ShiftLeft') + k('KeyR') - k('KeyF') - k('KeyZ')) * obs.dt * 0.8, 0, 1);
    let { pitch, roll, yaw } = onDeck ? this.steerOnDeck(self) : steer(self, this.aim, { maxG: 8 });
    let fire = this.fire || !!k('Space');
    if (k('KeyA') || k('KeyD')) { if (onDeck) yaw = k('KeyD') - k('KeyA'); else roll = k('KeyD') - k('KeyA'); }
    if (k('KeyW') || k('KeyS')) pitch = k('KeyS') - k('KeyW');
    if (k('KeyQ') || k('KeyE')) yaw = k('KeyE') - k('KeyQ');

    const stick = this.stick;
    if (stick) {
      if (Math.abs(stick.roll) + Math.abs(stick.pitch) + Math.abs(stick.yaw) > 0.03) { this.source = 'stick'; this.mouseTravel = 0; }
      // The lever takes over once it is moved, so a lever left at idle does not cut the engine at the start.
      if (stick.throttle !== null) {
        if (this.leverAt === null) this.leverAt = stick.throttle;
        if (Math.abs(stick.throttle - this.leverAt) > 0.03) { this.throttle = stick.throttle; this.leverAt = NaN; }
        if (Number.isNaN(this.leverAt)) this.throttle = stick.throttle;
      }
      fire ||= stick.held.has('fire');
    }
    if (stick && this.source === 'stick') {
      if (onDeck) {
        // Twist, or lean, to steer; hands off, it keeps rolling straight.
        const turn = Math.abs(stick.yaw) > Math.abs(stick.roll) ? stick.yaw : stick.roll;
        if (turn) { yaw = turn; this.aim = normalize({ ...self.forward, y: 0.04 }); }
        if (stick.pitch) pitch = stick.pitch;
      } else {
        ({ pitch, roll, yaw } = flyByStick(self, stick));
        this.aim = { ...self.forward };
      }
    }
    // Once the cable has stopped the aircraft, let go of it.
    this.stopped = self.hooked && this.throttle < 0.1 ? this.stopped + obs.dt : 0;
    if (this.stopped > 3.5) { this.hook = false; this.stopped = 0; }

    const asked = this.dropRequested;
    if (!onDeck) this.dropRequested = false;
    if (onDeck && this.throttle > 0.1) this.dropRequested = false;
    const base = { pitch, roll, yaw, throttle: this.throttle, fire, gear: this.down, flaps: this.down ? 1 : 0, hook: this.hook };
    return onDeck
      ? { ...base, stow: asked, brakes: !!k('KeyB') || !!stick?.held.has('brakes') || (this.throttle < 0.05 && !self.hooked) }
      : { ...base, drop: asked, brakes: !!k('KeyB') || !!stick?.held.has('brakes') };
  }

  /** On the deck the mouse steers with the rudder and tail wheel; the nose comes up by itself at flying speed. */
  private steerOnDeck(self: SelfState): { pitch: number; roll: number; yaw: number } {
    const heading = Math.atan2(self.forward.x, -self.forward.z), wanted = Math.atan2(this.aim.x, -this.aim.z);
    const flying = self.speed > stallSpeed(self.spec, 1.225, self.flaps, self.bombs * (self.spec.bombs?.mass ?? 0)) * 1.1;
    const nose = flying ? Math.max(0.17, this.aim.y) : 0.09;
    return {
      pitch: self.hooked || self.speed < 26 ? 0.3 : clamp((nose - self.forward.y) * 4 - self.omega.x * 1.2, -0.6, 0.8),
      roll: clamp(self.right.y * 2.5 + self.omega.z * 0.5, -1, 1),
      yaw: clamp(turnTo(heading, wanted) * 3 + self.omega.y * 1.5, -1, 1),
    };
  }
}
