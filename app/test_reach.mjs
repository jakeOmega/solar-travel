// Checks on the sums behind the reachability map. Run: node app/test_reach.mjs
import assert from "node:assert/strict";
import { abilities, marks, soonest, squeeze, timeScale } from "./static/reachable.js";

const near = (x, y) => assert(Math.abs(x - y) <= 1e-9 * Math.max(1, Math.abs(y)), `${x} should be ${y}`);
const trip = (arrive_day, burn_days, model = "impulsive") => ({ model, depart_day: 0, arrive_day, events: [{ burn_days }] });

const tests = {
  "the time scale runs both ways, from 0 to 1"() {
    for (const [first, end] of [[24.5, 2870], [0.7, 9], [150, 60000], [3652, 3652]]) {
      const s = timeScale(first, end);
      near(s.at(0), 0); near(s.at(end), 1); near(s.day(1), end);
      for (const d of [0, first / 3, first, end / 2]) near(s.day(s.at(d)), d);
    }
  },
  "marks are in range and far enough apart"() {
    const s = timeScale(24.5, 2870), m = marks(s, 0.08);
    assert(m.length >= 4);
    m.forEach((a, i) => assert(a.day <= s.end && (i ? m[i - 1].at : Infinity) - a.at >= 0.08));
  },
  "the earliest trip counts"() {
    assert.equal(soonest([trip(90, 1), trip(70, 0, "full-thrust"), trip(80, 1)]).trip.arrive_day, 70);
    assert.equal(soonest([]), null);
  },
  "a trip with burns too long to be instant gives way to a later sound one"() {
    const r = soonest([trip(50, 40), trip(80, 1)]);
    assert.equal(r.trip.arrive_day, 80); assert.equal(r.rough, false);
    assert.equal(soonest([trip(50, 40)]).rough, true);
  },
  "squeezing keeps direction and order"() {
    assert.deepEqual(squeeze([0, 0, 0]), [0, 0, 0]);
    const [x, y] = squeeze([3, 4, 0]);
    near(y / x, 4 / 3);
    const size = r => squeeze([r, 0, 0])[0];
    assert(size(0.4) < size(1) && size(1) < size(30) && size(30) < size(95) && size(95) < 8 * size(0.4));
  },
  "a ship's delta-v and acceleration"() {
    const a = abilities({ isp_s: 1000, thrust_n: 9806.65, dry_t: 1, propellant_ratio: Math.E - 1 });
    near(a.dv, 9.80665); near(a.end, 1); near(a.start, 1 / Math.E);
  },
};
for (const [name, run] of Object.entries(tests)) { run(); console.log("ok  " + name); }
