import { findLowest, roundUp, safeArrival, soonestArrival } from "./arrive.js";
import { AU_KM, abilities, add, budgetsFor, capital, centerOf, distance, duration, getJSON, kilometers, lines, list, moonPasses, moonPassesNote, moonsOf, namesOf, num, offerPlaces, orbitsFor, skyFor, standing } from "./common.js";
import { DRIVES, GROUPS, aboutDrive } from "./drives.js";
import { between, endsOn, legsOf, startsOn, typicalDv, typicalEnds, whole } from "./legs.js";
import { SkyMap, around, bodyAt, locate } from "./map.js";
import { OnboardPanel, fromSun } from "./onboard.js";
import { momentsOf, player } from "./playback.js";
import { Orbits, arrivalSpeed, orbitParams, passes } from "./orbits.js";
import { fitSlider } from "./sliders.js";
import { groundOf } from "./surface-data.js";
import { aboutTypical } from "./typical.js";
import { get, offer } from "./garage.js";
import { fromAddress as vehicleIn, inAddress, own, standIn } from "./vehicle.js";

const $ = id => document.getElementById(id);
const DAY_MS = 86400000, C_KM_S = 299792.458;
const map = new SkyMap($("map")), crew = new OnboardPanel($("onboard"));
let catalog, orbiting, names, major, orbits, eph;
let query, trips = [], shown = null, picked = false, day = 0, request = null;
let unfinished = false;               // whether the trips shown may still be beaten by one the solver is looking for

// ---- text ----

function when(d, fine) {
  const t = new Date(Date.parse(query.date + "T00:00Z") + d * DAY_MS);
  if (t.getUTCFullYear() > 9999) return `the year ${num(t.getUTCFullYear())}`;
  const o = { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" };
  return t.toLocaleString("en-GB", fine ? { ...o, hour: "2-digit", minute: "2-digit", ...(fine === "seconds" && { second: "2-digit" }) } : o);
}
const date = text => new Date(text + "T00:00Z").toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const short = t => {
  const days = t.arrive_day - t.depart_day;
  return days < 0.1 ? "seconds" : days < 30;
};
/** What the trip goes around */
const hub = t => t?.center ? names[t.center] : "the Sun";
function how(t) {
  const swings = t.events.filter(e => e.moons?.length).map(e => names[moon(e.body).planet]);
  return wayOf(t) + (swings.length ? `, with flybys of moons at ${list(swings)}` : "");
}
function wayOf(t) {
  if (t.kind === "flyby") return `Flyby of ${list(t.via.map(b => names[b]))}`;
  if (t.kind === "midcourse") return "Extra burn on the way";
  const round = t.sun_turns >= 1 ? `, circling ${hub(t)} ${num(t.sun_turns, 2)} times` : "";
  if (t.kind === "window") return (t.depart_day < 1 ? "Direct" : "Wait, then go direct") + round;
  return "Direct, leaving on the date" + round;
}

// ---- inputs ----

// box id: [name in the interface, name in messages]
const NUMBERS = { dv: ["dv_km_s", "Delta-v"], accel: ["accel_g", "Acceleration"] };
const SHIP = {
  isp: ["isp_s", "Specific impulse"], thrust: ["thrust_n", "Thrust"], dry: ["dry_t", "Payload mass"],
  ratio: ["propellant_ratio", "Propellant to payload"],
};
// what "arrive by" can look for: the box it fills, and its words
const GOALS = {
  dv: { ship: false, menu: "Lowest delta-v by a date", lowest: "lowest delta-v", any: "delta-v", show: x => `${exact(x)} km/s` },
  accel: { ship: false, menu: "Lowest acceleration by a date", lowest: "lowest acceleration", any: "acceleration", show: x => `${exact(x)} g` },
  ratio: { ship: true, menu: "Least propellant by a date", lowest: "least propellant", any: "propellant load", show: x => `${exact(x)} : 1` },
};
// looking for the least delta-v on any date takes one request, unlike those
const LEAST = "least", LEAST_NOW = "least-now", isLeast = goal => goal === LEAST || goal === LEAST_NOW;
// what the map of least delta-v may ask of such trips.  The form has no boxes for these, so they stay until another goal is picked.
const RULES = { within_days: Number, flybys: text => text !== "false", flyby_patience: Number, flyby_burn_km_s: Number };
let rules = {};
const SLIDERS = ["dv", "accel", "ratio"];
const byShip = () => $("mode").value === "ship", byVehicle = () => $("mode").value === "vehicle";
let linked = null;                    // the vehicle in the address the page was opened with
const chosenVehicle = () => $("vehicle").value === "link" ? linked : get($("vehicle").value);
const typed = id => parseFloat($(id).value.replace(/,/g, ""));
const exact = x => x.toLocaleString("en", { maximumSignificantDigits: 6 });

const isDistant = id => !!catalog.distant?.some(b => b.id === id);

const moon = id => moonsOf(catalog).find(m => m.id === id);
/** The planet that a trip with these ends stays with, if it does */
const center = q => centerOf(catalog, q.origin, q.destination);
const budgets = (q = { origin: $("origin").value, destination: $("destination").value }) => budgetsFor(catalog, q.origin, q.destination);
function fitBudget() {
  fitSlider($("dv-slide"), budgets());
  if (typed("dv") > 0) $("dv-slide").value = Math.log10(typed("dv"));
}

/** Taking off and landing, if the trip in q includes them: see legs.js */
const legs = q => legsOf(isLeast(q.goal) ? { ...q, dv_km_s: null } : q, [q.origin, q.destination].map(id => {
  const ground = (q.from_surface || q.to_surface) && groundOf(catalog, id);
  return ground && [ground, orbiting.altitude(q, id), names[id]];
}), budgets(q)[0], !!GOALS[q.goal]);

const budget = q => q.ship ? abilities(q.ship).dv : q.dv_km_s;

/** The request with one input set to x. */
const withValue = (q, goal, x) => goal === "ratio" ? { ...q, ship: { ...q.ship, propellant_ratio: x } }
  : { ...q, [NUMBERS[goal][0]]: x };

/** The values of the input being looked for that the planner accepts. */
function searchRange(q, goal) {
  if (goal !== "ratio") return goal === "dv" ? budgets(q) : catalog.limits[NUMBERS[goal][0]];
  const { ve, end } = abilities(q.ship), { propellant_ratio: [lo, hi], start_g: [weak, strong] } = catalog.limits.ship;
  const [slow, fast] = budgets(q);
  return [Math.max(lo, 1.001 * Math.expm1(slow / ve), 1.001 * (end / strong - 1)),
    Math.min(hi, 0.999 * Math.expm1(fast / ve), 0.999 * (end / weak - 1))];
}

/** Days from the start of the departure date to the end of the arrive-by date. */
const deadline = q => (Date.parse(q.arrive_by) - Date.parse(q.date)) / DAY_MS + 1;

function readBoxes(fields, limits) {
  const out = {};
  let problem;
  for (const [id, [key, label]] of Object.entries(fields)) {
    const [lo, hi] = limits[key], sought = $("goal").value === id || id === "dv" && isLeast($("goal").value), v = sought && !(typed(id) >= lo && typed(id) <= hi) ? lo : typed(id), bad = !(v >= lo && v <= hi);
    $(id).setAttribute("aria-invalid", bad);
    if (bad) problem ??= `${label} must be from ${num(lo)} to ${num(hi)}.`;
    out[key] = v;
  }
  return { out, problem };
}

function readForm() {
  const q = {
    origin: $("origin").value, destination: $("destination").value, date: $("date").value,
    may_wait: $("may-wait").checked,
  };
  const ship = byShip(), vehicle = byVehicle() ? chosenVehicle() : null, { out, problem } = vehicle ? { out: standIn(own(vehicle)) } : ship ? readBoxes(SHIP, catalog.limits.ship) : readBoxes(NUMBERS, { ...catalog.limits, dv_km_s: budgets() });
  if (problem) return { problem };
  const goal = $("goal").value;
  if ((ship || vehicle) && !goal) {
    const can = abilities(out), [slow, fast] = budgets(), [weak, strong] = catalog.limits.ship.start_g;
    if (can.dv < slow || can.dv > fast) return { problem: `This ship has ${num(can.dv)} km/s of delta-v. The planner covers ${num(slow)} to ${num(fast)}.` };
    if (can.start < weak) return { problem: `This ship starts at only ${num(can.start, 2)} g, too weak for the planner. Give it more thrust, less payload or less propellant.` };
    if (can.start > strong) return { problem: `This ship starts at ${num(can.start)} g. The planner stops at ${num(strong)}.` };
  }
  if (vehicle) q.vehicle = vehicle;
  if (ship || vehicle) q.ship = out; else Object.assign(q, out);
  const [from, to] = catalog.limits.date;
  if (!q.date || q.date < from || q.date > to) return { problem: `Pick a date from ${from.slice(0, 4)} to ${to.slice(0, 4)}.` };
  if (q.origin === q.destination) return { problem: "Pick two different bodies." };
  const wrong = orbiting.read(q);
  if (wrong) return { problem: wrong };
  const { weak, short } = legs(q);
  // a search for the acceleration or the propellant can put that right, except for a landing, which is with empty tanks
  if (weak && goal !== "accel" && !(goal === "ratio" && weak.way === "launch")) return { problem: weak.text };
  if (short && (!goal || goal === "accel")) return { problem: short };
  if (isLeast(goal)) Object.assign(q, { goal }, rules, goal === LEAST_NOW && { may_wait: false });
  else if (goal) {
    Object.assign(q, { goal, arrive_by: $("arrive-by").value });
    if (!(deadline(q) >= 1)) return { problem: "Pick an arrive-by date on or after the departure date." };
    const [lo, hi] = searchRange(q, goal);
    if (!(lo < hi)) return { problem: "This engine is too weak for the planner at any amount of propellant. Give it more thrust or less payload." };
  }
  return { q };
}

function setBox(id, v, text = num) {
  $(id).value = text(v);
  if (SLIDERS.includes(id)) $(id + "-slide").value = Math.log10(v);
}
function fillForm({ q, ship, count, drive, mode, goal, arriveBy }) {
  $("origin").value = q.origin; $("destination").value = q.destination; $("date").value = q.date;
  $("may-wait").checked = q.may_wait;
  for (const [id, [key]] of Object.entries(NUMBERS)) setBox(id, q[key], exact);
  for (const [id, [key]] of Object.entries(SHIP)) setBox(id, ship[key], exact);
  setBox("count", count, exact);
  $("drive").value = drive;
  $("mode").value = mode;
  $("arrive-by").value = arriveBy;
  fitBudget();
  showGoals(goal);
  showShip();
}

/** Offer what can be looked for with this way of describing the ship, and hide its box. */
function showGoals(goal = $("goal").value) {
  const offered = Object.entries(GOALS).filter(([, g]) => !byVehicle() && g.ship === byShip()), plain = !byShip() && !byVehicle();
  $("goal").replaceChildren(new Option("Soonest arrival", ""), ...(plain && catalog.limits.any_days ? [new Option("Lowest delta-v on any date", LEAST), new Option("Lowest delta-v, leaving on the date", LEAST_NOW)] : []), ...offered.map(([id, g]) => new Option(g.menu, id)));
  $("goal").value = [...$("goal").options].some(o => o.value === goal) ? goal : "";
  $("by-row").hidden = !GOALS[$("goal").value];
  $("may-wait").closest(".check").hidden = isLeast($("goal").value);
  for (const id of Object.keys(GOALS)) $(id).closest(".slider").hidden = $("goal").value === id || id === "dv" && isLeast($("goal").value);
}

const chosenDrive = () => DRIVES.find(d => d.id === $("drive").value);

/** Show the chosen way to describe the ship, and what it adds up to once its propellant load is known. */
function showShip(loaded = $("goal").value !== "ratio") {
  $("by-numbers").hidden = byShip() || byVehicle();
  $("by-ship").hidden = !byShip();
  $("by-vehicle").hidden = !byVehicle();
  if (byVehicle()) showVehicle();
  const d = chosenDrive(), note = $("drive-note"), sum = $("ship-sum");
  note.replaceChildren(); sum.replaceChildren();
  note.hidden = $("count-row").hidden = !d;
  if (d) {
    add(note, "b", `${GROUPS[d.group]}.`);
    note.append(aboutDrive(d, typed("count")));
    const a = add(note, "a", "Source");
    a.href = d.source; a.target = "_blank"; a.rel = "noopener";
  }
  const s = Object.fromEntries(Object.entries(SHIP).map(([id, [key]]) => [key, typed(id)])), can = abilities(s);
  if (!loaded || !(can.dv > 0 && can.start > 0 && isFinite(can.end))) return;
  add(sum, "b", `${num(can.dv)} km/s of delta-v`);
  sum.append(`Starts at ${num(can.start, 2)} g with full tanks and reaches ${num(can.end, 2)} g as they empty. Leaves weighing ${num(s.dry_t * (1 + s.propellant_ratio))} t.`);
  const engines = d?.engine_t * typed("count");
  if (engines >= s.dry_t) add(sum, "span", `The engine${typed("count") > 1 ? "s weigh" : " weighs"} ${num(engines)} t, as much as the whole payload mass here or more.`, "warn");
}

/** What the chosen vehicle adds up to */
function showVehicle() {
  const v = chosenVehicle(), sum = $("vehicle-sum"), stack = own(v);
  sum.replaceChildren();
  add(sum, "b", `${num(stack.dv)} km/s of delta-v`);
  sum.append(`${v.stages.length > 1 ? `${v.stages.length} stages` : "One stage"}, ${num(stack.mass)} t with full tanks and ${num(v.payload_t)} t of payload. Starts at ${num(stack.accel / 9.80665, 2)} g.`
    + (v.launcher ? ` ${v.launcher.name} takes it to orbit when the trip takes off from a surface.` : "")
    + (v.lander ? ` ${v.lander.name} goes down when the trip lands, and the ship stays in orbit.` : ""));
  $("edit-vehicle").href = "vehicles.html#" + new URLSearchParams(inAddress(v));
}

function pickDrive() {
  const d = chosenDrive();
  if (d) { setBox("isp", d.isp_s, exact); setBox("count", d.engines ?? 1, exact); setBox("thrust", d.thrust_n * (d.engines ?? 1), exact); }
  showShip();
  changed();
}

let timer;
function changed(delay = 0) {
  fitBudget();
  clearTimeout(timer);
  timer = setTimeout(() => {
    const { q, problem } = readForm();
    if (problem) { request?.abort(); request = null; $("results").classList.add("stale"); return status(problem, true); }
    if (GOALS[q.goal]) search(q); else solve(q);
  }, delay);
}
function status(text, error) { $("status").textContent = text; $("status").classList.toggle("error", !!error); }

// ---- solving ----

async function search(q) {
  request?.abort();
  const mine = request = new AbortController(), signal = mine.signal, start = performance.now(), goal = GOALS[q.goal];
  history.replaceState(null, "", "#" + address(q));
  $("results").classList.add("stale");
  let tried = 0, failed = 0;
  const say = () => status(`Looking for the ${goal.lowest}. ${tried} trips solved, ${Math.round((performance.now() - start) / 1000)} s.`);
  const clock = setInterval(say, 250);
  say();
  try {
    const [lo, hi] = searchRange(q, q.goal), by = deadline(q), guesses = new Map();
    const ask = async q => {
      const ends = legs(q);
      if (ends.weak || ends.short && !q.found?.least) { await new Promise(done => setTimeout(done)); return []; }
      const r = await fetch("/api/trips", { method: "POST", body: requestBody(q), signal });
      if (!r.ok) throw new Error((await r.json()).error);
      const all = [];
      for await (const { trip, error } of lines(r.body)) {
        if (trip) all.push(whole(trip, ends));
        if (error) failed++;                     // one failed solve is not the end of the search
      }
      tried++;
      return all;
    };
    const cheap = q.goal === "accel" ? null : await cheapest(q, by, lo, hi, ask);
    let found = await findLowest({
      lo, hi, by, start: cheap?.x,
      solve: async x => {
        const all = await ask(withValue(q, q.goal, x));
        guesses.set(x, soonestArrival(all));
        // trips that guess where moons are need less than real ones, so a search for the least would end on those
        return soonestArrival(all.filter(t => !t.moon_guess));
      },
    });
    if (cheap && found.lowest === cheap.x) found.least = cheap.least;
    if (found.lowest === null && [...guesses.values()].some(day => day !== null && day <= by)) {
      found = await findLowest({ lo, hi, by, solve: async x => guesses.has(x) ? guesses.get(x) : soonestArrival(await ask(withValue(q, q.goal, x))) });
      found.guess = true;
    }
    clearInterval(clock);
    if (tried && failed === tried) throw new Error("no trip could be solved");
    if (found.lowest !== null) {
      setBox(q.goal, found.lowest, exact);
      showShip(true);
      return solve({ ...withValue(q, q.goal, found.lowest), found: { ...found, tried } });
    }
    const [rings, sky] = await Promise.all([orbitsFor(catalog, q.date, [q.origin, q.destination], signal, center(q)), skyFor(catalog, q.date, [1], signal, center(q))]);
    orbits = rings; eph = sky; eph.days = 1;
    query = { ...q, found }; trips = []; picked = false;
    $("results").classList.remove("stale");
    show(null);
    status("");
  } catch (e) {
    if (!signal.aborted) solveFailed(e);
  } finally {
    clearInterval(clock);
    if (request === mine) request = null;
  }
}

/**
 * The least propellant or delta-v for a trip that arrives by day `by`, from the search for the least delta-v, or null.
 * The search for the soonest arrival can miss slow trips that take less.  Gives the value and what to ask for to get its trip.
 */
async function cheapest(q, by, lo, hi, ask) {
  const ratio = q.goal === "ratio";
  let x = ratio ? Math.min(hi, Math.max(lo, 1)) : hi, best = null;
  for (let i = 0; i < 4; i++) {
    const least = { within_days: by, accel_g: ratio ? abilities(withValue(q, "ratio", x).ship).start : q.accel_g };
    let all;
    try { all = await ask({ ...withValue(q, q.goal, x), found: { least } }); } catch (e) {
      if (signalled(e)) throw e;
      return best;                               // too short a time for that search, or an engine too weak
    }
    const fits = all.filter(t => !t.moon_guess && safeArrival(t) !== null && safeArrival(t) <= by);
    if (!fits.length) return best;
    const dv = Math.min(...fits.map(t => t.dv_used_km_s)), need = Math.max(lo, roundUp(ratio ? Math.expm1(dv / abilities(q.ship).ve) : dv));
    if (need > hi) return best;
    // a ship with less propellant is stronger, which only helps
    if (!ratio || need <= x) {
      if (!(best?.x <= need)) best = { x: need, least };
      if (!ratio || (1 + x) / (1 + need) < 1.3) return best;
    }
    x = Math.min(hi, need * (need > x ? 1.05 : 1.01));
  }
  return best;
}
const signalled = e => e.name === "AbortError";

/** The request itself, without what only the page uses. */
function requestBody({ goal, arrive_by, found, neptune, typical, ...q }, ends = legs({ ...q, goal })) {
  const { vehicle, ...ask } = between(orbiting.ask(q, q.origin, q.destination), ends);
  const sooner = days => days >= catalog.limits.any_days ? days : Math.max(days - ends.days, Math.min(days, center(q) ? 0.1 : catalog.limits.within_days[0]));
  if (found?.least) {
    const { dv_km_s, ship, ...rest } = ask;
    return JSON.stringify({ ...rest, ...found.least, within_days: sooner(found.least.within_days) });
  }
  if (!isLeast(goal)) return JSON.stringify(ask);
  const { dv_km_s, may_wait, ...rest } = ask;
  return JSON.stringify({ ...rest, within_days: sooner(rest.within_days ?? catalog.limits.any_days), ...(goal === LEAST_NOW && { may_wait: false }) });
}
/** Solves the trip once more with what the typical case leaves of the budget, and shows when that arrives. */
async function typicalTime(q, signal) {
  if (q.goal || !trips.length) return;
  const ends = typicalEnds(legs(q)), tell = typical => { q.typical = typical; if (!signal.aborted && query === q) showTypical(); };
  const lacks = ends.up?.lacks ?? ends.down?.lacks;
  if (lacks) return tell({ problem: lacks });
  if (budget(q) - ends.dv <= budgets(q)[0]) return tell({ problem: "Too little delta-v is left for the trip." });
  tell({ working: true });
  try {
    const r = await fetch("/api/trips", { method: "POST", body: requestBody(q, ends), signal });
    if (!r.ok) throw new Error();
    let found = [];
    for await (const { trip, error } of lines(r.body)) {
      if (error) throw new Error(error);
      if (trip) found = standing([...found, whole(trip, ends)]);
    }
    found.sort((a, b) => endsOn(a) - endsOn(b));
    tell(found.length ? { trip: found[0] } : { problem: "The solver finds no trip with what is left." });
  } catch { tell(null); }
}

/** Whether q asks for the least delta-v, on any date or its own */
const least = q => isLeast(q.goal);

function solveFailed(e) {
  status(e instanceof TypeError ? "Can't reach the solver. Check that the server is still running, then change any input to try again."
    : `The solve failed: ${e.message}`, true);
}

async function solve(q) {
  request?.abort();
  const mine = request = new AbortController(), signal = mine.signal, start = performance.now();
  history.replaceState(null, "", "#" + address(q));
  const { date, dv_km_s, accel_g, may_wait } = q;
  const ends = orbitParams(q);
  $("to-least").href = "times.html#" + new URLSearchParams({ by: q.within_days ? "deadline" : "dv", date, accel_g, ...(q.goal === LEAST_NOW && { may_wait }), ...Object.fromEntries(Object.keys(RULES).filter(k => k in q).map(k => [k, q[k]])), ...ends });
  $("to-times").href = "times.html#" + new URLSearchParams({ date, dv_km_s, accel_g, may_wait, ...ends });
  $("to-race").href = "race.html#" + new URLSearchParams({ origin: q.origin, destination: q.destination, date, may_wait, ...ends });
  $("to-launch").href = "launch.html#" + new URLSearchParams({ origin: q.origin, destination: q.destination, date, ...(accel_g && { accel_g }), ...ends });
  $("to-reach").href = "reach.html#" + new URLSearchParams(q.vehicle ? { origin: q.origin, date: q.date, may_wait, ...q.ship, ...ends } : address(q));
  const site = [q.origin, q.destination].find(id => groundOf(catalog, id));
  $("to-build").href = "vehicles.html" + (q.vehicle ? "#" + new URLSearchParams(inAddress(q.vehicle)) : "");
  $("to-ground").href = site ? surfaceAddress(q, site === q.origin ? "launch" : "land", site) : "surface.html";
  $("to-launch").hidden = [q.origin, q.destination].some(id => isDistant(id) || id === "sun" || moon(id));     // that chart knows only what circles the Sun
  $("to-reach").hidden = !!moon(q.origin);
  $("results").classList.add("stale");
  let first = true, searching = q.ship && abilities(q.ship).start < 0.01 ? "Solving. Weak engines can take a few minutes…" : "Solving…";
  const clock = setInterval(() => {
    const s = Math.round((performance.now() - start) / 1000);
    status(s > 1 ? `${searching} ${s} s` : searching);
  }, 250);
  status(searching);
  const reset = async () => {                    // swap in the new query once it has something to show
    first = false;
    query = q; trips = []; shown = null; picked = false; eph = null;
    unfinished = true;
    stop();
  };
  try {
    const rings = await orbitsFor(catalog, q.date, [q.origin, q.destination], signal, center(q));
    const r = await fetch("/api/trips", { method: "POST", body: requestBody(q), signal });
    if (!r.ok) throw new Error((await r.json()).error);
    const ends = legs(q);
    for await (const msg of lines(r.body)) {
      if (msg.error) throw new Error(msg.error);
      if (msg.trip) msg.trip = whole(msg.trip, ends);
      if (msg.trip?.moon_guess && q.found && !q.found.guess) continue;
      const days = Math.max(1, msg.trip?.arrive_day ?? 1);
      // until the first answer, `trips` are those of the query before
      const sky = first || days > eph.days ? await skyFor(catalog, q.date, [...(first ? [] : trips.map(t => t.arrive_day)), days], signal, center(q)) : eph;
      if (first) await reset();
      orbits = rings; eph = sky; eph.days = Math.max(days, eph.days ?? 0);
      $("results").classList.remove("stale");
      if (msg.trip && q.found && !(safeArrival(msg.trip) !== null && safeArrival(msg.trip) <= deadline(q))) continue;
      if (msg.trip && q.found?.least && msg.trip.dv_used_km_s > 1.0001 * budget(q)) continue;
      if (msg.trip) {
        trips = standing([...trips, msg.trip]);
        picked &&= trips.includes(shown);
        trips.sort((a, b) => least(q) ? a.dv_used_km_s - b.dv_used_km_s : endsOn(a) - endsOn(b));
        searching = trips[0].moon_guess ? "Found a trip. Working out where the moons will be…" : `Found a trip. Looking for a ${least(q) ? "cheaper" : "faster"} one…`;
        if (picked) results(); else show(trips[0]);
      } else {
        if (!trips.length) show(null);
        clearInterval(clock);
        finish();
        typicalTime(q, signal);
        compare(q, signal).catch(() => {});      // only an extra
        status(q.found ? `Found after solving ${q.found.tried} trips.` : trips.length ? `Solved in ${num(msg.seconds, 2)} s.` : "");
      }
    }
  } catch (e) {
    if (!signal.aborted) { finish(); solveFailed(e); }
  } finally {
    clearInterval(clock);
    if (request === mine) request = null;
  }
}

/** The solver has nothing more to send for the trips shown. */
function finish() {
  unfinished = false;
  if (!shown) return;
  results();
  setDay(day);
}

// ---- results ----

/** Whether the solver also tries flybys for the least delta-v of q.  It doesn't for stars. */
const triesFlybys = q => least(q) && q.flybys !== false && !isDistant(q.origin) && !isDistant(q.destination);
/** What may still change about the trip shown, or nothing. */
function pending() {
  if (!unfinished || !shown) return "";
  return !triesFlybys(query) ? `Still looking for a ${least(query) ? "cheaper" : "faster"} trip…`
    : trips.some(t => t.via.length) ? "Still looking for a cheaper route…" : "No flybys yet. Still looking for a cheaper route with them…";
}

function show(trip) {
  shown = trip;
  day = trip ? trip.depart_day : 0;
  stop();
  const close = around(catalog, eph, orbits);
  map.showMoons(catalog, query.date);
  map.scene = { orbits, eph, trip, day, names, major, origin: query.origin, destination: query.destination, ...close };
  crew.load(trip && close ? fromSun(trip, eph.home) : trip, eph.home ?? eph, query.origin, query.destination);
  $("speed-title").textContent = `Speed relative to ${close?.center.name ?? "the Sun"}, km/s`;
  map.fit();
  $("timebox").hidden = !trip;
  $("pull-back").hidden = !trip || !isDistant(query.origin) && !isDistant(query.destination);
  showOnboard();
  $("time").max = trip ? trip.arrive_day : 1;
  results();
  chart();
  setDay(day);
}

function results() {
  for (const id of ["answer", "scale", "others", "log", "notes"]) $(id).replaceChildren();
  const t = shown, route = capital(`${names[query.origin]} to ${names[query.destination]}`);
  const goal = GOALS[query.goal], by = goal && date(query.arrive_by);
  if (!t && goal) {
    const { soonest } = query.found, [, hi] = searchRange(query, query.goal);
    add($("answer"), "p", "Can't arrive in time", "big");
    add($("answer"), "p", `${route} by ${by}. No ${goal.any} up to ${goal.show(hi)} gets there by then.`, "how");
    add($("answer"), "p", soonest ? `The soonest arrival found is ${when(soonest.day)}, with ${goal.show(soonest.x)}.` : "No trip was found at any value.");
    return;
  }
  if (!t) {
    add($("answer"), "p", "No trip found", "big");
    if (least(query)) return add($("answer"), "p", `${route}. Try another date or a stronger engine.`, "how");
    add($("answer"), "p", `${route} on ${num(budget(query))} km/s. Try ${query.ship ? "more propellant or a stronger engine" : "a larger budget"}`
      + (query.may_wait ? "." : ", or let the ship wait for a better date."), "how");
    const { up, down } = legs(query), parts = [up && !up.by && `taking off takes ${num(up.dv)} km/s`, down && !down.by && `landing takes ${num(down.dv)} km/s`].filter(Boolean);
    if (parts.length) note(`Of that, ${list(parts)}.`);
    if (query.ship && abilities(query.ship).start < 5e-5) note("Engines this weak often need to circle the Sun many times on the way. The planner can work out most such trips, but not all, so there may be one that it missed.", true);
    if (query.low_orbits) for (const [text, warn] of orbiting.notes(query, [query.origin, query.destination])) note(text, warn);
    const stars = [query.origin, query.destination].filter(id => isDistant(id) && id !== "lens-focus");
    for (const id of stars) if (id === query.origin || !passes(query)) note(`${names[id]} moves at ${num(Math.hypot(...eph.distant[id].vel) * AU_KM / 86400)} km/s past the Sun. A ship has to match that ${id === query.destination ? "to stay there" : "when it leaves"}, so most of a small budget goes on that alone.`);
    if (stars.length) return note("Trips of over 100,000 years are not looked for.");
    if (center(query)) return note(query.ship || query.accel_g < 0.05 ? "Engines that are weak next to the planet's pull wind their way between orbits, which takes more delta-v than a strong engine needs."
      : `Searches look ahead for about 15 turns of ${names[center(query)]}'s inmost moon. They cover direct trips, one extra burn and flybys of other moons.`);
    note("Searches look 15 years ahead, or longer for distant bodies. They cover direct trips, one extra burn and up to two flybys.");
    return;
  }
  const fine = short(t);
  add($("answer"), "p", goal ? goal.show(query.goal === "ratio" ? query.ship.propellant_ratio : query[NUMBERS[query.goal][0]])
    : least(query) ? `${num(t.dv_used_km_s)} km/s` : duration(endsOn(t) - startsOn(t)), "big");
  add($("answer"), "p", goal ? `${goal.lowest[0].toUpperCase() + goal.lowest.slice(1)} found that reaches ${names[query.destination]} by ${by}. ${how(t)}.`
    : `${least(query) ? `Lowest delta-v found for ${route}` : route}. ${how(t)}. Best case.`, "how");
  add($("answer"), "p", null, "typical").hidden = true;
  showTypical();
  if (pending()) add($("answer"), "p", pending(), "pending");
  else if (triesFlybys(query) && !trips.some(o => o.via.length)) add($("answer"), "p", "No cheaper route with flybys was found.", "how");
  const dl = add($("answer"), "dl"), row = (a, b) => { add(dl, "dt", a); add(dl, "dd", b); };
  if (goal || least(query)) row("Trip length", duration(endsOn(t) - startsOn(t)));
  row(t.up ? "Lift off" : "Leave", when(startsOn(t), fine));
  if (startsOn(t) >= 1) row("Wait first", duration(startsOn(t)));
  row(t.down ? "Touch down" : "Arrive", when(endsOn(t), fine));
  if (!least(query)) row("Delta-v used", `${num(t.dv_used_km_s)} of ${num(budget(query))} km/s`);
  if (t.up) row(t.up.by ? "Launcher's delta-v" : "For taking off", `${num(t.up.dv)} km/s`);
  if (t.down) row(t.down.by ? "Lander's delta-v" : "For landing", `${num(t.down.dv)} km/s`);
  if (query.vehicle) {
    const stack = own(query.vehicle);
    row("Propellant used", `${num(stack.used(0, 1e3 * t.dv_used_km_s))} of ${num(query.vehicle.stages.reduce((sum, s) => sum + s.propellant_t, 0))} t`);
  } else if (query.ship) {
    const { dry_t, propellant_ratio } = query.ship, full = dry_t * propellant_ratio;
    const used = dry_t * (1 + propellant_ratio) * -Math.expm1(-t.dv_used_km_s / abilities(query.ship).ve);
    row("Propellant used", `${num(used)} of ${num(full)} t`);
  }
  for (const line of arrivalSpeed(t, query.destination, names[query.destination])) row(...line);
  row("Top speed", `${num(t.peak_speed_km_s)} km/s`);
  if (t.peak_speed_km_s > 0.01 * C_KM_S) row("", `${num(100 * t.peak_speed_km_s / C_KM_S, 2)}% of light speed`);
  const saved = t.arrive_day - t.depart_day - t.ship_days;
  if (saved * 1440 > 1) row("Crew ages less by", duration(saved));

  howFar();

  if (trips.length > 1) {
    add($("others"), "h2", least(query) ? "Trips found, lowest delta-v first" : "Trips found, earliest arrival first");
    for (const o of trips) {
      const b = add($("others"), "button");
      b.type = "button";
      b.setAttribute("aria-pressed", o === t);
      add(b, "span", how(o)); add(b, "span", duration(endsOn(o) - startsOn(o)));
      add(b, "small", `Leaves ${when(startsOn(o))}, arrives ${when(endsOn(o))}`);
      b.onclick = () => { picked = true; show(o); };
    }
  }

  add($("log"), "h2", "Trip log");
  // the stages that run empty during each burn
  let spent = 0;
  const stack = query.vehicle && own(query.vehicle), drops = (dv, at) => {
    const gone = stack?.dropped(1e3 * spent, 1e3 * (spent + dv)) ?? [];
    spent += dv;
    if (gone.length) add(at, "small", `Drops ${list(gone.map(s => s.name || `stage ${stack.stages.indexOf(s) + 1}`))}`);
  };
  const ol = add($("log"), "ol"), ground = (way, leg, id, day) => {
    const a = add(add(ol, "li"), "a", way === "land" ? `Land on ${names[id]}${leg.by ? ` with ${leg.by}` : ""}` : `Take off from ${names[id]}${leg.by ? ` on ${leg.by}` : ""}`);
    a.href = surfaceAddress(query, way, id);
    add(a, "small", when(day, fine));
    add(a, "small", `${num(leg.dv)} km/s, ${duration(leg.days)} ${way === "land" ? "from" : "to"} orbit. See this flight`);
    if (leg.by && way === "land") {
      const { back } = leg;
      for (const text of [`${query.vehicle.name} stays in orbit`, leg.drops.length && `Drops ${list(leg.drops)}`, back ? `It can come back up: ${num(back.dv)} km/s, and it has ${num(back.have)} km/s left${back.leaves.length ? ` without ${list(back.leaves)}, which stays behind` : ""}` : leg.stuck, leg.strands])
        if (text) a.insertBefore(Object.assign(document.createElement("small"), { textContent: text }), a.lastChild);
    } else if (leg.by) a.insertBefore(Object.assign(document.createElement("small"), { textContent: leg.reserve ? `${leg.by} keeps ${num(leg.reserve)} t of propellant to land again` : `${query.vehicle.name} leaves it in orbit, with full tanks` }), a.lastChild);
    else drops(leg.dv, a);
  };
  if (t.up) ground("launch", t.up, query.origin, startsOn(t));
  for (const e of t.events) {
    const b = add(add(ol, "li"), "button"), body = names[e.body];
    b.type = "button";
    add(b, "span", { depart: `Leave ${body}`, arrive: `Reach ${body}`, flyby: `Pass ${body}`, burn: "Burn on the way" }[e.type]);
    if (e.type === "flyby") add(b, "small", `${when(e.day, fine)}, ${num(e.altitude_km)} km up`);
    else add(b, "small", when(e.day, fine));
    if (e.dv_km_s > 0.001) add(b, "small", `${num(e.dv_km_s)} km/s burn, ${duration(e.burn_days)}`);
    else if (e.type === "arrive" && passes(query)) add(b, "small", "Doesn't slow down");
    else add(b, "small", e.type === "arrive" && t.path.thrust.at(-1) ? "The burn ends here" : "No burn needed");
    drops(e.dv_km_s, b);
    const swings = moonPasses(e, names);
    if (swings) add(b, "small", swings);
    if (e.moon_dates?.length) add(b, "small", e.moon_dates.map((day, i) => `${i + 1}. ${names[e.moons[i]]}, ${when(day)}`).join("; "));
    b.onclick = () => { stop(); setDay(e.day); };
  }
  if (t.down) ground("land", t.down, query.destination, endsOn(t));

  const others = t.center ? "moons" : "planets";
  const burning = t.events.reduce((s, e) => s + e.burn_days, 0) / (t.arrive_day - t.depart_day);
  if (goal) note(query.found.atFloor ? "This is the lowest value the planner tries. Less might do."
    : "Slow trips are not always solved to the best answer, so a slightly lower value may exist.");
  if (t.inside_sun_limit && t.center) note(`This path passes too close to ${hub(t)}. The solver could not bend it further out.`, true);
  else if (t.inside_sun_limit) note(`This path passes ${num(t.sun_min_au, 2)} AU from the Sun, inside the ${catalog.sun_min_au} AU limit. The solver could not bend it further out.`, true);
  if (t.model === "estimate") note("The precise solve failed here. This is the fast model's estimate, and the path shown is approximate.", true);
  if (t.model === "impulsive" && burning > 0.02) note(`Burns take ${num(100 * burning, 2)}% of this trip, but this search treats them as instant. The real trip would be slower${goal ? ", and the search allows for that" : ""}.`, true);
  if (query.goal === LEAST) note((t.center ? `The search looks ahead for up to 300 turns of ${hub(t)}'s inmost moon.` : query.within_days ? `The ship has to arrive within ${num(query.within_days / 365.25)} years of the date.` : "The search looks 300 years ahead, or 100,000 for stars.")
    + ` The ship may wait${query.flybys === false ? `, but not fly by ${others}.` : ` and fly by ${others}.`}`);
  if (query.goal === LEAST_NOW) note(`The ship leaves on the date itself and goes less than once around ${hub(t)} between stops. Otherwise it could loiter until the ${others} line up.`
    + (query.flybys === false ? ` It may not fly by ${others}.` : ` It may fly by ${others} if the trip takes at most ${num(query.flyby_patience ?? 2)} times as long as a simple one`
      + `${query.flyby_burn_km_s >= 1000 ? "" : `, with burns of ${num(query.flyby_burn_km_s ?? 1)} km/s at most there`}.`)
    + (query.within_days ? ` It has to arrive within ${num(query.within_days / 365.25)} years.` : ""));
  if (t.limited_by === "acceleration" && !goal && !least(query)) note(query.ship ? "Thrust is the limit here, and the unused propellant is dead weight. Carrying less would make this trip faster."
    : "Acceleration is the limit here. A larger budget would not make this trip faster.");
  if (query.vehicle?.stages.length > 1) note("The solver only knows ships with one engine. Between orbits it flies one with the same delta-v, the same push at the start and the same burn time as these stages.");
  else if (query.ship) note("Thrust stays constant while the ship gets lighter, so it accelerates harder as it burns.");
  if (t.dv_used_km_s > C_KM_S) note("Delta-v is what the engine delivers as felt on board, so it can exceed the speed of light. The ship never does.");
  if (t.model === "impulsive") note("This is the best trip the search found. It may not be the best possible.");
  const ends = [query.origin, query.destination];
  if (passes(query) && t.events.at(-1).dv_km_s > 0.001) note("The engine is so weak that the soonest trip found still slows down at the end. One that keeps its speed may get there sooner.", true);
  if (query.destination === "sun" && passes(query)) note(`The trip ends once the ship is ${catalog.sun_orbit_au} AU from the Sun, which is as close as the planner goes. The arrival speed is relative to the Sun.`);
  else if (ends.includes("sun")) note(`A ship can't stop at the Sun, so the trip ${query.origin === "sun" ? "starts" : "ends"} on a circular orbit ${catalog.sun_orbit_au} AU out, wherever on it suits best.`);
  if (ends.includes("lens-focus")) note("From 550 AU out, the Sun's gravity bends light from a star behind it to a focus. A telescope there could map a planet of that star. This spot is opposite TRAPPIST-1 and its seven Earth-sized planets." + (query.destination !== "lens-focus" ? "" : passes(query) ? " The ship flies through it, and stays in line with that star only if it is heading straight away from it." : " The ship stops there, at rest next to the Sun."));
  if (ends.some(id => isDistant(id) && id !== "lens-focus")) {
    if (t.arrive_day > 36525) note("The star's own motion is counted, in a straight line.");
    note("Trips to and from stars are direct, without flybys. Speeds, distances and dates are as seen from the Sun.");
  }
  if (ends.some(id => isDistant(id) && id !== "lens-focus") && !map.tilted) note("The map looks straight down on the planets' orbits, so places far above or below look nearer than they are. Labels give the real distance.");
  const away = t.center ? [] : ends.map(moon).filter(Boolean);
  for (const m of away) {
    const first = m.id === query.origin, planet = names[m.planet], dated = t.events.at(first ? 0 : -1).moon_dates;
    note(`${first ? "Leaving" : "Reaching"} ${names[m.id]} includes ${first ? "the climb out of" : "slowing down in"} ${planet}'s gravity${first || !passes(query) ? "" : ", or here speeding up in it"}, from ${num(m.from_planet_km)} km out. ${!dated ? `Where the moon is on its orbit that day isn't counted, and the map shows it at ${planet}.`
      : `The trip ${first ? "starts" : "ends"} where the moon is on the day, and the time counts any wait for ${first ? "it to head the right way" : "a better place to meet it"}. If the path dips towards ${planet}, most of the burn happens there.`}`);
    if (first && dated && !query.may_wait && t.depart_day > 0.01) note(`Without waiting, the ship still stays with ${names[m.id]} for up to one turn around ${planet}, until it heads the right way.`);
  }
  for (const dated of [true, false]) {
    const swings = t.events.filter(e => e.moons?.length && !!e.moon_dates === dated).map(e => names[moon(e.body).planet]);
    if (swings.length) note(moonPassesNote(swings, dated) + (dated || unfinished ? "" : " The solver found no such trip that works with where the moons are on these dates."), !dated && !unfinished);
  }
  if (t.center) note(`Dates and distances are around ${hub(t)}, with the pull of ${hub(t)} only. The Sun's pull is left out, and a moon's counts only for flybys of it and orbits around it. Moons are within about a degree of where they really are.`);
  for (const [text, warn] of orbiting.notes(query, ends)) note(text, warn);
  const whose = [t.up && (t.up.by ? "the launcher's" : "the ship's own"), t.down && (t.down.by ? "the lander's" : "the ship's own")].filter((x, i, all) => x && all.indexOf(x) === i);
  if (goal !== GOALS.accel) note(`Everything else here is the best case. ${aboutTypical({ up: t.up, down: t.down && (t.down.air ? "air" : "ground"), trip: true })}`);
  if (t.up || t.down) note(`${[t.up && "Taking off", t.down && "landing"].filter(Boolean).join(" and ").replace(/^l/, "L")} ${t.up && t.down ? "are" : "is"} counted with ${list(whose)} ${whose.length > 1 || t.up?.by || t.down?.by ? "engines" : "engine"}, over the equator.`
    + (t.down && groundOf(catalog, query.destination).air ? ` From orbit, the air does much of the braking, so the ${t.down.by ? "lander" : "ship"} needs a heat shield. Slowing down into the orbit is still up to the ${t.down.by ? "ship's own " : ""}engine.` : "") + (query.ship && t.down && !t.down.by ? " It touches down with empty tanks." : ""));
}

/** The page that shows a flight at one end of q, with the same ship */
function surfaceAddress(q, way, id) {
  const ship = q.vehicle ? inAddress(q.vehicle) : q.ship ? { ...q.ship, ...($("drive").value && { drive: $("drive").value }) } : { accel_g: q.accel_g };
  return "surface.html#" + new URLSearchParams({ way, body: id, orbit_km: orbiting.altitude(q, id), ...ship });
}

/** What the trip on show, which is the best case, comes to in the typical case */
function showTypical() {
  const box = $("answer").querySelector(".typical"), t = shown, goal = query.goal, { typical } = query;
  if (!box || !t) return;
  box.replaceChildren();
  const say = (value, more) => { box.append("Typically about "); add(box, "b", value); if (more) add(box, "span", more); };
  if (goal === "accel") add(box, "span", "This is the best case. The typical one isn't worked out for acceleration.");
  else if (goal) {
    // the search stops at a value a little over what its trip uses
    const all = typicalDv({ ...t, dv_used_km_s: isLeast(goal) ? t.dv_used_km_s : budget(query) });
    if (goal === "ratio") say(`${num(Math.expm1(all / abilities(query.ship).ve))} : 1`);
    else say(`${num(all)} km/s`);
  } else if (t === trips[0] && typical?.working) add(box, "span", "Working out the typical case…");
  else if (t === trips[0] && typical?.problem) add(box, "span", `This works only in the best case. Typically: ${typical.problem}`);
  else if (t === trips[0] && typical?.trip) {
    // the solver can do a little better with less, by luck
    const late = typical.trip, [a, b] = endsOn(late) > endsOn(t) ? [startsOn(late), endsOn(late)] : [startsOn(t), endsOn(t)];
    say(duration(b - a), `Arrives ${when(b, b - a < 30 ? b - a < 0.1 ? "seconds" : true : false)}.`);
  }
  box.hidden = !box.childNodes.length;
}

/** Puts a distant place next to the planets: on a scale one can picture, and by the time this ship takes. */
function howFar() {
  const id = [query.destination, query.origin].find(isDistant);
  $("scale").replaceChildren();
  if (!id) return;
  const au = Math.hypot(...bodyAt(eph, id, 0)), size = cm => cm < 100 ? `${num(cm, 2)} cm` : cm < 1e5 ? `${num(cm / 100, 2)} m` : `${num(cm / 1e5, 2)} km`;
  add($("scale"), "h2", "How far is that?");
  add($("scale"), "p", `${names[id]} is ${distance(au)} from the Sun, ${num(au / 30.1, 2)} times as far as Neptune.`);
  const others = catalog.distant.filter(b => b.id !== id && (b.id === "lens-focus" || b.id === "alpha-centauri" && au > 1000));
  add($("scale"), "p", `Put Earth 1 cm from the Sun. Then ${list(["Neptune is 30 cm away", ...others.map(b => `${b.id === "lens-focus" ? "the gravity lens focus" : b.name} ${size(b.au)}`),
    `${id === "lens-focus" ? "the gravity lens focus" : names[id]} ${size(au)}`])}.`);
  if (query.neptune) add($("scale"), "p", `The same ship gets to Neptune in ${duration(query.neptune)}.`);
}

/** Solves the same ship's trip to Neptune, to set a distant trip against. */
async function compare(q, signal) {
  if (!shown || least(q) || ![q.origin, q.destination].some(isDistant)) return;
  const r = await fetch("/api/trips", { method: "POST", body: JSON.stringify(JSON.parse(requestBody({ ...q, origin: "earth", destination: "neptune" }))), signal });
  if (!r.ok) return;
  let best = null;
  for await (const { trip } of lines(r.body)) if (trip && !(trip.arrive_day >= best?.arrive_day)) best = trip;
  if (!best || signal.aborted || query !== q) return;
  q.neptune = best.arrive_day - best.depart_day;
  howFar();
}
function note(text, warn) { add($("notes"), "p", text, warn ? "warn" : ""); }

// ---- speed chart ----

const NS = "http://www.w3.org/2000/svg", PAD = { l: 58, r: 12, t: 12, b: 20 };
let sx = d => d;

function chart() {
  const svg = $("chart");
  svg.replaceChildren();
  if (!shown) return;
  const W = svg.clientWidth, H = svg.clientHeight, p = shown.path, end = shown.arrive_day;
  if (!W) return;
  const make = (tag, attrs, text) => {
    const e = document.createElementNS(NS, tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    if (text != null) e.textContent = text;
    svg.append(e);
    return e;
  };
  const ticks = scale(shown.peak_speed_km_s), top = ticks.at(-1);
  sx = d => PAD.l + (W - PAD.l - PAD.r) * d / end;
  const sy = v => H - PAD.b - (H - PAD.b - PAD.t) * v / top;
  for (const v of ticks) {
    make("line", { x1: PAD.l, x2: W - PAD.r, y1: sy(v), y2: sy(v), stroke: "var(--line)" });
    make("text", { x: PAD.l - 8, y: sy(v) + 4, "text-anchor": "end" }, num(v));
  }
  const [unit, per] = end < 0.1 ? ["minutes", 1 / 1440] : end < 2 ? ["hours", 1 / 24] : end < 1000 ? ["days", 1] : ["years", 365.25];
  const marks = scale(end / per);
  for (const v of marks) if (v * per <= end * 1.0001) {
    const last = marks.indexOf(v) === marks.length - 1 || marks[marks.indexOf(v) + 1] * per > end * 1.0001;
    make("text", { x: sx(v * per), y: H - 5, "text-anchor": v === 0 ? "start" : sx(v * per) > W - 60 ? "end" : "middle" },
      last ? `${num(v)} ${unit}` : num(v));
  }
  if (sx(shown.depart_day) - PAD.l > 60) {
    make("text", { x: (PAD.l + sx(shown.depart_day)) / 2, y: sy(top / 2) + 4, "text-anchor": "middle" }, "Waiting");
  }
  for (const on of [false, true]) {
    let d = "";
    p.thrust.forEach((f, i) => {
      if (f !== on) return;
      if (!i || p.thrust[i - 1] !== on) d += `M${sx(p.day[i]).toFixed(1)} ${sy(p.speed_km_s[i]).toFixed(1)}`;
      d += `L${sx(p.day[i + 1]).toFixed(1)} ${sy(p.speed_km_s[i + 1]).toFixed(1)}`;
    });
    make("path", { d, fill: "none", stroke: on ? "var(--burn)" : "var(--coast)", "stroke-width": on ? 3 : 2, "stroke-linejoin": "round" });
  }
  make("line", { id: "cursor", y1: PAD.t, y2: H - PAD.b, stroke: "var(--ink)" });
  moveCursor();
}
function scale(max) {
  const raw = max / 4, ten = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map(k => k * ten).find(k => k >= raw), out = [0];
  while (out.at(-1) < max * 0.9999) out.push(+(out.at(-1) + step).toPrecision(10));
  return out;
}
function moveCursor() {
  const c = document.getElementById("cursor");
  if (c) { c.setAttribute("x1", sx(day)); c.setAttribute("x2", sx(day)); }
}

// ---- time ----

function showOnboard() {
  $("onboard").hidden = !shown || $("board").getAttribute("aria-pressed") !== "true";
  crew.draw(day);
}

function setDay(d) {
  day = d;
  if (!map.scene) return;
  map.scene.day = d;
  map.draw();
  $("time").value = d;
  moveCursor();
  crew.draw(d);
  const box = $("readout");
  box.replaceChildren();
  if (!shown) return;
  const fine = short(shown), t = shown;
  add(box, "b", when(d, fine));
  if (pending()) add(box, "div", pending(), "pending");
  $("time").setAttribute("aria-valuetext", when(d, fine));
  const r = Math.hypot(...map.shipAt(d));
  if (d < t.depart_day) add(box, "span", `${t.up && d > startsOn(t) ? "Taking off from" : "Waiting at"} ${names[query.origin]}`);
  else {
    const p = t.path, [i, f] = locate(p.day, d);
    const v = p.speed_km_s[i] + f * (p.speed_km_s[i + 1] - p.speed_km_s[i]);
    const on = p.thrust[i] && t.model !== "impulsive";
    add(box, "span", `${num(v)} km/s, ${t.center ? `${kilometers(r)} from ${hub(t)}'s center` : `${distance(r)} from the Sun`}${on ? ", engine on" : ""}`);
  }
}

const PLAY_MS = 9000, WAIT_MS = 3000;
/** Playback in ms: first the wait, at the same speed as the trip but never over WAIT_MS, then the trip. */
function timing() {
  const { depart_day: leave, arrive_day: end } = shown, rate = (end - leave) / PLAY_MS, wait = Math.min(WAIT_MS, leave / rate);
  return {
    wait, ms: d => d < leave ? wait * d / leave : wait + (d - leave) / rate,
    day: ms => ms < wait ? leave * ms / wait : ms >= wait + PLAY_MS ? end : leave + (ms - wait) * rate,
  };
}
const playback = player({
  button: $("play"), near: "flybys and burns",
  length: () => shown ? timing().wait + PLAY_MS : 0,
  at: () => timing().ms(day), go: ms => setDay(timing().day(ms)), start: () => timing().wait,
  moments: () => momentsOf(shown).map(timing().ms),
});
const { stop } = playback;

// ---- start ----

function listen() {
  for (const id of ["origin", "destination", "date", "may-wait", "arrive-by"]) $(id).addEventListener("change", () => changed());
  for (const id of SLIDERS) {
    $(id + "-slide").addEventListener("input", () => {
      $(id).value = num(+(10 ** $(id + "-slide").value).toPrecision(3));
      showShip();
      changed(350);
    });
  }
  for (const id of [...Object.keys(NUMBERS), ...Object.keys(SHIP)]) {
    $(id).addEventListener("input", () => {
      if (SLIDERS.includes(id) && typed(id) > 0) $(id + "-slide").value = Math.log10(typed(id));
      if (id === "isp" || id === "thrust") $("drive").value = "";      // no longer the listed drive
      showShip();
      changed(600);
    });
  }
  $("vehicle").addEventListener("change", () => { showShip(); changed(); });
  // one saved or changed in another tab
  addEventListener("storage", () => { const now = $("vehicle").value; offer($("vehicle"), linked); if ([...$("vehicle").options].some(o => o.value === now)) $("vehicle").value = now; if (byVehicle()) { showShip(); changed(); } });
  $("mode").addEventListener("change", () => { showGoals(); showShip(); changed(); });
  $("goal").addEventListener("change", () => { rules = {}; showGoals(); changed(); });
  $("drive").addEventListener("change", pickDrive);
  $("count").addEventListener("input", () => {
    const n = typed("count"), bad = !(n >= 1 && Number.isInteger(n));
    $("count").setAttribute("aria-invalid", bad);
    if (!bad) setBox("thrust", chosenDrive().thrust_n * n, exact);
    showShip();
    if (!bad) changed(600);
  });
  $("controls").addEventListener("submit", e => { e.preventDefault(); changed(); });
  $("swap").onclick = () => {
    [$("origin").value, $("destination").value] = [$("destination").value, $("origin").value];
    changed();
  };
  $("zoom-in").onclick = () => map.zoom(1.6);
  $("zoom-out").onclick = () => map.zoom(1 / 1.6);
  $("fit").onclick = () => map.fit();
  $("pull-back").onclick = () => map.pullBack();
  $("tilt").onclick = () => {
    map.tilted = !map.tilted;
    $("tilt").setAttribute("aria-pressed", map.tilted);
    map.fit();
  };
  $("board").onclick = () => {
    $("board").setAttribute("aria-pressed", $("board").getAttribute("aria-pressed") !== "true");
    showOnboard();
  };
  $("time").addEventListener("input", () => { stop(); setDay(+$("time").value); });
  const scrub = e => {
    if (!shown) return;
    const w = $("chart").clientWidth - PAD.l - PAD.r;
    stop();
    setDay(shown.arrive_day * Math.min(1, Math.max(0, (e.offsetX - PAD.l) / w)));
  };
  $("chart").addEventListener("pointerdown", e => { $("chart").setPointerCapture(e.pointerId); scrub(e); });
  $("chart").addEventListener("pointermove", e => { if (e.buttons || (e.pointerType === "mouse" && !playback.playing)) scrub(e); });
  new ResizeObserver(chart).observe($("chart"));
}

/** The trip as an address, so that it can be bookmarked. */
function address(q) {
  const { ship, vehicle, found, neptune, typical, ...rest } = q;
  if (vehicle) return new URLSearchParams({ ...rest, ...inAddress(vehicle) });
  return new URLSearchParams({ ...rest, ...ship, ...(ship && $("drive").value && { drive: $("drive").value }) });
}

function fromAddress() {
  const now = new Date(), pad = n => String(n).padStart(2, "0");
  const q = {
    origin: "earth", destination: "mars", dv_km_s: 100, accel_g: 3, may_wait: true,
    date: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`,
  };
  const p = new URLSearchParams(location.hash.slice(1));
  for (const k of ["origin", "destination"]) if (names[p.get(k)]) q[k] = p.get(k);
  for (const k of ["dv_km_s", "accel_g"]) if (+p.get(k) > 0) q[k] = +p.get(k);
  if (/^\d{4}-\d\d-\d\d$/.test(p.get("date"))) q.date = p.get("date");
  if (p.has("may_wait")) q.may_wait = p.get("may_wait") !== "false";
  if (isLeast(p.get("goal"))) for (const k in RULES) if (p.has(k) && (k === "flybys" || +p.get(k) > 0)) rules[k] = RULES[k](p.get(k));
  const known = DRIVES.find(d => d.id === p.get("drive")), drive = known ?? DRIVES.find(d => d.id === "nerva");
  const ship = { isp_s: drive.isp_s, thrust_n: drive.thrust_n, dry_t: drive.dry_t, propellant_ratio: 2 };
  for (const k in ship) if (+p.get(k) > 0) ship[k] = +p.get(k);
  const count = Math.max(1, Math.round(ship.thrust_n / drive.thrust_n));
  const listed = drive.isp_s === ship.isp_s && Math.abs(drive.thrust_n * count / ship.thrust_n - 1) < 1e-4;
  return { q, ship, count, drive: listed ? drive.id : "", mode: linked && catalog.limits.ship ? "vehicle" : p.has("isp_s") && catalog.limits.ship ? "ship" : "numbers",
    goal: p.get("goal"), arriveBy: p.get("arrive_by") ?? new Date(Date.parse(q.date) + 365 * DAY_MS).toISOString().slice(0, 10) };
}

if (window.frameElement?.id === "route-page") document.body.classList.add("inset");
try {
  catalog = await getJSON("/api/catalog");
  names = namesOf(catalog);
  for (const id of ["origin", "destination"]) offerPlaces($(id), catalog, catalog.sun_orbit_au);
  major = new Set(catalog.bodies.filter(b => b.major).map(b => b.id));
  [$("date").min, $("date").max] = catalog.limits.date;
  for (const [g, label] of Object.entries(GROUPS)) {
    const box = add($("drive"), "optgroup");
    box.label = label;
    for (const d of DRIVES) if (d.group === g) box.append(new Option(d.name, d.id));
  }
  for (const [id, [key]] of Object.entries(NUMBERS)) fitSlider($(id + "-slide"), catalog.limits[key]);
  if (catalog.limits.ship) fitSlider($("ratio-slide"), catalog.limits.ship.propellant_ratio);
  else $("mode-row").hidden = true;            // a backend that only takes delta-v and acceleration
  orbiting = new Orbits($("orbit-options"), catalog, { few: true, surfaces: () => true, shown: () => [$("origin").value, $("destination").value], changed });
  listen();
  orbiting.fill(new URLSearchParams(location.hash.slice(1)));
  linked = vehicleIn(new URLSearchParams(location.hash.slice(1)));
  $("vehicle").value = offer($("vehicle"), linked) ?? $("vehicle").options[0].value;
  fillForm(fromAddress());
  changed();
} catch (e) {
  status("Can't reach the solver. Start the server, then reload this page.", true);
}
