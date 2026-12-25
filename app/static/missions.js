// Real missions beside the solver's best trip on the same delta-v.
import { add, duration, getJSON, lines, num } from "./common.js";
import { budget, passed, request, verdict } from "./compare.js";
import { SkyMap, bodyAt, locate } from "./map.js";
import { MISSIONS } from "./mission-paths.js";

const $ = id => document.getElementById(id);
const css = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const DAY_MS = 86400000;
const solved = new Map();          // mission id: promise of the solver's best trip, or null
let names, major, mission, ships = [], day = 0, end = 1, playing = 0;

const when = (d, m = mission) => new Date(Date.parse(m.date + "T00:00Z") + d * DAY_MS)
  .toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const list = a => a.length < 3 ? a.join(" and ") : `${a.slice(0, -1).join(", ")} and ${a.at(-1)}`;
const bodies = ids => list(ids.map(b => names[b]));
/** A difference in arrival, in years where the trips themselves are. */
const gap = d => d >= 700 ? `${num(d / 365.25)} years` : duration(d);
const near = d => duration(Math.max(1, Math.ceil(d)));
const length = t => t.arrive_day - t.depart_day;

// ---- map ----

class TwoShips extends SkyMap {
  /** The base class fits the view to scene.trip, which here holds every point of both paths. */
  draw() {
    const s = this.scene;
    if (!s) return super.draw();
    const c = this.canvas, dpr = devicePixelRatio || 1;
    this.w = c.clientWidth; this.h = c.clientHeight;
    c.width = Math.round(this.w * dpr); c.height = Math.round(this.h * dpr);
    const g = c.getContext("2d"), ink = css("--ink"), soft = css("--soft"), bg = css("--bg");
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.font = "13px " + getComputedStyle(document.body).fontFamily;
    g.lineJoin = g.lineCap = "round";
    const sun = this.px([0, 0, 0]);
    this.labels = [[sun[0] - 6, sun[1] - 6, sun[0] + 6, sun[1] + 6]];       // keep labels off the Sun
    const ends = [s.origin, s.destination], ids = Object.keys(s.orbits).filter(id => major.has(id));
    for (const id of ids) this.line(g, s.orbits[id], ends.includes(id) ? soft : css("--orbit"), 1);
    this.dot(g, sun, 6, css("--sun"));
    for (const { trip, color, width } of s.ships) this.line(g, trip.path.pos, css(color), width);
    for (const { trip, color, width } of s.ships) for (const e of trip.events) {
      const at = this.px(along(trip, e.day));
      this.dot(g, at, width > 2 ? 8 : 5.5, css(color));
      this.dot(g, at, 3, bg);
    }
    for (const { trip, color, name, width } of s.ships) {
      const size = width > 2 ? 13 : 9, p = place(trip, s.day);
      if (!p) continue;
      const at = this.px(p);
      g.beginPath();
      g.moveTo(at[0], at[1] - size); g.lineTo(at[0] + size, at[1] + 0.7 * size); g.lineTo(at[0] - size, at[1] + 0.7 * size); g.closePath();
      g.fillStyle = css(color); g.fill(); g.strokeStyle = bg; g.lineWidth = 2; g.stroke();
      this.label(g, at, name, ink, bg, 14);
    }
    for (const id of ids) {
      const at = this.px(bodyAt(s.eph, id, s.day)), main = ends.includes(id);
      this.dot(g, at, main ? 5 : 4, main ? ink : soft);
      this.label(g, at, names[id], main ? ink : soft, bg, 9);
    }
    this.label(g, sun, "Sun", soft, bg, 10);
    for (const { trip } of s.ships) for (const e of trip.events) {
      this.label(g, this.px(along(trip, e.day)), e.body ? `${names[e.body]}, ${when(e.day)}` : `Burn, ${when(e.day)}`, soft, bg, 10);
    }
    this.ruler(g, soft);
  }
}

function along(trip, d) {
  const p = trip.path, [i, f] = locate(p.day, d);
  return p.pos[i].map((v, k) => v + f * (p.pos[i + 1][k] - v));
}
/** Where a ship is: with the origin before it leaves, with the destination once it has stopped there. */
function place(trip, d) {
  if (d < trip.depart_day) return bodyAt(map.scene.eph, mission.origin, d);
  if (d <= trip.arrive_day) return along(trip, d);
  return trip.flew_on ? null : bodyAt(map.scene.eph, mission.destination, d);
}

const map = new TwoShips($("map"));

// ---- solving ----

/** The solver's best trip for a mission, asked for once. */
function solve(m) {
  if (!solved.has(m.id)) {
    const answer = (async () => {
      const r = await fetch("/api/trips", { method: "POST", body: JSON.stringify(request(m)) });
      if (!r.ok) throw new Error((await r.json()).error);
      let best = null;
      for await (const { trip, error } of lines(r.body)) {
        if (error) throw new Error(error);
        if (trip && !(trip.arrive_day >= best?.arrive_day)) best = trip;
      }
      return best;
    })();
    answer.catch(() => solved.delete(m.id));          // ask again next time
    solved.set(m.id, answer);
  }
  return solved.get(m.id);
}

function status(text, error) { $("status").textContent = text; $("status").classList.toggle("error", !!error); }
function failed(e) {
  status(e instanceof TypeError ? "Can't reach the solver. Check that the server is still running, then pick a mission to try again."
    : `The solve failed: ${e.message}`, true);
}

function menu() {
  for (const m of MISSIONS) {
    const b = add($("missions"), "button");
    b.type = "button";
    b.dataset.id = m.id;
    add(b, "span", m.name);
    add(b, "span", duration(length(m.trip)));
    add(b, "small", `${names[m.origin]} to ${names[m.destination]}, ${m.date.slice(0, 4)}`);
    add(b, "small", "Solver: waiting", "solver");
    b.onclick = () => pick(m);
  }
}
function summary(m, trip) {
  const { winner, days } = verdict(m.trip, trip);          // days is null only without a trip
  document.querySelector(`[data-id=${m.id}] .solver`).textContent = {
    none: "Solver: no trip found", tie: `Solver: arrives within ${near(days)}`,
    solver: `Solver: arrives ${gap(days)} sooner`, real: `Solver: arrives ${gap(days)} later`,
  }[winner];
}

async function pick(m) {
  mission = m;
  stop();
  history.replaceState(null, "", "#" + m.id);
  for (const b of $("missions").children) b.setAttribute("aria-pressed", b.dataset.id === m.id);
  $("results").classList.add("stale");
  status("Solving…");
  try {
    const trip = await solve(m);
    if (mission !== m) return;
    const last = Math.max(m.trip.arrive_day, trip?.arrive_day ?? 0);
    const [{ orbits }, eph] = await Promise.all([getJSON(`/api/orbits?date=${m.date}`), getJSON(`/api/ephemeris?date=${m.date}&days=${Math.ceil(last)}`)]);
    if (mission !== m) return;
    status("");
    end = last;
    // the real craft is drawn wider and first, so that it still shows where the two coincide
    ships = [{ name: m.name, color: "--real", width: 5, trip: { ...m.trip, flew_on: m.ending === "flyby" } }];
    if (trip) ships.push({ name: "Solver", color: "--solver", width: 2, trip });
    map.scene = { orbits, eph, ships, origin: m.origin, destination: m.destination, day: 0,
      trip: { path: { pos: ships.flatMap(s => s.trip.path.pos) } } };
    map.fit();
    $("time").max = end;
    $("real-name").textContent = m.name;
    document.querySelector(".legend .solver").parentElement.hidden = !trip;
    $("results").classList.remove("stale");
    results(m, trip);
    chart();
    setDay(m.trip.depart_day);
  } catch (e) {
    if (mission === m) failed(e);
  }
}

// ---- results ----

const stopped = {
  flyby: m => `${m.name} never made that burn. It flew past ${names[m.destination]} at the speed listed as left on arrival.`,
  orbit: m => `${m.name} went into orbit. It braked for much less by doing so deep in ${names[m.destination]}'s gravity, which the planner leaves out.`,
  landing: m => `${m.name} landed. It shed that speed in the air instead of with an engine, which the planner can't do.`,
};

function table(parent, head, rows) {
  const t = add(parent, "table");
  if (head) { const tr = add(add(t, "thead"), "tr"); for (const h of head) add(tr, "th", h).scope = "col"; }
  const body = add(t, "tbody");
  for (const [name, ...cells] of rows) {
    const tr = add(body, "tr");
    add(tr, "th", name).scope = "row";
    for (const c of cells) add(tr, "td", c);
    if (name === "Flybys") tr.className = "wrap";
  }
  return body;
}

function results(m, trip) {
  for (const id of ["answer", "cost", "log", "checks", "notes"]) $(id).replaceChildren();
  const real = m.trip, { winner, days } = verdict(real, trip), to = names[m.destination], q = request(m);
  const same = trip && String(passed(real)) === String(passed(trip));
  const [big, how] = {
    solver: () => [`${gap(days)} sooner`, `On the same delta-v, the solver's ship reaches ${to} ahead of ${m.name}.`],
    real: () => [`${gap(days)} later`, `${m.name} beats the solver, which missed this faster trip. The real path fits the same budget.`],
    tie: () => [same ? "The same trip" : "Just as fast", `The solver's ship arrives within ${near(days)} of ${m.name}${same ? ` on the same route${passed(real).length ? `, past ${bodies(passed(real))}` : ""}` : ""}.`],
    none: () => ["Solver can't match it", `It finds no trip to ${to} within this budget.${passed(real).length > 2 ? ` ${m.name} made ${passed(real).length} flybys, and the solver tries two at most.` : ""}`],
  }[winner]();
  add($("answer"), "p", big, "big");
  add($("answer"), "p", how, "how");
  const both = f => trip ? [f(real), f(trip)] : [f(real)];
  table($("answer"), ["", m.name, ...(trip ? ["Solver"] : [])], [
    ["Leaves", ...both(t => when(t.depart_day))],
    ["Arrives", ...both(t => when(t.arrive_day))],
    ["Trip", ...both(t => duration(length(t)))],
    ["Flybys", ...both(t => passed(t).map(b => names[b]).join(", ") || "None")],
    ["Top speed", ...both(t => `${num(t.peak_speed_km_s)} km/s`)],
  ]);
  if (trip) add($("answer"), "a", "Open the solver's trip in the planner").href = "./#" + new URLSearchParams(q);

  const c = m.cost_km_s, km = x => `${x.toFixed(2)} km/s`;
  add($("cost"), "h2", "Delta-v given to the solver");
  const rows = [[`Leaving ${names[m.origin]}`, km(c.leave)]];
  if (c.burns) rows.push(["Burn on the way", km(c.burns)]);
  if (c.flybys >= 0.005) rows.push(["Mismatch at flybys", km(c.flybys)]);
  rows.push([`Speed left at ${to}`, km(c.arrive)], ["Total", km(budget(m))]);
  table($("cost"), null, rows).lastChild.className = "total";
  add($("cost"), "p", `Solver trips always end by stopping, so the speed ${m.name} still had on arrival counts as a burn. ${stopped[m.ending](m)}`, "hint");

  add($("log"), "h2", "Along the way");
  const ol = add($("log"), "ol");
  const log = ships.flatMap(s => s.trip.events.map(e => ({ ...e, s }))).sort((a, b) => a.day - b.day);
  for (const e of log) {
    const b = add(add(ol, "li"), "button"), body = names[e.body];
    b.type = "button";
    b.style.setProperty("--mark", `var(${e.s.color})`);
    const past = e.type === "arrive" && e.s.trip.flew_on ? "passes" : "reaches";
    add(b, "span", `${e.s.name} ${{ depart: `leaves ${body}`, flyby: `passes ${body}`, burn: "burns on the way", arrive: `${past} ${body}` }[e.type]}`);
    add(b, "small", when(e.day) + (e.type === "burn" ? `, ${num(e.dv_km_s)} km/s` : ""));
    b.onclick = () => { stop(); setDay(e.day); };
  }

  add($("checks"), "h2", "How good is the real path?");
  if (m.checks.length) {
    const show = { radii: x => `${num(x)} radii`, altitude: x => x > 1e5 ? `${num(x / 1e6)} million km` : `${num(x)} km`,
      burn: x => km(x), leave: x => km(x), arrive: x => km(x) };
    const label = k => ({ radii: `${names[k.body]}, from center`, altitude: `Height over ${names[k.body]}`, burn: "Burn on the way",
      leave: `Leaving ${names[k.body]}`, arrive: `Speed at ${names[k.body]}` })[k.what];
    table($("checks"), ["", "Rebuilt", "Published"], m.checks.map(k => [label(k), show[k.what](k.rebuilt), show[k.what](k.published)]));
  }
  const p = add($("checks"), "p", `The path is rebuilt from the dates at each body${m.id === "juno" ? " and the published launch speed, with its two burns taken as one" : ""}. `
    + "It is not tracking data. ", "hint");
  Object.assign(add(p, "a", "Source"), { href: m.source, target: "_blank", rel: "noopener" });
  if (trip?.model === "impulsive") add($("notes"), "p", "The solver's trip is the best its search found. It may not be the best possible.");
}

// ---- speed chart ----

const NS = "http://www.w3.org/2000/svg", PAD = { l: 58, r: 12, t: 12, b: 20 };
let sx = d => d;
function chart() {
  const svg = $("chart"), W = svg.clientWidth, H = svg.clientHeight;
  svg.replaceChildren();
  if (!ships.length || !W) return;
  const make = (tag, attrs, text) => {
    const e = document.createElementNS(NS, tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    if (text != null) e.textContent = text;
    svg.append(e);
    return e;
  };
  const ticks = scale(Math.max(...ships.map(s => s.trip.peak_speed_km_s))), top = ticks.at(-1);
  sx = d => PAD.l + (W - PAD.l - PAD.r) * d / end;
  const sy = v => H - PAD.b - (H - PAD.b - PAD.t) * v / top;
  for (const v of ticks) {
    make("line", { x1: PAD.l, x2: W - PAD.r, y1: sy(v), y2: sy(v), stroke: "var(--line)" });
    make("text", { x: PAD.l - 8, y: sy(v) + 4, "text-anchor": "end" }, num(v));
  }
  const [unit, per] = end < 1000 ? ["days", 1] : ["years", 365.25], marks = scale(end / per).filter(v => v * per <= end * 1.0001);
  marks.forEach((v, i) => make("text", { x: sx(v * per), y: H - 5, "text-anchor": v === 0 ? "start" : sx(v * per) > W - 60 ? "end" : "middle" },
    i === marks.length - 1 ? `${num(v)} ${unit}` : num(v)));
  for (const { trip: { path: p }, color, width } of ships) {
    const d = p.day.map((t, i) => `${i ? "L" : "M"}${sx(t).toFixed(1)} ${sy(p.speed_km_s[i]).toFixed(1)}`).join("");
    make("path", { d, fill: "none", stroke: `var(${color})`, "stroke-width": width, "stroke-linejoin": "round" });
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

function setDay(d) {
  day = d;
  if (!map.scene) return;
  map.scene.day = d;
  map.draw();
  $("time").value = d;
  $("time").setAttribute("aria-valuetext", when(d));
  moveCursor();
  const box = $("readout");
  box.replaceChildren();
  add(box, "b", when(d));
  for (const { name, trip } of ships) {
    const line = t => add(add(box, "div"), "span", `${name}: ${t}`), to = names[mission.destination];
    if (d < trip.depart_day) { line(`waiting at ${names[mission.origin]}`); continue; }
    if (d > trip.arrive_day) { line(trip.flew_on ? `has flown on past ${to}` : `at ${to}`); continue; }
    const p = trip.path, [i, f] = locate(p.day, d), v = p.speed_km_s[i] + f * (p.speed_km_s[i + 1] - p.speed_km_s[i]);
    line(`${num(v)} km/s, ${num(Math.hypot(...along(trip, d)))} AU from the Sun`);
  }
}

const PLAY_MS = 9000;
function stop() { cancelAnimationFrame(playing); playing = 0; $("play").textContent = "Play"; }
function play() {
  if (!ships.length) return;
  if (day >= end * 0.9999) setDay(0);
  let last = performance.now();
  $("play").textContent = "Pause";
  const tick = now => {
    const next = Math.min(end, day + (now - last) * end / PLAY_MS);
    last = now;
    setDay(next);
    if (next >= end) stop(); else playing = requestAnimationFrame(tick);
  };
  playing = requestAnimationFrame(tick);
}

// ---- start ----

function listen() {
  $("zoom-in").onclick = () => map.zoom(1.6);
  $("zoom-out").onclick = () => map.zoom(1 / 1.6);
  $("fit").onclick = () => map.fit();
  $("tilt").onclick = () => { map.tilted = !map.tilted; $("tilt").setAttribute("aria-pressed", map.tilted); map.fit(); };
  $("play").onclick = () => playing ? stop() : play();
  $("time").addEventListener("input", () => { stop(); setDay(+$("time").value); });
  const scrub = e => {
    if (!ships.length) return;
    stop();
    setDay(end * Math.min(1, Math.max(0, (e.offsetX - PAD.l) / ($("chart").clientWidth - PAD.l - PAD.r))));
  };
  $("chart").addEventListener("pointerdown", e => { $("chart").setPointerCapture(e.pointerId); scrub(e); });
  $("chart").addEventListener("pointermove", e => { if (e.buttons || (e.pointerType === "mouse" && !playing)) scrub(e); });
  new ResizeObserver(chart).observe($("chart"));
  addEventListener("hashchange", () => { const m = chosen(); if (m !== mission) pick(m); });
}
const chosen = () => MISSIONS.find(m => m.id === location.hash.slice(1)) ?? MISSIONS[0];

try {
  const catalog = await getJSON("/api/catalog");
  names = Object.fromEntries(catalog.bodies.map(b => [b.id, b.name]));
  major = new Set(catalog.bodies.filter(b => b.major).map(b => b.id));
  menu();
  listen();
  await pick(chosen());
  for (const m of MISSIONS) summary(m, await solve(m));      // one at a time, so a slow backend stays usable
} catch (e) {
  failed(e);
}
