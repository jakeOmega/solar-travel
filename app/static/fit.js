// Places bodies on a plane so that distances match travel times (metric multidimensional scaling).
//
// The cost is the sum over pairs of w (d - t)^2, d being the map distance and t the target time.
// It has many local minima, so the descent (SMACOF, which never increases the cost) runs from
// several starts and the best result wins.  Starts are seeded: the same times give the same map.

export const COSTS = {
  days: () => 1,             // squared error in days: long trips dominate
  share: t => 1 / (t * t),   // squared error as a share of each trip
};

const MAX_STEPS = 4000;

function random(seed) {      // mulberry32
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

const gap = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

function costOf(X, pairs) {
  let s = 0;
  for (const { i, j, t, w } of pairs) s += w * (gap(X[i], X[j]) - t) ** 2;
  return s;
}

function invert(M) {         // Gauss-Jordan with pivoting; M is small and positive definite
  const n = M.length, A = M.map((r, i) => [...r, ...r.map((_, j) => +(i === j))]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    [A[c], A[p]] = [A[p], A[c]];
    const d = A[c][c];
    for (let k = 0; k < 2 * n; k++) A[c][k] /= d;
    for (let r = 0; r < n; r++) if (r !== c) {
      const f = A[r][c];
      if (f) for (let k = 0; k < 2 * n; k++) A[r][k] -= f * A[c][k];
    }
  }
  return A.map(r => r.slice(n));
}

function descend(X, pairs, V) {
  const n = X.length;
  let cost = costOf(X, pairs);
  for (let step = 0; step < MAX_STEPS; step++) {
    const B = X.map(() => [0, 0]);
    for (const { i, j, t, w } of pairs) {
      const d = gap(X[i], X[j]);
      if (d < 1e-12) continue;
      for (const k of [0, 1]) {
        const f = w * t / d * (X[i][k] - X[j][k]);
        B[i][k] += f; B[j][k] -= f;
      }
    }
    const Y = X.map((_, i) => [0, 1].map(k => { let s = 0; for (let j = 0; j < n; j++) s += V[i][j] * B[j][k]; return s; }));
    const next = costOf(Y, pairs), done = cost - next <= 1e-11 * cost;
    X = Y; cost = next;
    if (done) break;
  }
  return { X, cost };
}

const TURNS = Array.from({ length: 24 }, (_, k) => [Math.cos(k * Math.PI / 12), Math.sin(k * Math.PI / 12)]);

/**
 * A good start for descendAround(): from `X`, each point in turn goes to the best of 24 directions around `pin`.
 * Points held on circles pass each other badly in a descent, so without this fewer starts end at the best map.
 */
function spreadAround(X, pin, pairs) {
  X = X.map(p => [p[0] - X[pin][0], p[1] - X[pin][1]]);
  const time = X.map(() => null), others = X.map(() => []);
  for (const { i, j, t, w } of pairs) {
    if (i === pin || j === pin) time[i === pin ? j : i] = t;
    else { others[i].push([j, t, w]); others[j].push([i, t, w]); }
  }
  for (let round = 0; round < 3; round++) X.forEach((p, i) => {
    if (i === pin) return;
    const r = time[i] ?? Math.hypot(...p);
    let least = Infinity;
    for (const [c, s] of TURNS) {
      const q = [r * c, r * s], cost = others[i].reduce((sum, [j, t, w]) => sum + w * (gap(q, X[j]) - t) ** 2, 0);
      if (cost < least) { least = cost; X[i] = q; }
    }
  });
  return X;
}

/**
 * The same descent with point `pin` held at [0, 0] and every point with a known time to it held at exactly that
 * distance, so that only its direction is free.  Points move one at a time: what lowers the cost for a point is a
 * step to the mean of where its pairs want it (as above), or the nearest place to that on its circle, which is the
 * lowest the bound on the cost goes there.  So the cost never rises here either.
 */
function descendAround(start, pin, pairs) {
  const n = start.length, circle = Array(n).fill(null), others = start.map(() => []);
  for (const { i, j, t, w } of pairs) {
    if (i === pin || j === pin) circle[i === pin ? j : i] = t;
    else { others[i].push([j, t, w]); others[j].push([i, t, w]); }
  }
  const onCircle = (i, p) => {
    const r = Math.hypot(...p);
    return circle[i] == null ? p : r < 1e-12 ? [circle[i], 0] : [p[0] / r * circle[i], p[1] / r * circle[i]];
  };
  const X = start.map((p, i) => i === pin ? [0, 0] : onCircle(i, [p[0] - start[pin][0], p[1] - start[pin][1]]));
  let cost = costOf(X, pairs);
  for (let step = 0; step < MAX_STEPS; step++) {
    others.forEach((list, i) => {
      if (!list.length) return;
      let x = 0, y = 0, all = 0;
      for (const [j, t, w] of list) {
        const d = gap(X[i], X[j]), f = d < 1e-12 ? 0 : t / d;
        x += w * (X[j][0] + f * (X[i][0] - X[j][0])); y += w * (X[j][1] + f * (X[i][1] - X[j][1])); all += w;
      }
      X[i] = onCircle(i, [x / all, y / all]);
    });
    const next = costOf(X, pairs), done = cost - next <= 1e-11 * cost;
    cost = next;
    if (done) break;
  }
  return { X, cost };
}

/**
 * The turn, flip and shift (never a stretch) that brings points X closest to the points `like`, as a
 * function on points.  Weights say how much each pair of points counts.  With `pivot`, that point of X
 * lands exactly on its partner and the rest only turn or flip around it.
 */
export function motion(X, like, weights = X.map(() => 1), pivot = -1) {
  const all = weights.reduce((s, w) => s + w, 0);
  const mean = P => [0, 1].map(k => P.reduce((s, p, i) => s + weights[i] * p[k], 0) / all);
  const [a, b] = pivot < 0 ? [mean(X), mean(like)] : [X[pivot], like[pivot]];
  let best = null;
  for (const flip of [1, -1]) {
    let c = 0, s = 0;
    X.forEach((p, i) => {
      const x = p[0] - a[0], y = flip * (p[1] - a[1]), u = like[i][0] - b[0], v = like[i][1] - b[1];
      c += weights[i] * (x * u + y * v); s += weights[i] * (x * v - y * u);
    });
    const size = Math.hypot(c, s);
    if (!best || size > best.size * (1 + 1e-9)) best = { size, flip, c: size ? c / size : 1, s: size ? s / size : 0 };
  }
  return p => {
    const x = p[0] - a[0], y = best.flip * (p[1] - a[1]);
    return [b[0] + best.c * x - best.s * y, b[1] + best.s * x + best.c * y];
  };
}

/** Turn and flip X to sit as close as possible to the directions in `like`, centred on 0. */
export function align(X, like) {
  const mean = [0, 1].map(k => like.reduce((s, p) => s + p[k], 0) / like.length);
  return X.map(motion(X, like.map(p => [p[0] - mean[0], p[1] - mean[1]])));
}

/** Bodies joined to the largest group by known times.  The rest cannot be placed. */
export function connected(ids, times) {
  let best = [];
  const left = new Set(ids);
  while (left.size) {
    const group = [[...left][0]];
    left.delete(group[0]);
    for (const a of group) for (const b of [...left]) if (times(a, b) != null) { left.delete(b); group.push(b); }
    if (group.length > best.length) best = group;
  }
  return ids.filter(i => best.includes(i));
}

/**
 * Prepares a fit.  ids: body ids.  target(a, b): symmetric time, or null if unknown.
 * Null if no time is known.  `settle(start)` descends from a layout given in units of the times;
 * `starts(like, count)` makes layouts to descend from, the first from real positions like(id).
 * `exact(ids)`, if given, names the body among those on the map whose distances must all be exact.
 */
export function problem(ids, target, costName = "days", exact = null) {
  ids = connected(ids, target);
  const n = ids.length, raw = [];
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    const t = target(ids[i], ids[j]);
    if (t != null) raw.push({ i, j, t });
  }
  if (!raw.length) return null;
  const unit = Math.sqrt(raw.reduce((s, p) => s + p.t ** 2, 0) / raw.length);
  const pairs = raw.map(p => ({ ...p, t: p.t / unit, w: COSTS[costName](p.t / unit) }));

  const pin = exact ? ids.indexOf(exact(ids)) : -1;

  // (V + 11'/n)^-1 acts as the pseudo-inverse of V on centred positions
  const V = ids.map(() => ids.map(() => 1 / n));
  for (const { i, j, w } of pairs) { V[i][j] -= w; V[j][i] -= w; V[i][i] += w; V[j][j] += w; }
  const inverse = invert(V);

  return {
    ids, unit,
    time: target,
    settle(start) {
      const from = start.map(p => [p[0] / unit, p[1] / unit]);
      const { X, cost } = pin < 0 ? descend(from, pairs, inverse) : descendAround(from, pin, pairs);
      return { X: X.map(p => [p[0] * unit, p[1] * unit]), cost };
    },
    starts(like, count = n > 12 ? 12 : 40) {      // big maps settle from few starts, and each costs more
      const real = ids.map(like), reach = (Math.max(...real.map(p => Math.hypot(...p))) || 1) / unit;
      const rand = random(1), out = [real.map(p => [p[0] / reach, p[1] / reach])];
      while (out.length < count) out.push(ids.map(() => [(2 * rand() - 1) * unit, (2 * rand() - 1) * unit]));
      if (pin < 0) return out;
      // every other one as it is, since now and then only those lead to the best map
      return out.map((X, k) => k % 2 ? spreadAround(X.map(p => [p[0] / unit, p[1] / unit]), pin, pairs).map(p => [p[0] * unit, p[1] * unit]) : X);
    },
    /** The map a layout X makes: positions by id, each pair's time and distance, the errors, and the body held exact. */
    map(X, cost) {
      const out = raw.map(({ i, j, t }) => ({ a: ids[i], b: ids[j], t, d: gap(X[i], X[j]) }));
      const rms = Math.sqrt(out.reduce((s, p) => s + (p.d - p.t) ** 2, 0) / out.length);
      return { at: Object.fromEntries(ids.map((id, i) => [id, X[i]])), pairs: out, rms, share: rms / unit, cost, exact: ids[pin] ?? null };
    },
  };
}

/**
 * The best map of one set of times, turned towards the real directions like(id) gives.
 * `exact`: see problem().
 * Returns { at: {id: [x, y]}, pairs: [{a, b, t, d}], rms, share, cost, exact } with rms in the
 * units of the times and share = rms / rms time, or null if no time is known.
 */
export function fit(ids, target, like, costName = "days", exact = null) {
  const p = problem(ids, target, costName, exact);
  if (!p) return null;
  let best = null;
  for (const s of p.starts(like)) {
    const r = p.settle(s);
    if (!best || r.cost < best.cost * (1 - 1e-7)) best = r;
  }
  return p.map(align(best.X, directions(p.ids, like)), best.cost);
}

/** Judge directions only, or the outer planets alone would decide the orientation. */
export const directions = (ids, like) => ids.map(id => { const p = like(id), r = Math.hypot(...p) || 1; return [p[0] / r, p[1] / r]; });
