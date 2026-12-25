// The sums behind the reachability map: which trip counts, how time is laid out on the slider, what a ship can do.
import { safeArrival } from "./arrive.js";

const G0 = 9.80665;

/** What a ship can do: exhaust speed and delta-v in km/s, acceleration at start and end in g. */
export function abilities(s) {
  const ve = s.isp_s * G0 / 1000, end = s.thrust_n / (s.dry_t * 1000 * G0);
  return { ve, dv: ve * Math.log1p(s.propellant_ratio), start: end / (1 + s.propellant_ratio), end };
}

/**
 * The trip that shows how soon a body can be reached, or null.  Trips whose instant burns would really fill
 * much of the trip come out too quick, so one counts only if there is nothing better, and is marked rough.
 */
export function soonest(trips) {
  const first = list => list.reduce((a, b) => (a && a.arrive_day <= b.arrive_day ? a : b), null);
  const sure = first(trips.filter(t => safeArrival(t) !== null));
  const trip = sure ?? first(trips);
  return trip && { trip, rough: !sure };
}

/**
 * The slider's time scale, from 0 at the date to 1 at `end` days.  Time runs evenly up to about the first
 * arrival and ever faster after it, because arrivals can be days apart at first and decades apart later.
 */
export function timeScale(first, end) {
  const unit = Math.max(Math.min(first, end), end / 1e6), top = Math.asinh(end / unit);
  return { end, day: u => Math.min(end, unit * Math.sinh(u * top)), at: day => Math.asinh(day / unit) / top };
}

const YEAR = 365.25;
const ROUND = [1 / 1440, 1 / 144, 1 / 24, 0.25, 1, 3, 10, 30, 100, YEAR, 3 * YEAR, 10 * YEAR, 30 * YEAR, 100 * YEAR, 300 * YEAR];

/** Round times to mark on the scale, at least `gap` of its length apart, longest first. */
export function marks(scale, gap) {
  const out = [];
  for (const day of ROUND.filter(d => d <= scale.end).reverse()) {
    if (!out.length || out.at(-1).at - scale.at(day) >= gap) out.push({ day, at: scale.at(day) });
  }
  return out.filter(m => m.at >= gap);
}

/** Squeezes distances from the Sun, in AU, so that Mercury and Eris fit on one map.  Directions stay true. */
export function squeeze(p) {
  const r = Math.hypot(...p), k = r > 1e-9 ? Math.log1p(r / 0.3) / r : 0;
  return p.map(x => x * k);
}
