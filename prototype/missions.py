"""Rebuild the paths of real missions from their dates, for app/static/missions.html.

    python prototype/missions.py        # rewrites app/static/mission-paths.js, about 20 s

Only the dates at each body are given.  A coasting arc between two dates is unique, so they fix the
whole path: launch speed, flyby distances and arrival speed all follow, and can be checked against
published ones.  A big burn between two bodies adds its date.  Its place is the one that makes the
burn smallest while the flybys on either side need no push.

Each path is costed by the solver's own rules, so the same budget always allows the real trip.
"""
import json
import pathlib
import sys

import numpy as np

HERE = pathlib.Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parent / "app")]
from assist import nelder_mead, norm, route_cost  # noqa: E402
from ephem import AU, BODIES, DAY, G0, MU_SUN, calendar, date, state  # noqa: E402
from lambert import lambert  # noqa: E402
from solver_python import ECLIPTIC, _patched  # noqa: E402

OUT = HERE.parent / "app/static/mission-paths.js"
VOYAGER = "https://nssdc.gsfc.nasa.gov/planetary/voyager-periapse.html"
NEW_HORIZONS = "https://www2.boulder.swri.edu/pkb/ssr/ssr-mission-design.pdf"
MARINER = "https://science.nasa.gov/mission/mariner-10/"
CASSINI = "https://science.nasa.gov/mission/cassini/quick-facts"
JUNO = "https://spaceflight101.com/juno/?p=225"

# stops: body (or "burn") and UTC time.  ending: what the craft did at the last one.
# checks: what to compare, the stop it is about, the published value.
# (Cassini's source gives the first Venus flyby as 176 miles and 234 km; 176 miles is 284 km.)
MISSIONS = [
    dict(id="voyager-2", name="Voyager 2", ending="flyby", source=VOYAGER,
         stops=[("earth", 1977, 8, 20, 14.5), ("jupiter", 1979, 7, 9, 22.5), ("saturn", 1981, 8, 26, 3.42),
                ("uranus", 1986, 1, 24, 18.0), ("neptune", 1989, 8, 25, 3.94)],
         checks=[("radii", 1, 10.11), ("radii", 2, 2.67), ("radii", 3, 4.19)]),
    dict(id="voyager-1", name="Voyager 1", ending="flyby", source=VOYAGER,
         stops=[("earth", 1977, 9, 5, 12.93), ("jupiter", 1979, 3, 5, 12.09), ("saturn", 1980, 11, 12, 23.78)],
         checks=[("radii", 1, 4.89)]),
    dict(id="new-horizons", name="New Horizons", ending="flyby", source=NEW_HORIZONS,
         stops=[("earth", 2006, 1, 19, 19.0), ("jupiter", 2007, 2, 28, 5.7), ("pluto", 2015, 7, 14, 11.98)],
         checks=[("leave", 0, 157.75**0.5), ("radii", 1, 32.25), ("arrive", 2, 13.78)]),
    dict(id="pioneer-10", name="Pioneer 10", ending="flyby", source="https://science.nasa.gov/mission/pioneer-10",
         stops=[("earth", 1972, 3, 3, 1.82), ("jupiter", 1973, 12, 4, 2.43)], checks=[]),
    dict(id="mariner-10", name="Mariner 10", ending="flyby", source=MARINER,
         stops=[("earth", 1973, 11, 3, 5.75), ("venus", 1974, 2, 5, 17.02), ("mercury", 1974, 3, 29, 20.78)],
         checks=[("altitude", 1, 5768)]),
    dict(id="cassini", name="Cassini", ending="orbit", source=CASSINI,
         stops=[("earth", 1997, 10, 15, 8.72), ("venus", 1998, 4, 26, 13.75), ("burn", 1998, 12, 3, 6.0),
                ("venus", 1999, 6, 24, 20.5), ("earth", 1999, 8, 18, 3.47), ("jupiter", 2000, 12, 30, 10.2),
                ("saturn", 2004, 7, 1, 2.8)],
         checks=[("altitude", 1, 284), ("altitude", 3, 600), ("altitude", 4, 1171), ("altitude", 5, 1e7)]),
    # two burns, 30 August and 14 September 2012, taken as one between them; the launch speed is given
    dict(id="juno", name="Juno", ending="orbit", source=JUNO, leave=31.1**0.5,
         stops=[("earth", 2011, 8, 5, 16.42), ("burn", 2012, 9, 7, 0.0), ("earth", 2013, 10, 9, 19.35),
                ("jupiter", 2016, 7, 5, 2.5)],
         checks=[("burn", 1, 0.730), ("altitude", 2, 559)]),
    dict(id="perseverance", name="Perseverance", ending="landing",
         source="https://www.jpl.nasa.gov/news/press_kits/mars_2020/landing/quick_facts",
         stops=[("earth", 2020, 7, 30, 11.83), ("mars", 2021, 2, 18, 20.92)], checks=[]),
]


def place_burn(stops, i, leave):
    """Where the burn at stop i makes it smallest, with nothing asked of the flybys around it."""
    (b0, t0), (_, t1), (b2, t2) = stops[i - 1:i + 2]
    (r0, v0), (r2, v2) = state(b0, t0), state(b2, t2)

    def excess(a, b, end):                         # speed relative to a body on a leg next to these
        w = lambert(state(*a)[0], state(*b)[0], b[1] - a[1], MU_SUN)
        return norm(w[end] - state(*(a, b)[end])[1])

    before = leave if i == 1 else excess(stops[i - 2], stops[i - 1], 1)
    after = excess(stops[i + 1], stops[i + 2], 0)

    def cost(x):
        x = np.asarray(x, float).reshape(3, -1) * AU
        wide = lambda a: np.broadcast_to(a[:, None], x.shape)
        one = np.ones(x.shape[1])
        a, b, ok = lambert(wide(r0), x, one * (t1 - t0), MU_SUN)
        c, d, ok2 = lambert(x, wide(r2), one * (t2 - t1), MU_SUN)
        off = abs(norm(a - wide(v0)) - before) + abs(norm(d - wide(v2)) - after)
        return np.where(ok & ok2, norm(c - b) + 3 * off, 1e9)

    r, angle, z = np.meshgrid(np.arange(1, 2.6, 0.02), np.radians(np.arange(0, 360, 2)), np.arange(-0.06, 0.07, 0.02))
    grid = ECLIPTIC.T @ np.stack([r * np.cos(angle), r * np.sin(angle), z]).reshape(3, -1)
    best = min((nelder_mead(lambda x: cost(x)[0], grid[:, k], [0.02] * 3) for k in np.argsort(cost(grid))[:300:60]),
               key=lambda found: found[1])
    for step in (0.01, 1e-3, 1e-4):
        best = nelder_mead(lambda x: cost(x)[0], best[0], [step] * 3)
    return best[0] * AU


def rebuild(m):
    stops = [(b, date(y, mo, d, h)) for b, y, mo, d, h in m["stops"]]
    burns = [(0, t, place_burn(stops, i, m.get("leave", 0) * 1e3)) for i, (b, t) in enumerate(stops) if b == "burn"]
    route = [b for b, _ in stops if b != "burn"]
    total, parts = route_cost(route, [t for b, t in stops if b != "burn"], burns, detail=True)
    assert total < 1e9, m["id"]
    t0 = date(*m["stops"][0][1:4])
    q = dict(origin=route[0], destination=route[-1])
    kind = "flyby of " + ", ".join(route[1:-1]) if len(route) > 2 else "direct"
    trip = _patched(dict(kind=kind, detail=parts, burns=burns), q, t0, 3 * G0, np.inf)

    cost = dict(leave=parts[0][2], burns=sum(p[2] for p in parts if p[1] == "burn"),
                flybys=sum(p[2] for p in parts[1:-1] if p[1] != "burn"), arrive=parts[-1][2])
    checks = []
    for what, i, published in m["checks"]:
        _, body, dv, rp = parts[i]
        value = {"radii": lambda: rp / BODIES[body][2], "altitude": lambda: (rp - BODIES[body][2]) / 1e3}.get(what, lambda: dv / 1e3)()
        checks.append(dict(what=what, body=None if body == "burn" else body, rebuilt=float("%.4g" % value), published=float("%.4g" % published)))
    return dict(id=m["id"], name=m["name"], ending=m["ending"], source=m["source"], date=calendar(t0),
                origin=route[0], destination=route[-1], cost_km_s={k: round(float(v) / 1e3, 4) for k, v in cost.items()},
                checks=checks, trip=thin(trip, m["ending"] == "flyby"))


def thin(trip, flew_on):
    """Shorter numbers: a path only has to be drawn.  A craft that flew on keeps its speed at the end."""
    p = trip["path"]
    if flew_on:
        p = trip["path"] = {k: p[k][:-1] for k in ("day", "pos", "speed_km_s")}
    p.update(day=np.round(p["day"], 3).tolist(), pos=np.round(p["pos"], 5).tolist(), speed_km_s=np.round(p["speed_km_s"], 2).tolist())
    p.pop("thrust", None)
    return dict(depart_day=trip["depart_day"], arrive_day=trip["arrive_day"], peak_speed_km_s=trip["peak_speed_km_s"],
                events=[{k: e[k] for k in ("type", "body", "day", "dv_km_s", "altitude_km")} for e in trip["events"]], path=p)


if __name__ == "__main__":
    done = []
    for mission in MISSIONS:
        r = rebuild(mission)
        done.append(r)
        print(r["id"], r["cost_km_s"], [(c["what"], c["body"], c["rebuilt"], c["published"]) for c in r["checks"]])
    lines = ",\n".join(json.dumps(r, separators=(",", ":")) for r in done)
    OUT.write_text("// Written by prototype/missions.py from the dates of real missions. Don't edit.\nexport const MISSIONS = [\n" + lines + "\n];\n")
