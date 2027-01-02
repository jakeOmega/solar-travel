// The page that builds vehicles out of stages, saves them and tries them out.
import { G0, aboutHeld } from "./ascent.js";
import { add, duration, getJSON, list, moonsOf, namesOf, num, offerPlaces } from "./common.js";
import { DRIVES, GROUPS } from "./drives.js";
import { EXAMPLES } from "./examples.js";
import { fromFile, get, isExample, newId, offer, remove, same, save, saved, toFile } from "./garage.js";
import { JETS, JET_GROUPS } from "./jets.js";
import { groundOf } from "./surface-data.js";
import { aboutTypical } from "./typical.js";
import { JET_ISP, LIMITS, OTHERS, USUAL_HEAT, USUAL_PRESS, fromAddress, inAddress, lift, mostPayload, own, problemIn, ride, sortie, visit } from "./vehicle.js";

const $ = id => document.getElementById(id);
const exact = x => x.toLocaleString("en", { maximumSignificantDigits: 6 }), typed = input => input.value.trim() ? +input.value.replace(/,/g, "") : NaN;
const time = s => duration(s / 86400), tons = t => t < 1 ? `${num(t * 1000)} kg` : `${num(t)} t`;
let catalog, names, grounds, v, turn = 0, timer;

const FIELDS = [["isp_s", "Specific impulse, s"], ["thrust_n", "Thrust, N"], ["dry_t", "Empty mass, t"], ["propellant_t", "Propellant, t"]];
const JET_FIELDS = [["isp_s", "Specific impulse in air, s"], ["thrust_n", "Thrust in air, N"], ["top", "Works up to, m/s"], ["heat", "Heat the ship can take, kW/m²"]];
const JET_KINDS = [["oxygen", "Burns fuel with the air, so it needs Earth's oxygen"], ["ram", "Gives nothing standing still, like a ramjet"], ["turns", "One engine with the rocket, so only one runs at a time"]];
const jetOf = s => JETS.find(j => j.id === s.jet?.drive);
const driveOf = s => DRIVES.find(d => d.id === s.drive);
const title = (s, i) => s.name || `Stage ${i + 1}`;
const status = (text, error) => { $("status").textContent = text; $("status").classList.toggle("error", !!error); };

function newStage() {
  const d = DRIVES.find(d => d.id === "rl10b2");
  return { name: "", drive: d.id, count: 1, isp_s: d.isp_s, thrust_n: d.thrust_n, dry_t: 3, propellant_t: 20 };
}

// ---- the form ----

/** Fills the whole form from v, after it changed by more than what is typed in one box. */
function fill() {
  $("name").value = v.name;
  $("payload").value = exact(v.payload_t);
  $("press").value = exact(v.press_kpa ??= USUAL_PRESS);
  for (const id of ["payload", "press"]) $(id).setAttribute("aria-invalid", false);
  $("returns").checked = v.returns;
  for (const k of OTHERS) {
    offer($(k), v[k]);
    for (const o of [...$(k).options]) if (o.value === v.id) o.remove();
    // one that differs from what is saved counts as the saved one here, since that is what will be used
    $(k).value = v[k] ? get(v[k].id) ? v[k].id : "link" : "";
  }
  $("stages").replaceChildren(...v.stages.map(card).reverse());
  $("add-top").disabled = $("add-bottom").disabled = v.stages.length >= LIMITS.stages;
  changed();
}

/** The form for one stage.  They stand as on the pad, so the first to burn is at the bottom. */
function card(s, i) {
  const li = document.createElement("li"), head = add(li, "header"), last = v.stages.length - 1;
  li.className = "card";
  head.className = "wide";
  add(head, "b", last ? i ? i === last ? "Top stage, burns last" : `Burns ${["", "second", "third", "fourth", "fifth", "sixth", "seventh"][i]}` : "Bottom stage, burns first" : "Only stage");
  const button = (text, label, off, act) => {
    const b = add(head, "button", text);
    b.type = "button"; b.disabled = off; b.onclick = act;
    b.setAttribute("aria-label", `${label} ${title(s, i)}`);
  };
  const swap = j => () => { [v.stages[i], v.stages[j]] = [v.stages[j], v.stages[i]]; fill(); };
  button("↑", "Move up", i === last, swap(i + 1));
  button("↓", "Move down", !i, swap(i - 1));
  button("Remove", "Remove", !last, () => { v.stages.splice(i, 1); fill(); });
  const box = (label, value, wide) => {
    const l = add(li, "label", label + " "), input = add(l, "input");
    if (wide) l.className = "wide";
    input.autocomplete = "off"; input.value = value;
    return input;
  };
  const name = box("Name", s.name, true);
  name.maxLength = 60; name.placeholder = `Stage ${i + 1}`;
  name.addEventListener("input", () => { s.name = name.value.trim(); changed(400); });
  const drives = add(add(li, "label", "Drive "), "select"), d = driveOf(s);
  drives.append(new Option("My own engine", ""));
  for (const [g, label] of Object.entries(GROUPS)) {
    const group = add(drives, "optgroup");
    group.label = label;
    for (const d of DRIVES) if (d.group === g) group.append(new Option(d.name, d.id));
  }
  drives.value = d ? d.id : "";
  const count = box("Number of engines", s.count), inputs = {};
  count.inputMode = "numeric";
  const show = () => { for (const k of ["isp_s", "thrust_n"]) { inputs[k].value = exact(s[k]); inputs[k].setAttribute("aria-invalid", false); } count.value = s.count; count.closest("label").hidden = !driveOf(s); };
  drives.addEventListener("change", () => {
    const d = DRIVES.find(d => d.id === drives.value);
    s.drive = d?.id ?? "";
    s.count = d?.engines ?? 1;
    if (d) { s.isp_s = d.isp_s; s.thrust_n = d.thrust_n * s.count; }
    show();
    changed();
  });
  count.addEventListener("input", () => {
    const n = typed(count), bad = !(Number.isInteger(n) && n >= 1 && n <= LIMITS.count[1]);
    count.setAttribute("aria-invalid", bad);
    if (bad) return;
    s.count = n; s.thrust_n = driveOf(s).thrust_n * n;
    show();
    changed(400);
  });
  for (const [key, label] of FIELDS) {
    const input = inputs[key] = box(label, Number.isFinite(s[key]) ? exact(s[key]) : "");
    input.inputMode = "decimal";
    input.addEventListener("input", () => {
      s[key] = typed(input);
      input.setAttribute("aria-invalid", !(s[key] >= LIMITS[key][0] && s[key] <= LIMITS[key][1]));
      if (key === "isp_s" || key === "thrust_n") { s.drive = ""; s.count = 1; drives.value = ""; count.closest("label").hidden = true; }
      changed(500);
    });
  }
  add(li, "p", null, "hint wide sum");
  air(li, s);
  show();
  return li;
}

/** The part of a stage's form with its second kind of engine, which breathes air */
function air(li, s) {
  const box = add(li, "div", null, "wide air"), jets = add(add(box, "label", "Second engine, for flying in air ", "wide"), "select"), j = s.jet, known = jetOf(s);
  jets.append(new Option("None", ""));
  for (const [g, label] of Object.entries(JET_GROUPS)) {
    const group = add(jets, "optgroup");
    group.label = label;
    for (const j of JETS) if (j.group === g) group.append(new Option(j.name, j.id));
  }
  jets.append(new Option("My own air-breathing engine", "own"));
  jets.value = known ? known.id : j ? "own" : "";
  const again = () => { const next = document.createElement("div"); air(next, s); const [fresh] = next.children; box.replaceWith(fresh); fresh.querySelector("select").focus(); };
  jets.addEventListener("change", () => {
    const d = JETS.find(j => j.id === jets.value);
    if (d) s.jet = { drive: d.id, count: 1, thrust_n: d.thrust_n, isp_s: d.isp_s, top: d.top, heat: d.heat ?? USUAL_HEAT, ram: !!d.ram, oxygen: !!d.oxygen, turns: !!d.turns };
    else if (jets.value) s.jet = { thrust_n: 1e6, isp_s: 0, top: 2000, heat: USUAL_HEAT, ram: false, oxygen: false, turns: false, ...s.jet, drive: "", count: 1 };
    else delete s.jet;
    again();
    changed();
  });
  if (!j) return;
  const inputs = {}, own = () => { if (j.drive) { j.drive = ""; j.count = 1; jets.value = "own"; note.hidden = count.closest("label").hidden = true; } };
  const field = (label, value) => { const input = add(add(box, "label", label + " "), "input"); input.autocomplete = "off"; input.value = value; return input; };
  const count = field("Number of engines", j.count);
  count.inputMode = "numeric";
  count.closest("label").hidden = !known;
  count.addEventListener("input", () => {
    const n = typed(count), bad = !(Number.isInteger(n) && n >= 1 && n <= LIMITS.count[1]);
    count.setAttribute("aria-invalid", bad);
    if (bad) return;
    j.count = n; j.thrust_n = jetOf(s).thrust_n * n;
    inputs.thrust_n.value = exact(j.thrust_n);
    inputs.thrust_n.setAttribute("aria-invalid", false);
    changed(400);
  });
  for (const [key, label] of JET_FIELDS) {
    const input = inputs[key] = field(label, Number.isFinite(j[key]) ? exact(j[key]) : "");
    input.inputMode = "decimal";
    input.addEventListener("input", () => {
      j[key] = typed(input);
      const [lo, hi] = key === "isp_s" ? JET_ISP : LIMITS[key];
      input.setAttribute("aria-invalid", !(j[key] >= lo && j[key] <= hi || key === "isp_s" && j[key] === 0));
      if (key !== "heat") own();     // that is the ship's
      changed(500);
    });
  }
  for (const [key, label] of JET_KINDS) {
    const l = add(box, "label", null, "check wide"), input = add(l, "input");
    input.type = "checkbox"; input.checked = j[key];
    add(l, "span", label);
    input.addEventListener("change", () => { j[key] = input.checked; own(); changed(); });
  }
  add(box, "p", "A specific impulse of 0 means that it uses no propellant. Thrust is that on the ground on Earth. The engine stays on board, so add its mass to the empty mass. Heat is that from rushing through the air, on a nose 1 m round.", "hint wide");
  const note = add(box, "p", known ? `${known.note}${known.engine_t ? ` One weighs ${tons(known.engine_t)}.` : ""}` : "", "hint wide");
  note.hidden = !known;
}

/** How the vehicle stands next to what is saved */
function showState() {
  const known = get(v.id), mine = known && !isExample(v.id);
  $("state").textContent = isExample(v.id) ? same(known, v) ? "An example" : "Changed from the example" : !mine ? "Not saved yet" : same(known, v) ? "Saved" : "Changed since you saved it";
  $("delete").hidden = !mine;
  $("copy").hidden = !mine;
}

function showLists() {
  const fillList = (box, all, none) => {
    box.replaceChildren();
    if (!all.length) add(box, "p", none);
    for (const one of all) {
      const b = add(box, "button");
      b.type = "button";
      b.setAttribute("aria-pressed", one.id === v.id);
      add(b, "span", one.name);
      add(b, "small", tons(own(one).mass));
      b.onclick = () => { v = structuredClone(get(one.id)); status(""); fill(); };
    }
  };
  fillList($("saved"), saved(), "Nothing yet. Save the vehicle here, or start from an example.");
  fillList($("examples"), EXAMPLES);
  $("export").disabled = !saved().length;
}

// ---- results ----

function changed(delay = 0) {
  turn++;
  clearTimeout(timer);
  const problem = !v.name ? "Give the vehicle a name." : problemIn(v);
  $("results").classList.toggle("stale", !!problem);
  $("save").disabled = $("copy").disabled = !!problem;
  status(problem ?? "", !!problem);
  if (problem) return;
  const params = new URLSearchParams({ ...inAddress(v), body: $("body").value, ground: $("ground").value });
  history.replaceState(null, "", "#" + params);
  const from = $("body").value, to = $("ground").value, trip = { ...inAddress(v), low_orbits: true, origin: from, destination: to !== from ? to : from === "earth" ? "mars" : "earth" };
  showState();
  showLists();
  draw();
  sums();
  $("to-planner").href = "./#" + new URLSearchParams(trip);
  $("to-ground").href = "surface.html#" + new URLSearchParams({ ...inAddress(v), way: "launch", body: $("body").value });
  for (const id of ["ascent", "descent"]) { $(id).replaceChildren(); add($(id), "p", "Working it out…"); }
  timer = setTimeout(() => tryOut(trip), Math.max(delay, 30));
}

function sums() {
  const stack = own(v);
  for (const id of ["answer", "table", "notes"]) $(id).replaceChildren();
  add($("answer"), "p", `${num(stack.dv)} km/s`, "big");
  add($("answer"), "p", `Delta-v of ${v.name} with ${v.payload_t ? `${tons(v.payload_t)} of payload` : "no payload"}.`, "how");
  const dl = add($("answer"), "dl"), row = (a, b) => { add(dl, "dt", a); add(dl, "dd", b); };
  row("Mass with full tanks", tons(stack.mass));
  row("Propellant", tons(v.stages.reduce((t, s) => t + s.propellant_t, 0)));
  row(v.stages[0].jet ? "Starts at, on the rocket alone" : "Starts at", `${num(stack.accel / G0, 2)} g`);
  row("All burns together", time(stack.burn));
  const table = add($("table"), "table"), head = add(add(table, "thead"), "tr"), rows = add(table, "tbody");
  for (const text of ["In burn order", "km/s", "g", "Burns"]) add(head, "th", text).scope = "col";
  stack.stages.forEach((s, i) => {
    const tr = add(rows, "tr");
    for (const text of [title(s, i), num(s.dv / 1e3), `${num(s.accel / G0, 2)} to ${num(s.end / G0, 2)}`, time(s.burn).replace(/ minutes?/, " min").replace(/ seconds?/, " s")]) add(tr, "td", text);
    const sum = [...$("stages").children].reverse()[i].querySelector(".sum"), d = driveOf(s), parts = [[d?.engine_t, s.count], [jetOf(s)?.engine_t, s.jet?.count]].filter(([t]) => t), engines = parts.reduce((t, [one, n]) => t + one * n, 0), several = parts.reduce((t, [, n]) => t + n, 0) > 1;
    sum.replaceChildren(`${num(s.dv / 1e3)} km/s, pushing ${tons(s.full - s.dry_t - s.propellant_t)} above it.`);
    if (engines > s.dry_t) add(sum, "span", `The engine${several ? "s" : ""} alone weigh${several ? "" : "s"} ${tons(engines)}, more than this empty mass.`, "warn");
  });
  const say = (text, warn) => add($("notes"), "p", text, warn ? "warn" : ""), example = EXAMPLES.find(e => e.id === v.id);
  if (example) say(example.note);
  if (v.lander) say(`${v.lander.name} is part of the payload, so its own engines and propellant aren't in the delta-v above.`);
  if (v.stages.length > 1) say("Each stage burns until it is empty and is then dropped. The top one stays with the payload.");
  if (v.stages.some(s => s.jet)) say("Delta-v, acceleration and burn times here are the rockets' alone. What air-breathing engines add shows under Getting to orbit. They aren't used for landing.");
  say("Specific impulse and thrust are for vacuum. In thick air a real first stage does a little worse.");
  if (v.returns && v.stages.length > 1) say("Only the top stage comes back to land. The stages below it are dropped for good.");
}

/** A table of best and typical cases.  Gives what adds a line to it: its label and the two values. */
function compare(box) {
  const table = add(box, "table"), head = add(add(table, "thead"), "tr"), rows = add(table, "tbody");
  for (const text of ["", "Best case", "Typical"]) add(head, "th", text).scope = "col";
  return (label, ...both) => { const tr = add(rows, "tr"); add(tr, "th", label).scope = "row"; for (const text of both) add(tr, "td", text); };
}

/** Whether it, or its lander, gets to the ground and back up */
function tryDown(trip) {
  const ground = grounds.get($("ground").value), altitude = ground.orbit.usual * 1e3, place = names[ground.id], box = $("descent"), on = v.lander, name = (on ?? v).name;
  const { problem, down, up, stuck, lacks, strands, have } = on ? visit(v, ground, altitude, place) : sortie(v, ground, altitude, place);
  box.replaceChildren();
  if (problem) {
    add(box, "p", problem, on ? "warn" : "");
    if (!on) add(box, "p", "That doesn't matter if it stays in orbit. It could carry a lander, which you choose under Lands with.", "hint");
  } else {
    add(box, "p", `${name} leaves an orbit ${num(ground.orbit.usual)} km above ${place} with full tanks, lands${up ? " and gets back to that orbit" : ""}.`);
    if (stuck) add(box, "p", stuck, on ? "warn" : "");
    if (on && trip.destination === ground.id) { trip.to_surface = true; $("to-planner").href = "./#" + new URLSearchParams(trip); }
  }
  if (down) {
    for (const text of [lacks && `That holds only in the best case. Typically, ${lacks}`, strands]) if (text) add(box, "p", text, "warn");
    const line = compare(box);
    line("It has, km/s", num(have), num(have));
    line("Landing takes", num(down.dv), num(down.typical));
    if (up) {
      line("Left for going up", num(up.have), num(up.typical.have));
      line("Going up takes", num(up.dv), num(up.typical.dv));
    }
    const dl = add(box, "dl"), row = (a, b) => { add(dl, "dt", a); add(dl, "dd", b); };
    if (down.drops.length) row("Drops on the way", list(down.drops));
    if (up?.leaves.length) row("Stays on the ground", list(up.leaves));
    add(box, "p", aboutTypical({ up, down: down.air ? "air" : "ground" }), "hint");
  }
  if (!problem) Object.assign(add(box, "a", "See it land"), { href: "surface.html#" + new URLSearchParams({ ...inAddress(v), way: "land", body: ground.id }) });
}

/** Whether it gets to orbit, and with how much */
async function tryOut(trip) {
  const mine = ++turn, ground = grounds.get($("body").value), altitude = ground.orbit.usual * 1e3, place = names[ground.id], box = $("ascent");
  await new Promise(done => setTimeout(done, 20));
  if (mine !== turn) return;
  const on = v.launcher, trip1 = on ? ride(v, ground, altitude, place) : lift(v, v.payload_t, ground, altitude, place), by = on ?? v;
  box.replaceChildren();
  const where = `a circular orbit ${num(ground.orbit.usual)} km above ${place}`;
  const typical = trip1.typical;
  if (trip1.problem) {
    add(box, "p", trip1.problem, on ? "warn" : "");
    if (!on) add(box, "p", "That doesn't matter if it starts in orbit. Otherwise choose a launcher under Gets to orbit, or change the stages.", "hint");
  } else {
    add(box, "p", on ? `${on.name} takes it to ${where}, with its tanks still full.` : `It gets to ${where} with its full payload.`);
    if (typical.problem) add(box, "p", `That holds only in the best case. Typically, ${typical.problem}`, "warn");
    trip.from_surface = true;
    $("to-planner").href = "./#" + new URLSearchParams(trip);
  }
  if (trip1.dv) {
    const both = compare(box), line = (label, show) => both(label, show(trip1), show(typical));
    const { gone, alone } = trip1.flight, breathed = gone > 1e3 * trip1.dv + 1 ? gone / 1e3 - trip1.dv : 0;
    line(breathed ? "Propellant to orbit, as rocket delta-v, km/s" : "Delta-v to orbit, km/s", c => num(c.dv));
    line(on ? "The launcher has" : "It has", c => num(c.have));
    line("Left in orbit", c => c.have < c.dv ? "none" : num(c.have - c.dv));
    if (trip1.landing) line("Kept to land again, t", c => num(c.reserve));
    const dl = add(box, "dl");
    add(dl, "dt", "Time to orbit"); add(dl, "dd", duration(trip1.days));
    if (breathed) {
      add(dl, "dt", "Saved by breathing air"); add(dl, "dd", `${num(breathed)} km/s`);
      add(dl, "dt", "Rocket starts"); add(dl, "dd", !alone ? "only above the air" : alone.t > 1 ? `${num(alone.height / 1e3)} km up, at ${num(alone.speed, 2)} m/s` : "on the ground");
    }
    add(box, "p", "", "limit");
    add(box, "p", aboutTypical({ up: true, down: trip1.landing && (ground.air ? "air" : "ground") }), "hint");
  }
  await new Promise(done => setTimeout(done));
  if (mine !== turn) return;
  tryDown(trip);
  await new Promise(done => setTimeout(done));
  if (mine !== turn) return;
  if (trip1.dv) box.querySelector(".limit").textContent = aboutHeld(trip1.held());
  if (on) return;
  const line = add(box, "p", "Looking for the most it can lift…", "hint");
  const pause = async () => { await new Promise(done => setTimeout(done)); return mine !== turn; };
  const best = await mostPayload(v, ground, altitude, pause);
  if (best === null || mine !== turn) return;
  if (!best) return line.textContent = `It can't get to orbit from ${place} even without payload.`;
  line.textContent = `The most it can lift there is ${tons(best)} in the best case. Working out the typical case…`;
  const most = await mostPayload(v, ground, altitude, pause, true, best);
  if (most === null || mine !== turn) return;
  line.className = "";
  line.textContent = `The most it can take there${by.returns ? ", and still land," : ""} is ${most ? `typically about ${tons(most)}, and ${tons(best)} in the best case` : `${tons(best)} in the best case. Typically it can't get there even without payload`}.`;
  if (!most) return;
  if (Math.abs(v.payload_t / most - 1) < 0.01) return;
  const b = add(box, "button", "Set the typical one as max payload");
  b.type = "button";
  b.onclick = () => { v.payload_t = most; $("payload").value = exact(most); $("payload").setAttribute("aria-invalid", false); changed(); };
}

// ---- the picture ----

/** The stack on its launcher, if it has one.  Volumes go by mass, and the coloured part is propellant. */
function draw() {
  const svg = $("rocket"), W = svg.clientWidth, H = svg.clientHeight;
  svg.replaceChildren();
  if (!W || !v || problemIn(v)) return;
  const make = (tag, attrs, text, at = svg) => {
    const e = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    if (text != null) e.textContent = text;
    at.append(e);
    return e;
  };
  const parts = [...(v.launcher?.stages ?? []).map((s, i) => ({ s, name: title(s, i), below: true })), ...v.stages.map((s, i) => ({ s, name: title(s, i) }))];
  // the lander stands on the ship as part of its payload
  const aboard = v.lander && own(v.lander).mass <= v.payload_t * 1.000001 ? own(v.lander).mass : 0, rest = aboard > 0.999 * v.payload_t ? 0 : v.payload_t - aboard;
  if (aboard) parts.push(...v.lander.stages.map((s, i) => ({ s, name: title(s, i), lander: true })));
  // three times as tall as wide, where nothing above is wider
  const TALL = 2.2, sizes = parts.map(({ s }) => Math.cbrt(s.dry_t + s.propellant_t)), cargo = Math.cbrt(rest) * 0.9, gap = 0.35;
  const room = H - 50, biggest = Math.max(...sizes), tall = sizes.reduce((t, w) => t + w * (TALL + gap), 0) + cargo * 1.4;
  const side = parts.some(({ s }) => s.jet) ? 0.22 : 0, k = Math.min(room / tall, 0.42 * W / (biggest * (1 + 2 * side))), x = 0.06 * W + k * biggest * (0.5 + side);
  let y = (H + k * tall) / 2;
  make("line", { class: "ground", x1: 8, x2: W - 8, y1: y + 1, y2: y + 1 });
  const label = (name, text, y) => {
    const at = x + k * biggest * (0.5 + side) + 14, fits = Math.max(6, Math.floor((W - at - 6) / 7));
    make("text", { x: at, y: y - 2 }, name.length > fits ? name.slice(0, fits - 1) + "…" : name);
    make("text", { x: at, y: y + 14, class: "soft" }, text);
  };
  let used = Infinity;                   // so that labels of small stages don't cover each other
  const place = y => used = Math.min(y, used - 34);
  parts.forEach(({ s, name, below, lander }, i) => {
    const w = Math.max(6, k * sizes[i]), h = k * sizes[i] * TALL, bell = k * sizes[i] * gap, g = make("g", { class: below ? "below" : lander ? "lander" : "" });
    const bells = Math.min(5, s.count), each = w / Math.max(2.2, bells);
    for (let j = 0; j < bells; j++) { const c = x + (j - (bells - 1) / 2) * each, a = each * 0.2, b = each * 0.42; make("path", { class: "bell", d: `M${c - a} ${y - bell}L${c + a} ${y - bell}L${c + b} ${y}L${c - b} ${y}Z` }, null, g); }
    // air-breathing engines hang at its sides
    if (s.jet) for (const side of [-1, 1]) make("rect", { class: "jet", x: x + side * (w / 2 + w * 0.11) - w * 0.1, y: y - bell - h * 0.34, width: w * 0.2, height: h * 0.34 + bell * 0.6, rx: w * 0.05 }, null, g);
    y -= bell + h;
    const full = h * s.propellant_t / (s.propellant_t + s.dry_t);
    make("rect", { class: "shell", x: x - w / 2, y, width: w, height: h, rx: Math.min(4, w / 8) }, null, g);
    make("rect", { class: "fuel", x: x - w / 2 + 1.5, y: y + 1.5, width: Math.max(1, w - 3), height: Math.max(1, full - 3) }, null, g);
    label(name, `${tons(s.dry_t + s.propellant_t)}${below && !i ? ", launcher" : lander && !parts[i - 1].lander ? ", lander" : ""}`, place(y + h / 2));
  });
  if (rest) {
    const w = Math.max(6, k * cargo), h = Math.max(8, k * cargo * 1.4);
    make("path", { class: "cargo", d: `M${x - w / 2} ${y}Q${x - w / 2} ${y - h * 0.6} ${x} ${y - h}Q${x + w / 2} ${y - h * 0.6} ${x + w / 2} ${y}Z` });
    label(aboard ? "Other payload" : "Payload", tons(rest), place(y - h / 3));
  }
}

// ---- start ----

function keep(copy) {
  if (copy || isExample(v.id)) {
    // the example keeps its name, so that the two can be told apart
    const taken = new Set([...EXAMPLES, ...saved()].map(o => o.name)), base = v.name.replace(/ \d+$/, "");
    for (let n = 2; taken.has(v.name); n++) v.name = `${base.slice(0, 55)} ${n}`;
    v.id = newId();
  }
  const kept = save(v);
  v = structuredClone(get(v.id));
  fill();
  status(kept ? `Saved ${v.name}.` : `This browser doesn't let the page keep anything, so ${v.name} lasts until you close it. Save it to a file to have it later.`, !kept);
}

async function toDisk() {
  const blob = new Blob([toFile()], { type: "application/json" }), name = "vehicles.json";
  if (window.saveFile) {
    try { await window.saveFile(name, blob); status("Saved the file."); } catch { status("The file wasn't saved.", true); }
    return;
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

function listen() {
  $("editor").addEventListener("submit", e => { e.preventDefault(); if (!$("save").disabled) keep(); });
  $("copy").onclick = () => keep(true);
  $("delete").onclick = () => {
    const { launcher: riders, lander: carriers } = remove(v.id), lost = (who, what) => who.length ? ` ${list(who)} now ${who.length > 1 ? "have" : "has"} no ${what}.` : "";
    fill();
    status(`Deleted ${v.name}. It is still open here, so Save brings it back.${lost(riders, "launcher")}${lost(carriers, "lander")}`);
  };
  $("new").onclick = () => { v = { id: newId(), name: "New vehicle", payload_t: 5, returns: false, launcher: null, lander: null, stages: [newStage()] }; fill(); $("name").select(); };
  $("name").addEventListener("input", () => { v.name = $("name").value.trim(); changed(400); });
  for (const [id, key] of [["payload", "payload_t"], ["press", "press_kpa"]]) $(id).addEventListener("input", () => {
    v[key] = typed($(id));
    $(id).setAttribute("aria-invalid", !(v[key] >= LIMITS[key][0] && v[key] <= LIMITS[key][1]));
    changed(500);
  });
  $("returns").addEventListener("change", () => { v.returns = $("returns").checked; changed(); });
  for (const k of OTHERS) $(k).addEventListener("change", () => { if ($(k).value !== "link") v[k] = $(k).value ? structuredClone(get($(k).value)) : null; changed(); });
  for (const id of ["body", "ground"]) $(id).addEventListener("change", () => changed());
  $("add-top").onclick = () => { v.stages.push(newStage()); fill(); };
  $("add-bottom").onclick = () => { v.stages.unshift(newStage()); fill(); };
  $("export").onclick = toDisk;
  $("import").onclick = () => $("file").click();
  $("file").addEventListener("change", async () => {
    const [file] = $("file").files;
    if (!file) return;
    const n = fromFile(await file.text());
    $("file").value = "";
    fill();
    status(n === null ? "That file has no vehicles in it." : n ? `Added ${n} vehicle${n > 1 ? "s" : ""}.` : "Everything in that file is saved here already.", n === null);
  });
  new ResizeObserver(draw).observe($("picture"));
  addEventListener("storage", () => { showState(); showLists(); });
}

try {
  catalog = await getJSON("/api/catalog");
  names = namesOf(catalog);
  const moons = moonsOf(catalog).filter(m => groundOf(catalog, m.id));
  for (const menu of [$("body"), $("ground")]) {
    offerPlaces(menu, { ...catalog, moons, distant: [] });
    for (const o of [...menu.options]) if (!groundOf(catalog, o.value)) o.remove();
    for (const g of [...menu.querySelectorAll("optgroup")]) if (!g.children.length) g.remove();
  }
  grounds = new Map([...$("body").options].map(o => [o.value, groundOf(catalog, o.value)]));
  if (!grounds.size) throw new Error("old");
  const p = new URLSearchParams(location.hash.slice(1));
  $("body").value = grounds.has(p.get("body")) ? p.get("body") : "earth";
  $("ground").value = grounds.has(p.get("ground")) ? p.get("ground") : "mars";
  v = fromAddress(p) ?? get(saved().at(-1)?.id ?? "example-mars");
  v = structuredClone(v);
  // what is saved now counts for a launcher or lander, rather than what it was when the link was made
  for (const k of OTHERS) if (v[k]) { const now = get(v[k].id); if (now) v[k] = structuredClone({ ...now, launcher: null, lander: null }); }
  listen();
  fill();
} catch (e) {
  status(e.message === "old" ? "This page needs the Rattle backend, or the web version." : "Can't reach the solver. Start the server, then reload this page.", true);
}
