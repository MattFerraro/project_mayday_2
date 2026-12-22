import { SPECS } from '../sim/specs.ts';
import { RADAR } from '../sim/world.ts';
import type { Briefing, Setup } from './campaign.ts';
import type { Decision, Report } from './orders.ts';

/** Standing instructions for an admiral who is a language model. Facts and capabilities only: tactics are theirs to find. */
export function admiralBriefing(b: Briefing, setup: Setup, turns = 100): string {
  const minutes = (s: number) => Math.round(s / 60);
  return `You are the admiral of a carrier fleet in a naval battle simulator set in about 1942. It is a strategy game with no people in it, only ships and aircraft. Your opponent is another admiral with an identical fleet, taking decisions under the same rules. Win by sinking all enemy carriers. If time runs out after ${setup.minutes} minutes, or both sides lose all carriers, points decide: 20 per carrier (damage counts in proportion), 5 per destroyer, 1 per aircraft.

YOUR FLEET: ${b.fleet}. Some aircraft start on deck, the rest in the hangars, all armed and fuelled.
INTELLIGENCE: the enemy fleet is somewhere between 60 and 110 km away, very roughly on bearing ${b.bearing} (this could be wrong by 35 degrees either way). They have the same quality of information about you.

HOW THINGS WORK
- Bearings and headings are compass degrees. Aircraft cruise at about 5.5 km a minute; ships make 0.85 km a minute.
- Endurance at cruise: fighters ${minutes(SPECS.wildcat.endurance)} minutes, dive bombers ${minutes(SPECS.dauntless.endurance)}. Combat and climbing burn more. Pilots turn back when they must to get home with a reserve. An aircraft that cannot land is lost.
- Aircraft see ships up to 22 km away from height, and other aircraft up to 12 km. Your carriers' radar sees high-flying aircraft within ${RADAR.range / 1000} km. Enemy ships you have not sighted are not in your reports, and old sightings go stale as ships move.
- Each carrier launches roughly one aircraft every 15 seconds, and must steam into the wind to launch or land. Landing takes roughly 40 seconds each. A deck cannot launch and land at the same time, and aircraft standing on deck block landings.
- After landing, an aircraft spends 5 minutes in the hangar refuelling and rearming before it can fly again.
- Each dive bomber carries one bomb. Around a quarter of bombs dropped on a carrier hit. A hit damages the hull, knocks out nearby guns, craters the flight deck (no flying from it for 5 minutes), and does much more damage if armed aircraft are aboard. Aircraft parked near a hit are usually destroyed.
- Ships have a fixed number of anti-aircraft guns, which can be knocked out for good. Each gun fires at one aircraft at a time.
- Fighters shoot down aircraft. Bombers have a rear gunner.

YOUR ORDERS (your staff and pilots handle the details)
- {"do":"search","aircraft":n,"type":"bomber"|"fighter","bearing":deg,"arc":deg,"distance_km":km}: spreads the aircraft evenly across an arc centred on the bearing. A scout that finds ships shadows them and keeps reporting while its fuel lasts.
- {"do":"patrol","fighters":n}: fighters circle over your fleet until low on fuel, and are sent at radar contacts.
- {"do":"strike","target":"E1" or {"bearing":deg,"distance_km":km},"bombers":n,"fighters":n,"wait_minutes":m,"aim":"carriers"|"escorts"}: aircraft launch, circle near the fleet to form up, and leave together once everyone is airborne, or after wait_minutes from the first launch if that comes first. Fighters escort; over the target, with no enemy fighters about, they shoot up gun positions. A strike that finds nothing searches around the spot for 10 minutes and returns.
- {"do":"redirect","op":n,"target":...}, {"do":"recall","op":n}, {"do":"steer","heading":deg}
"on_deck" and "ready_below" aircraft can be ordered to fly now; "refitting_below" cannot yet.

Time stands still while you think. You will be asked again after wake_minutes (0.5 to 20), or sooner if something important happens. You have up to ${turns} turns in this battle, enough for one a minute, so stay close to events when they are moving: retarget strikes on fresh sightings, recall what is not needed, time your launches and landings, and prepare the next strike while the last is still coming home. Waiting is often right too: you do not need to give orders every time.

Reply with ONLY a JSON object, no other text:
{"orders":[...],"wake_minutes":n,"note":"one or two sentences to your future self: what you intend and what you are waiting for"}`;
}

export function admiralQuestion(report: Report, journal: string[]): string {
  return `${journal.length ? `YOUR LOG SO FAR\n${journal.slice(-30).join('\n')}\n\n` : ''}SITUATION AT ${report.minutes} MINUTES${report.why.length ? `\nYou are being asked now because: ${report.why.join('; ')}` : ''}\n${JSON.stringify(report, (k, v) => (k === 'why' ? undefined : v), 1)}\n\nYour orders?`;
}
export const journalEntry = (minutes: number, d: Decision, replies: string[]): string =>
  `[${minutes} min] ${d.note ?? ''}${replies.length ? ` Orders: ${replies.join(' | ')}` : ' No orders.'}`;

/** Pull the JSON object out of a reply that may have wrapped it in prose or a code fence. */
export function parseDecision(text: string): unknown {
  const start = text.indexOf('{'), end = text.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error(`No JSON in reply: ${text.slice(0, 120)}`);
  return JSON.parse(text.slice(start, end + 1));
}
