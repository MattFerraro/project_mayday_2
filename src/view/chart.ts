import type { Aim } from './command.ts';
import { type Staff, describe } from '../command/staff.ts';
import { isFighter } from '../sim/specs.ts';
import { MAP, type Weather } from '../sim/weather.ts';
import type { Team } from '../sim/controller.ts';
import { RADAR, type World } from '../sim/world.ts';
import { TEAM_COLORS } from './battleView.ts';

const FONT = '"Avenir Next Condensed", "Barlow Condensed", "Arial Narrow", sans-serif';

/** The plotting table: every ship and aircraft, plus where each admiral believes the enemy to be. */
export class Chart {
  private readonly canvas: HTMLCanvasElement;
  private trails = new Map<number, { x: number; z: number }[]>();
  private trailAt = 0;
  /** Set to one team to show only what that team knows. */
  side: Team | null = null;
  aim: Aim | null = null;
  private sky: { of: Weather; image: HTMLCanvasElement } | null = null;
  private frame = { cx: 0, cz: 0, k: 1, w: 1, h: 1 };
  constructor(canvas: HTMLCanvasElement) { this.canvas = canvas; }
  reset(): void { this.trails.clear(); this.trailAt = 0; }

  /** Where a pointer position on the page is, relative to the side's flagship, and the enemy contact under it. */
  locate(event: { clientX: number; clientY: number }, world: World, staff: Record<Team, Staff>): { bearing: number; distance: number; contact: string | null } | null {
    const box = this.canvas.getBoundingClientRect(), f = this.frame, flag = world.ships.find((s) => s.team === this.side && s.type === 'carrier' && s.health > 0);
    if (!flag || !this.side) return null;
    const x = f.cx + (event.clientX - box.left - f.w / 2) / f.k, z = f.cz + (event.clientY - box.top - f.h / 2) / f.k;
    const dx = x - flag.position.x, dz = z - flag.position.z;
    const contact = staff[this.side].tracks.find((t) => Math.hypot(t.at.x - x, t.at.z - z) * f.k < 18);
    return { bearing: ((Math.atan2(dx, -dz) * 180) / Math.PI + 360) % 360, distance: Math.hypot(dx, dz) / 1000, contact: contact?.name ?? null };
  }

  draw(world: World, staff: Record<Team, Staff>, focus: number): void {
    const c = this.canvas, ratio = Math.min(devicePixelRatio, 2), w = c.clientWidth, h = c.clientHeight, g = c.getContext('2d')!;
    if (!w || !h) return;
    if (c.width !== Math.round(w * ratio) || c.height !== Math.round(h * ratio)) { c.width = Math.round(w * ratio); c.height = Math.round(h * ratio); }
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    g.clearRect(0, 0, w, h);
    // Fit both fleets, with room around them.
    const side = this.side, known = side ? staff[side].tracks.map((t) => t.at) : [];
    const mine = world.ships.filter((s) => !side || s.team === side).map((s) => s.position);
    const fit = [...mine, ...known], big = w > 500, xs = fit.map((s) => s.x), zs = fit.map((s) => s.z);
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cz = (Math.min(...zs) + Math.max(...zs)) / 2;
    const span = Math.max(Math.max(...xs) - Math.min(...xs), (Math.max(...zs) - Math.min(...zs)) * (w / h), side ? 250000 * Math.max(1, w / h) : 40000) * 1.35;
    const k = w / (side ? Math.max(span / 1.35, 0) * 1.2 : span);
    this.frame = { cx, cz, k, w, h };
    const at = (p: { x: number; z: number }) => [w / 2 + (p.x - cx) * k, h / 2 + (p.z - cz) * k] as const;

    if (world.weather) this.clouds(g, world, at, k);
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
    if (this.aim && side) this.sketch(g, world, at, k);
    for (const s of world.ships) {
      if (side && s.team !== side) continue;
      const [x, y] = at(s.position), color = TEAM_COLORS[s.team];
      const trail = this.trails.get(s.id);
      if (trail) { g.strokeStyle = color; g.globalAlpha = 0.35; g.beginPath(); trail.forEach((p, i) => { const [a, b] = at(p); if (i) g.lineTo(a, b); else g.moveTo(a, b); }); g.stroke(); g.globalAlpha = 1; }
      if (s.type === 'carrier' && s.health > 0) { g.strokeStyle = color; g.globalAlpha = 0.16; g.beginPath(); g.arc(x, y, RADAR.range * k, 0, 7); g.stroke(); g.globalAlpha = 1; }
      g.save(); g.translate(x, y); g.rotate(s.heading);
      const l = s.type === 'carrier' ? 8 : s.type === 'destroyer' ? 4 : 6, b = s.type === 'carrier' ? 2.6 : s.type === 'oiler' ? 2.2 : 1.4;
      if (s.health > 0) { g.fillStyle = color; g.beginPath(); g.moveTo(0, -l); g.lineTo(b, -l * 0.4); g.lineTo(b, l); g.lineTo(-b, l); g.lineTo(-b, -l * 0.4); g.fill(); }
      else { g.strokeStyle = color; g.globalAlpha = 0.6; g.beginPath(); g.moveTo(-4, -4); g.lineTo(4, 4); g.moveTo(4, -4); g.lineTo(-4, 4); g.stroke(); }
      g.restore();
    }
    for (const a of world.aircraft) {
      if (a.status !== 'alive' || a.deck >= 0 || (side && a.team !== side)) continue;
      // Their own staff only know where a crew believes itself to be.
      const [x, y] = at(side ? world.believed(a) : a.position);
      g.fillStyle = TEAM_COLORS[a.team];
      g.globalAlpha = 0.9;
      const r = a.id === focus ? 4 : isFighter(a.type) ? 1.4 : 1.9;
      g.beginPath(); g.arc(x, y, r, 0, 7); g.fill();
      if (a.id === focus) { g.strokeStyle = '#f3efe2'; g.stroke(); }
      g.globalAlpha = 1;
    }
    // What each side believes: dashed boxes in the colour of the side that made the report.
    if (side) for (const r of staff[side].raids) {
      const [x, y] = at(r.at);
      g.fillStyle = '#ffd36b';
      g.beginPath(); g.arc(x, y, 3 + Math.sqrt(r.count) * 1.6, 0, 7); g.globalAlpha = 0.75; g.fill(); g.globalAlpha = 1;
      if (big) { g.textAlign = 'left'; g.fillText(`radar: ${r.count}`, x + 12, y + 4); }
    }
    for (const team of ['red', 'blue'] as const) for (const t of side && side !== team ? [] : staff[team].tracks) {
      const [x, y] = at(t.at), age = (world.time - t.seen) / 60;
      g.strokeStyle = TEAM_COLORS[team];
      g.setLineDash([4, 3]);
      g.globalAlpha = Math.max(0.35, 1 - age / 20);
      g.strokeRect(x - 11, y - 11, 22, 22);
      g.setLineDash([]);
      if (big) { g.fillStyle = TEAM_COLORS[team]; g.textAlign = 'left'; g.fillText(`${side ? `${t.name}: ${describe(t.makeup)}` : `${team === 'red' ? 'Red' : 'Blue'} plot`}, ${age < 1 ? 'fresh' : `${Math.round(age)} min old`}`, x + 15, y + (team === 'red' ? -4 : 10)); }
      g.globalAlpha = 1;
    }
  }

  /** Banks of cloud, drifting with the wind. One side sees only those near its own fleet. */
  private clouds(g: CanvasRenderingContext2D, world: World, at: (p: { x: number; z: number }) => readonly [number, number], k: number): void {
    const weather = world.weather!;
    if (this.sky?.of !== weather) {
      const image = document.createElement('canvas'), pixels = new ImageData(MAP.size, MAP.size);
      image.width = image.height = MAP.size;
      weather.map.forEach((c, i) => pixels.data.set([214, 222, 230, Math.round(c * 80)], i * 4));
      image.getContext('2d')!.putImageData(pixels, 0, 0);
      this.sky = { of: weather, image };
    }
    const half = (MAP.size * MAP.cell) / 2, [x, y] = at({ x: world.wind.x * world.time - half, z: world.wind.z * world.time - half });
    g.save();
    const flag = this.side && world.ships.find((s) => s.team === this.side && s.health > 0);
    if (flag) { const [cx, cy] = at(flag.position); g.beginPath(); g.arc(cx, cy, 70000 * k, 0, 7); g.clip(); }
    g.drawImage(this.sky.image, x, y, half * 2 * k, half * 2 * k);
    g.restore();
  }

  /** The order being aimed: a search fan, a strike's track, or a new heading. */
  private sketch(g: CanvasRenderingContext2D, world: World, at: (p: { x: number; z: number }) => readonly [number, number], k: number): void {
    const flag = world.ships.find((s) => s.team === this.side && s.type === 'carrier' && s.health > 0), a = this.aim;
    if (!flag || !a) return;
    const [x, y] = at(flag.position), r = a.distance * 1000 * k, up = (a.bearing * Math.PI) / 180 - Math.PI / 2, half = (a.arc * Math.PI) / 360;
    g.strokeStyle = '#f3efe2';
    g.fillStyle = 'rgba(243,239,226,.10)';
    g.beginPath();
    if (a.kind === 'search') { g.moveTo(x, y); g.arc(x, y, r, up - half, up + half); g.closePath(); g.fill(); }
    else { g.moveTo(x, y); g.lineTo(x + Math.cos(up) * r, y + Math.sin(up) * r); }
    g.stroke();
    g.fillStyle = '#f3efe2';
    g.textAlign = 'left';
    g.fillText(a.kind === 'steer' ? `heading ${Math.round(a.bearing)}` : `bearing ${Math.round(a.bearing)}, ${Math.round(a.distance)} km`, x + Math.cos(up) * r + 12, y + Math.sin(up) * r);
  }
}
