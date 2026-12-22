import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { type Recording, Replay } from '../src/command/campaign.ts';

// Any change to the engine, pilots or staff that alters battles fails here. If that is intended and battles have been
// published this season, first freeze the season (see "Links" in the README). Then make the reference again:
//   node cli/campaign.ts --seed 31 --carriers 1 --minutes 45 -q --save test/fixtures/reference.json
it('a recorded battle replays to exactly the same end', () => {
  const recording = JSON.parse(readFileSync('test/fixtures/reference.json', 'utf8')) as Recording;
  const r = new Replay(recording);
  while (!r.world.result) { r.before(); r.world.step(); }
  expect(r.world.result).toEqual(recording.result);
}, 170000);
