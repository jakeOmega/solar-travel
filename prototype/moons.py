"""Fits the orbits in backend/src/moons.rs and prints them.

    python moons.py STELLARIUM/src/core/planetsephems [moon ...]

The folder holds Stellarium's C copies of the published theories: ELP 82B (the Moon), MarsSat, L1.2 (Jupiter), TASS 1.7
(Saturn) and GUST86 (Uranus).  Triton and Charon come from the IAU's formulas for how they turn, as both keep one face to
their planet.  Needs gcc, numpy and scipy, and takes some minutes.

Each orbit is an ellipse, tilted against a fixed pole, whose node and nearest point turn steadily.  Its mean longitude also
swings by a few sines, for the strongest pulls of the Sun and of other moons.  Axes are those of the planet tables: the
ecliptic and equinox of J2000.  Times are days from J2000, and the fit covers 1950 to 2135.
"""
import ctypes
import json
import math
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np
from scipy.optimize import least_squares

AU = 1.495978707e8  # km
TAU = 2 * math.pi
J2000 = 2451545.0
SPAN = (-18300, 49500)  # days
SOURCES = "calc_interpolated_elements elliptic_to_rectangular elp82b gust86 l12 marssat tass17".split()

THEORIES = {"moon": ("elp", 0), "phobos": ("GetMarsSatCoor", 0), "deimos": ("GetMarsSatCoor", 1)}
for call, moons in (("GetL12Coor", "io europa ganymede callisto"), ("GetTass17Coor", "mimas enceladus tethys dione rhea titan iapetus"),
                    ("GetGust86Coor", "miranda ariel umbriel titania oberon")):
    THEORIES |= {name: (call, i) for i, name in enumerate(moons.split())}

# title, planet, GM in km^3/s^2, radius in km, lowest orbit in km up (above any air and most mountains), whether it is
# heavy enough for flybys to be worth a search.  GM and radius are JPL's, as Wikipedia quotes them.
FACTS = {
    "moon": ("Moon", "EARTH", 4902.800, 1737.4, 100, False),
    "phobos": ("Phobos", "MARS", 7.09e-4, 11.1, 2, False), "deimos": ("Deimos", "MARS", 9.6e-5, 6.2, 1, False),
    "io": ("Io", "JUPITER", 5959.92, 1821.6, 300, True), "europa": ("Europa", "JUPITER", 3202.74, 1560.8, 100, True),
    "ganymede": ("Ganymede", "JUPITER", 9887.83, 2631.2, 100, True), "callisto": ("Callisto", "JUPITER", 7179.28, 2410.3, 100, True),
    "mimas": ("Mimas", "SATURN", 2.503, 198.2, 30, False), "enceladus": ("Enceladus", "SATURN", 7.210, 252.1, 30, False),
    "tethys": ("Tethys", "SATURN", 41.21, 531.1, 50, True), "dione": ("Dione", "SATURN", 73.12, 561.4, 50, True),
    "rhea": ("Rhea", "SATURN", 153.94, 763.8, 50, True), "titan": ("Titan", "SATURN", 8978.14, 2574.7, 1000, True),
    "iapetus": ("Iapetus", "SATURN", 120.52, 734.5, 50, True),
    "miranda": ("Miranda", "URANUS", 4.3, 235.8, 30, False), "ariel": ("Ariel", "URANUS", 83.46, 578.9, 50, True),
    "umbriel": ("Umbriel", "URANUS", 85.09, 584.7, 50, True), "titania": ("Titania", "URANUS", 226.9, 788.4, 50, True),
    "oberon": ("Oberon", "URANUS", 205.3, 761.4, 50, True),
    "triton": ("Triton", "NEPTUNE", 1428.5, 1353.4, 100, False), "charon": ("Charon", "PLUTO", 105.9, 606.0, 50, False),
}


# ---- where the moons are ----

def build(folder):
    out = Path(tempfile.mkdtemp()) / "theories.so"
    subprocess.run(["gcc", "-O2", "-shared", "-fPIC", "-o", out, *(Path(folder) / f"{s}.c" for s in SOURCES), "-lm"], check=True)
    return ctypes.CDLL(str(out))


def theory(lib, name, day):
    """Position in AU and velocity in AU a day."""
    call, i = THEORIES[name]
    p, v = (ctypes.c_double * 3)(), (ctypes.c_double * 3)()
    if call == "elp":
        out = []
        for shift in (-0.01, 0, 0.01):
            lib.GetElp82bCoor(ctypes.c_double(J2000 + day + shift), p)
            out.append(np.array(p[:]))
        return out[1], (out[2] - out[0]) / 0.02
    getattr(lib, call)(ctypes.c_double(J2000 + day), i, p, v)
    return np.array(p[:]), np.array(v[:])


TILT = math.radians(84381.448 / 3600)
ECLIPTIC = np.array([[1, 0, 0], [0, math.cos(TILT), math.sin(TILT)], [0, -math.sin(TILT), math.cos(TILT)]])


def facing(ra, dec, turn):
    """The direction of the prime meridian of a body with this pole and turn, degrees."""
    at = lambda a, d: np.array([math.cos(d) * math.cos(a), math.cos(d) * math.sin(a), math.sin(d)])
    pole, node = at(math.radians(ra), math.radians(dec)), at(math.radians(ra + 90), 0)
    return ECLIPTIC @ (node * math.cos(math.radians(turn)) + np.cross(pole, node) * math.sin(math.radians(turn)))


def triton(t):
    n = math.radians(177.85 + 52.316 * t / 36525)
    sines = lambda *c: sum(k * math.sin((i + 1) * n) for i, k in enumerate(c))
    cosines = lambda *c: sum(k * math.cos((i + 1) * n) for i, k in enumerate(c))
    return -354759 / AU * facing(299.36 - sines(32.35, 6.28, 2.08, 0.74, 0.28, 0.11, 0.07, 0.02, 0.01),
                                 41.17 + cosines(22.55, 2.10, 0.55, 0.16, 0.05, 0.02, 0.01),
                                 296.53 - 61.2572637 * t + sines(22.25, 6.73, 2.05, 0.74, 0.28, 0.11, 0.05, 0.02, 0.01))


def charon(t):
    return 19596 / AU * facing(132.993, -6.163, 302.695 + 56.3625225 * t)


def sample(lib, name, days):
    if name in THEORIES:
        out = [theory(lib, name, t) for t in days]
        return np.array([p for p, _ in out]), np.array([v for _, v in out])
    f = {"triton": triton, "charon": charon}[name]
    return np.array([f(t) for t in days]), np.array([(f(t + 0.01) - f(t - 0.01)) / 0.02 for t in days])


# ---- the model, as in Moon::state ----

def frame(pole):
    """Axes with the third along the pole and the first in the ecliptic."""
    u = np.cross([0, 0, 1.0], pole)
    u /= np.linalg.norm(u)
    return np.array([u, np.cross(pole, u), pole])


def model(o, t):
    longitude = o["L"] + o["n"] * t
    for size, phase, rate in o["swings"]:
        longitude = longitude + size * np.sin(phase + rate * t)
    near, node, e = o["w"] + o["dw"] * t, o["O"] + o["dO"] * t, o["e"]
    mean = longitude - near
    ecc = mean + e * np.sin(mean)
    for _ in range(8):
        ecc = ecc - (ecc - e * np.sin(ecc) - mean) / (1 - e * np.cos(ecc))
    x, y, turn = o["a"] * (np.cos(ecc) - e), o["a"] * np.sqrt(1 - e * e) * np.sin(ecc), near - node
    x, y = x * np.cos(turn) - y * np.sin(turn), x * np.sin(turn) + y * np.cos(turn)
    c, s = math.cos(o["i"]), math.sin(o["i"])
    flat = np.array([x * np.cos(node) - y * c * np.sin(node), x * np.sin(node) + y * c * np.cos(node), y * s]).T
    return flat @ frame(np.array(o["pole"]))


# ---- fitting ----

def strongest(z, t, limit, count=4000):
    """The frequency up to `limit` at which a complex signal turns the most, and how much."""
    share = lambda f: abs(np.mean(z * np.exp(-1j * f * t)))
    best = max(np.linspace(-limit, limit, count), key=share)
    for k in range(3):
        d = 2 * limit / count / 10 ** k
        best = max(np.linspace(best - d, best + d, 41), key=share)
    return best, np.mean(z * np.exp(-1j * best * t))


def refine(o, t, pos):
    """Least squares over everything but the pole and its plane."""
    keys = ["L", "n", "a", "e", "w", "dw", "O", "dO", "i"]
    scale = np.array([1, 1e-5, o["a"], 1, 1, 1e-5, 1, 1e-5, 1] + [1, 1, 1e-5] * len(o["swings"]))
    start = np.array([o[k] for k in keys] + [x for s in o["swings"] for x in s])

    def put(y):
        x = start + y * scale
        return o | dict(zip(keys, x[:9])) | {"swings": x[9:].reshape(-1, 3).tolist()}
    got = least_squares(lambda y: ((model(put(y), t) - pos) / o["a"]).ravel(), np.zeros(len(start)), x_scale="jac", max_nfev=60,
                        loss="soft_l1", f_scale=0.05)
    return put(got.x)


def fit(lib, name):
    t = np.sort(np.random.default_rng(1).uniform(*SPAN, 3500))
    pos, vel = sample(lib, name, t)
    spin = np.cross(pos, vel)
    up, far = spin / np.linalg.norm(spin, axis=1)[:, None], np.linalg.norm(pos, axis=1)

    # the orbit's own pole goes round a fixed one
    mean = up.mean(0) / np.linalg.norm(up.mean(0))
    z = (up @ frame(mean).T)[:, :2] @ [1, 1j]
    best = None
    for limit in (TAU / 300, TAU / 3000, TAU / 40000):
        f, c = strongest(z, t, limit)

        def off(x):
            d = x[0] + 1j * x[1] + (x[2] + 1j * x[3]) * np.exp(1j * x[4] * t / 1e4) - z
            return np.concatenate([d.real, d.imag, 1e-3 * x[:2]])
        got = least_squares(off, [0, 0, c.real, c.imag, f * 1e4])
        best = got if best is None or got.cost < best.cost else best
    x, y, f = best.x[0], best.x[1], best.x[4] / 1e4
    pole = frame(mean).T @ [x, y, math.sqrt(1 - x * x - y * y)]
    axes = frame(pole)
    tilted = up @ axes.T
    tilt, c = np.arccos(np.clip(tilted[:, 2], -1, 1)).mean(), np.mean(tilted[:, :2] @ [1, 1j] * np.exp(-1j * f * t))
    node = np.angle(c * 1j)
    if abs(c) < 1e-5:
        tilt = f = node = 0.0

    def around(v, t):
        """Vectors in the orbit's plane, as complex numbers with the node's longitude counted in."""
        on = node + f * t
        a = np.array([np.cos(on), np.sin(on), 0 * on]).T
        b = np.array([-math.cos(tilt) * np.sin(on), math.cos(tilt) * np.cos(on), math.sin(tilt) + 0 * on]).T
        flat = v @ axes.T
        return ((flat * a).sum(1) + 1j * (flat * b).sum(1)) * np.exp(1j * on)

    # mean motion: counted over 200 days, then over longer and longer times
    dense = np.arange(4000) * 0.05
    n, start = np.polyfit(dense, np.unwrap(np.angle(around(sample(lib, name, dense)[0], dense))), 1)
    span, here = 200.0, np.angle(around(pos, t))
    while span < 50000:
        span *= 1.5
        used = np.abs(t) < span
        for _ in range(3 if used.sum() >= 8 else 0):
            k = np.polyfit(t[used], np.angle(np.exp(1j * (here - start - n * t)))[used], 1)
            n, start = n + k[0], start + k[1]

    # the nearest point, from the direction of the eccentricity vector
    a = far.mean()
    z = around(np.cross(vel, spin) / (n * n * a ** 3) - pos / far[:, None], t)
    best = None
    for limit in (TAU / 300, TAU / 4000, TAU / 50000):
        got = strongest(z, t, limit)
        best = got if best is None or abs(got[1]) > 1.01 * abs(best[1]) else best
    o = refine(dict(pole=pole.tolist(), i=float(tilt), O=float(node), dO=f, swings=[], L=start, n=n, a=a, e=abs(best[1]),
                    w=float(np.angle(best[1])), dw=best[0]), t, pos)

    # swings, for as long as they help
    miss = lambda o: np.degrees(np.linalg.norm(model(o, t) - pos, axis=1) / a)
    size = lambda o: math.sqrt((miss(o) ** 2).mean())
    while len(o["swings"]) < 6 and size(o) >= 0.12:
        at = model(o, t)
        ahead = np.arctan2((np.cross(at, pos) * up).sum(1), (at * pos).sum(1))
        best = None
        for limit, count in ((2.2 * n, 60000), (TAU / 300, 8000), (TAU / 4000, 2000)):
            f, c = strongest(ahead - ahead.mean(), t, limit, count)
            if best is None or abs(c) > 1.02 * abs(best[1]):
                best = (abs(f), c if f > 0 else np.conj(c))
        more = refine(o | {"swings": o["swings"] + [[2 * abs(best[1]), float(np.angle(best[1])) + math.pi / 2, best[0]]]}, t, pos)
        if size(more) > 0.93 * size(o):
            break
        o = more
    print(f"{name}: {TAU / o['n']:.4f} days, {a * AU:.0f} km, off by {size(o):.2f} degrees, {miss(o).max():.2f} at worst", file=sys.stderr, flush=True)
    return o


# ---- as Rust ----

def short(x, digits):
    text = f"{x:.{digits}g}"
    return text if "e" in text or "." in text else text + ".0"


def angle(x):
    return short(math.remainder(x, TAU), 7)


def rust(name, o):
    title, planet, gm, radius, low, flybys = FACTS[name]
    if o["e"] < 0:
        o = o | dict(e=-o["e"], w=o["w"] + math.pi)
    if name == "charon":  # round and level, so that these mean nothing
        o = o | dict.fromkeys(["e", "w", "dw", "O", "dO", "i"], 0.0)
    swings = ", ".join(f"({short(abs(a), 4)}, {angle(b + (0 if a > 0 else math.pi))}, {short(c, 9)})" for a, b, c in o["swings"])
    return f"""    Moon {{
        name: "{name}", title: "{title}", planet: {planet}, mu: {short(gm * 1e9, 6)}, radius: {short(radius * 1e3, 6)}, low: {short(low * 1e3, 5)}, flybys: {json.dumps(flybys)},
        axis: {short(o["a"] * AU * 1e3, 8)}, e: {short(o["e"], 4)}, tilt: {short(o["i"], 5)}, pole: ({", ".join(short(p, 8) for p in o["pole"])}),
        longitude: ({angle(o["L"])}, {short(o["n"], 13)}), near: ({angle(o["w"])}, {short(o["dw"], 8)}), node: ({angle(o["O"])}, {short(o["dO"], 8)}),
        swings: &[{swings}],
    }},"""


if __name__ == "__main__":
    library = build(sys.argv[1])
    for name in sys.argv[2:] or FACTS:
        print(rust(name, fit(library, name)), flush=True)
