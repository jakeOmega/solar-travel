// The view from on board: the ship's clock against Earth's, light delay to Earth, and how the Sun looks.
// "At the same moment" and light travel times are in the Solar System's own frame, centred on the Sun.
import { AU_KM, add, duration, num } from "./common.js";
import { bodyAt, locate } from "./map.js";

const C_KM_S = 299792.458, DAY_S = 86400;
export const LIGHT = C_KM_S * DAY_S / AU_KM;               // AU a day
const SUN_RADIUS = 695700 / AU_KM;                         // AU
const SUN_KELVIN = 5772;
const PULL = 1.476625 / AU_KM;                             // GM/c² of the Sun, AU: slows a clock at r by PULL / r
const EARTH_SLOW = 1.5 * PULL;                             // Earth's motion and the Sun's pull at 1 AU

const gap = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const mix = (a, b, f) => a + f * (b - a);

/** How far a clock at this speed falls behind for each unit of its own time: gamma - 1, exact when tiny. */
function excess(speed) {
  const b2 = (speed / C_KM_S) ** 2, root = Math.sqrt(1 - b2);
  return b2 / (root * (1 + root));
}

/** The root of a rising function that is not positive at `from`. */
function root(f, from, step) {
  let lo = from, hi = from + step;
  while (f(hi) < 0) { step *= 2; lo = hi; hi += step; }
  for (let i = 0; i < 60; i++) { const m = (lo + hi) / 2; if (f(m) < 0) lo = m; else hi = m; }
  return hi;
}

/**
 * Width and brightness of the Sun from `pos` (AU), next to a view from 1 AU at rest, for a ship moving
 * in direction `along` (a unit vector) at `speed`. `shift` is the factor on the light's frequency.
 * Flying away stretches the view behind and dims it; flying toward the Sun does the reverse.
 */
export function sunFrom(pos, along, speed) {
  const r = Math.hypot(...pos), toward = -(pos[0] * along[0] + pos[1] * along[1] + pos[2] * along[2]) / r;
  const shift = (1 + excess(speed)) * (1 + speed / C_KM_S * toward);
  return { width: Math.asin(Math.min(1, SUN_RADIUS / r)) / Math.asin(SUN_RADIUS) / shift, light: (shift / r) ** 2, shift };
}

/** A function of the day that says what the crew's instruments show. */
export function onboard(trip, eph, origin, destination) {
  const { day: days, pos, speed_km_s: speed } = trip.path, last = days.length - 1;
  // days that the ship's clock falls behind Earth's, up to each point of the path
  const behind = [0];
  for (let i = 0; i < last; i++) {
    const slow = (excess(speed[i]) + excess(speed[i + 1])) / 2;
    const r = (Math.hypot(...pos[i]) + Math.hypot(...pos[i + 1])) / 2;
    behind.push(behind[i] + (days[i + 1] - days[i]) * (slow / (1 + slow) + PULL / r - EARTH_SLOW));
  }
  const ship = day => {
    if (day <= days[0]) return { pos: origin === "sun" ? trip.path.pos[0] : bodyAt(eph, origin, day), speed: speed[0], along: [0, 0, 0], behind: 0 };
    if (day > days[last]) return { pos: destination === "sun" ? trip.path.pos.at(-1) : bodyAt(eph, destination, day), speed: speed[last], along: [0, 0, 0], behind: behind[last] };
    const [i, f] = locate(days, day), step = pos[i].map((x, k) => pos[i + 1][k] - x), long = Math.hypot(...step) || 1;
    return {
      pos: pos[i].map((x, k) => x + f * step[k]), along: step.map(x => x / long),
      speed: mix(speed[i], speed[i + 1], f), behind: mix(behind[i], behind[i + 1], f),
    };
  };
  return day => {
    const now = ship(day), earth = t => bodyAt(eph, "earth", t);
    const heard = root(t => LIGHT * (t - day) - gap(earth(t), now.pos), day, 1e-3), from = earth(heard);
    const answered = root(t => LIGHT * (t - heard) - gap(ship(t).pos, from), heard, 1e-3);
    const passed = Math.max(0, day - days[0]);
    return {
      waiting: day < days[0], earth: passed, ship: passed - now.behind, behind: now.behind,
      rate: 1 / (1 + excess(now.speed)),
      delay: heard - day, answer: answered - day - (ship(answered).behind - now.behind),
      answerAfterArrival: answered > days[last], sun: sunFrom(now.pos, now.along, now.speed),
    };
  };
}

/** A trip around a planet as seen from the Sun.  `home` is the sky that `skyFor` gives with one. */
export function fromSun(trip, home) {
  const { day, pos, speed_km_s: speed } = trip.path, planet = t => bodyAt(home, home.around.center, t), last = day.length - 1;
  return { ...trip, path: { ...trip.path, pos: pos.map((p, i) => p.map((x, k) => x + planet(day[i])[k])),
    speed_km_s: speed.map((v, i) => {
      let j = Math.min(i, last - 1);
      while (j < last - 1 && day[j + 1] === day[j]) j++;
      const step = pos[j].map((x, k) => pos[j + 1][k] - x), long = Math.hypot(...step) || 1, a = planet(day[i] - 0.01), b = planet(day[i] + 0.01);
      return Math.hypot(...step.map((x, k) => v * x / long + (b[k] - a[k]) / 0.02 * AU_KM / DAY_S));
    }) } };
}

// ---- words ----

/** Clock reading: 2 d 03:12:44. */
export function reading(days) {
  let s = Math.floor(days * DAY_S + 1e-6);
  const two = n => String(n).padStart(2, "0"), years = Math.floor(s / (365.25 * DAY_S));
  s -= years * 365.25 * DAY_S;
  const d = Math.floor(s / DAY_S), clock = [s % DAY_S / 3600, s % 3600 / 60, s % 60].map(x => two(Math.floor(x))).join(":");
  return `${years ? `${num(years, 4)} y ` : ""}${years || d ? `${d} d ` : ""}${clock}`;
}

/** What the gap between the clocks is, and which one is behind. */
export function drift(behind) {
  const s = Math.abs(behind) * DAY_S;
  if (s < 0.001) return "The clocks agree to a millisecond";
  return `Ship ${behind > 0 ? "behind" : "ahead"} by ${s < 1 ? `${num(s * 1000, 2)} ms` : duration(s / DAY_S)}`;
}

/** A ratio to the view from Earth, in words. */
export function compared(x, same, more, less) {
  if (x > 0.95 && x < 1.05) return same;
  const times = +Math.max(x, 1 / x).toPrecision(2);
  return `${num(times, 2)}× ${x > 1 ? more : less}`;
}

/** Rough colour of a glowing body, as red, green and blue. */
function glow(kelvin) {
  const t = Math.min(400, Math.max(10, kelvin / 100)), byte = x => Math.round(Math.min(255, Math.max(0, x)));
  const red = t <= 66 ? 255 : 329.7 * (t - 60) ** -0.1332;
  const green = t <= 66 ? 99.47 * Math.log(t) - 161.12 : 288.12 * (t - 60) ** -0.0755;
  const blue = t >= 66 ? 255 : t <= 19 ? 0 : 138.52 * Math.log(t - 10) - 305.04;
  return `rgb(${[red, green, blue].map(byte)})`;
}

// ---- panel ----

const EARTH_VIEW = 20;                                     // px, radius of the Sun as seen from Earth

export class OnboardPanel {
  constructor(box) {
    this.box = box;
    this.out = {};
    const cell = (title, keys) => {
      const d = add(box, "div");
      add(d, "h2", title);
      for (const [key, cls] of keys) this.out[key] = add(d, "p", "", cls);
      return d;
    };
    cell("Ship clock", [["ship", "clock"], ["rate"]]);
    cell("Earth clock", [["earth", "clock"], ["drift"]]);
    cell("Message to Earth", [["delay", "clock"], ["answer"]]);
    const sun = cell("Sun, next to Earth's view", [["width"], ["light"], ["shift"]]);
    sun.className = "sun";
    sun.insertAdjacentHTML("afterbegin", `<svg viewBox="-50 -40 100 80" aria-hidden="true"><circle class="disc"/>
      <circle class="usual" r="${EARTH_VIEW}"><title>Dashed: its size from Earth</title></circle></svg>`);
    this.disc = sun.querySelector(".disc");
  }

  /** Show a trip, or nothing. */
  load(trip, eph, origin, destination) {
    this.at = trip && onboard(trip, eph, origin, destination);
  }

  draw(day) {
    if (!this.at || this.box.hidden) return;
    const v = this.at(day), { sun } = v, say = (key, text) => { if (this.out[key].textContent !== text) this.out[key].textContent = text; };
    say("ship", reading(v.ship));
    say("earth", reading(v.earth));
    say("rate", v.waiting ? "Starts when the ship leaves" : v.rate < 0.9999 ? `Runs at ${num(100 * v.rate, 4)}% of normal speed` : "Runs at normal speed");
    say("drift", v.waiting ? "Starts when the ship leaves" : drift(v.behind));
    const here = v.delay * DAY_S < 0.1;
    say("delay", here ? "No delay" : duration(v.delay));
    say("answer", here ? "Earth is right here" : `Answer in ${duration(v.answer)}${v.answerAfterArrival ? ", after arrival" : ""}`);
    say("width", compared(sun.width, "Same width", "wider", "narrower"));
    say("light", compared(sun.light, "Same brightness", "brighter", "dimmer"));
    say("shift", Math.abs(sun.shift - 1) < 0.01 ? "" : `Looks ${sun.shift > 1 ? "bluer" : "redder"}`);
    this.disc.setAttribute("r", Math.max(1, EARTH_VIEW * sun.width));
    this.disc.setAttribute("fill", glow(SUN_KELVIN * sun.shift));
  }
}
