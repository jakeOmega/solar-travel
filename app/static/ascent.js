// Flights between the ground and a circular orbit: how much delta-v they take, and the path.
//
// The ship is a point that flies in the plane of its orbit.  It takes off in the direction the ground turns, burns until its
// path reaches up to the orbit, coasts there and rounds the orbit off with a short burn.  `launch` looks for the steering and
// the throttle that take the least delta-v.
//
// A landing without air is a launch flown backward, for a ship that gains mass on the way.  Through air it is a flight of its
// own: a small burn to drop out of orbit, a fall behind a heat shield, and a burn just above the ground.
//
// The same simple sums hold for every engine: acceleration `accel` at the start of the flight, which grows as propellant
// is used at exhaust speed `exhaust` (Infinity if it stays the same).  A ship with stages gives `power` or `back` instead,
// from vehicle.js.  SI units everywhere.

export const G0 = 9.80665;
/** Usual values, which the trip planner uses: see surface.html for what they mean. */
export const USUAL = { latitude: 0, most: 35e3, load: 100e3, shield: 400 };
// A launch stays slow enough in thin air to need no heat shield: this much heat, W/m², by Sutton and Graves's rule for a nose
// 1 m round.  At orbital speed on Earth that means over 100 km up.
const HEAT = 5e4, GRAVES = 1.74e-4;
export const HOT = 2e5;                                 // for ships with air-breathing engines, which fly fast in air and so need some heat protection, unless told otherwise
const CLEAR = Math.tan(3 * Math.PI / 180);       // stay this steeply above the ground near the site, for hills

/** Density at a height, kg/m³, and the height over which it falls by e, m */
export function density(air, height) {
  if (!air || height > air.at(-1)[0] * 1e3) return [0, 1];
  const km = Math.max(0, height / 1e3);
  let i = 1;
  while (air[i][0] < km) i++;
  const [[a, p], [b, q]] = [air[i - 1], air[i]], rate = Math.log(p / q) / (b - a);
  return [p * Math.exp(-rate * (km - a)), 1e3 / rate];
}

const SEA_LEVEL = 1.225, INTAKE = 75, STILL = 0.35, HEATING = 4.4e5, FASTEST = 1000;
/** What an air-breathing engine of that kind gives, in air as dense as on the ground on Earth, in units that suit only `breath` */
function suck({ top, ram }, speed) {
  if (speed >= top) return 0;
  const s = speed / top, good = 1 - (ram ? 1 : 1 - STILL) / (1 + speed * speed / HEATING);
  return ((ram ? 0 : 1) + speed / INTAKE) * (Math.sqrt(s * s + good * (1 - s * s)) - s);
}
const rated = new Map();
/**
 * The share of its full thrust that an air-breathing engine gives in air of some density, kg/m³, at some speed, m/s.
 * It heats the air up to what its materials or its fuel allow.  Air that is rammed in fast is hot already, so less can be added, until none can at `top`.
 * Faster flight brings more air in and makes better use of the heat.  Full thrust is what it gives on the ground on Earth, standing still, and it never gives more.
 *   engine: { top: the speed at which it gives nothing, ram: whether it has only its speed to press the air together, like a ramjet.
 *     That gives nothing standing still, so its full thrust is that at its best speed, or at FASTEST, m/s, if that is higher }
 *   INTAKE: the speed at which ramming brings in as much air as the engine draws by itself, m/s.  STILL: its efficiency standing still
 *   HEATING: twice the heat in air at 220 K, J/kg, which the speed has to match for an efficiency of half
 */
export function breath(engine, density, speed) {
  const { top, ram } = engine, key = ram ? top : 0;
  if (!rated.has(key)) rated.set(key, Math.max(...Array.from({ length: 100 }, (_, i) => suck(engine, Math.min(top, FASTEST) * i / 100))));
  return Math.min(1, density / SEA_LEVEL * suck(engine, speed) / (ram ? rated.get(key) : Math.sqrt(STILL)));
}

/** Lowest and highest point of a path, from the centre, m.  The highest is Infinity if it gets away. */
function reach(mu, r, up, round) {
  const energy = (up * up + round * round) / 2 - mu / r, h = r * round;
  const e = Math.sqrt(Math.max(0, 1 + 2 * energy * h * h / mu / mu)), p = h * h / mu;
  return { low: p / (1 + e), high: e < 1 ? p / (1 - e) : Infinity, e, p };
}

/** Acceleration at full thrust once a ship has used some delta-v, and how many times lighter it has become */
const steady = (accel, exhaust) => dv => { const light = Math.exp(dv / exhaust); return [accel * light, light]; };

// where the numbers that describe the steering apply, as shares of the delta-v it should take
const KNOTS = [0, 0.05, 0.13, 0.28, 0.55, 0.9];

/** The world next to a flight: its pull, the speed of the ground and air, and the orbit */
function setting(ground, { altitude, latitude = 0 }) {
  const target = ground.radius + altitude;
  return { ...ground, target, spin: ground.spin * Math.cos(latitude * Math.PI / 180), speed: Math.sqrt(ground.mu / target),
    top: ground.air ? ground.radius + ground.air.at(-1)[0] * 1e3 : ground.radius };
}

/**
 * Flies one launch.  `steer`: the climb asked for at each knot, and last the share of the highest air pressure to use.
 * With `keep`, it returns the path too.
 */
function fly(at, { accel, power, most, load }, steer, keep) {
  const { mu, radius, spin, target, air, top } = at, pull = mu / radius ** 2;
  let r = radius, angle = 0, up = 0, round = spin * radius, t = 0, dv = 0, drag = 0, badness = 0, peak = 0, press = 0, held = 0;
  const near = Math.sqrt(mu / radius), ease = Math.sqrt(Math.max(0.05, 1 - Math.min(1, (pull - spin * spin * radius) / accel) ** 2));
  const scale = near / ease, limit = most * Math.min(1, Math.max(0.02, steer.at(-1)));
  const clear = Math.min(5e3, 0.01 * radius), path = keep && [];
  const climb = x => {
    let i = 1;
    while (i < KNOTS.length - 1 && KNOTS[i] < x) i++;
    return steer[i - 1] + (steer[i] - steer[i - 1]) * Math.min(1, (x - KNOTS[i - 1]) / (KNOTS[i] - KNOTS[i - 1]));
  };
  /** Forces at a place: [change of up, change of round, thrust, drag] per mass, the air's pressure, and the most thrust there is */
  const forces = (r, up, round, dv) => {
    const [full, light] = power(dv), weight = mu / (r * r) - round * round / r;
    let [rho, depth] = density(air, r - radius);
    const along = round - spin * r, fast = Math.hypot(up, along);
    const slow = rho ? 0.5 * rho * fast * fast * light / load : 0;
    let push = full;
    if (rho > 0) {
      // not faster than the air allows, by its pressure or the heat, which gets easier on the way up
      const pressed = Math.sqrt(2 * limit / rho), hot = Math.cbrt(HEAT / GRAVES / Math.sqrt(rho)), fastest = Math.min(pressed, hot);
      if (hot < pressed) depth *= 3;
      const tug = weight * (fast > 1 ? up / fast : 1);
      push = Math.max(0, Math.min(full, slow + tug + (fastest - fast) / 2 + fastest * up / (2 * depth)));
    }
    // enough upward to carry the weight, and then some
    const sin = push ? Math.max(-1, Math.min(1, weight / push + climb((dv - held) / scale))) : 1, cos = Math.sqrt(1 - sin * sin);
    return [push * sin - weight - (fast && slow * up / fast), push * cos - up * round / r - (fast && slow * along / fast), push, slow, rho * fast * fast / 2, full];
  };
  const save = on => path?.push({ t, height: r - radius, angle, ground: angle - spin * t, up, round, air: Math.hypot(up, round - spin * r), dv, on });
  const check = (height, away) => {
    const least = Math.min(clear, CLEAR * away);
    if (height < least) badness = Math.max(badness, (least - height) / clear);
  };
  let high = 0, steps = 0;
  save(true);
  for (; steps < 6000; steps++) {
    const a = forces(r, up, round, dv), fast = Math.hypot(up, round - spin * r);
    const size = Math.max(a[2], pull * 0.2);
    let step = Math.min(0.012 * scale / size, a[4] > 1 ? 1.5 : Infinity, 0.02 * Math.sqrt(radius / pull));
    if (r > radius && air && r < top) step = Math.min(step, Math.max(0.05, 3e3 / Math.max(fast, 1)));
    const h = step / 2, b = forces(r + h * up, up + h * a[0], round + h * a[1], dv + h * a[2]);
    const next = [r + step * (up + h * a[0]), up + step * b[0], round + step * b[1], dv + step * b[2]];
    const far = reach(mu, next[0], next[1], next[2]).high;
    // stop right when the path gets to the orbit, without that last step being a whole one
    const part = far > target && high < target && far < Infinity ? (target - high) / (far - high) : far >= target ? 0.5 : 1;
    if (far > target * (1 + 1e-5) && part < 0.999 && step > 1e-9) {
      // cut it short and do it over
      let low = 0, top = step;
      for (let i = 0; i < 30; i++) {
        const m = (low + top) / 2, k = m / 2, c = forces(r + k * up, up + k * a[0], round + k * a[1], dv + k * a[2]);
        if (reach(mu, r + m * (up + k * a[0]), up + m * c[0], round + m * c[1]).high > target) top = m; else low = m;
        if (i === 29) { angle += m * round / r; r += m * (up + k * a[0]); up += m * c[0]; round += m * c[1]; dv += m * c[2]; drag += m * c[3]; t += m; }
      }
      check(r - radius, (angle - spin * t) * radius);
      high = target;
      break;
    }
    angle += step * round / r; t += step; drag += step * b[3];
    // holding back for the air is no progress towards the orbit
    if (b[2] < 0.999 * b[5]) held += step * Math.min(b[2], pull);
    [r, up, round, dv] = next;
    high = far;
    peak = Math.max(peak, b[2]); press = Math.max(press, b[4]);
    check(r - radius, (angle - spin * t) * radius);
    if (r < radius) { badness += 1 + (radius - r) / radius * 50; break; }
    save(true);
    if (high >= target || dv - held > 12 * scale) break;
  }
  peak ||= accel;
  if (high < target) return { total: (dv + near) * (3 + badness), badness: 1 + badness };
  const cut = { t, dv };
  save(false);
  // coast, and through what is left of the air if the engine stops in it
  let guard = 0;
  const [, light] = power(dv);
  while (air && r < top && up > 0 && guard++ < 3000) {
    const f = (r, up, round) => {
      const [rho] = density(air, r - radius), along = round - spin * r, fast = Math.hypot(up, along), slow = 0.5 * rho * fast * light / load;
      return [round * round / r - mu / (r * r) - slow * up, -up * round / r - slow * along, slow * fast];
    };
    const step = Math.min(3e3 / Math.hypot(up, round), 2), h = step / 2, a = f(r, up, round), b = f(r + h * up, up + h * a[0], round + h * a[1]);
    angle += step * round / r; t += step; drag += step * b[2];
    r += step * (up + h * a[0]); up += step * b[0]; round += step * b[1];
    save(false);
  }
  const orbit = reach(mu, r, up, round);
  if (r < top && up <= 0) return { total: (dv + near) * (3 + badness), badness: 1 + badness };
  // from here the path is part of an ellipse
  const summit = Math.min(orbit.high, Infinity), axis = (orbit.low + summit) / 2, e = orbit.e;
  if (summit > r * (1 + 1e-9)) {
    const mean = Math.sqrt(mu / axis ** 3), from = Math.atan2(up * Math.sqrt(orbit.p / mu), orbit.p / r - 1), t0 = t, a0 = angle;
    const ecc = f => 2 * Math.atan2(Math.sqrt(1 - e) * Math.sin(f / 2), Math.sqrt(1 + e) * Math.cos(f / 2));
    const since = f => { const E = ecc(f); return (E - e * Math.sin(E)) / mean; };
    const n = keep ? 120 : 12;
    for (let i = 1; i <= n; i++) {
      const f = from + (Math.PI - from) * (keep ? i / n : (i / n) ** 2);
      r = orbit.p / (1 + e * Math.cos(f)); angle = a0 + f - from; t = t0 + since(f) - since(from);
      up = Math.sqrt(mu / orbit.p) * e * Math.sin(f); round = Math.sqrt(mu * orbit.p) / r;
      check(r - radius, (angle - spin * t) * radius);
      if (i < n || keep) save(false);
    }
  }
  // at the top: one burn into the orbit, or two if the air left the ship short of it
  round = Math.sqrt(mu * orbit.p) / summit;
  if (summit < 0.9999 * target) {
    const lift = Math.sqrt(2 * mu * target / (summit * (summit + target))), there = lift * summit / target;
    dv += Math.abs(lift - round) + Math.abs(at.speed - there);
    t += Math.PI * Math.sqrt(((summit + target) / 2) ** 3 / mu);
  } else {
    // the ship stays at this height, so part of the thrust holds it up until it is fast enough
    r = target; up = 0;
    const gain = at.speed - round, n = Math.max(4, Math.ceil(Math.abs(gain) / 50));
    /** For each m/s gained: the time and the delta-v it takes */
    const pace = (round, dv) => {
      const [a] = power(dv), weight = Math.max(0, mu / (r * r) - round * round / r);
      // too weak for that
      if (weight > 0.98 * a) badness = Math.max(badness, 0.1 + weight / a);
      const ahead = a * Math.sqrt(1 - Math.min(0.98, weight / a) ** 2);
      return [1 / ahead, a / ahead];
    };
    if (path) path.at(-1).on = true;
    for (let i = 0; i < n; i++) {
      const step = Math.abs(gain) / n, [, cost] = pace(round, dv), [slow, need] = pace(round + gain / n / 2, dv + cost * step / 2);
      angle += step * slow * (round + gain / n / 2) / r; t += step * slow; dv += step * need; round += gain / n;
      peak = Math.max(peak, power(dv)[0]);
      if (i < n - 1) save(true);
    }
  }
  if (path) { r = target; up = 0; round = at.speed; save(false); }
  return { total: dv * (1 + badness) + near * 0.05 * badness, badness, dv, drag, burn: cut.t, last: dv - cut.dv, time: t, peak, press, path };
}

// A ship whose later stages are weaker than gravity can't do that, as it would fall back while it rounds the orbit off.  It climbs steeply on its
// strong stage, and the weak one pushes mostly forward all the way to orbit while the ship rises, and maybe sinks a little, until it is fast enough.
// The steering is the sine of the climb at these shares of the speed of a low orbit, and last the share of the air pressure.
const MARKS = [0, 0.06, 0.15, 0.3, 0.5, 0.75, 1, 1.3];

// Air-breathing engines are flown in the same way.  They run for as long as they give any thrust.  The rocket next to them starts once they give less
// than a share of the ship's weight, which is the last number in `steer`.  `dv` below is what the rocket could have done with the propellant used so far,
// so a nuclear jet adds speed for nothing, and `gone` is what the engines really gave.

/** Flies one launch that way, and ends with one or two small burns into the circular orbit.  Gives what fly does. */
function push(at, { accel, power, most, load, jets, heat, rough = 1 }, steer, keep) {
  const { mu, radius, spin, target, air, top } = at, near = Math.sqrt(mu / radius), pull = mu / radius ** 2, limit = most * Math.min(1, Math.max(0.02, steer[MARKS.length])), start = steer[MARKS.length + 1], aim = steer[MARKS.length + 2];
  let r = radius, angle = 0, up = 0, round = spin * radius, t = 0, dv = 0, drag = 0, peak = 0, press = 0, held = 0, deep = 0, gone = 0, lit = !jets, alone = null;
  const clear = Math.min(5e3, 0.01 * radius), safe = Math.min(target, Math.max(top, radius + clear)), path = keep && [];
  const sine = x => {
    let i = 1;
    while (i < MARKS.length - 1 && MARKS[i] < x) i++;
    return Math.max(-1, Math.min(1, steer[i - 1] + (steer[i] - steer[i - 1]) * Math.min(1, (x - MARKS[i - 1]) / (MARKS[i] - MARKS[i - 1]))));
  };
  /** The sine of the climb that ends level at a height, just as the ship gets fast enough to stay there: constant changes of the vertical push over the time that takes */
  const guided = (r, up, round, dv, rocket, weight) => {
    const lacks = Math.max(1, Math.sqrt(mu / r) - round), long = Math.max(30, 1.05 * lacks / Math.sqrt(rocket * power(dv + lacks)[0]));
    return Math.max(-0.5, Math.min(0.98, (weight + 6 * (safe + aim * (target - safe) - r) / (long * long) - 4 * up / long) / rocket));
  };
  const forces = (r, up, round, dv) => {
    const [rocket, light] = power(dv), weight = mu / (r * r) - round * round / r, along = round - spin * r, fast = Math.hypot(up, along), jet = jets?.(dv);
    let [rho, depth] = density(air, r - radius), breathed = 0;
    if (jet && rho) breathed = jet.accel * breath(jet, rho, fast);
    if (!lit && breathed < start * pull) lit = true;
    if (lit && jet?.turns) breathed = 0;
    const full = breathed + (lit ? rocket : 0), slow = rho ? 0.5 * rho * fast * fast * light / load : 0;
    let thrust = full;
    if (rho > 0) {
      const pressed = Math.sqrt(2 * limit / rho), hot = Math.cbrt((jets ? heat : HEAT) / GRAVES / Math.sqrt(rho)), fastest = Math.min(pressed, hot);
      if (hot < pressed) depth *= 3;
      thrust = Math.max(0, Math.min(full, slow + weight * (fast > 1 ? up / fast : 1) + (fastest - fast) / 2 + fastest * up / (2 * depth)));
    }
    const sin = aim != null && lit && breathed < 0.3 * rocket ? guided(r, up, round, dv, rocket, weight) : sine((gone - held) / near), cos = Math.sqrt(1 - sin * sin), free = Math.min(thrust, breathed);
    return [thrust * sin - weight - (fast && slow * up / fast), thrust * cos - up * round / r - (fast && slow * along / fast), thrust, slow, rho * fast * fast / 2, full, thrust - free + free * (jet?.uses ?? 0)];
  };
  /** What two instant burns take from an orbit to the circular one: [in all, where it is next at its top or bottom, once that took it to the circular one] */
  const tidy = ({ low, high }, up) => {
    const [next, other] = up < 0 ? [low, high] : [high, low], speed = (r, other) => Math.sqrt(2 * mu * other / (r * (r + other)));
    const first = Math.abs(speed(next, target) - speed(next, other)), second = Math.abs(at.speed - speed(target, next));
    return [first + second, first, second];
  };
  /** What those two burns take in more delta-v when the engine is so weak that they go on for a good part of a round: a push far from the right place does less */
  const spread = (by, dv) => { const half = by / power(dv)[0] * near / radius / 2; return half > 1e-3 ? by * (Math.min(half, Math.PI / 2) / Math.sin(Math.min(half, Math.PI / 2))) : by; };
  const save = on => path?.push({ t, height: r - radius, angle, ground: angle - spin * t, up, round, air: Math.hypot(up, round - spin * r), dv, on });
  let best = null, closest = null;
  save(true);
  for (let steps = 0; steps < 3000; steps++) {
    const a = forces(r, up, round, dv), fast = Math.hypot(up, round - spin * r);
    let step = rough * Math.min(0.01 * near / Math.max(a[2], pull * 0.2), a[4] > 1 ? 1.5 : Infinity, 0.02 * Math.sqrt(radius / pull));
    if (r > radius && air && r < top) step = Math.min(step, Math.max(0.05, 3e3 / Math.max(fast, 1)));
    const h = step / 2, b = forces(r + h * up, up + h * a[0], round + h * a[1], dv + h * a[6]);
    if (jets && lit && !alone) alone = { t, height: r - radius, speed: fast };
    angle += step * (round + h * a[1]) / r; r += step * (up + h * a[0]); up += step * b[0]; round += step * b[1]; dv += step * b[6]; gone += step * b[2]; drag += step * b[3]; t += step;
    if (b[2] < 0.999 * b[5]) held += step * Math.min(b[2], pull);
    peak = Math.max(peak, b[2]); press = Math.max(press, b[4]);
    save(true);
    const least = Math.min(clear, CLEAR * (angle - spin * t) * radius);
    deep = Math.max(deep, (least - (r - radius)) / clear);
    const orbit = reach(mu, r, up, round);
    if (orbit.high < Infinity) {
      // either it has an orbit clear of the air already, or it coasts up to the top of its path and only gets one there
      const stays = r >= safe && orbit.low >= safe, coasts = up > 0 && orbit.high >= safe, short = stays || coasts ? 0 : Math.max(0, safe - (up > 0 ? orbit.high : orbit.low)) / radius;
      const [, first, second] = tidy(orbit, up);
      let total = dv + spread(first, dv) + spread(second, dv + first);
      if (!stays) {
        // the air on the way there, and holding the ship up during that burn while it is too slow for an orbit.  A long burn isn't worked out well this way, so it may not be long
        const [rho, depth] = density(air, r - radius), swift = Math.hypot(up, round - spin * r), long = first / power(dv)[0];
        total += Math.hypot(first, pull * long * first / near) - first + 5 * Math.max(0, first - 0.08 * near) + 5 * near * Math.max(0, long * near / radius - 0.2) + (rho && 0.5 * rho * swift * swift * power(dv)[1] / load * depth / Math.max(up, 1));
      }
      if (!closest || short < closest.short) closest = { short, total };
      if ((stays || coasts) && !(total >= best?.total)) best = { total, r, angle, up, round, t, dv, drag, orbit, peak, press, alone, gone: gone + total - dv, points: path?.length };
    }
    // past the best moment, lost, or back on the ground
    if (r < radius || gone - held > 2.2 * near || best && dv > best.total || orbit.high === Infinity) break;
  }
  if (!best) return { total: (near + (closest?.total ?? 3 * near)) * (3 + deep + 10 * (closest?.short ?? 1)), badness: 1 };
  const badness = Math.max(0, deep), { orbit } = best, [, first, second] = tidy(orbit, best.up);
  ({ r, angle, up, round, t, dv, drag, peak, press } = best);
  const burns = [spread(first, dv), spread(second, dv + first)];
  const out = { total: best.total * (1 + badness), badness, dv: best.total, drag, burn: t, last: burns[0] + burns[1], peak, press, ...(jets && { alone: best.alone, gone: best.gone }) };
  if (!keep) return out;
  path.length = best.points;
  path.at(-1).on = false;
  const on = ({ p, e }, f) => [p / (1 + e * Math.cos(f)), Math.sqrt(mu / p) * e * Math.sin(f), Math.sqrt(mu / p) * (1 + e * Math.cos(f))];
  /** Coasts along an ellipse from one true anomaly to another. */
  const coast = (orbit, from, to) => {
    const { p, e } = orbit, mean = Math.sqrt(mu / (p / (1 - e * e)) ** 3), t0 = t, a0 = angle;
    const since = f => { const E = 2 * Math.atan2(Math.sqrt(1 - e) * Math.sin(f / 2), Math.sqrt(1 + e) * Math.cos(f / 2)), last = E - 2 * Math.PI * Math.round((E - f) / (2 * Math.PI)); return (last - e * Math.sin(E)) / mean; };
    for (let i = 1; i <= 120; i++) {
      const f = from + (to - from) * i / 120;
      [r, up, round] = on(orbit, f); angle = a0 + f - from; t = t0 + since(f) - since(from);
      save(false);
    }
  };
  /** Burns from one ellipse to the next, around the place where they touch: the true anomaly `where` in one and `then` in the other, from `before` to `after` that */
  const burn = (by, one, where, other, then, before, after) => {
    const long = by / power(dv)[0], t0 = t, a0 = angle, dv0 = dv, n = Math.max(1, Math.ceil((before + after) / 0.03));
    path.at(-1).on = true;
    for (let i = 1; i <= n; i++) {
      const s = i / n, by1 = s * (before + after) - before, a = on(one, where + by1), b = on(other, then + by1);
      [r, up, round] = a.map((v, k) => v + s * (b[k] - v)); angle = a0 + by1 + before; t = t0 + s * long; dv = dv0 + s * by;
      save(i < n);
    }
  };
  const from = Math.atan2(up * Math.sqrt(orbit.p / mu), orbit.p / r - 1);
  // what is too small to see is left out of the path
  if (first + second > 0.5) {
    const end = from < 0 ? 0 : Math.PI, next = on(orbit, end)[0], circle = { p: target, e: 0 };
    const arcs = burns.map((by, i) => by / power(i ? dv + burns[0] : dv)[0] * near / radius);
    if (Math.abs(next / target - 1) > 1e-5) {
      const then = reach(mu, next, 0, Math.sqrt(2 * mu * target / (next * (next + target)))), start = next < target ? 0 : Math.PI;
      const before = Math.min(arcs[0] / 2, (end - from) / 2), after = arcs[0] - before;
      coast(orbit, from, end - before);
      burn(burns[0], orbit, end, then, start, before, after);
      // a burn that goes past the other side waits for the next time around
      let last = start + Math.PI;
      while (last - start < after) last += 2 * Math.PI;
      const early = Math.min(arcs[1] / 2, (last - start - after) / 2);
      coast(then, start + after, last - early);
      burn(burns[1], then, last, circle, 0, early, arcs[1] - early);
    } else {
      const by = burns[0] + burns[1], arc = arcs[0] + arcs[1], before = Math.min(arc / 2, (end - from) / 2);
      coast(orbit, from, end - before);
      burn(by, orbit, end, circle, 0, before, arc - before);
    }
  }
  r = target; up = 0; round = at.speed; dv = best.total; save(false);
  return { ...out, time: t, path };
}

/** Lowers f by moving a simplex of points (Nelder and Mead). */
function descend(f, start, size, rounds) {
  let all = [start, ...start.map((_, i) => start.map((x, k) => k === i ? x + size[i] : x))].map(x => ({ x, y: f(x) }));
  for (let n = 0; n < rounds; n++) {
    all.sort((a, b) => a.y - b.y);
    const worst = all.at(-1), rest = all.slice(0, -1), mid = start.map((_, k) => rest.reduce((s, p) => s + p.x[k], 0) / rest.length);
    if (worst.y - all[0].y < 2e-5 * all[0].y) break;
    const go = by => { const x = mid.map((m, k) => m + by * (m - worst.x[k])); return { x, y: f(x) }; };
    let best = go(1);
    if (best.y < all[0].y) { const more = go(2); if (more.y < best.y) best = more; }
    else if (best.y >= rest.at(-1).y) { best = go(best.y < worst.y ? 0.5 : -0.5); }
    if (best.y < worst.y) all[all.length - 1] = best;
    else all = all.map((p, i) => { if (!i) return p; const x = p.x.map((v, k) => (v + all[0].x[k]) / 2); return { x, y: f(x) }; });
  }
  return all.sort((a, b) => a.y - b.y)[0];
}

/** Whether an engine lifts the ship off the ground.  It needs something to spare. */
export const lifts = (ground, accel, latitude = 0) => accel > 1.02 * (ground.mu / ground.radius ** 2 - (ground.spin * Math.cos(latitude * Math.PI / 180)) ** 2 * ground.radius);

const WEAK = 1.2;
/** The weakest push on the way up to about the speed of a low orbit, m/s² */
function weakest(power, { mu, radius }) {
  const speed = Math.sqrt(mu / radius);
  let least = Infinity;
  for (let x = 0; x <= 1.1; x += 0.02) least = Math.min(least, power(x * speed)[0]);
  return least;
}
const CLIMBS = [[1, 0.97, 0.6, 0.45, 0.25, 0.2, 0.1, 0, 1], [1, 0.98, 0.78, 0.75, 0.7, 0.6, 0.55, 0.4, 1.2], [1, 1, 0.65, 0.5, 0.35, 0.43, 0.42, 0.5, 1.1], [1, 0.9, 0.5, 0.25, 0.15, 0.12, 0, 0, 1]];
const BREATHS = [[1.1, 0.97, 0.7, 0.55, 0.35, 0.1, 0, 0.3, 1, 1.2], [1, 0.9, 0.5, 0.45, 0.2, 0.05, -0.1, 0.7, 1.1, 1.2], [1.3, 1, 0.7, 0.65, 0.4, 0.13, 0, 0, 1, 0.8], [1, 1, 0.65, 0.33, 0.2, 0.07, 0, 0.3, 1.1, 1.5], [1.5, 0.95, 0.27, 0.5, 0.27, 0.2, -0.25, 0.1, 1, 1.05],
  // and for a rocket weaker than gravity, which the jets have to throw high and fast
  [1, 0.72, 0.05, 0.6, 0.55, 0.4, 0, 0.2, 1, 1.3], [1.5, 0.6, 0.25, 0.85, 0.5, 0.33, 0.08, 0.1, 1, 0.7], [1, 0.95, 0.7, 0.92, 0.8, 0.45, 0.05, 0.2, 0.95, 1],
  // and for jets so strong that the rocket has next to nothing left to do
  [1, 0.7, 0.03, 0.25, 0.43, 0.36, 0, -0.1, 1.1, 0.02],
  [1.2, 0.73, -0.04, 0.48, 0.67, 0.7, 0.6, -0.1, 1.3, -0.5], [1.28, 0.66, 0.14, 0.27, 0.47, 0.41, 0.25, -0.5, 1.15, -0.35], [1.12, 0.74, 0.01, 0.34, 0.59, 0.49, 0.27, 0.06, 1, -0.04, 0.22],
  // or that they fling the ship out of the air, which gives a weak rocket time
  [1, 0.68, 0.15, 0.46, 0.7, 0.58, 0, 0, 0.9, 1.4],
  [1, 0.7, 0.15, 0.46, 0.6, 0.5, 0.1, 0, 1, 1, 0], [1.1, 0.9, 0.6, 0.6, 0.5, 0.4, 0, 0, 1, 1, 0.1], [1, 0.7, 0.05, 0.25, 0.45, 0.5, 0.3, 0, 1, 1, 0],
  [1, 0.8, 0.5, 0.95, 0.9, 0.65, 0.5, 0, 1.05, 1.6, -0.3], [1, 0.72, 0.02, 0.48, 0.88, 0.63, 0.05, -0.2, 0.65, 1.3, 0.1]];
const STARTS = [[1, 0.5, 0.25, 0.08, 0, 0, 1], [1, 1, 0.6, 0.25, 0.05, 0, 1], [0.15, 0.08, 0.03, 0, 0, 0, 1], [0.9, 0.3, 0.05, 0, 0, 0, 0.6]];

/**
 * The cheapest way from the ground to a circular orbit.
 *   altitude: of the orbit, m.  latitude: of the site, degrees; the orbit is then tilted by as much.
 *   power: for a ship with stages, in place of exhaust: see `steady`.  accel is then the one at the start
 *   tries: how many more times to look for a better way up
 *   most: the highest pressure of oncoming air the ship takes, Pa.  load: its mass at launch over its drag area, kg/m²
 *   jets: for a ship with an air-breathing engine, its acceleration at full thrust, what `breath` wants to know about it, how much faster
 *     than the rocket it uses up propellant for the same push, and whether it stops when the rocket starts, by the delta-v used:
 *     { accel, top, ram, uses, turns }, or nothing.  The flight then also has gone, the delta-v that the
 *     engines really gave, where dv is what the rocket alone could do with the same propellant, and alone: when the rocket starts, { t, height, speed }.
 *     heat: the most heat from the air that such a ship takes, W/m²
 *     steer: what another such flight gave as `steer`, for a ship much like this one, which makes it quicker to work out
 * Gives dv, drag and turn (what the ground's motion saves) in m/s, time and burn (up to the coast) in s, peak acceleration in
 * m/s², press in Pa, and the path, or null if the engine is too weak.
 */
export function launch(ground, { accel, exhaust = Infinity, power = steady(accel, exhaust), altitude, latitude = 0, most = USUAL.most, load = USUAL.load, tries = 0, jets, steer, heat = HOT }) {
  if (jets && ground.air) return breathe(ground, { accel, power, altitude, latitude, most, load, jets, steer, heat });
  if (!lifts(ground, accel, latitude)) return null;
  const at = setting(ground, { altitude, latitude }), ship = { accel, power, most, load }, cost = x => fly(at, ship, x).total;
  const size = [0.2, 0.2, 0.15, 0.1, 0.1, 0.1, ground.air ? -0.3 : 0.01];
  const tried = STARTS.map(x => ({ x, y: cost(x) })).sort((a, b) => a.y - b.y).slice(0, 2).map(s => descend(cost, s.x, size, 50)).sort((a, b) => a.y - b.y);
  let best = descend(cost, tried[0].x, size.map(s => 0.4 * s), 80);
  // with stages the best way up is harder to find, so this looks again around what it has
  for (let i = 0; i < tries; i++) best = descend(cost, best.x, size.map(s => (i % 2 ? -0.5 : 0.5) * s), 80);
  let out = fly(at, ship, best.x, true);
  // stages that are weaker than gravity may do better without a stop on the way
  if (weakest(power, at) < WEAK * ground.mu / ground.radius ** 2) {
    const cost = x => push(at, ship, x).total, size = [0.1, 0.1, 0.2, 0.2, 0.15, 0.15, 0.1, 0.1, ground.air ? -0.2 : 0.01];
    const all = CLIMBS.map(x => descend(cost, x, size, 120)).sort((a, b) => a.y - b.y);
    let top = all[0];
    for (let i = 0; i < 3; i++) top = descend(cost, top.x, size.map(s => (i % 2 ? -0.4 : 0.4) * s), 120);
    const other = push(at, ship, top.x, true);
    if (other.badness <= 0.05 && (out.badness > 0.05 || other.dv < out.dv)) out = other;
  }
  if (out.badness > 0.05) return null;
  const { dv, drag, time, burn, last, peak, press, path } = out;
  return { dv, drag, time, burn, last, peak, press, path, orbit: at.speed, turn: at.spin * ground.radius };
}

/** What a ship pushes with as it leaves the ground, m/s².  accel: its rocket's.  jets: see launch */
export function firstPush(ground, accel, jets) {
  const jet = jets?.(0), breathed = jet && ground.air ? jet.accel * breath(jet, density(ground.air, 0)[0], 0) : 0;
  return jet?.turns ? Math.max(accel, breathed) : accel + breathed;
}

/** The same for a ship with an air-breathing engine */
function breathe(ground, { accel, power, altitude, latitude, most, load, jets, steer, heat }) {
  if (!lifts(ground, firstPush(ground, accel, jets), latitude)) return null;
  const at = setting(ground, { altitude, latitude }), ship = { accel, power, most, load, jets, heat };
  const size = [0.2, -0.15, 0.2, 0.2, 0.15, 0.1, 0.1, 0.2, -0.2, 0.3, 0.2], better = (a, b) => a.y - b.y;
  const go = (ship, x, by, rounds) => descend(x => push(at, ship, x).total, x, x.map((_, i) => by * size[i]), rounds);
  const flies = (ship, b) => push(at, ship, b.x).badness <= 0.05;
  /** From several guesses, of which the best get more time, with long steps.  Those that steer a weak rocket in the other way compete among themselves at first, and so do those that leave it almost nothing to do. */
  const look = ship => {
    const fast = { ...ship, rough: 2 }, sift = (all, rounds) => rounds.reduce((all, [n, by, r]) => all.slice(0, n).map(b => go(fast, b.x, by, r)).sort(better), all.map(x => go(fast, x, 1, 30)).sort(better));
    const of = f => BREATHS.filter(f), whole = x => x[9] < 0.1, led = x => x.length > 10 && !whole(x);
    const plain = sift(of(x => !led(x) && !whole(x)), [[5, 0.7, 40], [3, 0.6, 60]]), others = [led, whole].map(f => sift(of(f), [[2, 0.7, 90]])[0]);
    return [...plain.slice(0, 2), ...others].map(b => go(ship, b.x, -0.6, 120)).sort(better)[0];
  };
  let best = steer ? go(ship, steer, 0.5, 150) : look(ship);
  const rest = n => { for (let i = 0; i < n; i++) best = go(ship, best.x, i % 2 ? -0.5 : 0.5, 150); };
  rest(steer ? 2 : 4);
  // if none of them gets to orbit, the same ship with a stronger rocket, or one that takes more pressure, may show how
  if (!steer && !flies(ship, best)) {
    const stronger = by => ({ ...ship, power: dv => { const [a, light] = power(dv); return [by * a, light]; } }), tougher = by => ({ ...ship, most: by * most });
    for (const [easier, steps] of [[stronger, [4, 2.8, 2, 1.5, 1.2]], [tougher, [1.5, 1.25, 1.1]]]) {
      best = look(easier(steps[0]));
      const all = steps.every(by => {
        for (const turn of [0.5, -0.5]) best = go(easier(by), best.x, turn, 120);
        return flies(easier(by), best);
      });
      if (!all) continue;
      rest(4);
      if (flies(ship, best)) break;
    }
  }
  const out = push(at, ship, best.x, true);
  return out.badness > 0.05 ? null : { ...out, steer: best.x, orbit: at.speed, turn: at.spin * ground.radius };
}

/**
 * What the ship can't take holds back a flight on air-breathing engines: { heat, press }, how much less the flight would take, m/s, if the ship could
 * take ten times as much heat from the air, or three times its pressure.
 *   flight: what launch gave for the rest of the setup
 */
export function heldBack(ground, setup, flight) {
  /** Little by little, as the best way up changes along with the limit */
  const less = (key, value, steps) => {
    let { steer, dv } = flight;
    for (const by of setup.jets && steer && dv > 200 ? steps : []) {
      const other = launch(ground, { ...setup, steer, [key]: by * value });
      if (other && other.dv < dv) ({ steer, dv } = other);
    }
    return flight.dv - dv;
  };
  return { heat: less("heat", setup.heat ?? HOT, [3, 10]), press: less("most", setup.most ?? USUAL.most, [1.7, 3]) };
}
/** The same in words, or nothing if it makes little difference */
export function aboutHeld({ heat, press }) {
  if (Math.max(heat, press) < 100) return "";
  const most = heat > press, less = `${(Math.max(heat, press) / 1e3).toPrecision(2)} km/s less`;
  return `${most ? "Heat" : "The pressure"} of the air holds it back more than its engines do. If it could take ${most ? "ten times as much heat" : "three times as much pressure"}, it would need at least ${less}.`;
}

/** A fall through air from orbit.  `low`: where the path would come closest without air, from the centre.  left: the delta-v that the last burn should take */
function fall(at, low, { back, left, shield }, keep) {
  const { mu, radius, spin, target, air, top } = at;
  const leave = Math.sqrt(2 * mu * low / (target * (target + low))), drop = at.speed - leave, path = [];
  // along the ellipse down to the air
  const e = (target - low) / (target + low), p = low * (1 + e), axis = (target + low) / 2, mean = Math.sqrt(mu / axis ** 3);
  const edge = Math.min(top, target), cos = (p / edge - 1) / e, entry = 2 * Math.PI - Math.acos(Math.max(-1, Math.min(1, cos)));
  const since = f => { const E = 2 * Math.atan2(Math.sqrt(1 - e) * Math.sin(f / 2), Math.sqrt(1 + e) * Math.cos(f / 2)); return ((E < 0 ? E + 2 * Math.PI : E) - e * Math.sin(E)) / mean; };
  let r = target, angle = 0, up = 0, round = at.speed, t = 0, hottest = 0;
  const save = (dv, on) => path.push({ t, height: r - radius, angle, ground: angle - spin * t, up, round, air: Math.hypot(up, round - spin * r), dv, on });
  if (keep) save(0, false);
  for (let i = 0, n = keep ? 120 : 1; i <= n; i++) {
    const f = Math.PI + (entry - Math.PI) * (keep ? i / n : 1);
    r = p / (1 + e * Math.cos(f)); angle = f - Math.PI; t = since(f) - Math.PI / mean;
    up = Math.sqrt(mu / p) * e * Math.sin(f); round = Math.sqrt(mu * p) / r;
    if (keep) save(drop, false);
  }
  const rate = (r, up, round, push, shield) => {
    const [rho] = density(air, r - radius), along = round - spin * r, fast = Math.max(1e-6, Math.hypot(up, along)), slow = 0.5 * rho * fast * fast / shield + push;
    return [round * round / r - mu / (r * r) - slow * up / fast, -up * round / r - slow * along / fast, slow];
  };
  const states = [];
  let guard = 0;
  while (r > radius && guard++ < 20000) {
    states.push([r, angle, up, round, t]);
    const fast = Math.hypot(up, round - spin * r), [rho, depth] = density(air, r - radius), steady = Math.sqrt(2 * shield * mu / (r * r * rho || 1e-30));
    if (Math.abs(fast / steady - 1) < 0.03 && -up > 0.99 * fast) {
      // straight down as fast as the air allows
      const step = Math.min(0.03 * depth / steady, Math.max(0.1, (r - radius) / steady / 3));
      up = -steady; r += step * up; round = spin * r; angle += step * spin; t += step;
      continue;
    }
    const now = rate(r, up, round, 0, shield);
    const step = Math.min(2e3 / Math.max(fast, 1), 0.1 * fast / Math.max(now[2], 1e-9), 3, Math.max(0.1, (r - radius) / Math.max(fast, 1) / 3)), h = step / 2;
    const b = rate(r + h * up, up + h * now[0], round + h * now[1], 0, shield);
    angle += step * round / r; t += step; r += step * (up + h * now[0]); up += step * b[0]; round += step * b[1];
    hottest = Math.max(hottest, b[2]);
    if (angle > 2 * Math.PI) return null;            // it only grazes the air
  }
  if (r > radius) return null;
  // the latest place to start the engine: it stops the ship against the air as it gets to the ground
  const stop = from => {
    let [r, angle, up, round, t] = states[from], dv = 0;
    const list = [], started = Math.hypot(up, round - spin * r);
    for (let n = 0; n < 4000; n++) {
      const fast = Math.hypot(up, round - spin * r);
      list.push([r, angle, up, round, t, dv]);
      if (fast < 0.005 * started + 0.05 || r < radius) return { height: r - radius, fast, dv, list };
      const push = back(left - dv)[0], step = Math.min(0.03 * started / push, 0.5 * fast / push), h = step / 2;
      const a = rate(r, up, round, push, shield), b = rate(r + h * up, up + h * a[0], round + h * a[1], push, shield);
      angle += step * round / r; t += step; r += step * (up + h * a[0]); up += step * b[0]; round += step * b[1]; dv += step * push;
    }
    return { height: -1, fast: Infinity, dv, list };
  };
  let low1 = 0, high1 = states.length - 1;
  if (stop(0).height < 0) return null;               // it can't stop, however soon it starts
  while (high1 - low1 > 1) { const m = (low1 + high1) >> 1; if (stop(m).height > 0) low1 = m; else high1 = m; }
  const end = stop(low1);
  if (keep) {
    for (const s of states.slice(0, low1)) { [r, angle, up, round, t] = s; save(drop, false); }
    for (const s of end.list) { [r, angle, up, round, t] = s; save(drop + s[5], true); }
    r = radius; up = 0; round = spin * radius; save(drop + end.dv, true);
  }
  const start = states[low1];
  return { dv: drop + end.dv, drop, last: end.dv, time: end.list.at(-1)[4], felt: hottest, fast: Math.hypot(start[2], start[3] - spin * start[0]), from: start[0] - radius, path };
}

/**
 * The cheapest way down from a circular orbit.  `accel`: of the ship as it touches down, with what propellant it then has.
 * back: for a ship with stages, in place of exhaust: what `steady` gives, by how much delta-v is still to be used.
 * shield: mass over drag area on the way down, kg/m².  Gives dv, time and path as `launch` does, or null if the engine is too weak.
 * Through air, also drop and last (the burns out of orbit and at the ground, m/s), fast and from (speed and height where
 * the last one starts), and felt (the strongest braking by the air, m/s²).
 */
export function land(ground, { accel, exhaust = Infinity, back = steady(accel, -exhaust), altitude, latitude = 0, shield = USUAL.shield }) {
  if (!lifts(ground, accel, latitude)) return null;
  const at = setting(ground, { altitude, latitude });
  const powered = () => {
    const risen = launch({ ...ground, air: null }, { accel, power: back, altitude, latitude });
    if (!risen) return null;
    const { angle, ground: over, t: whole, dv } = risen.path.at(-1);
    const path = risen.path.map(p => ({ ...p, t: whole - p.t, angle: angle - p.angle, ground: over - p.ground, up: -p.up, dv: dv - p.dv })).reverse();
    // whether the engine runs belongs to the stretch after each point
    path.forEach((p, i) => { p.on = path[i + 1]?.on ?? false; });
    return { ...risen, path, air: false };
  };
  if (!ground.air) return powered();
  let best = null;
  const heights = ground.air.filter(([, rho]) => rho > 1e-7 && rho < 0.1 * ground.air[0][1]).map(a => a[0] * 1e3).concat(0);
  // the engine is a little weaker while the propellant for the last burn is still on board
  const solve = (low, keep) => {
    let out = fall(at, low, { back, left: 0, shield });
    if (!out) return null;
    for (let i = 0; i < 3; i++) {
      out = fall(at, low, { back, left: out.last, shield }, keep && i === 2);
      if (!out) return null;
    }
    return out;
  };
  for (const height of heights) {
    const low = ground.radius + height, one = low < at.target ? solve(low) : null;
    if (one && !(one.dv >= best?.dv)) best = { ...one, low };
  }
  // an engine too weak to stop a falling ship in time can still brake all the way from orbit
  if (!best) return powered();
  return { ...solve(best.low, true), air: true, orbit: at.speed, turn: at.spin * ground.radius, peak: accel };
}
