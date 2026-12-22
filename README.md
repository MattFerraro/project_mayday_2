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

## Writing a pilot

    export const myPilot: ControllerFactory = ({ id, team, type, random }) => ({
      update(obs) {
        // obs.self, obs.contacts (only what this aircraft can see), obs.ships, obs.time
        return { ...steer(obs.self, directionToPoint), throttle: 1, fire: false };
      },
    });

Add it to `PILOTS` in `src/bots/baseline.ts` and run `npm run match -- --red myPilot`. Use the `random` you are
given rather than `Math.random`, or the match will not replay.

## Not built yet

A sandbox for model-written controllers, tournaments, live LLM pilots, radio and generals, saved recordings of
human-flown matches, torpedoes. Clouds are scenery only: pilots can see through them.
