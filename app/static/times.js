// Travel-time map: solves every ordered pair of bodies through /api/trips, then fits the map.
import { add, duration, getJSON, lines, num } from "./common.js";
import { fit } from "./fit.js";
import { fitSlider } from "./sliders.js";

const $ = id => document.getElementById(id);
const FIELDS = { dv: "dv_km_s", accel: "accel_g" };
const PARALLEL = Math.min(5, navigator.hardwareConcurrency || 4);   // browsers allow 6 connections per server
const INNER = ["sun", "mercury", "venus", "earth", "mars"];

let catalog, names, everyone, ids = [];      // everyone: all bodies on offer, outward; ids: those on the map
let query, sky, trips = new Map(), drawn = null, center = "earth", request = null;
const view = { x: 0, y: 0, scale: 1 };      // days at the middle, pixels per day
let touched = false, moved = 0;       // moved: pixels dragged since the last press

const key = (a, b) => a + ">" + b;

// ---- inputs ----

function readForm() {
  const q = { date: $("date").value, may_wait: $("may-wait").checked };
  for (const [id, k] of Object.entries(FIELDS)) {
    const v = parseFloat($(id).value.replace(/,/g, "")), [lo, hi] = catalog.limits[k];
    const bad = !(v >= lo && v <= hi);
    $(id).setAttribute("aria-invalid", bad);
    if (bad) return { problem: `${id === "dv" ? "Delta-v" : "Acceleration"} must be from ${num(lo)} to ${num(hi)}.` };
    q[k] = v;
  }
  const [from, to] = catalog.limits.date;
  if (!q.date || q.date < from || q.date > to) return { problem: `Pick a date from ${from.slice(0, 4)} to ${to.slice(0, 4)}.` };
  return { q };
}

const picked = () => everyone.filter(id => $("show-" + id).checked);

function status(text, error) { $("status").textContent = text; $("status").classList.toggle("error", !!error); }
function stale(on) { for (const id of ["mapbox", "tablebox", "results"]) $(id).classList.toggle("stale", on); }

let timer;
function changed(delay = 0) {
  clearTimeout(timer);
  timer = setTimeout(() => {
    const { q, problem } = readForm();
    if (!problem) return solveAll(q);
    request?.abort();
    $("progress").hidden = true;
    stale(true);
    status(problem, true);
  }, delay);
}

function address() {
  const { date, dv_km_s, accel_g, may_wait } = query;
  const p = { date, dv_km_s, accel_g, may_wait };
  history.replaceState(null, "", "#" + new URLSearchParams({ ...p, count: $("count").value, cost: $("cost").value, center, bodies: ids.join() }));
  $("to-planner").href = "./#" + new URLSearchParams(p);
}

// ---- solving ----

async function solvePair(q, origin, destination, signal) {
  const r = await fetch("/api/trips", { method: "POST", body: JSON.stringify({ ...q, origin, destination }), signal });
  if (!r.ok) throw new Error((await r.json()).error);
  let best = null, error = null;
  for await (const m of lines(r.body)) {
    if (m.error) error = m.error;
    if (m.trip && (!best || m.trip.arrive_day < best.arrive_day)) best = m.trip;
  }
  if (best) { delete best.path; delete best.events; }
  return { trip: best, error };
}

const same = (a, b) => ["date", "dv_km_s", "accel_g", "may_wait"].every(k => a[k] === b[k]);

async function solveAll(q) {
  request?.abort();
  const mine = request = new AbortController(), signal = mine.signal, start = performance.now();
  const want = picked();
  if (want.length < 2) { stale(true); $("progress").hidden = true; return status("Tick at least two bodies.", true); }
  // trips already solved for these settings still stand, so ticking a body solves only what it adds
  const found = query && same(q, query) ? trips : new Map();
  const missing = ([a, b]) => !found.has(key(a, b)) || found.get(key(a, b)).error;
  // one direction of every pair first, so a first map can be drawn at half time
  const there = [], back = [];
  want.forEach((a, i) => want.slice(i + 1).forEach(b => { there.push([a, b]); back.push([b, a]); }));
  const jobs = [...there, ...back].filter(missing);
  let next = 0, solved = 0, early = false;
  stale(jobs.length > 0);
  $("progress").hidden = !jobs.length;
  const tell = () => {
    $("progress").value = solved / jobs.length;
    const s = Math.round((performance.now() - start) / 1000);
    status(`${solved} of ${jobs.length} trips solved${s > 1 ? `, ${s} s` : ""}.` + (s > 10 && q.dv_km_s < 200 ? " Low budgets take longer." : ""));
  };
  const put = now => { ids = want; query = q; sky = now; trips = found; address(); refit(); stale(false); };
  const clock = setInterval(tell, 1000);
  try {
    const now = query?.date === q.date ? sky : (await getJSON(`/api/ephemeris?date=${q.date}&days=1`, signal)).bodies;
    if (jobs.length) tell();
    const worker = async () => {
      while (next < jobs.length) {
        const [a, b] = jobs[next++], answer = await solvePair(q, a, b, signal);
        found.set(key(a, b), answer);
        solved++;
        tell();
        if (!early && there.every(([x, y]) => found.has(key(x, y)) || found.has(key(y, x)))) { early = true; put(now); }
        else if (early) table();
      }
    };
    await Promise.all(Array.from({ length: PARALLEL }, worker));
    put(now);
    status(jobs.length ? `All ${jobs.length} trips solved in ${num((performance.now() - start) / 1000, 2)} s.` : `All ${2 * there.length} trips solved.`);
  } catch (e) {
    if (signal.aborted) return;
    mine.abort();
    status(e instanceof TypeError ? "Can't reach the solver. Check that the server is still running, then change any input to try again."
      : `The solve failed: ${e.message}`, true);
  } finally {
    clearInterval(clock);
    if (request === mine) { request = null; $("progress").hidden = true; }
  }
}

// ---- times ----

/** Days from a to b, or null when no trip was found. */
function oneWay(a, b) {
  const t = trips.get(key(a, b))?.trip;
  return t ? t.arrive_day - ($("count").value === "underway" ? t.depart_day : 0) : null;
}
/** The time the map aims for: the mean of the two directions, or the only one found. */
function target(a, b) {
  const both = [oneWay(a, b), oneWay(b, a)].filter(t => t != null);
  return both.length ? both.reduce((s, t) => s + t, 0) / both.length : null;
}

function refit() {
  drawn = fit(ids, target, id => id === "sun" ? [0, 0] : sky[id].pos[0].slice(0, 2), $("cost").value);
  if (drawn && !drawn.at[center]) center = drawn.at.earth ? "earth" : Object.keys(drawn.at)[0];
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
  const pts = which.map(id => drawn?.at[id]).filter(Boolean), [w, h] = size();
  if (!pts.length || !w) return;
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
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

function ringStep(reach) {   // a round time giving a few rings
  const clock = [1, 2, 5, 10, 15, 30, 60, 120, 180, 360, 720].map(m => m / 1440).find(d => d >= reach / 7);
  if (clock && reach > 5 / 1440) return clock;
  const unit = reach < 5 / 1440 ? 1 / 86400 : reach < 1000 ? 1 : 365.25, raw = reach / unit / 7;
  const ten = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 5, 10].map(k => k * ten).find(k => k >= raw) * unit;
}

const ringLabel = (days, step) => step < 365 ? duration(days) : `${num(days / 365.25)} year${days < 366 ? "" : "s"}`;

function draw() {
  const svg = $("plane"), focus = document.activeElement?.dataset?.id, [w, h] = size();
  svg.replaceChildren();
  $("key").hidden = !drawn;
  if (!drawn || !w) return;
  const c = px(drawn.at[center]);
  const spot = Object.fromEntries(Object.entries(drawn.at).map(([id, p]) => [id, px(p)]));

  // rings of equal time around the chosen body, out to the far corner
  const reach = Math.hypot(Math.max(c[0], w - c[0]), Math.max(c[1], h - c[1])) / view.scale;
  const step = ringStep(Math.min(reach, Math.min(w, h) / view.scale)), rings = make(svg, "g", { class: "rings" });
  const count = Math.min(60, Math.floor(reach / step)), taken = [];
  for (let k = 1; k <= count; k++) make(rings, "circle", { cx: c[0], cy: c[1], r: k * step * view.scale });
  $("ring-key").textContent = `Every ${ringLabel(step, step)} from ${names[center]}`;

  // from the chosen body: a line to each other body, and how far its true time falls from the map
  const near = drawn.pairs.filter(p => p.a === center || p.b === center);
  for (const p of near) {
    const o = spot[p.a === center ? p.b : p.a];
    make(svg, "line", { class: "link", x1: c[0], y1: c[1], x2: o[0], y2: o[1] });
  }
  const dots = Object.values(spot).map(([x, y]) => [x - 8, y - 8, x + 8, y + 8]);     // boxes names keep clear of
  for (const p of near) {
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
    search: for (const r of [15, 24, 38, 54, 72, 92]) for (const deg of [0, 180, 90, -90, 35, -35, 145, -145, 65, -65, 115, -115]) {
      const ux = Math.cos(deg * Math.PI / 180), uy = -Math.sin(deg * Math.PI / 180);
      const ax = x + r * ux, ay = y + r * uy, left = ax - wide * (1 - ux) / 2;
      const box = [left, ay - 9 , left + wide, ay + 9];
      if (box[0] < 2 || box[2] > w - 2 || hits(box, taken) || hits(box, dots)) continue;
      put = { box, r, ax, ay };
      break search;
    }
    put ??= { box: [x + 15, y - 9, x + 15 + wide, y + 9], r: 0 };
    taken.push(put.box);
    text.setAttribute("x", put.box[0] + 2);
    text.setAttribute("y", put.box[1] + 14);
    if (put.r > 24) make(leaders, "line", { class: "leader", x1: x, y1: y, x2: put.ax, y2: put.ay });
    const go = () => { if (moved > 4) return; center = id; address(); draw(); results(); table(); };
    g.addEventListener("click", go);
    g.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); moved = 0; go(); } });
    g.addEventListener("pointerenter", () => readout(id));
    g.addEventListener("focus", () => readout(id));
    g.addEventListener("pointerleave", () => readout(null));
    g.addEventListener("blur", () => readout(null));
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

function pairText(a, b) {
  const say = t => t == null ? "no trip found" : duration(t);
  return `${names[a]} to ${names[b]}: ${say(oneWay(a, b))}. ${names[b]} to ${names[a]}: ${say(oneWay(b, a))}.`;
}
function readout(id) {
  const box = $("readout");
  box.replaceChildren();
  if (!id || !drawn) return;
  if (id === center) return void add(box, "b", names[id]);
  const p = drawn.pairs.find(p => (p.a === center && p.b === id) || (p.b === center && p.a === id));
  add(box, "b", `${names[center]} to ${names[id]}`);
  if (!p) return void add(box, "span", "No trip found");
  const there = oneWay(center, id), back = oneWay(id, center);
  add(box, "div", `There ${there == null ? "not possible" : duration(there)}, back ${back == null ? "not possible" : duration(back)}`);
  add(box, "div", `Drawn at ${duration(p.d)}`);
}

// ---- results ----

const percent = x => `${num(100 * x, 2)}%`;
const off = p => Math.abs(p.d - p.t) / p.t;

function results() {
  for (const id of ["answer", "from", "notes"]) $(id).replaceChildren();
  if (!drawn) {
    add($("answer"), "p", "No trips found", "big");
    add($("answer"), "p", `No two bodies can be linked on ${num(query.dv_km_s)} km/s. Try a larger budget.`, "how");
    return;
  }
  const solved = ids.flatMap(a => ids.map(b => trips.get(key(a, b)))).filter(Boolean);
  const complete = solved.length === ids.length * (ids.length - 1);
  const ranked = drawn.pairs.map(off).sort((a, b) => a - b), mid = ranked.length / 2;
  const typical = (ranked[Math.floor(mid)] + ranked[Math.ceil(mid) - 1]) / 2;
  const worst = drawn.pairs.reduce((a, b) => (off(b) > off(a) ? b : a));
  const farthest = drawn.pairs.reduce((a, b) => (Math.abs(b.d - b.t) > Math.abs(a.d - a.t) ? b : a));
  const name = p => `${names[p.a]} and ${names[p.b]}`;
  add($("answer"), "p", percent(typical), "big");
  add($("answer"), "p", `Typical error: half of the ${drawn.pairs.length} pairs are drawn closer to their true time than this.`
    + (complete ? "" : " Provisional, using one direction for some pairs."), "how");
  const dl = add($("answer"), "dl"), row = (a, b) => { add(dl, "dt", a); add(dl, "dd", b); };
  row("Root mean square error", duration(drawn.rms));
  row("Largest error in percent", percent(off(worst)));
  row(name(worst), "");
  row("Largest error in time", duration(Math.abs(farthest.d - farthest.t)));
  row(name(farthest), "");

  add($("from"), "h2", `From ${names[center]}`);
  const t = add($("from"), "table"), head = add(add(t, "thead"), "tr"), body = add(t, "tbody");
  for (const h of ["", "Mean time", "Drawn at", "Error"]) add(head, "th", h);
  for (const id of ids) {
    if (id === center) continue;
    const p = drawn.pairs.find(p => (p.a === center && p.b === id) || (p.b === center && p.a === id));
    const tr = add(body, "tr");
    add(tr, "td", names[id]);
    if (!p) { add(tr, "td", "No trip"); add(tr, "td", ""); add(tr, "td", ""); continue; }
    add(tr, "td", duration(p.t)); add(tr, "td", duration(p.d));
    add(tr, "td", `${p.d >= p.t ? "+" : "−"}${percent(off(p))}`);
  }

  const lost = ids.filter(id => !drawn.at[id]);
  if (lost.length) note(`Not on the map, because no trip was found: ${lost.map(id => names[id]).join(", ")}.`, true);
  const failed = solved.filter(r => r.error).length;
  if (failed) note(`Solves that stopped with an error: ${failed} of ${solved.length}. Those times may be missing or not the best.`, true);
  const all = solved.map(r => r.trip).filter(Boolean), total = all.length;
  const sun = all.filter(t => t.inside_sun_limit).length, rough = all.filter(t => t.model === "estimate").length;
  if (sun) note(`Trips passing inside the ${catalog.sun_min_au} AU limit around the Sun: ${sun} of ${total}. The solver does not bend fast trips around it yet.`, true);
  if (rough) note(`Times that are only estimates, because the precise solve failed: ${rough} of ${total}.`, true);
  if (all.some(t => t.model === "impulsive")) note("Trips that wait, fly by a planet or burn on the way are the best the search found. They may not be the best possible.");
  const slow = all.filter(t => t.arrive_day > 15 * 365.25).length;
  if (slow) note(`Trips arriving more than 15 years after the date: ${slow} of ${total}. The search for flybys stops there, so faster ones may exist.`, true);
  if (drawn.at.sun) note(`A ship can't stop at the Sun, so its distance is the time to or from a circular orbit ${catalog.sun_orbit_au} AU out, joined wherever suits the trip best.`);
  const uneven = drawn.pairs.map(({ a, b }) => [a, b, oneWay(a, b), oneWay(b, a)]).filter(r => r[2] != null && r[3] != null)
    .sort((r, s) => Math.abs(Math.log(s[2] / s[3])) - Math.abs(Math.log(r[2] / r[3])))[0];
  note("A map distance is the same both ways, so it aims for the mean of the two directions."
    + (uneven && Math.abs(Math.log(uneven[2] / uneven[3])) > 0.01
      ? ` They differ most for ${names[uneven[0]]} to ${names[uneven[1]]}: ${duration(uneven[2])} there, ${duration(uneven[3])} back.` : ""));
  note("Only distances carry meaning. The map is turned to put bodies roughly in their real directions from the Sun on the date.");
}
function note(text, warn) { add($("notes"), "p", text, warn ? "warn" : ""); }

function table() {
  const t = $("table");
  t.replaceChildren();
  const known = ids.flatMap(a => ids.map(b => a === b ? null : oneWay(a, b))).filter(x => x != null);
  const top = Math.max(0, ...known), [unit, per] = top < 0.5 ? ["minutes", 1 / 1440] : top < 2 ? ["hours", 1 / 24] : top < 3000 ? ["days", 1] : ["years", 365.25];
  $("table-title").textContent = `Travel times in ${unit}, from each row to each column`;
  const head = add(add(t, "thead"), "tr"), body = add(t, "tbody");
  add(head, "td");
  for (const b of ids) add(head, "th", names[b], b === center ? "center" : "").scope = "col";
  for (const a of ids) {
    const tr = add(body, "tr", null, a === center ? "center" : "");
    add(tr, "th", names[a]).scope = "row";
    for (const b of ids) {
      const v = a === b ? null : oneWay(a, b);
      if (v == null) { add(tr, "td", a === b ? "" : trips.has(key(a, b)) ? "none" : "…", "none"); continue; }
      if (a === "sun" || b === "sun") { add(tr, "td", num(v / per), "plain"); continue; }     // the planner has no Sun trips
      const link = add(add(tr, "td"), "a", num(v / per));
      link.href = "./#" + new URLSearchParams({ ...query, origin: a, destination: b });
      link.title = `Open ${names[a]} to ${names[b]} in the trip planner`;
    }
  }
}

// ---- start ----

const isMain = id => id === "sun" || catalog.bodies.find(b => b.id === id).major;

function listen() {
  for (const id of ["date", "may-wait"]) $(id).addEventListener("change", () => changed());
  for (const id of ["count", "cost"]) $(id).addEventListener("change", () => { if (query) { address(); refit(); } });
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
  $("all-bodies").onclick = () => tick(() => true);
  $("controls").addEventListener("submit", e => { e.preventDefault(); changed(); });
  $("zoom-in").onclick = () => zoom(1.6);
  $("zoom-out").onclick = () => zoom(1 / 1.6);
  $("fit").onclick = showAll;
  $("inner").onclick = () => { frame(INNER); touched = true; draw(); };

  const svg = $("plane"), fingers = new Map();
  svg.addEventListener("wheel", e => { e.preventDefault(); zoom(Math.exp(-e.deltaY * 0.0015), e.offsetX, e.offsetY); }, { passive: false });
  svg.addEventListener("pointerdown", e => { fingers.set(e.pointerId, [e.clientX, e.clientY]); moved = 0; });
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
  const q = { dv_km_s: 100, accel_g: 3, may_wait: p.get("may_wait") !== "false",
    date: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}` };
  for (const k of ["dv_km_s", "accel_g"]) if (+p.get(k) > 0) q[k] = +p.get(k);
  if (/^\d{4}-\d\d-\d\d$/.test(p.get("date"))) q.date = p.get("date");
  for (const id of ["count", "cost"]) if ([...$(id).options].some(o => o.value === p.get(id))) $(id).value = p.get(id);
  const chosen = p.get("bodies")?.split(",").filter(id => names[id]);
  for (const id of everyone) $("show-" + id).checked = chosen?.length ? chosen.includes(id) : isMain(id);
  if (names[p.get("center")]) center = p.get("center");
  $("date").value = q.date;
  $("may-wait").checked = q.may_wait;
  for (const [id, k] of Object.entries(FIELDS)) { $(id).value = num(q[k]); $(id + "-slide").value = Math.log10(q[k]); }
}

try {
  catalog = await getJSON("/api/catalog");
  const list = [...(catalog.sun_orbit_au ? [{ id: "sun", name: "Sun", group: "planet" }] : []), ...catalog.bodies];
  names = Object.fromEntries(list.map(b => [b.id, b.name]));
  everyone = list.map(b => b.id);
  const groups = { planet: catalog.sun_orbit_au ? "Sun and planets" : "Planets", dwarf: "Dwarf planets and candidates", asteroid: "Asteroids" };
  for (const [g, title] of Object.entries(groups)) {
    add($("bodies"), "h2", title);
    for (const b of list) if (b.group === g) {
      const label = add($("bodies"), "label"), box = add(label, "input");
      box.type = "checkbox"; box.id = "show-" + b.id;
      add(label, "span", b.name);
    }
  }
  [$("date").min, $("date").max] = catalog.limits.date;
  for (const [id, k] of Object.entries(FIELDS)) fitSlider($(id + "-slide"), catalog.limits[k]);
  fromAddress();
  listen();
  changed();
} catch {
  status("Can't reach the solver. Start the server, then reload this page.", true);
}
