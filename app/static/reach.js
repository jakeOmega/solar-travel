// Reachability map: finds the earliest arrival at every body for one ship, then shows who is within reach at any time.
import { add, duration, getJSON, lines, list, num } from "./common.js";
import { DRIVES, GROUPS, aboutDrive } from "./drives.js";
import { SkyMap, bodyAt, locate } from "./map.js";
import { Orbits, arrivalSpeed, orbitParams, passes } from "./orbits.js";
import { player } from "./playback.js";
import { abilities, marks, soonest, squeeze, timeScale } from "./reachable.js";
import { fitSlider } from "./sliders.js";

const $ = id => document.getElementById(id);
const css = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const DAY_MS = 86400000, PLAY_MS = 14000, LONGEST = 120000;       // LONGEST: days of positions a backend gives
const PARALLEL = Math.min(5, navigator.hardwareConcurrency || 4);   // browsers allow 6 connections per server
const NUMBERS = { dv: ["dv_km_s", "Delta-v"], accel: ["accel_g", "Acceleration"] };
const SHIP = {
  isp: ["isp_s", "Specific impulse"], thrust: ["thrust_n", "Thrust"], dry: ["dry_t", "Payload mass"],
  ratio: ["propellant_ratio", "Propellant to payload"],
};
const SLIDERS = ["dv", "accel", "ratio"];

let catalog, orbiting, names, major;
let query, found = new Map(), orbits, eph, scale = null, request = null;   // found: body to { trip, rough, error }
let day = 0, wanted = null, picked = null;    // wanted: the day last asked for, kept while ships change

// ---- text ----

const when = (d, fine) => new Date(Date.parse(query.date + "T00:00Z") + d * DAY_MS).toLocaleString("en-GB",
  { day: "numeric", month: "short", year: "numeric", timeZone: "UTC", ...(fine && { hour: "2-digit", minute: "2-digit" }) });
const exact = x => x.toLocaleString("en", { maximumSignificantDigits: 6 });
const tick = d => d < 365 ? duration(d) : `${num(d / 365.25)} year${d < 366 ? "" : "s"}`;
const fine = () => scale.end < 60;                 // when hours matter
function how(t) {
  if (t.kind === "flyby") return `Flies by ${list(t.via.map(b => names[b]))}`;
  if (t.kind === "midcourse") return "Extra burn on the way";
  return "Direct";
}

// ---- the map ----

class ReachMap extends SkyMap {
  squeezed = true;

  flat(p) { return super.flat(this.squeezed ? squeeze(p) : p); }

  fit() {
    const s = this.scene, w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    if (!s || !w) return;
    const pts = [[0, 0, 0], ...[...s.major].flatMap(id => s.orbits[id])];
    for (const id in s.names) for (const d of [0, s.end]) pts.push(bodyAt(s.eph, id, d));
    const flat = pts.map(p => this.flat(p)), side = k => Math.max(...flat.map(p => Math.abs(p[k])));
    const scale = Math.min((w / 2 - Math.min(80, w * 0.12)) / side(0), (h / 2 - 42) / side(1));
    this.view = { x: 0, y: -14 / scale, scale };             // a little high, clear of the buttons
    this.touched = false;
    this.draw();
  }

  draw() {
    const c = this.canvas, dpr = devicePixelRatio || 1, s = this.scene;
    this.w = c.clientWidth; this.h = c.clientHeight;
    if (c.width !== Math.round(this.w * dpr) || c.height !== Math.round(this.h * dpr)) {
      c.width = Math.round(this.w * dpr); c.height = Math.round(this.h * dpr);
    }
    const g = c.getContext("2d");
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, this.w, this.h);
    if (!s) return;
    const [ink, soft, orbit, bg, blue] = ["--ink", "--soft", "--orbit", "--bg", "--coast"].map(css);
    const font = getComputedStyle(document.body).fontFamily;
    g.lineJoin = g.lineCap = "round";
    this.labels = [];
    this.spots = {};

    for (const id in s.orbits) if (s.major.has(id) || id === s.origin || id === s.picked) {     // the rest would clutter
      this.line(g, s.orbits[id], id === s.picked ? soft : orbit, 1);
    }
    const sun = this.px([0, 0, 0]);
    this.dot(g, sun, 6, css("--sun"));

    const chosen = s.found.get(s.picked)?.trip;
    if (chosen) {                                              // the whole way, with what is still to come dashed
      g.setLineDash([2, 6]);
      this.line(g, chosen.path.pos, blue, 1.5);
      g.setLineDash([]);
    }
    const ships = [];
    for (const [id, { trip }] of s.found) {
      if (!trip || s.day <= trip.depart_day || (s.day >= trip.arrive_day && id !== s.picked)) continue;
      const { day: days, pos } = trip.path, [i, f] = locate(days, s.day);
      const now = pos[i].map((v, k) => v + f * (pos[i + 1][k] - v));
      this.line(g, [...pos.slice(0, i + 1), now], blue, id === s.picked ? 3 : 1.5);
      if (s.day < trip.arrive_day) ships.push(this.px(now));
    }

    const reached = id => s.found.get(id)?.trip?.arrive_day <= s.day;
    const rank = id => id === s.picked ? 0 : id === s.origin ? 1 : reached(id) ? 2 : 3;
    const order = Object.keys(s.names).sort((a, b) => rank(a) - rank(b));
    for (const id of order) this.spots[id] = this.px(bodyAt(s.eph, id, s.day));
    for (const id of order.toReversed()) {
      const at = this.spots[id];
      if (id === s.origin) this.dot(g, at, 6, ink);
      else if (reached(id)) this.dot(g, at, 6, blue);
      else {
        g.beginPath(); g.arc(...at, 4.5, 0, 7);
        g.fillStyle = bg; g.fill(); g.strokeStyle = soft; g.lineWidth = 1.8; g.stroke();
      }
      if (id === s.picked) { g.beginPath(); g.arc(...at, 10, 0, 7); g.strokeStyle = ink; g.lineWidth = 1.8; g.stroke(); }
    }
    for (const [x, y] of ships) {
      g.beginPath(); g.moveTo(x, y - 6); g.lineTo(x + 5, y + 4); g.lineTo(x - 5, y + 4); g.closePath();
      g.fillStyle = blue; g.fill(); g.strokeStyle = bg; g.lineWidth = 1.2; g.stroke();
    }
    for (const id of order) {
      const strong = rank(id) < 3;
      g.font = `${id === s.picked || id === s.origin ? "600 " : ""}13px ${font}`;
      this.label(g, this.spots[id], s.names[id], strong ? ink : soft, bg, id === s.picked ? 14 : 10);
    }
    g.font = `13px ${font}`;
    this.label(g, sun, "Sun", soft, bg, 10);
    if (!this.squeezed) {                                      // a ruler, just above the key
      g.translate(0, $("key").offsetTop - this.h);
      this.ruler(g, soft);
    }
  }
}
const map = new ReachMap($("map"));

// ---- inputs ----

const typed = id => parseFloat($(id).value.replace(/,/g, ""));
const byNumbers = () => $("ship").value === "numbers";
const chosenDrive = () => DRIVES.find(d => d.id === $("ship").value);
function setBox(id, v, text = exact) {
  $(id).value = text(v);
  if (SLIDERS.includes(id)) $(id + "-slide").value = Math.log10(v);
}

function pickShip() {
  const d = chosenDrive();
  if (d) {
    setBox("isp", d.isp_s); setBox("count", d.engines ?? 1); setBox("thrust", d.thrust_n * (d.engines ?? 1));
  }
  showShip();
  changed();
}

/** Show the boxes this kind of ship needs, and what the ship adds up to. */
function showShip() {
  const d = chosenDrive(), note = $("drive-note"), sum = $("ship-sum");
  $("by-numbers").hidden = !byNumbers();
  $("by-ship").hidden = byNumbers();
  $("count").disabled = !d;
  $("isp").disabled = $("thrust").disabled = !!d;
  note.replaceChildren(); sum.replaceChildren();
  note.hidden = !d;
  if (d) {
    add(note, "b", `${GROUPS[d.group]}.`);
    note.append(aboutDrive(d, typed("count")));
    const a = add(note, "a", "Source");
    a.href = d.source; a.target = "_blank"; a.rel = "noopener";
  }
  const s = Object.fromEntries(Object.entries(SHIP).map(([id, [key]]) => [key, typed(id)])), can = abilities(s);
  if (!(can.dv > 0 && can.start > 0 && isFinite(can.end))) return;
  add(sum, "b", `${num(can.dv)} km/s of delta-v`);
  sum.append(`Starts at ${num(can.start, 2)} g with full tanks and reaches ${num(can.end, 2)} g as they empty.`);
  const engines = d?.engine_t * typed("count");
  if (engines >= s.dry_t) add(sum, "span", `The engine${typed("count") > 1 ? "s weigh" : " weighs"} ${num(engines)} t, as much as the whole payload mass here or more.`, "warn");
}

function readForm() {
  const q = { origin: $("origin").value, date: $("date").value, may_wait: true }, out = {};
  const [fields, limits] = byNumbers() ? [NUMBERS, catalog.limits] : [SHIP, catalog.limits.ship];
  for (const [id, [key, label]] of Object.entries(fields)) {
    const [lo, hi] = limits[key], v = typed(id), bad = !(v >= lo && v <= hi);
    $(id).setAttribute("aria-invalid", bad);
    if (bad) return { problem: `${label} must be from ${num(lo)} to ${num(hi)}.` };
    out[key] = v;
  }
  if (!byNumbers()) {
    const can = abilities(out), [slow, fast] = catalog.limits.dv_km_s, [weak, strong] = catalog.limits.ship.start_g;
    if (can.dv < slow || can.dv > fast) return { problem: `This ship has ${num(can.dv)} km/s of delta-v. The solver covers ${num(slow)} to ${num(fast)}.` };
    if (can.start < weak) return { problem: `This ship starts at only ${num(can.start, 2)} g, too weak for the solver. Give it more thrust, less payload or less propellant.` };
    if (can.start > strong) return { problem: `This ship starts at ${num(can.start)} g. The solver stops at ${num(strong)}.` };
    q.ship = out;
  } else Object.assign(q, out);
  const [from, to] = catalog.limits.date;
  if (!q.date || q.date < from || q.date > to) return { problem: `Pick a date from ${from.slice(0, 4)} to ${to.slice(0, 4)}.` };
  const wrong = orbiting.read(q);
  return wrong ? { problem: wrong } : { q };
}

function status(text, error) { $("status").textContent = text; $("status").classList.toggle("error", !!error); }
function stale(on) { for (const id of ["mapbox", "timebox", "results"]) $(id).classList.toggle("stale", on); }

let timer;
function changed(delay = 0) {
  clearTimeout(timer);
  timer = setTimeout(() => {
    const { q, problem } = readForm();
    if (!problem) return solveAll(q);
    request?.abort();
    stale(true);
    status(problem, true);
  }, delay);
}

// ---- solving ----

async function solveOne(q, destination, signal) {
  const r = await fetch("/api/trips", { method: "POST", body: JSON.stringify(orbiting.ask(q, q.origin, destination)), signal });
  if (!r.ok) throw new Error((await r.json()).error);
  const trips = [];
  let error = null;
  for await (const m of lines(r.body)) {
    if (m.error) error = m.error;
    if (m.trip) trips.push(m.trip);
  }
  return { trip: null, ...soonest(trips), error };
}

async function solveAll(q) {
  request?.abort();
  const mine = request = new AbortController(), signal = mine.signal, start = performance.now();
  const jobs = catalog.bodies.map(b => b.id).filter(id => id !== q.origin), total = jobs.length, answers = new Map();
  stop();
  stale(true);
  let rings, sky = null, putting = false, done = false;
  const seconds = () => (performance.now() - start) / 1000;
  const put = async last => {                      // show what is solved so far
    const latest = Math.max(0, ...[...answers.values()].map(a => a.trip?.arrive_day ?? 0));
    const end = Math.min(LONGEST, latest ? latest * 1.04 : 3652.5);
    if (!sky || sky.days < end) sky = Object.assign(await getJSON(`/api/ephemeris?date=${q.date}&days=${end}`, signal), { days: end });
    signal.throwIfAborted();
    if (done && !last) return;                     // the complete answer is on its way
    query = q; found = new Map(answers); orbits = rings; eph = sky;
    refresh(end, !last);
    stale(false);
  };
  const clock = setInterval(async () => {
    status(`${answers.size} of ${total} bodies solved, ${Math.round(seconds())} s.`
      + (q.ship && abilities(q.ship).start < 0.01 ? " Weak engines can take a few minutes." : ""));
    if (!rings || putting || ![...answers.values()].some(a => a.trip)) return;
    putting = true;
    try { await put(); } catch { /* the main run reports it */ } finally { putting = false; }
  }, 1000);
  status("Solving…");
  try {
    rings = (await getJSON(`/api/orbits?date=${q.date}`, signal)).orbits;
    await Promise.all(Array.from({ length: PARALLEL }, async () => {
      while (jobs.length) {
        const id = jobs.shift();
        answers.set(id, await solveOne(q, id, signal));
      }
    }));
    clearInterval(clock);
    done = true;
    await put(true);
    wanted ??= day;                                // from here on the date holds still while ships change
    status(`Solved for ${total} bodies in ${num(seconds(), 2)} s.`);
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

// ---- results ----

const arrivals = () => [...found].filter(([, a]) => a.trip).map(([id, a]) => ({ id, ...a })).sort((a, b) => a.trip.arrive_day - b.trip.arrive_day);
const others = () => catalog.bodies.filter(b => b.id !== query.origin);

/** New answers: lay time out again, keeping the date in view where the new ship allows it. */
function refresh(end, partial) {
  const list = arrivals();
  scale = timeScale(list[0]?.trip.arrive_day ?? end, end);
  if (!found.has(picked)) picked = null;
  const first = !map.scene;
  map.scene = { orbits, eph, found, names, major, origin: query.origin, picked, day, end };
  if (first || !map.touched) map.fit();
  strip();
  bodyList();
  notes();
  counted = null; solving = partial;
  // to begin with, a time when some are reached and some are not
  setDay(wanted ?? list[Math.floor(list.length / 2)]?.trip.arrive_day ?? 0);
}

function choose(id) {
  picked = picked === id ? null : id;
  map.scene.picked = picked;
  bodyList();
  strip();
  setDay(day);
}

function bodyList() {
  const box = $("bodies"), focus = document.activeElement?.dataset?.id;
  box.replaceChildren();
  const list = arrivals(), known = new Set(list.map(a => a.id));
  for (const { id } of [...list, ...others().filter(b => !known.has(b.id))]) {
    const a = found.get(id), t = a?.trip, li = add(box, "li", null, t ? "" : "none"), b = add(li, "button");
    li.dataset.body = id;
    b.type = "button"; b.dataset.id = id;
    add(b, "i"); add(b, "b", names[id]).style.fontWeight = 500;
    add(b, "span", t ? (a.rough ? "about " : "") + duration(t.arrive_day) : !a ? "solving…" : a.error ? "solve failed" : "no trip found");
    b.setAttribute("aria-expanded", id === picked);
    b.onclick = () => choose(id);
    if (id !== picked) continue;
    const more = add(li, "div", null, "more");
    if (!t) { add(more, "p", a ? "The search found no way there for this ship from this date." : "Still being solved."); continue; }
    add(more, "p", `Within reach on ${when(t.arrive_day, fine())}.`);
    add(more, "p", `${how(t)}, ${duration(t.arrive_day - t.depart_day)} under way${t.depart_day >= 1 ? `, after waiting ${duration(t.depart_day)}` : ""}.`);
    const speeds = arrivalSpeed(t, id, names[id]).slice(0, 2);
    if (speeds.length) add(more, "p", `${speeds.map(([label, text]) => `${label}: ${text}`).join(". ")}.`);
    if (a.rough) add(more, "p", "Burns take up much of this trip, but the search treats them as instant, so the real trip would be slower.");
    if (t.model === "estimate") add(more, "p", "The precise solve failed here, so this is an estimate.");
    if (t.inside_sun_limit) add(more, "p", `This path passes inside the ${catalog.sun_min_au} AU limit around the Sun.`);
    const { ship, ...rest } = query, link = add(more, "a", "Open in the trip planner");
    link.href = "./#" + new URLSearchParams({ ...rest, destination: id, ...ship, ...(ship && chosenDrive() && { drive: chosenDrive().id }) });
    add(more, "span", " · ");
    const go = add(more, "a", "Go to this date");
    go.href = "#";
    go.onclick = e => { e.preventDefault(); stop(); setDay(t.arrive_day, true); };
  }
  if (focus) box.querySelector(`[data-id="${focus}"]`)?.focus();
}

function notes() {
  $("notes").replaceChildren();
  const note = (text, warn) => add($("notes"), "p", text, warn ? "warn" : "");
  const all = [...found.values()], lost = all.filter(a => !a.trip && !a.error).length, failed = all.filter(a => a.error).length;
  if (failed) note(`Solves that stopped with an error: ${failed}. Those bodies may be reachable, or reachable sooner.`, true);
  if (lost) note(`No trip was found to ${lost === 1 ? "one body" : `${lost} bodies`}. The search looks about 15 years ahead, or longer for distant bodies, so a slower way may exist.`, true);
  note("Each body has its own best trip from the start, waiting first if that arrives sooner. They are choices for one ship, not a tour or a fleet.");
  for (const [text, warn] of orbiting.notes(query, passes(query) ? [query.origin] : catalog.bodies.map(b => b.id))) note(text, warn);
}

/** Every arrival on the time scale, named where there is room. */
function strip() {
  const svg = $("arrivals"), W = svg.clientWidth, H = svg.clientHeight;
  svg.replaceChildren(); $("ticks").replaceChildren();
  if (!scale || !W) return;
  const make = (parent, tag, attrs, text) => {
    const e = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    if (text != null) e.textContent = text;
    parent.append(e);
    return e;
  };
  const rows = [0, 0, 0, 0], x = d => 8 + (W - 16) * scale.at(d);      // the slider's thumb stops 8px short of each end
  for (const { id, trip } of arrivals()) {
    const at = x(trip.arrive_day), g = make(svg, "g", { "data-body": id, class: "" });
    g.classList.toggle("picked", id === picked);
    const line = make(g, "line", { x1: at, x2: at, y1: H - 6, y2: H - 6 });
    make(g, "circle", { cx: at, cy: H - 6, r: 4 });
    const text = make(g, "text", { y: 0 }, names[id]), wide = text.getComputedTextLength();
    const left = Math.max(0, Math.min(W - wide, at - wide / 2)), row = rows.findIndex(end => left >= end);
    if (row < 0) { text.remove(); continue; }
    rows[row] = left + wide + 8;
    const y = H - 18 - 17 * row;
    text.setAttribute("x", left); text.setAttribute("y", y);
    line.setAttribute("y1", y + 4);
    g.addEventListener("click", () => choose(id));
  }
  add($("ticks"), "span", "Start").style.left = "0";
  for (const m of marks(scale, 74 / W)) add($("ticks"), "span", tick(m.day), m.at > 1 - 40 / W ? "last" : "").style.left = `${100 * m.at}%`;
}

// ---- time ----

let counted = null, solving = false;      // counted: what the count on the right was last written for
function setDay(d, asked) {
  if (asked) wanted = d;
  day = Math.min(Math.max(0, d), scale.end);
  map.scene.day = day;
  map.draw();
  $("time").value = scale.at(day);
  const now = when(day, fine()), list = arrivals(), reached = list.filter(a => a.trip.arrive_day <= day), next = list[reached.length];
  const box = $("readout");
  box.replaceChildren();
  add(box, "b", now);
  add(box, "span", day > 0 ? `${duration(day)} after the start` : "The start");
  $("time").setAttribute("aria-valuetext", `${now}, ${reached.length} of ${others().length} bodies within reach`);
  const on = new Set(reached.map(a => a.id));
  for (const e of document.querySelectorAll("#bodies li, #arrivals g")) e.classList.toggle("reached", on.has(e.dataset.body));
  if (reached.length !== counted) {
    counted = reached.length;
    $("answer").replaceChildren();
    add($("answer"), "p", `${reached.length} of ${others().length}`, "big");
    add($("answer"), "p", "bodies within reach by then. " + (next ? `Next is ${names[next.id]}, on ${when(next.trip.arrive_day, fine())}.`
      : solving ? "Still solving." : list.length === others().length ? "That is all of them." : list.length ? "No trip was found to the rest." : "The search found no trip for this ship."), "how");
  }
  if (!playback.playing) address();
}

const playback = player({
  button: $("play"), near: "arrivals",
  length: () => scale ? PLAY_MS : 0,
  at: () => scale.at(day) * PLAY_MS, go: ms => setDay(ms >= PLAY_MS ? scale.end : scale.day(ms / PLAY_MS), true), paused: address,
  moments: () => arrivals().map(a => scale.at(a.trip.arrive_day) * PLAY_MS),
});
function stop() {
  const was = playback.playing;
  playback.stop();
  if (was) address();
}

// ---- start ----

let saving;
/** The page as an address, so that it can be bookmarked.  Browsers limit how often it may change. */
function address() {
  clearTimeout(saving);
  const { origin, date, ship, dv_km_s, accel_g } = query, d = ship && chosenDrive();
  const p = new URLSearchParams({ origin, date, ...(ship ?? { dv_km_s, accel_g }), ...(d && { drive: d.id }), ...orbitParams(query) });
  $("to-planner").href = "./#" + p;
  if (wanted !== null) p.set("day", +wanted.toPrecision(5));
  if (picked) p.set("body", picked);
  saving = setTimeout(() => history.replaceState(null, "", "#" + p), 200);
}

function fromAddress() {
  const now = new Date(), pad = n => String(n).padStart(2, "0"), p = new URLSearchParams(location.hash.slice(1));
  const read = (k, other) => +p.get(k) > 0 ? +p.get(k) : other;
  $("origin").value = names[p.get("origin")] ? p.get("origin") : "earth";
  $("date").value = /^\d{4}-\d\d-\d\d$/.test(p.get("date")) ? p.get("date") : `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  setBox("dv", read("dv_km_s", 100)); setBox("accel", read("accel_g", 3));
  const listed = DRIVES.find(d => d.id === p.get("drive")), d = listed ?? DRIVES.find(d => d.id === "nerva"), thrust = read("thrust_n", d.thrust_n);
  setBox("isp", read("isp_s", d.isp_s)); setBox("thrust", thrust); setBox("dry", read("dry_t", d.dry_t)); setBox("ratio", read("propellant_ratio", 2));
  setBox("count", Math.max(1, Math.round(thrust / d.thrust_n)));
  $("ship").value = !p.has("isp_s") || !catalog.limits.ship ? "numbers" : listed ? listed.id : "own";
  orbiting.fill(p);
  if (p.has("day") && +p.get("day") >= 0) wanted = +p.get("day");
  if (names[p.get("body")]) picked = p.get("body");
  showShip();
}

function listen() {
  for (const id of ["origin", "date"]) $(id).addEventListener("change", () => changed());
  $("ship").addEventListener("change", pickShip);
  for (const id of SLIDERS) $(id + "-slide").addEventListener("input", () => {
    $(id).value = num(+(10 ** $(id + "-slide").value).toPrecision(3));
    showShip();
    changed(250);
  });
  for (const id of [...Object.keys(NUMBERS), ...Object.keys(SHIP), "count"]) $(id).addEventListener("input", () => {
    if (SLIDERS.includes(id) && typed(id) > 0) $(id + "-slide").value = Math.log10(typed(id));
    if (id === "count") {
      const n = typed("count"), bad = !(n >= 1 && Number.isInteger(n));
      $("count").setAttribute("aria-invalid", bad);
      if (bad) return;
      setBox("thrust", chosenDrive().thrust_n * n);
    }
    showShip();
    changed(600);
  });
  $("controls").addEventListener("submit", e => { e.preventDefault(); changed(); });
  $("zoom-in").onclick = () => map.zoom(1.6);
  $("zoom-out").onclick = () => map.zoom(1 / 1.6);
  $("fit").onclick = () => map.fit();
  $("true-scale").onclick = () => {
    map.squeezed = !map.squeezed;
    $("squeezed").hidden = !map.squeezed;
    $("true-scale").setAttribute("aria-pressed", !map.squeezed);
    map.fit();
  };
  $("tilt").onclick = () => {
    map.tilted = !map.tilted;
    $("tilt").setAttribute("aria-pressed", map.tilted);
    map.fit();
  };
  $("time").addEventListener("input", () => {
    if (!scale) return;
    const u = +$("time").value;
    stop();
    setDay(scale.day(u), true);
  });
  // a press that doesn't drag picks the nearest body
  let from = null;
  $("map").addEventListener("pointerdown", e => { from = [e.offsetX, e.offsetY]; });
  $("map").addEventListener("click", e => {
    if (!map.spots || !from || Math.hypot(e.offsetX - from[0], e.offsetY - from[1]) > 5) return;
    const near = Object.entries(map.spots).filter(([id]) => id !== query.origin)
      .map(([id, [x, y]]) => [Math.hypot(x - e.offsetX, y - e.offsetY), id]).sort((a, b) => a[0] - b[0])[0];
    if (near?.[0] < 18) choose(near[1]);
  });
  new ResizeObserver(() => { if (scale) { strip(); setDay(day); } }).observe($("arrivals"));
}

try {
  catalog = await getJSON("/api/catalog");
  names = Object.fromEntries(catalog.bodies.map(b => [b.id, b.name]));
  major = new Set(catalog.bodies.filter(b => b.major).map(b => b.id));
  const fill = (select, groups, items) => {
    for (const [g, label] of Object.entries(groups)) {
      const box = add($(select), "optgroup");
      box.label = label;
      for (const i of items) if (i.group === g) box.append(new Option(i.name, i.id));
    }
  };
  fill("origin", { planet: "Planets", dwarf: "Dwarf planets and candidates", asteroid: "Asteroids" }, catalog.bodies);
  [$("date").min, $("date").max] = catalog.limits.date;
  for (const [id, [key]] of Object.entries(NUMBERS)) fitSlider($(id + "-slide"), catalog.limits[key]);
  if (catalog.limits.ship) {
    fill("ship", GROUPS, DRIVES);
    fitSlider($("ratio-slide"), catalog.limits.ship.propellant_ratio);
  } else $("ship").querySelector("[value=own]").remove();      // a backend that only takes delta-v and acceleration
  orbiting = new Orbits($("orbit-options"), catalog, { shown: pass => pass ? [$("origin").value] : catalog.bodies.map(b => b.id), changed });
  listen();
  fromAddress();
  changed();
} catch {
  status("Can't reach the solver. Start the server, then reload this page.", true);
}
