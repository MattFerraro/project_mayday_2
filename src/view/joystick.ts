/** Reading real joysticks: which axis does what, where it rests, how far it travels, and what each button is for. */

export interface AxisMap { axis: number; /** Raw readings at rest and at each end: low = left / forward / idle. */ rest: number; low: number; high: number }
export const ACTIONS = { fire: 'Fire', drop: 'Drop bomb, or use the lift', landing: 'Gear, flaps and hook', view: 'Change view', brakes: 'Brakes', behind: 'Look behind' } as const;
export type Action = keyof typeof ACTIONS;
export interface Profile {
  roll: AxisMap; pitch: AxisMap; yaw: AxisMap | null; throttle: AxisMap | null;
  /** Fraction of travel around the centre to ignore. */
  dead: number;
  buttons: Partial<Record<Action, number>>;
}
export interface StickInput { roll: number; pitch: number; yaw: number; throttle: number | null; held: Set<Action>; /** Hat direction in radians clockwise from forward, or null. */ hat: number | null }

const centred = (axis: number, rest = 0): AxisMap => ({ axis, rest, low: -1, high: 1 });
/** Raider FX Advanced by InterAct, which calls itself "Interact Gaming Device", 05fd:3300. Browsers number axes by HID usage: X 0, Y 1, Rz 5, then the throttle. Twist rests at 111/255. */
const RAIDER: Profile = {
  roll: centred(0), pitch: centred(1), yaw: centred(5, -0.129), throttle: { axis: 6, rest: 1, low: 1, high: -1 },
  dead: 0.04, buttons: { fire: 0, drop: 1, landing: 2, view: 3, brakes: 4, behind: 5 },
};
const GENERIC: Profile = {
  roll: centred(0), pitch: centred(1), yaw: null, throttle: null, dead: 0.1, buttons: { fire: 0, drop: 1, landing: 2, view: 3, brakes: 4, behind: 5 },
};
/** Pads with the standard layout: sticks, triggers and shoulders. */
const STANDARD: Profile = { ...GENERIC, yaw: centred(2), buttons: { fire: 7, drop: 0, landing: 3, view: 2, brakes: 6, behind: 11 } };

/** Raw reading to -1..1, with the dead zone removed and the middle softened for fine aiming. */
export function shape(raw: number, m: AxisMap, dead: number): number {
  const towardsHigh = (raw - m.rest) * (m.high - m.rest) > 0;
  const end = towardsHigh ? m.high : m.low;
  const travel = Math.min(1, Math.abs((raw - m.rest) / (end - m.rest || 1)));
  if (travel <= dead) return 0;
  const x = (travel - dead) / (1 - dead);
  return (towardsHigh ? 1 : -1) * (0.55 * x + 0.45 * x * x * x);
}
export const lever = (raw: number, m: AxisMap): number => Math.max(0, Math.min(1, ((raw - m.low) / (m.high - m.low || 1)) * 1.04 - 0.02));
/** A hat reports eight steps from -1 (forward) clockwise to 1, and something outside that range when let go. */
export const hatAngle = (raw: number): number | null => (Math.abs(raw) > 1.05 ? null : (Math.round((raw + 1) * 3.5) * Math.PI) / 4);

const isRaider = (pad: Gamepad) => /05fd.*3300|5fd-3300/i.test(pad.id);
export const padName = (pad: Gamepad): string => (isRaider(pad) ? 'Raider FX Advanced' : pad.id.replace(/\s*\(.*\)/, ''));
const key = (id: string) => `mayday.joystick.${id}`;
export function loadProfile(pad: Gamepad): Profile {
  try {
    const saved = localStorage.getItem(key(pad.id));
    if (saved) return JSON.parse(saved) as Profile;
  } catch { /* private browsing, or something unreadable: use the defaults */ }
  if (isRaider(pad)) return RAIDER;
  return pad.mapping === 'standard' ? STANDARD : GENERIC;
}
export function saveProfile(pad: Gamepad, p: Profile): void { try { localStorage.setItem(key(pad.id), JSON.stringify(p)); } catch { /* it will last until the page closes */ } }

export const findPad = (): Gamepad | null => navigator.getGamepads?.().find((g) => g && g.connected && g.axes.length >= 2) ?? null;

export class Joystick {
  private profile: Profile | null = null;
  private id = '';
  /** The hat's axis: at rest it reads outside the normal range. */
  private hat = -1;
  forget(): void { this.id = ''; }
  read(): StickInput | null {
    const pad = findPad();
    if (!pad) return null;
    if (pad.id !== this.id || !this.profile) { this.id = pad.id; this.profile = loadProfile(pad); this.hat = -1; }
    const p = this.profile, at = (m: AxisMap | null) => (m && pad.axes[m.axis] !== undefined ? shape(pad.axes[m.axis], m, p.dead) : 0);
    if (this.hat < 0) this.hat = pad.axes.findIndex((v) => Math.abs(v) > 1.05);
    const held = new Set<Action>();
    for (const [action, i] of Object.entries(p.buttons)) if (pad.buttons[i]?.pressed) held.add(action as Action);
    return {
      roll: at(p.roll), pitch: at(p.pitch), yaw: at(p.yaw), throttle: p.throttle ? lever(pad.axes[p.throttle.axis] ?? p.throttle.low, p.throttle) : null,
      held, hat: this.hat >= 0 ? hatAngle(pad.axes[this.hat]) : null,
    };
  }
}

// ---------------------------------------------------------------------------------------------- setup

type Step =
  | { kind: 'rest'; ask: string }
  | { kind: 'sweep'; what: 'roll' | 'pitch' | 'yaw' | 'throttle'; ask: string; optional?: boolean }
  | { kind: 'button'; what: Action; ask: string; optional?: boolean };
const STEPS: Step[] = [
  { kind: 'rest', ask: 'Let go of the stick' },
  { kind: 'sweep', what: 'roll', ask: 'Push the stick all the way left, then all the way right' },
  { kind: 'sweep', what: 'pitch', ask: 'Push the stick all the way forward, then all the way back' },
  { kind: 'sweep', what: 'yaw', ask: 'Twist the stick all the way left, then all the way right', optional: true },
  { kind: 'sweep', what: 'throttle', ask: 'Move the throttle to idle, then to full power', optional: true },
  { kind: 'rest', ask: 'Let go again, to see how well it centres' },
  ...(Object.keys(ACTIONS) as Action[]).map((what): Step => ({ kind: 'button', what, ask: `Press a button for: ${ACTIONS[what]}`, optional: what !== 'fire' })),
];

/** Works out a stick's layout by watching it move. Feed it readings; it decides when each step is done. */
export class Calibration {
  index = 0;
  readonly profile: Profile = { roll: centred(0), pitch: centred(1), yaw: null, throttle: null, dead: 0.04, buttons: {} };
  /** Peak-to-peak noise and centring error found, as fractions of full travel. */
  jitter = 0;
  centring = 0;
  private since = 0;
  private low: number[] = [];
  private high: number[] = [];
  private rest: number[] = [];
  private ignored = new Set<number>();
  private heldAt: { value: number; time: number; axis: number } | null = null;
  private pressed = new Set<number>();

  get step(): Step | null { return STEPS[this.index] ?? null; }
  get total(): number { return STEPS.length; }
  skip(): void { this.next(); }
  private next(): void { this.index++; this.since = 0; this.low = []; this.high = []; this.heldAt = null; }

  feed(time: number, axes: readonly number[], buttons: readonly boolean[]): void {
    const step = this.step;
    if (!step) return;
    if (!this.low.length) { this.since = time; this.low = [...axes]; this.high = [...axes]; }
    axes.forEach((v, i) => { this.low[i] = Math.min(this.low[i], v); this.high[i] = Math.max(this.high[i], v); });

    // Someone who paused part way earlier may show more travel later: keep widening what is already mapped.
    for (const m of [this.profile.roll, this.profile.pitch, this.profile.yaw, this.profile.throttle]) {
      if (!m || !this.ignored.has(m.axis)) continue;
      const v = axes[m.axis], up = m.high > m.low;
      if (up ? v > m.high : v < m.high) m.high = v;
      if (up ? v < m.low : v > m.low) { if (m.rest === m.low) m.rest = v; m.low = v; }
    }

    if (step.kind === 'rest') {
      // Something still moving: start this step again. The throttle stays wherever it was left.
      const stickAxes = axes.map((_, i) => i).filter((i) => i !== this.profile.throttle?.axis);
      const spread = Math.max(...stickAxes.map((i) => this.high[i] - this.low[i]));
      if (spread > 0.06) { this.low = []; return; }
      if (time - this.since < 1.2) return;
      this.jitter = Math.max(this.jitter, spread / 2);
      const middle = axes.map((_, i) => (this.low[i] + this.high[i]) / 2);
      if (!this.rest.length) {
        this.rest = middle;
        middle.forEach((v, i) => { if (Math.abs(v) > 1.05) this.ignored.add(i); }); // hats
      } else {
        for (const m of [this.profile.roll, this.profile.pitch, this.profile.yaw])
          if (m) { this.centring = Math.max(this.centring, Math.abs(middle[m.axis] - m.rest)); m.rest = (m.rest + middle[m.axis]) / 2; }
        this.profile.dead = Math.min(0.15, Math.max(0.03, this.centring * 0.75 + this.jitter + 0.015));
      }
      this.next();
    } else if (step.kind === 'sweep') {
      // The axis that has moved furthest is the one; the second end is wherever it is now being held.
      let axis = -1;
      axes.forEach((_, i) => { if (!this.ignored.has(i) && (axis < 0 || this.high[i] - this.low[i] > this.high[axis] - this.low[axis])) axis = i; });
      if (axis < 0 || this.high[axis] - this.low[axis] < 1.0) return;
      const v = axes[axis], atHigh = this.high[axis] - v < 0.1, atLow = v - this.low[axis] < 0.1;
      // Both ends must have been visited, one on each side of the resting point (a throttle has none).
      const centre = this.rest[axis] ?? 0, both = step.what === 'throttle' || (this.high[axis] - centre > 0.4 && centre - this.low[axis] > 0.4);
      if (!both || !(atHigh || atLow)) { this.heldAt = null; return; }
      if (!this.heldAt || this.heldAt.axis !== axis || Math.abs(this.heldAt.value - v) > 0.08) { this.heldAt = { value: v, time, axis }; return; }
      if (time - this.heldAt.time < 0.3) return;
      const [low, high] = atHigh ? [this.low[axis], this.high[axis]] : [this.high[axis], this.low[axis]];
      this.profile[step.what] = { axis, rest: step.what === 'throttle' ? low : centre, low, high };
      this.ignored.add(axis);
      this.next();
    } else {
      const down = buttons.findIndex((b, i) => b && !this.pressed.has(i) && !Object.values(this.profile.buttons).includes(i));
      this.pressed = new Set(buttons.flatMap((b, i) => (b ? [i] : [])));
      if (down < 0) return;
      this.profile.buttons[step.what] = down;
      this.next();
    }
  }
}

/** The setup screen: live readings on one side, instructions on the other. */
export class JoystickSetup {
  private calibration: Calibration | null = null;
  private readonly root: HTMLElement;
  private readonly done: () => void;
  private pad: Gamepad | null = null;
  constructor(root: HTMLElement, done: () => void) {
    this.root = root;
    this.done = done;
    root.querySelector('[data-do=skip]')!.addEventListener('click', () => this.calibration?.skip());
    root.querySelector('[data-do=again]')!.addEventListener('click', () => { this.calibration = new Calibration(); });
    root.querySelector('[data-do=close]')!.addEventListener('click', () => this.close());
  }
  get open(): boolean { return !this.root.hidden; }
  show(): void { this.root.hidden = false; this.calibration = new Calibration(); }
  close(): void { this.root.hidden = true; this.calibration = null; this.done(); }

  frame(time: number): void {
    if (!this.open) return;
    const pad = (this.pad = findPad()), c = this.calibration!;
    const text = (name: string, value: string) => { const e = this.root.querySelector(`[data-show=${name}]`)!; if (e.textContent !== value) e.textContent = value; };
    const before = c.step;
    if (pad) c.feed(time, pad.axes, pad.buttons.map((b) => b.pressed));
    const step = c.step;
    text('name', pad ? padName(pad) : 'No joystick yet');
    text('ask', !pad ? 'Plug it in, then press any of its buttons' : step ? step.ask : 'All set');
    text('progress', pad && step ? `Step ${c.index + 1} of ${c.total}` : '');
    (this.root.querySelector('[data-do=skip]') as HTMLElement).hidden = !(pad && step && 'optional' in step && step.optional);
    if (pad && before && !step) saveProfile(pad, c.profile);
    text('result', pad && !step
      ? `Travel is mapped, the centre repeats to within ${(c.centring * 50).toFixed(1)}%, and jitter is ${(c.jitter * 100).toFixed(1)}%. The dead zone is ${(c.profile.dead * 100).toFixed(0)}%.` : '');
    this.meters(c);
  }

  private meters(c: Calibration): void {
    const canvas = this.root.querySelector('canvas')!, ratio = Math.min(devicePixelRatio, 2), w = canvas.clientWidth, h = canvas.clientHeight;
    if (canvas.width !== w * ratio) { canvas.width = w * ratio; canvas.height = h * ratio; }
    const g = canvas.getContext('2d')!;
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    g.clearRect(0, 0, w, h);
    const pad = this.pad;
    if (!pad) return;
    g.font = '600 15px "Avenir Next Condensed", "Arial Narrow", sans-serif';
    const p = c.profile, name = (i: number) => (['roll', 'pitch', 'yaw', 'throttle'] as const).find((k) => p[k]?.axis === i && c.index > { roll: 1, pitch: 2, yaw: 3, throttle: 4 }[k]);
    let y = 14;
    pad.axes.forEach((v, i) => {
      const moving = Math.abs(v) > 0.002 || name(i);
      if (!moving && pad.axes.length > 6) return;
      g.fillStyle = 'rgba(243,239,226,.85)';
      g.fillText(name(i) ?? `axis ${i}`, 0, y + 5);
      g.fillStyle = 'rgba(243,239,226,.18)';
      g.fillRect(74, y - 4, w - 134, 8);
      const x = 74 + ((Math.max(-1, Math.min(1, v)) + 1) / 2) * (w - 134);
      g.fillStyle = '#ffd36b';
      g.fillRect(x - 3, y - 8, 6, 16);
      g.fillStyle = 'rgba(243,239,226,.85)';
      g.fillText(v.toFixed(2), w - 48, y + 5);
      y += 28;
    });
    y += 8;
    pad.buttons.forEach((b, i) => {
      const x = 14 + (i % 10) * 34, yy = y + Math.floor(i / 10) * 34;
      g.beginPath(); g.arc(x, yy, 13, 0, 7);
      g.fillStyle = b.pressed ? '#ffd36b' : 'rgba(243,239,226,.18)';
      g.fill();
      g.fillStyle = b.pressed ? '#0d2033' : '#f3efe2';
      g.textAlign = 'center'; g.fillText(String(i + 1), x, yy + 5); g.textAlign = 'left';
    });
  }
}
