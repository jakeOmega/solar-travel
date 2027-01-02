// How trips start and end: the option to arrive without stopping, and the one to start and end in orbit, at altitudes to
// choose.  Several pages share them.
//
// A page's settings carry the first as stop, which is there only if it is false, and the second as low_orbits, which is
// there only if it is on, orbit_km for an altitude at every body, and orbit_each for single ones, such as
// "mars=400&earth=35786".  In the planner and on the map of least delta-v it also has from_surface and to_surface, which are there only if they are on: then the
// trip starts on the ground, or ends there, by way of those orbits.  See legs.js.
import { add, centerOf, list, moonsOf, namesOf, num } from "./common.js";
import { groundOf } from "./surface-data.js";

const $ = id => document.getElementById(id);
const say = x => x.toLocaleString("en");
/** Whether trips with settings q arrive at any speed */
export const passes = q => q.stop === false;
const own = q => new URLSearchParams(q.orbit_each ?? "");

export class Orbits {
  /**
   * Builds the controls in `box`.  shown() lists the bodies to offer altitudes for.  With `few` of them, such as the two
   * ends of a trip, there is no box for all at once.  A page whose trips have to stop says `stops`, and one whose trips can
   * start and end on the ground gives surfaces(), whether they can do so now.
   */
  constructor(box, catalog, { shown, few, stops, surfaces, changed }) {
    Object.assign(this, { few, catalog });
    this.ends = () => shown(false);
    this.shown = () => { const ids = shown(this.pass.checked); return few && this.pass.checked ? ids.slice(0, 1) : ids; };
    this.bodies = new Map([...catalog.bodies, ...few ? moonsOf(catalog) : []].filter(b => b.orbit_km).map(b => [b.id, b]));
    const through = add(box, "label", null, "check"), pass = this.pass = add(through, "input");
    pass.type = "checkbox"; pass.id = "pass";
    pass.setAttribute("aria-describedby", "pass-hint");
    through.append(" Arrive at full speed, without stopping");
    const hint = add(box, "p", "For impacts and flyby probes. No passengers, please.", "hint");
    hint.id = "pass-hint";
    through.hidden = hint.hidden = stops || !catalog.no_stop;        // a solver that can't do it
    box.hidden = through.hidden && !this.bodies.size;
    const check = add(box, "label", null, "check"), tick = this.tick = add(check, "input");
    tick.type = "checkbox"; tick.id = "low-orbits";
    check.hidden = !this.bodies.size;
    this.words = add(check, "span");
    this.box = add(box, "div", null, "orbits");
    this.box.id = "orbits";
    const row = (at, id, label) => {
      const line = add(at, "div", null, "slider"), input = document.createElement("input");
      add(line, "label", label).htmlFor = input.id = id;
      input.inputMode = "decimal"; input.autocomplete = "off";
      add(line, "span", null, "number").append(input, " km");
      return input;
    };
    let each = this.box;
    if (!few) {
      this.all = row(this.box, "orbit-all", "Altitude at every body");
      this.all.placeholder = "low";
      add(this.box, "p", "Leave it empty for a low orbit around each.", "hint").id = "orbit-hint";
      this.all.setAttribute("aria-describedby", "orbit-hint");
      this.more = add(this.box, "details");
      add(this.more, "summary", "Set body by body");
      each = add(this.more, "div", null, "each");
    }
    this.rows = new Map([...this.bodies.values()].map(b => [b.id, row(each, "orbit-" + b.id, few ? `Altitude at ${b.name}` : b.name)]));
    this.names = namesOf(catalog);
    this.grounds = ["from-surface", "to-surface"].map(id => {
      const label = add(box, "label", null, "check"), input = add(label, "input");
      input.type = "checkbox"; input.id = id;
      label.hidden = true;
      // the ship goes by way of the orbit, so that counts too
      input.addEventListener("change", () => { if (input.checked) tick.checked = true; this.refresh(); changed(); });
      return { input, label, words: add(label, "span"), offered: surfaces ?? (() => false) };
    });
    tick.addEventListener("change", () => { if (!tick.checked) for (const { input } of this.grounds) input.checked = false; });
    for (const option of [pass, tick]) option.addEventListener("change", () => { this.refresh(); changed(); });
    this.box.addEventListener("input", () => changed(900));
    this.refresh();
  }

  /**
   * The planet at one end of a trip that goes between it and one of its moons, with the highest orbit it allows, km.
   * Such a trip has to start or end in an orbit around it.
   */
  close(a, b) {
    const id = centerOf(this.catalog, a, b), moon = moonsOf(this.catalog).find(m => [a, b].includes(m.id));
    return id && [a, b].includes(id) ? { id, most: moon.planet_orbit_km } : null;
  }

  /** Shows the boxes that matter now. */
  refresh() {
    const close = this.few && this.close(...this.ends());
    this.box.hidden = !this.tick.checked && !close;
    this.words.textContent = this.pass.checked ? "Count leaving orbit" : "Count leaving and entering orbits";
    const shown = this.shown();
    for (const [id, input] of this.rows) {
      const line = input.closest(".slider");
      line.hidden = !(this.tick.checked && shown.includes(id)) && close?.id !== id;
      if (this.few) line.style.order = shown.indexOf(id);
    }
    const ends = this.ends(), some = ids => ids.some(id => groundOf(this.catalog, id));
    this.grounds.forEach(({ label, words, offered }, i) => {
      label.hidden = !offered() || i === 1 && this.pass.checked || !some(this.few ? [ends[i]] : ends);
      words.textContent = !this.few ? i ? "Land on the surface" : "Take off from the surface" : `${i ? "Land on" : "Take off from"} ${this.names[ends[i]]}${i ? "" : "'s surface"}`;
    });
  }

  /** The altitude at a body with settings q, km: its own, or the one for every body brought within its range. */
  altitude(q, id) {
    const { usual, range: [lo, hi] } = this.range(id), mine = own(q).get(id);
    return mine ? +mine : q.orbit_km ? Math.min(hi, Math.max(lo, q.orbit_km)) : usual;
  }

  /** The altitudes that work at a body, and the usual one. */
  range(id) {
    const { usual, range: [lo, hi] } = this.bodies.get(id).orbit_km, close = this.few && this.close(...this.ends());
    return { usual, range: [lo, close?.id === id ? Math.min(hi, close.most) : hi] };
  }

  /** Adds the settings to q.  Returns what is wrong with them, if anything. */
  read(q) {
    this.refresh();
    if (this.pass.checked) q.stop = false;
    const close = this.few && this.close(q.origin, q.destination);
    if (!this.tick.checked && !close || !this.bodies.size) return;
    if (this.tick.checked) q.low_orbits = true;
    this.grounds.forEach(({ label, input }, i) => { if (!label.hidden && input.checked && q.low_orbits) q[i ? "to_surface" : "from_surface"] = true; });
    const typed = input => { const text = input.value.replace(/,/g, "").trim(); return text ? +text : null; };
    const all = this.all && typed(this.all), bad = all != null && !(all > 0), each = new URLSearchParams(), shown = [...this.tick.checked ? this.shown() : [], ...close ? [close.id] : []];
    this.all?.setAttribute("aria-invalid", bad);
    if (bad) return "Altitude must be a number of kilometers above 0, or empty.";
    if (all) q.orbit_km = all;
    let problem;
    for (const [id, input] of this.rows) {
      const { name } = this.bodies.get(id), { range: [lo, hi] } = this.range(id);
      input.placeholder = say(this.altitude(q, id));
      const v = shown.includes(id) ? typed(input) : null, wrong = v != null && !(v >= lo && v <= hi);
      input.setAttribute("aria-invalid", wrong);
      if (wrong) problem ??= `Altitude at ${name} must be from ${say(lo)} to ${say(hi)} km.`;
      else if (v != null) each.set(id, v);
    }
    if (each.size) q.orbit_each = each.toString();
    return problem;
  }

  /** Fills the boxes from a page's address. */
  fill(p) {
    const q = { orbit_each: p.get("orbit_each"), orbit_km: +p.get("orbit_km") > 0 ? +p.get("orbit_km") : 0 }, mine = own(q);
    this.pass.checked = p.get("stop") === "false" && !this.pass.parentElement.hidden;
    this.tick.checked = p.get("low_orbits") === "true";
    ["from_surface", "to_surface"].forEach((key, i) => { if (this.grounds[i].input.checked = p.get(key) === "true") this.tick.checked = true; });
    if (this.all) {
      this.all.value = q.orbit_km ? say(q.orbit_km) : "";
      this.more.open = mine.size > 0;
    }
    for (const [id, input] of this.rows) {
      input.value = +mine.get(id) > 0 ? say(+mine.get(id)) : this.few && q.orbit_km ? say(this.altitude(q, id)) : "";
    }
    this.refresh();
  }

  /** The request for one trip with settings q. */
  ask({ low_orbits, orbit_km, orbit_each, from_surface, to_surface, ...q }, origin, destination) {
    const out = { ...q, origin, destination };
    const close = this.close(origin, destination);
    if (close) out[(close.id === origin ? "origin" : "destination") + "_orbit_km"] = this.altitude({ orbit_km, orbit_each }, close.id);
    if (!low_orbits) return out;
    out.low_orbits = true;
    for (const end of passes(q) ? ["origin"] : ["origin", "destination"]) {
      if (this.bodies.has(out[end])) out[end + "_orbit_km"] = this.altitude({ orbit_km, orbit_each }, out[end]);
    }
    return out;
  }

  /** What to say about the ends of trips between these bodies: [text, whether it is a warning], one for each note. */
  notes(q, ids) {
    const pass = passes(q), end = pass ? "start" : "start and end";
    const arrival = pass ? " They arrive at whatever speed the ship has by then, so nothing is spent on slowing down." : "";
    const close = this.few && this.close(q.origin, q.destination);
    if (close && !q.low_orbits) {
      const { name } = this.bodies.get(close.id), first = close.id === q.origin;
      return [[`The trip ${first ? "starts" : "ends"} in a circular orbit ${say(this.altitude(q, close.id))} km above ${name}, wherever on it suits best.`
        + (first && pass ? arrival : ` At the moon it ${first ? "ends" : "starts"} matched to the moon's motion, outside its gravity. Tick the box to count an orbit there too.`)
        + ` Taking off and landing aren't counted${first ? ", nor is turning into the plane of the moon's orbit" : ""}.`]];
    }
    const moons = moonsOf(this.catalog).filter(m => ids.includes(m.id)), among = this.few && centerOf(this.catalog, ...ids);
    if (!q.low_orbits) return [[`Trips ${end} matched to ${pass ? "the first" : "each"} body's motion, ${among ? "outside its own gravity" : moons.length ? "outside its own gravity. At a moon, the planet's gravity does count" : "far outside its gravity"}.${arrival}` + (this.bodies.size ? " Getting there from an orbit isn't counted unless you tick the box for that." : "")]];
    const round = (pass && this.few ? ids.slice(0, 1) : ids).filter(id => this.bodies.has(id)), name = id => this.bodies.get(id).name;
    const others = q.orbit_km ? round.filter(id => this.altitude(q, id) !== q.orbit_km) : round;
    const listed = list(others.map(id => `${name(id)} ${say(this.altitude(q, id))} km`));
    const out = [[(q.orbit_km ? `Trips ${end} in circular orbits ${num(q.orbit_km)} km up${listed && `, except at these altitudes: ${listed}`}.`
      : listed ? `Trips ${end} in circular orbits at these altitudes: ${listed}.` : "There is nothing to orbit where this trip starts.")
      + arrival
      + (ids.includes("sun") ? " The altitude doesn't apply at the Sun." : "")
      + ` From a high orbit, a ship may first drop close to the body and burn there if that helps. ${left(pass, q)}`]];
    const moved = q.orbit_km ? others.filter(id => !own(q).has(id)) : [];
    if (moved.length) out.push([`${num(q.orbit_km)} km is too low, or too far out to last, at ${list(moved.map(name))}, so the nearest altitude that works is used there.`, true]);
    return out;
  }
}

/** What a trip between orbits leaves out */
function left(pass, { from_surface, to_surface }) {
  const all = [!from_surface && "taking off", !pass && !to_surface && "landing", `turning ${pass ? "out of" : "into"} the orbit's plane`].filter(Boolean), text = list(all);
  return `${text[0].toUpperCase()}${text.slice(1)} ${all.length > 1 ? "aren't" : "isn't"} counted.`;
}

/** The part of an address, or of a link to another page, that holds these settings. */
export const orbitParams = ({ stop, low_orbits, orbit_km, orbit_each, from_surface, to_surface }) =>
  ({ ...(stop === false && { stop }), ...(low_orbits && { low_orbits, ...(from_surface && { from_surface }), ...(to_surface && { to_surface }), ...(orbit_km && { orbit_km }), ...(orbit_each && { orbit_each }) }), ...(!low_orbits && orbit_each && { orbit_each }) });

const GIANTS = ["jupiter", "saturn", "uranus", "neptune"], C_KM_S = 299792.458, TNT = 4184;      // TNT: kJ in a kg of it
/**
 * What to say about how fast a trip that doesn't stop arrives: [label, text] for each line.  Nothing for one that does.
 * name: what the destination is called.
 */
export function arrivalSpeed(t, id, name) {
  if (t.arrive_speed_km_s == null) return [];
  const out = [[["sun", "lens-focus"].includes(id) ? "Arrival speed" : `Speed past ${name}`, `${num(t.arrive_speed_km_s)} km/s`]], hit = t.impact_speed_km_s;
  if (hit == null) return out;
  const gamma = 1 / Math.sqrt(1 - (hit / C_KM_S) ** 2), energy = gamma ** 2 / (gamma + 1) * hit ** 2 * 1000;       // kJ for each kg
  out.push([GIANTS.includes(id) ? "Speed at the cloud tops" : "Speed if it hits", `${num(hit)} km/s`], ["Energy of a hit", `${num(energy / TNT, 2)} times its weight in TNT`]);
  return out;
}
