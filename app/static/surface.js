// The page for flights between the ground and orbit.  ascent.js does the sums, here in the browser.
import { G0, USUAL, aboutHeld, firstPush, heldBack, land, launch } from "./ascent.js";
import { abilities, add, capital, duration, getJSON, moonsOf, namesOf, num, offerPlaces } from "./common.js";
import { DRIVES, GROUPS, aboutDrive } from "./drives.js";
import { player } from "./playback.js";
import { fitSlider } from "./sliders.js";
import { DAY_UNSURE, groundOf } from "./surface-data.js";
import { get, offer } from "./garage.js";
import { aboutTypical, typicalFlight } from "./typical.js";
import { fromAddress as vehicleIn, inAddress, lift, own, reserveFor, sortie, stackOf, touchDown } from "./vehicle.js";

const $ = id => document.getElementById(id);
const typed = id => parseFloat($(id).value.replace(/,/g, "")), exact = x => x.toLocaleString("en", { maximumSignificantDigits: 6 });
const speed = v => `${num(v / 1e3)} km/s`, small = v => Math.abs(v) < 995 ? `${num(v)} m/s` : speed(v);
const time = s => duration(s / 86400), length = m => m < 1e3 ? `${num(m)} m` : `${num(m / 1e3)} km`;

// box: [name in the address, label, lowest, highest, usual]
const BOXES = {
  latitude: ["latitude", "Latitude", 0, 90, USUAL.latitude],
  accel: ["accel_g", "Acceleration", 0.01, 1e5, 3],
  isp: ["isp_s", "Specific impulse", 100, 30570322], thrust: ["thrust_n", "Thrust", 0.001, 1e12],
  dry: ["dry_t", "Payload mass", 0.001, 1e9], ratio: ["propellant_ratio", "Propellant to payload", 0.01, 1000, 2],
  load: ["load_t_m2", "Mass over drag area", 1, 1e4, USUAL.load / 1e3], most: ["most_kpa", "Air pressure", 1, 1e4, USUAL.most / 1e3],
  shield: ["shield_kg_m2", "Mass over drag area", 1, 1e5, USUAL.shield],
};
const byVehicle = () => $("mode").value === "vehicle";
const chosenVehicle = () => $("vehicle").value === "link" ? linked : get($("vehicle").value);
/** What flies: a vehicle's launcher with the vehicle on top, its lander, or the vehicle itself.  { vehicle, cargo, as: "launcher", "lander" or nothing } */
const flyer = (v, way) => way === "launch" && v.launcher ? { vehicle: v.launcher, cargo: own(v).mass, as: "launcher" }
  : way === "land" && v.lander ? { vehicle: v.lander, cargo: v.lander.payload_t, as: "lander" } : { vehicle: v, cargo: v.payload_t };
const SHIP = ["isp", "thrust", "dry", "ratio"];
let linked = null;                    // the vehicle in the address the page was opened with
let catalog, names, grounds, query, flight = null, near = true, now = 0, turn = 0;

// ---- inputs ----

function readForm() {
  const ground = grounds.get($("body").value), up = $("way").value === "launch", byShip = $("mode").value === "ship";
  const used = ["latitude", ...(byVehicle() ? [] : byShip ? SHIP : ["accel"]), ...(ground.air ? up ? ["load", "most"] : ["shield"] : [])];
  const q = { way: $("way").value, body: ground.id }, [lo, hi] = ground.orbit.range;
  let problem;
  const take = (id, name, label, lo, hi, v) => {
    const bad = !(v >= lo && v <= hi);
    $(id).setAttribute("aria-invalid", bad);
    if (bad) problem ??= `${label} must be from ${exact(lo)} to ${exact(hi)}.`;
    q[name] = v;
  };
  $("altitude").placeholder = exact(ground.orbit.usual);
  take("altitude", "orbit_km", "The height of the orbit", lo, hi, $("altitude").value.trim() ? typed("altitude") : ground.orbit.usual);
  for (const id of used) { const [name, label, lo, hi] = BOXES[id]; take(id, name, label, lo, hi, typed(id)); }
  if (byVehicle()) q.vehicle = chosenVehicle();
  return { q, problem };
}

/** What ascent.js needs to know for a flight of the ship in q at a body, and at another height than q's if it is not q's body */
function flightFor(q, ground, way) {
  const altitude = (ground.id === q.body ? q.orbit_km : ground.orbit.usual) * 1e3, latitude = ground.id === q.body ? q.latitude : 0;
  const ship = { altitude, latitude, most: (q.most_kpa ?? USUAL.most / 1e3) * 1e3, load: (q.load_t_m2 ?? USUAL.load / 1e3) * 1e3, shield: q.shield_kg_m2 ?? USUAL.shield };
  if (q.vehicle) {
    const { vehicle, cargo, as } = flyer(q.vehicle, way), stack = stackFor(q, ground, way, vehicle, cargo, ship);
    if (as === "lander") return { ...ship, accel: stack.accel, full: stack };
    return way === "land" ? { ...ship, accel: stack.end, back: stack.back } : { ...ship, accel: stack.accel, power: stack.power, jets: stack.jets(ground), heat: stack.heat, tries: 1 };
  }
  if (!q.isp_s) return { ...ship, accel: q.accel_g * G0 };
  const can = abilities(q);
  // it lands with its tanks empty, which takes the least
  return { ...ship, accel: (way === "land" ? can.end : can.start) * G0, exhaust: can.ve * 1e3 };
}
/** The stages of a flight.  One that is to land again keeps propellant for it, which weighs on the way up, and in the typical case more of it. */
function stackFor(q, ground, way, vehicle, cargo, { altitude, latitude }, typical) {
  const kept = way === "launch" && vehicle.returns && reserveFor(vehicle, ground, altitude, latitude);
  return kept ? stackOf(vehicle, cargo, typical ? Math.min(kept.typical.reserve, 0.999 * vehicle.stages.at(-1).propellant_t) : kept.reserve) : stackOf(vehicle, cargo);
}
function fly(q, ground, way) {
  const { full, ...ship } = flightFor(q, ground, way);
  return full ? touchDown(full, ground, ship) : (way === "land" ? land : launch)(ground, ship);
}

function showForm() {
  const ground = grounds.get($("body").value), up = $("way").value === "launch", byShip = $("mode").value === "ship";
  $("by-numbers").hidden = byShip || byVehicle(); $("by-ship").hidden = !byShip; $("by-vehicle").hidden = !byVehicle();
  if (byVehicle()) {
    const v = chosenVehicle(), { vehicle, as } = flyer(v, $("way").value), sum = $("vehicle-sum");
    sum.textContent = as === "launcher" ? `${vehicle.name} takes off with ${v.name} as its payload, ${num(own(v).mass)} t.` : as ? `${vehicle.name} goes down, ${num(own(vehicle).mass)} t with full tanks. ${v.name} stays in orbit.` : `${v.stages.length > 1 ? `${v.stages.length} stages` : "One stage"}, ${num(own(v).mass)} t with full tanks.`;
    $("edit-vehicle").href = "vehicles.html#" + new URLSearchParams({ ...inAddress(v), body: ground.id });
  }
  $("in-air").hidden = !ground.air; $("going-up").hidden = !up; $("going-down").hidden = up;
  const d = DRIVES.find(d => d.id === $("drive").value), note = $("drive-note");
  note.hidden = !d;
  note.replaceChildren();
  if (d) {
    add(note, "b", `${GROUPS[d.group]}.`);
    note.append(aboutDrive(d, d.engines));
    Object.assign(add(note, "a", "Source"), { href: d.source, target: "_blank", rel: "noopener" });
  }
  if (typed("accel") > 0) $("accel-slide").value = Math.log10(typed("accel"));
}

function status(text, error) { $("status").textContent = text; $("status").classList.toggle("error", !!error); }

let timer;
function changed(delay = 0) {
  clearTimeout(timer);
  turn++;                                        // gives up on sums for the old inputs
  showForm();
  timer = setTimeout(() => {
    const { q, problem } = readForm();
    $("results").classList.add("stale");
    if (problem) return status(problem, true);
    status("Working out the flight…");
    timer = setTimeout(() => work(q), 20);       // so that this shows first
  }, delay);
}

const pause = () => new Promise(done => setTimeout(done));

async function work(q) {
  const mine = ++turn, ground = grounds.get(q.body);
  const { vehicle, ...rest } = q, params = { ...rest, ...inAddress(vehicle), ...(q.isp_s && $("drive").value && { drive: $("drive").value }) };
  history.replaceState(null, "", "#" + new URLSearchParams(params));
  link(q);
  query = q;
  flight = fly(q, ground, q.way);
  status("");
  $("results").classList.remove("stale");
  results();
  playback.stop();
  now = span()[0];
  draw();
  if (q.isp_s && q.way === "launch") {
    const least = await leastPropellant(q, ground, mine);
    if (mine !== turn) return;
    const typical = least && await leastPropellant(q, ground, mine, f => typicalFlight("launch", ground, f));
    if (mine !== turn) return;
    if (least) { const dl = $("answer").querySelector("dl"); if (dl) { add(dl, "dt", "Least that reaches orbit"); add(dl, "dd", `${num(least)} : 1`); if (typical) { add(dl, "dt", "Typically"); add(dl, "dd", `${num(typical)} : 1`); } } }
  }
  await everywhere(q, mine);
}

/** The planner, for a trip that starts or ends with this flight */
function link(q) {
  const up = q.way === "launch", far = q.body === "earth" ? "mars" : "earth", { isp_s, thrust_n, dry_t, propellant_ratio, accel_g } = q;
  const ship = q.vehicle ? inAddress(q.vehicle) : isp_s ? { isp_s, thrust_n, dry_t, propellant_ratio, ...($("drive").value && { drive: $("drive").value }) } : { accel_g };
  $("to-planner").href = "./#" + new URLSearchParams({ origin: up ? q.body : far, destination: up ? far : q.body, ...ship,
    low_orbits: true, orbit_each: new URLSearchParams({ [q.body]: q.orbit_km }), [up ? "from_surface" : "to_surface"]: true });
}

/** The least propellant for each ton of payload that gets this engine into orbit, or nothing.  A lighter ship climbs better.  takes: the delta-v to count for a flight, m/s */
async function leastPropellant(q, ground, mine, takes = f => f.dv) {
  const { ve } = abilities(q);
  let ratio = Math.expm1(ground.orbit ? 1.1 * Math.sqrt(ground.mu / ground.radius) / 1e3 / ve : 1);
  for (let i = 0; i < 12; i++) {
    await pause();
    if (mine !== turn) return null;
    const out = launch(ground, flightFor({ ...q, propellant_ratio: ratio }, ground, "launch"));
    if (!out) return null;
    const next = Math.expm1(takes(out) / 1e3 / ve);
    if (Math.abs(next / ratio - 1) < 0.003) return next;
    ratio = next;
  }
  return null;
}

// ---- results ----

const note = (text, warn) => add($("notes"), "p", text, warn ? "warn" : "");

function results() {
  for (const id of ["answer", "parts", "notes", "everywhere"]) $(id).replaceChildren();
  const q = query, ground = grounds.get(q.body), name = names[q.body], up = q.way === "launch", f = flight, flying = q.vehicle && flyer(q.vehicle, q.way), lander = flying?.as === "lander";
  const setup = flying && flightFor(q, ground, q.way), stack = flying && stackFor(q, ground, q.way, flying.vehicle, flying.cargo, setup);
  // what the ship has, in the same terms for an engine and for stages
  const has = stack ? 1e3 * stack.dv : 0, from = up || lander ? 0 : has - f?.dv, to = up || lander ? f?.dv : has;     // the delta-v that the stages use, from and to
  const can = q.isp_s ? abilities(q) : stack ? { dv: stack.dv, start: stack.accel / G0, end: stack.end / G0 } : null;
  const pull = ground.mu / ground.radius ** 2, { accel } = setup || flightFor(q, ground, q.way), where = `${num(q.orbit_km)} km up`;
  if (!f) {
    add($("answer"), "p", up ? "Can't take off" : "Can't land", "big");
    const push = setup && up ? firstPush(ground, accel, setup.jets) : accel, weak = push <= 1.02 * pull;
    add($("answer"), "p", weak ? `${capital(name)} pulls with ${num(pull / G0)} g, and this ship ${up || lander ? "starts" : "touches down"} at ${num(push / G0, 2)} g.${can && up && can.end * G0 > pull ? " With less propellant it would be light enough to lift off." : ` It needs a stronger engine, or a separate ${up ? "launcher" : lander ? "kind of lander" : "lander"}.`}`
      : stack && up ? lift({ ...flying.vehicle, returns: false }, flying.cargo, ground, setup.altitude, capital(name), { latitude: setup.latitude, most: setup.most, load: setup.load }).problem
      : `This engine is stronger than ${name}'s pull only at the end, when the tanks are nearly empty. It needs more thrust.`, "how");
    return;
  }
  add($("answer"), "p", speed(f.dv), "big");
  add($("answer"), "p", up ? `Delta-v from ${name}'s surface to a circular orbit ${where}, in the best case.` : `Delta-v from a circular orbit ${where} to ${name}'s surface, in the best case.`, "how");
  const typical = typicalFlight(q.way, ground, f), real = add($("answer"), "p", "Typically about ", "typical");
  add(real, "b", speed(typical));
  const dl = add($("answer"), "dl"), row = (a, b, at = dl) => { add(at, "dt", a); add(at, "dd", b); };
  const falls = !up && f.air;
  row(up ? "Time to orbit" : "Time to land", time(f.time));
  if (!falls) {
    row("First burn", time(up ? f.burn : f.time - f.path.findLast(p => !p.on && p.dv < 0.9 * f.dv).t));
    row("Top acceleration", `${num(f.peak / G0, 2)} g`);
    if (f.gone != null) row("Rocket starts", !f.alone ? "only above the air" : f.alone.t > 1 ? `${length(f.alone.height)} up, at ${small(f.alone.speed)}` : "on the ground");
    if (f.press > 1) row("Most air pressure", `${num(f.press / 1e3)} kPa`);
  } else {
    row("Strongest braking by air", `${num(f.felt / G0, 2)} g`);
    row("Engine starts", `${length(f.from)} up`);
    row("Speed there", small(f.fast));
  }
  if (!up && !falls) dl.children[2].textContent = "Last burn";
  if (can) {
    const full = q.dry_t * (1 + q.propellant_ratio), used = stack ? stack.used(from, to) : up ? full * -Math.expm1(-f.dv / 1e3 / can.ve) : q.dry_t * Math.expm1(f.dv / 1e3 / can.ve);
    row(lander ? "The lander has" : "The ship has", `${num(can.dv)} km/s`);
    row(f.dv / 1e3 <= can.dv ? up ? "Left in orbit" : lander ? "Left on the ground" : "Left over" : "Short by", `${num(Math.abs(can.dv - f.dv / 1e3))} km/s`);
    const hasThen = stack ? stackFor(q, ground, q.way, flying.vehicle, flying.cargo, setup, true).dv : can.dv;
    row(typical / 1e3 <= hasThen ? up ? "Typically left" : lander ? "Typically left" : "Typically left over" : "Typically short by", `${num(Math.abs(hasThen - typical / 1e3))} km/s`);
    if (f.dv / 1e3 <= can.dv && typical / 1e3 > hasThen) note(`This ship ${up ? "reaches orbit" : "lands"} only in the best case. Typically it runs out of propellant.`, true);
    if (f.dv / 1e3 <= can.dv || !up) row("Propellant needed", `${num(used)} of ${num(stack ? flying.vehicle.stages.reduce((t, s) => t + s.propellant_t, 0) : q.dry_t * q.propellant_ratio)} t`);
    const kept = stack && up && flying.vehicle.returns && reserveFor(flying.vehicle, ground, setup.altitude, setup.latitude);
    if (kept) row("Kept to land again", `${num(kept.reserve)} t`);
    if (stack) for (const s of stack.dropped(from, to)) {
      const at = f.path.find(p => p.dv >= s.from + s.dv - from);
      if (at) row(`Drops ${s.name || `stage ${stack.stages.indexOf(s) + 1}`}`, `${length(at.height)} up`);
    }
  }
  const trip = lander && f.dv <= has && sortie(flying.vehicle, ground, setup.altitude, name, setup.latitude);
  if (trip?.up) {
    row("Getting back up takes", `${num(trip.up.dv)} km/s`);
    if (trip.up.leaves.length) row(`It has, without ${trip.up.leaves[0]}`, `${num(trip.up.have)} km/s`);
  }
  add($("parts"), "h2", "Where it goes");
  const parts = add($("parts"), "dl"), part = (a, v) => row(a, v < 0 ? `−${small(-v)}` : small(v), parts);
  if (falls) {
    part("Dropping out of orbit", f.drop);
    part("Stopping at the ground", f.last);
  } else {
    part("Speed of the orbit", f.orbit);
    part(up ? "Given by the ground's turning" : "Kept by the turning ground", -f.turn);
    if (f.drag > 0.5) part("Air drag", f.drag);
    const flown = f.gone ?? f.dv;
    part("Gravity and steering", flown - f.orbit + f.turn - f.drag);
    if (flown > f.dv + 1) part("Saved by breathing air", f.dv - flown);
  }

  if (can && up && f.dv / 1e3 > can.dv) note("This ship runs out of propellant before it reaches orbit. Give it more propellant, a better engine or less payload.", true);
  if (can && !up && f.dv / 1e3 > can.dv) note(`This ${lander ? "lander" : "ship"} doesn't carry enough propellant to land.`, true);
  if (!up && ground.air && !f.air) note("The engine is too weak to stop a falling ship in time, so it brakes all the way down from orbit. The help it gets from the air isn't counted.", true);
  if (stack && up && flying.cargo > flying.vehicle.payload_t * 1.000001) note(`${flying.vehicle.name} can carry ${num(flying.vehicle.payload_t)} t at most, and this payload weighs ${num(flying.cargo)} t.`, true);
  if (stack && up && flying.vehicle.returns && !reserveFor(flying.vehicle, ground, setup.altitude, setup.latitude)) note(`${flying.vehicle.name} can't land here again: its last stage is too weak to stop, or holds too little propellant. So nothing is kept for that.`, true);
  if (stack && flying.vehicle.stages.some(s => s.jet)) note(!up ? "Its air-breathing engines aren't used for landing." : setup.jets ? "Air-breathing engines run as long as the air gives them enough to work with, and stay on board after that. Delta-v is that of the rocket with the propellant used, so what air gives for free isn't in it." : `Its air-breathing engines don't work on ${name}, where ${ground.air ? "the air has no oxygen" : "there is no air"}.`);
  const limit = add($("notes"), "p");
  limit.hidden = true;
  // this takes a while, so the rest shows first
  if (stack && up && setup.jets) setTimeout(() => {
    if (!limit.isConnected) return;
    const held = aboutHeld(heldBack(ground, setup, f));
    if (held) { limit.textContent = `${held} You can change that in the builder.`; limit.hidden = false; }
  }, 50);
  if (stack) note("Specific impulse and thrust are the engines' figures for vacuum. Each stage is dropped once it is empty, and the last one stays with the payload.");
  else if (can) note("One ship does it all, without dropping stages. Specific impulse and thrust are the engine's figures for vacuum. Thrust stays constant while the ship gets lighter, so it accelerates harder as it burns, unless the air holds it back.");
  for (const text of [trip?.stuck, trip?.strands]) if (text) note(text, true);
  if (lander && own(flying.vehicle).mass > q.vehicle.payload_t * 1.000001) note(`${flying.vehicle.name} weighs ${num(own(flying.vehicle).mass)} t with full tanks, more than the ${num(q.vehicle.payload_t)} t that ${q.vehicle.name} can carry.`, true);
  if (lander) note(`${flying.vehicle.name} sets off with full tanks while ${q.vehicle.name} stays in orbit. It lands with the propellant for the way back still on board.`);
  else if (can && !up) note("The ship lands with its tanks empty. Landing with propellant left takes more.");
  if (up && f.press > 1) note(f.gone != null ? "The ship uses no lift. It goes faster in thin air than a plain rocket would, so its skin has to stand some heat." : "The ship uses no lift, and stays slow enough in thin air to need no heat shield.");
  if (q.body === "venus" && up) note("Venus's air is 53 times as dense as Earth's at the ground. Climbing through it slowly takes as much delta-v as the orbit itself. Most engines would hardly work in air that thick.");
  if (falls) note("The heat shield does most of the braking for free. This is a plain fall, with no lift and no parachutes, and then one burn at full thrust that ends at the ground.");
  if (q.body === "mars" && ground.air) note("Mars's air changes with the season and the weather. These figures are for a typical day.");
  note(`${up ? "It takes off" : "It comes down"} in the direction ${name} turns, and ${q.latitude ? `the orbit is tilted by ${num(q.latitude)}° to the equator` : "the orbit is over the equator"}. ${ground.hours > 1000 || DAY_UNSURE.has(q.body) ? "" : `The ground moves at ${small(f.turn)} here.`}${DAY_UNSURE.has(q.body) ? "How long a turn takes is uncertain here, so the ground's speed is a guess." : ""}`);
  note(`${falls ? "" : "The best case is the best of many ways to steer. "}${aboutTypical({ up, down: !up && (falls ? "air" : "ground") })} The path and the other figures show the best case.`);
}

/** The same ship at every body, each at its usual orbit */
async function everywhere(q, mine) {
  const box = $("everywhere");
  add(box, "h2", "This ship everywhere, km/s");
  add(box, "p", "From the equator, to and from low orbits: the best case, with the typical one in gray. Pick a number to see that flight.");
  const table = add(box, "table"), head = add(add(table, "thead"), "tr"), rows = add(table, "tbody");
  for (const text of ["", "Take off", "Land"]) add(head, "th", text).scope = "col";
  const cells = [];
  for (const ground of grounds.values()) {
    const tr = add(rows, "tr");
    add(tr, "td", capital(names[ground.id]));
    for (const way of ["launch", "land"]) cells.push([ground, way, add(tr, "td", "…")]);
  }
  for (const [ground, way, cell] of cells) {
    await pause();
    if (mine !== turn) return;
    const here = ground.id === q.body && way === q.way, out = fly({ ...q, body: null }, ground, way);
    cell.replaceChildren();
    const b = add(cell, "button", out ? num(out.dv / 1e3) : "too weak");
    const typical = out && num(typicalFlight(way, ground, out) / 1e3);
    b.type = "button";
    b.setAttribute("aria-pressed", here);
    b.setAttribute("aria-label", `${way === "land" ? "Land on" : "Take off from"} ${names[ground.id]}: ${b.textContent}${typical ? `, typically ${typical}` : ""}`);
    if (typical) add(b, "small", typical);
    b.onclick = () => { $("body").value = ground.id; $("way").value = way; $("altitude").value = ""; $("latitude").value = "0"; changed(); };
  }
}

// ---- time ----

/** The part of the flight on show, s */
function span() {
  if (!flight) return [0, 1];
  const { path } = flight, end = path.at(-1).t;
  if (!near) return [0, end];
  if (query.way === "launch") return [0, Math.min(end, 1.1 * flight.burn)];
  const top = flight.air ? grounds.get(query.body).air.at(-1)[0] * 1e3 : 0;
  const from = flight.air ? path.find((p, i) => i && p.height <= top)?.t ?? 0 : path.findLast(p => !p.on && p.dv < 0.9 * flight.dv).t;
  return [Math.max(0, from - 0.05 * (end - from)), end];
}

function stateAt(t) {
  const { path } = flight;
  let lo = 0, hi = path.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (path[m].t <= t) lo = m; else hi = m; }
  const a = path[lo], b = path[hi], f = b.t > a.t ? Math.min(1, Math.max(0, (t - a.t) / (b.t - a.t))) : 0, mix = k => a[k] + f * (b[k] - a[k]);
  return { height: mix("height"), ground: mix("ground"), air: mix("air"), dv: mix("dv"), on: a.on };
}

function setTime(t) {
  now = t;
  $("time").value = t;
  picture();
  for (const id of ["height-chart", "speed-chart"]) { const c = $(id).querySelector(".cursor"), x = $(id).scaleTime?.(t); c?.setAttribute("x1", x); c?.setAttribute("x2", x); }
  const box = $("readout");
  box.replaceChildren();
  if (!flight) return;
  const s = stateAt(t), end = flight.path.at(-1).t;
  add(box, "b", query.way === "launch" ? `${time(t)} after liftoff` : t >= end ? "Touchdown" : `${time(end - t)} to touchdown`);
  add(box, "span", `${length(Math.max(0, s.height))} up, ${small(s.air)} over the ground${s.on ? ", engine on" : ""}`);
}

const PLAY_MS = 8000;
const playback = player({
  button: $("play"), near: "engine starts and stops", length: () => flight ? PLAY_MS : 0,
  at: () => { const [a, b] = span(); return PLAY_MS * (now - a) / (b - a); },
  go: ms => { const [a, b] = span(); setTime(a + (b - a) * ms / PLAY_MS); },
  moments: () => { const [a, b] = span(); return flight.path.filter((p, i, all) => i && p.on !== all[i - 1].on && p.t >= a && p.t <= b).map(p => PLAY_MS * (p.t - a) / (b - a)); },
});

function draw() {
  const [a, b] = span();
  $("timebox").hidden = !flight;
  for (const id of ["near", "whole"]) $(id).setAttribute("aria-pressed", near === (id === "near"));
  $("time").min = a; $("time").max = b;
  if (now < a || now > b) now = a;
  chart($("height-chart"), p => p.height / 1e3, a, b);
  chart($("speed-chart"), p => p.air / 1e3, a, b);
  setTime(now);
}

// ---- picture ----

const color = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/** The path from the side, to scale, on a body that stands still */
function picture() {
  const canvas = $("map"), W = canvas.clientWidth, H = canvas.clientHeight, ratio = window.devicePixelRatio || 1, c = canvas.getContext("2d");
  canvas.width = W * ratio; canvas.height = H * ratio;
  c.scale(ratio, ratio);
  if (!flight || !W) return;
  const ground = grounds.get(query.body), R = ground.radius, [from, to] = span(), { path } = flight;
  // the site is at the top, and the ship flies to the right
  const site = query.way === "launch" ? 0 : path.at(-1).ground;
  const place = (height, angle) => [(R + height) * Math.sin(angle - site), (R + height) * Math.cos(angle - site) - R];
  const shown = path.filter(p => p.t >= from && p.t <= to).map(p => place(p.height, p.ground)).concat([[0, 0]]);
  let [x0, x1] = [Math.min(...shown.map(p => p[0])), Math.max(...shown.map(p => p[0]))], [y0, y1] = [Math.min(...shown.map(p => p[1])), Math.max(...shown.map(p => p[1]))];
  if (!near) { const out = R + query.orbit_km * 1e3; x0 = -out; x1 = out; y0 = -R - out; y1 = out - R; }
  const top = 62, side = 40, low = 64, k = Math.min((W - 2 * side) / Math.max(x1 - x0, 1), (H - top - low) / Math.max(y1 - y0, 1));
  const mx = (x0 + x1) / 2, my = (y0 + y1) / 2, X = x => W / 2 + (x - mx) * k, Y = y => (H + top - low) / 2 - (y - my) * k;
  // circles around the centre, as far as they can be in view
  const reach = Math.min(Math.PI, 1.3 * Math.hypot(W, H) / k / R + Math.abs(mx) / R), ring = height => {
    c.beginPath();
    for (let i = -180; i <= 180; i++) { const a = reach * i / 180; c.lineTo(X((R + height) * Math.sin(a)), Y((R + height) * Math.cos(a) - R)); }
  };
  const fill = height => { ring(height); if (reach < Math.PI) { c.lineTo(W + 1e4, H + 1e4); c.lineTo(-1e4, H + 1e4); } c.closePath(); c.fill(); };
  if (ground.air) {
    // each layer lets through less of the light, by how dense it is next to Earth's
    c.fillStyle = color("--coast");
    const last = ground.air.at(-1)[0] * 1e3;
    for (let i = 24; i > 0; i--) { c.globalAlpha = 0.022; fill(last * 0.75 * i / 24); }
    c.globalAlpha = 1;
  }
  c.fillStyle = color("--press"); fill(0);
  c.strokeStyle = color("--soft"); c.lineWidth = 1.5; ring(0); c.stroke();
  c.strokeStyle = color("--orbit"); c.lineWidth = 1; c.setLineDash([5, 5]); ring(query.orbit_km * 1e3); c.stroke(); c.setLineDash([]);
  c.lineJoin = c.lineCap = "round";
  path.slice(1).forEach((p, i) => {
    const q = path[i], a = place(q.height, q.ground), b = place(p.height, p.ground);
    if (q.on) return;
    c.beginPath(); c.moveTo(X(a[0]), Y(a[1])); c.lineTo(X(b[0]), Y(b[1])); c.strokeStyle = color2.coast; c.lineWidth = 2; c.stroke();
  });
  path.slice(1).forEach((p, i) => {
    const q = path[i], a = place(q.height, q.ground), b = place(p.height, p.ground);
    if (!q.on) return;
    c.beginPath(); c.moveTo(X(a[0]), Y(a[1])); c.lineTo(X(b[0]), Y(b[1])); c.strokeStyle = color2.burn; c.lineWidth = 3.5; c.stroke();
  });
  const s = stateAt(now), [x, y] = place(s.height, s.ground);
  c.beginPath(); c.arc(X(x), Y(y), 5.5, 0, 2 * Math.PI); c.fillStyle = color("--ink"); c.fill(); c.strokeStyle = color("--bg"); c.lineWidth = 2; c.stroke();
  // a ruler
  const raw = 110 / k, ten = 10 ** Math.floor(Math.log10(raw)), size = [5, 2, 1].map(n => n * ten).find(n => n <= raw);
  c.strokeStyle = c.fillStyle = color("--ink"); c.lineWidth = 1.5;
  c.beginPath(); c.moveTo(14, H - 22); c.lineTo(14, H - 17); c.lineTo(14 + size * k, H - 17); c.lineTo(14 + size * k, H - 22); c.stroke();
  c.font = `12px ${getComputedStyle(document.body).fontFamily}`; c.fillText(length(size), 14, H - 28);
}
const color2 = { get coast() { return color("--coast"); }, get burn() { return color("--burn"); } };

// ---- charts ----

const PAD = { l: 46, r: 8, t: 8, b: 20 };
function ticks(max, n = 4) {
  const raw = max / n, ten = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 2.5, 5, 10].map(k => k * ten).find(k => k >= raw), out = [0];
  while (out.at(-1) < max * 0.9999) out.push(+(out.at(-1) + step).toPrecision(10));
  return out;
}
function chart(svg, value, from, to) {
  svg.replaceChildren();
  const W = svg.clientWidth, H = svg.clientHeight;
  if (!flight || !W) return;
  const make = (tag, attrs, text) => {
    const e = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    if (text != null) e.textContent = text;
    svg.append(e);
  };
  const inside = flight.path.filter(p => p.t >= from && p.t <= to), marks = ticks(Math.max(...inside.map(value), 1e-6), 3), top = marks.at(-1);
  const x = t => PAD.l + (W - PAD.l - PAD.r) * (t - from) / (to - from), y = v => H - PAD.b - (H - PAD.b - PAD.t) * v / top;
  svg.scaleTime = x;
  svg.timeAt = px => from + (to - from) * Math.min(1, Math.max(0, (px - PAD.l) / (W - PAD.l - PAD.r)));
  for (const v of marks) {
    make("line", { x1: PAD.l, x2: W - PAD.r, y1: y(v), y2: y(v), stroke: "var(--line)" });
    make("text", { x: PAD.l - 7, y: y(v) + 4, "text-anchor": "end" }, num(v));
  }
  const [unit, per] = to - from < 180 ? ["s", 1] : to - from < 3 * 7200 ? ["min", 60] : to - from < 3 * 86400 ? ["h", 3600] : ["days", 86400];
  const times = ticks((to - from) / per, W > 320 ? 4 : 3).filter(v => v * per <= (to - from) * 1.0001);
  times.forEach((v, i) => make("text", { x: x(from + v * per), y: H - 5, "text-anchor": !i ? "start" : x(from + v * per) > W - 40 ? "end" : "middle" }, i === times.length - 1 ? `${num(v)} ${unit}` : num(v)));
  for (const on of [false, true]) {
    let d = "";
    flight.path.forEach((p, i, all) => {
      const next = all[i + 1];
      if (p.on !== on || !next || p.t < from || next.t > to) return;
      if (!d || all[i - 1]?.on !== on) d += `M${x(p.t).toFixed(1)} ${y(value(p)).toFixed(1)}`;
      d += `L${x(next.t).toFixed(1)} ${y(value(next)).toFixed(1)}`;
    });
    make("path", { d, fill: "none", stroke: on ? "var(--burn)" : "var(--coast)", "stroke-width": on ? 3 : 2, "stroke-linejoin": "round" });
  }
  make("line", { class: "cursor", y1: PAD.t, y2: H - PAD.b, stroke: "var(--ink)" });
}

// ---- start ----

function fromAddress() {
  const p = new URLSearchParams(location.hash.slice(1)), drive = DRIVES.find(d => d.id === p.get("drive")) ?? DRIVES.find(d => d.id === "rs25");
  $("body").value = grounds.has(p.get("body")) ? p.get("body") : "earth";
  $("way").value = p.get("way") === "land" ? "land" : "launch";
  $("altitude").value = +p.get("orbit_km") > 0 && +p.get("orbit_km") !== grounds.get($("body").value).orbit.usual ? exact(+p.get("orbit_km")) : "";
  const usual = { isp: drive.isp_s, thrust: drive.thrust_n, dry: drive.dry_t };
  for (const [id, [name, , , , value]] of Object.entries(BOXES)) $(id).value = exact(+p.get(name) > 0 ? +p.get(name) : usual[id] ?? value);
  $("drive").value = typed("isp") === drive.isp_s && (!p.has("isp_s") || p.has("drive")) ? drive.id : "";
  linked = vehicleIn(p);
  $("vehicle").value = offer($("vehicle"), linked) ?? $("vehicle").options[0].value;
  $("mode").value = linked ? "vehicle" : p.has("isp_s") ? "ship" : "numbers";
  if (linked && !p.has("most_kpa")) showPress();
}

/** Fills in the air pressure that a vehicle takes, or the usual for other ships */
const showPress = () => { $("most").value = exact(byVehicle() && flyer(chosenVehicle(), "launch").vehicle.press_kpa || BOXES.most[4]); };

function listen() {
  for (const id of ["mode", "vehicle"]) $(id).addEventListener("change", showPress);
  for (const id of ["way", "mode", "vehicle"]) $(id).addEventListener("change", () => changed());
  $("body").addEventListener("change", () => { $("altitude").value = ""; changed(); });
  for (const id of ["altitude", ...Object.keys(BOXES)]) $(id).addEventListener("input", () => {
    if (id === "isp" || id === "thrust") $("drive").value = "";
    changed(500);
  });
  $("accel-slide").addEventListener("input", () => { $("accel").value = num(+(10 ** $("accel-slide").value).toPrecision(3)); changed(250); });
  $("drive").addEventListener("change", () => {
    const d = DRIVES.find(d => d.id === $("drive").value);
    if (d) { $("isp").value = exact(d.isp_s); $("thrust").value = exact(d.thrust_n * (d.engines ?? 1)); }
    changed();
  });
  $("controls").addEventListener("submit", e => { e.preventDefault(); changed(); });
  for (const id of ["near", "whole"]) $(id).onclick = () => { playback.stop(); near = id === "near"; now = span()[0]; draw(); };
  $("time").addEventListener("input", () => { playback.stop(); setTime(+$("time").value); });
  for (const id of ["height-chart", "speed-chart"]) {
    const scrub = e => { if (flight) { playback.stop(); setTime($(id).timeAt(e.offsetX)); } };
    $(id).addEventListener("pointerdown", e => { $(id).setPointerCapture(e.pointerId); scrub(e); });
    $(id).addEventListener("pointermove", e => { if (e.buttons) scrub(e); });
  }
  new ResizeObserver(() => { if (query) draw(); }).observe($("mapbox"));
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { if (query) draw(); });
}

try {
  catalog = await getJSON("/api/catalog");
  names = namesOf(catalog);
  const all = { bodies: catalog.bodies.filter(b => groundOf(catalog, b.id)), moons: moonsOf(catalog).filter(m => groundOf(catalog, m.id)) };
  // the menu lists moons under their planet, so giant planets stay in as headings
  offerPlaces($("body"), { ...catalog, moons: all.moons, distant: [] });
  for (const o of [...$("body").options]) if (!groundOf(catalog, o.value)) o.remove();
  for (const g of [...$("body").querySelectorAll("optgroup")]) if (!g.children.length) g.remove();
  grounds = new Map([...$("body").options].map(o => [o.value, groundOf(catalog, o.value)]));
  if (!grounds.size) throw new Error("old");
  for (const [g, label] of Object.entries(GROUPS)) {
    const box = add($("drive"), "optgroup");
    box.label = label;
    for (const d of DRIVES) if (d.group === g) box.append(new Option(d.name, d.id));
  }
  fitSlider($("accel-slide"), [BOXES.accel[2], BOXES.accel[3]]);
  listen();
  fromAddress();
  changed();
} catch (e) {
  status(e.message === "old" ? "This page needs the Rattle backend, or the web version." : "Can't reach the solver. Start the server, then reload this page.", true);
}
