// Checks on the grand-tour search. Run: node app/test_tour.mjs
import assert from "node:assert/strict";
import { Legs, bestOrder, bestShared, divide, inOrder } from "./static/tour-search.js";

const orders = a => a.length < 2 ? [a] : a.flatMap((x, i) => orders([...a.slice(0, i), ...a.slice(i + 1)]).map(o => [x, ...o]));

// Made-up bodies on circles, and trips that take distance / dv. The ship waits when that arrives sooner.
const sky = Object.fromEntries([0.4, 0.7, 1, 1.5, 5.2, 9.5, 19].map((r, i) => ["abcdefg"[i], { r, turn: 2 * Math.PI / (365.25 * r ** 1.5), at: 2.4 * i }]));
const place = (id, t) => { const { r, turn, at } = sky[id]; return [r * Math.cos(at + turn * t), r * Math.sin(at + turn * t)]; };
function trip(a, b, ready, dv, reach = 0) {
  let best = null;
  for (let depart = ready; depart < (best?.arrive ?? ready + 3000); depart += 1) {
    const from = place(a, depart);
    let time = 0;
    for (let i = 0; i < 40; i++) { const to = place(b, depart + time); time = Math.hypot(to[0] - from[0], to[1] - from[1]) * 1700 / dv; }
    if (dv > reach && (!best || depart + time < best.arrive)) best = { depart, arrive: depart + time };
  }
  return best;
}
const tour = (stops, more) => ({
  start: "c", stops, stays: stops.map((_, i) => 5 + 20 * (i % 3)), back: false, parallel: 3, last: 40000, least: 1,
  legs: new Legs(async (...x) => trip(...x)), ...more,
});
async function everyOrder(t, dv) {
  let best = Infinity;
  for (const o of orders(t.stops.map((_, i) => i))) {
    const found = await inOrder({ ...t, stops: o.map(i => t.stops[i]), stays: o.map(i => t.stays[i]) }, dv);
    best = Math.min(best, found?.end ?? Infinity);
  }
  return best;
}
const adds = (t, best) => {
  assert.deepEqual([...best.order].sort(), t.stops.map((_, i) => i));
  assert.equal(best.legs.length, t.stops.length + (t.back ? 1 : 0));
  let day = 0, at = t.start;
  for (const l of best.legs) {
    assert(l.from === at && l.ready === day && l.depart >= day);
    day = l.arrive + l.stay; at = l.to;
  }
  assert.equal(day, best.end);
};

const tests = {
  async "the best order is as good as trying every one"() {
    for (const dv of [20, 100, 1000]) for (const back of [false, true]) {
      const t = tour(["a", "b", "d", "e", "f"], { back }), { best } = await bestOrder(t, dv);
      adds(t, best);
      const all = await everyOrder(tour(t.stops, { back }), dv);
      assert(Math.abs(best.end - all) < 1.01, `${best.end} should be ${all}`);      // trips leave on whole days
    }
  },
  async "one stop, and there and back"() {
    const t = tour(["d"], { back: true }), { best } = await bestOrder(t, 100);
    adds(t, best);
    assert.equal(best.legs[1].to, "c");
  },
  async "a body out of reach is named"() {
    const t = tour(["a", "d"], { legs: new Legs(async (a, b, ...x) => b === "a" ? null : trip(a, b, ...x)) });
    assert.deepEqual(await bestOrder(t, 100), { best: null, cut: ["a"] });
  },
  async "a waiting ship takes a trip already solved"() {
    const legs = new Legs(async (a, b, ready) => ({ depart: Math.max(ready, 50), arrive: Math.max(ready, 50) + 9 }));
    for (const day of [10, 30, 50, 60]) await legs.find("a", "b", day, 1);
    assert.equal(legs.count, 2);
    assert.equal(legs.floor("a", "b", 55, 1), 59);
  },
  async "dividing a budget finds the least total time"() {
    const time = k => Array.from({ length: 101 }, (_, u) => u ? k / u : Infinity);
    assert.deepEqual(divide([time(1), time(4), time(9)], 60), [10, 20, 30]);       // shares go as the square root
    assert.equal(divide([time(1), time(1)], 1), null);
  },
  async "a shared budget is kept to, and beats equal shares"() {
    const t = tour(["a", "d", "e", "f", "g"]), { best } = await bestShared(t, 500);
    adds(t, best);
    assert(best.legs.reduce((s, l) => s + l.dv, 0) <= 500 + 1e-9);
    assert(best.end < 0.95 * (await bestOrder(tour(t.stops), 100)).best.end);
  },
  async "a shared budget that is too small finds nothing"() {
    assert.equal((await bestShared(tour(["a", "d"]), 1.5)).best, null);
  },
};
for (const [name, test] of Object.entries(tests)) { await test(); console.log("ok ", name); }
