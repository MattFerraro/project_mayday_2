import type { World } from '../sim/world.ts';
import * as THREE from 'three';

const MUSIC = 'mayday.music';

/** Background music, if there is a file for it (public/music/war_theme.mp3, which is not in the repository). */
export class Music {
  private readonly track = new Audio(`${import.meta.env.BASE_URL}music/war_theme.mp3`);
  private wanted = localStorage.getItem(MUSIC) !== 'off';
  private silenced = false;
  constructor() {
    this.track.loop = true;
    this.track.volume = 0.32;
    // Browsers only allow sound after the first click or key press.
    const first = () => { this.play(); removeEventListener('pointerdown', first); removeEventListener('keydown', first); };
    addEventListener('pointerdown', first);
    addEventListener('keydown', first);
  }
  get playing(): boolean { return !this.track.paused; }
  private play(): void { if (this.wanted && !this.silenced) void this.track.play().catch(() => { /* no such file, or not allowed yet */ }); }
  /** Turn the music on or off, and remember the choice. */
  toggle(): void {
    this.wanted = !this.wanted;
    localStorage.setItem(MUSIC, this.wanted ? 'on' : 'off');
    if (this.wanted) this.play(); else this.track.pause();
  }
  /** Follows the general mute, without changing the choice above. */
  silence(on: boolean): void { this.silenced = on; if (on) this.track.pause(); else this.play(); }
}

/** Small synthesised soundscape: engine, wind, guns and explosions. */
export class Sound {
  private context: AudioContext | null = null;
  private master!: GainNode;
  private noise!: AudioBuffer;
  private engine!: { a: OscillatorNode; b: OscillatorNode; gain: GainNode };
  private wind!: { filter: BiquadFilterNode; gain: GainNode };
  private lastGun = 0;
  muted = false;

  /** Browsers only allow audio after a click. */
  start(): void {
    if (this.context) { void this.context.resume(); return; }
    const c = (this.context = new AudioContext());
    this.master = c.createGain();
    this.master.gain.value = 0.5;
    this.master.connect(c.destination);
    this.noise = c.createBuffer(1, c.sampleRate * 2, c.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    const low = c.createBiquadFilter();
    low.type = 'lowpass';
    low.frequency.value = 420;
    const gain = c.createGain();
    gain.gain.value = 0;
    const osc = (type: OscillatorType) => { const o = c.createOscillator(); o.type = type; o.connect(low); o.start(); return o; };
    low.connect(gain).connect(this.master);
    this.engine = { a: osc('sawtooth'), b: osc('square'), gain };
    const source = c.createBufferSource(), filter = c.createBiquadFilter(), windGain = c.createGain();
    source.buffer = this.noise;
    source.loop = true;
    filter.type = 'bandpass';
    filter.Q.value = 0.6;
    windGain.gain.value = 0;
    source.connect(filter).connect(windGain).connect(this.master);
    source.start();
    this.wind = { filter, gain: windGain };
  }
  toggle(): void { this.muted = !this.muted; if (this.context) this.master.gain.value = this.muted ? 0 : 0.5; }

  private burst(volume: number, frequency: number, length: number): void {
    const c = this.context!, s = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain(), t = c.currentTime;
    s.buffer = this.noise;
    f.type = 'lowpass';
    f.frequency.setValueAtTime(frequency, t);
    f.frequency.exponentialRampToValueAtTime(frequency * 0.15 + 30, t + length);
    g.gain.setValueAtTime(volume, t);
    g.gain.exponentialRampToValueAtTime(0.0008, t + length);
    s.connect(f).connect(g).connect(this.master);
    s.start(t, Math.random(), length);
  }

  /** Continuous sounds, once per frame. */
  frame(world: World, focus: number, running: boolean): void {
    if (!this.context) return;
    const t = this.context.currentTime, a = world.aircraft[focus];
    const on = running && a && a.status !== 'gone';
    const speed = on ? Math.hypot(a.velocity.x, a.velocity.y, a.velocity.z) : 0;
    const power = on && a.status === 'alive' && a.health.engine > 0 ? 0.35 + 0.65 * a.surfaces.throttle : 0;
    const pitch = 34 + 26 * power + speed * 0.05;
    this.engine.a.frequency.setTargetAtTime(pitch * 2, t, 0.1);
    this.engine.b.frequency.setTargetAtTime(pitch * 1.007, t, 0.1);
    this.engine.gain.gain.setTargetAtTime(power * 0.16, t, 0.1);
    this.wind.filter.frequency.setTargetAtTime(250 + speed * 5, t, 0.1);
    this.wind.gain.gain.setTargetAtTime(Math.min(0.25, (speed / 200) ** 2 * 0.35), t, 0.1);
  }
  /** One-off sounds from the latest tick. */
  events(world: World, ears: THREE.Vector3): void {
    if (!this.context || this.muted) return;
    for (const e of world.events) {
      if (!('position' in e) && e.kind !== 'shot') continue;
      const at = e.kind === 'shot' ? e.origin : (e as { position: { x: number; y: number; z: number } }).position;
      const d = Math.hypot(at.x - ears.x, at.y - ears.y, at.z - ears.z), near = 1 / (1 + (d / 90) ** 1.4);
      if (near < 0.004) continue;
      if (e.kind === 'shot') { if (this.context.currentTime - this.lastGun > 0.045) { this.lastGun = this.context.currentTime; this.burst(0.4 * near, 1700, 0.09); } }
      else if (e.kind === 'hit') this.burst(0.35 * near, 3800, 0.07);
      else if (e.kind === 'explosion' || e.kind === 'impact') this.burst(Math.min(1.4, 2.2 * near + 0.05), 900, 1.8);
      else if (e.kind === 'flak') this.burst(0.9 * near, 700, 0.6);
      else if (e.kind === 'splash') this.burst(0.8 * near, 1400, 0.9);
    }
  }
}
