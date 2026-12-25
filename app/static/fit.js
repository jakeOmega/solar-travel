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
const startsFor = n => (n > 12 ? 12 : 40);      // big maps settle from few starts, and each costs more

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

/** Turn, flip and shift X (never stretch it) to sit as close as possible to the directions in `like`. */
export function align(X, like) {
  const mean = P => [0, 1].map(k => P.reduce((s, p) => s + p[k], 0) / P.length);
  const a = mean(X), b = mean(like);
  const P = X.map(p => [p[0] - a[0], p[1] - a[1]]), Q = like.map(p => [p[0] - b[0], p[1] - b[1]]);
  let best = null;
  for (const flip of [1, -1]) {
    let c = 0, s = 0;
    P.forEach(([x, y], i) => { y *= flip; c += x * Q[i][0] + y * Q[i][1]; s += x * Q[i][1] - y * Q[i][0]; });
    const size = Math.hypot(c, s);
    if (!best || size > best.size * (1 + 1e-9)) best = { size, flip, c: size ? c / size : 1, s: size ? s / size : 0 };
  }
  return P.map(([x, y]) => { y *= best.flip; return [best.c * x - best.s * y, best.s * x + best.c * y]; });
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
 * ids: body ids.  target(a, b): symmetric time, or null if unknown.  like(id): real [x, y],
 * used as one start and to orient the map.
 * Returns { at: {id: [x, y]}, pairs: [{a, b, t, d}], rms, share, cost } with rms in the
 * units of the times and share = rms / rms time.
 */
export function fit(ids, target, like, costName = "days") {
  ids = connected(ids, target);
  const n = ids.length, raw = [];
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    const t = target(ids[i], ids[j]);
    if (t != null) raw.push({ i, j, t });
  }
  if (!raw.length) return null;
  const unit = Math.sqrt(raw.reduce((s, p) => s + p.t ** 2, 0) / raw.length);
  const pairs = raw.map(p => ({ ...p, t: p.t / unit, w: COSTS[costName](p.t / unit) }));

  // (V + 11'/n)^-1 acts as the pseudo-inverse of V on centred positions
  const V = ids.map(() => ids.map(() => 1 / n));
  for (const { i, j, w } of pairs) { V[i][j] -= w; V[j][i] -= w; V[i][i] += w; V[j][j] += w; }
  const inverse = invert(V);

  const real = ids.map(like), reach = Math.max(...real.map(p => Math.hypot(...p))) || 1;
  const rand = random(1), starts = [real.map(p => [p[0] / reach, p[1] / reach])];
  while (starts.length < startsFor(n)) starts.push(ids.map(() => [2 * rand() - 1, 2 * rand() - 1]));
  let best = null;
  for (const s of starts) {
    const r = descend(s, pairs, inverse);
    if (!best || r.cost < best.cost * (1 - 1e-7)) best = r;
  }

  // Judge directions only, or the outer planets alone would decide the orientation.
  const X = align(best.X, real.map(p => { const r = Math.hypot(...p) || 1; return [p[0] / r, p[1] / r]; }));
  const out = raw.map(({ i, j, t }) => ({ a: ids[i], b: ids[j], t, d: gap(X[i], X[j]) * unit }));
  const rms = Math.sqrt(out.reduce((s, p) => s + (p.d - p.t) ** 2, 0) / out.length);
  return { at: Object.fromEntries(ids.map((id, i) => [id, X[i].map(x => x * unit)])), pairs: out, rms, share: rms / unit, cost: best.cost };
}
