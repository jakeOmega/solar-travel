// Finds the lowest value of one input that still arrives in time.
//
// Arrival does not improve smoothly with the input: slow trips are not always solved to the
// best answer, and too much propellant makes a ship slower.  So this looks over a range of
// values instead of just halving the gap, and looks again below every answer it finds.

const round = x => +x.toPrecision(4);
const spread = (a, b, n) => Array.from({ length: n }, (_, i) => a * (b / a) ** (i / (n - 1)));

/**
 * solve(x) resolves to the earliest arrival in days, or null when there is no trip.
 * `start`, if given, is a value known to do, and only lower ones count then.
 * Returns { lowest, atFloor, soonest: { x, day } }.  lowest is null if nothing arrives by day `by`.
 */
export async function findLowest({ lo, hi, by, solve, start, parallel = 4 }) {
  const seen = new Map();
  if (start) { hi = start; seen.set(start, -Infinity); }

  async function tryAll(values) {
    const todo = [...new Set(values.map(x => Math.min(hi, Math.max(lo, round(x)))))].filter(x => !seen.has(x));
    await Promise.all(Array.from({ length: parallel }, async () => {
      while (todo.length) {
        const x = todo.shift();
        seen.set(x, await solve(x));
      }
    }));
  }
  const inTime = x => seen.get(x) !== null && seen.get(x) <= by;
  const lowest = () => Math.min(...[...seen.keys()].filter(inTime));       // Infinity if none
  const soonest = () => [...seen].filter(([, day]) => day !== null).sort((a, b) => a[1] - b[1] || a[0] - b[0])[0];
  const next = (x, side) => {
    const others = [...seen.keys()].filter(y => (y - x) * side > 0).map(y => [Math.abs(y - x), y]).sort((a, b) => a[0] - b[0]);
    return others[0]?.[1] ?? x;
  };

  if (!start) await tryAll(spread(lo, hi, Math.max(8, Math.ceil(3 * Math.log10(hi / lo)) + 1)));
  // the values that arrive in time may lie between two of those, around the soonest arrival
  for (let i = 0; i < 4 && lowest() === Infinity && soonest(); i++) {
    const x = soonest()[0];
    await tryAll(spread(next(x, -1), next(x, 1), 9));
  }

  let best = lowest();
  while (best < Infinity) {
    await tryAll(spread(Math.max(lo, best / 2.5), best, 17));
    if (lowest() < best) { best = lowest(); continue; }
    for (let below = next(best, -1); best / below > 1.0005;) {             // close in
      const tried = seen.size;
      await tryAll(spread(below, best, 6));
      best = lowest();
      below = next(best, -1);
      if (seen.size === tried) break;
    }
    const found = best;
    await tryAll(spread(Math.max(lo, best * 0.94), best, 10));
    best = lowest();
    if (best === found) break;
  }
  const s = soonest();
  return { lowest: best < Infinity ? best : null, atFloor: best <= lo, soonest: s ? { x: s[0], day: s[1] } : null };
}

/** A value of x with four digits that is no less. */
export const roundUp = x => { const near = round(x); return near < x ? round(x * 1.0005) : near; };

/** The soonest day by which one of these trips can be counted on to arrive, or null. */
export function soonestArrival(trips) {
  const days = trips.map(safeArrival).filter(day => day !== null);
  return days.length ? Math.min(...days) : null;
}

/**
 * When a trip can be counted on to arrive, in days, or null if it can't be.  Trips solved with
 * instant burns come out too quick: a real burn lags an instant one by about half its length.
 * Once burns fill over a fifth of the trip, that correction is no longer good enough.
 */
export function safeArrival(trip) {
  const landed = trip.arrive_day + (trip.down?.days ?? 0);
  if (trip.model !== "impulsive") return landed;
  const burning = trip.events.reduce((s, e) => s + e.burn_days, 0);
  return burning > 0.2 * (trip.arrive_day - trip.depart_day) ? null : landed + burning / 2;
}
