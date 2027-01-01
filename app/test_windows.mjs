// Checks on the sums behind the launch window chart. Run: node app/test_windows.mjs
import assert from "node:assert/strict";
import { bestRows, budgets, dips, passes, suggest } from "./static/windows.js";

const ring = (r, tilt = 0) => Array.from({ length: 121 }, (_, i) => {
  const a = 2 * Math.PI * i / 120;
  return [r * Math.cos(a), r * Math.sin(a) * Math.cos(tilt), r * Math.sin(a) * Math.sin(tilt)];
});
const SPANS = [1, 2, 3, 4, 5, 7, 10, 20, 50], LIMITS = [1, 1e6];

const tests = {
  "Earth to Mars starts just under the 5.6 km/s transfer and shows about two windows"() {
    const s = suggest(ring(1), ring(1.524), SPANS, LIMITS);
    assert(s.lo > 4 && s.lo < 5.6, `${s.lo}`);
    assert.equal(s.years, 4);
    assert.deepEqual(suggest(ring(1.524), ring(1), SPANS, LIMITS), s);
  },
  "orbits around the bodies raise the range"() {
    const ring = r => Array.from({ length: 73 }, (_, i) => [r * Math.cos(i * Math.PI / 36), r * Math.sin(i * Math.PI / 36), 0]);
    const cost = (escape, round) => v => Math.hypot(v, escape) - round, costs = [cost(10.9, 7.7), cost(4.9, 3.5)];
    const { lo } = suggest(ring(1), ring(1.524), [1, 5], [1, 1e6], costs);
    assert(Math.abs(lo / 0.8 - 5.6) < 0.2, lo);                 // Earth to Mars
    assert.deepEqual(suggest(ring(1.524), ring(1), [1, 5], [1, 1e6], [...costs].reverse()).lo, lo);
  },
  "without stopping, only leaving counts"() {
    const out = suggest(ring(1), ring(1.524), [1, 5], [1, 1e6], [], false).lo / 0.8, back = suggest(ring(1.524), ring(1), [1, 5], [1, 1e6], [], false).lo / 0.8;
    assert(Math.abs(out - 2.94) < 0.1 && Math.abs(back - 2.65) < 0.1, `${out} ${back}`);
  },
  "a tilted orbit asks for more, and near-equal orbits still get a usable range"() {
    assert(suggest(ring(1), ring(2.77, 0.6), SPANS, LIMITS).lo > 1.2 * suggest(ring(1), ring(2.77), SPANS, LIMITS).lo);
    const s = suggest(ring(2.7), ring(2.7), SPANS, LIMITS);
    assert(s.lo >= 1 && s.hi >= 10 * s.lo && s.years === 20);
  },
  "budgets keep three digits, both ends, and no repeats"() {
    const b = budgets(4.5, 90, 40);
    assert.equal(b.length, 40); assert.equal(b[0], 4.5); assert.equal(b.at(-1), 90);
    assert(b.every(v => v === +v.toPrecision(3)));
    const tight = budgets(10, 11, 40);
    assert.equal(new Set(tight).size, tight.length);
    assert(tight.length <= 11 && tight.at(-1) === 11);
  },
  "passes visit every cell once"() {
    for (const [n, m] of [[120, 40], [7, 11], [1, 1]]) {
      const cells = passes(n, m).flat().map(String);
      assert.equal(cells.length, n * m); assert.equal(new Set(cells).size, n * m);
    }
  },
  "a larger budget never does worse than a smaller one"() {
    assert.deepEqual(bestRows([null, 300, undefined, 700, null, 200]), [-1, 1, -1, 1, 1, 5]);
  },
  "dips are the windows, without the ripples"() {
    assert.deepEqual(dips([9, 5, 5.2, 5.1, 9, null, 4, 8]), [1, 6]);
    assert.deepEqual(dips([null, null]), []);
    assert.deepEqual(dips([3, 3, 3]), [0]);
  },
};
for (const [name, test] of Object.entries(tests)) { test(); console.log("ok  " + name); }
