import type { Staff } from '../command/staff.ts';
import type { Team } from '../sim/controller.ts';
import { RADAR, type World } from '../sim/world.ts';
import { TEAM_COLORS } from './battleView.ts';

const FONT = '"Avenir Next Condensed", "Barlow Condensed", "Arial Narrow", sans-serif';

/** The plotting table: every ship and aircraft, plus where each admiral believes the enemy to be. */
export class Chart {
  private readonly canvas: HTMLCanvasElement;
  private trails = new Map<number, { x: number; z: number }[]>();
  private trailAt = 0;
  constructor(canvas: HTMLCanvasElement) { this.canvas = canvas; }
  reset(): void { this.trails.clear(); this.trailAt = 0; }

  draw(world: World, staff: Record<Team, Staff>, focus: number): void {
    const c = this.canvas, ratio = Math.min(devicePixelRatio, 2), w = c.clientWidth, h = c.clientHeight, g = c.getContext('2d')!;
    if (!w || !h) return;
    if (c.width !== Math.round(w * ratio) || c.height !== Math.round(h * ratio)) { c.width = Math.round(w * ratio); c.height = Math.round(h * ratio); }
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    g.clearRect(0, 0, w, h);
    // Fit both fleets, with room around them.
    const big = w > 500, xs = world.ships.map((s) => s.position.x), zs = world.ships.map((s) => s.position.z);
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cz = (Math.min(...zs) + Math.max(...zs)) / 2;
    const span = Math.max(Math.max(...xs) - Math.min(...xs), (Math.max(...zs) - Math.min(...zs)) * (w / h), 40000) * 1.35;
    const k = w / span, at = (p: { x: number; z: number }) => [w / 2 + (p.x - cx) * k, h / 2 + (p.z - cz) * k] as const;

    g.lineWidth = 1;
    g.strokeStyle = 'rgba(243,239,226,.10)';
    for (let i = Math.ceil((cx - span / 2) / 20000); i * 20000 < cx + span / 2; i++) { const [x] = at({ x: i * 20000, z: 0 }); g.beginPath(); g.moveTo(x, 0); g.lineTo(x, h); g.stroke(); }
    for (let i = Math.ceil((cz - span / 2) / 20000); i * 20000 < cz + span / 2; i++) { const [, y] = at({ x: 0, z: i * 20000 }); g.beginPath(); g.moveTo(0, y); g.lineTo(w, y); g.stroke(); }
    g.fillStyle = 'rgba(243,239,226,.55)';
    g.font = `600 13px ${FONT}`;
    g.fillText('squares are 20 km', 8, h - 8);

    if (world.time >= this.trailAt) {
      this.trailAt = world.time + 30;
      for (const s of world.ships) if (s.type === 'carrier' && s.health > 0) this.trails.set(s.id, [...(this.trails.get(s.id) ?? []), { x: s.position.x, z: s.position.z }]);
    }
    for (const s of world.ships) {
      const [x, y] = at(s.position), color = TEAM_COLORS[s.team];
      const trail = this.trails.get(s.id);
      if (trail) { g.strokeStyle = color; g.globalAlpha = 0.35; g.beginPath(); trail.forEach((p, i) => { const [a, b] = at(p); if (i) g.lineTo(a, b); else g.moveTo(a, b); }); g.stroke(); g.globalAlpha = 1; }
      if (s.type === 'carrier' && s.health > 0) { g.strokeStyle = color; g.globalAlpha = 0.16; g.beginPath(); g.arc(x, y, RADAR.range * k, 0, 7); g.stroke(); g.globalAlpha = 1; }
      g.save(); g.translate(x, y); g.rotate(s.heading);
      const l = s.type === 'carrier' ? 8 : 4.5, b = s.type === 'carrier' ? 2.6 : 1.4;
      if (s.health > 0) { g.fillStyle = color; g.beginPath(); g.moveTo(0, -l); g.lineTo(b, -l * 0.4); g.lineTo(b, l); g.lineTo(-b, l); g.lineTo(-b, -l * 0.4); g.fill(); }
      else { g.strokeStyle = color; g.globalAlpha = 0.6; g.beginPath(); g.moveTo(-4, -4); g.lineTo(4, 4); g.moveTo(4, -4); g.lineTo(-4, 4); g.stroke(); }
      g.restore();
    }
    for (const a of world.aircraft) {
      if (a.status !== 'alive' || a.deck >= 0) continue;
      const [x, y] = at(a.position);
      g.fillStyle = TEAM_COLORS[a.team];
      g.globalAlpha = 0.9;
      const r = a.id === focus ? 4 : a.type === 'dauntless' ? 1.9 : 1.4;
      g.beginPath(); g.arc(x, y, r, 0, 7); g.fill();
      if (a.id === focus) { g.strokeStyle = '#f3efe2'; g.stroke(); }
      g.globalAlpha = 1;
    }
    // What each side believes: dashed boxes in the colour of the side that made the report.
    for (const team of ['red', 'blue'] as const) for (const t of staff[team].tracks) {
      const [x, y] = at(t.at), age = (world.time - t.seen) / 60;
      g.strokeStyle = TEAM_COLORS[team];
      g.setLineDash([4, 3]);
      g.globalAlpha = Math.max(0.35, 1 - age / 20);
      g.strokeRect(x - 11, y - 11, 22, 22);
      g.setLineDash([]);
      if (big) { g.fillStyle = TEAM_COLORS[team]; g.textAlign = 'left'; g.fillText(`${team === 'red' ? 'Red' : 'Blue'} plot, ${age < 1 ? 'fresh' : `${Math.round(age)} min old`}`, x + 15, y + (team === 'red' ? -4 : 10)); }
      g.globalAlpha = 1;
    }
  }
}
