"""One entry point for every budget: python plan.py earth neptune 2026-12-24 --dv 50 --g 3"""
import argparse
import numpy as np
from ephem import AU, AXIS, BODIES, C, DAY, G0, calendar, date, state
from assist import best_on_route, midcourse, norm, route_cost
from thrust import LONGEST, burn_up, seed, solve

YEAR = 365.25 * DAY
# flyby bodies worth trying, by destination: everything between Venus and the target
INNER = ("venus", "earth", "mars")
OUTER = ("jupiter", "saturn", "uranus", "neptune")


def routes(org, dst):
    top = max(AXIS[org], AXIS[dst])
    mids = [b for b in INNER + OUTER if b not in (org, dst) and AXIS[b] <= top]
    out = [[org, dst]] + [[org, b, dst] for b in mids]
    if AXIS[dst] > 5 and org in INNER:
        out += [[org, "venus", "earth", dst]] if org != "venus" else []
        out += [[org, "jupiter", b, dst] for b in ("saturn", "uranus")
                if AXIS[b] < AXIS[dst]]
    return out


def synodic(a, b):
    """Time between repeats of the two bodies' relative position, s."""
    rate = abs(AXIS[a]**-1.5 - AXIS[b]**-1.5)
    return YEAR / max(rate, 1e-3)


def plan(org, dst, t0, budget, accel, wait=True, sun_min=0.1,
         report=None, ve=np.inf):
    """Earliest arrival found.  Returns a list of candidates, best first.

    The direct trip leaving now is solved with full thrust and relativity.  Its arrival
    caps the search: waiting, a burn on the way or a flyby is only worth trying if it can
    arrive sooner, so for fast trips the cap leaves nothing to search.
    report: called with each candidate as soon as it is found.
    ve: exhaust speed.  `accel` is then the acceleration at departure, and it rises as the
    ship gets lighter.
    """
    found = []
    burning = burn_up(budget / C, accel, ve)[0]     # time to spend the whole budget
    # about how long good departure dates take to come round again
    again = min(synodic(org, dst), 15 * YEAR)
    # an economical trip to the edge of the system takes far longer than 15 years
    size = 0.5 * (norm(state(org, t0)[0]) + norm(state(dst, t0)[0])) / AU
    horizon = min(max(15 * YEAR, 1.3 * 0.5 * size**1.5 * YEAR), LONGEST)

    def add(f):
        # Instant burns flatter a trip by up to its burn time, so a smaller lead over a
        # fully solved trip means nothing.  Nor does one under 0.1%, or the same trip again:
        # direct, leaving at practically the same time and arriving within 5%.  A much sooner
        # arrival is another path, which the seed's grid of trip times was too coarse to see.
        if f["note"] == "impulsive" and any(
                x["detail"]["converged"] and (
                    f["arrive"] > x["arrive"] - max(burning, 1e-3 * (x["arrive"] - t0))
                    or f["kind"] == "wait, then direct" and abs(f["depart"] - x["depart"]) < max(burning, DAY)
                    and f["arrive"] > x["arrive"] - 0.05 * (x["arrive"] - t0))
                for x in found if x["note"] != "impulsive"):
            return
        found.append(f)
        if report:
            report(f)

    def direct(s):
        # an unconverged refinement falls back to the fast model
        tof, tag = (s["tof"], s["regime"]) if s["converged"] else (s["seed_tof"], "estimate")
        if min(s["sun"], s["seed"]["sun"] / AU) < 0.99 * sun_min:
            tag += ", passes inside %.2f AU of the Sun" % sun_min
        leave = t0 + s["delay"]
        add(dict(kind="direct" if s["delay"] < 0.5 * DAY else "wait, then direct",
                 arrive=leave + tof, depart=leave, detail=s, note=tag))
        return tof

    s = None
    if wait:
        # The date search further down treats burns as instant.  When they take a real share
        # of the trip, look for the best date with full thrust.
        now = seed(org, dst, t0, accel, budget, sun_min, ve=ve)
        if now is None and burning > 30 * DAY or now and now["tof"] > 30 * DAY and burning > 0.03 * now["tof"]:
            s = solve(org, dst, t0, accel, budget, sun_min, ve=ve, wait=min(max(2.2 * YEAR, 1.1 * again), 5 * YEAR))
    if s is None or not s["converged"]:
        s = solve(org, dst, t0, accel, budget, sun_min, ve=ve)
    if s:
        horizon = min(horizon, 1.02 * (s["delay"] + direct(s)))
        extra_burn = not s["converged"] or s["max_coast_W"] > 1.001
    else:
        extra_burn = True
    # The searches below treat burns as instant, which would break the acceleration limit
    # when spending the budget takes a real share of the trip.
    if horizon < 30 * DAY or burning > 0.1 * horizon:
        return found
    if extra_burn:
        r = midcourse(org, dst, t0, budget, horizon, wait=wait, sun_min=sun_min)
        if r:
            add(_impulsive([org, dst], r, "burn on the way", sun_min))
            horizon = min(horizon, 1.02 * (r[0][-1] - t0))
    if wait:
        window = 2.2 * YEAR
        if max(AXIS[org], AXIS[dst]) < 5:
            # good dates recur each synodic period: 2 years or less between inner planets,
            # but up to decades between two asteroids
            window = max(window, 1.1 * again)
            hohmann = 0.5 * ((AXIS[org] + AXIS[dst]) / 2)**1.5 * YEAR
            # keeps the date grid fine when that is enough to cover every window
            horizon = min(horizon, max(5 * YEAR, 1.3 * again + 1.5 * hohmann))
        for route in routes(org, dst):
            if len(route) > 2:
                horizon = min(horizon, 15 * YEAR)     # flybys need a fine grid of dates
            step = max(6.0, horizon / DAY / 250)
            r = best_on_route(route, t0, budget, min(window, 0.8 * horizon), horizon,
                              steps=(min(10.0, step), step), sun_min=sun_min)
            if r:
                kind = "flyby of " + ", ".join(route[1:-1]) if len(route) > 2 else "wait, then direct"
                add(_impulsive(route, r, kind, sun_min))
                horizon = min(horizon, 1.02 * (r[0][-1] - t0))
    found.sort(key=lambda f: f["arrive"])
    return found


def _impulsive(route, r, kind, sun_min):
    _, parts = route_cost(route, r[0], r[1], sun_min=sun_min, detail=True)
    return dict(kind=kind, arrive=r[0][-1], depart=r[0][0], detail=parts, note="impulsive",
                burns=r[1])


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("origin", choices=BODIES)
    p.add_argument("destination", choices=BODIES)
    p.add_argument("date", help="YYYY-MM-DD")
    p.add_argument("--dv", type=float, required=True, help="budget, km/s")
    p.add_argument("--g", type=float, default=3.0, help="acceleration limit, g")
    p.add_argument("--isp", type=float, help="specific impulse, s; --g is then the starting acceleration")
    p.add_argument("--no-wait", action="store_true", help="leave on the date itself")
    a = p.parse_args()
    t0 = date(*map(int, a.date.split("-")))
    res = plan(a.origin, a.destination, t0, a.dv * 1e3, a.g * G0, wait=not a.no_wait,
               ve=a.isp * G0 if a.isp else np.inf)
    if not res:
        print("no trip found at this budget")
    for f in res:
        print("%-28s leave %s  arrive %s  %10.3f days after the date  (%s)" % (
            f["kind"], calendar(f["depart"]), calendar(f["arrive"]), (f["arrive"] - t0) / DAY, f["note"]))
