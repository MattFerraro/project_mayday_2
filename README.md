# Mayday

A WWII-style air battle simulator where the pilots are programs: hand-written bots now, controllers and live
commanders written by language models next. Humans can fly too. Guns, bombs, ships and flak; no gore.

    npm install
    npm run dev        # fly or watch, in the browser
    npm test
    npm run match -- --fighters 1 --games 20                     # headless duels
    npm run match -- --fighters 40 --bombers 20 --ships          # headless fleet battle

A battle is fully determined by its setup, seed and controllers, and replays exactly in Node and the browser.
`?mode=watch&seed=7` opens straight into one; its headless twin is
`npm run match -- --fighters 40 --bombers 20 --ships --red-type zero --seed 7`.
Code that affects a match must use `src/sim/exact.ts` instead of `Math.sin`, `Math.exp` and so on.

## Layout

- `src/sim`: the simulation. No graphics and no dependencies; the browser and the command line run the same code.
  120 physics steps a second, controllers called 30 times a second.
  - `specs.ts`, `ships.ts`: aircraft and ship data. A new aircraft starts here.
  - `flight.ts`: rigid-body flight. Lift and drag per wing panel and tail surface.
  - `controller.ts`: what a pilot sees (`Observation`) and can do (`Command`).
  - `world.ts`: guns, bombs, damage, visibility, flak and who won.
- `src/bots`: the autopilot, the baseline pilots and target drones.
- `src/view`: Three.js renderer. Models are procedural and swappable in `aircraftModels.ts`.

## Carriers

The engine models only what touches what: wheels with springs, grip and brakes on a deck that moves and sways,
a hook that catches a cable if it is dragging as it crosses one, cables that pay out under tension, a uniform wind,
and wrecks that lie where they fell. There are no rules about when a deck is busy or who may land.

Procedure lives with the pilots in `src/bots/carrier.ts`: wrap any pilot in `fromCarrier` and it waits for room and
wind, takes off, comes home when out of ammunition, holds, waves off, lands, and rearms below. `baselineCaptain`
turns the ship into the wind. Both can be replaced, and good ones should win battles.

Pilots command `gear`, `flaps`, `hook`, `brakes`, `stow` (on a lift, go below) and `raise` (come back up).

## Admirals

`npm run campaign -- --seed 21 --blue opus --red sonnet --save replays/21.json` plays a fleet battle: two fleets 90 to
135 km apart, each knowing only roughly where the other is. Admirals (`scripted`, or a Claude model through the
signed-in `claude` command) get written reports and give orders; `src/command/staff.ts` carries them out by radio,
and `src/bots/naval.ts` flies the missions. The clock stops while an admiral thinks. `--calls` caps model calls.

The seed sets distance, bearing, wind, courses and layout. A recording is the seed plus every decision, and replays
exactly. Put recordings in `public/battles` (and its `index.json`) to watch them under "Admirals" in the menu.

What makes it hard:

- **Reports can be wrong.** From far off a ship is just a ship; closer in, a crew may take a cruiser for a carrier.
  Navigation drifts away from the home beacon, so positions are off too. Crews claim more hits than they score.
- **Cloud** (`src/sim/weather.ts`) drifts with the wind and blocks sight, for pilots, gunners and the viewer alike.
- **Arming takes ten minutes**, below decks. A carrier hit while its aircraft are armed burns far worse.
- **Torpedo planes** must come in low, slow and straight, and some torpedoes are duds. Dive bombers need height.
- **A support group** with the oiler sails apart from the carriers, and can be mistaken for them.

## Writing a pilot

    export const myPilot: ControllerFactory = ({ id, team, type, random }) => ({
      update(obs) {
        // obs.self, obs.contacts (only what this aircraft can see), obs.ships, obs.time
        return { ...steer(obs.self, directionToPoint), throttle: 1, fire: false };
      },
    });

Add it to `PILOTS` in `src/bots/pilots.ts` and run `npm run match -- --red myPilot`. Use the `random` you are
given rather than `Math.random`, or the match will not replay.

## Not built yet

A sandbox for model-written controllers, tournaments, live LLM pilots, saved recordings of human-flown matches.

## Commanding a fleet yourself

"Be the admiral" in the menu, or `/?mode=command&seed=31&opponent=claude-opus-5-6`. Opponents that are Claude models are
reached through `vite.config.ts`, which runs the `claude` command on this computer, so this works only with
`npm run dev`. Finished battles are saved to `public/battles` and get a link. You see only what your staff know until
the battle is over.

## Links

`/?battle=51-opus-vs-sonnet` plays a recorded battle and `&t=30` starts it at minute 30. `/?mode=watch&seed=7` opens any
other mode. Recordings replay only on the engine that made them, so a change that alters battles raises `SEASON` in
`src/command/campaign.ts`, and recordings from earlier seasons drop off the menu.
