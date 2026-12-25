// Checks the onboard view's physics: node app/test_onboard.mjs
// With BASE_URL set, it also compares the ship's clock with the solver's on real trips.
import assert from "node:assert/strict";
import { compared, drift, LIGHT, onboard, reading, sunFrom } from "./static/onboard.js";

const C = 299792.458, DAY = 86400, AU = 149597870.7;
const near = (x, y, tolerance = 1e-6) => assert(Math.abs(x / y - 1) < tolerance, `${x} should be ${y}`);
const still = pos => ({ step: 1000, pos: [pos, pos], vel: [[0, 0, 0], [0, 0, 0]] });
const sky = { bodies: { earth: still([1, 0, 0]), there: still([1e4, 0, 0]) } };
/** A straight flight outward from Earth: x and v are functions of the day. */
const flight = (x, v, days, n = 2000) => {
  const day = Array.from({ length: n + 1 }, (_, i) => days * i / n);
  return { path: { day, pos: day.map(t => [x(t), 0, 0]), speed_km_s: day.map(v), thrust: Array(n).fill(false) } };
};
const steady = (beta, days) => flight(t => 1 + beta * LIGHT * t, () => beta * C, days);
const PULL = 1.476625 / AU;                                // the Sun slows a clock at 1 AU by this share

const tests = {
  "a steady 0.6 c runs the clock at 0.8"() {
    const v = onboard(steady(0.6, 10), sky, "earth", "there")(5);
    near(v.earth, 5); near(v.ship, 4); near(v.rate, 0.8);
  },
  "constant felt acceleration matches the textbook formula"() {
    const a = 1000 * 9.80665e-3 * DAY / C;                 // 1,000 g, in c a day
    const end = 3, trip = flight(t => 1 + LIGHT / a * (Math.hypot(1, a * t) - 1), t => C * a * t / Math.hypot(1, a * t), end);
    near(onboard(trip, sky, "earth", "there")(end).ship, Math.asinh(a * end) / a, 1e-5);
  },
  "light takes 499 s to cross 1 AU"() {
    near(onboard(flight(() => 2, () => 0, 10), sky, "earth", "there")(5).delay * DAY, 499.004784, 1e-6);
  },
  "an answer has to chase a fleeing ship"() {
    const v = onboard(steady(0.6, 100), sky, "earth", "there")(10);
    near(v.delay, 6);                                      // heard on day 16, back on day 40
    near(v.answer, 30 * 0.8);
    assert(!v.answerAfterArrival);
    assert(onboard(steady(0.6, 30), sky, "earth", "there")(10).answerAfterArrival);
  },
  "the Sun shrinks with distance, and speed stretches or squeezes the view"() {
    const far = sunFrom([30, 0, 0], [1, 0, 0], 0);
    near(far.width, 1 / 30, 1e-4); near(far.light, 1 / 900);
    const away = sunFrom([30, 0, 0], [1, 0, 0], 0.6 * C), back = sunFrom([30, 0, 0], [-1, 0, 0], 0.6 * C);
    near(away.shift, 0.5); near(away.width, far.width * 2); near(away.light, far.light / 4);
    near(back.shift, 2); near(back.width, far.width / 2); near(back.light, far.light * 4);
    near(sunFrom([30, 0, 0], [0, 1, 0], 0.6 * C).shift, 1.25);
  },
  "a ship moving like Earth keeps Earth's time, and one parked far out gains on it"() {
    const orbit = C * Math.sqrt(PULL), year = 365.25;
    assert(Math.abs(onboard(flight(() => 1, () => orbit, year), sky, "earth", "there")(year).behind * DAY) < 1e-4);
    near(-onboard(flight(() => 1e6, () => 0, year), sky, "earth", "there")(year).behind * DAY, 1.5 * PULL * year * DAY, 1e-3);
  },
  "clocks stand at zero before departure"() {
    const late = steady(0.6, 10);
    late.path.day = late.path.day.map(t => t + 50);
    const v = onboard(late, sky, "earth", "there")(20);
    assert(v.waiting && v.ship === 0 && v.earth === 0);
  },
  "words"() {
    assert.equal(reading(2 + (3 * 3600 + 12 * 60 + 44) / DAY), "2 d 03:12:44");
    assert.equal(reading(365.25 * 3 + 1.5), "3 y 1 d 12:00:00");
    assert.equal(drift(0.5 / DAY), "Ship behind by 500 ms");
    assert.equal(drift(-90 / DAY), "Ship ahead by 1.5 minutes");
    assert.equal(compared(1 / 26983, "same", "brighter", "dimmer"), "27,000× dimmer");
    assert.equal(compared(2, "same", "wider", "narrower"), "2× wider");
  },
};
if (process.env.BASE_URL) tests["the ship's clock agrees with the solver"] = async () => {
  const url = process.env.BASE_URL, date = "2026-12-25";
  for (const [destination, dv_km_s, accel_g] of [["mars", 100, 3], ["neptune", 1e5, 30], ["eris", 1e6, 1000], ["saturn", 1e6, 1e5], ["jupiter", 14, 3]]) {
    const r = await fetch(url + "/api/trips", { method: "POST", body: JSON.stringify({ origin: "earth", destination, date, dv_km_s, accel_g, may_wait: true }) });
    for (const line of (await r.text()).trim().split("\n")) {
      const { trip } = JSON.parse(line);
      if (!trip) continue;
      const days = Math.max(1, trip.arrive_day), eph = await (await fetch(`${url}/api/ephemeris?date=${date}&days=${days}`)).json();
      const v = onboard(trip, eph, "earth", destination)(trip.arrive_day);
      const off = Math.abs(v.ship - trip.ship_days) / trip.ship_days;
      console.log(`   ${destination}, ${trip.kind}: ${v.ship} days against ${trip.ship_days}, behind ${v.behind * DAY} s`);
      assert(off < 1e-4, `${destination}: off by ${off}`);
    }
  }
};
for (const [name, test] of Object.entries(tests)) { await test(); console.log("ok", name); }
