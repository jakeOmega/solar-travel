// Checks on the map fit. Run: node app/test_fit.mjs
import assert from "node:assert/strict";
import { align, connected, fit, problem } from "./static/fit.js";

const ids = [..."abcdefghi"];
const real = Object.fromEntries(ids.map((id, i) => [id, [Math.cos(2.4 * i) * 1.5 ** i, Math.sin(2.4 * i) * 1.5 ** i]]));
const gap = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);
const like = id => real[id];
const tests = {
  "a flat set of distances is matched exactly"() {
    for (const cost of ["days", "share"]) {
      const m = fit(ids, (a, b) => gap(real[a], real[b]), like, cost);
      assert(m.share < 1e-4, `${cost}: ${m.share}`);
      for (const p of m.pairs) assert(Math.abs(p.d - gap(m.at[p.a], m.at[p.b])) < 1e-9);
    }
  },
  "four equidistant points give the known least-squares answer"() {
    // Four points all 1 apart cannot be flat.  The best square has side s with
    // d/ds [4 (s-1)^2 + 2 (s sqrt2 - 1)^2] = 0.
    const m = fit(["a", "b", "c", "d"], () => 1, like), s = (4 + 2 * Math.SQRT2) / 8;
    const cost = 4 * (s - 1) ** 2 + 2 * (s * Math.SQRT2 - 1) ** 2;
    assert(Math.abs(m.rms - Math.sqrt(cost / 6)) < 1e-6, m.rms);
  },
  "no small move lowers the cost, and other starting points find nothing better"() {
    const t = (a, b) => Math.sqrt(gap(real[a], real[b]));
    for (const [name, w] of [["days", () => 1], ["share", x => x ** -2]]) {
      const m = fit(ids, t, like, name);
      const cost = at => m.pairs.reduce((s, p) => s + w(p.t) * (gap(at[p.a], at[p.b]) - p.t) ** 2, 0), best = cost(m.at);
      for (const id of ids) for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]])
        assert(cost({ ...m.at, [id]: [m.at[id][0] + 0.01 * dx, m.at[id][1] + 0.01 * dy] }) > best);
      for (let k = 0; k < 5; k++) {
        const other = fit(ids, t, id => [Math.sin(9 * k + ids.indexOf(id) * 5), Math.cos(4 * k + ids.indexOf(id) * 3)], name);
        assert(cost(other.at) > best * (1 - 1e-5));
      }
    }
  },
  "missing times are left out, and unreachable bodies are dropped"() {
    const t = (a, b) => (a === "i" || b === "i" || a + b === "ab" || a + b === "ba" ? null : gap(real[a], real[b]));
    assert.deepEqual(connected(ids, t), ids.slice(0, 8));
    const m = fit(ids, t, like);
    assert(!m.at.i && m.pairs.length === 27 && m.share < 1e-4);
    assert.equal(fit(ids, () => null, like), null);
  },
  "distances to one body are exact when asked for, and the rest fit as well as they then can"() {
    const t = (a, b) => (a + b === "bh" || a + b === "hb" ? null : Math.sqrt(gap(real[a], real[b])));      // b to h is unknown
    for (const [name, w] of [["days", () => 1], ["share", x => x ** -2]]) for (const pin of ["a", "b", "i"]) {
      const m = fit(ids, t, like, name, () => pin), free = fit(ids, t, like, name);
      assert(m.exact === pin && free.exact === null);
      const known = m.pairs.filter(p => p.a === pin || p.b === pin), cost = at => m.pairs.reduce((s, p) => s + w(p.t) * (gap(at[p.a], at[p.b]) - p.t) ** 2, 0);
      for (const p of known) assert(Math.abs(p.d - p.t) < 1e-9 * p.t, `${pin}: ${p.a}${p.b} ${p.d} ${p.t}`);
      const best = cost(m.at), c = m.at[pin];
      assert(best > cost(free.at));
      // turning any body around the exact one makes it worse, and random layouts settle no better
      for (const id of ids) if (id !== pin) for (const turn of [0.003, -0.003]) {
        const [x, y] = [m.at[id][0] - c[0], m.at[id][1] - c[1]];
        assert(cost({ ...m.at, [id]: [c[0] + x * Math.cos(turn) - y * Math.sin(turn), c[1] + x * Math.sin(turn) + y * Math.cos(turn)] }) > best);
      }
      const p = problem(ids, t, name, () => pin);
      for (let k = 0; k < 200; k++) assert(p.settle(ids.map((_, i) => [9 * Math.sin(9 * k + 5 * i), 9 * Math.cos(4 * k + 3 * i * i)])).cost > m.cost * (1 - 1e-5));
    }
    assert(fit(["a", "b", "c", "d"], (a, b) => gap(real[a], real[b]), like, "days", () => "c").share < 1e-4);      // nothing lost where a flat map is possible
  },
  "aligning undoes a turn and a flip"() {
    const P = ids.map(like), Q = P.map(([x, y]) => [-(0.6 * x - 0.8 * y) + 5, 0.8 * x + 0.6 * y - 2]);
    const R = align(Q, P), c = [0, 1].map(k => P.reduce((s, p) => s + p[k], 0) / P.length);
    R.forEach((r, i) => assert(gap([r[0] + c[0], r[1] + c[1]], P[i]) < 1e-9));
  },
};
for (const [name, f] of Object.entries(tests)) { f(); console.log("ok ", name); }
