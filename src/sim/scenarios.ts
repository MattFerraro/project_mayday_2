import type { ControllerFactory, Team } from './controller.ts';
import { makeRng, v3 } from './math.ts';
import type { ShipEntry } from './ships.ts';
import type { AircraftType } from './specs.ts';
import type { Entry, WorldOptions } from './world.ts';

export interface Pilot { name: string; create: ControllerFactory }
export interface Side { pilot: Pilot; fighters: number; bombers?: number; type?: AircraftType; ships?: boolean }

/** Two forces heading towards each other. Mirrored exactly apart from small seeded offsets shared by both sides. */
export function battle(seed: number, sides: Record<Team, Side>, timeLimit?: number): WorldOptions {
  const fleet = !!(sides.red.ships || sides.blue.ships);
  const total = Math.max(...(['red', 'blue'] as const).map((t) => sides[t].fighters + (sides[t].bombers ?? 0)));
  const gap = fleet ? 5500 : 1600 + Math.min(2400, total * 40);
  const entries: Entry[] = [], ships: ShipEntry[] = [];
  for (const team of ['blue', 'red'] as const) {
    const side = sides[team];
    const random = makeRng(seed); // same stream for both teams keeps the start symmetrical
    const sign = team === 'blue' ? 1 : -1; // blue starts in the south, flying north
    const heading = team === 'blue' ? 0 : Math.PI;
    const skew = (random() - 0.5) * 700, height = 1600 + random() * 900;
    const place = (type: AircraftType, n: number, i: number, back: number, up: number) => {
      const column = i % 10, row = Math.floor(i / 10);
      const across = (column - (Math.min(n, 10) - 1) / 2) * 70;
      entries.push({
        team, type, pilot: side.pilot.name, create: side.pilot.create, heading: heading + (random() - 0.5) * 0.1, speed: 115,
        position: v3(
          sign * (across + skew + (random() - 0.5) * 20),
          height + up + row * 45 + Math.abs(column - 4.5) * 6 + (random() - 0.5) * 20,
          sign * (gap + back + row * 160 + Math.abs(column - 4.5) * 35),
        ),
      });
    };
    for (let i = 0; i < side.fighters; i++) place(side.type ?? 'wildcat', side.fighters, i, 0, fleet ? 1100 : 0);
    for (let i = 0; i < (side.bombers ?? 0); i++) place('dauntless', side.bombers!, i, 500, 400);
    if (side.ships) {
      const at = (x: number, z: number) => v3(sign * x, 0, sign * (7500 + z));
      const h = heading + 1.35, turnRate = 0.25;
      ships.push({ team, type: 'carrier', position: at(0, 0), heading: h, turnRate });
      for (const [x, z] of [[-650, -450], [650, -450], [-650, 500], [650, 500]])
        ships.push({ team, type: 'destroyer', position: at(x, z), heading: h, turnRate });
    }
  }
  return { seed, entries, ships, timeLimit: timeLimit ?? (fleet ? 600 : 300) };
}
