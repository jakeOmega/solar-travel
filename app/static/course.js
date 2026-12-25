// The race itself, without the page: where each ship is at a moment, who arrives first, and how
// fast the clock runs.

import { bodyAt, locate } from "./map.js";

/** One ship's trip, as something to follow through time. */
export class Course {
  constructor(trip, origin, destination) {
    Object.assign(this, { trip, origin, destination });
    let sum = 0;
    this.flown = trip.path.pos.map((p, i, all) => sum += i ? Math.hypot(...p.map((v, k) => v - all[i - 1][k])) : 0);
  }

  /** "waiting", "flying" or "arrived". */
  state(day) { return day < this.trip.depart_day ? "waiting" : day < this.trip.arrive_day ? "flying" : "arrived"; }

  /** Position in AU.  The ship stays with its origin before it leaves and its destination afterwards. */
  at(day, eph) {
    const state = this.state(day), { pos } = this.trip.path;
    if (state !== "flying") return bodyAt(eph, state === "waiting" ? this.origin : this.destination, day);
    const [i, f] = locate(this.trip.path.day, day);
    return pos[i].map((v, k) => v + f * (pos[i + 1][k] - v));
  }

  /** Share of its own route behind it, its speed in km/s, and whether its engine is on. */
  progress(day) {
    const state = this.state(day), { path } = this.trip;
    if (state !== "flying") return { state, share: state === "waiting" ? 0 : 1, speed: null, burning: false };
    const [i, f] = locate(path.day, day), mix = a => a[i] + f * (a[i + 1] - a[i]);
    return { state, share: mix(this.flown) / this.flown.at(-1), speed: mix(path.speed_km_s), burning: path.thrust[i] };
  }
}

/** Share of the trip spent burning in a solve that treats burns as instant; 0 for an exact one. */
export const ignoredBurn = t => t.model !== "impulsive" ? 0
  : t.events.reduce((s, e) => s + e.burn_days, 0) / (t.arrive_day - t.depart_day);

/** Racers with a trip, soonest arrival first. */
export const finishers = racers => racers.filter(r => r.trip).sort((a, b) => a.trip.arrive_day - b.trip.arrive_day);

/**
 * How playback (0 to 1) maps to days.  A steady clock would show a fast ship for an instant and
 * then a slow one for the rest, so the clock can also start slow and speed up as it goes: the days
 * each second covers grow with the days already gone.
 */
export function pace(first, last, steady) {
  if (steady) return { day: u => u * last, at: d => d / last, rate: () => last };
  const a = first / 2, k = Math.log1p(last / a);
  return { day: u => u >= 1 ? last : a * Math.expm1(k * u), at: d => Math.log1p(d / a) / k, rate: u => a * k * Math.exp(k * u) };
}
