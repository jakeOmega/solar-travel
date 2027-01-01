// Grand tour page: picks the bodies, has tour-search.js find the order, and shows the tour.
import { safeArrival } from "./arrive.js";
import { add, duration, getJSON, lines, list, num } from "./common.js";
import { SkyMap, bodyAt } from "./map.js";
import { Orbits, orbitParams } from "./orbits.js";
import { momentsOf, player } from "./playback.js";
import { fitSlider } from "./sliders.js";
import { Legs, bestOrder, bestShared, inOrder } from "./tour-search.js";

const $ = id => document.getElementById(id);
const DAY_MS = 86400000, MOST_STOPS = 10, LONGEST_STAY = 3650;
const FIELDS = { dv: ["dv_km_s", "Delta-v"], accel: ["accel_g", "Acceleration"] };
const PARALLEL = Math.min(5, navigator.hardwareConcurrency || 4);   // browsers allow 6 connections per server
const map = new SkyMap($("map"));
let catalog, orbiting, names, major;
let query, shown = null, day = 0, request = null;

const typed = id => parseFloat($(id).value.replace(/,/g, ""));
const exact = x => x.toLocaleString("en", { maximumSignificantDigits: 6 });
const when = d => new Date(Date.parse(query.date) + d * DAY_MS).toLocaleString("en-GB",
  { day: "numeric", month: "short", year: "numeric", timeZone: "UTC", ...(shown?.end < 60 && { hour: "2-digit", minute: "2-digit" }) });
const lastDay = q => (Date.parse(catalog.limits.date[1]) - Date.parse(q.date)) / DAY_MS + 1;
function status(text, error) { $("status").textContent = text; $("status").classList.toggle("error", !!error); }

// ---- inputs ----

function readForm() {
  const q = { start: $("start").value, date: $("date").value, back: $("back").checked, share: $("share").value };
  for (const [id, [key, label]] of Object.entries(FIELDS)) {
    const [lo, hi] = catalog.limits[key], v = typed(id), bad = !(v >= lo && v <= hi);
    $(id).setAttribute("aria-invalid", bad);
    if (bad) return { problem: `${label} must be from ${num(lo)} to ${num(hi)}.` };
    q[key] = v;
  }
  const [from, to] = catalog.limits.date;
  if (!q.date || q.date < from || q.date > to) return { problem: `Pick a date from ${from.slice(0, 4)} to ${to.slice(0, 4)}.` };
  q.stops = catalog.bodies.map(b => b.id).filter(id => id !== q.start && $("visit-" + id).checked);
  if (!q.stops.length) return { problem: "Tick at least one body to visit." };
  if (q.stops.length > MOST_STOPS) return { problem: `Pick up to ${MOST_STOPS} bodies. The number of orders grows too fast beyond that.` };
  q.stays = q.stops.map(id => typed("stay-" + id));
  let wrong = false;
  q.stops.forEach((id, i) => {
    const bad = !(q.stays[i] >= 0 && q.stays[i] <= LONGEST_STAY);
    $("stay-" + id).setAttribute("aria-invalid", bad);
    wrong ||= bad;
  });
  if (wrong) return { problem: `Stays must be from 0 to ${num(LONGEST_STAY)} days.` };
  const amiss = orbiting.read(q);
  return amiss ? { problem: amiss } : { q };
}

let timer;
function changed(delay = 0) {
  clearTimeout(timer);
  $("dv-label").textContent = $("share").value === "leg" ? "Delta-v for each leg" : "Delta-v for the whole tour";
  for (const b of catalog.bodies) $("visit-" + b.id).disabled = b.id === $("start").value;
  timer = setTimeout(() => {
    const { q, problem } = readForm();
    if (!problem) return solve(q);
    request?.abort();
    request = null;
    $("results").classList.add("stale");
    status(problem, true);
  }, delay);
}

function address(q) {
  const { stops, stays, ...rest } = q;
  return new URLSearchParams({ ...rest, stops: stops.map((id, i) => `${id}:${stays[i]}`).join() });
}

// ---- solving ----

/** The soonest trip a tour can count on, or null. */
async function soonest(q, origin, destination, ready, dv, signal) {
  if (ready > lastDay(q)) return null;
  const body = JSON.stringify(orbiting.ask({ ...orbitParams(q), date: q.date, start_day: ready, dv_km_s: dv, accel_g: q.accel_g, may_wait: true }, origin, destination));
  const r = await fetch("/api/trips", { method: "POST", body, signal });
  if (!r.ok) throw new Error((await r.json()).error);
  let best = null, failed = false;
  for await (const { trip, error } of lines(r.body)) {
    if (error) failed = true;
    const day = trip ? safeArrival(trip) : null;
    if (day !== null && (!best || ready + day < best.arrive)) best = { depart: ready + trip.depart_day, arrive: ready + day, trip };
  }
  if (failed && !best) return { failed };
  return best;
}

async function solve(q) {
  request?.abort();
  const mine = request = new AbortController(), signal = mine.signal, begun = performance.now();
  history.replaceState(null, "", "#" + address(q));
  $("to-planner").href = "./#" + new URLSearchParams({ origin: q.start, destination: q.stops[0], date: q.date, dv_km_s: q.dv_km_s, accel_g: q.accel_g, ...orbitParams(q) });
  $("results").classList.add("stale");
  let failed = 0;
  const legs = new Legs(async (a, b, ready, dv) => {
    const found = await soonest(q, a, b, ready, dv, signal);
    if (found?.failed) { failed++; return null; }
    return found && { depart: found.depart, arrive: found.arrive };     // paths would fill the memory; they are asked for again
  });
  const seconds = () => Math.round((performance.now() - begun) / 1000);
  let sofar = null, drawing = Promise.resolve();
  const say = () => status(`${sofar ? `Best so far: ${duration(sofar.end)}. Looking for a faster tour` : "Looking for a tour"}. ${num(legs.count, 4)} trips solved, ${seconds()} s.`);
  const clock = setInterval(say, 250);
  say();
  const better = found => {
    sofar = found;
    drawing = drawing.then(async () => { if (found === sofar && !signal.aborted) await present(q, found, signal); });
    drawing.catch(() => {});                     // reported where it is awaited
  };
  try {
    const tour = { start: q.start, stops: q.stops, stays: q.stays, back: q.back, legs, parallel: PARALLEL, last: lastDay(q), least: catalog.limits.dv_km_s[0] };
    const { best, cut } = q.share === "leg" ? await bestOrder(tour, q.dv_km_s, better) : await bestShared(tour, q.dv_km_s, better);
    if (!best && failed && failed === legs.count) throw new Error("no trip could be solved");
    const plain = best && q.share === "leg" && q.stops.length > 1 ? await inOrder(tour, q.dv_km_s) : null;
    await drawing;
    if (signal.aborted) return;
    if (best) Object.assign(shown, { plain }); else await present(q, null, signal, cut);
    results(cut);
    status(best ? `${num(legs.count, 4)} trips solved in ${seconds()} s.` : "");
  } catch (e) {
    if (signal.aborted) return;
    mine.abort();
    status(e instanceof TypeError ? "Can't reach the solver. Check that the server is still running, then change any input to try again."
      : `The solve failed: ${e.message}`, true);
  } finally {
    clearInterval(clock);
    if (request === mine) request = null;
  }
}

/** Gets everything needed to draw a tour, then shows it. */
async function present(q, tour, signal) {
  const end = tour?.end ?? 1;
  const [{ orbits }, eph, trips] = await Promise.all([
    getJSON(`/api/orbits?date=${q.date}`, signal),
    getJSON(`/api/ephemeris?date=${q.date}&days=${Math.min(120000, Math.max(1, end))}`, signal),
    Promise.all((tour?.legs ?? []).map(async l => (await soonest(q, l.from, l.to, l.ready, l.dv, signal)).trip)),
  ]);
  if (signal.aborted) return;
  query = q;
  stop();
  shown = tour && { ...tour, legs: tour.legs.map((l, i) => ({ ...l, trip: trips[i] })) };
  const places = [q.start, ...q.stops];
  map.showMoons(catalog, q.date);
  map.scene = { orbits, eph, trip: shown && join(shown, eph), day: 0, names, major, origin: q.start, destination: tour?.legs.at(-1).to ?? q.stops[0], stops: places };
  map.fit();
  $("timebox").hidden = !tour;
  $("time").max = end;
  $("results").classList.remove("stale");
  results();
  chart();
  setDay(0);
}

/** One path for the whole tour. While the ship waits or stays, it moves with the body, and `thrust` is null. */
function join(tour, eph) {
  const path = { day: [], pos: [], speed_km_s: [], thrust: [] }, events = [];
  const rest = (body, from, to) => {
    const steps = Math.max(1, Math.ceil(4 * (to - from) / eph.bodies[body].step));
    for (let i = 0; i <= steps; i++) {
      const d = from + (to - from) * i / steps;
      if (path.day.length) path.thrust.push(null);
      path.day.push(d); path.pos.push(bodyAt(eph, body, d)); path.speed_km_s.push(0);
    }
  };
  tour.legs.forEach((leg, i) => {
    const p = leg.trip.path;
    rest(leg.from, leg.ready, leg.depart);
    path.thrust.push(null, ...p.thrust);
    p.day.forEach(d => path.day.push(leg.ready + d));
    path.pos.push(...p.pos); path.speed_km_s.push(...p.speed_km_s);
    rest(leg.to, leg.arrive, leg.arrive + leg.stay);
    events.push({ type: "arrive", body: leg.to, day: leg.arrive, label: i < query.stops.length ? `${i + 1}. ${names[leg.to]}` : `Back at ${names[leg.to]}` });
  });
  return { path, events, depart_day: 0, arrive_day: tour.end };
}

// ---- results ----


function results(cut = []) {
  for (const id of ["answer", "log", "notes"]) $(id).replaceChildren();
  const t = shown, q = query, count = q.stops.length, whole = q.share === "tour";
  const bodies = count === 1 ? names[q.stops[0]] : `${count} bodies`;
  if (!t) {
    add($("answer"), "p", "No tour found", "big");
    add($("answer"), "p", cut.length ? `No trip to ${list(cut.map(id => names[id]))} was found on this budget. Try a larger one, or leave ${cut.length > 1 ? "them" : "it"} out.`
      : `${names[q.start]} to ${bodies}. Try a larger budget, an earlier date or fewer bodies.`, "how");
    note(`Tours have to start their last leg by the end of ${catalog.limits.date[1].slice(0, 4)}.`);
    return;
  }
  const under = t.legs.reduce((s, l) => s + l.arrive - l.depart, 0), stays = t.legs.reduce((s, l) => s + l.stay, 0);
  add($("answer"), "p", duration(t.end), "big");
  add($("answer"), "p", `${names[q.start]} to ${bodies}${q.back ? " and back" : `, ending at ${names[t.legs.at(-1).to]}`}.`, "how");
  const dl = add($("answer"), "dl"), row = (a, b) => { add(dl, "dt", a); add(dl, "dd", b); };
  row("Under way", duration(under));
  row("Staying", stays ? duration(stays) : "None");
  const waits = t.end - under - stays;
  row("Waiting to leave", waits > 0.04 ? duration(waits) : "None");
  row("Finish", when(t.end));
  row(whole ? "Delta-v used" : "Delta-v used in all", `${num(t.legs.reduce((s, l) => s + l.trip.dv_used_km_s, 0))} km/s`);
  if (t.plain && t.plain.end > t.end * 1.0005) row("In order from the Sun", `${duration(t.plain.end)}`);

  add($("log"), "h2", "Best order found");
  const ol = add($("log"), "ol");
  t.legs.forEach((l, i) => {
    const li = add(ol, "li"), b = add(li, "button");
    b.type = "button";
    const home = q.back && i === t.legs.length - 1;
    add(b, "span", home ? `Back to ${names[l.to]}` : `${i + 1}. ${names[l.to]}`);
    const via = l.trip.via.length ? `, by way of ${list(l.trip.via.map(x => names[x]))}` : "";
    add(b, "small", `Arrive ${when(l.arrive)}, after ${duration(l.arrive - l.depart)}${via}`);
    if (l.depart - l.ready > 0.5) add(b, "small", `Waits ${duration(l.depart - l.ready)} at ${names[l.from]} first`);
    if (whole) add(b, "small", `Gets ${num(l.dv)} km/s of the budget`);
    b.onclick = () => { stop(); setDay(l.arrive); };
    const a = add(li, "a", "Open in the planner");
    a.href = "./#" + new URLSearchParams({ origin: l.from, destination: l.to, dv_km_s: l.dv, accel_g: q.accel_g, may_wait: true, ...orbitParams(q),
      date: new Date(Date.parse(q.date) + l.ready * DAY_MS).toISOString().slice(0, 10) });
  });

  const near = t.legs.filter(l => l.trip.inside_sun_limit), rough = t.legs.filter(l => l.trip.model === "estimate");
  if (near.length) note(`The way to ${list(near.map(l => names[l.to]))} passes inside the ${catalog.sun_min_au} AU limit around the Sun. The solver could not bend it further out.`, true);
  if (rough.length) note(`The precise solve failed for the way to ${list(rough.map(l => names[l.to]))}, so that leg is an estimate.`, true);
  note(whole ? "How to split the budget depends on the order, and the other way around. This improves both step by step, so a slightly faster tour may exist."
    : "Every order was compared, or ruled out because it couldn't be faster. That rests on the solver's trips and on no leg being over 10% quicker than the quickest seen for it.");
  note(whole ? "The acceleration limit stays the same through the tour, although a real ship would get lighter." : "Each leg gets the full budget, as if the ship refuels at every stop.");
  note("The tour ends when the last stay is over, or on returning to the start.");
  for (const [text, warn] of orbiting.notes(q, [q.start, ...q.stops])) note(text, warn);
}
function note(text, warn) { add($("notes"), "p", text, warn ? "warn" : ""); }

// ---- timeline ----

const NS = "http://www.w3.org/2000/svg", LEFT = 86, RIGHT = 12, ROW = 15;
const sx = d => LEFT + ($("chart").clientWidth - LEFT - RIGHT) * d / shown.end;

function chart() {
  const svg = $("chart");
  svg.replaceChildren();
  if (!shown || !svg.clientWidth) return;
  const H = shown.legs.length * ROW + 20;
  svg.style.height = H + "px";
  const make = (tag, attrs, text) => {
    const e = document.createElementNS(NS, tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    if (text != null) e.textContent = text;
    svg.append(e);
  };
  const [unit, per] = shown.end < 2 ? ["hours", 1 / 24] : shown.end < 1000 ? ["days", 1] : ["years", 365.25], most = shown.end / per;
  const ten = 10 ** Math.floor(Math.log10(most / 4)), step = [1, 2, 2.5, 5, 10].map(k => k * ten).find(k => k >= most * 70 / (svg.clientWidth - LEFT));
  for (let v = 0; v <= most; v += step) {
    const x = sx(v * per), last = v + step > most;
    make("line", { x1: x, x2: x, y1: 0, y2: H - 18, stroke: "var(--line)" });
    make("text", { x, y: H - 5, "text-anchor": x > svg.clientWidth - 50 ? "end" : v ? "middle" : "start" }, num(+v.toPrecision(10)) + (last ? ` ${unit}` : ""));
  }
  shown.legs.forEach((l, i) => {
    const y = i * ROW, bar = (cls, from, to, h) => {
      if (to > from) make("rect", { class: cls, x: sx(from), y: y + (ROW - h) / 2, width: Math.max(1, sx(to) - sx(from)), height: h });
    };
    make("text", { x: LEFT - 8, y: y + 11, "text-anchor": "end", class: "name" }, names[l.to]);
    bar("wait", l.ready, l.depart, 4);
    bar("under", l.depart, l.arrive, 9);
    bar("stay", l.arrive, l.arrive + l.stay, 9);
  });
  make("line", { id: "cursor", y1: 0, y2: H - 18, stroke: "var(--ink)" });
  moveCursor();
}
function moveCursor() {
  const c = document.getElementById("cursor");
  if (c) { c.setAttribute("x1", sx(day)); c.setAttribute("x2", sx(day)); }
}

// ---- time ----

function setDay(d) {
  day = d;
  if (!map.scene) return;
  map.scene.day = d;
  map.draw();
  $("time").value = d;
  moveCursor();
  const box = $("readout");
  box.replaceChildren();
  if (!shown) return;
  const i = Math.max(0, shown.legs.findLastIndex(l => l.ready <= d)), l = shown.legs[i];
  add(box, "b", when(d));
  $("time").setAttribute("aria-valuetext", when(d));
  const staying = shown.legs.find(x => d >= x.arrive && d < x.arrive + x.stay) ?? (d >= shown.end && shown.legs.at(-1));
  add(box, "span", staying ? `At ${names[staying.to]}` : d < l.depart ? `Waiting at ${names[l.from]}` : `${names[l.from]} to ${names[l.to]}`);
  [...$("log").querySelectorAll("li")].forEach((li, k) => li.setAttribute("aria-current", k === (staying ? shown.legs.indexOf(staying) : i)));
}

const PLAY_MS = 20000;
const { stop } = player({
  button: $("play"), near: "stops, flybys and burns",
  length: () => shown ? PLAY_MS : 0,
  at: () => day / shown.end * PLAY_MS, go: ms => setDay(ms >= PLAY_MS ? shown.end : ms / PLAY_MS * shown.end),
  moments: () => shown.legs.flatMap(l => momentsOf(l.trip).map(d => (l.ready + d) / shown.end * PLAY_MS)),
});

// ---- start ----

function listen() {
  for (const id of ["start", "date", "share", "back"]) $(id).addEventListener("change", () => changed());
  for (const id of Object.keys(FIELDS)) {
    $(id + "-slide").addEventListener("input", () => {
      $(id).value = num(+(10 ** $(id + "-slide").value).toPrecision(3));
      changed(500);
    });
    $(id).addEventListener("input", () => {
      if (typed(id) > 0) $(id + "-slide").value = Math.log10(typed(id));
      changed(700);
    });
  }
  $("stops").addEventListener("input", e => {
    if (e.target.id === "all-stays") for (const b of catalog.bodies) $("stay-" + b.id).value = e.target.value;
    changed(800);                                // several boxes are often changed in a row
  });
  const tick = want => () => { for (const b of catalog.bodies) $("visit-" + b.id).checked = want(b); changed(); };
  $("planets").onclick = tick(b => b.group === "planet");
  $("none").onclick = tick(() => false);
  $("controls").addEventListener("submit", e => { e.preventDefault(); changed(); });
  $("zoom-in").onclick = () => map.zoom(1.6);
  $("zoom-out").onclick = () => map.zoom(1 / 1.6);
  $("fit").onclick = () => map.fit();
  $("inner").onclick = () => {
    Object.assign(map.view, { x: 0, y: 0, scale: Math.min($("map").clientWidth, $("map").clientHeight) / 3.7 });
    map.touched = true;
    map.draw();
  };
  $("tilt").onclick = () => {
    map.tilted = !map.tilted;
    $("tilt").setAttribute("aria-pressed", map.tilted);
    map.fit();
  };
  $("time").addEventListener("input", () => { stop(); setDay(+$("time").value); });
  const scrub = e => {
    if (!shown) return;
    stop();
    setDay(shown.end * Math.min(1, Math.max(0, (e.offsetX - LEFT) / ($("chart").clientWidth - LEFT - RIGHT))));
  };
  $("chart").addEventListener("pointerdown", e => { $("chart").setPointerCapture(e.pointerId); scrub(e); });
  $("chart").addEventListener("pointermove", e => { if (e.buttons) scrub(e); });
  new ResizeObserver(chart).observe($("mapbox"));
}

function fromAddress() {
  const p = new URLSearchParams(location.hash.slice(1)), now = new Date(), pad = n => String(n).padStart(2, "0");
  $("start").value = names[p.get("start")] ? p.get("start") : "earth";
  $("date").value = /^\d{4}-\d\d-\d\d$/.test(p.get("date")) ? p.get("date") : `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  $("back").checked = p.get("back") === "true";
  $("share").value = p.get("share") === "tour" ? "tour" : "leg";
  for (const [id, [key]] of Object.entries(FIELDS)) {
    const v = +p.get(key) > 0 ? +p.get(key) : { dv: 100, accel: 3 }[id];
    $(id).value = exact(v);
    $(id + "-slide").value = Math.log10(v);
  }
  orbiting.fill(p);
  const given = p.has("stops") ? new Map(p.get("stops").split(",").map(s => s.split(":"))) : null;
  for (const b of catalog.bodies) {
    $("visit-" + b.id).checked = given ? given.has(b.id) : b.group === "planet";
    $("stay-" + b.id).value = given?.get(b.id) ?? "30";
  }
}

try {
  catalog = await getJSON("/api/catalog");
  names = Object.fromEntries(catalog.bodies.map(b => [b.id, b.name]));
  major = new Set(catalog.bodies.filter(b => b.major).map(b => b.id));
  for (const [g, label] of Object.entries({ planet: "Planets", dwarf: "Dwarf planets and candidates", asteroid: "Asteroids" })) {
    const box = add($("start"), "optgroup");
    box.label = label;
    add($("stops"), "h2", label);
    for (const b of catalog.bodies) if (b.group === g) {
      box.append(new Option(b.name, b.id));
      const row = add($("stops"), "div", null, "stop"), tick = add(row, "label"), check = add(tick, "input");
      check.type = "checkbox"; check.id = "visit-" + b.id;
      tick.append(b.name);
      const days = add(row, "span", null, "days"), box2 = add(days, "input");
      box2.id = "stay-" + b.id; box2.inputMode = "decimal"; box2.autocomplete = "off";
      box2.setAttribute("aria-label", `Days to stay at ${b.name}`);
      days.append(" days");
    }
  }
  [$("date").min, $("date").max] = catalog.limits.date;
  for (const [id, [key]] of Object.entries(FIELDS)) fitSlider($(id + "-slide"), catalog.limits[key]);
  orbiting = new Orbits($("orbit-options"), catalog, { stops: true, shown: () => catalog.bodies.map(b => b.id).filter(id => id === $("start").value || $("visit-" + id).checked), changed });
  listen();
  fromAddress();
  changed();
} catch (e) {
  status("Can't reach the solver. Start the server, then reload this page.", true);
}
