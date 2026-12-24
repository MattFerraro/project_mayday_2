/** What an admiral, human or machine, can order, and what they are told. Bearings are compass degrees, distances kilometres. */

export type Target = string | { bearing: number; distance_km: number };
export type Order =
  | { do: 'search'; aircraft: number; type?: 'fighter' | 'bomber'; bearing: number; arc: number; distance_km: number }
  | { do: 'patrol'; fighters: number }
  | { do: 'strike'; target: Target; bombers: number; torpedo_planes?: number; fighters: number; escort?: 'bombers' | 'torpedo_planes'; wait_minutes?: number; aim?: 'carriers' | 'escorts' }
  | { do: 'arm'; bombers: number; torpedo_planes: number }
  | { do: 'redirect'; op: number; target: Target }
  | { do: 'recall'; op: number }
  | { do: 'steer'; heading: number; group?: 'support' };
export interface Decision { orders: Order[]; /** Minutes until the admiral wants to be asked again, if nothing important happens first. */ wake_minutes: number; note?: string }

export interface Report {
  minutes: number;
  why: string[];
  wind: { from: number; knots: number };
  flagship: { east: number; north: number; heading: number };
  carriers: { name: string; hull: number; guns: string; craters: number; burning: boolean; on_deck: Count; ready_below: Count; arming_below: Count; unarmed_below: Count; refitting_below: Count }[];
  other_ships: { cruisers: number; destroyers: number; oilers: number };
  support_group?: { bearing: number; distance_km: number; heading: number };
  sky: { over_fleet: string; cloud_banks: { bearing: number; distance_km: number; radius_km: number }[] };
  operations: { op: number; kind: string; state: string; aircraft: number; lost: number; bearing: number; distance_km: number; fuel_minutes: number }[];
  enemy: { name: string; bearing: number; distance_km: number; course: number; seems_to_be: string; carriers: number; seen_burning: number; hits_claimed: number; seen_minutes_ago: number; reports: string[] }[];
  radar: { bearing: number; distance_km: number; aircraft: number }[];
  news: string[];
  losses: Count;
}
export interface Count { fighters: number; bombers: number; torpedo_planes: number }

export interface Admiral { readonly name: string; decide(report: Report): Decision | Promise<Decision> }

const isTarget = (t: unknown): t is Target =>
  typeof t === 'string' || (!!t && typeof t === 'object' && Number.isFinite((t as { bearing: number }).bearing) && Number.isFinite((t as { distance_km: number }).distance_km));
/** Keep only well-formed orders: admirals may be language models. Returns complaints about the rest. */
export function checkDecision(raw: unknown): { decision: Decision; problems: string[] } {
  const problems: string[] = [], d = (raw ?? {}) as Partial<Decision>;
  const orders = (Array.isArray(d.orders) ? d.orders : []).slice(0, 12).filter((o): o is Order => {
    const n = (k: string) => Number.isFinite((o as unknown as Record<string, number>)?.[k]);
    const good = o && typeof o === 'object' && (
      (o.do === 'search' && n('aircraft') && n('bearing') && n('arc') && n('distance_km')) || (o.do === 'patrol' && n('fighters')) || (o.do === 'arm' && n('bombers') && n('torpedo_planes')) ||
      (o.do === 'strike' && isTarget(o.target) && n('bombers') && n('fighters')) || (o.do === 'redirect' && n('op') && isTarget(o.target)) ||
      (o.do === 'recall' && n('op')) || (o.do === 'steer' && n('heading')));
    if (!good) problems.push(`Order not understood: ${JSON.stringify(o)?.slice(0, 160)}`);
    return !!good;
  });
  const wake = Number(d.wake_minutes);
  return { decision: { orders, wake_minutes: Number.isFinite(wake) ? Math.max(0.5, Math.min(20, wake)) : 5, note: typeof d.note === 'string' ? d.note.slice(0, 600) : undefined }, problems };
}
