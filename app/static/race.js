// Sends several drives on the same trip and plays them side by side.

import { abilities, add, budgetsFor, capital, centerOf, duration, getJSON, lines, list, moonPasses, moonPassesNote, moonsOf, namesOf, num, offerPlaces, orbitsFor, skyFor, standing } from "./common.js";
import { Course, finishers, ignoredBurn, pace } from "./course.js";
import { DRIVES, GROUPS, aboutDrive } from "./drives.js";
import { SkyMap, around } from "./map.js";
import { Orbits, arrivalSpeed } from "./orbits.js";
import { player } from "./playback.js";
import { fitSlider } from "./sliders.js";

const $ = id => document.getElementById(id);
const DAY_MS = 86400000, C_KM_S = 299792.458, MOST = 6, PARALLEL = 4, PLAY_MS = 15000;
const PLACES = ["1st", "2nd", "3rd", "4th", "5th", "6th"];
const START = ["nerva", "orion", "discovery2", "daedalus2"], PAYLOAD = 500;      // t

const css = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const exact = x => x.toLocaleString("en", { maximumSignificantDigits: 6 });
const typed = box => parseFloat(box.value.replace(/,/g, ""));

class RaceMap extends SkyMap {
  toFit(s) {
    const paths = s.racers.flatMap(r => r.course.trip.path.pos);
    return paths.length ? [[0, 0, 0], ...paths] : super.toFit(s);
  }

  /** Each route, with the part already flown on top.  The base class calls this below the bodies and labels. */
  trails(g) {
    const s = this.scene;
    for (const { course, slot } of s.racers) {
      const { path } = course.trip, color = css(`--ship-${slot}`), n = path.day.findLastIndex(d => d <= s.day) + 1;
      g.globalAlpha = 0.35;
      this.line(g, path.pos, color, 1.5);
      g.globalAlpha = 1;
      for (let i = 0; i < Math.min(n, path.thrust.length);) {      // one stroke per run of burning or coasting
        let j = i;
        while (j < n && j < path.thrust.length && path.thrust[j] === path.thrust[i]) j++;
        const run = path.pos.slice(i, Math.min(j + 1, n));
        if (j >= n) run.push(course.at(s.day, s.eph));
        this.line(g, run, color, path.thrust[i] ? 5 : 2.5);
        i = j;
      }
    }
  }

  draw() {
    super.draw();
    const s = this.scene;
    if (!s) return;
    const g = this.canvas.getContext("2d"), ink = css("--ink"), bg = css("--bg");
    const flying = s.racers.filter(r => r.course.state(s.day) === "flying")       // a body's dot marks the others
      .map(r => ({ name: r.name, color: css(`--ship-${r.slot}`), at: this.px(r.course.at(s.day, s.eph)) }));
    for (const { at: [x, y] } of flying) this.labels.push([x - 8, y - 9, x + 8, y + 6]);     // names keep off the ships
    for (const { at, name } of flying) this.label(g, at, name, ink, bg, 13);
    for (const { at: [x, y], color } of flying) {
      g.beginPath();
      g.moveTo(x, y - 9); g.lineTo(x + 8, y + 6); g.lineTo(x - 8, y + 6); g.closePath();
      g.fillStyle = color; g.fill(); g.strokeStyle = bg; g.lineWidth = 2; g.stroke();
    }
  }
}

const map = new RaceMap($("map"));
let catalog, orbiting, names, major, ships = [];
let query, sky = null, clock = null, spot = 0, request = null;
const solved = new Map();                        // request text: { trip } or { problem }

const when = d => new Date(Date.parse(query.date) + d * DAY_MS).toLocaleString("en-GB", {
  day: "numeric", month: "short", year: "numeric", timeZone: "UTC",
  ...(clock && clock.last < 30 && { hour: "2-digit", minute: "2-digit" }) });

// ---- ships ----

const driveOf = s => DRIVES.find(d => d.id === s.drive);
const engine = s => ({ isp_s: driveOf(s).isp_s, thrust_n: driveOf(s).thrust_n * s.count, dry_t: s.dry_t, propellant_ratio: s.ratio });
const fresh = (drive, dry_t, ratio) => ({ drive, count: DRIVES.find(d => d.id === drive).engines ?? 1, dry_t, ratio });

function join(ship) {
  const slot = [1, 2, 3, 4, 5, 6].find(n => !ships.some(s => s.slot === n));
  ships.push({ ...ship, slot });
}

/** The drive's name without its description, numbered where a drive races more than once. */
function nameShips() {
  const seen = {};
  for (const s of ships) {
    const base = driveOf(s).name.split(",")[0], n = seen[base] = (seen[base] ?? 0) + 1;
    s.name = n > 1 ? `${base} (${n})` : base;
  }
}

/** Why the planner can't take this ship, if it can't. */
function shipProblem(s) {
  const { ship } = catalog.limits, [slow, fast] = budgetsFor(catalog, $("origin").value, $("destination").value);
  if (!(s.count >= 1 && Number.isInteger(s.count))) return "The number of engines must be a whole number.";
  for (const [key, label, v] of [["dry_t", "Payload mass", s.dry_t], ["propellant_ratio", "Propellant to payload", s.ratio]]) {
    const [lo, hi] = ship[key];
    if (!(v >= lo && v <= hi)) return `${label} must be from ${num(lo)} to ${num(hi)}.`;
  }
  const can = abilities(engine(s)), [weak, strong] = ship.start_g;
  if (can.dv < slow || can.dv > fast) return `This ship has ${num(can.dv)} km/s of delta-v. The planner covers ${num(slow)} to ${num(fast)}.`;
  if (can.start < weak) return `Starts at only ${num(can.start, 2)} g, too weak for the planner. Give it more engines, less payload or less propellant.`;
  if (can.start > strong) return `Starts at ${num(can.start)} g. The planner stops at ${num(strong)}.`;
}

const BOXES = { count: ["Number of engines", ""], dry_t: ["Payload mass", "t"], ratio: ["Propellant to payload", ": 1"] };

function drawShips() {
  nameShips();
  $("ships").replaceChildren();
  for (const s of ships) {
    const card = add($("ships"), "div", null, "ship-card"), pick = add(card, "div", null, "pick"), select = add(pick, "select");
    card.style.setProperty("--ship", `var(--ship-${s.slot})`);
    for (const [g, label] of Object.entries(GROUPS)) {
      const box = add(select, "optgroup");
      box.label = label;
      for (const d of DRIVES) if (d.group === g) box.append(new Option(d.name, d.id));
    }
    select.value = s.drive;
    select.setAttribute("aria-label", `Drive of ship ${ships.indexOf(s) + 1}`);
    select.onchange = () => { Object.assign(s, fresh(select.value, s.dry_t, s.ratio)); drawShips(); changed(); };
    const drop = add(pick, "button", "×");
    drop.type = "button";
    drop.setAttribute("aria-label", `Remove ${s.name}`);
    drop.disabled = ships.length < 2;
    drop.onclick = () => { ships = ships.filter(x => x !== s); drawShips(); $("add-ship").focus(); changed(); };
    s.sum = add(card, "p");
    const more = add(card, "details");
    more.open = !!s.open;
    more.ontoggle = () => { s.open = more.open; };
    add(more, "summary", "Change this ship");
    s.boxes = {};
    for (const [key, [label, unit]] of Object.entries(BOXES)) {
      const row = add(more, "div", null, "slider"), id = `${key}-${s.slot}`;
      add(row, "label", label).htmlFor = id;
      const cell = add(row, "span", null, "number"), box = s.boxes[key] = add(cell, "input");
      box.id = id; box.inputMode = "decimal"; box.autocomplete = "off"; box.value = exact(s[key]);
      add(cell, "span", unit);
      box.oninput = () => { s[key] = typed(box); describe(s); changed(600); };
    }
    s.about = add(more, "p");
    describe(s);
  }
  $("add-ship").disabled = ships.length >= MOST;
}

function describe(s) {
  const problem = shipProblem(s), can = abilities(engine(s)), d = driveOf(s), engines = d.engine_t * s.count;
  s.about.textContent = `${GROUPS[d.group]}. ${aboutDrive(d, s.count)}`;
  const link = add(s.about, "a", "Source");
  link.href = d.source; link.target = "_blank"; link.rel = "noopener";
  s.sum.className = problem ? "warn" : "";
  s.sum.textContent = problem ?? `${num(can.dv)} km/s of delta-v, starts at ${num(can.start, 2)} g, leaves weighing ${num(s.dry_t * (1 + s.ratio))} t${engines >= s.dry_t ? `. The engine${s.count > 1 ? "s weigh" : " weighs"} ${num(engines)} t, as much as the whole payload or more` : ""}`;
}

// ---- solving ----

let timer;
function changed(delay = 0) {
  clearTimeout(timer);
  timer = setTimeout(run, delay);
}
function status(text, error) { $("status").textContent = text; $("status").classList.toggle("error", !!error); }

function readForm() {
  const q = { origin: $("origin").value, destination: $("destination").value, date: $("date").value, may_wait: $("may-wait").checked };
  const [from, to] = catalog.limits.date;
  if (!q.date || q.date < from || q.date > to) return { problem: `Pick a date from ${from.slice(0, 4)} to ${to.slice(0, 4)}.` };
  if (q.origin === q.destination) return { problem: "Pick two different bodies." };
  const wrong = orbiting.read(q);
  return wrong ? { problem: wrong } : { q };
}

async function solveShip(body, signal) {
  const r = await fetch("/api/trips", { method: "POST", body, signal });
  if (!r.ok) return { problem: (await r.json()).error };
  const all = [];
  let problem;
  for await (const { trip, error } of lines(r.body)) {
    if (trip) all.push(trip);
    if (error) problem = `The solve failed: ${error}`;
  }
  const best = standing(all).sort((a, b) => a.arrive_day - b.arrive_day)[0];
  return best ? { trip: best } : { problem: problem ?? "No trip found with this much delta-v." };
}

async function run() {
  request?.abort();
  request = null;
  stop();
  const { q, problem } = readForm();
  $("results").classList.toggle("stale", !!problem);
  if (problem) return status(problem, true);
  const mine = request = new AbortController(), signal = mine.signal, start = performance.now();
  if (q.origin !== query?.origin || q.destination !== query?.destination) map.touched = false;   // a new route needs a new view
  query = q;
  history.replaceState(null, "", "#" + address());
  $("to-planner").href = "./#" + new URLSearchParams(q);
  for (const s of ships) {
    const issue = shipProblem(s);
    s.key = JSON.stringify(orbiting.ask({ ...q, ship: engine(s) }, q.origin, q.destination));
    s.result = issue ? { problem: issue } : solved.get(s.key);
  }
  const todo = [...new Set(ships.filter(s => !s.result).map(s => s.key))], all = todo.length;
  let left = all;
  const say = () => {
    const t = Math.round((performance.now() - start) / 1000);
    status(`Solving. ${all - left} of ${all} ships done${t > 1 ? `, ${t} s` : ""}. Weak engines take longest.`);
  };
  const ticker = all ? setInterval(say, 250) : 0;
  try {
    if (all) say();
    await refresh(signal);
    await Promise.all(Array.from({ length: PARALLEL }, async () => {
      while (todo.length) {
        const key = todo.shift(), result = await solveShip(key, signal);
        solved.set(key, result);
        if (solved.size > 200) solved.delete(solved.keys().next().value);
        for (const s of ships) if (s.key === key) s.result = result;
        left--;
        await refresh(signal);
      }
    }));
    status(all ? `Solved in ${num((performance.now() - start) / 1000, 2)} s.` : "");
  } catch (e) {
    if (signal.aborted) return;
    mine.abort();                                // no point in solving the others
    status(e instanceof TypeError ? "Can't reach the solver. Check that the server is still running, then change any input to try again."
      : `The solve failed: ${e.message}`, true);
  } finally {
    clearInterval(ticker);
    if (request === mine) request = null;
  }
}

/** Show the race as far as it is solved. */
async function refresh(signal) {
  const ends = ships.map(s => s.result?.trip?.arrive_day ?? 0), need = Math.max(1, ...ends), { date, origin, destination } = query;
  const center = centerOf(catalog, origin, destination), key = [date, center, origin, destination].join();
  // over 40,000 days only the time around each arrival is known
  if (sky?.key !== key || sky.days < need || need > 40000 && sky.ends !== ends.join()) {
    const [orbits, eph] = await Promise.all([sky?.key === key ? sky.orbits : orbitsFor(catalog, date, [origin, destination], signal, center),
      skyFor(catalog, date, ends, signal, center)]);
    if (need > 40000 || !(sky?.key === key && sky.days >= need)) sky = { key, orbits, eph, days: need, ends: ends.join() };   // another ship may have fetched more
  }
  if (signal.aborted) return;
  for (const s of ships) {
    s.trip = s.result?.trip;
    s.course = s.trip && new Course(s.trip, query.origin, query.destination);
  }
  map.showMoons(catalog, query.date);
  map.scene = { orbits: sky.orbits, eph: sky.eph, day: 0, names, major, origin: query.origin, destination: query.destination,
    racers: ships.filter(s => s.course), ...around(catalog, sky.eph, sky.orbits) };
  if (map.touched) map.draw(); else map.fit();
  setClock();
  drawLanes();
  results();
  setSpot(0);
}

// ---- results ----

function results() {
  for (const id of ["answer", "order", "notes"]) $(id).replaceChildren();
  const order = finishers(ships), first = order[0], open = ships.some(s => !s.result);
  const route = capital(`${names[query.origin]} to ${names[query.destination]}`);
  if (first) {
    const next = order[1], gap = next && next.trip.arrive_day - first.trip.arrive_day;
    add($("answer"), "p", open ? `${first.name} leads so far` : !next ? `${first.name} finishes alone` : `${first.name} wins`, "big");
    add($("answer"), "p", `${route} in ${duration(first.trip.arrive_day)}${next ? `, ${duration(gap)} ahead of ${next.name}` : ""}.`, "how");
  } else {
    add($("answer"), "p", open ? "Solving" : "No ship gets there", "big");
    add($("answer"), "p", open ? `${route}.` : `${route}. Try more propellant${query.may_wait ? "" : ", or let the ships wait for a better date"}.`, "how");
  }
  for (const s of [...order, ...ships.filter(s => !s.trip)]) {
    const li = add($("order"), "li"), t = s.trip;
    li.style.setProperty("--ship", `var(--ship-${s.slot})`);
    add(li, "i", null, "chip");
    add(li, "b", t ? `${PLACES[order.indexOf(s)]}: ${s.name}` : s.name);
    add(li, "span", t ? duration(t.arrive_day) : s.result ? "Out" : "Solving…", "time");
    if (!t) { if (s.result) add(li, "small", s.result.problem); continue; }
    add(li, "small", t.depart_day >= 1 ? `Waits ${duration(t.depart_day)}, then flies ${duration(t.arrive_day - t.depart_day)}` : "Leaves at once");
    if (t.via?.length) add(li, "small", `Flyby of ${list(t.via.map(b => names[b]))}`);
    for (const e of t.events) if (moonPasses(e, names)) add(li, "small", moonPasses(e, names));
    add(li, "small", `Arrives ${when(t.arrive_day)}`);
    const share = t.peak_speed_km_s / C_KM_S;
    add(li, "small", `Top speed ${num(t.peak_speed_km_s)} km/s${share > 0.01 ? `, ${num(100 * share, 2)}% of light speed` : ""}`);
    for (const [label, text] of arrivalSpeed(t, query.destination, names[query.destination]).slice(0, 2)) add(li, "small", `${label}: ${text}`);
    const used = s.dry_t * (1 + s.ratio) * -Math.expm1(-t.dv_used_km_s / abilities(engine(s)).ve);
    add(li, "small", `Burns ${num(used)} of ${num(s.dry_t * s.ratio)} t of propellant`);
    const burn = ignoredBurn(t);
    if (t.model === "estimate") add(li, "small", "The precise solve failed, so this is a fast estimate.", "warn");
    if (burn > 0.02) add(li, "small", `Burns take ${num(100 * burn, 2)}% of this trip but were solved as instant. The real trip would be slower.`, "warn");
    if (t.inside_sun_limit && t.center) add(li, "small", `Passes too close to ${names[t.center]}.`, "warn");
    else if (t.inside_sun_limit) add(li, "small", `Passes ${num(t.sun_min_au, 2)} AU from the Sun, inside the ${catalog.sun_min_au} AU limit.`, "warn");
    if (t.limited_by === "acceleration") add(li, "small", "Held back by thrust. Less propellant would make it faster.");
    const a = add(li, "a", "Open in the planner");
    a.href = "./#" + new URLSearchParams({ ...query, ...engine(s), drive: s.drive });
  }
  const note = text => add($("notes"), "p", text);
  note("Times count from the date, waiting included.");
  const fair = ships.every(s => s.dry_t === ships[0].dry_t && s.ratio === ships[0].ratio);
  note((fair ? "Every ship has the same payload and propellant, so this compares engines." : "The ships differ in payload or propellant, so this compares ships as well as engines.")
    + " Payload means everything but propellant, the engine included.");
  if (ships.some(s => driveOf(s).group === "fiction")) note("Drives from science fiction are marked in their notes, which say what is estimated.");
  if (ships.some(s => driveOf(s).note.includes("Solar powered"))) note("Solar-powered drives lose thrust far from the Sun. The planner keeps it constant.");
  const planet = centerOf(catalog, query.origin, query.destination), away = moonsOf(catalog).filter(m => [query.origin, query.destination].includes(m.id));
  if (planet) note(`Only ${names[planet]}'s gravity pulls on the ships on the way, not the Sun's.`);
  else for (const m of away) {
    const dated = ships.map(s => s.trip?.events.find(e => e.body === m.id)).filter(Boolean).map(e => !!e.moon_dates);
    note(`At ${names[m.id]}, the trip includes ${names[m.planet]}'s gravity from ${num(m.from_planet_km)} km out. ${!dated.includes(true) ? "Where the moon is on its orbit that day isn't counted."
      : `It goes by where the moon is on the day${dated.includes(false) ? ", except for ships with very weak engines" : ""}.`}`);
  }
  const swings = away.filter(m => ships.some(s => s.trip?.events.some(e => e.body === m.id && e.moons?.length)));
  if (!planet && swings.length) note(moonPassesNote(swings.map(m => names[m.planet]), !ships.some(s => s.trip?.moon_guess)));
  for (const [text] of orbiting.notes(query, [query.origin, query.destination])) note(text);
}

// ---- lanes and time ----

function drawLanes() {
  $("lanes").replaceChildren();
  for (const s of ships) {
    const lane = add($("lanes"), "div", null, "lane"), name = add(lane, "div", null, "name");
    lane.style.setProperty("--ship", `var(--ship-${s.slot})`);
    add(name, "i", null, "chip"); add(name, "span", s.name);
    s.lane = { box: lane, bar: add(add(lane, "div", null, "track"), "i"), now: add(lane, "div", null, "now") };
  }
}

function setClock() {
  const order = finishers(ships);
  clock = null;
  if (order.length) {
    const first = order[0].trip.arrive_day, last = order.at(-1).trip.arrive_day;
    clock = { ...pace(first, last, $("clock").value === "steady"), last };
  }
  $("play").disabled = $("time").disabled = !clock;
  $("marks").replaceChildren();
  for (const s of order) {
    const mark = add($("marks"), "i");
    mark.style.left = `${100 * clock.at(s.trip.arrive_day)}%`;
    mark.style.setProperty("--ship", `var(--ship-${s.slot})`);
  }
}

function setSpot(u) {
  spot = u;
  const day = clock ? clock.day(u) : 0, order = finishers(ships);
  map.scene.day = day;
  map.draw();
  $("time").value = u;
  $("time").setAttribute("aria-valuetext", when(day));
  const box = $("readout");
  box.replaceChildren();
  add(box, "b", when(day));
  if (clock) add(box, "span", `${duration(day)} gone${playback.playing ? `, ${duration(clock.rate(u) * playback.rate / PLAY_MS * 1000)} a second` : ""}`);
  for (const s of ships) {
    if (!s.lane) continue;                       // just added
    const { box: lane, bar, now } = s.lane;
    if (!s.course) { now.textContent = s.result ? "Out of the race" : "Solving…"; continue; }
    const { state, share, speed, burning } = s.course.progress(day);
    lane.classList.toggle("arrived", state === "arrived");
    bar.style.width = `${100 * share}%`;
    now.textContent = state === "waiting" ? `Waiting at ${names[query.origin]}`
      : state === "arrived" ? `${PLACES[order.indexOf(s)]}, ${duration(s.trip.arrive_day)}`
      : `${num(speed)} km/s, ${burning ? "engine on" : "coasting"}`;
  }
}

const playback = player({
  button: $("play"), near: "flybys and arrivals",
  length: () => clock ? PLAY_MS : 0,
  at: () => spot * PLAY_MS, go: ms => setSpot(ms / PLAY_MS), paused: () => setSpot(spot),
  moments: () => finishers(ships).flatMap(s => s.trip.events.filter(e => e.type === "flyby" || e.type === "arrive"))
    .map(e => clock.at(e.day) * PLAY_MS),
});
const { stop } = playback;

// ---- start ----

function setRatio(v) { $("ratio").value = exact(v); $("ratio-slide").value = Math.log10(v); }

function listen() {
  for (const id of ["origin", "destination", "date", "may-wait"]) $(id).addEventListener("change", () => { ships.forEach(describe); changed(); });
  $("swap").onclick = () => {
    [$("origin").value, $("destination").value] = [$("destination").value, $("origin").value];
    ships.forEach(describe);
    changed();
  };
  const everyone = (v, delay) => {
    const [lo, hi] = catalog.limits.ship.propellant_ratio, bad = !(v >= lo && v <= hi);
    $("ratio").setAttribute("aria-invalid", bad);
    if (bad) return status(`Propellant to payload must be from ${num(lo)} to ${num(hi)}.`, true);
    for (const s of ships) { s.ratio = v; s.boxes.ratio.value = exact(v); describe(s); }
    changed(delay);
  };
  $("ratio-slide").addEventListener("input", () => {
    const v = +(10 ** $("ratio-slide").value).toPrecision(3);
    $("ratio").value = exact(v);
    everyone(v, 350);
  });
  $("ratio").addEventListener("input", () => {
    const v = typed($("ratio"));
    if (v > 0) $("ratio-slide").value = Math.log10(v);
    everyone(v, 600);
  });
  $("add-ship").onclick = () => {
    const unused = DRIVES.find(d => d.group === "proposed" && !ships.some(s => s.drive === d.id)) ?? DRIVES[0], v = typed($("ratio"));
    join(fresh(unused.id, ships.at(-1).dry_t, v > 0 ? v : 2));
    drawShips();
    $("ships").lastChild.querySelector("select").focus();
    changed();
  };
  $("controls").addEventListener("submit", e => { e.preventDefault(); changed(); });
  $("zoom-in").onclick = () => map.zoom(1.6);
  $("zoom-out").onclick = () => map.zoom(1 / 1.6);
  $("fit").onclick = () => map.fit();
  $("tilt").onclick = () => {
    map.tilted = !map.tilted;
    $("tilt").setAttribute("aria-pressed", map.tilted);
    map.fit();
  };
  $("time").addEventListener("input", () => { stop(); setSpot(+$("time").value); });
  $("clock").addEventListener("change", () => {
    if (!clock) return;
    const day = clock.day(spot);                 // stay at the same moment
    setClock();
    setSpot(clock.at(day));
  });
}

/** The race as an address, so that it can be bookmarked. */
function address() {
  const p = new URLSearchParams(query);
  for (const s of ships) p.append("ship", [s.drive, s.count, s.dry_t, s.ratio].join("~"));
  return p;
}

function fromAddress() {
  const now = new Date(), pad = n => String(n).padStart(2, "0"), p = new URLSearchParams(location.hash.slice(1));
  const places = id => names[id] && id !== "sun";
  $("origin").value = places(p.get("origin")) ? p.get("origin") : "earth";
  $("destination").value = places(p.get("destination")) ? p.get("destination") : "mars";
  $("date").value = /^\d{4}-\d\d-\d\d$/.test(p.get("date")) ? p.get("date") : `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  $("may-wait").checked = p.get("may_wait") !== "false";
  orbiting.fill(p);
  for (const text of p.getAll("ship").slice(0, MOST)) {
    const [drive, count, dry_t, ratio] = text.split("~");
    if (!DRIVES.some(d => d.id === drive)) continue;
    const s = fresh(drive, +dry_t > 0 ? +dry_t : PAYLOAD, +ratio > 0 ? +ratio : 2);
    if (+count >= 1) s.count = Math.round(+count);
    join(s);
  }
  if (!ships.length) for (const id of START) join(fresh(id, PAYLOAD, 2));
  setRatio(ships[0].ratio);
}

try {
  catalog = await getJSON("/api/catalog");
  names = namesOf(catalog);
  major = new Set(catalog.bodies.filter(b => b.major).map(b => b.id));
  for (const id of ["origin", "destination"]) offerPlaces($(id), catalog);
  [$("date").min, $("date").max] = catalog.limits.date;
  if (!catalog.limits.ship) status("This solver can't describe ships by their engine, so there is nothing to race.", true);
  else {
    fitSlider($("ratio-slide"), catalog.limits.ship.propellant_ratio);
    orbiting = new Orbits($("orbit-options"), catalog, { few: true, shown: () => [$("origin").value, $("destination").value], changed });
    listen();
    fromAddress();
    drawShips();
    changed();
  }
} catch (e) {
  status("Can't reach the solver. Start the server, then reload this page.", true);
}
