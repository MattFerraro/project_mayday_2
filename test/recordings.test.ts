import { expect, it } from 'vitest';
import recording from '../public/battles/22-sonnet-vs-opus.json';
import { type Recording, Replay } from '../src/command/campaign.ts';

// Any change to the engine, pilots or staff that would alter an existing battle fails here. If the change is wanted,
// put it behind a new RULES number (see staff.ts) or make the recordings again.
it('a published battle replays to exactly the same end', () => {
  const r = new Replay(recording as unknown as Recording);
  while (!r.world.result) { r.before(); r.world.step(); }
  expect(r.world.result).toEqual(recording.result);
}, 170000);
