// Checks on vehicles with stages. Run: node app/test_vehicle.mjs
import assert from "node:assert/strict";
import { G0, breath, land, launch } from "./static/ascent.js";
import { abilities } from "./static/common.js";
import { EXAMPLES } from "./static/examples.js";
import { JETS } from "./static/jets.js";
import { between, legsOf, typicalDv, typicalEnds, whole } from "./static/legs.js";
import { groundOf } from "./static/surface-data.js";
import { checked, fromAddress, inAddress, lift, mostPayload, own, problemIn, reserveFor, ride, sortie, stackOf, standIn, visit } from "./static/vehicle.js";

const kept = new Map();
globalThis.localStorage = { getItem: k => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v) };
const garage = await import("./static/garage.js");

const body = (id, radius_km, gm_km3_s2, usual, more) => ({ id, name: id, radius_km, gm_km3_s2, orbit_km: { usual, range: [usual / 2, usual * 100] }, ...more });
const catalog = { bodies: [body("earth", 6378.1, 398600.4, 302), body("mars", 3396.2, 42828.4, 204)], moons: [body("moon", 1737.4, 4902.8, 100, { period_days: 27.3217 })] };
const at = id => groundOf(catalog, id), near = (a, b, share) => assert(Math.abs(a / b - 1) < share, `${a} is not ${b}`);
const stage = (isp_s, thrust_n, dry_t, propellant_t, name = "") => ({ name, drive: "", count: 1, isp_s, thrust_n, dry_t, propellant_t });
const [falcon, saturn, atlas, shuttle, breather, mars, lem, lander] = EXAMPLES.map(v => garage.get(v.id));

const tests = {
  "engines that breathe air fade as it thins and as speed nears their limit"() {
    const jet = { top: 2400 }, ram = { top: 1750, ram: true };
    near(breath(jet, 1.225, 0), 1, 1e-9); near(breath(jet, 0.1225, 0), 0.1, 1e-9);
    assert(breath(jet, 0.1, 800) > 3 * breath(jet, 0.1, 0));
    for (const e of [jet, ram]) { assert.equal(breath(e, 1.225, e.top), 0); assert(breath(e, 65, 300) <= 1); }
    assert.equal(breath(ram, 1.225, 0), 0);
    near(breath(ram, 1.225, 900), 1, 0.05);
  },
  "a shuttle with jets and rockets in one stage reaches orbit on propellant that wouldn't do for the rockets alone"() {
    const up = v => lift(v, v.payload_t, at("earth"), 302e3, "Earth"), plain = structuredClone(breather);
    delete plain.stages[0].jet;
    const both = up(breather), alone = up(plain), { flight } = both;
    assert(!both.problem && !both.typical.problem, both.problem ?? both.typical.problem);
    assert.match(alone.problem, /runs out of propellant/);
    // the rockets start well up, where the air is thin, and then do nearly all of the work
    assert(flight.alone.height > 1e4 && flight.alone.height < 4e4 && flight.alone.speed > 300 && flight.alone.speed < 2400, JSON.stringify(flight.alone));
    assert(flight.gone > flight.dv + 1000);
    near(flight.path.at(-1).height, 302e3, 1e-6); near(flight.path.at(-1).dv, flight.dv, 1e-9);
    // without air they are dead weight, and so are fuel burners without oxygen
    const moon = lift(breather, 14, at("moon"), 1e5, "the Moon");
    assert(!moon.flight.alone); near(moon.dv, lift(plain, 14, at("moon"), 1e5, "the Moon").dv, 1e-9);
    const stack = v => stackOf(v, 0), burner = structuredClone(breather);
    Object.assign(burner.stages[0].jet, { isp_s: 3600, oxygen: true });
    assert(stack(burner).jets(at("earth")) && !stack(burner).jets(at("mars")) && stack(breather).jets(at("mars")));
    near(stack(burner).jets(at("earth"))(0).uses, 452.3 / 3600, 1e-9);
    assert(up(burner).dv > both.dv);
  },
  "jets lift a ship whose rocket is weaker than gravity, by itself, as a launcher and in the planner"() {
    const v = structuredClone(breather), [s] = v.stages;
    v.payload_t = 5;
    Object.assign(s, { thrust_n: 2279000, dry_t: 40 });
    const g = at("earth"), rider = { ...structuredClone(falcon), id: "rider", payload_t: 1, stages: [stage(340, 1e5, 1, 2)] };
    for (const [thrust, jet] of [[2279000, {}], [1.1e6, { thrust_n: 1e7, top: 30000, heat: 5000 }]]) {
      s.thrust_n = thrust; Object.assign(s.jet, jet);
      assert(own(v).accel < 0.85 * G0);
      const up = lift(v, 5, g, 302e3, "Earth");
      assert(!up.problem, up.problem);
      assert(!ride({ ...rider, launcher: v }, g, 302e3, "Earth").problem);
      const legs = legsOf({ vehicle: v, from_surface: true }, [[g, 302, "Earth"]]);
      near(legs.up.dv, up.dv, 1e-9); assert(!legs.weak && !legs.short);
    }
    // a ramjet can't do that, nor jets too weak for the whole ship
    for (const jet of [{ ram: true }, { ram: false, thrust_n: 1e6 }]) { Object.assign(s.jet, jet); assert.match(lift(v, 5, g, 302e3, "Earth").problem, /too weak to take off/); }
  },
  "jets that are fast enough fling a ship with a weak rocket out of the air, sooner if it takes more pressure"() {
    const v = structuredClone(breather), [s] = v.stages;
    Object.assign(v, { payload_t: 5 }); Object.assign(s, { thrust_n: 330300, dry_t: 35 }); Object.assign(s.jet, { thrust_n: 1e7, top: 30000, heat: 5000 });
    const up = () => lift(v, 5, at("earth"), 302e3, "Earth");
    assert(own(v).accel < 0.13 * G0);
    // jets that go on past the speed of an orbit leave the rocket next to nothing, at any pressure from the usual one up
    for (const kpa of [35, 45, 60, 100]) {
      v.press_kpa = kpa;
      const { dv, problem, flight } = up();
      assert(!problem && dv < 0.2 && flight.gone > 8000 && flight.press < 1.02e3 * kpa, `${kpa} ${problem} ${dv} ${flight?.press}`);
    }
    // jets that stop well before that throw it out of the air, and the rocket does the rest
    Object.assign(s.jet, { top: 8000, heat: 20000 });
    const { dv, problem, flight } = up();
    assert(!problem && dv < 2 && flight.alone.speed > 3500 && flight.press > 5e4, `${problem} ${dv} ${JSON.stringify(flight?.alone)}`);
    v.press_kpa = 10;
    assert.match(up().problem, /rocket is too weak to take over/);
    // it is kept, and a link without it means the usual
    v.press_kpa = 100;
    assert.equal(fromAddress(new URLSearchParams(inAddress(v))).press_kpa, 100);
    assert.equal(fromAddress(new URLSearchParams(inAddress(breather))).press_kpa, 35);
    assert.match(problemIn({ ...v, press_kpa: 0 }), /Air pressure/);
  },
  "a very weak rocket's long last burns follow the curve of the planet"() {
    const v = structuredClone(breather), [s] = v.stages;
    Object.assign(v, { payload_t: 5, press_kpa: 3500 }); Object.assign(s, { dry_t: 35 }); Object.assign(s.jet, { thrust_n: 1e7, top: 30000, heat: 5000 });
    for (const thrust_n of [3000, 20000, 330300]) {
      s.thrust_n = thrust_n;
      const { problem, flight } = lift(v, 5, at("earth"), 302e3, "Earth");
      assert(!problem, problem);
      flight.path.slice(1).forEach((p, i) => {
        const q = flight.path[i];
        assert(p.angle - q.angle < 0.06 && p.angle >= q.angle && p.t >= q.t && p.dv >= q.dv - 1e-6 && Math.abs(p.height - q.height) < 1e4, `${thrust_n} ${JSON.stringify([q, p])}`);
      });
      near(flight.path.at(-1).dv, flight.dv, 1e-6); near(flight.path.at(-2).height, 302e3, 1e-3);
    }
  },
  "a fast air-breather is held back by heat, and the page's picks go faster the more of it the ship takes"() {
    const jet = JETS.find(j => j.id === "antimatter-jet"), v = structuredClone(breather), up = () => lift(v, v.payload_t, at("earth"), 302e3, "Earth");
    Object.assign(v.stages[0].jet, { thrust_n: 1e7, top: jet.top });
    const cool = up();
    v.stages[0].jet.heat = jet.heat;
    const hot = up();
    assert(cool.held().heat > 1000, `${cool.held().heat}`);
    assert(hot.dv < cool.dv - 1 && hot.held().heat < cool.held().heat / 2, `${hot.dv} ${cool.dv} ${hot.held().heat}`);
    assert(JETS.every(j => !problemIn({ payload_t: 1, stages: [{ ...v.stages[0], jet: { ...j, heat: j.heat ?? 200 } }] })));
  },
  "air-breathing engines survive links and files, and bad ones are refused"() {
    const v = structuredClone({ ...breather, stages: [falcon.stages[0], ...breather.stages] }), back = fromAddress(new URLSearchParams(new URLSearchParams(inAddress(v)).toString()));
    assert.deepEqual(back, { ...checked(v), launcher: null, lander: null });
    assert(!("jet" in back.stages[0]) && back.stages[1].jet.top === 2400);
    for (const [change, text] of [[{ top: 1 }, /top speed/], [{ isp_s: 5 }, /or 0/], [{ heat: 1 }, /heat from the air/], [{ thrust_n: NaN }, /thrust in air/]]) assert.match(problemIn({ ...v, stages: [{ ...v.stages[1], jet: { ...v.stages[1].jet, ...change } }] }), text);
    const { vehicle } = inAddress(v), hot = structuredClone(v);
    hot.stages[1].jet.heat = 5000;
    assert.equal(fromAddress(new URLSearchParams(inAddress(hot))).stages[1].jet.heat, 5000);
    assert.equal(back.stages[1].jet.heat, 200);           // links from before this was a choice leave it out
    for (const broken of [vehicle.slice(0, -5), vehicle + "_9", vehicle.replace("_-_1_", "_-_7_")]) assert.equal(fromAddress(new URLSearchParams({ vehicle: broken })), null);
  },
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
    assert(most > 22.8 && most < 29, `Falcon 9: ${most}`);
    // 140 t less the empty third stage and what it kept to go on to the Moon is 118 t or so; that stage may burn all it has here
    const moon = await mostPayload(saturn, at("earth"), 185e3);
    assert(moon > 118 && moon < 155, `Saturn V: ${moon}`);
    const centaur = await mostPayload(atlas, at("earth"), 185e3);
    assert(centaur > 9.8 && centaur < 15, `Atlas V 401: ${centaur}`);
    const { flight } = lift(falcon, 22.8, at("earth"), 2e5, "Earth");
    assert(flight.burn > 450 && flight.burn < 565, `${flight.burn}`);
  },
  "an upper stage below 1 g gets to orbit if the first one gives it enough"() {
    // one or two RS-25s with 4.4 or 6.5 km/s, below a second stage that starts at 0.28 g and never gets to 1 g
    const rocket = (n, upper = 1) => ({ name: "Rocket", payload_t: 11.5, returns: false, stages: [stage(452.3, n * 2279000, 20, n * 100.7), stage(465.5, 110100 * upper, 3, 25.5, "Top")] });
    const two = lift(rocket(2), 11.5, at("earth"), 302e3, "Earth");
    assert(!two.problem && two.dv > 8.3 && two.dv < 8.9 && two.have > 10.9, `${two.dv}`);
    near(two.flight.path.at(-1).height, 302e3, 1e-6); near(two.flight.path.at(-1).dv, two.flight.dv, 1e-9);
    assert(two.flight.path.every((p, i, all) => !i || p.t >= all[i - 1].t && p.angle >= all[i - 1].angle && p.height > -1));
    // more thrust on top needs less, and a far weaker one can't do it
    assert(lift(rocket(2, 3), 11.5, at("earth"), 302e3, "Earth").dv < two.dv);
    assert.match(lift(rocket(1, 0.5), 11.5, at("earth"), 302e3, "Earth").problem, /Top starts at 0.14 g.*falls back/);
    const q = { vehicle: rocket(1, 0.5), from_surface: true };
    assert.match(legsOf({ ...q, ship: standIn(own(q.vehicle)) }, [[at("earth"), 302, "Earth"]], 1).weak.text, /falls back/);
  },
  async "typically they lift what their makers say"() {
    // the same, with what typical.js adds.  Falcon 9's 22.8 t is for a site 28.5 degrees from the equator, which costs 0.4 t or so
    const most = await mostPayload(falcon, at("earth"), 2e5, undefined, true);
    assert(most > 22.8 && most < 25, `Falcon 9: ${most}`);
  },
  "the typical case takes more of everything"() {
    const up = lift(shuttle, 280, at("earth"), 302e3, "Earth"), { typical } = up;
    near(typical.dv / up.dv, 1.05, 1e-9); assert(typical.reserve > up.reserve && typical.have < up.have && typical.landing.dv > up.landing.dv);
    const ends = [[at("earth"), 302, "Earth"], [at("mars"), 204, "Mars"]], ship = { isp_s: 3000, thrust_n: 3e6, dry_t: 50, propellant_ratio: 1 }, all = abilities(ship).dv;
    // for an engine, a vehicle and a plain budget, what is left for the way between is 5% more than the trip may use
    const q = { ship, from_surface: true, to_surface: true }, legs = typicalEnds(legsOf(q, ends)), left = all - legs.dv;
    near(legs.up.dv / legsOf(q, ends).up.dv, 1.05, 1e-9);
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
    const self = { ...q, vehicle: { ...mars, lander: null } }, both = legsOf({ ...self, to_surface: true }, ends, 1);
    near(abilities(between(self, both).ship).dv, stack.dv - both.down.dv, 1e-6);
    assert(legsOf({ ...q, vehicle: { ...mars, launcher: null } }, ends, 1).weak);
  },
  "the Apollo lunar module lands on the Moon and gets back, with the margins it had"() {
    const { down, up, have } = sortie(lem, at("moon"), 1e5, "the Moon");
    // published: 2.5 km/s in the descent stage, which also covered hovering, and 2.22 in the ascent stage
    assert(down.dv > 1.7 && down.dv < 2.1, `${down.dv}`); assert(up.dv > 1.7 && up.dv < 1.9, `${up.dv}`);
    assert.deepEqual([down.drops, up.leaves], [[], ["Descent stage"]]); near(up.have, 2.22, 0.06); near(have, 4.72, 0.06);
    assert.match(sortie(lem, at("earth"), 302e3, "Earth").problem, /too weak to stop/); assert.match(sortie(lander, at("earth"), 302e3, "Earth").stuck, /can't get back up/);
    // with a stronger pull the landing empties the first stage, and the second one finishes it
    const heavy = sortie(lem, at("mars"), 204e3, "Mars");
    assert(heavy.down.dv < 4.4 && heavy.stuck);
  },
  "a lander touches down as heavy as it then is, and can come back up in one piece"() {
    const s = own(lander), { down, up } = sortie(lander, at("mars"), 204e3, "Mars"), used = 1e3 * down.dv;
    near(land(at("mars"), { accel: s.power(used)[0], back: left => s.power(used - left), altitude: 204e3 }).dv, used, 0.005);
    assert(up.dv < up.have && !up.leaves.length); near(up.have, s.dv - down.dv, 1e-9);
    // a stage that can't come back alone takes the one that landed along
    const pair = { ...lander, stages: [stage(370, 1e6, 6, 36), stage(370, 2e5, 2, 3)] }, both = sortie(pair, at("mars"), 204e3, "Mars");
    assert(both.up && !both.up.leaves.length);
    assert.match(sortie({ ...lander, stages: [stage(370, 1e5, 8, 39)] }, at("mars"), 204e3, "Mars").problem, /too weak to stop/);
    assert.match(sortie({ ...lander, stages: [stage(370, 1e6, 8, 1)] }, at("moon"), 1e5, "the Moon").problem, /it has/);
  },
  "a ship with a lander stays in orbit and lands for free"() {
    const ends = [[at("earth"), 302, "Earth"], [at("mars"), 204, "Mars"]], stack = own(mars), q = { vehicle: mars, ship: standIn(stack), from_surface: true, to_surface: true };
    const legs = legsOf(q, ends, 1);
    assert.equal(legs.down.by, lander.name); assert.equal(legs.dv, 0); assert(legs.down.dv > 0.5 && legs.down.back.dv > 3 && legs.down.days > 0);
    near(abilities(between(q, legs).ship).dv, stack.dv, 1e-6);
    assert.match(legsOf({ ...q, vehicle: { ...mars, payload_t: 40 } }, ends, 1).weak.text, /Mars lander weighs 50 t with full tanks, more than the 40 t/);
    const there = visit(mars, at("mars"), 204e3, "Mars");
    assert(there.up && !there.strands && !there.lacks && there.down.typical > there.down.dv && there.up.typical.have < there.up.have);
    // the typical case leaves the ship's budget alone too, and says when the lander can't come back in it
    assert.equal(typicalEnds(legs).dv, 0); near(typicalDv({ dv_used_km_s: 4, ...legs }), 4.2, 1e-9);
    const tight = { ...lander, stages: [stage(370, 1e6, 8, 27.5)] };
    assert.match(sortie(tight, at("mars"), 204e3, "Mars").strands, /short of getting back up/);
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
    assert.match(p.toString(), /^vehicle=[\w.-]+&launcher=[\w.-]+&lander=[\w.-]+$/);
    assert.deepEqual(inAddress(fromAddress(p)), inAddress(odd));
    assert.equal(fromAddress(p).name, odd.name); assert.equal(fromAddress(p).launcher.returns, true); assert.equal(fromAddress(p).lander.name, lander.name);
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
    const tug = { id: "tug", name: "Tug", payload_t: 300, returns: false, stages: shuttle.stages, launcher: null }, ship = { ...mars, id: "ship", name: "Ship", launcher: tug, lander: null };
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
    assert.deepEqual(garage.remove("tug"), { launcher: ["Ship"], lander: [] });
    assert.equal(garage.get("ship").launcher, null);
    kept.clear();
    assert.equal(garage.fromFile(file), 2); assert.equal(garage.get("ship").launcher.name, "New tug");
    // and the same for a lander
    const boat = { ...lander, id: "boat", name: "Boat" };
    garage.save({ ...mars, id: "carrier", name: "Carrier", lander: boat });
    garage.save({ ...boat, name: "New boat" });
    assert.equal(garage.get("carrier").lander.name, "New boat"); assert.equal(garage.get("carrier").launcher.name, shuttle.name);
    const second = garage.toFile();
    assert.equal(garage.fromFile(second), 0);
    assert.deepEqual(garage.remove("boat"), { launcher: [], lander: ["Carrier"] });
    assert.equal(garage.get("carrier").lander, null); assert.equal(garage.fromFile(second), 2);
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
