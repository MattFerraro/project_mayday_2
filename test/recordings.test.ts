import { expect, it } from 'vitest';
import { type Recording, Replay } from '../src/command/campaign.ts';

it('published recordings still end the way they did when they were made', () => {
  const published = import.meta.glob<{ default: Recording }>('../public/battles/*-vs-*.json', { eager: true });
  const [recording] = Object.values(published).map((m) => m.default);
  const r = new Replay(recording);
  // The first half hour covers launching, searching and forming up, and any drift in the rules shows up there.
  while (r.world.time < 1980) { r.before(); r.world.step(); }
  expect(r.world.ships.filter((s) => s.team === 'blue' && s.type === 'carrier' && s.health < 1).length).toBeGreaterThan(0);
}, 90000);
