// Taking off and landing as parts of a trip.  The solver flies from orbit to orbit, so this takes what the two flights at
// the ends need out of the ship's budget, asks for the trip with what is left, and adds the flights to its answer.
import { G0, land, launch } from "./ascent.js";
import { abilities, num } from "./common.js";
import { groundOf } from "./surface-data.js";
import { typicalFlight, typicalTrip, usable } from "./typical.js";
import { inAddress, own, ride, standIn } from "./vehicle.js";

const GRID = 0.05, known = new Map();
const brief = (way, ground, f) => f && { dv: f.dv / 1e3, typical: typicalFlight(way, ground, f) / 1e3, days: f.time / 86400, air: !!f.air };
/**
 * launch or land at one acceleration, without its path: { dv in km/s, typical: the same in the typical case, days, air }, or null.  A search for the least propellant asks for
 * many accelerations close together, so if `rough` it goes between ones 5% apart.
 */
function flight(way, ground, accel, exhaust, altitude, rough) {
  const exactly = a => {
    const key = [way, ground.id, a.toPrecision(8), exhaust, altitude].join();
    if (!known.has(key)) {
      const f = (way === "land" ? land : launch)(ground, { accel: a, exhaust, altitude });
      known.set(key, brief(way, ground, f));
    }
    return known.get(key);
  };
  if (!rough) return exactly(accel);
  const place = Math.log(accel) / GRID, step = Math.floor(place), share = place - step;
  const a = exactly(Math.exp(step * GRID)), b = exactly(Math.exp((step + 1) * GRID));
  if (!a || !b) return exactly(accel);           // near the weakest engine that does it
  const mix = k => a[k] + share * (b[k] - a[k]);
  return { dv: mix("dv"), typical: mix("typical"), days: mix("days"), air: a.air };
}

/** A flight of a vehicle with stages, or of its launcher with the vehicle on top.  It gives what flight does, { problem }, or null if the vehicle's own engines are too weak. */
function staged(way, v, ground, altitude, name) {
  const key = [way, ground.id, altitude, ...Object.values(inAddress(v))].join();
  if (!known.has(key)) {
    const at = altitude * 1e3, stack = own(v);
    if (way === "launch" && v.launcher) {
      const up = ride(v, ground, at, name);
      known.set(key, { ...up, typical: up.typical?.dv, lacks: up.typical?.problem });
    }
    else {
      const f = way === "land" ? land(ground, { accel: stack.end, back: stack.back, altitude: at }) : launch(ground, { accel: stack.accel, power: stack.power, tries: 1, altitude: at });
      known.set(key, brief(way, ground, f));
    }
  }
  return known.get(key);
}

/**
 * The flights at the ends of a trip: { up, down }, each missing if not asked for.  `weak` and `short` say what is wrong, if the engine or
 * the budget isn't enough, and `weak` also has the end it is at.
 * With a vehicle in q, `up` may be its launcher's flight.  Then `by` in it says whose, and it takes nothing out of the vehicle's own budget.
 * `lacks` in it says what that launcher can't do in the typical case, if anything.
 *   q: a request with from_surface or to_surface.  ends: [ground, altitude in km, name] at each.  least: the smallest budget for the rest, km/s.  rough: see flight
 */
export function legsOf(q, ends, least = 0, rough = false) {
  const can = q.ship && abilities(q.ship), exhaust = can ? can.ve * 1e3 : Infinity, out = {};
  const ask = (way, [ground, altitude, name]) => {
    if (q.vehicle) {
      const f = staged(way, q.vehicle, ground, altitude, name), by = way === "launch" ? q.vehicle.launcher : null, { end, accel } = own(q.vehicle);
      if (!f) out.weak ??= { way, text: `${q.vehicle.name} can't ${way === "land" ? "land on" : "take off from"} ${name} with its own engines. ${name} pulls with ${num(ground.mu / ground.radius ** 2 / G0, 2)} g, and the vehicle ${way === "land" ? "touches down" : "starts"} at ${num((way === "land" ? end : accel) / G0, 2)} g.${way === "land" ? "" : " Give it a launcher in the builder, or start in orbit."}` };
      else if (f.problem) out.weak ??= { way, text: f.problem };
      else return by ? { ...f, by: by.name } : f;
      return null;
    }
    // it touches down with its tanks empty
    const accel = (can ? way === "land" ? can.end : can.start : q.accel_g) * G0, f = flight(way, ground, accel, exhaust, altitude * 1e3, rough);
    if (!f) out.weak ??= { way, text: `This engine is too weak to ${way === "land" ? "land on" : "take off from"} ${name}, which pulls with ${num(ground.mu / ground.radius ** 2 / G0, 2)} g. The ship has ${num(accel / G0, 2)} g ${can ? way === "land" ? "with empty tanks" : "with full tanks" : "at most"}.` };
    return f;
  };
  if (q.from_surface && ends[0]?.[0]) out.up = ask("launch", ends[0]);
  if (q.to_surface && q.stop !== false && ends[1]?.[0]) out.down = ask("land", ends[1]);
  const all = can ? can.dv : q.dv_km_s, { up, down } = out;
  out.dv = (up && !up.by ? up.dv : 0) + (down?.dv ?? 0);
  out.days = (up?.days ?? 0) + (down?.days ?? 0);
  if (!out.weak && all != null && all - out.dv < Math.max(least, can && !q.vehicle ? 0.01 * can.ve : 0)) {
    const parts = [up && !up.by && `Taking off from ${ends[0][2]} takes ${num(up.dv)} km/s`, down && `${up && !up.by ? "landing" : "Landing"} on ${ends[1][2]} ${up && !up.by ? "" : "takes "}${num(down.dv)}${up && !up.by ? "" : " km/s"}`].filter(Boolean);
    out.short = `${parts.join(" and ")}. This ship has ${num(all)} km/s in all, so too little is left for the trip between.`;
  }
  return out;
}

/** The same flights in the typical case.  `between` then also leaves the rest of the trip less to use.  See typical.js */
export function typicalEnds({ up, down, days }) {
  const as = f => f && { ...f, dv: f.typical };
  return { up: as(up), down: as(down), days, dv: (up && !up.by ? up.typical : 0) + (down?.typical ?? 0), typical: true };
}
/** The delta-v of a trip with its flights, as `whole` gives it, in the typical case, km/s */
export function typicalDv({ dv_used_km_s, up, down }) {
  const ends = [up && !up.by && up, down].filter(Boolean);
  return typicalTrip(dv_used_km_s - ends.reduce((s, f) => s + f.dv, 0)) + ends.reduce((s, f) => s + f.typical, 0);
}

/**
 * What taking off from and landing on each of these bodies takes, for a ship whose acceleration stays the same: Maps `up` and `down` of id
 * to km/s, for the flights that q asks for.  null where the engine is too weak.  Bodies without ground are missing.
 * altitude(id): of the orbit, km.  q.typical: for the typical case
 */
export function flightsAt(q, catalog, ids, altitude) {
  const size = q.typical ? "typical" : "dv";
  const out = { up: new Map(), down: new Map() };
  for (const id of ids) {
    const ground = (q.from_surface || q.to_surface) && groundOf(catalog, id), end = ground && [ground, altitude(id), id];
    if (!ground) continue;
    if (q.from_surface) out.up.set(id, legsOf({ accel_g: q.accel_g, from_surface: true }, [end]).up?.[size] ?? null);
    if (q.to_surface) out.down.set(id, legsOf({ accel_g: q.accel_g, to_surface: true }, [null, end]).down?.[size] ?? null);
  }
  return out;
}

/** The request for the trip between: with what delta-v, mass and time the flights at the ends leave */
export function between(ask, { up, down, dv, days, typical }) {
  if (!up && !down && !typical) return ask;
  const use = typical ? usable : dv => dv;
  const out = { ...ask, ...(up && { start_day: (ask.start_day ?? 0) + up.days }) };
  if (ask.vehicle) {
    const stack = own(ask.vehicle);
    const from = up && !up.by ? up.dv : 0;
    out.ship = standIn(stack, from, from + use(stack.dv - (down?.dv ?? 0) - from));
  } else if (ask.ship) {
    const { ve } = abilities(ask.ship), { dry_t, propellant_ratio } = ask.ship;
    // propellant for the landing is dead weight until then
    const spent = dry_t * Math.exp((down?.dv ?? 0) / ve), full = dry_t * (1 + propellant_ratio) * Math.exp(-(up?.dv ?? 0) / ve);
    // and so is a reserve, to the end
    const empty = typical ? full * Math.exp(-usable(ve * Math.log(full / spent)) / ve) : spent;
    out.ship = { ...ask.ship, dry_t: empty, propellant_ratio: full / empty - 1 };
  }
  if (ask.dv_km_s != null) out.dv_km_s = use(ask.dv_km_s - dv);
  return out;
}

/** Puts the flights at the ends around a trip that the solver found.  Its days count from the start of the date again. */
export function whole(trip, { up, down, dv }) {
  if (!up && !down) return trip;
  const late = up?.days ?? 0, later = d => d + late;
  return { ...trip, up, down, depart_day: later(trip.depart_day), arrive_day: later(trip.arrive_day), dv_used_km_s: trip.dv_used_km_s + dv,
    events: trip.events.map(e => ({ ...e, day: later(e.day), ...(e.moon_dates && { moon_dates: e.moon_dates.map(later) }) })),
    path: { ...trip.path, day: trip.path.day.map(later) } };
}

/** When a trip starts and ends, days: on the ground if it does so there */
export const startsOn = t => t.depart_day - (t.up?.days ?? 0), endsOn = t => t.arrive_day + (t.down?.days ?? 0);
