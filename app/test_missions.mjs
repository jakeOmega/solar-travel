// Checks on the real missions and how they are compared. Run: node app/test_missions.mjs
import assert from "node:assert/strict";
import { budget, passed, request, verdict } from "./static/compare.js";
import { MISSIONS } from "./static/mission-paths.js";

const mission = id => MISSIONS.find(m => m.id === id);
const tests = {
  "every rebuilt path runs in time order between its events"() {
    assert.equal(MISSIONS.length, 8);
    for (const { id, trip } of MISSIONS) {
      const { day, pos, speed_km_s } = trip.path;
      assert(day.length === pos.length && day.length === speed_km_s.length, id);
      assert(day.every((d, i) => !i || d >= day[i - 1]), id);
      assert(Math.abs(day[0] - trip.depart_day) < 0.01 && Math.abs(day.at(-1) - trip.arrive_day) < 0.01, id);
      assert(trip.events[0].type === "depart" && trip.events.at(-1).type === "arrive", id);
    }
  },
  "speeds and distances agree with published ones"() {
    for (const { id, checks } of MISSIONS) for (const c of checks) {
      if (c.what === "altitude" && c.published < 2000) assert(Math.abs(c.rebuilt - c.published) < 600, id);   // under a tenth of a radius
      else assert(Math.abs(c.rebuilt / c.published - 1) < 0.12, `${id} ${c.what} ${c.body}`);
    }
  },
  "the budget covers leaving, burns, flybys and stopping"() {
    const m = mission("voyager-2"), c = m.cost_km_s;
    assert(budget(m) >= c.leave + c.flybys + c.arrive && budget(m) < c.leave + c.flybys + c.arrive + 0.011);
    assert.deepEqual(request(m), { origin: "earth", destination: "neptune", date: "1977-08-20", dv_km_s: budget(m), accel_g: 3, may_wait: true });
  },
  "routes are the real ones"() {
    assert.deepEqual(passed(mission("voyager-2").trip), ["jupiter", "saturn", "uranus"]);
    assert.deepEqual(passed(mission("cassini").trip), ["venus", "venus", "earth", "jupiter"]);
  },
  "the verdict goes to the earlier arrival, and near misses are ties"() {
    const at = arrive_day => ({ arrive_day });
    assert.deepEqual(verdict(at(1000), at(700)), { winner: "solver", days: 300 });
    assert.deepEqual(verdict(at(150), at(295)), { winner: "real", days: 145 });
    assert.equal(verdict(at(3463), at(3461)).winner, "tie");
    assert.equal(verdict(at(1000), null).winner, "none");
  },
};
for (const [name, test] of Object.entries(tests)) { test(); console.log("ok ", name); }
