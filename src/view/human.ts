import type { Command, Controller, Observation } from '../sim/controller.ts';
import { type Vec3, clamp, cross, normalize, scale, add, v3 } from '../sim/math.ts';
import { steer } from '../bots/autopilot.ts';

/**
 * Mouse and keyboard flying. The mouse moves an aim point in the world and the same autopilot the bots use flies
 * the aircraft towards it; keys override individual axes. A gamepad flies the stick directly.
 */
export class HumanPilot implements Controller {
  aim: Vec3 = v3(0, 0, -1);
  throttle = 1;
  fire = false;
  latest: Observation | null = null;
  readonly keys = new Set<string>();
  private dropRequested = false;
  private started = false;

  look(dx: number, dy: number, sensitivity = 0.0016): void {
    const right = normalize(cross(this.aim, v3(0, 1, 0)));
    const up = cross(right, this.aim);
    this.aim = normalize(add(this.aim, add(scale(right, dx * sensitivity), scale(up, -dy * sensitivity))));
    // Keep clear of straight up and down, where left and right lose their meaning.
    if (Math.abs(this.aim.y) > 0.985) {
      const flat = Math.hypot(this.aim.x, this.aim.z), k = Math.sqrt(1 - 0.985 ** 2) / flat;
      this.aim = v3(this.aim.x * k, 0.985 * Math.sign(this.aim.y), this.aim.z * k);
    }
  }
  dropBomb(): void { this.dropRequested = true; }

  update(obs: Observation): Command {
    if (!this.started) { this.aim = { ...obs.self.forward }; this.started = true; }
    this.latest = obs;
    const k = (code: string) => (this.keys.has(code) ? 1 : 0);
    this.throttle = clamp(this.throttle + (k('ShiftLeft') + k('KeyR') - k('KeyF') - k('KeyZ')) * obs.dt * 0.8, 0, 1);
    const auto = steer(obs.self, this.aim, { maxG: 8 });
    let { pitch, roll, yaw } = auto;
    let fire = this.fire || !!k('Space');
    if (k('KeyA') || k('KeyD')) roll = k('KeyD') - k('KeyA');
    if (k('KeyW') || k('KeyS')) pitch = k('KeyS') - k('KeyW');
    if (k('KeyQ') || k('KeyE')) yaw = k('KeyE') - k('KeyQ');

    const pad = typeof navigator !== 'undefined' ? navigator.getGamepads?.().find((g) => g && g.axes.length >= 2) : null;
    if (pad) {
      const axis = (i: number) => { const a = pad.axes[i] ?? 0; return Math.abs(a) < 0.12 ? 0 : a; };
      const used = axis(0) || axis(1) || axis(2);
      if (used) { roll = axis(0); pitch = axis(1); yaw = axis(2); this.aim = { ...obs.self.forward }; }
      fire ||= !!pad.buttons[7]?.pressed || !!pad.buttons[0]?.pressed;
      this.throttle = clamp(this.throttle + ((pad.buttons[5]?.value ?? 0) - (pad.buttons[4]?.value ?? 0)) * obs.dt, 0, 1);
      if (pad.buttons[1]?.pressed) this.dropRequested = true;
    }
    const drop = this.dropRequested;
    this.dropRequested = false;
    return { pitch, roll, yaw, throttle: this.throttle, fire, drop, brakes: !!k('KeyB') };
  }
}
