// Launch window chart: solves a grid of departure dates and budgets through /api/trips, coarse first.
import { safeArrival } from "./arrive.js";
import { add, duration, getJSON, lines, num } from "./common.js";
import { SkyMap } from "./map.js";
import { Orbits, arrivalSpeed, orbitParams } from "./orbits.js";
import { fitSlider } from "./sliders.js";
import { bestRows, budgets, dips, passes, suggest } from "./windows.js";

const $ = id => document.getElementById(id);
const DAY_MS = 86400000, COLUMNS = 120, ROWS = 40, SPANS = [1, 2, 3, 4, 5, 7, 10, 20, 50];
const PARALLEL = Math.min(5, navigator.hardwareConcurrency || 4);   // browsers allow 6 connections per server
const PAD = { l: 58, r: 12, t: 6, b: 24 };
const BLUES = ["#cce3fd", "#b6d5f8", "#9dc8f7", "#84b9f3", "#6aabf1", "#519ced", "#338ced", "#257de0", "#2370cd", "#1b64be", "#1757ac", "#0f4a96", "#0e3d7e"]
  .map(c => [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16)));
const dark = matchMedia("(prefers-color-scheme: dark)");

const map = new SkyMap($("map"));
let catalog, orbiting, names, major, own = false;      // own: the person typed a range of budgets or picked a span
let query = null, dates = [], dvs = [], request = null, loading = null;
let days = [], source = [];                  // by column, then row: days under way, and the row whose trip that is
let scale = [1, 2], spot = null, picked = false, over = null, wanted = null, busy = false;

// ---- text ----

const iso = ms => new Date(ms).toISOString().slice(0, 10);
const nice = (text, plus = 0) => new Date(Date.parse(text) + plus * DAY_MS)
  .toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
function status(text, error) { $("status").textContent = text; $("status").classList.toggle("error", !!error); }
const stale = on => { for (const id of ["gridbox", "rowbox", "results"]) $(id).classList.toggle("stale", on); };

// ---- inputs ----

function readForm() {
  const q = { origin: $("origin").value, destination: $("destination").value, date: $("date").value, years: +$("years").value };
  const [low, high] = catalog.limits.dv_km_s;
  for (const [id, key, label, [a, b]] of [["accel", "accel_g", "Acceleration", catalog.limits.accel_g],
    ["lo", "lo", "The lowest delta-v", [low, high]], ["hi", "hi", "The highest delta-v", [low, high]]]) {
    const v = parseFloat($(id).value.replace(/,/g, "")), bad = !(v >= a && v <= b);
    $(id).setAttribute("aria-invalid", bad);
    if (bad) return { problem: `${label} must be from ${num(a)} to ${num(b)}.` };
    q[key] = v;
  }
  const [from, to] = catalog.limits.date;
  if (!q.date || q.date < from || q.date > to) return { problem: `Pick a date from ${from.slice(0, 4)} to ${to.slice(0, 4)}.` };
  if (q.origin === q.destination) return { problem: "Pick two different bodies." };
  const wrong = orbiting.read(q);
  if (wrong) return { problem: wrong };
  if (!(q.hi >= 1.0999 * q.lo)) return { problem: "The highest delta-v must be at least 10% above the lowest." };
  return { q };
}

let timer;
function changed(delay = 0) {
  clearTimeout(timer);
  request?.abort();
  timer = setTimeout(() => {
    const { q, problem } = readForm();
    if (!problem) return solveAll(q);
    $("progress").hidden = true;
    stale(true);
    status(problem, true);
  }, delay);
}

/** For each end, delta-v in km/s from its orbit to a speed far away, if trips start and end in orbits. */
function orbitCosts() {
  const q = {};
  if (orbiting.read(q) || !q.low_orbits) return [];
  return [$("origin").value, $("destination").value].map(id => {
    const { gm_km3_s2: gm, radius_km } = catalog.bodies.find(b => b.id === id), r = radius_km + orbiting.altitude(q, id);
    return v => Math.sqrt(v * v + 2 * gm / r) - Math.sqrt(gm / r);
  });
}

/** Fill in budgets and years that suit the route. */
async function newRoute() {
  $("suggest").hidden = !own;
  if (own || $("origin").value === $("destination").value) return changed();
  request?.abort();
  const route = $("origin").value + $("destination").value;
  try {
    const { orbits } = await getJSON("/api/orbits?date=" + ($("date").value || catalog.limits.date[0]));
    if (own || route !== $("origin").value + $("destination").value) return;
    const s = suggest(orbits[$("origin").value], orbits[$("destination").value], SPANS, catalog.limits.dv_km_s, orbitCosts(), !orbiting.pass.checked);
    $("lo").value = num(s.lo); $("hi").value = num(s.hi); $("years").value = s.years;
    changed();
  } catch (e) { failed(e); }
}

function address() {
  const { origin, destination, date, years, accel_g, lo, hi } = query;
  const at = picked && spot ? { leave: dates[spot[0]], dv_km_s: dvs[spot[1]] } : {};
  history.replaceState(null, "", "#" + new URLSearchParams({ origin, destination, date, years, accel_g, lo, hi, ...orbitParams(query), ...at }));
}

function failed(e) {
  stale(true);
  status(e instanceof TypeError ? "Can't reach the solver. Check that the server is still running, then change any input to try again."
    : `The solve failed: ${e.message}`, true);
}

// ---- solving ----

/** The soonest trip that leaves on the date itself, or null. */
async function solve(q, date, dv_km_s, signal) {
  const ask = orbiting.ask({ ...orbitParams(q), date, dv_km_s, accel_g: q.accel_g, may_wait: false }, q.origin, q.destination);
  const r = await fetch("/api/trips", { method: "POST", signal, body: JSON.stringify(ask) });
  if (!r.ok) throw new Error((await r.json()).error);
  let best = null, soonest = Infinity, error = null;
  for await (const m of lines(r.body)) {
    if (m.error) error = m.error;
    const day = m.trip ? safeArrival(m.trip) : null;       // leaves out trips whose burns are too long to trust
    if (day !== null && day < soonest) { best = m.trip; soonest = day; }
  }
  if (error && !best) throw new Error(error);
  return best;
}

async function solveAll(q) {
  request?.abort();
  loading?.abort();
  const mine = request = new AbortController(), signal = mine.signal, start = performance.now();
  const first = Date.parse(q.date), end = Math.min(first + q.years * 365.25 * DAY_MS, Date.parse(catalog.limits.date[1]));
  const columns = Math.min(COLUMNS, Math.floor((end - first) / DAY_MS) + 1);
  const newDates = Array.from({ length: columns }, (_, i) => iso(first + (columns > 1 ? (end - first) * i / (columns - 1) : 0)));
  const newDvs = budgets(q.lo, q.hi, ROWS), found = newDates.map(() => new Array(newDvs.length));
  const todo = passes(columns, newDvs.length), total = columns * newDvs.length;
  let solved = 0, bad = 0, why, shown = false, painted = 0;
  stale(true);
  $("progress").hidden = false;
  const tell = () => {
    $("progress").value = solved / total;
    const s = Math.round((performance.now() - start) / 1000);
    status(`${num(solved, 4)} of ${num(total, 4)} trips solved${s > 1 ? `, ${s} s` : ""}.`);
  };
  const show = () => {
    if (!shown) {
      query = q; dates = newDates; dvs = newDvs; days = found; spot = over = null; picked = false; shown = true;
      stale(false);
    }
    painted = performance.now();
    refresh();
  };
  busy = true;
  try {
    for (const pass of todo) {
      let next = 0;
      await Promise.all(Array.from({ length: PARALLEL }, async () => {
        while (next < pass.length) {
          const [i, j] = pass[next++];
          try {
            const t = await solve(q, newDates[i], newDvs[j], signal);
            found[i][j] = t ? t.arrive_day - t.depart_day : null;
          } catch (e) {
            if (signal.aborted || e instanceof TypeError) throw e;
            bad++; why = e; found[i][j] = null;            // one failed solve is not the end of the chart
          }
          solved++;
          tell();
          if (shown && performance.now() - painted > 400) show();
        }
      }));
      if (signal.aborted) return;
      if (bad === solved) throw why;
      show();
      choose();
    }
    busy = false;
    choose();
    address();
    status(`All ${num(total, 4)} trips solved in ${num((performance.now() - start) / 1000, 2)} s.` + (bad ? ` ${bad} failed and are shown as no trip.` : ""));
  } catch (e) {
    if (signal.aborted) return;
    mine.abort();
    failed(e);
  } finally {
    if (request === mine) { request = null; busy = false; $("progress").hidden = true; }
  }
}

function refresh() {
  source = days.map(bestRows);
  const all = [];
  days.forEach((column, i) => column.forEach((_, j) => { const d = time(i, j); if (d) all.push(d); }));
  all.sort((a, b) => a - b);
  // the slowest few would use up most of the colors
  if (all.length) scale = [all[0], Math.max(all[Math.floor(0.97 * (all.length - 1))], all[0] * 1.01)];
  draw(); row(); best();
}

/** Days under way for a cell: null for no trip, undefined for not solved yet. */
function time(i, j) {
  if (days[i]?.[j] === undefined) return undefined;
  const k = source[i][j];
  return k < 0 ? null : days[i][k];
}
/** The solved cell that stands for one, while the finer ones are still to come. */
function stand(i, j) {
  for (const s of [1, 2, 4, 8]) if (days[i - i % s]?.[j - j % s] !== undefined) return [i - i % s, j - j % s];
  return null;
}
const line = j => dates.map((_, i) => time(i, j));

// ---- the chosen spot ----

/** Until the person picks a spot, show a good window on a modest budget. */
function choose() {
  if (picked) return;
  if (wanted && !busy) {                         // the spot named in the address
    const i = dates.findIndex(d => d >= wanted.leave), j = dvs.findIndex(v => v >= wanted.dv * 0.9999);
    wanted = null;
    if (i >= 0 && j >= 0) return pick(i, j);
  }
  if (wanted) return;
  let j = 8 * Math.round(0.4 * dvs.length / 8);
  while (j < dvs.length && !line(j).some(d => d)) j += 8;
  if (j >= dvs.length) j = Math.min(j, 8 * Math.floor((dvs.length - 1) / 8));
  const l = line(j), i = l.reduce((b, d, k) => d && !(l[b] <= d) ? k : b, 0);
  if (spot?.[0] !== i || spot?.[1] !== j) go(i, j);
}

function pick(i, j) { picked = true; go(i, j); address(); }

let waiting;
function go(i, j, delay = 0) {
  spot = [i, j];
  draw(); row(); best();
  clearTimeout(waiting);
  waiting = setTimeout(load, delay);
}

async function load() {
  loading?.abort();
  const mine = loading = new AbortController(), signal = mine.signal, [i, j] = spot, q = query;
  $("results").classList.add("stale");
  try {
    let trip = null, dv = dvs[j];
    if (days[i][j] !== undefined) {
      const k = source[i][j];
      if (k >= 0) dv = dvs[k];
      if (k >= 0) trip = await solve(q, dates[i], dv, signal);
    } else {
      trip = await solve(q, dates[i], dv, signal);
    }
    const length = trip ? Math.min(120000, Math.max(1, trip.arrive_day)) : 1;
    const [{ orbits }, eph] = await Promise.all([getJSON(`/api/orbits?date=${dates[i]}`, signal), getJSON(`/api/ephemeris?date=${dates[i]}&days=${length}`, signal)]);
    details(trip, q, dates[i], dvs[j], dv);
    map.showMoons(catalog, dates[i]);
    map.scene = { orbits, eph, trip, day: 0, names, major, origin: q.origin, destination: q.destination };
    map.fit();
    $("results").classList.remove("stale");
  } catch (e) {
    if (!signal.aborted) failed(e);
  }
}

function details(t, q, date, budget, dv) {
  const box = $("answer"), route = `${names[q.origin]} to ${names[q.destination]}`;
  box.replaceChildren(); $("notes").replaceChildren();
  $("open").href = "./#" + new URLSearchParams({ origin: q.origin, destination: q.destination, date, dv_km_s: dv, accel_g: q.accel_g, may_wait: false, ...orbitParams(q) });
  $("open").hidden = !t;
  add(box, "p", t ? duration(t.arrive_day - t.depart_day) : "No trip found", "big");
  if (!t) {
    add(box, "p", `${route}, leaving ${nice(date)} on ${num(budget)} km/s.`, "how");
    note("Pick a spot higher up, or in a part of the chart with color.");
  } else {
    add(box, "p", `${route}. ${t.kind === "midcourse" ? "Extra burn on the way" : "Direct"}.`, "how");
    const dl = add(box, "dl"), put = (a, b) => { add(dl, "dt", a); add(dl, "dd", b); };
    put("Leave", nice(date));
    put("Arrive", nice(date, t.arrive_day));
    put("Delta-v used", `${num(t.dv_used_km_s)} of ${num(budget)} km/s`);
    for (const [label, text] of arrivalSpeed(t, q.destination, names[q.destination]).slice(0, 2)) put(label, text);
    put("Top speed", `${num(t.peak_speed_km_s)} km/s`);
    if (dv !== budget) note(`This trip was found with a budget of ${num(dv)} km/s. The search did no better with ${num(budget)}, so the planner opens with ${num(dv)}.`);
    if (t.inside_sun_limit) note(`This path passes ${num(t.sun_min_au, 2)} AU from the Sun, inside the ${catalog.sun_min_au} AU limit.`, true);
    if (t.model === "estimate") note("The precise solve failed here, so this is an estimate.", true);
    for (const [text, warn] of orbiting.notes(q, [q.origin, q.destination])) note(text, warn);
  }
  note("Each spot is a trip that leaves on that date, direct or with one extra burn on the way. Flybys are not searched here. They can beat these trips on small budgets, so try the planner with waiting allowed.");
}
function note(text, warn) { add($("notes"), "p", text, warn ? "warn" : ""); }

/** The launch windows for the chosen budget, as a list. */
function best() {
  const box = $("best");
  if (!spot) return box.replaceChildren();
  const had = [...box.querySelectorAll("button")].indexOf(document.activeElement);
  box.replaceChildren();
  const j = rowOf(spot[1]), l = line(j), cols = dates.map((_, i) => i).filter(i => l[i] !== undefined);
  let found = dips(cols.map(i => l[i])).map(k => cols[k]);
  // a time still falling as the chart ends isn't a window yet
  if (found.length > 1) found = found.filter(i => i !== cols.at(-1));
  add(box, "h2", `Best departure dates on ${num(dvs[j])} km/s`);
  if (!found.length) return add(box, "p", "No trips on this budget.", "how");
  // keep the quickest when there are many, still in order of date
  const keep = new Set([...found].sort((a, b) => l[a] - l[b]).slice(0, 8));
  for (const i of found) if (keep.has(i)) {
    const b = add(box, "button");
    b.type = "button";
    b.setAttribute("aria-pressed", i === spot[0]);
    add(b, "span", nice(dates[i])); add(b, "span", duration(l[i]));
    b.onclick = () => pick(i, j);
  }
  if (had >= 0) box.querySelectorAll("button")[had]?.focus();
}
/** A solved row at or just below one, while the finer ones are still to come. */
const rowOf = j => [1, 2, 4, 8].map(s => j - j % s).find(k => days.some(column => column[k] !== undefined)) ?? j;

// ---- the chart ----

function color(d) {
  const [a, b] = scale, slow = Math.min(1, Math.max(0, Math.log(d / a) / Math.log(b / a)));
  // quick trips stand out from the background, and slow ones fade into it
  const x = (dark.matches ? slow * 0.92 : 1 - slow) * (BLUES.length - 1), k = Math.min(BLUES.length - 2, Math.floor(x));
  return BLUES[k].map((v, c) => v + (x - k) * (BLUES[k + 1][c] - v));
}

function sheet(canvas) {
  const r = devicePixelRatio || 1, W = canvas.clientWidth, H = canvas.clientHeight, g = canvas.getContext("2d");
  if (canvas.width !== Math.round(W * r) || canvas.height !== Math.round(H * r)) { canvas.width = Math.round(W * r); canvas.height = Math.round(H * r); }
  g.setTransform(r, 0, 0, r, 0, 0);
  g.clearRect(0, 0, W, H);
  return { g, W, H };
}

const tile = document.createElement("canvas");
let place = null;                                // where the cells are on the page

function draw() {
  const { g, W, H } = sheet($("grid")), n = dates.length, m = dvs.length;
  if (!n || !W) return;
  const css = getComputedStyle(document.documentElement), ink = css.getPropertyValue("--ink"), soft = css.getPropertyValue("--soft");
  const rule = css.getPropertyValue("--line"), bg = css.getPropertyValue("--bg");
  const w = W - PAD.l - PAD.r, h = H - PAD.t - PAD.b;
  place = { w, h, n, m };

  g.save();                                      // hatching shows wherever there is no trip
  g.beginPath(); g.rect(PAD.l, PAD.t, w, h); g.clip();
  g.strokeStyle = rule; g.lineWidth = 1; g.beginPath();
  for (let x = -h; x < w; x += 7) { g.moveTo(PAD.l + x, PAD.t + h); g.lineTo(PAD.l + x + h, PAD.t); }
  g.stroke();
  g.restore();

  tile.width = n; tile.height = m;
  const t = tile.getContext("2d"), px = t.createImageData(n, m);
  for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) {
    const s = stand(i, j), d = s && time(...s);
    if (d) px.data.set([...color(d), 255], 4 * ((m - 1 - j) * n + i));
  }
  t.putImageData(px, 0, 0);
  g.imageSmoothingEnabled = false;
  g.drawImage(tile, PAD.l, PAD.t, w, h);

  g.font = "11px " + getComputedStyle(document.body).fontFamily;
  g.fillStyle = soft; g.strokeStyle = soft; g.textAlign = "right"; g.textBaseline = "middle";
  let last = Infinity;
  const round = ticks(dvs[0], dvs.at(-1));
  for (const v of round.length > 2 ? round : [dvs[0], dvs[m >> 1], dvs.at(-1)]) {
    const y = PAD.t + h * (1 - (index(dvs, v) + 0.5) / m);
    if (last - y < 15) continue;
    last = y;
    g.fillText(num(v), PAD.l - 9, y);
    g.beginPath(); g.moveTo(PAD.l - 5, y); g.lineTo(PAD.l, y); g.stroke();
  }
  g.textAlign = "center"; g.textBaseline = "alphabetic";
  for (const [x, text] of months()) {
    g.beginPath(); g.moveTo(x, PAD.t + h); g.lineTo(x, PAD.t + h + 5); g.stroke();
    g.fillText(text, x, H - 6);
  }

  for (const [cell, strong] of [[over, false], [spot, true]]) if (cell) {
    const cw = w / n, ch = h / m, x = PAD.l + cell[0] * cw, y = PAD.t + (m - 1 - cell[1]) * ch;
    const a = Math.max(0, (11 - cw) / 2), b = Math.max(0, (11 - ch) / 2);
    for (const [c, width] of strong ? [[bg, 5], [ink, 2]] : [[bg, 3], [ink, 1]]) {
      g.strokeStyle = c; g.lineWidth = width;
      g.strokeRect(x - a, y - b, cw + 2 * a, ch + 2 * b);
    }
  }
  key();
}

function key() {
  const g = $("ramp-bar").getContext("2d"), n = 160, px = g.createImageData(n, 1), [a, b] = scale;
  for (let i = 0; i < n; i++) px.data.set([...color(a * (b / a) ** (i / (n - 1))), 255], 4 * i);
  g.putImageData(px, 0, 0);
  $("ramp-ends").replaceChildren();
  add($("ramp-ends"), "span", duration(a)); add($("ramp-ends"), "span", `${duration(b)} or more`);
}

/** Round numbers from lo to hi for a logarithmic axis. */
function ticks(lo, hi) {
  const out = [], steps = hi / lo < 5 ? [1, 1.5, 2, 2.5, 3, 4, 5, 6, 7, 8, 9] : [1, 2, 3, 5, 7];
  for (let k = Math.floor(Math.log10(lo)); 10 ** k <= hi; k++) for (const s of steps) {
    const v = +(s * 10 ** k).toPrecision(3);
    if (v >= lo && v <= hi) out.push(v);
  }
  return out;
}
/** Where a value falls in a rising list, as a fractional index. */
function index(list, v) {
  const k = Math.max(0, Math.min(list.length - 2, list.findLastIndex(x => x <= v)));
  return k + (v - list[k]) / (list[k + 1] - list[k]);
}

/** Month or year starts along the date axis, as [x, text]. */
function months() {
  const from = Date.parse(dates[0]), to = Date.parse(dates.at(-1)), room = Math.max(2, place.w / 75), out = [];
  const step = [1, 2, 3, 6, 12, 24, 60, 120].find(s => (to - from) / (30.44 * DAY_MS * s) <= room) ?? 120;
  const start = new Date(from);
  for (let k = Math.ceil((start.getUTCFullYear() * 12 + start.getUTCMonth()) / step) * step; ; k += step) {
    const at = Date.UTC(Math.floor(k / 12), k % 12);
    if (at > to) return out;
    const x = PAD.l + place.w * ((at - from) / (to - from) * (place.n - 1) + 0.5) / place.n;
    if (at < from || x > PAD.l + place.w - 24) continue;
    out.push([x, new Date(at).toLocaleString("en-GB", { ...(step < 12 && { month: "short" }), year: "numeric", timeZone: "UTC" })]);
  }
}

// ---- one budget ----

function row() {
  const svg = $("row"), at = over ?? spot;
  svg.replaceChildren();
  if (!at || !place) return;
  const j = rowOf(at[1]), l = line(j), W = svg.clientWidth, H = svg.clientHeight, top = 10, floor = H - 8;
  const make = (tag, attrs, text) => {
    const e = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    if (text != null) e.textContent = text;
    svg.append(e);
  };
  const most = Math.max(...l.filter(d => d)), title = `Travel time by departure date on ${num(dvs[j])} km/s`;
  $("row-title").textContent = title;
  if (!(most > 0)) return make("text", { x: W / 2, y: H / 2, "text-anchor": "middle" }, "No trips on this budget");
  const [unit, per] = most < 0.1 ? ["minutes", 1 / 1440] : most < 2 ? ["hours", 1 / 24] : most < 1000 ? ["days", 1] : ["years", 365.25];
  $("row-title").textContent = `${title}, in ${unit}`;
  const raw = most / per / 3, ten = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 2.5, 5, 10].map(k => k * ten).find(k => k >= raw);
  const high = step * Math.ceil(most / per / step - 1e-9);
  const x = i => PAD.l + (W - PAD.l - PAD.r) * (i + 0.5) / dates.length, y = d => floor - (floor - top) * d / per / high;
  for (let v = 0; v <= high * 1.001; v += step) {
    make("line", { x1: PAD.l, x2: W - PAD.r, y1: y(v * per), y2: y(v * per), stroke: "var(--line)" });
    make("text", { x: PAD.l - 8, y: y(v * per) + 4, "text-anchor": "end" }, num(v));
  }
  let d = "", pen = false, alone = null;
  const dot = i => make("circle", { cx: x(i), cy: y(l[i]), r: 2, fill: "var(--coast)" });
  l.forEach((v, i) => {
    if (v === undefined) return;
    if (v === null) { if (alone !== null) dot(alone); pen = false; alone = null; return; }
    d += `${pen ? "L" : "M"}${x(i).toFixed(1)} ${y(v).toFixed(1)}`;
    alone = pen ? null : i;
    pen = true;
  });
  if (alone !== null) dot(alone);
  make("path", { d, fill: "none", stroke: "var(--coast)", "stroke-width": 2, "stroke-linejoin": "round" });
  make("line", { x1: x(at[0]), x2: x(at[0]), y1: top, y2: floor, stroke: "var(--ink)" });
  if (l[at[0]]) make("circle", { cx: x(at[0]), cy: y(l[at[0]]), r: 5, fill: "var(--ink)", stroke: "var(--panel)", "stroke-width": 2 });
}

// ---- start ----

function cellAt(e) {
  if (!place) return null;
  const i = Math.floor((e.offsetX - PAD.l) / place.w * place.n), j = place.m - 1 - Math.floor((e.offsetY - PAD.t) / place.h * place.m);
  return i >= 0 && j >= 0 && i < place.n && j < place.m ? [i, j] : null;
}

function hover(e) {
  over = e && cellAt(e);
  draw(); row();
  const tip = $("tip"), s = over && stand(...over);
  tip.hidden = !s;
  if (!s) return;
  const [i, j] = s, d = time(i, j);
  tip.replaceChildren();
  add(tip, "b", d ? duration(d) : "No trip found");
  add(tip, "span", `Leave ${nice(dates[i])}`);
  if (d) add(tip, "span", `Arrive ${nice(dates[i], d)}`);
  add(tip, "span", `${num(dvs[j])} km/s`);
  const W = $("plot").clientWidth, H = $("plot").clientHeight;
  tip.style.left = `${e.offsetX + 16 + tip.offsetWidth > W ? e.offsetX - 16 - tip.offsetWidth : e.offsetX + 16}px`;
  tip.style.top = `${Math.max(0, Math.min(H - tip.offsetHeight, e.offsetY + 14))}px`;
}

function listen() {
  for (const id of ["origin", "destination"]) $(id).addEventListener("change", newRoute);
  $("swap").onclick = () => {
    [$("origin").value, $("destination").value] = [$("destination").value, $("origin").value];
    newRoute();
  };
  $("date").addEventListener("change", () => changed());
  const mine = () => { own = true; $("suggest").hidden = false; };
  $("years").addEventListener("change", () => { mine(); changed(); });
  for (const id of ["lo", "hi"]) $(id).addEventListener("input", () => { mine(); changed(700); });
  $("suggest").onclick = () => { own = false; newRoute(); };
  $("accel-slide").addEventListener("input", () => { $("accel").value = num(+(10 ** $("accel-slide").value).toPrecision(3)); changed(350); });
  $("accel").addEventListener("input", () => {
    const v = parseFloat($("accel").value.replace(/,/g, ""));
    if (v > 0) $("accel-slide").value = Math.log10(v);
    changed(600);
  });
  $("controls").addEventListener("submit", e => { e.preventDefault(); changed(); });

  const grid = $("grid");
  grid.addEventListener("pointermove", e => { if (e.pointerType === "mouse") hover(e); });
  grid.addEventListener("pointerleave", () => hover(null));
  grid.addEventListener("click", e => { const c = cellAt(e); if (c) pick(...c); });
  grid.addEventListener("keydown", e => {
    const move = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key];
    if (!move || !spot) return;
    e.preventDefault();
    const [i, j] = spot;
    picked = true;
    go(Math.max(0, Math.min(dates.length - 1, i + move[0])), Math.max(0, Math.min(dvs.length - 1, j + move[1])), 250);
    address();
  });
  new ResizeObserver(() => { draw(); row(); }).observe($("plot"));
  dark.addEventListener("change", () => { draw(); row(); });
}

try {
  catalog = await getJSON("/api/catalog");
  names = Object.fromEntries(catalog.bodies.map(b => [b.id, b.name]));
  major = new Set(catalog.bodies.filter(b => b.major).map(b => b.id));
  const groups = { planet: "Planets", dwarf: "Dwarf planets and candidates", asteroid: "Asteroids" };
  for (const id of ["origin", "destination"]) for (const [g, label] of Object.entries(groups)) {
    const box = add($(id), "optgroup");
    box.label = label;
    for (const b of catalog.bodies) if (b.group === g) box.append(new Option(b.name, b.id));
  }
  for (const y of SPANS) $("years").append(new Option(y === 1 ? "year" : `${y} years`, y));
  [$("date").min, $("date").max] = catalog.limits.date;
  fitSlider($("accel-slide"), catalog.limits.accel_g);
  const p = new URLSearchParams(location.hash.slice(1)), now = new Date();
  $("origin").value = names[p.get("origin")] ? p.get("origin") : "earth";
  $("destination").value = names[p.get("destination")] ? p.get("destination") : "mars";
  $("date").value = /^\d{4}-\d\d-\d\d$/.test(p.get("date")) ? p.get("date") : iso(now - now.getTimezoneOffset() * 60000);
  const accel = +p.get("accel_g") > 0 ? +p.get("accel_g") : 3;
  $("accel").value = num(accel); $("accel-slide").value = Math.log10(accel);
  orbiting = new Orbits($("orbit-options"), catalog, { few: true, shown: () => [$("origin").value, $("destination").value], changed: wait => wait ? changed(wait) : newRoute() });
  orbiting.fill(p);
  listen();
  if (+p.get("lo") > 0 && +p.get("hi") > 0 && SPANS.includes(+p.get("years"))) {
    $("lo").value = num(+p.get("lo")); $("hi").value = num(+p.get("hi")); $("years").value = p.get("years");
    if (p.get("leave") && +p.get("dv_km_s") > 0) wanted = { leave: p.get("leave"), dv: +p.get("dv_km_s") };
    own = true; $("suggest").hidden = false;
    changed();
  } else newRoute();
} catch (e) {
  status("Can't reach the solver. Start the server, then reload this page.", true);
}
