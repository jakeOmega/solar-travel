"""Body positions: heliocentric, ICRF axes, SI units, time in seconds TDB from J2000.

Source is JPL DE440 for the planets and Pluto, and small-bodies.bin (built by
small_bodies.py) for everything else, from 1950 to 2470. For Pluto and the giant planets the point is the system
barycentre (their moons shift the planet itself by at most ~2,100 km for Pluto).
"""
import math
import pathlib
import numpy as np

AU = 1.495978707e11
DAY = 86400.0
MU_SUN = 1.32712440041279e20
C = 299792458.0
G0 = 9.80665

# name: (DE440 segment chain, GM m^3/s^2, equatorial radius m, lowest safe flyby radius m)
BODIES = {
    "mercury": ([(0, 1), (1, 199)], 2.2032e13, 2.4397e6, 2.64e6),
    "venus":   ([(0, 2), (2, 299)], 3.24859e14, 6.0518e6, 6.35e6),
    "earth":   ([(0, 3), (3, 399)], 3.98600435e14, 6.3781e6, 6.68e6),
    "mars":    ([(0, 4)], 4.282837e13, 3.3962e6, 3.60e6),
    "jupiter": ([(0, 5)], 1.26712764e17, 7.1492e7, 7.5e7),
    "saturn":  ([(0, 6)], 3.7940585e16, 6.0268e7, 1.4e8),   # stays outside the main rings
    "uranus":  ([(0, 7)], 5.794556e15, 2.5559e7, 2.7e7),
    "neptune": ([(0, 8)], 6.836527e15, 2.4764e7, 2.6e7),
    "pluto":   ([(0, 9)], 9.755e11, 1.1883e6, 1.3e6),
}

# name: (equatorial or mean radius m, semi-major axis AU). Too light to be worth a flyby.
SMALL = {
    "vesta":    (2.627e5, 2.362),
    "ceres":    (4.697e5, 2.767),
    "pallas":   (2.565e5, 2.769),
    "psyche":   (1.11e5, 2.924),
    "hygiea":   (2.17e5, 3.142),
    "orcus":    (4.55e5, 39.1),
    "haumea":   (7.98e5, 42.9),
    "quaoar":   (5.55e5, 43.5),
    "makemake": (7.15e5, 45.3),
    "gonggong": (6.15e5, 67.4),
    "eris":     (1.163e6, 68.1),
    "sedna":    (5.0e5, 521.2),
}
MAJOR = tuple(BODIES)
AXIS = dict(zip(MAJOR, (0.387, 0.723, 1.0, 1.524, 5.203, 9.54, 19.2, 30.1, 39.5)))
AXIS.update({b: a for b, (_, a) in SMALL.items()})
BODIES.update({b: (None, None, r, None) for b, (r, _) in SMALL.items()})

_seg = _small = None


def _segments():
    global _seg
    if _seg is None:
        import naif_de440
        from jplephem.spk import SPK
        k = SPK.open(naif_de440.de440)
        _seg = {(s.center, s.target): s for s in k.segments}
    return _seg


def state(body, t):
    """Heliocentric position and velocity, arrays of shape (3, ...)."""
    if body in SMALL:
        global _small
        if _small is None:
            from table import Table
            _small = Table(pathlib.Path(__file__).with_name("small-bodies.bin"))
        return _small.state(body, t)
    s = _segments()
    jd, frac = 2451545.0, np.asarray(t, float) / DAY
    r = v = 0.0
    for key in BODIES[body][0]:
        p, q = s[key].compute_and_differentiate(jd, frac)
        r, v = r + p, v + q
    p, q = s[(0, 10)].compute_and_differentiate(jd, frac)
    return (r - p) * 1e3, (v - q) * 1e3 / DAY


def date(y, m, d, h=0.0):
    """Seconds from J2000 for a Gregorian calendar date."""
    a = (14 - m) // 12
    yy, mm = y + 4800 - a, m + 12 * a - 3
    jdn = d + (153 * mm + 2) // 5 + 365 * yy + yy // 4 - yy // 100 + yy // 400 - 32045
    return (jdn - 2451545 - 0.5 + h / 24.0) * DAY


def calendar(t):
    """Inverse of date(), to the day, as YYYY-MM-DD."""
    a = math.floor((t + 5) / DAY + 2451545.5) + 32044   # 5 s guards rounding
    b = (4 * a + 3) // 146097
    c = a - 146097 * b // 4
    d = (4 * c + 3) // 1461
    e = c - 1461 * d // 4
    m = (5 * e + 2) // 153
    return "%04d-%02d-%02d" % (100 * b + d - 4800 + m // 10, m + 3 - 12 * (m // 10),
                               e - (153 * m + 2) // 5 + 1)
