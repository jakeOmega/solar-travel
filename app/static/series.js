// A run of travel-time maps over successive dates, for the animation.
//
// Each date alone can be fitted, turned and mirrored in many equally good ways, so this picks a layout
// for each date that moves least from the one before.  A sudden move then means that travel times
// jumped, or, now and then, that the old layout stopped being a good fit.  The two are told apart.
import { align, directions, motion, problem } from "./fit.js";

const DAY_MS = 86400000;
export const daysBetween = (a, b) => (Date.parse(b) - Date.parse(a)) / DAY_MS;

/**
 * Trips that wait for a later date's better trip.  A ship can always wait, so arriving later than a
 * trip that leaves on a later date only means the search missed it.
 * frames: [{date, trips: Map of key to {trip, error}}], by date.  Returns new Maps, one per date.  A trip from another
 * date has that as `from`.
 */
export function useLaterTrips(frames) {
  const out = frames.map(f => new Map(f.trips));
  for (let k = frames.length - 2; k >= 0; k--) {
    const wait = daysBetween(frames[k].date, frames[k + 1].date);
    for (const [pair, { trip: later }] of out[k + 1]) {
      const now = out[k].get(pair);
      if (!later || !now || (now.trip && now.trip.arrive_day <= later.arrive_day + wait)) continue;
      out[k].set(pair, { ...now, trip: { ...later, depart_day: later.depart_day + wait, arrive_day: later.arrive_day + wait, from: later.from ?? frames[k + 1].date } });
    }
  }
  return out;
}

/**
 * For maps of the least delta-v: a trip found on one date is open on any other before it leaves, as long as it still
 * arrives within `within` days.  So each date takes the cheapest trip that any of them found.
 * Takes and returns the same as useLaterTrips.
 */
export function shareTrips(frames, within) {
  const day = frames.map(f => daysBetween(frames[0].date, f.date));
  return frames.map((frame, k) => new Map([...frame.trips].map(([pair, now]) => {
    let best = now.trip;
    frames.forEach((f, i) => {
      const trip = f.trips.get(pair)?.trip, wait = day[i] - day[k];
      if (!trip || (best && trip.dv_used_km_s >= best.dv_used_km_s)) return;
      const depart_day = trip.depart_day + wait, arrive_day = trip.arrive_day + wait;
      if (depart_day >= 0 && arrive_day <= within) best = { ...trip, depart_day, arrive_day, from: f.date };
    });
    return [pair, { ...now, trip: best }];
  })));
}

const LEAST = 0.1, TIMES_USUAL = 5;

/**
 * Sudden changes in a list of times, one per date (null: no trip).  A change is sudden if it is over a
 * tenth of the time itself and several times what is usual for this list from one date to the next.
 * Returns [{step, from, to}], where step k lies between dates k and k + 1.
 */
export function jumps(times) {
  const change = times.slice(1).map((t, k) => (t == null || times[k] == null ? null : Math.abs(t - times[k])));
  const sizes = change.filter(c => c != null).sort((a, b) => a - b), usual = sizes[sizes.length >> 1] ?? 0;
  const out = [];
  change.forEach((c, k) => {
    const from = times[k], to = times[k + 1];
    if (c == null ? (from == null) !== (to == null) : c > LEAST * Math.min(from, to) && c > TIMES_USUAL * usual) out.push({ step: k, from, to });
  });
  return out;
}

/**
 * Launch windows in a list of delta-v, one per date (null: no trip): dates that beat all those around them, with a rise
 * of over a tenth on both sides before anything as cheap.  The first and last dates don't count, as the best may lie outside.
 */
export function windows(sizes) {
  const rises = (k, step) => {
    let top = sizes[k];
    for (let i = k + step; i >= 0 && i < sizes.length; i += step) {
      if (sizes[i] == null) return true;
      if (sizes[i] < sizes[k] || (sizes[i] === sizes[k] && step < 0)) break;
      top = Math.max(top, sizes[i]);
    }
    return top > (1 + LEAST) * sizes[k];
  };
  return sizes.flatMap((s, k) => s != null && k > 0 && k < sizes.length - 1 && rises(k, -1) && rises(k, 1) ? [k] : []);
}

/** Root mean square distance between two lists of points. */
const spread = (X, Y) => Math.sqrt(X.reduce((s, p, i) => s + (p[0] - Y[i][0]) ** 2 + (p[1] - Y[i][1]) ** 2, 0) / X.length);

/** Bodies on both maps, as two lists of points. */
function shared(p, X, q, Y) {
  const both = p.ids.filter(id => q.ids.includes(id));
  return [both.map(id => X[p.ids.indexOf(id)]), both.map(id => Y[q.ids.indexOf(id)])];
}

/** How far Y is from X once turned, flipped and shifted to match. */
function distance(p, X, q, Y) {
  const [A, B] = shared(p, X, q, Y);
  return A.length ? spread(B.map(motion(B, A)), A) : 0;
}

/**
 * Y moved to match X, letting the bodies that hardly move decide, so that one body's jump
 * doesn't swing the whole map.
 */
function follow(p, X, q, Y) {
  const [A, B] = shared(p, X, q, Y);
  return A.length ? Y.map(steady(B, A, q.unit)) : Y;
}

/** The motion that does this for points B and A.  `pivot`: see motion(). */
function steady(B, A, unit, pivot) {
  let weights = A.map(() => 1), move;
  for (let i = 0; i < 12; i++) {
    move = motion(B, A, weights, pivot);
    weights = B.map(move).map((b, k) => 1 / Math.max(Math.hypot(b[0] - A[k][0], b[1] - A[k][1]), 1e-3 * unit));
  }
  return move;
}

/**
 * The maps of a run of dates with body `id` held at [0, 0]: each is turned or mirrored around it to
 * match the one before.  Where the body is missing, the others are matched without it.
 */
export function around(maps, id) {
  let last = null;
  return maps.map(map => {
    const ids = Object.keys(map.at), both = last ? ids.filter(b => last[b]) : [], unit = map.rms / map.share || 1;
    let move;
    if (both.length) move = steady(both.map(b => map.at[b]), both.map(b => last[b]), unit, both.indexOf(id));
    else { const c = map.at[id] ?? [0, 0]; move = p => [p[0] - c[0], p[1] - c[1]]; }
    const at = Object.fromEntries(ids.map(b => [b, move(map.at[b])]));
    if (at[id]) at[id] = [0, 0];
    last = { ...last, ...at };          // a body that comes back is matched to where it was last seen
    return { ...map, at };
  });
}

/** Root mean square change of the times both maps aim for. */
function timesMoved(p, q) {
  const all = p.pairs.map(o => [o.t, q.time(o.a, o.b)]).filter(([, t]) => t != null);
  return all.length ? Math.sqrt(all.reduce((s, [t, u]) => s + (t - u) ** 2, 0) / all.length) : 0;
}

const SAME = 0.01;       // layouts closer than this, as a share of the typical time, are one layout
const FRESH = 12;        // starts tried on each date besides the last date's layouts

/** A layout may fit a little worse than the best one if that keeps the map steady. */
const close = (cost, best, pairs) => Math.sqrt(cost / pairs) <= Math.max(1.15 * Math.sqrt(best / pairs), Math.sqrt(best / pairs) + 0.005);

/**
 * Fits every date.  targets[k](a, b): time on date k.  likes[k](id): real position.
 * Returns [{map, rearranged}], map as in fit(), or null when no trip is known.  `rearranged` is true
 * where the layout is a different one from the date before: bodies moved much more than times did.
 * `exact`: see problem() in fit.js.
 * `pause` is awaited between dates, so that the page stays alive; it may throw to give up.
 */
export async function sequence(ids, targets, likes, costName, pause = async () => {}, exact = null) {
  const steps = [];
  let last = [];
  for (const [k, target] of targets.entries()) {
    await pause(k);
    const p = problem(ids, target, costName, exact);
    if (!p) { steps.push(null); last = []; continue; }
    // the last date's layouts carried on, then fresh ones
    const before = steps[k - 1], carried = [];
    for (const { X } of last) {
      const at = p.ids.map((id, i) => X[before.p.ids.indexOf(id)] ?? [0.01 * p.unit * i, p.unit]);
      carried.push(p.settle(at));
    }
    const found = [], count = p.ids.length * (p.ids.length - 1) / 2;
    const same = (f, r) => Math.abs(f.cost - r.cost) < 1e-3 * (f.cost + 1e-6) && distance(p, f.X, p, r.X) < SAME * p.unit;
    const place = r => { if (!found.some(f => same(f, r))) found.push(r); };
    carried.forEach(place);
    for (const s of p.starts(likes[k], FRESH)) place(p.settle(s));
    const best = Math.min(...found.map(f => f.cost));
    const layouts = found.filter(f => close(f.cost, best, count));
    steps.push({ p, layouts, best, count });
    last = layouts;
  }

  // The run of layouts with the least movement, by dynamic programming.
  steps.forEach((s, k) => {
    if (!s) return;
    const before = steps[k - 1];
    for (const l of s.layouts) {
      const worse = (l.cost - s.best) / s.count;
      l.total = worse; l.back = -1;
      if (!before) continue;
      l.total = Infinity;
      before.layouts.forEach((b, i) => {
        const total = b.total + worse + (distance(before.p, b.X, s.p, l.X) / s.p.unit) ** 2;
        if (total < l.total) { l.total = total; l.back = i; }
      });
    }
  });
  const chosen = steps.map(() => -1);
  for (let k = steps.length - 1; k >= 0; k--) {
    if (!steps[k]) continue;
    const next = steps[k + 1] && steps[k + 1].layouts[chosen[k + 1]];
    chosen[k] = next ? next.back : steps[k].layouts.reduce((m, l, i, all) => (l.total < all[m].total ? i : m), 0);
  }
  let previous = null;
  return steps.map((s, k) => {
    if (!s) { return null; }
    const l = s.layouts[chosen[k]];
    const X = previous ? follow(previous.p, previous.X, s.p, l.X) : align(l.X, directions(s.p.ids, likes[k]));
    const map = s.p.map(X, l.cost), moved = previous ? distance(previous.p, previous.X, s.p, X) : 0;
    const rearranged = moved > 0.03 * s.p.unit && moved > 2 * timesMoved(map, previous.p);
    previous = { p: s.p, X };
    return { map, rearranged, best: s.best };
  });
}
