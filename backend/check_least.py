"""Checks trips of the least delta-v against the earliest-arrival search, which finds its trips in another way:
python3 backend/check_least.py [http://localhost:8000] [TRIPS] [pass]

With "pass", the ships don't stop at their destination.

A budget a little under the least one must not arrive in time.  If it does, the least one wasn't the least.
"""
import json
import random
import sys
import urllib.request
from concurrent.futures import ThreadPoolExecutor

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:8000"
COUNT = int(sys.argv[2]) if len(sys.argv) > 2 else 60
LESS = 0.97
STOP = "pass" not in sys.argv


def trips(**ask):
    with urllib.request.urlopen(f"{BASE}/api/trips", json.dumps(ask).encode()) as r:
        return [m["trip"] for m in map(json.loads, r) if "trip" in m]


def one(seed):
    pick = random.Random(seed)
    a, b = pick.sample(BODIES, 2)
    trip = {"origin": a, "destination": b, "date": f"{pick.randint(1960, 2100)}-{pick.randint(1, 12):02}-15",
            "accel_g": pick.choice([0.05, 1, 3]), "stop": STOP}
    days = 365.25 * 10 ** pick.uniform(-0.5, 1.4)
    flybys = pick.random() < 0.3
    found = trips(**trip, within_days=days, flybys=flybys)
    name = f"{a} to {b}, {trip['date']}, {days / 365.25:.2f} years, {trip['accel_g']} g{', flybys' if flybys else ''}"
    if not found:
        return "none", name
    best = min(found, key=lambda t: t["dv_used_km_s"])
    dv = best["dv_used_km_s"]
    if best["arrive_day"] > days + 0.01 or best["inside_sun_limit"]:
        return "wrong", f"{name}: arrives on day {best['arrive_day']:.1f}, {best['sun_min_au']:.2f} AU"
    if dv * LESS < 1:
        return "ok", name
    sooner = [t for t in trips(**trip, dv_km_s=dv * LESS) if t["arrive_day"] <= days and t["model"] != "estimate"
              and not t["inside_sun_limit"] and (flybys or not t["via"])]
    if sooner:
        t = min(sooner, key=lambda t: t["arrive_day"])
        return "beaten", f"{name}: {dv:.2f} km/s, but {dv * LESS:.2f} arrives on day {t['arrive_day']:.0f} ({t['kind']}, {t['via']})"
    return "ok", name


BODIES = [b["id"] for b in json.load(urllib.request.urlopen(f"{BASE}/api/catalog"))["bodies"]]
with ThreadPoolExecutor(4) as pool:
    results = list(pool.map(one, range(COUNT)))
for kind, text in results:
    if kind != "ok":
        print(f"{kind:7}{text}")
print(", ".join(f"{sum(k == kind for k, _ in results)} {kind}" for kind in ("ok", "beaten", "wrong", "none")))
