// Checks on vehicles with stages. Run: node app/test_vehicle.mjs
import assert from "node:assert/strict";
import { G0, land, launch } from "./static/ascent.js";
import { abilities } from "./static/common.js";
import { EXAMPLES } from "./static/examples.js";
import { between, legsOf, typicalDv, typicalEnds, whole } from "./static/legs.js";
import { groundOf } from "./static/surface-data.js";
import { checked, fromAddress, inAddress, lift, mostPayload, own, problemIn, reserveFor, ride, stackOf, standIn } from "./static/vehicle.js";

const kept = new Map();
globalThis.localStorage = { getItem: k => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v) };
const garage = await import("./static/garage.js");

const body = (id, radius_km, gm_km3_s2, usual, more) => ({ id, name: id, radius_km, gm_km3_s2, orbit_km: { usual, range: [usual / 2, usual * 100] }, ...more });
const catalog = { bodies: [body("earth", 6378.1, 398600.4, 302), body("mars", 3396.2, 42828.4, 204)], moons: [body("moon", 1737.4, 4902.8, 100, { period_days: 27.3217 })] };
const at = id => groundOf(catalog, id), near = (a, b, share) => assert(Math.abs(a / b - 1) < share, `${a} is not ${b}`);
const stage = (isp_s, thrust_n, dry_t, propellant_t, name = "") => ({ name, drive: "", count: 1, isp_s, thrust_n, dry_t, propellant_t });
const [falcon, saturn, shuttle, mars] = EXAMPLES.map(v => garage.get(v.id));

const tests = {
  "delta-v adds up over the stages, each carrying what is above it"() {
    const s = own({ payload_t: 10, stages: [stage(300, 4e6, 10, 200), stage(400, 5e5, 5, 50)] });
    near(s.dv, (300 * Math.log(275 / 75) + 400 * Math.log(65 / 15)) * G0 / 1e3, 1e-12);
    near(s.mass, 275, 1e-12);
    near(s.burn, 200e3 * 300 * G0 / 4e6 + 50e3 * 400 * G0 / 5e5, 1e-12);
    near(s.used(0, s.dv * 1e3), 250, 1e-9);
    near(s.power(0)[0], 4e6 / 275e3, 1e-12); near(s.power(s.dv * 1e3)[0], 5e5 / 15e3, 1e-9); near(s.back(0)[0], s.end, 1e-9);
    const first = 300 * G0 * Math.log(275 / 75);
    near(s.power(first + 1e-6)[0], 5e5 / 65e3, 1e-6); near(s.massAfter(first + 1e-6), 65, 1e-6);
    near(s.time(first), s.stages[0].burn, 1e-9); near(s.time(s.dv * 1e3), s.burn, 1e-9);
    assert.equal(s.dropped(0, first - 1).length, 0); assert.equal(s.dropped(first - 1, first + 1).length, 1); assert.equal(s.dropped(0, 1e9).length, 1);
  },
  "one stage flies like the same ship without stages"() {
    const ship = { isp_s: 450, thrust_n: 3e6, dry_t: 20, propellant_ratio: 9 }, can = abilities(ship), v = { payload_t: 5, stages: [stage(450, 3e6, 15, 180)] }, s = own(v), altitude = 302e3;
    near(s.dv, can.dv, 1e-12);
    near(launch(at("earth"), { accel: s.accel, power: s.power, altitude }).dv, launch(at("earth"), { accel: can.start * G0, exhaust: can.ve * 1e3, altitude }).dv, 1e-9);
    for (const id of ["moon", "mars"]) near(land(at(id), { accel: s.end, back: s.back, altitude }).dv, land(at(id), { accel: can.end * G0, exhaust: can.ve * 1e3, altitude }).dv, 1e-9);
    const one = standIn(s);
    near(one.isp_s, 450, 1e-6); near(one.propellant_ratio, 9, 1e-6); near(one.thrust_n, 3e6, 1e-6);
  },
  async "real rockets lift about what they are said to"() {
    // best case: nothing kept in reserve, and a little lighter at launch than on the day
    const most = await mostPayload(falcon, at("earth"), 2e5);
    assert(most > 22.8 && most < 28, `Falcon 9: ${most}`);
    // 140 t less the empty third stage and what it kept to go on to the Moon is 118 t or so; that stage may burn all it has here
    const moon = await mostPayload(saturn, at("earth"), 185e3);
    assert(moon > 118 && moon < 140, `Saturn V: ${moon}`);
    const { flight } = lift(falcon, 22.8, at("earth"), 2e5, "Earth");
    assert(flight.burn > 450 && flight.burn < 565, `${flight.burn}`);
  },
  async "typically they lift what their makers say"() {
    // the same, with what typical.js adds.  Falcon 9's 22.8 t is for a site 28.5 degrees from the equator, which costs 0.4 t or so
    const most = await mostPayload(falcon, at("earth"), 2e5, undefined, true);
    assert(most > 21.5 && most < 24.5, `Falcon 9: ${most}`);
  },
  "the typical case takes more of everything"() {
    const up = lift(shuttle, 280, at("earth"), 302e3, "Earth"), { typical } = up;
    near(typical.dv / up.dv, 1.04, 1e-9); assert(typical.reserve > up.reserve && typical.have < up.have && typical.landing.dv > up.landing.dv);
    const ends = [[at("earth"), 302, "Earth"], [at("mars"), 204, "Mars"]], ship = { isp_s: 3000, thrust_n: 3e6, dry_t: 50, propellant_ratio: 1 }, all = abilities(ship).dv;
    // for an engine, a vehicle and a plain budget, what is left for the way between is 5% more than the trip may use
    const q = { ship, from_surface: true, to_surface: true }, legs = typicalEnds(legsOf(q, ends)), left = all - legs.dv;
    near(legs.up.dv / legsOf(q, ends).up.dv, 1.04, 1e-9);
    const sent = between(q, legs).ship;
    near(abilities(sent).dv, left / 1.05, 1e-9);
    near(sent.dry_t * (1 + sent.propellant_ratio), 100 * Math.exp(-legs.up.dv / abilities(ship).ve), 1e-9);
    near(between({ dv_km_s: 20 }, legs).dv_km_s, (20 - legs.dv) / 1.05, 1e-12);
    near(abilities(between({ vehicle: mars, ship: standIn(own(mars)) }, typicalEnds(legsOf({ vehicle: mars, from_surface: true }, ends))).ship).dv, own(mars).dv / 1.05, 1e-6);
    near(between({ dv_km_s: 21 }, typicalEnds({ dv: 0, days: 0 })).dv_km_s, 20, 1e-12);
    const trip = whole({ depart_day: 0, arrive_day: 9, dv_used_km_s: 10, events: [], path: { day: [0, 9] } }, legsOf(q, ends));
    near(typicalDv(trip), 10.5 + legs.dv, 1e-9);
  },
  async "the most it lifts is just that"() {
    const most = await mostPayload(falcon, at("earth"), 302e3);
    assert(!lift(falcon, most, at("earth"), 302e3, "Earth").problem);
    assert.match(lift(falcon, 1.05 * most, at("earth"), 302e3, "Earth").problem, /runs out/);
    assert.equal(await mostPayload({ ...mars, launcher: null }, at("earth"), 302e3), 0);
  },
  "a stand-in has the same delta-v, burn time and first push"() {
    for (const stages of [[stage(300, 4e6, 10, 200), stage(400, 5e5, 5, 50)], [stage(900, 1e6, 10, 50), stage(900, 1e6, 10, 50)]]) {
      const s = own({ payload_t: 10, stages }), one = standIn(s), can = abilities(one), burn = one.dry_t * one.propellant_ratio * 1e3 * can.ve * 1e3 / one.thrust_n;
      near(can.dv, s.dv, 1e-6); near(burn, s.burn, 1e-4);
      if (one.propellant_ratio > 0.0101) near(can.start * G0, s.accel, 1e-4);
    }
    // a strong stage below a weak one
    const s = own({ payload_t: 1, stages: [stage(320, 1e6, 2, 30), stage(3000, 1, 1, 1)] }), one = standIn(s), can = abilities(one);
    near(can.dv, s.dv, 1e-6);
    near(one.dry_t * one.propellant_ratio * 1e3 * can.ve * 1e3 / one.thrust_n, s.burn, 1e-3);
    // the part between two flights
    near(abilities(standIn(s, 1, s.dv - 2)).dv, s.dv - 3, 1e-6);
  },
  "stand-ins stay within what the solver takes"() {
    for (const v of [{ payload_t: 1e9, stages: [stage(3e7, 1e12, 1e9, 1e12)] }, { payload_t: 0, stages: [stage(100, 0.001, 0.0001, 0.0001)] }, { payload_t: 0, stages: [stage(30570322, 1e6, 1, 999)] }]) {
      const one = standIn(own(v));
      assert(one.isp_s >= 100 && one.isp_s <= 30570322 && one.thrust_n >= 0.001 && one.thrust_n <= 1e12 && one.dry_t >= 0.001 && one.dry_t <= 1e9 && one.propellant_ratio >= 0.01 && one.propellant_ratio <= 1000, JSON.stringify(one));
      near(abilities(one).dv, own(v).dv, 1e-3);
    }
  },
  "a launcher takes a vehicle up without using its propellant"() {
    const ends = [[at("earth"), 302, "Earth"], [at("mars"), 204, "Mars"]], stack = own(mars), q = { vehicle: mars, ship: standIn(stack), from_surface: true };
    const legs = legsOf(q, ends, 1);
    assert.equal(legs.up.by, shuttle.name); assert.equal(legs.dv, 0); assert(legs.up.dv > 8 && legs.up.reserve > 0);
    near(abilities(between({ ...q }, legs).ship).dv, stack.dv, 1e-6);
    const trip = whole({ depart_day: 0, arrive_day: 9, dv_used_km_s: 5, events: [], path: { day: [0, 9] } }, legs);
    assert.equal(trip.dv_used_km_s, 5); assert(trip.depart_day > 0);
    // landing does use it, and the last stage has to do it
    const both = legsOf({ ...q, to_surface: true }, ends, 1);
    near(abilities(between({ ...q }, both).ship).dv, stack.dv - both.down.dv, 1e-6);
    assert(legsOf({ ...q, vehicle: { ...mars, launcher: null } }, ends, 1).weak);
  },
  "a launcher refuses what is too heavy, and keeps what it needs to land"() {
    const heavy = { ...mars, launcher: { ...shuttle, payload_t: 100 } };
    assert.match(ride(heavy, at("earth"), 302e3, "Earth").problem, /280 t with full tanks, more than the 100 t/);
    const { reserve, landing } = reserveFor(shuttle, at("earth"), 302e3);
    near(reserve, 250 * Math.expm1(landing.dv * 1e3 / (5100 * G0)), 1e-9);
    const free = lift({ ...shuttle, returns: false }, 280, at("earth"), 302e3, "Earth"), back = ride(mars, at("earth"), 302e3, "Earth");
    assert(back.have < free.have && back.reserve > 0 && !free.reserve);
    assert.match(lift({ ...falcon, returns: true }, 5, at("moon"), 1e5, "the Moon").problem ?? "", /^$/);
    const weak = { ...falcon, name: "Weak", returns: true, stages: [falcon.stages[0], stage(3000, 10, 4, 10)] };
    assert.match(lift(weak, 1, at("earth"), 302e3, "Earth").problem, /can't land again/);
  },
  "an address holds all of a vehicle in plain characters"() {
    const odd = { ...mars, name: "Ünïcode _ 50% & co. ~-", stages: [stage(1e-7 + 300, 1.5e11, 1e-4, 2.5e9, "a_b.c"), ...mars.stages] }, p = new URLSearchParams(inAddress(odd));
    assert.match(p.toString(), /^vehicle=[\w.-]+&launcher=[\w.-]+$/);
    assert.deepEqual(inAddress(fromAddress(p)), inAddress(odd));
    assert.equal(fromAddress(p).name, odd.name); assert.equal(fromAddress(p).launcher.returns, true);
    for (const text of ["", "x", "a_b_1_0_c__1_x_5_6_7", "%_b_1_0_c__1_300_5_6_7", "a_b_1_0_c__1_300_5_6"]) assert.equal(fromAddress(new URLSearchParams({ vehicle: text })), null);
    assert.equal(checked({ ...mars, stages: [] }), null); assert.equal(checked(null), null); assert.equal(checked({ ...mars, payload_t: "5" }), null);
    assert.match(problemIn({ ...mars, stages: [stage(5, 1, 1, 1)] }), /specific impulse/);
  },
  "every example is sound, and gets to orbit as its note says"() {
    for (const v of EXAMPLES) assert(checked(v), v.name);
    for (const v of [falcon, saturn, shuttle]) assert(!lift(v, v.payload_t, at("earth"), 302e3, "Earth").problem, v.name);
    assert(!ride(mars, at("earth"), 302e3, "Earth").problem);
  },
  "saved vehicles follow changes to their launcher, and outlive it"() {
    const tug = { id: "tug", name: "Tug", payload_t: 300, returns: false, stages: shuttle.stages, launcher: null }, ship = { ...mars, id: "ship", name: "Ship", launcher: tug };
    garage.save(ship);                             // brings its launcher along
    assert.deepEqual(garage.saved().map(v => v.id), ["tug", "ship"]);
    assert(garage.same(garage.get("ship"), ship));
    garage.save({ ...tug, name: "New tug" });
    assert.equal(garage.get("ship").launcher.name, "New tug");
    const file = garage.toFile();
    assert.equal(garage.fromFile(file), 0);
    garage.save({ ...tug, payload_t: 5 });
    assert.equal(garage.fromFile(file), 1);        // the other tug comes in beside this one
    assert.equal(garage.saved().length, 3); assert.equal(garage.get("tug").payload_t, 5);
    assert.deepEqual(garage.remove("tug"), ["Ship"]);
    assert.equal(garage.get("ship").launcher, null);
    kept.clear();
    assert.equal(garage.fromFile(file), 2); assert.equal(garage.get("ship").launcher.name, "New tug");
    for (const text of ["", "{}", "[]", '{"vehicles":[1]}']) assert.equal(garage.fromFile(text), null);
    kept.set("solar-travel vehicles", "junk"); assert.deepEqual(garage.saved(), []);
  },
  "a browser that keeps nothing still has them for now"() {
    const { setItem } = localStorage;
    localStorage.setItem = () => { throw new Error("no"); };
    assert.equal(garage.save({ ...falcon, id: "mine" }), false);
    assert.equal(garage.get("mine").name, falcon.name);
    localStorage.setItem = setItem;
  },
};
for (const [name, test] of Object.entries(tests)) { await test(); console.log("ok  " + name); }
