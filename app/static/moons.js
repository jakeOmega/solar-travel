// Where the moons of each planet are, fetched for a map once it is zoomed in far enough to show them.
import { getJSON, moonsOf } from "./common.js";

const LEAST = 20, KEPT = 24;                     // days at a time, and how many such stretches to keep

export class MoonSky {
  /** `date`: when the map's days count from.  `ready` is called when something new has come in. */
  constructor(catalog, date, ready) {
    Object.assign(this, { date, ready });
    this.planets = new Map();
    for (const m of moonsOf(catalog)) this.planets.set(m.planet, [...this.planets.get(m.planet) ?? [], m]);
    this.radius = new Map([...catalog.bodies, ...moonsOf(catalog)].map(b => [b.id, b.radius_km]));
    this.held = new Map();
  }

  /** The moons of a planet, with their distance from it in km. */
  of(planet) { return this.planets.get(planet) ?? []; }

  /** Samples like those of `skyFor` around this day, with the day they start; nothing until they have come in. */
  at(planet, day) {
    const long = Math.max(LEAST, ...this.of(planet).map(m => 1.1 * m.period_days)), from = Math.max(0, Math.floor(day / long) * long);
    const key = `${planet} ${from}`;
    if (!this.held.has(key)) {
      const entry = {};
      this.held.set(key, entry);
      if (this.held.size > KEPT) this.held.delete(this.held.keys().next().value);
      getJSON(`/api/ephemeris?date=${this.date}&days=${long}&from=${from}&center=${planet}`)
        .then(sky => { entry.sky = { from, bodies: sky.bodies }; this.ready(); }, () => this.held.delete(key));
    }
    const now = this.held.get(key).sky;
    return now && { ...now, day: day - from };
  }
}
