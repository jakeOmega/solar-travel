"""Adapter from the Python prototype to the solver interface described in API.md.

Everything the app needs from a solver goes through the functions below:
catalog, orbits, ephemeris and trips.  Lengths are AU and km/s, times are days after the
requested date, axes are the J2000 ecliptic.
"""
import datetime
import pathlib
import sys

import numpy as np

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent / "prototype"))
from ephem import AU, AXIS, BODIES, C, DAY, G0, MAJOR, MU_SUN, date as j2000_seconds, state  # noqa: E402
from lambert import lambert  # noqa: E402
from plan import plan  # noqa: E402
from thrust import burn_up, coast_grid, rk4  # noqa: E402

NAME = "python-prototype"
LIMITS = {"date": ["1950-01-01", "2130-12-31"], "dv_km_s": [1, 1e6], "accel_g": [0.01, 1e5],
          "ship": {"isp_s": [100, 30570322], "thrust_n": [1e-3, 1e12], "dry_t": [1e-3, 1e9],
                   "propellant_ratio": [0.01, 1000], "start_g": [5e-6, 1e5]}}
SUN_MIN_AU = 0.1
DWARFS = ("ceres", "orcus", "haumea", "quaoar", "makemake", "gonggong", "eris", "sedna")

_eps = np.radians(84381.448 / 3600)
ECLIPTIC = np.array([[1, 0, 0], [0, np.cos(_eps), np.sin(_eps)], [0, -np.sin(_eps), np.cos(_eps)]])


class BadRequest(ValueError):
    pass


# ---- request checks ----

def parse_date(text):
    try:
        d = datetime.date.fromisoformat(text)
    except (TypeError, ValueError):
        raise BadRequest("date must be YYYY-MM-DD") from None
    lo, hi = LIMITS["date"]
    if not lo <= d.isoformat() <= hi:
        raise BadRequest(f"date must be between {lo} and {hi}")
    return j2000_seconds(d.year, d.month, d.day)


def _number(q, key, limits=LIMITS):
    v = q.get(key)
    lo, hi = limits[key]
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not lo <= v <= hi:
        raise BadRequest(f"{key} must be a number from {lo:g} to {hi:g}")
    return float(v)


def performance(q):
    """Delta-v budget, acceleration at departure and exhaust speed for a request, SI."""
    if "ship" not in q:
        return q["dv_km_s"] * 1e3, q["accel_g"] * G0, np.inf
    s = q["ship"]
    ve = s["isp_s"] * G0
    return (ve * np.log1p(s["propellant_ratio"]),
            s["thrust_n"] / (s["dry_t"] * 1e3 * (1 + s["propellant_ratio"])), ve)


def _check_ship(s):
    if not isinstance(s, dict):
        raise BadRequest("ship must be an object")
    limits = LIMITS["ship"]
    s = {k: _number(s, k, limits) for k in ("isp_s", "thrust_n", "dry_t", "propellant_ratio")}
    dv, A, _ = performance({"ship": s})
    lo, hi = LIMITS["dv_km_s"]
    if not lo <= dv / 1e3 <= hi:
        raise BadRequest(f"this ship has {dv / 1e3:.3g} km/s of delta-v; it must have {lo:g} to {hi:g}")
    lo, hi = limits["start_g"]
    if not lo <= A / G0 <= hi:
        raise BadRequest(f"this ship starts at {A / G0:.2g} g; it must start at {lo:g} to {hi:g} g")
    return s


def check(q):
    """Validate a trip request and return it in canonical form."""
    if not isinstance(q, dict):
        raise BadRequest("the request must be a JSON object")
    for key in ("origin", "destination"):
        if not isinstance(q.get(key), str) or q[key] not in BODIES:
            raise BadRequest(f"{key} must be one of: " + ", ".join(BODIES))
    if q["origin"] == q["destination"]:
        raise BadRequest("origin and destination must differ")
    start = parse_date(q.get("date"))
    start_day, last = q.get("start_day", 0), LIMITS["date"][1]
    if (isinstance(start_day, bool) or not isinstance(start_day, (int, float))
            or not 0 <= start_day <= (parse_date(last) - start) / DAY + 1):
        raise BadRequest(f"start_day must be a number of days from 0 to the end of {last}")
    may_wait = q.get("may_wait", True)
    if not isinstance(may_wait, bool):
        raise BadRequest("may_wait must be true or false")
    power = {"ship": _check_ship(q["ship"])} if "ship" in q else {
        k: _number(q, k) for k in ("dv_km_s", "accel_g")}
    return dict(origin=q["origin"], destination=q["destination"], date=q["date"],
                start_day=start_day, may_wait=may_wait, **power)


# ---- bodies ----

def _ellipse(body, t):
    """Osculating orbit: semi-major axis, eccentricity, and unit vectors to and past perihelion."""
    r, v = state(body, t)
    h = np.cross(r, v)
    e = np.cross(v, h) / MU_SUN - r / np.linalg.norm(r)
    a = 1 / (2 / np.linalg.norm(r) - v @ v / MU_SUN)
    ecc = np.linalg.norm(e)
    p = e / ecc
    return a, ecc, p, np.cross(h / np.linalg.norm(h), p)


def _sample_days(body, t=0.0):
    """Spacing for cubic Hermite samples: 1/24 of a circular orbit at perihelion distance."""
    a, e, _, _ = _ellipse(body, t)
    step = 2 * np.pi * np.sqrt((a * (1 - e))**3 / MU_SUN) / DAY / 24
    return min(step, 400.0)               # follows the Sun's own 12-year wobble


def _group(body):
    if body == "pluto" or body in DWARFS:
        return "dwarf"
    return "planet" if body in MAJOR else "asteroid"


def catalog():
    return dict(solver=NAME, limits=LIMITS, sun_min_au=SUN_MIN_AU,
                bodies=[dict(id=b, name=b.capitalize(), radius_km=BODIES[b][2] / 1e3,
                             group=_group(b), major=b in MAJOR)
                        for b in sorted(BODIES, key=AXIS.get)])


def orbits(day):
    t = parse_date(day)
    out = {}
    for b in BODIES:
        a, e, p, q = _ellipse(b, t)
        E = np.linspace(0, 2 * np.pi, int(240 / (1 - e)) + 1)    # long ellipses need more points
        r = a * (np.outer(np.cos(E) - e, p) + np.outer(np.sqrt(1 - e * e) * np.sin(E), q))
        out[b] = np.round(r @ ECLIPTIC.T / AU, 6).tolist()
    return dict(orbits=out)


def ephemeris(day, days):
    """Position and velocity samples, spaced for cubic Hermite interpolation."""
    t = parse_date(day)
    if not 0 < days <= 120000:
        raise BadRequest("days must be above 0 and at most 120000")
    out = {}
    for b in BODIES:
        n = int(np.ceil(days / _sample_days(b))) + 1
        x = np.linspace(0, days, n)
        r, v = state(b, t + x * DAY)
        out[b] = dict(step=days / (n - 1),
                      pos=np.round((ECLIPTIC @ r).T / AU, 8).tolist(),
                      vel=np.round((ECLIPTIC @ v).T / AU * DAY, 10).tolist())
    return dict(bodies=out)


# ---- trips ----

def trips(q, emit):
    """Solve a checked request.  emit(trip) is called for each trip, as it is found."""
    t0 = parse_date(q["date"]) + q["start_day"] * DAY
    budget, A, ve = performance(q)

    def report(f):
        emit(_patched(f, q, t0, A, ve) if f["note"] == "impulsive" else _direct(f, q, t0))

    plan(q["origin"], q["destination"], t0, budget, A, wait=q["may_wait"],
         sun_min=SUN_MIN_AU, report=report, ve=ve)


def _event(kind, day, dv, burn_s, body=None, altitude_km=None):
    return dict(type=kind, body=body, day=float(day), dv_km_s=dv / 1e3, burn_days=burn_s / DAY,
                altitude_km=altitude_km)


def _trip(kind, via, model, limit, depart, arrive, ship_days, events, day, r, v, thrust):
    """day (n,), r and v (n, 3) in SI and ICRF; thrust (n-1,) marks powered segments."""
    speed = np.linalg.norm(v, axis=1) / 1e3
    sun = float(np.linalg.norm(r, axis=1).min() / AU)
    return dict(
        kind=kind, via=via, model=model, limited_by=limit,
        depart_day=max(0.0, float(depart)), arrive_day=float(arrive), ship_days=float(ship_days),
        dv_used_km_s=sum(e["dv_km_s"] for e in events), peak_speed_km_s=float(speed.max()),
        sun_min_au=sun, inside_sun_limit=sun < 0.99 * SUN_MIN_AU, events=events,
        path=dict(day=np.round(day, 7).tolist(), pos=np.round(r @ ECLIPTIC.T / AU, 8).tolist(),
                  speed_km_s=np.round(speed, 4).tolist(), thrust=[bool(x) for x in thrust]))


def _direct(f, q, t0):
    s = f["detail"]
    if not s["converged"]:
        return _fast_model(s, q, t0)
    L, V, T = s["scale"]
    r0, v0 = state(q["origin"], t0 + s["delay"])
    P = s["path"]
    nb = (len(P) - 300) // 2                         # solve() flies nb, 300, nb steps
    u = np.vstack([v0 / np.sqrt(1 - v0 @ v0 / C**2), P[:, 3:6] * V])
    r = np.vstack([r0, P[:, 0:3] * L])
    gamma = np.sqrt(1 + (u**2).sum(1) / C**2)
    # the path stores ship time; dt = gamma ds, then pin each phase to its exact length
    dt = 0.5 * (gamma[1:] + gamma[:-1]) * np.diff(np.concatenate([[0.0], P[:, 13] * T]))
    phase = np.repeat([0, 1, 2], [nb, len(P) - 2 * nb, nb])
    for k, length in enumerate((s["burn1"], s["coast"], s["burn2"])):
        dt[phase == k] *= length / dt[phase == k].sum()
    day = (s["delay"] + np.concatenate([[0.0], np.cumsum(dt)])) / DAY
    dv1 = P[nb - 1, 12] * V
    events = [_event("depart", day[0], dv1, s["burn1"], q["origin"]),
              _event("arrive", day[-1], s["dv"] - dv1, s["burn2"], q["destination"])]
    limit = "acceleration" if s["regime"] == "acceleration-limited" else "budget"
    kind = "direct" if f["kind"] == "direct" else "window"
    return _trip(kind, [], "full-thrust", limit, day[0], day[-1], s["ship_time"] / DAY, events,
                 day, r, u / gamma[:, None], phase != 1)


def _fast_model(s, q, t0):
    """The refinement failed: draw the fast model's coasting arc between its two kicks."""
    m = s["seed"]
    sec, r, v = _coast(m["r1"], m["w1"], m["eff"])
    r0, v0 = state(q["origin"], t0)
    r1, v1 = state(q["destination"], t0 + m["tof"])
    day = np.concatenate([[0.0], m["lag1"] + sec, [m["tof"]]]) / DAY
    events = [_event("depart", 0, m["dv1"], m["b1"], q["origin"]),
              _event("arrive", day[-1], m["dv2"], m["b2"], q["destination"])]
    thrust = np.zeros(len(day) - 1, bool)
    thrust[[0, -1]] = True
    limit = "acceleration" if m["coast"] <= 0.0105 * m["tof"] else "budget"
    return _trip("direct", [], "estimate", limit, 0, day[-1], day[-1], events,
                 day, np.vstack([r0, r, r1]), np.vstack([v0, v, v1]), thrust)


def _coast(r, v, seconds, n=160):
    """Fly an unpowered arc; returns times, positions and velocities at n + 1 points."""
    L = np.linalg.norm(r)
    V = np.sqrt(MU_SUN / L)
    T = L / V
    x = np.zeros((15, 1))
    x[0:3, 0], x[3:6, 0] = r / L, v / V
    steps, keep = coast_grid(x[0:6, 0], seconds / T, n, 1.0), [x]
    rk4(x, seconds / T, steps, 0.0, 1.0, np.inf, keep)
    P = np.array(keep)[:, :, 0]
    return np.concatenate([[0.0], np.cumsum(steps)]) * seconds, P[:, 0:3] * L, P[:, 3:6] * V


def _patched(f, q, t0, A, ve):
    """Waiting, flyby and mid-course trips: coasting arcs joined by instant burns."""
    route = [q["origin"], *_via(f["kind"]), q["destination"]]
    burn_at = {float(t): np.asarray(x, float) for _, t, x in f["burns"]}
    nodes = [(t, who, state(who, t) if who != "burn" else (burn_at[float(t)], None), dv, rp)
             for t, who, dv, rp in f["detail"]]
    day, R, Vel, thrust, events = [], [], [], [], []

    def push(t, r, v, powered):
        if day:
            thrust.append(powered)
        day.append((t - t0) / DAY); R.append(r); Vel.append(v)

    last, spent = len(nodes) - 1, 0.0
    push(nodes[0][0], *nodes[0][2], False)
    for i, (t, who, (r, _), dv, rp) in enumerate(nodes):
        kind = "depart" if i == 0 else "arrive" if i == last else "burn" if who == "burn" else "flyby"
        alt = float(rp - BODIES[who][2]) / 1e3 if kind == "flyby" else None
        burn_s = float(burn_up(dv / C, A * np.exp(spent / ve), ve)[0])
        spent += dv
        events.append(_event(kind, max(0.0, (t - t0) / DAY), dv, burn_s,
                             None if who == "burn" else who, alt))
        if i < last:
            t2, _, (r2, _), _, _ = nodes[i + 1]
            w = lambert(r, r2, t2 - t, MU_SUN)[0]
            sec, rr, vv = _coast(r, w, t2 - t)
            # the jump in speed at the node is a burn, except at a flyby, where it is gravity
            for j in range(len(sec)):
                push(t + sec[j], rr[j], vv[j], j == 0 and kind != "flyby")
    push(nodes[-1][0], *nodes[-1][2], True)
    assert len(route) == sum(n[1] != "burn" for n in nodes)
    kind = "midcourse" if f["burns"] else "flyby" if len(route) > 2 else "window"
    return _trip(kind, route[1:-1], "impulsive", "budget", day[0], day[-1], day[-1] - day[0],
                 events, np.array(day), np.array(R), np.array(Vel), thrust)


def _via(kind):
    return kind[len("flyby of "):].split(", ") if kind.startswith("flyby of ") else []
