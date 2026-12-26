// Checks the playback speed maths: node app/test_playback.mjs
import assert from "node:assert/strict";
import { advance, momentsOf, pacing } from "./static/playback.js";

/** Real ms to play a whole run, in frames of `frame` ms. */
function runTime(moments, length, frame = 16) {
  const p = pacing(moments, length);
  let at = 0, frames = 0;
  while (at < length) { at = advance(at, frame, length, p); frames++; }
  return frames * frame;
}
const near = (a, b, share) => assert.ok(Math.abs(a / b - 1) < share, `${a}, not ${b}`);

const tests = {
  "without moments it runs evenly"() {
    near(advance(1000, 250, 9000, pacing([], 9000)), 1250, 1e-9);
    near(runTime([], 9000), 9000, 0.01);
  },
  "it is slowest at a moment and changes without a jolt"() {
    const { pace, reach } = pacing([4000], 9000);
    assert.equal(pace(4000), 0.2);
    assert.equal(pace(4000 + 1.01 * reach), 1);
    for (let x = 3000; x < 5000; x++) assert.ok(Math.abs(pace(x + 1) - pace(x)) < 0.02);
  },
  "one moment adds a second or two, and many don't stretch the run far"() {
    const one = runTime([4000], 9000), many = runTime(Array.from({ length: 40 }, (_, i) => 225 * i), 9000);
    assert.ok(one > 10500 && one < 11500, `one: ${one}`);
    assert.ok(many < 2.2 * 9000, `many: ${many}`);
  },
  "slow frames give the same run as quick ones"() {
    near(runTime([1000, 4000], 9000, 250), runTime([1000, 4000], 9000, 8), 0.04);
  },
  "an engine that starts and stops at once is one moment"() {
    assert.equal(pacing([4000, 4001, 4002], 9000).reach, pacing([4000], 9000).reach);
  },
  "a trip's moments are its events, engine changes and a close pass of the Sun"() {
    const events = [{ day: 0 }, { day: 40 }], path = { day: [0, 10, 20, 30, 40], pos: [[1, 0, 0], [0.7, 0, 0], [0, 0.2, 0], [-1, 0, 0], [-2, 0, 0]] };
    assert.deepEqual(momentsOf({ events, path }), [0, 40, 20]);
    path.pos[2] = [0, 0.6, 0];                     // no closer than half of either end
    path.thrust = [true, false, false, true];
    assert.deepEqual(momentsOf({ events, path }), [0, 40, 10, 30]);
  },
};
for (const [name, run] of Object.entries(tests)) { run(); console.log("ok ", name); }
