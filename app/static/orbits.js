// The option to start and end trips in orbit, at altitudes to choose.  Several pages share it.
//
// A page's settings carry it as low_orbits, which is there only if it is on, orbit_km for an altitude at every body,
// and orbit_each for single ones, such as "mars=400&earth=35786".
import { add, list, num } from "./common.js";

const $ = id => document.getElementById(id);
const say = x => x.toLocaleString("en");
const own = q => new URLSearchParams(q.orbit_each ?? "");

export class Orbits {
  /**
   * Builds the controls in `box`.  shown() lists the bodies to offer altitudes for.  With `few` of them, such as the two
   * ends of a trip, there is no box for all at once.
   */
  constructor(box, catalog, { shown, few, changed }) {
    Object.assign(this, { shown, few });
    this.bodies = new Map(catalog.bodies.filter(b => b.orbit_km).map(b => [b.id, b]));
    box.hidden = !this.bodies.size;                // a solver that can't do it
    const check = add(box, "label", null, "check"), tick = this.tick = add(check, "input");
    tick.type = "checkbox"; tick.id = "low-orbits";
    check.append(" Count leaving and entering orbits");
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
    tick.addEventListener("change", () => { this.refresh(); changed(); });
    this.box.addEventListener("input", () => changed(900));
    this.refresh();
  }

  /** Shows the boxes that matter now. */
  refresh() {
    this.box.hidden = !this.tick.checked;
    const shown = this.shown();
    for (const [id, input] of this.rows) {
      const line = input.closest(".slider");
      line.hidden = !shown.includes(id);
      if (this.few) line.style.order = shown.indexOf(id);
    }
  }

  /** The altitude at a body with settings q, km: its own, or the one for every body brought within its range. */
  altitude(q, id) {
    const { usual, range: [lo, hi] } = this.bodies.get(id).orbit_km, mine = own(q).get(id);
    return mine ? +mine : q.orbit_km ? Math.min(hi, Math.max(lo, q.orbit_km)) : usual;
  }

  /** Adds the settings to q.  Returns what is wrong with them, if anything. */
  read(q) {
    this.refresh();
    if (!this.tick.checked || !this.bodies.size) return;
    q.low_orbits = true;
    const typed = input => { const text = input.value.replace(/,/g, "").trim(); return text ? +text : null; };
    const all = this.all && typed(this.all), bad = all != null && !(all > 0), each = new URLSearchParams(), shown = this.shown();
    this.all?.setAttribute("aria-invalid", bad);
    if (bad) return "Altitude must be a number of kilometers above 0, or empty.";
    if (all) q.orbit_km = all;
    let problem;
    for (const [id, input] of this.rows) {
      const { name, orbit_km: { range: [lo, hi] } } = this.bodies.get(id);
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
    this.tick.checked = p.get("low_orbits") === "true";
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
  ask({ low_orbits, orbit_km, orbit_each, ...q }, origin, destination) {
    const out = { ...q, origin, destination };
    if (!low_orbits) return out;
    out.low_orbits = true;
    for (const end of ["origin", "destination"]) {
      if (this.bodies.has(out[end])) out[end + "_orbit_km"] = this.altitude({ orbit_km, orbit_each }, out[end]);
    }
    return out;
  }

  /** What to say about the ends of trips between these bodies: [text, whether it is a warning], one for each note. */
  notes(q, ids) {
    if (!q.low_orbits) return [["Trips start and end matched to each body's motion, far outside its gravity." + (this.bodies.size ? " Getting there from an orbit isn't counted unless you tick the box for that." : "")]];
    const round = ids.filter(id => this.bodies.has(id)), name = id => this.bodies.get(id).name;
    const others = q.orbit_km ? round.filter(id => this.altitude(q, id) !== q.orbit_km) : round;
    const listed = list(others.map(id => `${name(id)} ${say(this.altitude(q, id))} km`));
    const out = [[(q.orbit_km ? `Trips start and end in circular orbits ${num(q.orbit_km)} km up${listed && `, except at these altitudes: ${listed}`}.`
      : `Trips start and end in circular orbits at these altitudes: ${listed}.`)
      + (ids.includes("sun") ? " The altitude doesn't apply at the Sun." : "")
      + " From a high orbit, a ship may first drop close to the body and burn there if that helps. Taking off, landing and turning into the orbit's plane aren't counted."]];
    const moved = q.orbit_km ? others.filter(id => !own(q).has(id)) : [];
    if (moved.length) out.push([`${num(q.orbit_km)} km is too low, or too far out to last, at ${list(moved.map(name))}, so the nearest altitude that works is used there.`, true]);
    return out;
  }
}

/** The part of an address, or of a link to another page, that holds these settings. */
export const orbitParams = ({ low_orbits, orbit_km, orbit_each }) =>
  low_orbits ? { low_orbits, ...(orbit_km && { orbit_km }), ...(orbit_each && { orbit_each }) } : {};
