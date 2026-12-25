"""Builds small-bodies.bin: positions of the dwarf planets and asteroids, 1950 to 2470.

    pip install scipy jpl-small-bodies-de441-n16      # 520 MB, needed only to rebuild
    python small_bodies.py

Asteroids are resampled from sb441-n16, JPL's own integration.  JPL's file has none of the
bodies past Neptune, so those are flown here from the JPL Small-Body Database orbits below,
under the pull of the Sun, the planets and Pluto from DE440.  Format: see table.py.
"""
import pathlib

import numpy as np

from ephem import AU, DAY, MU_SUN, SMALL, _segments, date
from table import Table, build

OUT = pathlib.Path(__file__).with_name("small-bodies.bin")
START, END = date(1950, 1, 1), date(2470, 1, 1)
ASTEROIDS = {"ceres": 2000001, "pallas": 2000002, "vesta": 2000004, "hygiea": 2000010, "psyche": 2000016}

# JPL SBDB, epoch MJD 59800 TDB, J2000 ecliptic: a (AU), e, i, node, argument of perihelion,
# mean anomaly (degrees).  Taken from the copy in KStars 3.6.2.
EPOCH = (59800 - 51544.5) * DAY
ORBITS = {
    "orcus": (39.09716439182337, 0.2292860727628461, 20.57339572550485, 268.6022265868243, 73.21972844996937, 183.843465799244),
    "haumea": (42.94143195108487, 0.1997414721149671, 28.21149854486853, 122.0864186254649, 240.0745527863465, 219.1877702949179),
    "quaoar": (43.47200381956696, 0.04098702510897952, 7.991232171849933, 189.0902949942479, 155.214428533145, 296.22300217209),
    "makemake": (45.25935911946974, 0.166079287043832, 29.01014892457211, 79.41873793968692, 295.4784288812153, 167.3324145366076),
    "gonggong": (67.36892174230421, 0.4977008376276075, 30.61484240027989, 336.858784068049, 207.402821315096, 108.3022554612708),
    "eris": (68.11758508305886, 0.4319675434449865, 43.79365695687871, 36.05669656594603, 151.1481824704079, 208.102573839835),
    "sedna": (521.2317960974287, 0.8534529980722998, 11.93089742408411, 144.225545135031, 310.9303124695435, 358.4011620228252),
}
# system GM, m^3/s^2, by DE440 barycentre number
GM = {1: 2.2031868e13, 2: 3.24858592e14, 3: 4.035032356e14, 4: 4.28283758e13, 5: 1.267127641e17,
      6: 3.79405848418e16, 7: 5.7945564e15, 8: 6.83652710058e15, 9: 9.755e11}


def from_elements(a, e, i, node, peri, M):
    i, node, peri, M = np.radians((i, node, peri, M))
    E = M + e * np.sin(M)
    for _ in range(60):
        E -= (E - e * np.sin(E) - M) / (1 - e * np.cos(E))
    a, b = a * AU, np.sqrt(1 - e * e)
    c, s = np.cos, np.sin
    P = np.array([c(node) * c(peri) - s(node) * s(peri) * c(i),
                  s(node) * c(peri) + c(node) * s(peri) * c(i), s(peri) * s(i)])
    Q = np.array([-c(node) * s(peri) - s(node) * c(peri) * c(i),
                  -s(node) * s(peri) + c(node) * c(peri) * c(i), c(peri) * s(i)])
    eps = np.radians(84381.448 / 3600)
    icrf = np.array([[1, 0, 0], [0, c(eps), -s(eps)], [0, s(eps), c(eps)]])
    r = a * (P * (c(E) - e) + Q * b * s(E))
    v = np.sqrt(MU_SUN / a) / (1 - e * c(E)) * (-P * s(E) + Q * b * c(E))
    return icrf @ r, icrf @ v


def fly(y0, start, end):
    """Heliocentric motion of massless bodies.  y0: (6, bodies).  Returns state(t)."""
    from scipy.integrate import solve_ivp
    seg = _segments()

    def f(t, y):
        r, v = y.reshape(6, -1)[:3], y.reshape(6, -1)[3:]
        day = t / DAY
        sun = seg[(0, 10)].compute(2451545.0, day)
        a = -MU_SUN * r / (r * r).sum(0)**1.5
        for k, mu in GM.items():
            p = ((seg[(0, k)].compute(2451545.0, day) - sun) * 1e3)[:, None]
            d = p - r
            a = a + mu * (d / (d * d).sum(0)**1.5 - p / (p * p).sum()**1.5)
        return np.concatenate([v, a]).ravel()

    atol = np.repeat([1.0, 1e-7], y0.size // 2)
    return solve_ivp(f, (start, end), y0.ravel(), method="DOP853", rtol=1e-11, atol=atol,
                     dense_output=True).sol


def asteroid_kernel():
    import jpl_small_bodies_de441_n16 as n16
    from jplephem.spk import SPK
    segs = SPK.open(n16.de441_n16).segments

    def state(body, t):
        t = np.asarray(t, float)
        r = np.full((3,) + t.shape, np.nan)
        for s in segs:
            if s.target == ASTEROIDS[body]:
                jd = 2451545.0 + t / DAY
                m = (jd >= s.start_jd) & (jd < s.end_jd)
                if m.any():
                    r[:, m] = s.compute(2451545.0, t[m] / DAY) * 1e3
        return r, None
    return state


if __name__ == "__main__":
    asteroid = asteroid_kernel()
    names = list(ORBITS)
    y0 = np.array([np.concatenate(from_elements(*ORBITS[b])) for b in names]).T
    back, ahead = fly(y0, EPOCH, START - DAY), fly(y0, EPOCH, END + 600 * DAY)

    def state(body, t):
        if body in ASTEROIDS:
            return asteroid(body, t)
        y = np.where(t < EPOCH, back(np.minimum(t, EPOCH)), ahead(np.maximum(t, EPOCH)))
        return y.reshape(6, len(names), -1)[:3, names.index(body)], None

    spec = {b: (128, 14) if b in ASTEROIDS else (512, 14) for b in SMALL}
    build(OUT, START, END, spec, state)
    tab, t = Table(OUT), np.random.default_rng(0).uniform(START, END, 4000)
    print("%.1f MB" % (OUT.stat().st_size / 1e6))
    for b in SMALL:
        e = np.linalg.norm(tab.state(b, t)[0] - state(b, t)[0], axis=0).max() / 1e3
        print("%-9s table is within %.2f km of its source" % (b, e))
