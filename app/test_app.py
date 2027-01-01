"""Checks on the interface in API.md. Run: python app/test_app.py

Set BASE_URL to test another backend that is already running.
"""
import http.client
import json
import math
import os
import threading
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor

import numpy as np

BASE = os.environ.get("BASE_URL")
Q = dict(origin="earth", destination="mars", date="2026-12-24", dv_km_s=1000, accel_g=3, may_wait=True)


def ship(isp, thrust, dry, ratio, **kw):
    q = dict(Q, ship=dict(isp_s=isp, thrust_n=thrust, dry_t=dry, propellant_ratio=ratio), **kw)
    del q["dv_km_s"], q["accel_g"]
    return q


def budget(q):
    """The rocket equation, km/s."""
    s = q.get("ship")
    return s["isp_s"] * 9.80665e-3 * np.log(1 + s["propellant_ratio"]) if s else q["dv_km_s"]


CASES = {
    "fast": Q,
    "acceleration-limited": dict(Q, destination="jupiter", dv_km_s=100000),
    "probe near light speed": dict(Q, destination="jupiter", dv_km_s=100000, accel_g=1000),
    "top of both ranges": dict(Q, destination="neptune", dv_km_s=1e6, accel_g=1e5),
    "shortest hop": dict(Q, origin="venus", destination="mercury", dv_km_s=1e6, accel_g=1e5),
    "tiny burns": dict(Q, dv_km_s=10, accel_g=1e5, may_wait=False),
    "slow, leave now": dict(Q, dv_km_s=10, may_wait=False),
    "wait": dict(Q, dv_km_s=6),
    "flyby": dict(Q, destination="mercury", dv_km_s=15),
    "burn on the way": dict(Q, destination="saturn", dv_km_s=30, may_wait=False),
    "burning all the way": dict(Q, destination="neptune", dv_km_s=100000, accel_g=0.05, may_wait=False),
    "ship, nuclear thermal": ship(925, 333600, 100, 1.5),
    "ship, fission pulse": ship(1850, 3.5e6, 200, 2),
    "ship, star probe": ship(1.08e6, 7.54e6, 1690, 27, destination="neptune"),
    "ship, fusion": ship(35435, 27800, 829, 1.04, destination="jupiter"),
    "ship, plasma": ship(4900, 5.8, 5, 0.5),
    "ship, fast model only": ship(527000, 43, 296, 0.024, destination="neptune", may_wait=False),
    "dwarf planet": dict(Q, destination="eris"),
    "centuries": dict(Q, origin="eris", destination="sedna", dv_km_s=8, may_wait=False),
    "asteroid": dict(Q, origin="mars", destination="psyche", dv_km_s=9),
    "out of reach": dict(Q, destination="saturn", dv_km_s=5),
}


def get(path):
    with urllib.request.urlopen(BASE + path) as r:
        return json.load(r)


def solve(q):
    req = urllib.request.Request(BASE + "/api/trips", json.dumps(q).encode())
    with urllib.request.urlopen(req) as r:
        lines = [json.loads(x) for x in r]
    assert lines[-1].get("done"), lines[-1]
    trips = [x["trip"] for x in lines[:-1]]
    if any(t.get("moon_guess") is False for t in trips):      # these replace those that guess where moons are
        trips = [t for t in trips if not t.get("moon_guess")]
    return sorted(trips, key=lambda t: t["arrive_day"])


def body_at(eph, body, day):
    if body in eph.get("distant", {}):
        d = eph["distant"][body]
        return np.array(d["pos"]) + day * np.array(d["vel"])
    e = eph["bodies"][body]
    i = min(int(day / e["step"]), len(e["pos"]) - 2)
    s = day / e["step"] - i
    p, v = np.array(e["pos"][i:i + 2]), np.array(e["vel"][i:i + 2]) * e["step"]
    return ((1 + 2 * s) * (1 - s)**2 * p[0] + s * (1 - s)**2 * v[0]
            + s * s * (3 - 2 * s) * p[1] + s * s * (s - 1) * v[1])


def check_trip(q, t):
    """The trip must start and end at its bodies, obey its limits, and be self-consistent."""
    p, ev = t["path"], t["events"]
    day, pos = np.array(p["day"]), np.array(p["pos"])
    assert len(day) == len(pos) == len(p["speed_km_s"]) == len(p["thrust"]) + 1
    assert (np.diff(day) >= 0).all()
    assert abs(day[0] - t["depart_day"]) < 1e-5 and abs(day[-1] - t["arrive_day"]) < 1e-5
    # slow trips to the stars outlast the longest reply, so look at each end by itself
    long = t["arrive_day"] > 100000
    eph = get("/api/ephemeris?date=%s&days=%r" % (q["date"], t["depart_day"] + 1 if long else t["arrive_day"] + 1))
    end = get("/api/ephemeris?date=%s&days=1&from=%r" % (q["date"], t["arrive_day"])) if long else eph
    size = np.linalg.norm(pos, axis=1).max()
    for e in ev:
        if e["body"]:
            i = np.argmin(abs(day - e["day"]))
            miss = np.linalg.norm(pos[i] - (body_at(end, e["body"], 0) if long and e["type"] == "arrive"
                                             else body_at(eph, e["body"], e["day"])))
            assert miss < min(1e-4 * size, 0.01), (e["type"], e["body"], miss)
    assert t["dv_used_km_s"] <= budget(q) * (1 + 1e-6)
    assert abs(sum(e["dv_km_s"] for e in ev) - t["dv_used_km_s"]) < 1e-6
    assert ev[0]["type"] == "depart" and ev[-1]["type"] == "arrive"
    assert [e["body"] for e in ev if e["type"] == "flyby"] == t["via"]
    # distance flown must match the speed
    if t["model"] != "estimate":
        step = np.linalg.norm(np.diff(pos, axis=0), axis=1).sum() * 1.495978707e8
        v = np.array(p["speed_km_s"])
        flown = (0.5 * (v[1:] + v[:-1]) * np.diff(day)).sum() * 86400
        assert abs(step / flown - 1) < 3e-3, step / flown
    if not q["may_wait"]:
        assert t["depart_day"] < 1e-3


def check_long_routes():
    """On the budgets of Cassini, Mariner 10 and Juno, trips must be about as quick as the real ones."""
    for destination, date, dv, real in (("saturn", "1997-10-15", 10.23, 2451), ("mercury", "1973-11-03", 14.79, 147),
                                        ("jupiter", "2011-08-05", 11.78, 1796)):
        q = dict(Q, destination=destination, date=date, dv_km_s=dv)
        best = solve(q)[0]
        check_trip(q, best)
        assert best["arrive_day"] < 1.005 * real and best["kind"] == "flyby", (destination, best["arrive_day"])
        assert all(e["altitude_km"] > 200 for e in best["events"] if e["type"] == "flyby")
        if destination == "saturn":
            assert best["via"] == ["venus", "venus", "earth", "jupiter"]


def check_sun_detours():
    """With the Sun in the way, a fast trip must bend around it, with a burn on the way if it coasts."""
    for origin, destination, date, dv, accel, burns in (("earth", "mercury", "2026-12-25", 1000, 1, 1),
                                                        ("earth", "mars", "2026-01-08", 5000, 1, 0),
                                                        ("venus", "uranus", "2027-03-02", 100000, 3, 0)):
        q = dict(origin=origin, destination=destination, date=date, dv_km_s=dv, accel_g=accel, may_wait=False)
        best = solve(q)[0]
        check_trip(q, best)
        assert best["model"] == "full-thrust" and 0.0998 < best["sun_min_au"] < 0.101, (destination, best["sun_min_au"])
        assert [e["type"] for e in best["events"]] == ["depart"] + ["burn"] * burns + ["arrive"], destination


def test_trips():
    engines = "ship" in get("/api/catalog")["limits"]
    if not engines:
        print("    this backend doesn't take an engine and propellant")
    cases = {k: q for k, q in CASES.items() if engines or "ship" not in q}
    with ThreadPoolExecutor(min(4, os.cpu_count())) as pool:
        found = dict(zip(cases, pool.map(solve, cases.values())))
    for name, q in cases.items():
        ts = found[name]
        for t in ts:
            check_trip(q, t)
        print("   %-22s %s" % (name, ", ".join("%s %.2f d" % (t["kind"], t["arrive_day"]) for t in ts) or "none"))
    assert abs(found["fast"][0]["arrive_day"] - 3.54) < 0.01
    a, b = found["acceleration-limited"][0], found["probe near light speed"][0]
    assert a["limited_by"] == "acceleration" and a["dv_used_km_s"] < 10000
    assert b["limited_by"] == "budget" and 0.98 < b["ship_days"] / b["arrive_day"] < 0.999
    c = found["top of both ranges"][0]
    assert abs(c["arrive_day"] * 24 - 4.6) < 0.1 and 0.9 < c["peak_speed_km_s"] / 299792.458 < 1
    # a long chain of flybys may arrive sooner still
    waits = [next(t for t in found[name] if t["kind"] == "window") for name in ("wait", "ship, nuclear thermal")[:2 if engines else 1]]
    assert waits[0]["depart_day"] > 600
    assert found["flyby"][0]["kind"] == "flyby" and found["flyby"][0]["events"][1]["altitude_km"] > 0
    if get("/api/catalog")["solver"] == "rattle":
        check_long_routes()
        check_spiral()
        check_sun_detours()
    assert found["burn on the way"][0]["kind"] == "midcourse"
    assert found["out of reach"] == []
    assert found["dwarf planet"] and found["asteroid"][0]["depart_day"] > 800
    assert all(t["arrive_day"] < 120001 for ts in found.values() for t in ts)
    if not engines:
        return
    assert found["burning all the way"][0]["model"] == "full-thrust"
    weak = found["ship, fast model only"][0]["model"]
    assert weak == ("full-thrust" if get("/api/catalog")["solver"] == "rattle" else "estimate")
    assert found["ship, fusion"][0]["limited_by"] == "acceleration"
    # constant thrust uses propellant at a constant rate, so the burn times follow from it
    for name in ("ship, fission pulse", "ship, plasma"):
        s, t = CASES[name]["ship"], found[name][0]
        assert t["model"] == "full-thrust" and t["limited_by"] == "budget"
        flow = s["thrust_n"] / (s["isp_s"] * 9.80665)
        burn = s["dry_t"] * 1e3 * s["propellant_ratio"] / flow / 86400
        assert abs(sum(e["burn_days"] for e in t["events"]) / burn - 1) < 1e-4


def check_spiral():
    """An engine so weak that the ship circles the Sun on the way (Rattle only)."""
    q = ship(3000, 10, 10, 2, origin="mercury", destination="earth", may_wait=False)
    best = min(solve(q), key=lambda t: t["arrive_day"])
    check_trip(q, best)
    assert best["model"] == "full-thrust" and best["sun_turns"] > 2
    s = q["ship"]
    burns = sum(e["burn_days"] for e in best["events"]) * 86400
    used = burns * s["thrust_n"] / (s["isp_s"] * 9.80665)  # propellant, kg
    full = s["dry_t"] * 1e3 * (1 + s["propellant_ratio"])
    dv = s["isp_s"] * 9.80665e-3 * np.log(full / (full - used))
    assert abs(dv / best["dv_used_km_s"] - 1) < 0.02


def test_catalog_and_orbits():
    c, o = get("/api/catalog"), get("/api/orbits?date=2026-12-24")["orbits"]
    e = get("/api/ephemeris?date=2026-12-24&days=1")
    assert {b["id"] for b in c["bodies"]} == set(o) == set(e["bodies"])
    assert sum(b["major"] for b in c["bodies"]) == 9 and len(o) == 21
    for b, ring in o.items():
        ring, p = np.array(ring), np.array(e["bodies"][b]["pos"][0])
        assert np.allclose(ring[0], ring[-1], atol=1e-5)
        gap = np.linalg.norm(ring - p, axis=1).min() / np.linalg.norm(p)
        assert gap < 0.02, (b, gap)


def test_distant():
    c = get("/api/catalog")
    if "distant" not in c:
        print("    this backend stays within the Solar System")
        return
    eph = get("/api/ephemeris?date=2000-01-01&days=1")["distant"]
    assert [d["id"] for d in c["distant"]] == list(eph)
    for d in c["distant"]:
        assert abs(np.linalg.norm(eph[d["id"]]["pos"]) / d["au"] - 1) < 1e-3, d["id"]
    # known: Alpha Centauri comes to about 3.2 light-years in about 28,000 years, Barnard's Star to 3.8 in 9,800
    for star, year, light_years in (("alpha-centauri", 28000, 3.2), ("barnards-star", 9800, 3.8)):
        r, v = (np.array(eph[star][k]) for k in ("pos", "vel"))
        t = -r @ v / (v @ v)
        assert abs(t / 365.25 / year - 1) < 0.05 and abs(np.linalg.norm(r + v * t) / 63241 / light_years - 1) < 0.03, star
    # the focus is opposite TRAPPIST-1
    a, b = np.array(eph["lens-focus"]["pos"]), np.array(eph["trappist-1"]["pos"])
    assert a @ b / np.linalg.norm(a) / np.linalg.norm(b) < -0.999999

    q = dict(Q, origin="earth", destination="alpha-centauri")
    weak = ship(9000, 200, 100, 20, origin="earth", destination="alpha-centauri")     # weaker than the Sun's pull
    cases = [dict(q, dv_km_s=1e6, accel_g=1), dict(q, dv_km_s=100000, accel_g=0.01), dict(q, dv_km_s=100, accel_g=1), weak,
             dict(q, origin="sun", dv_km_s=1000, accel_g=1), dict(q, origin="trappist-1", destination="mars", dv_km_s=1000, accel_g=1),
             dict(q, origin="barnards-star", destination="sirius", dv_km_s=1e5, accel_g=1), dict(q, destination="lens-focus", dv_km_s=100),
             dict(q, origin="lens-focus", destination="neptune", dv_km_s=1000), dict(q, destination="trappist-1", dv_km_s=1e5, date="2027-03-06")]
    with ThreadPoolExecutor(min(4, os.cpu_count())) as pool:
        found = list(pool.map(solve, cases))
    for q1, ts in zip(cases, found):
        assert ts, q1
        for t in ts:
            if "sun" not in (q1["origin"], q1["destination"]):
                check_trip(q1, t)
            assert not t["inside_sun_limit"]
        if q1["destination"] != "lens-focus":
            assert ts[0]["model"] == "full-thrust"
        print("    %s to %s: %.1f years" % (q1["origin"], q1["destination"], ts[0]["arrive_day"] / 365.25))
    # A ship pushing at 1 g to the middle and back down: t = 2 / a sqrt((1 + a d / 2)^2 - 1), and acosh on board, in years and
    # light-years.  This one has a little less budget than that takes.
    a, d = 9.80665 * 3.15576e7 / 299792458, 4.32
    top = 2 / a * np.sqrt((1 + a * d / 2)**2 - 1), 2 / a * np.arccosh(1 + a * d / 2)
    t = found[0][0]
    assert abs(t["arrive_day"] / 365.25 / top[0] - 1) < 0.01 and abs(t["ship_days"] / 365.25 / top[1] - 1) < 0.03, (t["ship_days"] / 365.25, top)
    # slower than the star itself
    assert solve(dict(q, destination="barnards-star", dv_km_s=100, accel_g=1)) == []


def test_sun():
    c = get("/api/catalog")
    if "sun_orbit_au" not in c:
        print("    this backend doesn't offer the Sun")
        return
    cases = [dict(Q, origin="earth", destination="sun"), dict(Q, origin="sun", destination="earth"),
             dict(Q, origin="pluto", destination="sun", dv_km_s=100000), dict(Q, origin="sun", destination="saturn", dv_km_s=60),
             dict(Q, origin="saturn", destination="sun", date="1979-11-10", dv_km_s=45, accel_g=7)]
    for q in cases:
        ts = solve(q)
        assert ts, q
        for t in ts:
            i, end = (0, "depart") if q["origin"] == "sun" else (-1, "arrive")
            pos, day = np.array(t["path"]["pos"]), t["path"]["day"]
            assert abs(np.linalg.norm(pos[i]) - c["sun_orbit_au"]) < 1e-4 and t["events"][i]["body"] == "sun"
            assert t["events"][i]["type"] == end and not t["inside_sun_limit"]
            # moving with the orbit: circular speed there is 94.2 km/s
            assert abs(t["path"]["speed_km_s"][i] - (887.1 / c["sun_orbit_au"])**0.5) < 0.2
            other = q["destination"] if i == 0 else q["origin"]
            eph = get("/api/ephemeris?date=%s&days=%r" % (q["date"], t["arrive_day"] + 1))
            assert np.linalg.norm(pos[-1 - i] - body_at(eph, other, day[-1 - i])) < 1e-3
            assert t["dv_used_km_s"] <= q["dv_km_s"] * (1 + 1e-6)
    a, b = (solve(q)[0]["arrive_day"] for q in cases[:2])
    assert abs(a - 3.19) < 0.01 and abs(b - 3.19) < 0.01
    # joining the orbit costs more than this however the ship gets there
    assert solve(dict(Q, destination="sun", dv_km_s=25)) == []
    try:
        solve(dict(Q, origin="sun", destination="sun"))
    except urllib.error.HTTPError as e:
        assert e.code == 400
    else:
        raise AssertionError("accepted the Sun twice")


def least(**kw):
    q = dict(Q, **kw)
    del q["dv_km_s"], q["may_wait"]
    return sorted(solve(q), key=lambda t: t["dv_used_km_s"])


def test_moons():
    c = get("/api/catalog")
    if "moons" not in c:
        print("    this backend doesn't offer moons")
        return
    assert len(c["moons"]) == 21 and {m["planet"] for m in c["moons"]} <= {b["id"] for b in c["bodies"]}
    # The Moon at the total eclipse of 2027-08-02, 10:07 UT: in front of the Sun
    day = (10 + 7 / 60) / 24
    sun = -body_at(get("/api/ephemeris?date=2027-08-02&days=1"), "earth", day)
    moon = body_at(get("/api/ephemeris?date=2027-08-02&days=1&center=earth"), "moon", day)
    assert np.degrees(np.arccos(sun @ moon / np.linalg.norm(sun) / np.linalg.norm(moon))) < 1.5
    for m in c["moons"]:
        ring = np.array(get("/api/orbits?date=2027-08-02&center=" + m["planet"])["orbits"][m["id"]]) * 1.495978707e8
        assert 0.94 < np.linalg.norm(ring, axis=1).min() / m["from_planet_km"] <= 1.001, m["id"]

    def check(q):
        ts = solve(dict(Q, date="2027-01-01", accel_g=1, **q))
        assert ts, q
        for t in ts:
            p = t["path"]
            eph = get("/api/ephemeris?date=2027-01-01&days=%r&center=%s" % (t["arrive_day"] + 0.1, t["center"]))
            for e in t["events"]:
                if e["body"] in eph["bodies"]:
                    i = np.argmin(abs(np.array(p["day"]) - e["day"]))
                    at = body_at(eph, e["body"], e["day"])
                    assert np.linalg.norm(p["pos"][i] - at) < 0.01 * np.linalg.norm(at), (q, e)
            assert t["dv_used_km_s"] <= q["dv_km_s"] * (1 + 1e-6)
        return ts

    check(dict(origin="io", destination="callisto", dv_km_s=20))
    check(dict(origin="titan", destination="rhea", dv_km_s=5))
    for origin, destination in (("earth", "moon"), ("moon", "earth")):
        t = check(dict(origin=origin, destination=destination, dv_km_s=5))[0]
        assert t["center"] == "earth" and 1.5 < t["arrive_day"] < 2.6, t["arrive_day"]
        # in or out of an orbit 302 km up
        assert abs(np.linalg.norm(t["path"]["pos"][0 if origin == "earth" else -1]) * 1.495978707e8 - 6680) < 20
    # by hand, with circular orbits: 3.55 km/s from Io to Europa, 3.9 from low orbit to the Moon's motion
    for origin, destination, dv in (("io", "europa", 3.55), ("earth", "moon", 3.9)):
        got = least(origin=origin, destination=destination, accel_g=1, within_days=c["limits"]["any_days"], flybys=False)[0]
        assert abs(got["dv_used_km_s"] - dv) < 0.05, (origin, got["dv_used_km_s"])
    # Elsewhere a trip starts on the moon's orbit, which helps a big burn: Io already has 17.3 km/s of the 24.5 to get away
    near, far = (solve(dict(Q, origin=o, destination="earth", dv_km_s=60))[0] for o in ("io", "jupiter"))
    assert near["arrive_day"] < far["arrive_day"] and near["events"][0]["body"] == "io" and "center" not in near
    # Flybys of other moons get a ship out of Jupiter's gravity, or into it, for less, and the time they take counts
    for origin, destination, i in (("io", "earth", 0), ("earth", "europa", -1)):
        q = dict(Q, origin=origin, destination=destination, date="2027-01-01", dv_km_s=16, accel_g=1)
        best = solve(q)[0]
        e = best["events"][i]
        assert 1 <= len(e["moons"]) <= 8 and set(e["moons"]) <= {"io", "europa", "ganymede", "callisto"}
        assert 5 < e["moon_days"] < 400 and abs(sum(e["dv_km_s"] for e in best["events"]) - best["dv_used_km_s"]) < 1e-6
        day = np.array(best["path"]["day"])
        # the path meets each moon where it is on that day
        assert best["moon_guess"] is False and len(e["moon_dates"]) == len(e["moons"])
        for moon, when in zip(e["moons"], e["moon_dates"]):
            at = np.array(best["path"]["pos"])[np.abs(day - when).argmin()]
            jupiter = body_at(get(f"/api/ephemeris?date=2027-01-01&days=1&from={when}"), "jupiter", 0)
            around = body_at(get(f"/api/ephemeris?date=2027-01-01&days=1&from={when}&center=jupiter"), moon, 0)
            assert np.linalg.norm(at - jupiter - around) * 1.496e8 < 3000
        assert (np.diff(day) >= 0).all() and best["dv_used_km_s"] < 16.02
    free, bound = (least(origin="io", destination="earth", date="2027-01-01", accel_g=1, within_days=36525, flybys=f)[0] for f in (True, False))
    assert free["dv_used_km_s"] < bound["dv_used_km_s"] and free["events"][0]["moons"] and "moons" not in bound["events"][0]
    # Without flybys too, a trip starts or ends where the moon is, and the wait for that counts
    for origin, destination, i, moon, planet in (("moon", "mars", 0, "moon", "earth"), ("venus", "titan", -1, "titan", "saturn")):
        t = solve(dict(Q, origin=origin, destination=destination, date="2027-01-01", dv_km_s=40, accel_g=1))[0]
        e, when, at = t["events"][i], t["path"]["day"][i], t["path"]["pos"][i]
        assert t["moon_guess"] is False and abs(e["day"] - when) < 1e-3 and t["dv_used_km_s"] < 40.05
        home = body_at(get(f"/api/ephemeris?date=2027-01-01&days=1&from={when}"), planet, 0)
        around = body_at(get(f"/api/ephemeris?date=2027-01-01&days=1&from={when}&center={planet}"), moon, 0)
        assert np.linalg.norm(at - home - around) * 1.496e8 < 3000
    # no cheaper than going from Io to Europa at all
    assert free["events"][0]["dv_km_s"] > 1.88
    for bad in (dict(origin="io", destination="io"), dict(origin="io", destination="vulcan")):
        try:
            solve(dict(Q, **bad))
        except urllib.error.HTTPError as e:
            assert e.code == 400
        else:
            raise AssertionError(bad)


def test_least_dv():
    if "within_days" not in get("/api/catalog")["limits"]:
        print("    this backend doesn't look for the least delta-v")
        return
    years = 365.25
    cases = [dict(within_days=20 * years, flybys=False), dict(destination="saturn", within_days=40 * years), dict(origin="neptune", destination="earth", within_days=40 * years),
             dict(destination="jupiter", within_days=years, flybys=False), dict(destination="mars", within_days=40, accel_g=0.05),
             dict(destination="sun", within_days=5 * years, flybys=False)]
    with ThreadPoolExecutor(min(4, os.cpu_count())) as pool:
        found = list(pool.map(lambda c: least(**c), cases))
    for c, ts in zip(cases, found):
        assert ts, c
        for t in ts:
            if c.get("destination") != "sun":
                check_trip(dict(Q, dv_km_s=t["dv_used_km_s"], **c), t)
            assert t["arrive_day"] <= c["within_days"] + 0.01 and (c.get("flybys", True) or not t["via"])
    mars, saturn, home, jupiter, soon, sun = (ts[0]["dv_used_km_s"] for ts in found)
    # half an ellipse between circles takes 5.59, 15.7 and 49.9 km/s
    assert abs(mars - 5.59) < 0.1 and abs(sun - 49.9) < 0.5
    assert saturn < 6 and home < 7 and found[1][0]["via"]
    assert jupiter > 20 and soon > 20
    # from a low orbit to a low orbit: 3.6 + 2.1 km/s to Mars, and 6.3 to leave for Jupiter
    def orbits(**kw):
        return least(within_days=100 * years, flybys=False, low_orbits=True, **kw)[0]
    t = orbits(destination="mars")
    assert abs(t["dv_used_km_s"] - 5.7) < 0.15 and abs(t["events"][0]["dv_km_s"] - 3.6) < 0.2, t["events"]
    assert abs(orbits(destination="jupiter")["events"][0]["dv_km_s"] - 6.3) < 0.3
    assert abs(orbits(origin="mars", destination="earth")["dv_used_km_s"] - t["dv_used_km_s"]) < 0.1
    assert orbits(destination="mars", accel_g=0.01)["dv_used_km_s"] > t["dv_used_km_s"] + 1      # little of a slow burn is low down
    # from geostationary orbit: straight out to Mars, but to Jupiter by dropping down first
    high = orbits(destination="mars", origin_orbit_km=35786)["events"][0]["dv_km_s"]
    dive = orbits(destination="jupiter", origin_orbit_km=35786)["events"][0]["dv_km_s"]
    assert abs(high - 2.1) < 0.15 and abs(dive - 5.3) < 0.2, (high, dive)
    for bad in (dict(origin_orbit_km=100), dict(destination_orbit_km=1e7), dict(origin_orbit_km="low")):
        try:
            orbits(destination="mars", **bad)
        except urllib.error.HTTPError as e:
            assert e.code == 400
        else:
            raise AssertionError("accepted %r" % bad)
    def soonest(**kw):
        return min((t for t in solve(dict(Q, date="2026-12-26", **kw))), key=lambda t: t["arrive_day"], default=None)
    # the least delta-v is about where trips for a budget begin
    assert soonest(origin="earth", destination="mars", dv_km_s=5.4, accel_g=3, low_orbits=True) is None
    near = soonest(origin="earth", destination="mars", dv_km_s=6, accel_g=3, low_orbits=True)
    assert near and near["dv_used_km_s"] <= 6.01, near
    # a strong ship gains from burning low, and a weak one has to spiral out first
    for accel, sign in ((3, 1), (0.01, -1)):
        far, low = (soonest(origin="earth", destination="mars", dv_km_s=30, accel_g=accel, low_orbits=on) for on in (False, True))
        assert sign * (far["arrive_day"] - low["arrive_day"]) > 5, (accel, far["arrive_day"], low["arrive_day"])
        assert low["dv_used_km_s"] <= 30.1, low["dv_used_km_s"]
        days = low["path"]["day"]
        assert days == sorted(days) and len(days) == len(low["path"]["thrust"]) + 1
    # stars, with the Sun at the other end too
    if "distant" in get("/api/catalog"):
        any_days = get("/api/catalog")["limits"]["any_days"]
        for ends in (dict(origin="sun", destination="alpha-centauri"), dict(origin="alpha-centauri", destination="sun"), dict(destination="alpha-centauri")):
            ts = least(within_days=any_days, **ends)
            assert ts and ts[0]["dv_used_km_s"] < 300 and ts[0]["arrive_day"] <= any_days, ends
    # more time never costs more
    dvs = [least(destination="mars", within_days=d, flybys=False)[0]["dv_used_km_s"] for d in (60, 120, 300, 1000, 10000)]
    assert dvs == sorted(dvs, reverse=True), dvs
    assert least(destination="neptune", within_days=30, accel_g=0.01) == []


def test_least_dv_at_once():
    limits = get("/api/catalog")["limits"]
    if "within_days" not in limits:
        return
    def now(date, **kw):
        q = {k: v for k, v in Q.items() if k != "dv_km_s"} | dict(date=date, may_wait=False, flybys=False, within_days=limits["any_days"]) | kw
        ts = solve(q)
        assert len(ts) == 1 and ts[0]["depart_day"] == 0 and not ts[0]["via"], (q, ts)
        assert [e["type"] for e in ts[0]["events"]] == ["depart", "arrive"] and not ts[0]["inside_sun_limit"], q
        return ts[0]["dv_used_km_s"]
    dates = [f"{y}-{m:02}-01" for y in range(2027, 2032) for m in range(1, 13)]
    with ThreadPoolExecutor(min(4, os.cpu_count())) as pool:
        mars = list(pool.map(now, dates))
        jupiter = list(pool.map(lambda d: now(d, destination="jupiter"), dates))
    # never cheaper than with a free choice of date; windows 26 and 13 months apart, with dear dates between them
    lows = lambda dvs: [i for i in range(1, len(dvs) - 1) if dvs[i] < min(dvs[i - 1], dvs[i + 1]) and dvs[i] < 1.5 * min(dvs)]
    assert 5.5 < min(mars) < 6.6 and max(mars) > 15 and 14 < min(jupiter) < 15.5 and max(jupiter) > 20, (mars, jupiter)
    gaps = lambda at: [b - a for a, b in zip(at, at[1:])]
    assert all(24 <= g <= 28 for g in gaps(lows(mars))) and len(lows(mars)) == 2, lows(mars)
    assert all(12 <= g <= 14 for g in gaps(lows(jupiter))) and len(lows(jupiter)) >= 4, lows(jupiter)
    # the Sun, both ways, a star, orbits, a deadline, and an engine too weak for short burns
    assert 45 < now("2027-01-01", destination="sun") < 55 and 45 < now("2027-01-01", origin="sun") < 80
    now("2027-01-01", destination="alpha-centauri")
    now("2028-12-01", low_orbits=True)
    assert now("2028-12-01", within_days=120) > now("2028-12-01") + 1
    assert now("2028-12-01", accel_g=0.01) > 5.5
    # with flybys: cheaper where one lines up, but not by loitering, so most dates stay dear
    cheaper = 0
    def passing(date, **kw):
        q = {k: v for k, v in Q.items() if k != "dv_km_s"} | dict(destination="jupiter", date=date, may_wait=False, within_days=limits["any_days"]) | kw
        return min(solve(q), key=lambda t: t["dv_used_km_s"])
    with ThreadPoolExecutor(min(4, os.cpu_count())) as pool:
        found = list(pool.map(passing, dates[:30]))
    for date, simple, t in zip(dates, jupiter, found):
        assert t["depart_day"] == 0 and t["dv_used_km_s"] <= simple + 1e-6, (date, simple, t["dv_used_km_s"])
        cheaper += t["dv_used_km_s"] < simple - 1
        stops = [e["body"] for e in t["events"]]
        assert all(a != b for a, b in zip(stops, stops[1:])), stops
        assert all(e["dv_km_s"] < 1.03 for e in t["events"][1:-1]), t["events"]
        if t["via"]:
            assert t["arrive_day"] < 2.01 * 365.25 * 0.5 * ((1 + 5.2) / 2) ** 1.5, t["arrive_day"]
    assert 5 < cheaper < 25 and max(t["dv_used_km_s"] for t in found) > 18, [t["dv_used_km_s"] for t in found]
    # larger burns there allow cheaper routes, and never dearer ones
    for limit in (2, 1000):
        with ThreadPoolExecutor(min(4, os.cpu_count())) as pool:
            freer = list(pool.map(lambda d: passing(d, flyby_burn_km_s=limit), dates[:12]))
        assert all(b["dv_used_km_s"] <= a["dv_used_km_s"] + 1e-6 for a, b in zip(found, freer))
        assert sum(b["dv_used_km_s"] < a["dv_used_km_s"] - 2 for a, b in zip(found, freer)) >= 2, [b["dv_used_km_s"] for b in freer]
        assert all(e["dv_km_s"] < 1.03 * limit for t in freer for e in t["events"][1:-1]), limit
    longer = passing(dates[2], flyby_patience=3)["dv_used_km_s"]
    assert longer < found[2]["dv_used_km_s"] - 2, longer


def test_without_stopping():
    if not get("/api/catalog").get("no_stop"):
        return
    def first(**kw):
        return min(solve(dict(Q, date="2026-12-26", origin="earth", **kw)), key=lambda t: t["dv_used_km_s" if "within_days" in kw else "arrive_day"])
    for kw in (dict(destination="mars", dv_km_s=100, accel_g=1), dict(destination="jupiter", dv_km_s=30, accel_g=3), dict(destination="sun", dv_km_s=60, accel_g=1),
               dict(destination="jupiter", dv_km_s=5000, accel_g=0.01), dict(destination="mars", within_days=7300, flybys=False, accel_g=3)):
        stops, passes = first(**kw), first(stop=False, **kw)
        assert "arrive_speed_km_s" not in stops, kw
        end, p = passes["events"][-1], passes["path"]
        assert end["type"] == "arrive" and end["dv_km_s"] == 0 and passes["arrive_speed_km_s"] > 1, (kw, end)
        if "within_days" in kw:
            assert abs(passes["dv_used_km_s"] - 2.79) < 0.05, passes["dv_used_km_s"]        # one burn takes 2.79, by a separate scan of every date
        else:
            assert passes["arrive_day"] < stops["arrive_day"] and passes["dv_used_km_s"] <= kw["dv_km_s"] * 1.001, kw
        if kw["destination"] == "sun":
            assert abs(np.linalg.norm(p["pos"][-1]) - 0.1) < 1e-3 and "impact_speed_km_s" not in passes
            continue
        days = math.ceil(passes["arrive_day"]) + 1
        at = get("/api/ephemeris?date=2026-12-26&days=%d" % days)
        assert np.linalg.norm(np.array(p["pos"][-1]) - body_at(at, kw["destination"], passes["arrive_day"])) < 1e-4, kw
        escape = {"mars": 5.03, "jupiter": 60.2}[kw["destination"]]
        assert abs(passes["impact_speed_km_s"] - math.hypot(passes["arrive_speed_km_s"], escape)) < 1, passes


def test_more_never_later():
    if get("/api/catalog").get("solver") != "rattle":
        return
    # the direct way there is the long way round, so an extra burn near the Sun beats it on any of these budgets
    days = [solve(dict(origin="venus", destination="vesta", date="2026-12-26", dv_km_s=dv, accel_g=18.5, may_wait=False))[0]["arrive_day"]
            for dv in (44, 48, 70, 100)]
    assert days == sorted(days, reverse=True) and days[0] < 210, days


def test_start_day():
    whole = solve(dict(Q, date="2027-01-03", dv_km_s=100))
    assert solve(dict(Q, date="2026-12-24", start_day=10, dv_km_s=100)) == whole
    q = dict(Q, date="2027-01-03", start_day=0.4, may_wait=False, dv_km_s=1000)
    t = solve(q)[0]
    at = get("/api/ephemeris?date=2027-01-03&days=10")
    assert np.linalg.norm(np.array(t["path"]["pos"][0]) - body_at(at, q["origin"], 0.4)) < 1e-6


def test_bad_requests():
    for bad in (dict(Q, origin="vulcan"), dict(Q, destination="earth"), dict(Q, date="2026-02-30"),
                dict(Q, dv_km_s="fast"), dict(Q, accel_g=0), dict(Q, dv_km_s=1.1e6), dict(Q, accel_g=1.1e5), dict(Q, may_wait="no"), [],
                *([dict(Q, stop="no")] if get("/api/catalog").get("no_stop") else []),
                dict(Q, start_day=-1), dict(Q, start_day="1"), dict(Q, date="2130-12-31", start_day=1.5), dict(Q, date="1800-01-01"),
                *([dict(Q, within_days=0), dict(Q, within_days=1e8), dict(Q, within_days=99, flybys=1), dict(Q, within_days=99, flyby_burn_km_s=0), dict(Q, within_days=99, low_orbits="yes")] if "within_days" in get("/api/catalog")["limits"] else []),
                ship(900, 1e5, 100, 0), ship(4e7, 1e5, 100, 1), ship(900, 1e-3, 1e6, 1), ship(3e7, 1e9, 1, 1000)):
        try:
            solve(bad)
        except urllib.error.HTTPError as e:
            assert e.code == 400 and json.load(e)["error"]
        else:
            raise AssertionError("accepted %r" % bad)


def test_hanging_up_stops_the_solve():
    if os.environ.get("BASE_URL"):
        return
    import multiprocessing as mp
    c = http.client.HTTPConnection(BASE.split("//")[1])
    c.request("POST", "/api/trips", json.dumps(dict(Q, destination="neptune", dv_km_s=51)))
    r = c.getresponse()
    r.readline()
    assert mp.active_children()
    r.close(); c.close()
    time.sleep(1)
    assert not mp.active_children()


if __name__ == "__main__":
    if not BASE:
        import server
        s = server.make_server(port=0)
        threading.Thread(target=s.serve_forever, daemon=True).start()
        BASE = "http://127.0.0.1:%d" % s.server_address[1]
    for k, f in list(globals().items()):
        if k.startswith("test_"):
            t = time.time(); f(); print("ok  %-40s %.1fs" % (k, time.time() - t), flush=True)
