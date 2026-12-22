import type { ControllerFactory } from '../sim/controller.ts';
import { baseline, drone } from './baseline.ts';
import { fromCarrier } from './carrier.ts';

/** Go once round the circuit and land again, for ever: flight deck practice. */
const circuits: ControllerFactory = (info) => {
  let since = 0;
  const wrapped = fromCarrier(drone)(info) as ReturnType<ControllerFactory> & { wantsHome: () => boolean };
  wrapped.wantsHome = () => { since++; if (since < 30 * 25) return false; since = 0; return true; };
  return wrapped;
};

/** Every pilot that can be named on the command line or picked in a menu. */
export const PILOTS: Record<string, ControllerFactory> = { baseline: fromCarrier(baseline), drone, circuits };
