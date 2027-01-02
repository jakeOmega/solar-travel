// Ships made of stages.
//
// A vehicle is { id, name, payload_t, press_kpa, returns, stages, launcher, lander }.
//   payload_t: the most it carries, which is also what it carries when nothing else is said.
//   stages: the one that burns first comes first.  Each is { name, drive, count, isp_s, thrust_n, dry_t, propellant_t }, with dry_t
//     everything that is left of it when it is empty, its engines included.  An empty stage is dropped, except for the last one.
//     A stage may also have `jet`, engines that breathe air next to its rocket, for taking off: { drive, count, thrust_n, isp_s, top, ram, oxygen, turns, heat }, as in jets.js
//     with thrust_n for all of them, and heat the most heat from the air that the ship takes while it flies on them, kW/m².  They stay on board as long as the stage does, so dry_t includes them.
//   launcher: another vehicle that takes this one to orbit as its payload, or nothing.
//   lander: another vehicle that this one carries as payload.  It lands and comes back up while this one stays in orbit.  Or nothing.
//   press_kpa: the most pressure of oncoming air that it takes when it takes off, kPa.
//   returns: as a launcher, whether its last stage keeps enough propellant to land where it came from.
//
// Delta-v is counted as in the solver, where that of several stages adds up at any speed.
import { G0, HOT, USUAL, firstPush, heldBack, land, launch } from "./ascent.js";
import { typicalFlight } from "./typical.js";

/** The most any exhaust can have, which is light's, and the least that the solver takes, s */
const ISP = [100, 30570322];
export const LIMITS = { payload_t: [0, 1e9], isp_s: ISP, thrust_n: [0.001, 1e12], dry_t: [0.0001, 1e9], propellant_t: [0.0001, 1e12], count: [1, 1000], top: [100, 299792458], heat: [10, 1e6], press_kpa: [1, 1e4], stages: 8 };
/** What the specific impulse of an air-breathing engine may be, s, or else 0 if it uses no propellant */
export const JET_ISP = [100, 1e6];
export const USUAL_PRESS = USUAL.most / 1e3;
/** The same in Pa, as launch wants it */
const mostOf = vehicle => 1e3 * (vehicle.press_kpa ?? USUAL_PRESS);
export const USUAL_HEAT = HOT / 1e3;
const KINDS = ["ram", "oxygen", "turns"];

/**
 * What the stages do one after the other.  cargo: what they carry, t.  reserve: propellant that the last stage keeps, t.
 * Gives the whole mass, t, the delta-v in km/s and the burn time in s, of all and of each stage, and:
 *   power(dv): the acceleration in m/s² at full thrust once `dv` m/s are used, and how many times lighter the ship is by then.
 *     Past the end the last stage goes on burning itself up, so that a flight that takes too much can still be worked out.
 *   back(dv): the same with `dv` still to be used
 *   jets(ground, from): its air-breathing engines there, as launch takes them, once `from` m/s are used, or nothing if none of them works there
 * Propellant that those burn counts as the delta-v that the rocket would have had from it.
 */
export function stackOf({ stages }, cargo, reserve = 0) {
  const list = [];
  let above = cargo;
  for (let i = stages.length - 1; i >= 0; i--) {
    const s = stages[i], empty = above + s.dry_t + (i === stages.length - 1 ? reserve : 0), full = above + s.dry_t + s.propellant_t, ve = s.isp_s * G0;
    list.unshift({ ...s, full, empty, ve, dv: ve * Math.log(full / empty), burn: (full - empty) * 1e3 * ve / s.thrust_n, accel: s.thrust_n / full / 1e3, end: s.thrust_n / empty / 1e3 });
    above = full;
  }
  let sum = 0;
  for (const s of list) { s.from = sum; sum += s.dv; }
  const at = dv => list.find((s, i) => dv < s.from + s.dv || i === list.length - 1);
  const mass = dv => { const s = at(dv); return s.full * Math.exp(-(dv - s.from) / s.ve); };
  const power = dv => { const m = mass(dv); return [at(dv).thrust_n / m / 1e3, above / m]; };
  const works = (s, ground) => s.jet && ground.air && (!s.jet.oxygen || ground.id === "earth");
  const jets = (ground, from = 0) => list.some(s => works(s, ground)) ? dv => {
    const s = at(from + dv), j = works(s, ground) && s.jet;
    return j ? { accel: j.thrust_n / mass(from + dv) / 1e3, top: j.top, ram: j.ram, turns: j.turns, uses: j.isp_s ? s.isp_s / j.isp_s : 0 } : null;
  } : undefined;
  /** Burn time until some delta-v is used, s */
  const time = dv => list.reduce((t, s) => dv <= s.from ? t : t + s.burn * (dv >= s.from + s.dv ? 1 : Math.expm1(-(dv - s.from) / s.ve) / Math.expm1(-s.dv / s.ve)), 0);
  return { stages: list, mass: above, dv: sum / 1e3, burn: list.reduce((t, s) => t + s.burn, 0), accel: list[0].accel, end: list.at(-1).end,
    massAfter: mass, time, power, jets, heat: 1e3 * (list.find(s => s.jet)?.jet.heat ?? USUAL_HEAT), back: left => power(sum - left),
    /** Propellant used up between two amounts of delta-v, t */
    used: (a, b) => list.reduce((t, s) => { const f = dv => Math.min(s.dv, Math.max(0, dv - s.from)); return t + s.full * (Math.exp(-f(a) / s.ve) - Math.exp(-f(b) / s.ve)); }, 0),
    /** The stages dropped between two amounts of delta-v */
    dropped: (a, b) => list.slice(0, -1).filter(s => s.from + s.dv > a + 1e-6 && s.from + s.dv <= b + 1e-6) };
}

/** A vehicle by itself, with the most it carries */
export const own = vehicle => stackOf(vehicle, vehicle.payload_t);

/**
 * The ship with one engine that stands in for a stack between two amounts of delta-v, km/s, as the solver knows only such ships.  It has the same
 * delta-v, burns for as long and starts with the same acceleration.  If the stages get weaker, no such ship exists, and the one given
 * burns for as long at an acceleration that hardly changes.
 */
export function standIn(stack, from = 0, to = stack.dv) {
  const dv = (to - from) * 1e3, time = stack.time(to * 1e3) - stack.time(from * 1e3), [accel] = stack.power(from * 1e3), mass = stack.massAfter(from * 1e3);
  // x: delta-v over exhaust speed.  A ship's mean acceleration is that at the start times x / (1 - exp(-x)).
  const share = x => -Math.expm1(-x) / x, lowest = Math.max(Math.log(1.01), dv / (ISP[1] * G0)), highest = Math.max(lowest, Math.min(Math.log(1001), dv / (ISP[0] * G0)));
  let lo = lowest, hi = highest;
  for (let i = 0; i < 60; i++) { const x = (lo + hi) / 2; if (share(x) > time * accel / dv) lo = x; else hi = x; }
  const x = (lo + hi) / 2, start = dv / time * share(x), ratio = Math.min(1000, Math.max(0.01, Math.expm1(x)));
  // only accelerations matter to the solver, so a ship too big or too small for it may as well be another size
  const size = Math.min(1, 0.999 * LIMITS.dry_t[1] * (1 + ratio) / mass, 0.999 * LIMITS.thrust_n[1] / (start * mass * 1e3)) * Math.max(1, 0.0011 * (1 + ratio) / mass, 0.0011 / (start * mass * 1e3));
  return { isp_s: Math.min(ISP[1], Math.max(ISP[0], dv / Math.log1p(ratio) / G0)), thrust_n: start * mass * 1e3 * size, dry_t: mass / (1 + ratio) * size, propellant_ratio: ratio };
}

/** What an acceleration has to do with the ground there, for messages: in g of Earth */
const pull = ground => ground.mu / ground.radius ** 2 / G0;
const say = (x, n = 3) => x.toLocaleString("en", Math.abs(x) >= 10 ** (n - 1) ? { maximumFractionDigits: 0 } : { maximumSignificantDigits: n });

/** What the last stage of a vehicle needs to land by itself from a circular orbit: { reserve: propellant, t, landing }, or null if its engines are too weak.  typical: the same in the typical case */
const landAgain = (vehicle, ground, altitude, latitude) => {
  const last = vehicle.stages.at(-1), { end, stages: [{ ve }] } = stackOf({ stages: [last] }, 0), down = land(ground, { accel: end, exhaust: ve, altitude, latitude });
  if (!down) return null;
  const keep = dv => ({ reserve: last.dry_t * Math.expm1(dv / ve), landing: { dv: dv / 1e3, days: down.time / 86400 } });
  return { ...keep(down.dv), typical: keep(typicalFlight("land", ground, down)) };
};
const fits = (vehicle, kept) => kept.reserve < 0.999 * vehicle.stages.at(-1).propellant_t;
/** The same, or null too if that stage doesn't hold as much */
export function reserveFor(vehicle, ground, altitude, latitude) {
  const kept = landAgain(vehicle, ground, altitude, latitude);
  return kept && fits(vehicle, kept) ? kept : null;
}

/** Why a vehicle that does lift off finds no way to orbit: a later stage that falls back before it is fast enough */
function tooSlow(vehicle, stack, ground, place) {
  const later = stack.stages.slice(1).filter(s => s.dv > 0), slow = later.reduce((a, b) => b.accel < a.accel ? b : a, later[0] ?? stack.stages[0]), i = stack.stages.indexOf(slow);
  return `${vehicle.name} can't get to orbit from ${place}. ${i ? `${slow.name || `Stage ${i + 1}`} starts at ${say(slow.accel / G0, 2)} g, which could do from a faster start, but here it falls back before it is fast enough to stay up. More delta-v in the stages below it would help, or more thrust or less mass in this one.`
    : stack.jets(ground) ? `Its air-breathing engines lift it, but at ${say(slow.accel / G0, 2)} g its rocket is too weak to take over when the air gets thin.`
    : `It climbs too slowly at ${say(slow.accel / G0, 2)} g to get fast enough to stay up.`}`;
}

/**
 * A flight of a launcher to a circular orbit, with something as payload.  Delta-v in km/s:
 *   dv: what the flight takes.  have: what the launcher has for it.  reserve: propellant it keeps, t, to land with landing.dv
 *   flight, stack: see launch and stackOf
 *   held(): see heldBack
 *   problem: why it can't do it, if it can't
 *   typical: dv, have, reserve, landing and problem in the typical case, for the same path.  Only if it gets to orbit at all.  See typical.js
 * cargo: t.  altitude: m.  place: what to call the body
 */
export function lift(vehicle, cargo, ground, altitude, place, more = {}) {
  const last = vehicle.stages.at(-1), out = { reserve: 0 };
  if (vehicle.returns) {
    const kept = landAgain(vehicle, ground, altitude, more.latitude), { end } = stackOf({ stages: [last] }, 0);
    if (!kept) return { ...out, problem: `${vehicle.name} can't land again: its last stage is too weak to stop, at ${say(end / G0, 2)} g when empty where ${place} pulls with ${say(pull(ground), 2)} g.` };
    if (!fits(vehicle, kept)) return { ...out, problem: `${vehicle.name} can't land again: its last stage would need ${say(kept.reserve)} t of propellant for that, and holds ${say(last.propellant_t)} t.` };
    Object.assign(out, kept);
  }
  const { typical: kept } = out;
  delete out.typical;
  const stack = out.stack = stackOf(vehicle, cargo, out.reserve), jets = stack.jets(ground), setup = { accel: stack.accel, power: stack.power, jets, heat: stack.heat, most: mostOf(vehicle), tries: 1, altitude, ...more }, flight = launch(ground, setup);
  out.have = stack.dv;
  if (!flight) {
    const push = firstPush(ground, stack.accel, jets), weak = push < 1.02 * pull(ground) * G0;
    return { ...out, problem: weak ? `${vehicle.name} is too weak to take off from ${place}: it starts at ${say(push / G0, 2)} g, and ${place} pulls with ${say(pull(ground), 2)} g.${vehicle.stages[0].jet && !jets ? ` Its air-breathing engines don't work there.` : ""}`
      : tooSlow(vehicle, stack, ground, place) };
  }
  Object.assign(out, { flight, dv: flight.dv / 1e3, days: flight.time / 86400, held: () => heldBack(ground, setup, flight) });
  if (out.dv > out.have) out.problem = `${vehicle.name} runs out of propellant before it gets to orbit. That takes ${say(out.dv)} km/s, and it has ${say(out.have)} km/s${out.reserve ? " besides what it keeps to land" : ""}.`;
  const typical = out.typical = { reserve: 0, ...kept, dv: typicalFlight("launch", ground, flight) / 1e3 };
  // no less than nothing, if it can't even hold that much
  typical.have = typical.reserve ? stackOf(vehicle, cargo, Math.min(typical.reserve, 0.999 * last.propellant_t)).dv : out.have;
  if (kept && !fits(vehicle, kept)) typical.problem = `${vehicle.name} holds too little propellant to land again.`;
  else if (typical.dv > typical.have) typical.problem = `${vehicle.name} falls ${say(typical.dv - typical.have, 2)} km/s short of orbit.`;
  return out;
}

/** The same for what a vehicle's own launcher does with it, which may also be too heavy for that. */
export function ride(vehicle, ground, altitude, place) {
  const { launcher } = vehicle, { mass } = own(vehicle);
  if (mass > launcher.payload_t * 1.000001) return { problem: `${vehicle.name} weighs ${say(mass)} t with full tanks, more than the ${say(launcher.payload_t)} t that ${launcher.name} can carry.` };
  return lift(launcher, mass, ground, altitude, place);
}

const ORBIT = ground => Math.sqrt(ground.mu / ground.radius);
/**
 * A landing from a circular orbit that starts with full tanks, so that the ship touches down with whatever it has left.  Gives what land does, and
 * may take more than the ship has.  setup: see land
 */
export function touchDown(stack, ground, setup) {
  const all = 1e3 * stack.dv, speed = 1.1 * ORBIT(ground);
  // how strong it is at the ground depends on what the landing took, so this tries again until that fits
  for (const start of [Math.min(all, ground.air ? speed / 4 : speed), all]) {
    for (let i = 0, dv = start, flight; i < 12; i++) {
      const used = dv;
      flight = land(ground, { ...setup, accel: stack.power(used)[0], back: left => stack.power(used - left) });
      if (!flight) break;
      if (Math.abs(flight.dv / used - 1) < 0.003) return flight;
      dv = i > 5 ? (used + flight.dv) / 2 : flight.dv;     // in case a stage that runs empty makes it jump to and fro
    }
  }
  return null;
}

/**
 * A lander's flight from a circular orbit to the ground and back up, with its payload on board both ways.  Delta-v in km/s:
 *   have: what it has in all.  down: { dv, days, drops: names of the stages dropped on the way }.  problem: why it can't land, if it can't
 *   up: { dv, days, have, leaves: names of the stages left on the ground }, if it gets back to that orbit.  stuck: why not, if it doesn't
 *   Both have `typical` too: dv in the typical case.  For up that is { dv, have }, as what landing took is gone from it
 *   lacks, strands: why it can't land, or come back, in the typical case, if only the best case lets it
 * altitude: m.  place: what to call the body.  latitude: see land
 */
export function sortie(vehicle, ground, altitude, place, latitude = 0) {
  const stack = own(vehicle), name = vehicle.name, label = s => s.name || `stage ${stack.stages.indexOf(s) + 1}`, flight = touchDown(stack, ground, { altitude, latitude }), out = { have: stack.dv };
  if (!flight) return { ...out, problem: `${name} can't land on ${place}: its engines are too weak to stop. ${place} pulls with ${say(pull(ground), 2)} g, and ${name} starts at ${say(stack.accel / G0, 2)} g.` };
  const used = flight.dv, left = 1e3 * stack.dv - used;
  const typical = typicalFlight("land", ground, flight), more = typical - used;     // what landing typically takes on top
  out.down = { dv: used / 1e3, typical: typical / 1e3, days: flight.time / 86400, air: flight.air, drops: stack.dropped(0, used).map(label) };
  if (left < 0) return { ...out, problem: `${name} can't land on ${place}: that takes ${say(used / 1e3)} km/s, and it has ${say(stack.dv)} km/s.` };
  if (more > left) out.lacks = `${name} runs out of propellant before it lands.`;
  // up again without the stage that did the landing, as it is dead weight by then, or with it if the rest can't do it alone
  const first = stack.stages.findIndex((s, i) => used < s.from + s.dv || i === stack.stages.length - 1), light = stack.power(used)[1], ways = [];
  const end = stack.stages[first].from + stack.stages[first].dv;
  const go = (accel, power, jets, have, lost, leaves) => {
    const f = launch(ground, { accel, power, jets, heat: stack.heat, most: mostOf(vehicle), tries: 1, altitude, latitude });
    ways.push({ have: have / 1e3, leaves, accel: firstPush(ground, accel, jets), ...(f && { dv: f.dv / 1e3, days: f.time / 86400, typical: { dv: typicalFlight("launch", ground, f) / 1e3, have: Math.max(0, have - lost) / 1e3 } }) });
  };
  const spare = w => w.dv ? w.have - w.dv : -Infinity;
  if (first < stack.stages.length - 1) {
    const rest = stackOf({ stages: vehicle.stages.slice(first + 1) }, vehicle.payload_t);
    go(rest.accel, rest.power, rest.jets(ground), 1e3 * rest.dv, Math.max(0, typical - end), [label(stack.stages[first])]);
  }
  if (!ways.length || spare(ways[0]) < 0) go(stack.power(used)[0], dv => { const [a, l] = stack.power(used + dv); return [a, l / light]; }, stack.jets(ground, used), left, more, []);
  const best = ways.reduce((a, b) => spare(b) > spare(a) ? b : a);
  if (spare(best) >= 0) {
    const { accel, ...up } = best, short = up.typical.dv - up.typical.have;
    return { ...out, up, ...(!out.lacks && short > 0 && { strands: `Typically it falls ${say(short, 2)} km/s short of getting back up.` }) };
  }
  const strongest = Math.max(...ways.map(w => w.accel));
  return { ...out, stuck: best.dv ? `${name} can't get back up: that takes ${say(best.dv)} km/s, and it has ${say(best.have)} km/s left after landing.`
    : `${name} can't get back up: it is too weak to take off, at ${say(strongest / G0, 2)} g where ${place} pulls with ${say(pull(ground), 2)} g.` };
}

/** The same for what a ship's lander does, which may also be too heavy for the ship */
export function visit(vehicle, ground, altitude, place) {
  const { lander } = vehicle, { mass } = own(lander);
  if (mass > vehicle.payload_t * 1.000001) return { problem: `${lander.name} weighs ${say(mass)} t with full tanks, more than the ${say(vehicle.payload_t)} t that ${vehicle.name} can carry.` };
  return sortie(lander, ground, altitude, place);
}

/** The most that a vehicle can take to an orbit, t, or 0 if it can't even get there empty.  typical: whether to go by the typical case.  most: what it can't exceed, if that is known. `pause` is awaited between flights, and ends the search if it gives true. */
export async function mostPayload(vehicle, ground, altitude, pause = async () => false, typical = false, most = Infinity) {
  let steer;
  const spare = async cargo => {
    if (await pause()) return null;
    let all = lift(vehicle, cargo, ground, altitude, "", { steer });
    // that it fails with what worked for a lighter ship doesn't say much
    if (steer && !(all.have > all.dv)) {
      if (await pause()) return null;
      all = lift(vehicle, cargo, ground, altitude, "");
    }
    const { have, dv, problem } = typical && all.typical || all;
    if (!all.flight) return all.problem ? -Infinity : null;
    // a ship far too heavy flies so differently that its steering would mislead the next one
    if (have > dv) steer = all.flight.steer;
    return typical && problem ? Math.min(have - dv, -1e-9) : have - dv;
  };
  let lo = 0, left = await spare(0);
  if (left === null) return null;
  if (!(left >= 0)) return 0;
  // it can't carry more than its thrust lifts
  const empty = stackOf(vehicle, 0);
  let hi = Math.min(1.001 * most, (vehicle.stages[0].thrust_n + (vehicle.stages[0].jet?.thrust_n ?? 0)) / 1e3 / (pull(ground) * G0) - empty.mass), short = -Infinity;
  const close = empty.jets(ground) ? 0.01 : 0.002;         // flights on jets take long to work out
  for (let i = 0; i < 24 && hi - lo > close * hi; i++) {
    // between the middle and where a straight line says, which alone can creep up from one side
    const line = isFinite(short) ? lo + (hi - lo) * left / (left - short) : (lo + hi) / 2, x = i % 3 === 2 ? (lo + hi) / 2 : Math.min(hi - 0.001 * (hi - lo), Math.max(lo + 0.001 * (hi - lo), line));
    const y = await spare(x);
    if (y === null) return null;
    if (y >= 0) { lo = x; left = y; } else { hi = x; short = y; }
  }
  // three digits, and a value that does work: the search for the best way up isn't perfect, so what flights take jumps a little
  for (let step = 10 ** (Math.floor(Math.log10(lo)) - 2), n = Math.floor(lo / step); n > 0; n -= 2) {
    const x = +(n * step).toPrecision(3), y = await spare(x);
    if (y === null) return null;
    if (y >= 0) return x;
  }
  return 0;
}

// ---- in an address ----
//
// Only letters, digits, dots, hyphens and underscores, as every other character takes three or more in a link.

const pack = text => encodeURIComponent(text).replace(/[._~!*'()-]/g, c => "%" + c.charCodeAt(0).toString(16)).replaceAll("%", ".");
const unpack = text => decodeURIComponent(text.replaceAll(".", "%"));
const number = x => String(x).replace("+", "");
const HEAD = 4, EACH = ["name", "drive", "count", "isp_s", "thrust_n", "dry_t", "propellant_t"], TEXTS = new Set(["name", "drive"]);

// Air-breathing engines come after all stages, behind a part that is just a hyphen: which stage, then these, and which of KINDS they are, with the heat after a hyphen if it isn't the usual
const JET = ["drive", "count", "thrust_n", "isp_s", "top"];
const jetsWritten = v => v.stages.flatMap(({ jet }, i) => jet ? [i, ...JET.map(k => TEXTS.has(k) ? pack(jet[k]) : number(jet[k])), KINDS.map(k => jet[k] ? 1 : 0).join("") + (jet.heat === USUAL_HEAT ? "" : `-${number(jet.heat)}`)] : []);
const written = v => [pack(v.id), pack(v.name), number(v.payload_t), `${v.returns ? 1 : 0}${(v.press_kpa ?? USUAL_PRESS) === USUAL_PRESS ? "" : `-${number(v.press_kpa)}`}`, ...v.stages.flatMap(s => EACH.map(k => TEXTS.has(k) ? pack(s[k]) : number(s[k]))), ...(v.stages.some(s => s.jet) ? ["-", ...jetsWritten(v)] : [])].join("_");
/** The other vehicles that one may go with, which are left out of those in turn */
export const OTHERS = ["launcher", "lander"];
/** What goes into an address for a vehicle: vehicle, and launcher and lander if it has them */
export const inAddress = v => v ? { vehicle: written(v), ...Object.fromEntries(OTHERS.filter(k => v[k]).map(k => [k, written(v[k])])) } : {};

function read(text) {
  const all = text?.split("_") ?? [], split = all.indexOf("-"), parts = split < 0 ? all : all.slice(0, split), jets = split < 0 ? [] : all.slice(split + 1), stages = [];
  if (parts.length < HEAD + EACH.length || (parts.length - HEAD) % EACH.length) return null;
  for (let i = HEAD; i < parts.length; i += EACH.length) stages.push(Object.fromEntries(EACH.map((k, j) => [k, TEXTS.has(k) ? unpack(parts[i + j]) : +parts[i + j]])));
  for (let i = 0, n = JET.length + 2; i < jets.length; i += n) {
    const stage = stages[+jets[i]];
    if (!stage || i + n > jets.length) return null;
    const [kinds, heat] = jets[i + n - 1].split(/-(.*)/);
    stage.jet = { ...Object.fromEntries(JET.map((k, j) => [k, TEXTS.has(k) ? unpack(jets[i + 1 + j]) : +jets[i + 1 + j]])), ...Object.fromEntries(KINDS.map((k, j) => [k, kinds[j] === "1"])), heat: heat === undefined ? USUAL_HEAT : +heat };
  }
  const [returns, press] = parts[3].split(/-(.*)/);
  return checked({ id: unpack(parts[0]), name: unpack(parts[1]), payload_t: +parts[2], returns: returns === "1", ...(press && { press_kpa: +press }), stages });
}
/** The vehicle in an address, or null */
export function fromAddress(p) {
  try {
    const v = read(p.get("vehicle"));
    return v && { ...v, ...Object.fromEntries(OTHERS.map(k => [k, read(p.get(k))])) };
  } catch { return null; }
}

/** What is wrong with a vehicle, as text, or nothing */
export function problemIn(v) {
  const within = (x, [lo, hi]) => typeof x === "number" && x >= lo && x <= hi, range = ([lo, hi]) => `from ${lo.toLocaleString("en", { maximumSignificantDigits: 6 })} to ${hi.toLocaleString("en")}`;
  if (!within(v.payload_t, LIMITS.payload_t)) return `Payload must be ${range(LIMITS.payload_t)} t.`;
  if (!within(v.press_kpa ?? USUAL_PRESS, LIMITS.press_kpa)) return `Air pressure must be ${range(LIMITS.press_kpa)} kPa.`;
  for (const [i, s] of v.stages.entries()) {
    const which = s.name || `Stage ${i + 1}`;
    for (const [key, label] of [["isp_s", "specific impulse"], ["thrust_n", "thrust"], ["dry_t", "empty mass"], ["propellant_t", "propellant"]]) {
      if (!within(s[key], LIMITS[key])) return `${which}: ${label} must be ${range(LIMITS[key])}.`;
    }
    if (!s.jet) continue;
    if (!within(s.jet.thrust_n, LIMITS.thrust_n)) return `${which}: thrust in air must be ${range(LIMITS.thrust_n)}.`;
    if (s.jet.isp_s !== 0 && !within(s.jet.isp_s, JET_ISP)) return `${which}: specific impulse in air must be ${range(JET_ISP)}, or 0 if it uses no propellant.`;
    if (!within(s.jet.top, LIMITS.top)) return `${which}: top speed in air must be ${range(LIMITS.top)}.`;
    if (!within(s.jet.heat ?? USUAL_HEAT, LIMITS.heat)) return `${which}: heat from the air must be ${range(LIMITS.heat)}.`;
  }
}

/** A vehicle from a file, a link or storage with only what belongs in one, or null if it isn't one */
export function checked(v) {
  const text = (x, most) => typeof x === "string" ? x.slice(0, most) : "";
  if (!v || typeof v !== "object" || !Array.isArray(v.stages) || !v.stages.length || v.stages.length > LIMITS.stages || !v.stages.every(s => s && typeof s === "object")) return null;
  const many = n => Number.isInteger(n) && n >= 1 ? Math.min(n, LIMITS.count[1]) : 1;
  const jet = j => j && typeof j === "object" && { jet: { drive: text(j.drive, 40), count: many(j.count), thrust_n: j.thrust_n, isp_s: j.isp_s, top: j.top, heat: j.heat ?? USUAL_HEAT, ...Object.fromEntries(KINDS.map(k => [k, j[k] === true])) } };
  const out = { id: text(v.id, 60), name: text(v.name, 60), payload_t: v.payload_t, press_kpa: v.press_kpa ?? USUAL_PRESS, returns: v.returns === true,
    stages: v.stages.map(s => ({ name: text(s.name, 60), drive: text(s.drive, 40), count: many(s.count), isp_s: s.isp_s, thrust_n: s.thrust_n, dry_t: s.dry_t, propellant_t: s.propellant_t, ...jet(s.jet) })) };
  return out.id && out.name && !problemIn(out) ? out : null;
}
