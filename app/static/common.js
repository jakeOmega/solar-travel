// Helpers shared by the trip planner and the travel-time map.

export const num = (x, digits = 3) => {
  const size = Math.abs(x);
  return x.toLocaleString("en", size >= 10 ** (digits - 1) ? { maximumFractionDigits: 0 } : { maximumSignificantDigits: digits });
};
const plural = (n, unit) => `${n} ${unit}${n === "1" ? "" : "s"}`;

export function duration(days) {
  if (days < 1 / 1440) return plural(num(days * 86400, 2), "second");
  if (days < 1 / 24) return plural(num(days * 1440, 2), "minute");
  if (days < 2) return plural(num(days * 24), "hour");
  if (days < 1000) return plural(num(days), "day");
  return plural(num(days / 365.25), "year");
}

export const LIGHT_YEAR = 63241.077;             // AU

export const AU_KM = 149597870.7;

/** A distance around a planet, given in AU. */
export const kilometers = au => { const km = au * AU_KM; return km < 1e6 ? `${num(km)} km` : `${num(km / 1e6)} million km`; };

/** A distance in AU, or in light-years once those are handier. */
export const distance = au => au < 0.1 * LIGHT_YEAR ? `${num(au)} AU` : plural(num(au / LIGHT_YEAR), "light-year");

/** Everywhere a ship can go, by group.  `distant` is missing from backends that stay within the Solar System. */
export const GROUPS_OF_PLACES = { planet: "Planets", dwarf: "Dwarf planets and candidates", asteroid: "Asteroids",
  beyond: "Beyond the planets", star: "Stars" };
export const placesOf = catalog => [...catalog.bodies, ...catalog.distant ?? []];

/** Fills a menu with everywhere a ship can go, moons included.  `sun`: whether the Sun is there too. */
export function offerPlaces(menu, catalog, sun) {
  const group = (label, places) => {
    if (!places.length) return;
    const box = add(menu, "optgroup");
    box.label = label;
    for (const b of places) box.append(new Option(b.name, b.id));
  };
  if (sun) group("Sun", [{ id: "sun", name: "Sun" }]);
  for (const [g, label] of Object.entries(GROUPS_OF_PLACES)) {
    group(label, placesOf(catalog).filter(b => b.group === g));
    // the moons come right after the planets, or a dwarf planet's after those
    for (const b of catalog.bodies) if (b.group === g) group(b.id === "earth" ? "Earth's moon" : `Moons of ${b.name}`, moonsOf(catalog).filter(m => m.planet === b.id));
  }
}
export const moonsOf = catalog => catalog.moons ?? [];

/** What to call each place in a sentence. */
export const namesOf = catalog => Object.fromEntries([...placesOf(catalog), ...moonsOf(catalog), ...(catalog.sun_orbit_au ? [{ id: "sun", name: "Sun" }] : [])]
  .map(b => [b.id, b.id === "moon" ? "the Moon" : b.name]));
export const capital = text => text[0].toUpperCase() + text.slice(1);
const planetOf = (catalog, id) => moonsOf(catalog).find(m => m.id === id)?.planet;

/** The planet that a trip stays with: between two of its moons, or one of them and itself.  Else nothing. */
export function centerOf(catalog, a, b) {
  const planets = [a, b].map(id => planetOf(catalog, id) ?? id);
  return a !== b && planets[0] === planets[1] ? planets[0] : undefined;
}

/** The delta-v that the planner takes, km/s: trips around one planet can do with little. */
export const budgetsFor = (catalog, a, b) => (centerOf(catalog, a, b) && catalog.limits.near || catalog.limits).dv_km_s;

/** The closed curves to draw as orbits for trips with these ends, by body.  See `skyFor` for `center`. */
export async function orbitsFor(catalog, date, ids, signal, center) {
  const { orbits } = await getJSON(`/api/orbits?date=${date}${center ? `&center=${center}` : ""}`, signal);
  if (!center) for (const id of ids) if (planetOf(catalog, id)) orbits[id] = orbits[planetOf(catalog, id)];
  return orbits;
}

export function add(parent, tag, text, cls) {
  const e = document.createElement(tag);
  if (text != null) e.textContent = text;
  if (cls) e.className = cls;
  parent.append(e);
  return e;
}

export async function getJSON(url, signal) {
  const r = await fetch(url, { signal }), body = await r.json();
  if (!r.ok) throw new Error(body.error);
  return body;
}

/** Positions at the start of an ephemeris reply, by body: the distant places next to the others. */
export const startOf = ({ bodies, distant = {} }) => ({ ...bodies, ...Object.fromEntries(Object.entries(distant).map(([id, d]) => [id, { pos: [d.pos] }])) });

/**
 * Where everything is from `date` until the last of `ends`, in days.  Trips to the stars can take thousands of
 * years, so then the planets are only known for the first years and around each end.
 *
 * With `center`, a planet, it is where its moons are around it, and `home` in that is where everything else is around the Sun.
 * Without, a moon counts as being where its planet is.
 */
export async function skyFor(catalog, date, ends, signal, center) {
  const last = Math.max(1, ...ends), get = async (days, from) => {
    const sky = await getJSON(`/api/ephemeris?date=${date}&days=${days}${from ? `&from=${from}` : ""}`, signal);
    for (const m of moonsOf(catalog)) sky.bodies[m.id] = sky.bodies[m.planet];
    return sky;
  };
  if (center) {
    const [sky, home] = await Promise.all([getJSON(`/api/ephemeris?date=${date}&days=${last}&center=${center}`, signal), get(last + 1)]);
    for (const m of moonsOf(catalog)) delete home.bodies[m.id];
    home.around = { center, bodies: sky.bodies };
    return Object.assign(sky, { center, home });
  }
  if (last <= 40000) return get(last);
  const starts = [...new Set(ends)].filter(d => d > 4000).map(d => Math.floor(d - 200)).sort((a, b) => a - b);
  const [sky, ...late] = await Promise.all([get(4000), ...starts.map(from => get(600, from))]);
  sky.late = late.map(({ bodies }, i) => ({ from: starts[i], bodies }));
  return sky;
}

export async function* lines(body) {
  const reader = body.pipeThrough(new TextDecoderStream()).getReader();
  let rest = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    const parts = (rest + value).split("\n");
    rest = parts.pop();
    for (const p of parts) if (p) yield JSON.parse(p);
  }
}

/** "Venus, Earth and Jupiter" */
export const list = a => a.length < 3 ? a.join(" and ") : `${a.slice(0, -1).join(", ")} and ${a.at(-1)}`;

/** Flybys of moons on the way out of a planet's gravity, or into it, if the event at that end of a trip has some. */
export function moonPasses(e, names) {
  if (!e.moons?.length) return "";
  const runs = [];
  for (const id of e.moons) if (runs.at(-1)?.id === id) runs.at(-1).n++; else runs.push({ id, n: 1 });
  return `Passes ${list(runs.map(({ id, n }) => names[id] + (n > 2 ? ` ${n} times` : n > 1 ? " twice" : "")))} ${e.type === "depart" ? "on the way out" : "on the way in"}, ${duration(e.moon_days)}`;
}

/**
 * The trips of a reply that count.  The solver first sends some that take it that moons are wherever the trip needs them,
 * and then, if it can, ones that go by where the moons are.
 */
export const standing = trips => trips.some(t => t.moon_guess === false) ? trips.filter(t => !t.moon_guess) : trips;

/** What to know about those flybys.  `planets`: where they are.  `dated`: whether they go by where the moons are on the day. */
export const moonPassesNote = (planets, dated) => dated
  ? `The flybys of moons at ${list(planets)} go by where the moons are on those days, and the delta-v includes the steering between them. Zoom in on the planet on the map to see them.`
  : `The flybys of moons at ${list(planets)} take it that each moon is in the right place when the ship gets there, with one turn around the planet for each leg. A real trip may have to wait longer or steer more.`;

/** What a ship can do: exhaust speed and delta-v in km/s, acceleration at start and end in g. */
export function abilities(s) {
  const G0 = 9.80665, ve = s.isp_s * G0 / 1000, end = s.thrust_n / (s.dry_t * 1000 * G0);
  return { ve, dv: ve * Math.log1p(s.propellant_ratio), start: end / (1 + s.propellant_ratio), end };
}
