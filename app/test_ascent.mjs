// Checks on taking off and landing. Run: node app/test_ascent.mjs
import assert from "node:assert/strict";
import { G0, density, land, launch, lifts } from "./static/ascent.js";
import { abilities } from "./static/common.js";
import { between, endsOn, flightsAt, legsOf, startsOn, whole } from "./static/legs.js";
import { groundOf } from "./static/surface-data.js";
import { typicalFlight } from "./static/typical.js";

const body = (id, radius_km, gm_km3_s2, usual, more) => ({ id, name: id, radius_km, gm_km3_s2, orbit_km: { usual, range: [usual / 2, usual * 100] }, ...more });
const catalog = { bodies: [body("earth", 6378.1, 398600.4, 302), body("mars", 3396.2, 42828.4, 204), body("venus", 6051.8, 324859, 298), body("jupiter", 71492, 1.267e8, 3508)],
  moons: [body("moon", 1737.4, 4902.8, 100, { period_days: 27.3217 }), body("titan", 2574.7, 8978, 1200, { period_days: 15.945 }), { id: "phobos", radius_km: 11, gm_km3_s2: 7e-4, period_days: 0.3 }] };
const at = id => groundOf(catalog, id), near = (a, b, share) => assert(Math.abs(a / b - 1) < share, `${a} is not ${b}`);
const up = (id, accel, more) => launch(at(id), { accel: accel * G0, altitude: at(id).orbit.usual * 1e3, ...more });
const down = (id, accel, more) => land(at(id), { accel: accel * G0, altitude: at(id).orbit.usual * 1e3, ...more });

const tests = {
  "a map adds the flights of each body, and knows which an engine is too weak for"() {
    const ids = ["earth", "mars", "jupiter"], usual = id => at(id).orbit.usual, both = { from_surface: true, to_surface: true };
    const { up: off, down: on } = flightsAt({ ...both, accel_g: 3 }, catalog, ids, usual);
    near(off.get("earth"), up("earth", 3).dv / 1e3, 1e-9); near(on.get("mars"), down("mars", 3).dv / 1e3, 1e-9);
    assert(!off.has("jupiter") && !on.has("jupiter"));
    const weak = flightsAt({ from_surface: true, accel_g: 0.5 }, catalog, ids, usual);
    assert(weak.up.get("earth") === null && weak.up.get("mars") > 3 && !weak.down.size);
    assert.equal(flightsAt({ accel_g: 3 }, catalog, ids, usual).up.size, 0);
  },
  "giants and bodies without orbits have no ground to use"() {
    assert.equal(at("jupiter"), null);
    assert.equal(at("phobos"), null);
    near(at("earth").spin * at("earth").radius, 465, 0.01);
  },
  "a strong engine without air needs just what two instant burns do"() {
    const { mu, radius, spin } = at("moon"), target = radius + 1e5;
    const first = Math.sqrt(2 * mu * target / (radius * (radius + target))), last = Math.sqrt(mu / target) * (1 - Math.sqrt(2 * radius / (radius + target)));
    const { dv } = up("moon", 1000);
    near(dv, first - spin * radius + last, 0.004);
    assert(dv > first - spin * radius + last);
  },
  "Apollo's ascent stage: about 1.85 km/s in some 7 minutes, here with no margin"() {
    const f = up("moon", 15600 / 4700 / G0, { exhaust: 3050, altitude: 5e4 });
    assert(f.dv > 1700 && f.dv < 1870, `${f.dv}`);
    near(f.burn, 430, 0.1);
  },
  "typically the Moon takes what Apollo's planners counted on"() {
    // NASA TN D-6846: 6056 + 40 ft/s to a 17 by 83 km orbit; 75 + 6827 + 60 + 85 ft/s from one 111 km up
    const g = at("moon"), rise = up("moon", 15600 / 4800 / G0, { exhaust: 311 * G0, altitude: 18.5e3 }), sink = down("moon", 45000 / 7300 / G0, { exhaust: 311 * G0, altitude: 111e3 });
    near(typicalFlight("launch", g, rise) + 14, 6096 * 0.3048, 0.015);      // 14 m/s to lift the far side to 83 km
    near(typicalFlight("land", g, sink), 7047 * 0.3048, 0.02);
    // through air, a landing gets time to hover instead
    const fall = down("mars", 3);
    near(typicalFlight("land", at("mars"), fall), 1.04 * fall.dv + 30 * 3.71, 0.001);
  },
  "Earth takes 9 to 9.5 km/s with the ground's help put back, and little of it is drag"() {
    for (const ve of [3300, 4400]) {
      const f = up("earth", 1.3, { exhaust: ve });
      assert(f.dv + f.turn > 8900 && f.dv + f.turn < 9500, `${f.dv}`);
      assert(f.drag > 20 && f.drag < 200, `${f.drag}`);
      assert(f.press < 36e3);
    }
  },
  "Mars with a weak engine takes the 4.1 km/s usually quoted, less some of what the ground gives"() { near(up("mars", 0.5, { exhaust: 3600 }).dv, 4000, 0.05); },
  "stronger engines and lower latitudes never need more"() {
    for (const id of ["earth", "mars", "venus", "titan", "moon"]) {
      const g = at(id).mu / at(id).radius ** 2 / G0, all = [1.1, 1.5, 3, 30, 1000].map(k => up(id, k * g).dv);
      all.slice(1).forEach((dv, i) => assert(dv < 1.004 * all[i], `${id} ${all}`));
    }
    near(up("earth", 3, { latitude: 60 }).dv - up("earth", 3).dv, 232, 0.1);
  },
  "the path starts on the ground and ends in the orbit"() {
    for (const id of ["earth", "moon", "venus"]) {
      const { path, dv, orbit, time } = up(id, 3), a = path[0], b = path.at(-1);
      assert(a.height === 0 && a.air < 1e-9 && a.t === 0);
      near(b.height, at(id).orbit.usual * 1e3, 1e-6); near(b.round, orbit, 1e-6); near(b.dv, dv, 1e-9); near(b.t, time, 1e-9);
      assert(path.every((p, i) => !i || p.t >= path[i - 1].t && p.dv >= path[i - 1].dv - 1e-9 && p.height > -1));
    }
  },
  "landing without air is taking off backward"() {
    const f = down("moon", 1), g = up("moon", 1);
    near(f.dv, g.dv, 1e-9);
    assert(f.path[0].height > 9.9e4 && f.path.at(-1).height === 0 && f.path.at(-1).air < 1e-6);
    // a ship that is heavier on the way down than at the end needs more
    assert(down("moon", 0.4, { exhaust: 3000 }).dv > down("moon", 0.4).dv);
  },
  "air does most of a landing, down to the speed of a steady fall"() {
    const f = down("earth", 3), g = at("earth");
    assert(f.air && f.dv < 250 && f.felt / G0 > 6 && f.felt / G0 < 10, `${f.dv} ${f.felt / G0}`);
    near(f.fast, Math.sqrt(2 * 400 * g.mu / g.radius ** 2 / density(g.air, f.from)[0]), 0.05);
    assert(down("venus", 3).dv < f.dv && down("mars", 3).dv > f.dv);
    const end = f.path.at(-1);
    assert(end.height === 0 && end.air < 1e-9);
  },
  "engines weaker than the pull get nowhere, and one too weak to stop late brakes from orbit"() {
    assert(!lifts(at("earth"), 9.8) && up("earth", 1) === null && down("earth", 0.9) === null);
    const f = down("mars", 0.5);
    assert(!f.air && f.dv > 3500);
  },
  "a trip between grounds splits the ship's budget, and adds up again"() {
    const q = { from_surface: true, to_surface: true, ship: { isp_s: 925, thrust_n: 4e6, dry_t: 100, propellant_ratio: 2 } }, can = abilities(q.ship);
    const ends = [[at("moon"), 100, "the Moon"], [at("mars"), 204, "Mars"]], legs = legsOf(q, ends, 1), ask = between({ ship: q.ship, start_day: 2 }, legs);
    near(abilities(ask.ship).dv + legs.dv, can.dv, 1e-9);
    near(ask.start_day, 2 + legs.up.days, 1e-12);
    // as heavy after taking off as the propellant burned leaves it
    near(ask.ship.dry_t * (1 + ask.ship.propellant_ratio), 300 * Math.exp(-legs.up.dv / can.ve), 1e-9);
    assert.equal(between({ dv_km_s: 20 }, legs).dv_km_s, 20 - legs.dv);
    const trip = whole({ depart_day: 0, arrive_day: 9, dv_used_km_s: 5, events: [{ day: 0 }, { day: 9, moon_dates: [8] }], path: { day: [0, 9] } }, legs);
    assert(Math.abs(startsOn(trip)) < 1e-12 && endsOn(trip) > 9 + legs.up.days);
    near(trip.dv_used_km_s, 5 + legs.dv, 1e-12);
    near(trip.events[1].moon_dates[0], 8 + legs.up.days, 1e-12);
    assert(legsOf({ from_surface: true, accel_g: 0.5, dv_km_s: 50 }, [[at("earth"), 302, "Earth"]], 1).weak);
    assert(legsOf({ from_surface: true, accel_g: 2, dv_km_s: 9 }, [[at("earth"), 302, "Earth"]], 1).short);
    assert.deepEqual(between({ a: 1 }, legsOf({ accel_g: 3, dv_km_s: 9 }, [])), { a: 1 });
    assert(!legsOf({ to_surface: true, stop: false, accel_g: 3, dv_km_s: 9 }, ends).down);
  },
  "the rough sums for searches are close to the exact ones"() {
    for (const accel_g of [1.07, 1.33, 2.6, 41]) {
      const q = { from_surface: true, accel_g, dv_km_s: 99 }, ends = [[at("earth"), 302, "Earth"]];
      near(legsOf(q, ends, 1, true).dv, legsOf(q, ends, 1).dv, 0.01);
    }
  },
};
for (const [name, test] of Object.entries(tests)) { test(); console.log("ok  " + name); }
