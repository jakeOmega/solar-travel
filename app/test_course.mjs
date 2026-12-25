// Checks the race's maths: node app/test_course.mjs
import assert from "node:assert/strict";
import { Course, finishers, ignoredBurn, pace } from "./static/course.js";

const near = (a, b, what) => assert.ok(Math.abs(a - b) < 1e-9 * Math.max(1, Math.abs(b)), `${what}: ${a}, not ${b}`);
// two bodies drifting in straight lines, and a ship that waits 10 days, burns, then coasts faster
const drift = (x, v) => ({ step: 50, pos: [0, 1, 2].map(k => [x, 50 * k * v, 0]), vel: [0, 1, 2].map(() => [0, v, 0]) });
const eph = { bodies: { a: drift(0, 0.01), b: drift(4, 0.02) } };
const trip = { depart_day: 10, arrive_day: 40, model: "impulsive", events: [{ burn_days: 2 }, { burn_days: 1 }],
  path: { day: [10, 20, 40], pos: [[0, 0.1, 0], [1, 0.1, 0], [4, 0.1, 0]], speed_km_s: [10, 30, 30], thrust: [true, false] } };
const course = new Course(trip, "a", "b");

const tests = {
  "a ship stays with its origin, flies its path, then stays with its destination"() {
    for (const [day, want] of [[5, [0, 0.05, 0]], [15, [0.5, 0.1, 0]], [30, [2.5, 0.1, 0]], [60, [4, 1.2, 0]]]) {
      course.at(day, eph).forEach((v, k) => near(v, want[k], `day ${day}`));
    }
  },
  "progress is the share of the route flown"() {
    assert.deepEqual(course.progress(5), { state: "waiting", share: 0, speed: null, burning: false });
    assert.deepEqual(course.progress(15), { state: "flying", share: 0.125, speed: 20, burning: true });
    assert.deepEqual(course.progress(30), { state: "flying", share: 0.625, speed: 30, burning: false });
    assert.deepEqual(course.progress(40), { state: "arrived", share: 1, speed: null, burning: false });
  },
  "both clocks run from 0 to the last arrival, and convert back"() {
    for (const steady of [true, false]) {
      const p = pace(3, 3000, steady);
      near(p.day(0), 0, "start"); near(p.day(1), 3000, "end");
      for (const u of [0.1, 0.5, 0.9]) {
        near(p.at(p.day(u)), u, "back");
        const slope = (p.day(u + 1e-5) - p.day(u - 1e-5)) / 2e-5;
        assert.ok(Math.abs(slope / p.rate(u) - 1) < 1e-6, "rate");
      }
    }
    assert.ok(pace(3, 3000, true).at(3) < 0.01 && pace(3, 3000, false).at(3) > 0.1, "a fast ship gets time on screen");
    assert.ok(pace(3, 3, false).day(1) === 3, "one ship");
  },
  "the soonest arrival comes first, and ships without a trip are out"() {
    const racer = (name, arrive_day) => ({ name, trip: arrive_day && { arrive_day } });
    assert.deepEqual(finishers([racer("x", 9), racer("y"), racer("z", 2)]).map(r => r.name), ["z", "x"]);
  },
  "burns only count as ignored where the solve made them instant"() {
    near(ignoredBurn(trip), 0.1, "instant");
    assert.equal(ignoredBurn({ ...trip, model: "full-thrust" }), 0);
  },
};
for (const [name, run] of Object.entries(tests)) { run(); console.log("ok ", name); }
