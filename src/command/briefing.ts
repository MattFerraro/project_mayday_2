import { RECOGNISED } from '../sim/ships.ts';
import { SPECS } from '../sim/specs.ts';
import { POINTS, RADAR } from '../sim/world.ts';
import { type Briefing, SEPARATION, type Setup } from './campaign.ts';
import type { Decision, Report } from './orders.ts';
import { ARMING } from './staff.ts';

/** Standing instructions for an admiral who is a language model. Facts and capabilities only: tactics are theirs to find. */
export function admiralBriefing(b: Briefing, setup: Setup, turns = 100): string {
  const minutes = (s: number) => Math.round(s / 60), { wildcat, dauntless, devastator } = SPECS, pace = (v: number) => Math.round(v * 0.6) / 10;
  return `You are the admiral of a carrier fleet in a naval battle simulator set in about 1942. It is a strategy game with no people in it, only ships and aircraft. Your opponent is another admiral with an identical fleet, taking decisions under the same rules. Win by sinking all enemy carriers. If time runs out after ${setup.minutes} minutes, or both sides lose all carriers, points decide: ${POINTS.carrier} per carrier, ${POINTS.cruiser} per cruiser, ${POINTS.oiler} per oiler, ${POINTS.destroyer} per destroyer (damage counts in proportion), 1 per aircraft.

YOUR FLEET: ${b.fleet}. On each carrier some fighters and armed dive bombers start on deck; the other bombers and all torpedo planes are below, unarmed.
INTELLIGENCE: the enemy carriers are somewhere between ${SEPARATION.least / 1000} and ${SEPARATION.most / 1000} km away, very roughly on bearing ${b.bearing} (this could be wrong by 35 degrees either way). They have the same quality of information about you.

WHAT YOU KNOW, AND HOW WELL
- You know the enemy only through reports, and reports can be wrong. From far off crews cannot tell what ships they see. Nearer they form an opinion, and it may be mistaken: oilers have been reported as carriers, carriers as cruisers. Within about ${RECOGNISED / 1000} km they are sure. Each report says how far away the crew was.
- Out of sight of home, crews navigate by reckoning. Reported positions can be several kilometres out, more the further from home, and one group of ships may end up plotted as two contacts, or two groups as one.
- Crews believe they hit more often than they do. Nobody can see how badly an enemy ship is hurt, only whether she is burning. Fires are put out in about 15 minutes, and then she looks undamaged from the air.
- Aircraft see ships up to 22 km away from height, about 11 km from low down, and other aircraft up to 12 km. Nothing can be seen through solid cloud: scouts go beneath it, where they see less far. Cloud banks lie between 500 and 1250 m and drift with the wind. Ships under one are hard to find from above, cannot be dive bombed from height, and cannot fire at aircraft above it. Your own carriers can shelter there too, and radar sees through it.
- Your carriers' radar shows aircraft within ${RADAR.range / 1000} km, unless they are very low, but not what they are.

SHIPS AND AIRCRAFT
- Bearings and headings are compass degrees. Fighters and dive bombers cruise at ${pace(dauntless.cruise)} km a minute, torpedo planes at ${pace(devastator.cruise)}. Your carriers make 0.85 km a minute, the support group 0.5.
- Endurance at cruise: fighters ${minutes(wildcat.endurance)} minutes, dive bombers ${minutes(dauntless.endurance)}, torpedo planes ${minutes(devastator.endurance)}. Time spent circling while a strike forms up counts. Combat and climbing burn more. Pilots turn back when they must to get home with about 12 minutes in hand. An aircraft that cannot land is lost.
- Each carrier launches roughly one aircraft every 15 to 30 seconds, and must steam into the wind to launch or land. Landing takes 40 to 70 seconds each, so a big strike coming home needs 20 minutes or more to get down. A deck cannot launch and land at the same time, and aircraft standing on deck block landings.
- After landing an aircraft needs 5 minutes to refuel. Fighters are then ready. Bombers and torpedo planes must also be armed below, which takes ${ARMING / 60} minutes; they stay armed until used or disarmed. Unarmed bombers can still search.
- Armed aircraft aboard, on deck or below, make every hit on that carrier far worse. A bare carrier stands five or six bombs; one full of armed aircraft may be lost to two or three. A bomb also craters the flight deck (no flying from it for 5 minutes) and usually destroys aircraft parked nearby.
- Dive bombers need height and a clear view of the target; beneath cloud they bomb from low level, with poorer results. Torpedo planes attack at wave height, slow and exposed; most torpedoes miss or are dodged, but a hit does twice the harm of a bomb.
- Ships have a fixed number of anti-aircraft guns, which can be knocked out for good. Fighters shoot down aircraft, and go for whatever they are sent at or see first, high or low.

YOUR ORDERS (your staff and pilots handle the details)
- {"do":"search","aircraft":n,"type":"bomber"|"fighter","bearing":deg,"arc":deg,"distance_km":km}: spreads the aircraft evenly across an arc centred on the bearing. A scout that finds ships closes in to identify them, then shadows them and keeps reporting while its fuel lasts.
- {"do":"patrol","fighters":n}: fighters circle over your fleet until low on fuel, and are sent at radar contacts.
- {"do":"arm","bombers":n,"torpedo_planes":n}: keep this many armed and waiting aboard, over the whole fleet, until you say otherwise. Fewer than now means disarming the ones below.
- {"do":"strike","target":"E1" or {"bearing":deg,"distance_km":km},"bombers":n,"torpedo_planes":n,"fighters":n,"escort":"bombers"|"torpedo_planes","wait_minutes":m,"aim":"carriers"|"escorts"}: armed aircraft are used first. If you ask for more than are armed, nobody launches until the rest have been armed; to strike at once, ask only for what is armed. Torpedo planes leave as soon as they are together, dive bombers a little later so as to arrive with them; wait_minutes after the first launch, squadrons leave with whoever is up. Squadrons find their own way and may get separated. A strike that finds nothing, or not the ships it was sent for, searches around the spot, then attacks what there is or returns.
- {"do":"redirect","op":n,"target":...}, {"do":"recall","op":n}. Fresh sightings of the same contact are passed to a strike by your staff; changing its target is up to you.
- {"do":"steer","heading":deg}, or with "group":"support" for the support group. Turning into the wind for flying is automatic.

Time stands still while you think. You will be asked again after wake_minutes (0.5 to 20), or sooner if something important happens. You have at most ${turns} turns, far more than you should need. Admirals in 1942 took a handful of big decisions in a day; giving no orders is often right.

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
