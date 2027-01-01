// Checks on the arrive-by search. Run: node app/test_arrive.mjs
import assert from "node:assert/strict";
import { findLowest, roundUp, safeArrival, soonestArrival } from "./static/arrive.js";

const near = (x, y) => assert(Math.abs(x / y - 1) < 1.1e-3, `${x} should be ${y}`);
const run = (f, by, lo = 1, hi = 1e6) => findLowest({ lo, hi, by, solve: async x => f(x) });

const tests = {
  async "a smooth curve gives its crossing, and a value that arrives in time"() {
    const f = x => 1000 / x;
    for (const by of [500, 30.3, 0.0123]) {
      const { lowest } = await run(f, by);
      near(lowest, 1000 / by);
      assert(f(lowest) <= by);
    }
  },
  async "a jump, with no trips at all below it"() {
    near((await run(x => x < 7.31 ? null : 200, 300)).lowest, 7.31);
  },
  async "a lucky dip below the main crossing is found"() {
    near((await run(x => x > 50 || (x > 28 && x < 31) ? 90 : 200, 100)).lowest, 28);
  },
  async "too much of it can be worse"() {
    const f = x => 100 * (x / 0.7 + 0.7 / x);            // best at 0.7, where it takes 200
    near((await run(f, 201, 0.01, 1000)).lowest, 0.7 * (1.005 - Math.sqrt(1.005 ** 2 - 1)));
  },
  async "nothing in time reports the soonest"() {
    const r = await run(x => 100 * (x / 0.7 + 0.7 / x), 199, 0.01, 1000);
    assert.equal(r.lowest, null);
    assert(Math.abs(r.soonest.day - 200) < 0.1);
    assert.equal((await run(() => null, 10)).soonest, null);
  },
  async "instant burns are allowed for, and long ones are not trusted"() {
    const trip = (model, ...burns) => ({ model, depart_day: 100, arrive_day: 300, events: burns.map(burn_days => ({ burn_days })) });
    assert.equal(safeArrival(trip("full-thrust", 90, 90)), 300);
    assert.equal(safeArrival(trip("impulsive", 4, 0, 6)), 305);
    assert.equal(safeArrival(trip("impulsive", 30, 30)), null);
  },
  async "from a value known to do, only lower ones count"() {
    const from = start => findLowest({ lo: 1, hi: 1e6, by: 300, start, solve: async x => { assert(x < start); return x < 7.31 ? null : 200; } });
    near((await from(15)).lowest, 7.31);
    assert.equal((await from(6)).lowest, 6);
  },
  async "values round up, and trips count by their safe arrival"() {
    for (const x of [7.3101, 0.123449, 99999]) assert(roundUp(x) >= x && roundUp(x) < 1.002 * x);
    assert.equal(roundUp(7.31), 7.31);
    const trip = arrive_day => ({ model: "full-thrust", arrive_day });
    assert.equal(soonestArrival([trip(9), trip(5)]), 5);
    assert.equal(soonestArrival([]), null);
  },
  async "the lowest value allowed can be the answer"() {
    const r = await run(() => 5, 10);
    assert(r.lowest === 1 && r.atFloor);
  },
};
for (const [name, test] of Object.entries(tests)) { await test(); console.log("ok ", name); }
