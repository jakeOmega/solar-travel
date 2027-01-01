// The sums behind the launch window chart. launch.js draws it.

const EARTH_SPEED = 29.785;          // km/s, on a circular orbit at 1 AU
const len = v => Math.hypot(...v);
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** Size (AU) and pole of an orbit, from its outline. */
function shape(outline) {
  const far = outline.map(len), n = outline.length - 1, pole = [0, 0, 0];
  for (let i = 0; i < n; i++) cross(outline[i], outline[i + 1]).forEach((v, k) => { pole[k] += v; });
  return { axis: (Math.min(...far) + Math.max(...far)) / 2, pole: pole.map(v => v / len(pole)) };
}

/**
 * A range of budgets and a number of years that should show the windows between two orbits.
 * The budgets start a little under the classic half-ellipse transfer, plus tilting the orbit at the
 * farther end, and the years cover about two repeats of the bodies' relative position.  `costs` turn the
 * speed at each end into delta-v from an orbit there.  Unless it `stops`, a ship pays only for leaving.
 */
export function suggest(from, to, spans, [lowest, highest], costs = [], stops = true) {
  const a = shape(from), b = shape(to), near = Math.min(a.axis, b.axis), far = Math.max(a.axis, b.axis);
  const speed = (r, axis) => EARTH_SPEED * Math.sqrt(2 / r - 1 / axis), oval = (near + far) / 2;
  const leave = speed(near, oval) - speed(near, near), arrive = speed(far, far) - speed(far, oval);
  const tilt = 2 * speed(far, far) * Math.sin(Math.acos(Math.min(1, a.pole.reduce((s, v, k) => s + v * b.pole[k], 0))) / 2);
  const [atNear, atFar] = a.axis <= b.axis ? costs : [...costs].reverse();
  const go = a.axis <= b.axis ? leave : arrive;
  const least = !stops ? costs[0]?.(go) ?? go : costs.length ? atNear(leave) + atFar(Math.hypot(arrive, tilt)) : Math.hypot(leave + arrive, tilt);
  const lo = Math.min(highest / 20, Math.max(lowest, +(0.8 * least).toPrecision(2)));
  const again = 1 / Math.max(1e-3, Math.abs(near ** -1.5 - far ** -1.5));
  return { lo, hi: +(20 * lo).toPrecision(2), years: spans.find(y => y >= 1.8 * again && y <= 20) ?? 20 };
}

/** Budgets from lo to hi in equal ratios, to the three digits that the planner's box shows. */
export function budgets(lo, hi, n) {
  const all = Array.from({ length: n }, (_, j) => j === 0 ? lo : j === n - 1 ? hi : +(lo * (hi / lo) ** (j / (n - 1))).toPrecision(3));
  return [...new Set(all)].filter(v => v >= lo && v <= hi).sort((a, b) => a - b);
}

/** Every cell of the grid once, as passes of [column, row], coarse ones first. */
export function passes(columns, rows, strides = [8, 4, 2, 1]) {
  return strides.map((s, k) => {
    const out = [];
    for (let i = 0; i < columns; i += s) for (let j = 0; j < rows; j += s) {
      if (!k || i % strides[k - 1] || j % strides[k - 1]) out.push([i, j]);
    }
    return out;
  });
}

/**
 * The best trip for each budget in one column. A ship can always leave fuel unused, so where the
 * solver did worse with a larger budget, the trip for a smaller one stands.
 * Takes days under way from the lowest budget up: null for no trip, undefined for not solved yet.
 * Returns the row whose trip to use for each entry, or -1.
 */
export function bestRows(days) {
  let best = -1;
  return days.map((d, j) => {
    if (d === undefined) return -1;
    if (d !== null && (best < 0 || d < days[best] * 0.999)) best = j;
    return best;
  });
}

/**
 * Launch windows: the dips in travel time along one row, in order of date. A dip counts when the
 * time rises by at least `rise` on both sides before a deeper one. No trip counts as endless.
 */
export function dips(days, rise = 1.1) {
  const found = [], n = days.length, at = i => days[i] ?? Infinity;
  for (let i = 0; i < n; i++) {
    if (at(i) === Infinity || (i && at(i - 1) <= at(i))) continue;      // of equal ones, the first
    const climbs = step => {
      for (let k = i + step; k >= 0 && k < n; k += step) {
        if (at(k) < at(i)) return false;
        if (at(k) >= at(i) * rise) return true;
      }
      return true;                                                      // the chart ends first
    };
    if (climbs(-1) && climbs(1)) found.push(i);
  }
  return found;
}
