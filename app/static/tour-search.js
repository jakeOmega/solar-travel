// Finds the order in which to visit a set of bodies so that the tour ends soonest.
//
// A ship may always wait, so reaching a body sooner never makes the rest of a tour later. The best
// tour is then made of best parts: for each set of bodies visited and the one the ship is at, only the
// earliest time matters. bestOrder() searches those states, most promising first (A*).
//
// Times are days after the start of the tour's date. A tour is over when its last stay ends, or on
// returning to the start.

/** How much quicker than the quickest one seen the search supposes a leg might still be. */
const SLACK = 0.9;
const SAMPLES = 5;

/** Solved legs. `ask(a, b, ready, dv)` resolves to { depart, arrive, ... } or null. */
export class Legs {
  constructor(ask) { this.ask = ask; this.solved = new Map(); this.waiting = new Map(); this.count = 0; }

  list(a, b, dv) {
    const key = `${a}>${b}@${dv}`;
    if (!this.solved.has(key)) this.solved.set(key, []);
    return this.solved.get(key);
  }
  /** The answer, if it is known: a ship ready at any time from the one asked about to that trip's departure takes that trip. */
  known(a, b, ready, dv) {
    return this.list(a, b, dv).find(s => s.ready === ready || (s.trip && s.ready <= ready && ready <= s.trip.depart))?.trip;
  }
  /** No arrival can be sooner than that of a ship which was ready earlier. */
  floor(a, b, ready, dv) {
    let day = 0;
    for (const s of this.list(a, b, dv)) if (s.trip && s.ready <= ready) day = Math.max(day, s.trip.arrive);
    return day;
  }
  async find(a, b, ready, dv) {
    const known = this.known(a, b, ready, dv);
    if (known !== undefined) return known;
    const key = `${a}>${b}@${dv}@${ready}`;
    if (!this.waiting.has(key)) {
      this.waiting.set(key, this.ask(a, b, ready, dv).then(trip => {
        this.count++;
        this.list(a, b, dv).push({ ready, trip });
        return trip;
      }).finally(() => this.waiting.delete(key)));
    }
    return this.waiting.get(key);
  }
}

/** Runs work(item) on every item, a few at a time. */
async function each(items, parallel, work) {
  const todo = [...items];
  await Promise.all(Array.from({ length: parallel }, async () => { while (todo.length) await work(todo.shift()); }));
}

/**
 * The shortest way to finish from every state, if legs always took `cost[from][to]`. Places are numbered: stops first,
 * then the start. rest[left * (n + 1) + at], where `left` has a bit for each stop still to visit.
 */
function finishTimes(cost, stays, back) {
  const n = stays.length, rest = new Float64Array((n + 1) << n).fill(Infinity), next = new Int8Array(rest.length).fill(-1);
  for (let left = 0; left < 1 << n; left++) for (let at = 0; at <= n; at++) {
    const here = left * (n + 1) + at;
    if (!left) { rest[here] = back ? cost[at][n] : 0; continue; }
    for (let to = 0; to < n; to++) {
      if (!(left >> to & 1) || to === at) continue;
      const total = cost[at][to] + stays[to] + rest[(left ^ 1 << to) * (n + 1) + to];
      if (total < rest[here]) { rest[here] = total; next[here] = to; }
    }
  }
  const order = () => {
    const out = [];
    for (let left = (1 << n) - 1, at = n; left;) {
      at = next[left * (n + 1) + at];
      if (at < 0) return null;
      out.push(at);
      left ^= 1 << at;
    }
    return out;
  };
  return { rest, order };
}

/** Flies the stops in this order. `share(i)` is the delta-v of leg i. Null if a leg has no trip. */
async function fly({ start, stops, stays, back, legs }, order, share) {
  const places = order.map(i => stops[i]), found = [];
  let ready = 0, at = start;
  for (const [i, to] of (back ? [...places, start] : places).entries()) {
    const dv = share(i), trip = await legs.find(at, to, ready, dv);
    if (!trip) return null;
    const stay = i < order.length ? stays[order[i]] : 0;
    found.push({ from: at, to, ready, dv, stay, ...trip });
    ready = trip.arrive + stay;
    at = to;
  }
  return { order, legs: found, end: ready };
}

/** The quickest each leg was at a few dates spread over a tour's likely length. */
async function quickest({ start, stops, stays, back, legs, parallel, last }, dv) {
  const places = [...stops, start], n = stops.length;
  const fast = places.map(() => places.map(() => Infinity));
  const pairs = places.flatMap((_, a) => places.map((_, b) => [a, b])).filter(([a, b]) => a !== b && (b < n || back));
  const sample = day => each(pairs, parallel, async ([a, b]) => {
    const trip = await legs.find(places[a], places[b], day, dv);
    if (trip) fast[a][b] = Math.min(fast[a][b], trip.arrive - day);
  });
  await sample(0);
  const guess = Math.min(finishTimes(fast, stays, back).rest.at(-1), last);
  const length = isFinite(guess) ? guess : 3650;
  for (let i = 1; i < SAMPLES; i++) await sample(Math.round(length * i / SAMPLES));
  return fast;
}

/** Stops that no sampled trip reaches. */
const cutOff = (fast, stops) => stops.filter((_, i) => fast.every(row => row[i] === Infinity));

/**
 * The best order when every leg has the same budget. `tour` has start, stops (ids), stays (days, one per stop), back,
 * legs (a Legs), parallel, and last: the latest day a leg may start. `better` hears of each better tour.
 * Resolves to { best, cut }: best is null if no tour was found, and cut lists the stops out of reach.
 */
export async function bestOrder(tour, dv, better = () => {}) {
  const { start, stops, stays, back, legs, parallel } = tour, n = stops.length, places = [...stops, start];
  const fast = await quickest(tour, dv), cut = cutOff(fast, tour.stops);
  let least, best = null;                       // least: the shortest way to finish from each state
  const plan = () => finishTimes(fast.map(row => row.map(x => x * SLACK)), stays, back);
  const offer = found => { if (found && (!best || found.end < best.end)) { best = found; better(found); } };
  const first = plan();
  least = first.rest;
  if (first.order()) offer(await fly(tour, first.order(), () => dv));

  // An entry is a state the ship can be in, or one more leg that hasn't been solved yet (`to` is set), with
  // `day` the soonest it could be ready after that leg.
  const open = [{ left: (1 << n) - 1, at: n, day: 0, path: null }], seen = new Map();
  const bound = e => e.home ? e.day : e.day + (e.to === undefined ? least[e.left * (n + 1) + e.at] : least[e.left * (n + 1) + e.to]);
  let busy = 0, wake = [];
  const stir = () => { for (const f of wake.splice(0)) f(); };

  function expand(e) {
    const key = e.left * (n + 1) + e.at;
    if (seen.get(key) <= e.day) return;
    seen.set(key, e.day);
    const next = stops.map((_, i) => i).filter(i => e.left >> i & 1);
    if (!next.length && !back) return finish(e);
    for (const to of next.length ? next : [n]) {
      const soonest = Math.max(e.day + SLACK * fast[e.at][to], legs.floor(places[e.at], places[to], e.day, dv));
      if (soonest < Infinity) open.push({ left: next.length ? e.left ^ 1 << to : 0, at: e.at, to, home: !next.length, day: soonest + (next.length ? stays[to] : 0), from: e });
    }
  }
  function finish(e) {
    const found = [];
    for (let x = e.path; x; x = x.before) found.unshift(x.leg);
    offer({ order: found.slice(0, n).map(l => stops.indexOf(l.to)), legs: found, end: e.day });
  }
  async function worker() {
    for (;;) {
      let pick = -1, low = best ? best.end - 1e-6 : Infinity;
      open.forEach((e, i) => { const b = bound(e); if (b < low) { low = b; pick = i; } });
      if (pick < 0) {
        if (!busy) return stir();
        await new Promise(f => wake.push(f));
        continue;
      }
      const e = open[pick];
      open[pick] = open.at(-1); open.pop();
      if (e.to === undefined) { expand(e); stir(); continue; }
      busy++;
      try {
        const { from, to } = e, trip = await legs.find(places[from.at], places[to], from.day, dv);
        if (trip) {
          if (trip.arrive - from.day < fast[from.at][to]) {
            const news = trip.arrive - from.day < SLACK * fast[from.at][to];
            fast[from.at][to] = trip.arrive - from.day;
            if (news) least = plan().rest;
          }
          const stay = e.home ? 0 : stays[to], day = trip.arrive + stay;
          const path = { before: from.path, leg: { from: places[from.at], to: places[to], ready: from.day, dv, stay, ...trip } };
          if (e.home) finish({ day, path }); else open.push({ left: e.left, at: to, day, path });
        }
      } finally { busy--; stir(); }
    }
  }
  await Promise.all(Array.from({ length: parallel }, worker));
  return { best, cut };
}

/** Every order one step away: a run of stops turned around, or one stop moved. */
function neighbours(order) {
  const out = new Map(), put = o => out.set(o.join(), o);
  for (let i = 0; i < order.length; i++) for (let j = 0; j < order.length; j++) {
    if (i < j) put([...order.slice(0, i), ...order.slice(i, j + 1).reverse(), ...order.slice(j + 1)]);
    if (i !== j) { const o = [...order], [x] = o.splice(i, 1); o.splice(j, 0, x); put(o); }
  }
  out.delete(order.join());
  return [...out.values()];
}

/** The split of `units` among legs with the least total time, where times[i][u] is leg i's time on u units. */
export function divide(times, units) {
  let total = new Float64Array(units + 1);          // total[u]: the legs so far, on u units or fewer
  const chosen = [];
  for (const time of times) {
    const now = new Float64Array(units + 1).fill(Infinity), pick = new Int32Array(units + 1);
    for (let u = 0; u <= units; u++) for (let mine = 0; mine <= u; mine++) {
      const t = total[u - mine] + time[mine];
      if (t < now[u]) { now[u] = t; pick[u] = mine; }
    }
    chosen.push(pick);
    total = now;
  }
  if (total[units] === Infinity) return null;
  const out = [];
  for (let i = times.length - 1, u = units; i >= 0; i--) { out.unshift(chosen[i][u]); u -= chosen[i][u]; }
  return out;
}

const UNITS = 400;

/** Shifts delta-v between the legs of a tour while that makes it end sooner. */
async function share(tour, order, from, total) {
  const { legs, parallel, least } = tour;
  let best = from, width = 1;
  for (let round = 0; round < 8 && width > 0.1; round++) {
    const tries = [-0.5, -0.3, -0.15, -0.05, 0, 0.05, 0.15, 0.3, 0.6].map(x => Math.exp(1.4 * width * x));
    const curves = best.legs.map(() => []);
    await each(best.legs.flatMap((leg, i) => tries.map(k => [leg, i, leg.dv * k])), parallel, async ([leg, i, want]) => {
      const dv = tidy(Math.min(total, Math.max(least, want))), trip = await legs.find(leg.from, leg.to, leg.ready, dv);
      if (trip) curves[i].push([dv, trip.arrive - leg.ready]);
    });
    const times = curves.map(curve => {
      curve.sort((a, b) => a[0] - b[0]);
      return Array.from({ length: UNITS + 1 }, (_, u) => {
        const dv = total * u / UNITS, k = curve.findIndex(c => c[0] >= dv);
        if (k < 0) return curve.length ? curve.at(-1)[1] : Infinity;
        if (curve[k][0] === dv) return curve[k][1];
        if (!k) return Infinity;
        const [a, b] = [curve[k - 1], curve[k]];
        return a[1] + (b[1] - a[1]) * (dv - a[0]) / (b[0] - a[0]);
      });
    });
    const units = divide(times, UNITS);
    const found = units && await fly(tour, order, i => tidy(total * units[i] / UNITS));
    if (found && found.end < best.end - 1e-6) best = found; else width /= 2;
  }
  return best;
}
/**
 * Moves delta-v from one leg to another while that helps. share() judges each leg at the date it now leaves, so it can miss
 * a split that brings a later leg to a better date. This flies the whole tour for every move, so it is kept for the last.
 */
async function polish(tour, best, total) {
  const pairs = best.legs.flatMap((_, i) => best.legs.map((_, j) => [i, j])).filter(([i, j]) => i !== j);
  for (let step = 0.08; step > 0.01;) {
    const from = best, dv = from.legs.map(l => l.dv);
    await each(pairs, tour.parallel, async ([i, j]) => {
      const moved = dv.map((x, k) => k === i ? tidy(x - step * total) : k === j ? tidy(x + step * total) : x);
      const found = moved[i] >= tour.least ? await fly(tour, from.order, k => moved[k]) : null;
      if (found && found.end < best.end) best = found;
    });
    if (best === from) step /= 2;
  }
  return best;
}

/** Five digits, rounded down so that shares never add up to more than the total. */
const tidy = x => { if (!(x > 0)) return 0; const ten = 10 ** (Math.floor(Math.log10(x)) - 4); return +(Math.floor(x / ten + 1e-6) * ten).toPrecision(5); };

/**
 * The best tour found when all legs share one budget. Which split is best depends on the order and the other way around, so
 * this improves an order step by step, then splits the budget for the best few. The result may not be the best possible.
 * `tour` also has least: the smallest budget the solver takes.
 */
export async function bestShared(tour, total, better = () => {}) {
  const { stops, stays, back, parallel, least } = tour, n = stops.length;
  const count = n + (back ? 1 : 0), equal = tidy(total / count);
  if (equal < least) return { best: null, cut: [] };
  const fast = await quickest(tour, equal), cut = cutOff(fast, tour.stops), tried = new Map();
  let best = null;
  const offer = found => { if (found && (!best || found.end < best.end)) { best = found; better(found); } };
  // Time goes roughly as distance over delta-v, and then the best shares go as the square root of distance.
  const root = fast.map(row => row.map(Math.sqrt));
  async function score(order) {
    const key = order.join();
    if (!tried.has(key)) {
      const route = [n, ...order, ...(back ? [n] : [])], weights = route.slice(1).map((to, i) => root[route[i]][to]);
      const sum = weights.reduce((a, b) => a + b, 0);
      const rooted = isFinite(sum) ? await fly(tour, order, i => tidy(Math.max(least, total * weights[i] / sum))) : null;
      const found = rooted && rooted.legs.reduce((s, l) => s + l.dv, 0) <= total ? rooted : await fly(tour, order, () => equal);
      tried.set(key, found);
      offer(found);
    }
    return tried.get(key)?.end ?? Infinity;
  }
  const none = stays.map(() => 0);
  for (const seed of [finishTimes(root, none, back).order(), finishTimes(fast, none, back).order()]) {
    if (!seed) continue;
    for (let at = seed, day = await score(seed); ;) {
      let next = null;
      await each(neighbours(at), parallel, async o => { const d = await score(o); if (d < day) { day = d; next = o; } });
      if (!next) break;
      at = next;
    }
  }
  const top = [...tried.values()].filter(Boolean).sort((a, b) => a.end - b.end).slice(0, 5);
  for (const t of top) offer(await share(tour, t.order, t, total));
  if (best) offer(await polish(tour, best, total));
  return { best, cut };
}

/** The tour in the order given, each leg on the same budget. Null if a leg has no trip. */
export const inOrder = (tour, dv) => fly(tour, tour.stops.map((_, i) => i), () => dv);
