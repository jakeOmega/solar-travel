// Map of the Solar System by travel time, or by least delta-v: solves every ordered pair of bodies through
// /api/trips, then fits the map.  Both kinds of map share everything but their inputs and units.
import { GROUPS_OF_PLACES, add, duration, getJSON, lines, list as listed, num, placesOf, startOf } from "./common.js";
import { flightsAt } from "./legs.js";
import { filmStrip } from "./film.js";
import { fit } from "./fit.js";
import { around, windows } from "./series.js";
import { Orbits, orbitParams, passes } from "./orbits.js";
import { openRoute } from "./route.js";
import { Store } from "./store.js";
import { fitSlider } from "./sliders.js";
import { aboutTypical, typicalTrip } from "./typical.js";

const $ = id => document.getElementById(id);
const YEAR = 365.25;
/** Boxes with a slider: the solver's name for each, its size in the solver's units, and what to call it. */
const FIELDS = {
  dv: { key: "dv_km_s", per: 1, name: "Delta-v", by: "time", start: 100 },
  within: { key: "within_days", per: YEAR, name: "Years to arrive", by: "deadline", start: 100 * YEAR },
  accel: { key: "accel_g", per: 1, name: "Acceleration", start: 3 },
};
const PARALLEL = Math.min(5, navigator.hardwareConcurrency || 4);   // browsers allow 6 connections per server
const ANY_BURN = 1000;               // the menu's choice for no limit, km/s
const PAIR_SECONDS = 5;              // of one core, for a trip with flybys that leaves at once
const INNER = ["sun", "mercury", "venus", "earth", "mars"];

let by = "time";                             // what distances show: "time", "dv", or "deadline" for delta-v by one
let catalog, orbiting, names, everyone, ids = [];      // everyone: all bodies on offer, outward; ids: those on the map
let query, sky, trips = new Map(), drawn = null, request = null;
const view = { x: 0, y: 0, scale: 1 };      // days at the middle, pixels per day
let chosen = "earth", center = chosen;       // the body picked, and the one in the middle: the same unless the map lacks it
let flights = flightsAt({}, null, []);      // delta-v between the ground and the orbits, if trips start or end on the ground
let touched = false, moved = 0;       // moved: pixels dragged since the last press
let store;                            // slow trips from before this page was loaded
let looking = false, cut = false;     // whether the map is having flybys added, and whether an animation cut that short
let strip, single = null, shownDate;  // single: the map for the chosen date, kept while the animation shows
const labels = {};                    // where each name last sat, so that names hold still in the animation

const key = (a, b) => a + ">" + b;

// ---- inputs ----

function readForm() {
  const q = { date: $("date").value, ...(!isDv() ? { may_wait: $("may-wait").checked } : $("leave-now").checked ? { may_wait: false, flybys: $("flybys").checked, ...($("flybys").checked && { flyby_patience: +$("patience").value, flyby_burn_km_s: +$("flyby-burn").value }) } : { flybys: $("flybys").checked }) };
  for (const [id, f] of fields()) {
    const v = parseFloat($(id).value.replace(/,/g, "")), [lo, hi] = limits(f);
    // the ends of the range are shown rounded
    const bad = !(v >= lo * 0.99 && v <= hi * 1.01);
    $(id).setAttribute("aria-invalid", bad);
    if (bad) return { problem: `${f.name} must be from ${num(lo)} to ${num(hi)}.` };
    q[f.key] = Math.min(hi, Math.max(lo, v)) * f.per;
  }
  if (isDv() && $("typical").checked) q.typical = true;
  const wrong = orbiting.read(q);
  if (wrong) return { problem: wrong };
  if (by === "dv") q.within_days = catalog.limits.any_days;
  const [from, to] = catalog.limits.date;
  if (!q.date || q.date < from || q.date > to) return { problem: `Pick a date from ${from.slice(0, 4)} to ${to.slice(0, 4)}.` };
  return { q };
}

/** The boxes in use, and the range of one in its own units. */
const fields = () => Object.entries(FIELDS).filter(([, f]) => !f.by || f.by === by);
const limits = f => catalog.limits[f.key].map(x => x / f.per);

function setBy(kind) {
  by = document.body.dataset.by = $("by").value = kind;
  const dv = isDv();
  document.title = $("title").textContent = dv ? "Solar System map by minimum delta-v" : "Solar System travel-time map";
  $("cost-plain").textContent = `Smallest squared error in ${dv ? "km/s" : "time"}`;
  $("jump-text").textContent = `${dv ? "Minimum delta-v" : "Travel time"} just jumped`;
  refresh();
}

const isDv = () => by !== "time";
/** Whether every trip of a map of delta-v leaves on the map's date */
const atOnce = () => isDv() && $("leave-now").checked;

/** Shows or turns off the controls that depend on others. */
function refresh() {
  $("at-once-flybys").hidden = !(atOnce() && $("flybys").checked);
  $("ways-row").hidden = !(atOnce() && $("exact").checked);
  orbiting.refresh();
}
const everyPair = () => $("every-pair").checked;
/** Which trips distances to the middle are for: "out" from it, "back" to it, or "both". */
const ways = () => $("ways-row").hidden ? "both" : $("ways").value;
/**
 * Whether to look for flybys from a to b with settings q.  For ships that leave at once that takes seconds a trip, on every
 * date, so only trips of the body in the middle get it unless more was asked for.
 */
function mayPass(q, a, b, on = ids) {
  if (!q.flybys || q.may_wait !== false || everyPair()) return !!q.flybys;
  const mid = middle(on), way = ways();
  return way === "both" ? a === mid || b === mid : (way === "out" ? a : b) === mid;
}

const picked = () => everyone.filter(id => $("show-" + id).checked);

function status(text, error) { $("status").textContent = text; $("status").classList.toggle("error", !!error); }
function stale(on) { for (const id of ["mapbox", "tablebox", "results"]) $(id).classList.toggle("stale", on); }

let timer;
function changed(delay = 0) {
  clearTimeout(timer);
  timer = setTimeout(() => {
    const { q, problem } = readForm();
    if (!problem) return onlyGround(q) ? reground(q) : solveAll(q);
    request?.abort();
    $("progress").hidden = true;
    stale(true);
    status(problem, true);
  }, delay);
}

function address() {
  const { date, dv_km_s, accel_g, may_wait } = query, { within_days, ...rest } = query;
  history.replaceState(null, "", "#" + new URLSearchParams({ ...(isDv() && { by }), ...(by === "dv" ? rest : query), count: $("count").value, cost: $("cost").value, exact: $("exact").checked, ...(atOnce() && { ways: $("ways").value, every_pair: everyPair() }), center: chosen, bodies: ids.join(),
    span: $("span").value, every: $("every").value }));
  $("to-planner").href = "./#" + new URLSearchParams({ ...(isDv() ? { goal: "least", date, accel_g } : { date, dv_km_s, accel_g, may_wait }), ...orbitParams(query) });
}

// ---- solving ----

/** The request for a trip.  What is added to the answer later is none of the solver's business. */
const ask = ({ typical, ...q }, a, b) => orbiting.ask(q, a, b);
/** What a trip is kept under, or null if it is quick enough to solve again. */
const lasting = (q, a, b) => q.within_days && q.flybys ? JSON.stringify(ask(q, a, b)) : null;

async function solvePair(q, origin, destination, signal) {
  const name = lasting(q, origin, destination), [before] = name ? await store.recall([name]) : [];
  if (before) return before;
  const r = await fetch("/api/trips", { method: "POST", body: JSON.stringify(ask(q, origin, destination)), signal });
  if (!r.ok) throw new Error((await r.json()).error);
  let best = null, error = null;
  for await (const m of lines(r.body)) {
    if (m.error) error = m.error;
    if (m.trip && (!best || rank(m.trip) < rank(best))) best = m.trip;
  }
  if (best) { delete best.path; delete best.events; }
  if (name && !error) store.keep(name, { trip: best, error });
  return { trip: best, error };
}
/** What the solver was asked to make small */
const rank = t => isDv() ? t.dv_used_km_s : t.arrive_day;

const same = (a, b) => ["date", "dv_km_s", "accel_g", "may_wait", "within_days", "flybys", "flyby_patience", "flyby_burn_km_s", "stop", "low_orbits", "orbit_km", "orbit_each"].every(k => a[k] === b[k]);

/** Whether the trips on the map stand with settings q, and only what is added for the ground at their ends changes. */
const onlyGround = q => query && !request && !$("mapbox").classList.contains("stale") && same(q, query) && picked().join() === ids.join()
  && ["from_surface", "to_surface", "typical"].some(k => q[k] !== query[k]);
function reground(q) {
  use(q);
  recount();
}
function use(q) {
  query = q;
  flights = flightsAt(q, catalog, ids, id => orbiting.altitude(q, id));
}

async function solveAll(q) {
  request?.abort();
  const mine = request = new AbortController(), signal = mine.signal, start = performance.now();
  const want = picked();
  looking = cut = false;
  strip.reset();
  if (want.length < 2) { stale(true); $("progress").hidden = true; return status("Tick at least two bodies.", true); }
  // trips already solved for these settings still stand, so ticking a body solves only what it adds,
  // but not those with flybys that this map leaves out
  const found = new Map(query && same(q, query) ? [...trips].filter(([k, t]) => !t.passes || mayPass(q, ...k.split(">"), want)) : []);
  const missing = ([a, b]) => !found.has(key(a, b)) || found.get(key(a, b)).error;
  // flybys take most of the time, so the first map does without them
  const twice = q.flybys, wanted = want.flatMap(a => want.filter(b => b !== a).map(b => [a, b])), more = twice ? wanted.filter(([a, b]) => mayPass(q, a, b, want) && !found.get(key(a, b))?.passes) : [];
  // one direction of every pair first, so a first map can be drawn at half time
  const there = [], back = [];
  want.forEach((a, i) => want.slice(i + 1).forEach(b => { there.push([a, b]); back.push([b, a]); }));
  const jobs = [...there, ...back].filter(missing);
  let next = 0, solved = 0, early = false;
  stale(jobs.length > 0);
  $("progress").hidden = !jobs.length && !more.length;
  let improved = null;           // trips solved again with flybys, once that has begun
  const tell = () => {
    const s = Math.round((performance.now() - start) / 1000), spent = s > 1 ? `, ${s} s` : "";
    $("progress").value = improved == null ? solved / jobs.length : improved / more.length;
    status(improved == null ? `${solved} of ${jobs.length} trips solved${spent}.` + (s > 10 && q.dv_km_s < 200 ? " Low budgets take longer." : "")
      : `This map has no flybys yet. Looking for them: ${improved} of ${more.length} trips${spent}.`);
  };
  const put = now => { ids = want; use(q); shownDate = q.date; sky = now; trips = found; address(); refit(); stale(false); };
  const clock = setInterval(tell, 1000);
  try {
    const now = query?.date === q.date ? sky : startOf(await getJSON(`/api/ephemeris?date=${q.date}&days=1`, signal));
    if (jobs.length) tell();
    const worker = async () => {
      while (next < jobs.length) {
        const [a, b] = jobs[next++], answer = await solvePair(twice ? { ...q, flybys: false } : q, a, b, signal);
        found.set(key(a, b), twice && mayPass(q, a, b, want) ? { ...answer, rough: true } : answer);
        solved++;
        tell();
        if (!early && there.every(([x, y]) => found.has(key(x, y)) || found.has(key(y, x)))) { early = true; put(now); }
        else if (early) table();
      }
    };
    await Promise.all(Array.from({ length: PARALLEL }, worker));
    put(now);
    if (more.length) {
      improved = 0; next = 0;
      looking = true;
      strip.offer();                           // no need to wait for this map to start on the others
      tell();
      await Promise.all(Array.from({ length: PARALLEL }, async () => {
        while (next < more.length) {
          const [a, b] = more[next++], answer = await solvePair(q, a, b, signal);
          found.set(key(a, b), { ...answer, passes: true });
          improved++;
          tell();
          table();
        }
      }));
      put(now);
    }
    if (request === mine) request = null;
    looking = false;
    strip.offer();
    status(more.length ? `All ${more.length} trips solved in ${num((performance.now() - start) / 1000, 2)} s.`
      : jobs.length ? `All ${jobs.length} trips solved in ${num((performance.now() - start) / 1000, 2)} s.` : `All ${2 * there.length} trips solved.`);
  } catch (e) {
    if (signal.aborted) return;
    mine.abort();
    status(e instanceof TypeError ? "Can't reach the solver. Check that the server is still running, then change any input to try again."
      : `The solve failed: ${e.message}`, true);
  } finally {
    clearInterval(clock);
    if (!request || request === mine) { request = null; $("progress").hidden = true; }
  }
}

// ---- times, or delta-v ----

/** What the flights between the ground and the orbits add to a trip from a to b, km/s, or null if the engine is too weak for one */
function groundDv(a, b) {
  const up = flights.up.get(a), down = flights.down.get(b);
  return up === null || down === null ? null : (up ?? 0) + (down ?? 0);
}
/** What the way between counts as on a map of delta-v, km/s */
const between = t => query.typical ? typicalTrip(t.dv_used_km_s) : t.dv_used_km_s;
/** What a trip from a to b counts as on the map: days or km/s, or null if it can't be flown */
const sizeOf = (t, a, b) => isDv() ? groundDv(a, b) === null ? null : between(t) + groundDv(a, b) : t.arrive_day - ($("count").value === "underway" ? t.depart_day : 0);
const say = x => isDv() ? `${num(x)} km/s` : duration(x);
/** The size of the trip from a to b, or null when none was found. */
function oneWay(a, b, from = trips) {
  const t = from.get(key(a, b))?.trip;
  return t ? sizeOf(t, a, b) : null;
}
/** The size the map aims for: the mean of the two directions, or the only one found, unless one was asked for. */
function target(a, b, from = trips) {
  if (ways() !== "both") {
    const mid = middle(ids), other = a === mid ? b : b === mid ? a : null;
    const one = other && (ways() === "out" ? oneWay(mid, other, from) : oneWay(other, mid, from));
    if (one != null) return one;
  }
  const both = [oneWay(a, b, from), oneWay(b, a, from)].filter(t => t != null);
  return both.length ? both.reduce((s, t) => s + t, 0) / both.length : null;
}

const place = (id, from = sky) => id === "sun" ? [0, 0] : from[id].pos[0].slice(0, 2);
/** The body in the middle of a map with these bodies on it. */
const middle = on => [chosen, "earth"].find(id => on.includes(id)) ?? on[0];
function setCenter(at) {
  center = at ? middle(Object.keys(at)) : chosen;
  $("exact-name").textContent = names[center];
}
/** What fit() and sequence() need to know to keep distances to the middle exact, if they should. */
const exact = () => $("exact").checked ? middle : null;
const fitted = () => fit(ids, (a, b) => target(a, b), id => place(id), $("cost").value, exact());
/** Whether the map was made to show this pair at its true size. */
const isExact = p => drawn.exact && (p.a === drawn.exact || p.b === drawn.exact);

function refit(keepView = false) {
  const was = drawn?.at[chosen];
  drawn = fitted();
  setCenter(drawn?.at);
  const now = drawn?.at[chosen];
  if (keepView && touched && was && now) {       // the body stays where it is on the screen
    view.x += now[0] - was[0]; view.y += now[1] - was[1];
    draw();
  } else showAll();
  results();
  table();
}

// ---- animation ----

/** The animation's maps with the chosen body held still, worked out once for each body. */
function steadyMaps(film) {
  if (film.held?.id !== center || film.held.from !== film.maps) film.held = { id: center, from: film.maps, maps: around(film.maps, center) };
  return film.held.maps;
}

/** The cheapest date to leave for each other body, or from it. */
function launchWindows({ dates, trips }) {
  if (!atOnce()) return null;
  const mid = middle(ids), home = ways() === "back";
  const list = ids.filter(id => id !== mid).flatMap(id => {
    const sizes = trips.map(t => home ? oneWay(id, mid, t) : oneWay(mid, id, t)), ends = home ? [id, mid] : [mid, id];
    // the ground adds the same on every date, so it doesn't make a window any less of one
    const found = windows(sizes.map(x => x == null ? null : x - groundDv(...ends)));
    if (!found.length) return [];
    const k = found.reduce((a, b) => sizes[b] < sizes[a] ? b : a);
    const { via } = trips[k].get(key(...ends)).trip;
    return [{ id, k, ends, size: sizes[k], count: found.length, note: via.length ? `Past ${passed(via)}` : "" }];
  });
  return { title: `Launch windows ${home ? "to" : "from"} ${names[mid]}`, list,
    none: `None between ${dates[0]} and ${dates.at(-1)}. Try more dates.` };
}

/** Draws the animation at time t, counted in dates.  Numbers come from the nearest date, positions from between. */
function showFilm(film, t, newDate) {
  const first = !single, k = Math.round(t), low = Math.min(Math.floor(t), film.maps.length - 2), f = t - low;
  single ??= { trips, sky, drawn };
  setCenter(film.maps[k].at);
  const maps = steadyMaps(film), [p, q] = [maps[low].at, maps[low + 1].at], near = maps[k];
  const at = Object.fromEntries(Object.keys(near.at).map(id => {
    const [a, b] = [p[id] ?? q[id], q[id] ?? p[id]];
    if (!near.exact) return [id, [0, 1].map(i => a[i] + f * (b[i] - a[i]))];
    // around the middle, at [0, 0], so that distances from it stay true between dates
    const r = Math.hypot(...a) + f * (Math.hypot(...b) - Math.hypot(...a)), from = Math.atan2(a[1], a[0]);
    const turn = Math.atan2(a[0] * b[1] - a[1] * b[0], a[0] * b[0] + a[1] * b[1]);
    return [id, [r * Math.cos(from + f * turn), r * Math.sin(from + f * turn)]];
  }));
  trips = film.trips[k]; sky = film.skies[k]; shownDate = film.dates[k];
  drawn = { ...near, at, film, maps, time: t };
  drawn.pairs = near.pairs.map(p => {
    const d = Math.hypot(at[p.a][0] - at[p.b][0], at[p.a][1] - at[p.b][1]);
    return { ...p, d, t: isExact(p) ? d : p.t };
  });
  if (first) showAll(); else draw();
  if (!newDate) return;
  drawn.pairs = near.pairs;
  results();
  table();
}
function closeFilm() {
  ({ trips, sky, drawn } = single);
  setCenter(drawn?.at);
  single = null; shownDate = query.date;
  showAll();
  results();
  table();
}

// ---- map ----

const NS = "http://www.w3.org/2000/svg";
function make(parent, tag, attrs, text) {
  const e = document.createElementNS(NS, tag);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  if (text != null) e.textContent = text;
  parent.append(e);
  return e;
}
const size = () => [$("plane").clientWidth, $("plane").clientHeight];
function px([x, y]) {
  const [w, h] = size();
  return [w / 2 + (x - view.x) * view.scale, h / 2 - (y - view.y) * view.scale];
}

function frame(which) {
  const maps = drawn?.maps ?? [drawn];       // the animation keeps one view that holds every date
  const pts = maps.flatMap(m => which.map(id => m?.at[id])).filter(Boolean), [w, h] = size();
  if (!pts.length || !w) return;
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
  let x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  if (drawn.film) {        // with the chosen body, at [0, 0], in the middle
    x1 = Math.max(-x0, x1); x0 = -x1;
    y1 = Math.max(-y0, y1); y0 = -y1;
  }
  view.x = (x0 + x1) / 2; view.y = (y0 + y1) / 2;
  const wide = (w - Math.min(200, w * 0.36)) / (x1 - x0), tall = (h - Math.min(170, h * 0.4)) / (y1 - y0);
  const scale = Math.min(wide, tall);
  view.scale = Number.isFinite(scale) ? scale : 1;
}
function showAll() { frame(ids); touched = false; draw(); }

function zoom(factor, x, y) {
  const [w, h] = size(), dx = (x ?? w / 2) - w / 2, dy = h / 2 - (y ?? h / 2);
  view.x += dx / view.scale * (1 - 1 / factor);
  view.y += dy / view.scale * (1 - 1 / factor);
  view.scale *= factor;
  touched = true;
  draw();
}

function ringStep(reach) {   // a round size giving a few rings
  if (isDv()) {
    const raw = reach / 7, ten = 10 ** Math.floor(Math.log10(raw));
    return [1, 2, 5, 10].map(k => k * ten).find(k => k >= raw);
  }
  const clock = [1, 2, 5, 10, 15, 30, 60, 120, 180, 360, 720].map(m => m / 1440).find(d => d >= reach / 7);
  if (clock && reach > 5 / 1440) return clock;
  const unit = reach < 5 / 1440 ? 1 / 86400 : reach < 1000 ? 1 : 365.25, raw = reach / unit / 7;
  const ten = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 5, 10].map(k => k * ten).find(k => k >= raw) * unit;
}

const ringLabel = (days, step) => isDv() ? say(+days.toPrecision(6)) : step < 365 ? duration(days) : `${num(days / 365.25)} year${days < 366 ? "" : "s"}`;

function draw() {
  const svg = $("plane"), focus = document.activeElement?.dataset?.id, [w, h] = size();
  svg.replaceChildren();
  $("key").hidden = !drawn;
  $("key").classList.toggle("exact", !!drawn?.exact);
  if (!drawn || !w) return;
  const c = px(drawn.at[center]);
  const spot = Object.fromEntries(Object.entries(drawn.at).map(([id, p]) => [id, px(p)]));

  // rings of equal size around the chosen body, out to the far corner
  const reach = Math.hypot(Math.max(c[0], w - c[0]), Math.max(c[1], h - c[1])) / view.scale;
  const step = ringStep(drawn.film ? Math.min(w, h) / view.scale : Math.min(reach, Math.min(w, h) / view.scale)), rings = make(svg, "g", { class: "rings" });
  const count = Math.min(60, Math.floor(reach / step)), taken = [];
  for (let k = 1; k <= count; k++) make(rings, "circle", { cx: c[0], cy: c[1], r: k * step * view.scale });
  $("ring-key").textContent = `Every ${ringLabel(step, step)} from ${names[center]}`;

  if (drawn.film) trailsAndJumps(svg, spot);

  // from the chosen body: a line to each other body, and how far its true size falls from the map
  const near = drawn.pairs.filter(p => p.a === center || p.b === center);
  for (const p of near) {
    const o = spot[p.a === center ? p.b : p.a];
    make(svg, "line", { class: "link", x1: c[0], y1: c[1], x2: o[0], y2: o[1] });
  }
  const dots = Object.values(spot).map(([x, y]) => [x - 8, y - 8, x + 8, y + 8]);     // boxes names keep clear of
  for (const p of near) {
    if (isExact(p)) continue;
    const o = spot[p.a === center ? p.b : p.a], f = p.d ? p.t / p.d : 1, end = [0, 1].map(k => c[k] + f * (o[k] - c[k]));
    make(svg, "line", { class: p.t > p.d ? "short" : "long", x1: o[0], y1: o[1], x2: end[0], y2: end[1] });
    for (const g of [0.5, 1]) {
      const [x, y] = [0, 1].map(k => o[k] + g * (end[k] - o[k]));
      dots.push([x - 3, y - 3, x + 3, y + 3]);
    }
  }
  const hits = (a, list) => list.some(b => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1]);
  const order = Object.keys(spot).sort((a, b) => (b === center) - (a === center));
  const leaders = make(svg, "g", {});
  for (const id of order) {
    const [x, y] = spot[id], g = make(svg, "g", { class: "body" + (id === center ? " center" : "") + (id === "sun" ? " sun" : ""), tabindex: 0, role: "button", "data-id": id });
    g.setAttribute("aria-label", id === center ? `${names[id]}, center of the rings` : pairText(center, id));
    make(g, "circle", { class: "hit", cx: x, cy: y, r: 15 });
    make(g, "circle", { class: "dot", cx: x, cy: y, r: id === "sun" ? 8 : 6 });
    if (id === center) make(g, "circle", { class: "halo", cx: x, cy: y, r: 11 });
    const text = make(g, "text", {}, names[id]), wide = text.getComputedTextLength() + 4;
    // nearest free place for the name: beside the dot, else farther out with a leader line
    let put = null;
    const places = PLACES.slice();
    if (drawn.film && labels[id]) places.unshift(labels[id]);
    for (const [r, deg] of places) {
      const ux = Math.cos(deg * Math.PI / 180), uy = -Math.sin(deg * Math.PI / 180);
      const ax = x + r * ux, ay = y + r * uy, left = ax - wide * (1 - ux) / 2;
      const box = [left, ay - 9 , left + wide, ay + 9];
      if (box[0] < 2 || box[2] > w - 2 || hits(box, taken) || hits(box, dots)) continue;
      put = { box, r, ax, ay };
      labels[id] = [r, deg];
      break;
    }
    put ??= { box: [x + 15, y - 9, x + 15 + wide, y + 9], r: 0 };
    taken.push(put.box);
    text.setAttribute("x", put.box[0] + 2);
    text.setAttribute("y", put.box[1] + 14);
    if (put.r > 24) make(leaders, "line", { class: "leader", x1: x, y1: y, x2: put.ax, y2: put.ay });
    g.addEventListener("click", e => { if (!e.detail) choose(id); });      // assistive technology; listen() has the pointer
    g.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); choose(id); } });
    g.addEventListener("focus", () => readout(id));
  }
  // ring times sit straight above and below the center, wherever there is room
  for (let k = 1; k <= count; k++) for (const side of [-1, 1]) {
    const y = c[1] + side * k * step * view.scale, label = ringLabel(k * step, step), half = label.length * 3.2;
    const box = [c[0] - half, y - 8, c[0] + half, y + 8];
    if (box[1] < 2 || box[3] > h - 2 || hits(box, taken) || hits(box, dots)) continue;
    taken.push(box);
    const t = make(svg, "text", { class: "scale", x: c[0], y: y + 4, "text-anchor": "middle" }, label);
    svg.insertBefore(t, leaders);
  }
  if (focus) svg.querySelector(`[data-id="${focus}"]`)?.focus();
}

const PLACES = [15, 24, 38, 54, 72, 92].flatMap(r => [0, 180, 90, -90, 35, -35, 145, -145, 65, -65, 115, -115].map(deg => [r, deg]));

function choose(id) {
  const more = isDv() && query?.may_wait === false && query.flybys && !everyPair();
  if (more && drawn?.film) {                    // a long animation shouldn't be lost to a stray click
    if (id !== center) $("readout").append(` The flybys here are for ${names[center]}'s trips. Close the animation to center on another body.`);
    return;
  }
  chosen = id;
  if (more) { address(); setCenter(drawn?.at); return changed(); }
  if ($("exact").checked) return void recount(true);
  address();
  setCenter(drawn.at);
  if (drawn.film) {
    strip.recenter();
    showFilm(drawn.film, drawn.time, true);
    if (touched) { view.x = view.y = 0; draw(); } else showAll();
    return;
  }
  draw(); results(); table();
}

const TRAIL = 7;      // dates a trail reaches back, fading
/** The last stretch of each body's way across the map, and the pairs whose time has just jumped. */
function trailsAndJumps(svg, spot) {
  const { film, maps, time } = drawn, from = Math.max(0, Math.ceil(time - TRAIL)), g = make(svg, "g", { class: "trails" });
  for (const id in spot) {
    let last = null;
    for (let k = from; k <= Math.floor(time) + 1; k++) {
      const p = k > time ? spot[id] : maps[k].at[id] && px(maps[k].at[id]);
      if (p && last) make(g, "line", { x1: last[0], y1: last[1], x2: p[0], y2: p[1], opacity: Math.max(0.1, 1 - (time - k + 1) / TRAIL).toFixed(2) });
      last = p;
    }
  }
  for (const { a, b, fade } of film.marked) if (spot[a] && spot[b]) {
    make(svg, "line", { class: "jump", x1: spot[a][0], y1: spot[a][1], x2: spot[b][0], y2: spot[b][1], opacity: fade.toFixed(2) });
  }
}

function pairText(a, b) {
  const tell = t => t == null ? "no trip found" : say(t);
  return `${names[a]} to ${names[b]}: ${tell(oneWay(a, b))}. ${names[b]} to ${names[a]}: ${tell(oneWay(b, a))}.`;
}

/** The planets a trip passes, in words.  The same one several times running is named once. */
function passed(via) {
  const stops = [];
  for (const id of via) if (stops.at(-1)?.id === id) stops.at(-1).times++; else stops.push({ id, times: 1 });
  return listed(stops.map(({ id, times }) => names[id] + (times > 1 ? times > 2 ? ` (${times} times)` : " (twice)" : "")));
}
/** The way a trip of least delta-v goes. */
function route({ via, depart_day, arrive_day, kind }) {
  const date = day => new Date(Date.parse(shownDate) + day * 86400000), near = arrive_day < 3 * YEAR;
  const when = day => near ? date(day).toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" }) : date(day).getUTCFullYear();
  const past = passed(via);
  return `${past ? `Past ${past}` : kind === "midcourse" ? "No flybys, one burn on the way" : "No flybys"}, leaving ${when(depart_day)}, arriving ${when(arrive_day)}`;
}
/** Opens the trip from a to b that the map's number comes from in the planner, with the same rules. */
function showRoute(a, b) {
  const answer = trips.get(key(a, b)), { trip } = answer, { within_days, may_wait, flybys, flyby_patience, flyby_burn_km_s, typical, ...rest } = query;
  // the animation also uses trips found for other dates
  const q = { ...rest, origin: a, destination: b, date: trip.from ?? shownDate };
  if (!isDv()) q.may_wait = may_wait;
  else {
    const now = may_wait === false, pass = !answer.rough && mayPass(query, a, b);
    Object.assign(q, { goal: now ? "least-now" : "least", flybys: pass }, by === "deadline" && { within_days }, now && pass && { flyby_patience, flyby_burn_km_s });
  }
  strip.pause();
  openRoute(new URLSearchParams(q), `${names[a]} to ${names[b]}`, `${say(sizeOf(trip, a, b))} on the map${typical ? ", as the typical case," : ""} for ${new Date(shownDate).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })}`);
}
/** How the delta-v of a trip divides between the ground at its ends and the way between, in words.  Nothing if it never touches the ground. */
function split(trip, a, b) {
  const up = flights.up.get(a), down = flights.down.get(b);
  if (up == null && down == null) return "";
  return `${listed([up != null && `${num(up)} to take off`, `${num(between(trip))} from orbit to orbit`, down != null && `${num(down)} to land`].filter(Boolean))}. `;
}
/** Shows one trip of the table above the map. */
function showTrip(a, b) {
  const box = $("readout"), { trip } = trips.get(key(a, b));
  box.replaceChildren();
  add(box, "b", `${names[a]} to ${names[b]}`);
  add(box, "div", `${say(sizeOf(trip, a, b))}. ${split(trip, a, b)}${route(trip)}${trip.arrive_speed_km_s == null ? "" : ` at ${num(trip.arrive_speed_km_s)} km/s`}`);
}
let told = null;      // the pair the corner of the map tells about.  It stays there, so that its buttons can be reached.
function readout(id) {
  if (id === center && told?.includes(id)) return;      // just picked, and still under the pointer
  told = id && drawn && id !== center ? [center, id] : null;
  tellPair();
  if (id && !told && drawn) add($("readout"), "b", names[id]);
}
function tellPair() {
  const box = $("readout");
  box.replaceChildren();
  if (!told?.every(id => drawn?.at[id])) return;
  const [from, id] = told, p = drawn.pairs.find(p => (p.a === from && p.b === id) || (p.b === from && p.a === id));
  add(box, "b", `${names[from]} to ${names[id]}`);
  if (!p) return void add(box, "span", "No trip found");
  const there = oneWay(from, id), back = oneWay(id, from);
  add(box, "div", `There ${there == null ? "not possible" : say(there)}, back ${back == null ? "not possible" : say(back)}`);
  add(box, "div", `Drawn at ${say(p.d)}`);
  if (isDv()) for (const [word, a, b] of [["There", from, id], ["Back", id, from]]) {
    const t = trips.get(key(a, b))?.trip;
    if (oneWay(a, b) != null) add(box, "div", `${word}: ${split(t, a, b)}${split(t, a, b) ? route(t) : route(t).replace(/^[A-Z]/, c => c.toLowerCase())}`);
  }
  const row = add(box, "div", null, "routes");
  for (const [text, a, b] of [["Show route there", from, id], ["Show route back", id, from]]) if (oneWay(a, b) != null) {
    const button = add(row, "button", text);
    button.type = "button";
    button.onclick = () => showRoute(a, b);
  }
}

// ---- results ----

const percent = x => `${num(100 * x, 2)}%`;
const off = p => Math.abs(p.d - p.t) / p.t;

/** Sums up how far these pairs are drawn from their true size. */
function errors(pairs, provisional) {
  const ranked = pairs.map(off).sort((a, b) => a - b), mid = ranked.length / 2;
  const typical = (ranked[Math.floor(mid)] + ranked[Math.ceil(mid) - 1]) / 2;
  const worst = pairs.reduce((a, b) => (off(b) > off(a) ? b : a));
  const farthest = pairs.reduce((a, b) => (Math.abs(b.d - b.t) > Math.abs(a.d - a.t) ? b : a));
  const name = p => `${names[p.a]} and ${names[p.b]}`;
  add($("answer"), "p", percent(typical), "big");
  add($("answer"), "p", `Typical error: half of the ${pairs.length} pairs${drawn.exact ? ` without ${names[drawn.exact]}` : ""} are drawn closer to their true ${isDv() ? "delta-v" : "time"} than this.`
    + (drawn.exact ? ` Distances to ${names[drawn.exact]} are exact.` : "") + provisional, "how");
  const dl = add($("answer"), "dl"), row = (a, b) => { add(dl, "dt", a); add(dl, "dd", b); };
  row("Root mean square error", say(Math.sqrt(pairs.reduce((s, p) => s + (p.d - p.t) ** 2, 0) / pairs.length)));
  row("Largest error in percent", percent(off(worst)));
  row(name(worst), "");
  row(`Largest error in ${isDv() ? "km/s" : "time"}`, say(Math.abs(farthest.d - farthest.t)));
  row(name(farthest), "");
}

function results() {
  for (const id of ["answer", "from", "notes"]) $(id).replaceChildren();
  tellPair();
  if (!drawn) {
    add($("answer"), "p", "No trips found", "big");
    add($("answer"), "p", isDv() ? "No trips were found. Allow more years or more acceleration."
      : `No two bodies can be linked on ${num(query.dv_km_s)} km/s. Try a larger budget.`, "how");
    return;
  }
  const solved = ids.flatMap(a => ids.map(b => trips.get(key(a, b)))).filter(Boolean);
  const complete = solved.length === ids.length * (ids.length - 1);
  const loose = drawn.pairs.filter(p => !isExact(p));
  if (loose.length) errors(loose, !complete ? " Provisional, using one direction for some pairs." : solved.some(r => r.rough) ? " Provisional, without flybys." : "");
  else {
    add($("answer"), "p", "Exact", "big");
    add($("answer"), "p", `Every distance on this map is to or from ${names[drawn.exact]}, so none has an error.`, "how");
  }

  add($("from"), "h2", `From ${names[center]}`);
  const t = add($("from"), "table"), head = add(add(t, "thead"), "tr"), body = add(t, "tbody");
  for (const h of ["", { out: "Trip there", back: "Trip back" }[ways()] ?? (isDv() ? "Mean" : "Mean time"), "Drawn at", "Error"]) add(head, "th", h);
  for (const id of ids) {
    if (id === center) continue;
    const p = drawn.pairs.find(p => (p.a === center && p.b === id) || (p.b === center && p.a === id));
    const tr = add(body, "tr");
    add(tr, "td", names[id]);
    if (!p) { add(tr, "td", "No trip"); add(tr, "td", ""); add(tr, "td", ""); continue; }
    const ends = ways() === "back" ? [id, center] : [center, id];
    if (ways() === "both" || oneWay(...ends) == null) add(tr, "td", say(p.t));
    else {
      const open = add(add(tr, "td"), "button", say(p.t));
      open.type = "button";
      open.title = "Show this route";
      open.onclick = () => showRoute(...ends);
    }
    add(tr, "td", say(p.d));
    add(tr, "td", isExact(p) ? "None" : `${p.d >= p.t ? "+" : "−"}${percent(off(p))}`);
  }

  groundTable();

  const lost = ids.filter(id => !drawn.at[id]);
  if (lost.length) note(`Not on the map, because no trip was found: ${lost.map(id => names[id]).join(", ")}.`, true);
  const failed = solved.filter(r => r.error).length;
  if (failed) note(`Solves that stopped with an error: ${failed} of ${solved.length}. Those trips may be missing or not the best.`, true);
  const all = solved.map(r => r.trip).filter(Boolean), total = all.length;
  const sun = all.filter(t => t.inside_sun_limit).length, rough = all.filter(t => t.model === "estimate").length;
  if (sun) note(`Trips passing inside the ${catalog.sun_min_au} AU limit around the Sun: ${sun} of ${total}. The solver could not bend them further out.`, true);
  if (rough) note(`Times that are only estimates, because the precise solve failed: ${rough} of ${total}.`, true);
  if (all.some(t => t.model === "impulsive")) note("Trips that wait, fly by a planet or burn on the way are the best the search found. They may not be the best possible.");
  if (isDv()) {
    if (query.may_wait === false) note(`Every trip leaves on the date itself, on the cheapest path with one burn to leave${passes(query) ? "" : " and one to arrive"}. Burns on the way and going around the Sun more than once are left out: `
      + "with those a ship could leave on time, then loiter until the planets line up, and the date would hardly matter."
      + (query.flybys ? (query.flyby_burn_km_s < ANY_BURN ? ` For the same reason a ship may burn at most ${num(query.flyby_burn_km_s)} km/s at a flyby and can't return straight to the planet it left`
        : " With burns of any size at a flyby, a ship can put its real departure off until then, so launch windows show less. It still can't return straight to the planet it left")
        + `, and trips with flybys take up to ${num(query.flyby_patience)} times as long as a simple one.`
        + (everyPair() ? "" : ` Only ${{ out: `trips from ${names[center]}`, back: `trips to ${names[center]}`, both: `${names[center]}'s trips` }[ways()]} may have flybys here.`) : "")
      + (by === "dv" ? "" : ` It has to arrive within ${num(query.within_days / YEAR)} years.`));
    else note((by === "dv" ? "Trips may take as long as they like, and wait before they leave. The search looks 300 years ahead, or 100,000 for stars."
      : `Every trip has to arrive within ${num(query.within_days / YEAR)} years of the date, and may wait before it leaves.`)
      + (query.flybys && query.within_days > 40 * YEAR ? " The search for flybys starts from routes that fit in 40 years." : ""));
  }
  for (const [text, warn] of orbiting.notes(query, ids)) note(text, warn);
  groundNotes();
  if (query.typical) note(aboutTypical({ up: flights.up.size, down: flights.down.size && "ground", trip: true }) + (flights.down.size ? " Landing through air gets 4% and 30 seconds of hovering instead of the 20%." : ""));
  else if (isDv()) note("Every figure is the best case. Tick the box for the typical case to add a margin for real flights.");
  if (isDv() && ids.some(id => isDistant(id) && id !== "lens-focus")) note("Delta-v to and from stars is rough. Trips that slow are not always solved, so a cheaper one may exist.", true);
  const slow = isDv() ? 0 : all.filter(t => t.arrive_day > 15 * YEAR).length;
  const starry = ids.some(id => isDistant(id) && id !== "lens-focus");
  if (starry) note("Stars are so far away that they push everything else together. Zoom in on a group, or fit errors in percent to give short trips their due.");
  if (slow && !starry) note(`Trips arriving more than 15 years after the date: ${slow} of ${total}. The search for flybys stops there, so faster ones may exist.`, true);
  if (drawn.at.sun) note(passes(query) ? `The Sun's distance is ${isDv() ? "for a trip" : "the time"} to within ${catalog.sun_orbit_au} AU of it, or from a circular orbit that far out.`
    : `A ship can't stop at the Sun, so its distance is ${isDv() ? "for a trip" : "the time"} to or from a circular orbit ${catalog.sun_orbit_au} AU out, joined wherever suits the trip best.`);
  const uneven = drawn.pairs.map(({ a, b }) => [a, b, oneWay(a, b), oneWay(b, a)]).filter(r => r[2] != null && r[3] != null)
    .sort((r, s) => Math.abs(Math.log(s[2] / s[3])) - Math.abs(Math.log(r[2] / r[3])))[0];
  const only = { out: `trips from ${names[center]}`, back: `trips to ${names[center]}` }[ways()];
  note("A map distance is the same both ways, so it aims for the mean of the two directions" + (only ? `, except that distances to ${names[center]} are for ${only} only.` : ".")
    + (uneven && Math.abs(Math.log(uneven[2] / uneven[3])) > 0.01
      ? ` They differ most for ${names[uneven[0]]} to ${names[uneven[1]]}: ${say(uneven[2])} there, ${say(uneven[3])} back.` : ""));
  note("Only distances carry meaning. " + (drawn.film
    ? `${names[center]} is held still, and each map is turned and mirrored around it to match the one before, starting from the bodies' rough real directions on the first date.`
    : "The map is turned to put bodies roughly in their real directions from the Sun on the date."));
}
/** The flights the map counts between ground and orbit: [delta-v of each body, name, name on the page that shows one] */
const groundWays = () => [[flights.up, "Take off", "launch"], [flights.down, "Land", "land"]].filter(([m]) => m.size);
/** What each body's ground adds */
function groundTable() {
  const { up, down } = flights, sites = ids.filter(id => up.has(id) || down.has(id));
  if (!sites.length) return;
  const ways = groundWays();
  add($("from"), "h2", "Between ground and orbit");
  const t = add($("from"), "table"), head = add(add(t, "thead"), "tr"), body = add(t, "tbody");
  for (const h of ["", ...ways.map(w => w[1])]) add(head, "th", h);
  for (const id of sites) {
    const tr = add(body, "tr");
    add(tr, "td", names[id]);
    for (const [m, , way] of ways) {
      const a = add(add(tr, "td"), "a", m.get(id) == null ? "Too weak" : say(m.get(id)));
      a.href = "surface.html#" + new URLSearchParams({ way, body: id, orbit_km: orbiting.altitude(query, id), accel_g: query.accel_g });
      a.title = "Show this flight";
    }
  }
}
function groundNotes() {
  const { up, down } = flights, sites = ids.filter(id => up.has(id) || down.has(id)), ways = groundWays();
  if (!sites.length) return;
  const text = ways.map(([, , way]) => way === "land" ? "land on the ground" : "take off from the ground");
  note(`Trips ${listed(text)}, by way of those orbits. Each flight between ground and orbit is for a ship without stages${down.size ? ", with a heat shield where there is air" : ""}.`);
  const none = ids.filter(id => !sites.includes(id));
  if (none.length) note(`There is no ground to use at ${listed(none.map(id => id === "sun" ? "the Sun" : names[id]))}, so trips there stay in space.`);
  for (const [m, , way] of ways) {
    const weak = sites.filter(id => m.get(id) == null);
    if (weak.length) note(`${num(query.accel_g)} g is too weak to ${way === "land" ? "land on" : "take off from"} ${listed(weak.map(id => names[id]))}, so trips ${way === "land" ? "to" : "from"} there are missing.`, true);
  }
}
function note(text, warn) { add($("notes"), "p", text, warn ? "warn" : ""); }

function table() {
  const t = $("table");
  t.replaceChildren();
  const known = ids.flatMap(a => ids.map(b => a === b ? null : oneWay(a, b))).filter(x => x != null);
  const top = Math.max(0, ...known), [unit, per] = isDv() ? ["km/s", 1] : top < 0.5 ? ["minutes", 1 / 1440] : top < 2 ? ["hours", 1 / 24] : top < 3000 ? ["days", 1] : ["years", 365.25];
  $("table-title").textContent = `${isDv() ? "Minimum delta-v" : "Travel times"} in ${unit}, from each row to each column. Pick one to see its route.`;
  const head = add(add(t, "thead"), "tr"), body = add(t, "tbody");
  add(head, "td");
  for (const b of ids) add(head, "th", names[b], b === center ? "center" : "").scope = "col";
  for (const a of ids) {
    const tr = add(body, "tr", null, a === center ? "center" : "");
    add(tr, "th", names[a]).scope = "row";
    for (const b of ids) {
      const v = a === b ? null : oneWay(a, b);
      if (v == null) { add(tr, "td", a === b ? "" : trips.has(key(a, b)) ? "none" : "…", "none"); continue; }
      if (isDv()) {
        const cell = add(add(tr, "td"), "button", num(v / per));
        cell.type = "button";
        cell.title = route(trips.get(key(a, b)).trip);
        cell.onfocus = cell.onpointerenter = () => showTrip(a, b);
        cell.onblur = cell.onpointerleave = tellPair;
        cell.onclick = () => showRoute(a, b);
        continue;
      }
      const open = add(add(tr, "td"), "button", num(v / per));
      open.type = "button";
      open.title = `Show the route from ${names[a]} to ${names[b]}`;
      open.onclick = () => showRoute(a, b);
    }
  }
}

// ---- start ----

const isMain = id => id === "sun" || !!catalog.bodies.find(b => b.id === id)?.major;
const isDistant = id => !!catalog.distant?.some(b => b.id === id);

/** Times count or errors weigh differently: the trips stand, but every map is fitted again. */
async function recount(keepView = false) {
  if (!query) return;
  address();
  if (single) {
    ({ trips, sky } = single);
    single.drawn = fitted();
    await strip.refit();
    if (!keepView || !drawn?.film) return;
    if (touched) { view.x = view.y = 0; draw(); } else showAll();
  } else refit(keepView);
}

/** Settings without the ground at the ends: the same trips serve with it and without. */
const inSpace = ({ from_surface, to_surface, typical, ...q }) => q;
/** That the trips shown start or end on the ground, in a title */
const onGround = ({ from_surface, to_surface }) => from_surface ? to_surface ? ", surface to surface" : ", with takeoff" : to_surface ? ", with landing" : "";

/** How long an animation of n maps takes, if that is long. */
function pace(q, n) {
  if (!q.flybys) return "";
  const kept = " Finished trips are kept in this browser, so after a reload or a crash Animate goes on from there.";
  if (q.may_wait !== false) return " With flybys, each can take a minute or more." + kept;
  if (!everyPair()) return " With flybys, each takes several seconds. It goes on while you use other tabs.";
  const hours = n * ids.length * (ids.length - 1) * PAIR_SECONDS * (q.flyby_burn_km_s > 1 ? 2 : 1) / 4 / 3600;
  return ` With flybys for every pair that takes about ${hours < 1.5 ? `${Math.max(1, Math.round(60 * hours))} minutes` : `${Math.round(hours)} hours`} on a four-core computer.${kept}`;
}

/** An animation needs the solver, so the map in view waits for its flybys. */
function begin() {
  if (!request) return;
  request.abort();
  request = null;
  looking = false; cut = true;
  $("progress").hidden = true;
  status("This map has no flybys yet. They come once you close the animation.");
}

function listen() {
  $("by").addEventListener("change", () => {
    // the trips so far have no size of the other kind
    strip.reset();
    request?.abort();
    trips = new Map(); drawn = query = null;
    for (const id of ["answer", "from", "notes", "table"]) $(id).replaceChildren();
    setBy($("by").value);
    showAll();
    changed();
  });
  for (const id of ["leave-now", "exact", "flybys"]) $(id).addEventListener("change", refresh);
  for (const id of ["date", "may-wait", "flybys", "leave-now", "patience", "flyby-burn", "every-pair", "typical"]) $(id).addEventListener("change", () => changed());
  for (const id of ["count", "cost", "exact", "ways"]) $(id).addEventListener("change", () => {
    // which trips get flybys may have changed
    if ((id === "exact" || id === "ways") && atOnce() && $("flybys").checked && !everyPair()) changed(); else recount();
  });
  for (const id of Object.keys(FIELDS)) {
    const slide = $(id + "-slide");
    slide.addEventListener("input", () => { $(id).value = num(+(10 ** slide.value).toPrecision(3)); changed(700); });
    $(id).addEventListener("input", () => {
      const v = parseFloat($(id).value.replace(/,/g, ""));
      if (v > 0) slide.value = Math.log10(v);
      changed(900);
    });
  }
  $("bodies").addEventListener("change", () => changed(400));
  const tick = on => { for (const id of everyone) $("show-" + id).checked = on(id); changed(); };
  $("main-bodies").onclick = () => tick(isMain);
  $("all-bodies").onclick = () => tick(id => !isDistant(id));
  $("controls").addEventListener("submit", e => { e.preventDefault(); changed(); });
  $("zoom-in").onclick = () => zoom(1.6);
  $("zoom-out").onclick = () => zoom(1 / 1.6);
  $("fit").onclick = showAll;
  $("inner").onclick = () => { frame(INNER); touched = true; draw(); };

  const svg = $("plane"), fingers = new Map(), under = e => e.target.closest("[data-id]")?.dataset.id;
  let pressed = null;        // the animation redraws bodies all the time, so a press is matched by id, not element
  svg.addEventListener("pointerover", e => { if (under(e)) readout(under(e)); });
  svg.addEventListener("wheel", e => { e.preventDefault(); zoom(Math.exp(-e.deltaY * 0.0015), e.offsetX, e.offsetY); }, { passive: false });
  svg.addEventListener("pointerdown", e => { fingers.set(e.pointerId, [e.clientX, e.clientY]); moved = 0; pressed = under(e); });
  svg.addEventListener("pointerup", () => { if (moved < 4) { if (pressed) choose(pressed); else readout(null); } pressed = null; });
  addEventListener("pointermove", e => {
    const was = fingers.get(e.pointerId);
    if (!was) return;
    const now = [e.clientX, e.clientY], dx = now[0] - was[0], dy = now[1] - was[1];
    moved += Math.hypot(dx, dy);
    if (moved < 4) return;
    const other = [...fingers].find(([id]) => id !== e.pointerId)?.[1];
    fingers.set(e.pointerId, now);
    view.x -= dx / view.scale / fingers.size;
    view.y += dy / view.scale / fingers.size;
    touched = true;
    if (other) {
      const box = svg.getBoundingClientRect(), span = p => Math.hypot(p[0] - other[0], p[1] - other[1]);
      zoom(span(now) / Math.max(1, span(was)), (now[0] + other[0]) / 2 - box.left, (now[1] + other[1]) / 2 - box.top);
    } else draw();
  });
  for (const k of ["pointerup", "pointercancel"]) addEventListener(k, e => fingers.delete(e.pointerId));
  new ResizeObserver(() => touched ? draw() : showAll()).observe(svg);
}

function fromAddress() {
  const now = new Date(), pad = n => String(n).padStart(2, "0"), p = new URLSearchParams(location.hash.slice(1));
  const q = { may_wait: p.get("may_wait") !== "false", flybys: p.get("flybys") !== "false", low_orbits: p.get("low_orbits") === "true",
    date: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}` };
  // links from before there was a choice without a deadline have by=dv and the days
  const dv = catalog.limits.within_days && ["dv", "deadline"].includes(p.get("by"));
  setBy(!dv ? "time" : p.get("by") === "deadline" || p.get("within_days") ? "deadline" : "dv");
  if (/^\d{4}-\d\d-\d\d$/.test(p.get("date"))) q.date = p.get("date");
  for (const id of ["count", "cost", "ways"]) if ([...$(id).options].some(o => o.value === p.get(id))) $(id).value = p.get(id);
  const ticked = p.get("bodies")?.split(",").filter(id => names[id]);
  for (const id of everyone) $("show-" + id).checked = ticked?.length ? ticked.includes(id) : isMain(id);
  for (const id of ["span", "every"]) if ([...$(id).options].some(o => o.value === p.get(id))) $(id).value = p.get(id);
  if (names[p.get("center")]) chosen = p.get("center");
  $("exact").checked = p.get("exact") === "true";
  for (const [id, name] of [["patience", "flyby_patience"], ["flyby-burn", "flyby_burn_km_s"]]) if ([...$(id).options].some(o => o.value === p.get(name))) $(id).value = p.get(name);
  $("every-pair").checked = p.get("every_pair") === "true";
  $("leave-now").checked = isDv() && !q.may_wait;
  $("flybys").checked = q.flybys;
  $("typical").checked = p.get("typical") === "true";
  refresh();
  setCenter(null);
  $("date").value = q.date;
  $("may-wait").checked = q.may_wait;
  orbiting.fill(p);
  for (const [id, { key, per, start }] of Object.entries(FIELDS)) {
    const v = (+p.get(key) > 0 ? +p.get(key) : start) / per;
    $(id).value = num(v); $(id + "-slide").value = Math.log10(v);
  }
}

try {
  catalog = await getJSON("/api/catalog");
  const list = [...(catalog.sun_orbit_au ? [{ id: "sun", name: "Sun", group: "planet" }] : []), ...placesOf(catalog)];
  names = Object.fromEntries(list.map(b => [b.id, b.name]));
  everyone = list.map(b => b.id);
  const groups = { ...GROUPS_OF_PLACES, ...(catalog.sun_orbit_au && { planet: "Sun and planets" }) };
  for (const [g, title] of Object.entries(groups)) {
    if (!list.some(b => b.group === g)) continue;
    add($("bodies"), "h2", title);
    for (const b of list) if (b.group === g) {
      const label = add($("bodies"), "label"), box = add(label, "input");
      box.type = "checkbox"; box.id = "show-" + b.id;
      add(label, "span", b.name);
    }
  }
  orbiting = new Orbits($("orbit-options"), catalog, { shown: picked, surfaces: isDv, changed });
  [$("date").min, $("date").max] = catalog.limits.date;
  $("by").parentElement.hidden = !catalog.limits.within_days;       // a solver that can't do it
  for (const [id, f] of Object.entries(FIELDS)) if (catalog.limits[f.key]) fitSlider($(id + "-slide"), limits(f));
  store = new Store(catalog.build);
  fromAddress();
  strip = filmStrip({
    names, last: catalog.limits.date[1], parallel: PARALLEL, place, windows: launchWindows, show: showFilm, close: closeFilm, openWindow: w => showRoute(...w.ends),
    now: () => query && (!request || looking) ? { q: inSpace(query), ids, cost: $("cost").value, exact: exact(), size: sizeOf } : null,
    kindOf: (q, a, b) => mayPass(q, a, b) ? "flybys" : "",
    solve: (q, a, b, signal) => solvePair({ ...q, flybys: mayPass(q, a, b) }, a, b, signal),
    recall: jobs => jobs.length && jobs[0][0].within_days && jobs[0][0].flybys ? store.recall(jobs.map(([q, a, b]) => lasting({ ...q, flybys: mayPass(q, a, b) }, a, b) ?? "")) : [],
    pace, begin, ended() { if (cut) changed(); },
    title: () => !isDv() ? `Travel time on ${num(query.dv_km_s)} km/s, ${num(query.accel_g)} g`
      : `Minimum delta-v${atOnce() ? { out: ` from ${names[center]}`, back: ` to ${names[center]}`, both: "" }[ways()] + ", leaving on the date" : ""}${query.typical ? ", typical case" : ""}${onGround(query)}`,
    scale: () => $("ring-key").textContent,
    aim: from => (a, b) => target(a, b, from),
    saved: address, say, what: () => isDv() ? "minimum delta-v" : "travel time",
  });
  listen();
  changed();
} catch {
  status("Can't reach the solver. Start the server, then reload this page.", true);
}
