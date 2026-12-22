import * as THREE from 'three';
import { deckFrame, paddles } from '../bots/carrier.ts';
import { leadPoint } from '../bots/baseline.ts';
import { distance, v3 } from '../sim/math.ts';
import { type Aircraft, type World, bombPosition } from '../sim/world.ts';
import type { Team } from '../sim/controller.ts';
import { TEAM_COLORS } from './battleView.ts';
import type { HumanPilot } from './human.ts';

const INK = '#f3efe2';
const FONT = '"Avenir Next Condensed", "Barlow Condensed", "Roboto Condensed", "Arial Narrow", sans-serif';

/** Flat overlay: gunsight, markers, instruments. Drawn on a 2D canvas above the scene. */
export class Hud {
  private readonly canvas: HTMLCanvasElement;
  private readonly g: CanvasRenderingContext2D;
  private readonly eye = new THREE.Vector3();
  constructor(canvas: HTMLCanvasElement) { this.canvas = canvas; this.g = canvas.getContext('2d')!; }

  private project(p: { x: number; y: number; z: number }, camera: THREE.PerspectiveCamera): { x: number; y: number; ahead: boolean } {
    this.eye.set(p.x, p.y, p.z).project(camera);
    const ahead = new THREE.Vector3(p.x, p.y, p.z).applyMatrix4(camera.matrixWorldInverse).z < 0;
    return { x: (this.eye.x * 0.5 + 0.5) * innerWidth, y: (0.5 - this.eye.y * 0.5) * innerHeight, ahead };
  }
  private text(s: string, x: number, y: number, size: number, align: CanvasTextAlign = 'left', color = INK, weight = 600): void {
    const g = this.g;
    g.font = `${weight} ${size}px ${FONT}`;
    g.textAlign = align;
    g.fillStyle = color;
    g.fillText(s, x, y);
  }

  draw(world: World, camera: THREE.PerspectiveCamera, focus: Aircraft, human: HumanPilot | null, visible: boolean, fog: Team | null = null): void {
    const ratio = Math.min(devicePixelRatio, 2), g = this.g;
    if (this.canvas.width !== Math.round(innerWidth * ratio) || this.canvas.height !== Math.round(innerHeight * ratio)) {
      this.canvas.width = Math.round(innerWidth * ratio);
      this.canvas.height = Math.round(innerHeight * ratio);
    }
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    g.clearRect(0, 0, innerWidth, innerHeight);
    if (!visible) return;
    g.shadowColor = 'rgba(5,15,28,.75)';
    g.shadowBlur = 5;
    this.markers(world, camera, focus, human, fog);
    if (human && focus.status === 'alive') this.sight(world, camera, focus, human);
    this.instruments(world, focus, human);
    if (human?.latest && focus.status !== 'falling') this.deckAdvice(focus, human);
    g.shadowBlur = 0;
  }

  private markers(world: World, camera: THREE.PerspectiveCamera, focus: Aircraft, human: HumanPilot | null, fog: Team | null): void {
    const g = this.g;
    // An admiral sees enemies only where one of their own aircraft could.
    const hidden = (at: { x: number; y: number; z: number }, range: number) => fog !== null && !world.aircraft.some((a) => a.team === fog && a.status === 'alive' && distance(a.position, at) < range);
    // A pilot only gets markers for what the aircraft can actually see; a spectator sees everyone.
    const seen = human && focus.status === 'alive' ? new Set(human.latest?.contacts.map((c) => c.id)) : null;
    const crowded = world.aircraft.length > 60;
    let nearest: Aircraft | null = null, nearestRange = Infinity;
    for (const a of world.aircraft) {
      if (a.id === focus.id || a.status !== 'alive' || a.deck >= 0 || (seen && !seen.has(a.id)) || (a.team !== fog && hidden(a.position, 12000))) continue;
      const range = distance(a.position, focus.position);
      if (a.team !== focus.team && range < nearestRange) { nearest = a; nearestRange = range; }
      const reach = camera.position.distanceTo(a.position as THREE.Vector3);
      if (reach > (crowded ? 3500 : 9000)) continue;
      const p = this.project(a.position, camera);
      if (!p.ahead) continue;
      const size = 5, y = p.y - Math.max(12, 5200 / reach);
      g.globalAlpha = Math.max(0.35, 1 - reach / 7000);
      g.fillStyle = TEAM_COLORS[a.team];
      g.beginPath();
      g.moveTo(p.x - size, y - size); g.lineTo(p.x + size, y - size); g.lineTo(p.x, y + 1);
      g.fill();
      if (range < 3000 && !crowded) this.text(`${Math.round(range / 10) * 10}`, p.x, y - 9, 12, 'center', TEAM_COLORS[a.team]);
      g.globalAlpha = 1;
    }
    for (const s of world.ships) {
      if (s.health <= 0 || camera.position.distanceTo(s.position as THREE.Vector3) < 900 || (s.team !== fog && hidden(s.position, 20000))) continue;
      const p = this.project(v3(s.position.x, s.spec.deck + 45, s.position.z), camera);
      if (!p.ahead) continue;
      const w = s.type === 'carrier' ? 54 : 26;
      g.fillStyle = 'rgba(10,20,32,.55)';
      g.fillRect(p.x - w / 2, p.y - 3, w, 4);
      g.fillStyle = TEAM_COLORS[s.team];
      g.fillRect(p.x - w / 2, p.y - 3, w * s.health, 4);
      if (s.type === 'carrier') this.text('CARRIER', p.x, p.y - 8, 12, 'center', TEAM_COLORS[s.team]);
    }
    if (human && nearest && focus.status === 'alive') {
      const p = this.project(nearest.position, camera);
      const inside = p.ahead && p.x > 30 && p.x < innerWidth - 30 && p.y > 30 && p.y < innerHeight - 30;
      if (inside) return;
      // Arrow at the edge of a ring, pointing the way to turn.
      const local = new THREE.Vector3(nearest.position.x, nearest.position.y, nearest.position.z).applyMatrix4(camera.matrixWorldInverse);
      const angle = Math.atan2(-local.y, local.x), r = Math.min(innerWidth, innerHeight) * 0.34;
      g.save();
      g.translate(innerWidth / 2 + Math.cos(angle) * r, innerHeight / 2 + Math.sin(angle) * r);
      g.rotate(angle);
      g.fillStyle = TEAM_COLORS[nearest.team];
      g.beginPath(); g.moveTo(12, 0); g.lineTo(-6, -9); g.lineTo(-2, 0); g.lineTo(-6, 9); g.fill();
      g.restore();
    }
  }

  private sight(world: World, camera: THREE.PerspectiveCamera, focus: Aircraft, human: HumanPilot): void {
    const g = this.g, obs = human.latest;
    if (!obs) return;
    const nose = new THREE.Vector3(0, 0, -1).applyQuaternion(new THREE.Quaternion(focus.rotation.x, focus.rotation.y, focus.rotation.z, focus.rotation.w));
    const bore = this.project({ x: focus.position.x + nose.x * 400, y: focus.position.y + nose.y * 400, z: focus.position.z + nose.z * 400 }, camera);
    g.strokeStyle = INK;
    g.lineWidth = 1.6;
    if (bore.ahead) {
      g.beginPath();
      for (const [x, y] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { g.moveTo(bore.x + x * 6, bore.y + y * 6); g.lineTo(bore.x + x * 15, bore.y + y * 15); }
      g.stroke();
    }
    const aim = this.project({ x: camera.position.x + human.aim.x * 5000, y: camera.position.y + human.aim.y * 5000, z: camera.position.z + human.aim.z * 5000 }, camera);
    if (aim.ahead && human.source === 'mouse') { g.beginPath(); g.arc(aim.x, aim.y, 20, 0, 7); g.stroke(); }

    const target = obs.self.onDeck < 0 && obs.contacts.find((c) => c.team !== focus.team && c.range < 900);
    if (target) {
      const lead = this.project(leadPoint({ ...obs.self }, target, v3()), camera);
      if (lead.ahead) {
        g.strokeStyle = TEAM_COLORS[target.team];
        g.lineWidth = target.range < 450 ? 2.6 : 1.4;
        g.beginPath(); g.arc(lead.x, lead.y, 8, 0, 7); g.stroke();
        g.beginPath(); g.arc(lead.x, lead.y, 1.6, 0, 7); g.stroke();
      }
    }
    if (focus.bombs > 0 && focus.deck < 0) {
      // Where a bomb released now would land.
      const vy = focus.velocity.y, fall = (vy + Math.sqrt(vy * vy + 19.62 * focus.position.y)) / 9.81;
      const at = this.project(bombPosition(focus.position, focus.velocity, fall), camera);
      if (at.ahead) { g.strokeStyle = '#ffd36b'; g.lineWidth = 2; g.strokeRect(at.x - 9, at.y - 9, 18, 18); g.strokeRect(at.x - 1, at.y - 1, 2, 2); }
    }
    if (Math.hypot(focus.position.x, focus.position.z) > world.arenaRadius)
      this.text(`Turn back: leaving the battle in ${Math.ceil(20 - focus.outsideFor)}`, innerWidth / 2, innerHeight * 0.26, 26, 'center', '#ffd36b');
  }

  /** Help with launching and landing: where the ship's wind is, and what the landing signal officer thinks. */
  private deckAdvice(a: Aircraft, human: HumanPilot): void {
    const obs = human.latest!, g = this.g, x = innerWidth / 2;
    const ship = obs.ships.find((s) => s.id === obs.self.onDeck) ?? obs.ships.find((s) => s.team === a.team && s.spec.flightDeck);
    if (!ship) return;
    const frame = deckFrame(ship, obs.wind);
    const say = (text: string, y = innerHeight - 92, size = 26) => this.text(text, x, y, size, 'center');
    if (obs.self.below) say(obs.self.ready ? 'Repaired and rearmed. Press G to come up' : 'In the hangar: repairing and rearming');
    else if (obs.self.onDeck >= 0) {
      const at = frame.place(a.position), lift = ship.spec.flightDeck!.elevators.some((e) => Math.abs(e.x - at.x) < 5 && Math.abs(e.z - at.z) < 5);
      const still = a.surfaces.throttle < 0.1;
      if (a.wire) say('Hooked');
      else if (still && lift) say('On the lift. Press G to go below, or throttle up to leave');
      else if (still) say(Math.abs(frame.crosswind) > 4 ? 'Wait: the ship is turning into the wind' : 'Hold Shift for full throttle, and steer for the bow');
      this.text(`Wind over the deck ${Math.round(frame.headwind * 1.944)} knots, across it ${Math.round(Math.abs(frame.crosswind) * 1.944)}`, x, innerHeight - 66, 16, 'center', 'rgba(243,239,226,.85)');
    } else {
      const p = paddles(obs.self, ship, obs.wind);
      if (!p) return;
      say(p.call);
      // The dot is you and the cross is the ideal path, seen from behind.
      const cy = innerHeight - 170, scale = 34 / (4 + p.distance * 0.04), cap = (v: number) => Math.max(-40, Math.min(40, v * scale));
      g.strokeStyle = 'rgba(243,239,226,.8)';
      g.lineWidth = 1.4;
      g.beginPath(); g.moveTo(x - 44, cy); g.lineTo(x + 44, cy); g.moveTo(x, cy - 44); g.lineTo(x, cy + 44); g.stroke();
      g.fillStyle = Math.abs(p.high) * scale < 12 && Math.abs(p.right) * scale < 12 ? '#8be08b' : '#ffb14d';
      g.beginPath(); g.arc(x + cap(p.right), cy - cap(p.high), 7, 0, 7); g.fill();
    }
  }

  private instruments(world: World, a: Aircraft, human: HumanPilot | null): void {
    const g = this.g, bottom = innerHeight - 34, speed = Math.hypot(a.velocity.x - world.wind.x, a.velocity.y, a.velocity.z - world.wind.z);
    const column = (x: number, label: string, value: string, warn = false) => {
      this.text(value, x, bottom, 34, 'left', warn ? '#ffb14d' : INK, 500);
      this.text(label, x, bottom + 18, 13, 'left', 'rgba(243,239,226,.75)');
    };
    column(32, 'knots', String(Math.round(speed * 1.944)), speed < 36);
    column(122, 'feet', Math.round((a.position.y * 3.281) / 10) * 10 + '', a.position.y < 60 && a.deck < 0);
    column(232, 'g', a.g.toFixed(1), a.g > 6.5);
    column(302, 'rounds', String(a.rounds), a.rounds < 150);
    if (a.spec.bombs) column(392, 'bombs', String(a.bombs));
    const down = [a.gear > 0.05 && 'gear', a.flaps > 0.05 && 'flaps', a.hook > 0.05 && 'hook'].filter(Boolean).join(', ');
    if (down) this.text(`${down} down`, 32, bottom - (human ? 76 : 50), 15, 'left', '#ffd36b');
    if (human) {
      g.fillStyle = 'rgba(243,239,226,.25)';
      g.fillRect(32, bottom - 46, 330, 4);
      g.fillStyle = INK;
      g.fillRect(32, bottom - 46, 330 * human.throttle, 4);
      this.text('throttle', 32, bottom - 54, 13, 'left', 'rgba(243,239,226,.75)');
    }
    // Damage outline.
    const x = innerWidth - 84, y = innerHeight - 78;
    const part = (h: number, draw: () => void) => {
      g.fillStyle = h <= 0 ? 'rgba(20,20,24,.85)' : `hsl(${Math.round(h * 46)} ${Math.round(85 - Math.max(0, h - 0.95) * 1500)}% ${h > 0.95 ? 88 : 62}%)`;
      g.beginPath(); draw(); g.fill();
    };
    const h = a.health;
    part(h.leftWing, () => g.roundRect(x - 52, y - 12, 44, 17, 5));
    part(h.rightWing, () => g.roundRect(x + 8, y - 12, 44, 17, 5));
    part(h.engine, () => g.roundRect(x - 6, y - 34, 12, 14, 4));
    part(h.fuel, () => g.rect(x - 6, y - 18, 12, 12));
    part(h.controls, () => g.rect(x - 6, y - 4, 12, 12));
    part(h.tail, () => { g.rect(x - 3.5, y + 10, 7, 28); g.roundRect(x - 17, y + 34, 34, 9, 3); });
    if (a.burning && a.status === 'alive') this.text('ON FIRE', x, y - 44, 18, 'center', '#ff7a45');
  }
}
