"""Compare two running backends on random trips, sending both the same requests.

    python backend/compare.py http://localhost:8100 http://localhost:8000 [--count 60] [--seed 1]

The first is the reference, normally the Python one: app/server.py --port 8100.
Prints every trip that differs, and how close the rest are.
"""
import argparse
import collections
import json
import math
import random
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor


def post(base, q):
    start = time.time()
    req = urllib.request.Request(base + "/api/trips", json.dumps(q).encode())
    with urllib.request.urlopen(req) as r:
        lines = [json.loads(x) for x in r]
    return [x["trip"] for x in lines if "trip" in x], lines[-1], time.time() - start


def random_ship(rng):
    """A ship within every limit, over the range of real and proposed engines."""
    while True:
        isp, ratio, start = 10 ** rng.uniform(2.4, 6.5), 10 ** rng.uniform(-1.5, 1.7), 10 ** rng.uniform(-5, 1.5)
        if 1 <= isp * 9.80665e-3 * math.log1p(ratio) <= 1e6:
            thrust = start * 9.80665 * 1e5 * (1 + ratio)
            return dict(isp_s=float("%.4g" % isp), thrust_n=float("%.4g" % thrust), dry_t=100,
                        propellant_ratio=float("%.3g" % ratio))


def random_case(rng, bodies, kind):
    a, b = rng.sample([b["id"] for b in bodies if b["major"] or rng.random() < 0.5], 2)
    day = "%d-%02d-%02d" % (rng.randint(1950, 2130), rng.randint(1, 12), rng.randint(1, 28))
    if kind == "ship":
        return dict(origin=a, destination=b, date=day, ship=random_ship(rng), may_wait=rng.random() < 0.7)
    dv = 10 ** {"low": rng.uniform(0.6, 1.7), "middle": rng.uniform(1.7, 3), "high": rng.uniform(3, 6)}[kind]
    accel = 10 ** (rng.uniform(-2, 5) if rng.random() < 0.5 else rng.uniform(-0.5, 1.5))
    return dict(origin=a, destination=b, date=day, dv_km_s=round(dv, 3), accel_g=round(accel, 3), may_wait=rng.random() < 0.7)


def main():
    p = argparse.ArgumentParser()
    p.add_argument("reference")
    p.add_argument("other")
    p.add_argument("--count", type=int, default=60)
    p.add_argument("--seed", type=int, default=1)
    p.add_argument("--kinds", default="low,middle,high,ship", help="budgets to draw: low, middle, high; or ship")
    p.add_argument("--jobs", type=int, default=4)
    a = p.parse_args()
    with urllib.request.urlopen(a.reference + "/api/catalog") as r:
        bodies = json.load(r)["bodies"]
    rng, kinds = random.Random(a.seed), a.kinds.split(",")
    cases = [random_case(rng, bodies, kinds[i % len(kinds)]) for i in range(a.count)]
    with ThreadPoolExecutor(a.jobs) as pool:
        want = list(pool.map(lambda q: post(a.reference, q), cases))
        got = list(pool.map(lambda q: post(a.other, q), cases))

    tally, gaps = collections.Counter(), []
    for q, (ref, end1, _), (new, end2, _) in zip(cases, want, got):
        power = "%(dv_km_s)g km/s, %(accel_g)g g" % q if "ship" not in q else str(q["ship"])
        name = "%(origin)s to %(destination)s, %(date)s" % q + ", %s, wait %s" % (power, q["may_wait"])
        if "done" not in end1 or "done" not in end2:
            print("UNFINISHED", name, end1, end2)
        if not ref or not new:
            tally["neither finds a trip" if ref == new else "ONLY ONE FINDS A TRIP"] += 1
            if ref != new:
                print("ONLY ONE", name, [t["kind"] for t in ref], [t["kind"] for t in new])
            continue
        x, y = (min(ts, key=lambda t: t["arrive_day"]) for ts in (ref, new))
        gap = y["arrive_day"] / x["arrive_day"] - 1
        gaps.append(gap)
        shown = [(t["kind"], t["via"], t["model"], t["limited_by"]) for t in ref]
        same = shown == [(t["kind"], t["via"], t["model"], t["limited_by"]) for t in new]
        close = abs(gap) < 1e-4
        tally["same trips" if same and close else "same arrival, other trips differ" if close else "ARRIVAL DIFFERS"] += 1
        if not (same and close):
            brief = [["%s%s %s %.4f d, %.3f km/s" % (t["kind"], t["via"] or "", t["model"], t["arrive_day"], t["dv_used_km_s"])
                      for t in ts] for ts in (ref, new)]
            print("%+.3f%%" % (100 * gap), name, *brief, sep="\n    ")
    print(dict(tally))
    if gaps:
        print("arrival, other against reference: sooner by up to %.4f%%, later by up to %.4f%%"
              % (-100 * min(0, *gaps), 100 * max(0, *gaps)))
    for label, runs in (("reference", want), ("other", got)):
        seconds = sorted(r[2] for r in runs)
        print("%-9s median %.3f s, longest %.2f s, total %.1f s" % (label, seconds[len(seconds) // 2], seconds[-1], sum(seconds)))


if __name__ == "__main__":
    main()
