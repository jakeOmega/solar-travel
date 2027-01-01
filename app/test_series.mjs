// Checks the animation's maths: node app/test_series.mjs
import assert from "node:assert/strict";
import { dateRun } from "./static/film.js";
import { fit, motion } from "./static/fit.js";
import { around, jumps, sequence, shareTrips, useLaterTrips, windows } from "./static/series.js";

const gap = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);
const ids = [..."abcdefgh"];
const spots = Object.fromEntries(ids.map((id, i) => [id, [40 * Math.sin(5 * i + 1), 30 * Math.cos(3 * i)]]));
const moving = k => id => (id === "b" ? [spots.b[0] + 1.5 * k, spots.b[1] - k] : spots[id]);
const times = at => (a, b) => gap(at(a), at(b));
const trip = (arrive_day, depart_day = 0) => ({ trip: { depart_day, arrive_day } });

const tests = {
  "dates run evenly, across leap days, and stop where the solver does"() {
    assert.deepEqual(dateRun("2028-02-27", 4, 2, "2470-01-01"), ["2028-02-27", "2028-02-29", "2028-03-02"]);
    assert.deepEqual(dateRun("2028-02-27", 100, 2, "2028-03-01"), ["2028-02-27", "2028-02-29"]);
  },
  "a missed trip is replaced by waiting for a later date's"() {
    const frames = [["2027-01-01", trip(90, 5)], ["2027-01-11", trip(100, 3)], ["2027-01-21", trip(30, 2)], ["2027-01-31", { trip: null }]];
    const out = useLaterTrips(frames.map(([date, t]) => ({ date, trips: new Map([["a>b", t]]) }))).map(m => m.get("a>b").trip);
    assert.deepEqual(out[0], { depart_day: 22, arrive_day: 50, from: "2027-01-21" });      // through the second date, to the third's
    assert.deepEqual(out[1], { depart_day: 12, arrive_day: 40, from: "2027-01-21" });
    assert.deepEqual(out.slice(2), [{ depart_day: 2, arrive_day: 30 }, null]);
    assert.equal(frames[1][1].trip.arrive_day, 100);                   // what was passed in stays as it was
  },
  "the cheapest trip serves every date it still suits"() {
    const cost = (dv_used_km_s, depart_day, arrive_day) => ({ trip: { dv_used_km_s, depart_day, arrive_day } });
    const frames = [["2027-01-01", cost(9, 0, 50)], ["2027-01-11", cost(5, 12, 95)], ["2027-01-21", cost(7, 3, 60)], ["2027-01-31", { trip: null }]];
    const out = shareTrips(frames.map(([date, t]) => ({ date, trips: new Map([["a>b", t]]) })), 100).map(m => m.get("a>b").trip);
    assert.deepEqual(out[0], { dv_used_km_s: 7, depart_day: 23, arrive_day: 80, from: "2027-01-21" });      // the 5 would arrive too late
    assert.deepEqual(out[1], { dv_used_km_s: 5, depart_day: 12, arrive_day: 95 });
    assert.deepEqual(out[2], { dv_used_km_s: 5, depart_day: 2, arrive_day: 85, from: "2027-01-11" });
    assert.equal(out[3], null);                                                         // all left by then
  },
  "launch windows are the cheapest dates, with dearer ones on both sides"() {
    assert.deepEqual(windows([9, 6, 9, 12, 7, 6.9, 7, 11]), [1, 5]);
    assert.deepEqual(windows([5, 6, 7, 8, 7, 6]), []);                  // the best may lie outside these dates
    assert.deepEqual(windows([9, 6, 6.2, 6, 9]), [1]);                  // one window, not two
    assert.deepEqual(windows([null, 6, null]), [1]);
    assert.deepEqual(windows([6, 6.1, 6, 6.1, 6]), []);
  },
  "jumps are sudden changes, not steady or small ones"() {
    const steady = Array.from({ length: 30 }, (_, k) => 100 + 12 * k), wave = steady.map((_, k) => 100 + 30 * Math.sin(k / 4));
    assert.deepEqual(jumps(steady), []);
    assert.deepEqual(jumps(wave), []);
    assert.deepEqual(jumps(wave.map((t, k) => t + (k > 9 ? 80 : 0))).map(j => j.step), [9]);
    assert.deepEqual(jumps(wave.map((t, k) => 100 + (k > 9 ? 8 : 0))), []);
    assert.deepEqual(jumps([5, 5, null, null, 6]).map(j => [j.step, j.from, j.to]), [[1, 5, null], [3, null, 6]]);
  },
  async "bodies that keep their distances hold still, whatever way each map is turned"() {
    const ks = [0, 1, 2, 3, 4, 5];
    // the real directions turn and flip from date to date, and must not matter after the first
    const likes = ks.map(k => id => { const [x, y] = spots[id]; return k % 2 ? [-y, -x] : [x * Math.cos(k) - y * Math.sin(k), x * Math.sin(k) + y * Math.cos(k)]; });
    const maps = await sequence(ids, ks.map(k => times(moving(k))), likes, "days");
    for (const k of ks.slice(1)) {
      assert(!maps[k].rearranged);
      for (const id of ids) {
        const step = gap(maps[k].map.at[id], maps[k - 1].map.at[id]);
        assert(Math.abs(step - (id === "b" ? Math.hypot(1.5, 1) : 0)) < 0.05, `${id} moved ${step}`);
      }
    }
  },
  async "maps fit about as well as each date's own best map, and no layout is dropped without cause"() {
    // times no flat map can match, with several layouts nearly as good as each other
    const at = k => (a, b) => 10 + 3 * Math.sin(7 * (a.charCodeAt() + b.charCodeAt()) + a.charCodeAt() * b.charCodeAt() + 0.05 * k);
    const ks = [0, 1, 2, 3, 4, 5, 6, 7];
    for (const cost of ["days", "share"]) {
      const maps = await sequence(ids, ks.map(at), ks.map(() => id => spots[id]), cost);
      ks.forEach(k => {
        const own = fit(ids, at(k), id => spots[id], cost);
        assert(Math.sqrt(maps[k].map.cost / own.cost) < 1.16);
        // times change by about 0.1 a date
        if (k) assert(maps[k].rearranged || ids.every(id => gap(maps[k].map.at[id], maps[k - 1].map.at[id]) < 2));
      });
      // taking each date's best map alone moves bodies more, even when lined up afterwards
      const alone = ks.map(k => fit(ids, at(k), id => spots[id], cost).at), points = m => ids.map(id => m[id]);
      const moves = list => list.slice(1).reduce((sum, m, k) => {
        const to = motion(points(m), points(list[k]));
        return sum + ids.reduce((s, id) => s + gap(to(m[id]), list[k][id]) ** 2, 0);
      }, 0);
      assert(moves(maps.map(m => m.map.at)) <= moves(alone) * 1.001, `${moves(maps.map(m => m.map.at))} against ${moves(alone)}`);
    }
  },
  async "the chosen body is held still, and the others turn around it only when they must"() {
    const ks = [0, 1, 2, 3, 4, 5];
    const maps = (await sequence(ids, ks.map(k => times(moving(k))), ks.map(() => id => spots[id]), "days")).map(m => m.map);
    for (const id of ids) {
      const held = around(maps, id);
      held.forEach((m, k) => {
        assert.deepEqual(m.at[id], [0, 0]);
        for (const p of m.pairs) assert(Math.abs(gap(m.at[p.a], m.at[p.b]) - p.d) < 1e-6);          // still the same map
        // around a body that holds still, so do the others, and b moves as it really does
        if (k && id !== "b") for (const o of ids) assert(Math.abs(gap(m.at[o], held[k - 1].at[o]) - (o === "b" ? Math.hypot(1.5, 1) : 0)) < 0.1, `${id} ${o}`);
      });
    }
    // a map without the body, then with it again
    const gone = maps.map((m, k) => { const at = { ...m.at }; if (k === 2) delete at.c; return { ...m, at }; }), held = around(gone, "c");
    assert(!held[2].at.c);
    for (const id of ids) if (id !== "b") assert(gap(held[1].at[id], held[3].at[id]) < 0.1);
    assert.deepEqual(held[3].at.c, [0, 0]);
  },
  async "distances to one body stay exact on every date, or to a stand-in where it is missing"() {
    const at = k => (a, b) => (k === 2 && (a === "c" || b === "c") ? null : 10 + 3 * Math.sin(7 * (a.charCodeAt() + b.charCodeAt()) + a.charCodeAt() * b.charCodeAt() + 0.05 * k));
    const ks = [0, 1, 2, 3], middle = on => (on.includes("c") ? "c" : on[0]);
    const maps = (await sequence(ids, ks.map(at), ks.map(() => id => spots[id]), "days", async () => {}, middle)).map(m => m.map);
    assert.deepEqual(maps.map(m => m.exact), ["c", "c", "a", "c"]);
    for (const m of around(maps, "c")) for (const p of m.pairs) if (p.a === m.exact || p.b === m.exact) assert(Math.abs(gap(m.at[p.a], m.at[p.b]) - p.t) < 1e-9);
  },
  async "a body with no trips for a while leaves the map and comes back"() {
    const t = times(id => spots[id]), without = (a, b) => (a === "c" || b === "c" ? null : t(a, b));
    const maps = await sequence(ids, [t, without, t], [0, 1, 2].map(() => id => spots[id]), "days");
    assert(maps[0].map.at.c && !maps[1].map.at.c && maps[2].map.at.c);
    for (const id of ids) assert(gap(maps[0].map.at[id], maps[2].map.at[id]) < 0.05);
    assert.deepEqual(await sequence(ids, [() => null], [id => spots[id]], "days"), [null]);
  },
};
for (const [name, f] of Object.entries(tests)) { await f(); console.log("ok ", name); }
