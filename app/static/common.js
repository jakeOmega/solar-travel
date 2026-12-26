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

/** A distance in AU, or in light-years once those are handier. */
export const distance = au => au < 0.1 * LIGHT_YEAR ? `${num(au)} AU` : plural(num(au / LIGHT_YEAR), "light-year");

/** Everywhere a ship can go, by group.  `distant` is missing from backends that stay within the Solar System. */
export const GROUPS_OF_PLACES = { planet: "Planets", dwarf: "Dwarf planets and candidates", asteroid: "Asteroids",
  beyond: "Beyond the planets", star: "Stars" };
export const placesOf = catalog => [...catalog.bodies, ...catalog.distant ?? []];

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
 */
export async function skyFor(date, ends, signal) {
  const last = Math.max(1, ...ends), get = (days, from) => getJSON(`/api/ephemeris?date=${date}&days=${days}${from ? `&from=${from}` : ""}`, signal);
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

/** What a ship can do: exhaust speed and delta-v in km/s, acceleration at start and end in g. */
export function abilities(s) {
  const G0 = 9.80665, ve = s.isp_s * G0 / 1000, end = s.thrust_n / (s.dry_t * 1000 * G0);
  return { ve, dv: ve * Math.log1p(s.propellant_ratio), start: end / (1 + s.propellant_ratio), end };
}
