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
