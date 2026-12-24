"""Lambert's problem by Izzo's method (arXiv:1403.2705), vectorised, zero-revolution."""
import numpy as np


def _tof(x, lam):
    """Izzo's non-dimensional time of flight and y, zero revolutions."""
    y = np.sqrt(1 - lam**2 * (1 - x * x))
    e = 1 - x * x
    near = np.abs(x - 1) < 0.1
    # Battin's series close to the parabola, closed form elsewhere
    eta = y - lam * x
    s1 = 0.5 * (1 - lam - x * eta)
    term = np.ones_like(x)
    tot = np.ones_like(x)
    z = np.where(near, s1, 0.0)
    for n in range(40):
        term = term * (3.0 + n) * (1.0 + n) / (2.5 + n) / (n + 1.0) * z
        tot = tot + term
    series = 0.5 * (eta**3 * 4 / 3 * tot + 4 * lam * eta)
    with np.errstate(all="ignore"):
        ell = np.arccos(np.clip(x * y + lam * e, -1, 1))
        hyp = np.log(np.abs((y - x * lam) * np.sqrt(np.abs(e)) + x * y + lam * e))
        psi = np.where(e > 0, ell, hyp)
        closed = (psi / np.sqrt(np.abs(e)) - x + lam * y) / e
    return np.where(near, series, closed), y


def lambert(r1, r2, tof, mu, normal=(0.0, -0.397777, 0.917482), retro=False):
    """Velocities at both ends. r1, r2: (3, ...); tof: (...).

    Prograde means counter-clockwise about `normal`, by default the ecliptic pole.
    Returns v1, v2, ok.
    """
    r1, r2, tof = np.asarray(r1, float), np.asarray(r2, float), np.asarray(tof, float)
    R1, R2 = np.sqrt((r1**2).sum(0)), np.sqrt((r2**2).sum(0))
    chord = np.sqrt(((r2 - r1)**2).sum(0))
    s = 0.5 * (R1 + R2 + chord)
    i1, i2 = r1 / R1, r2 / R2
    h = np.cross(i1, i2, axis=0)
    hn = np.sqrt((h**2).sum(0))
    h = h / np.where(hn == 0, 1, hn)
    lam = np.sqrt(np.clip(1 - chord / s, 0, 1))
    n = np.asarray(normal)
    long_way = (h[0] * n[0] + h[1] * n[1] + h[2] * n[2] < 0) != retro
    sg = np.where(long_way, -1.0, 1.0)
    lam = lam * sg
    it1, it2 = np.cross(h, i1, axis=0) * sg, np.cross(h, i2, axis=0) * sg
    T = np.sqrt(2 * mu / s**3) * tof

    T00 = np.arccos(np.clip(lam, -1, 1)) + lam * np.sqrt(1 - lam**2)
    T1 = 2 / 3 * (1 - lam**3)
    with np.errstate(all="ignore"):
        x = np.where(T >= T00, (T00 / T)**(2 / 3) - 1,
                     np.where(T <= T1, 2.5 * T1 * (T1 - T) / (T * (1 - lam**5)) + 1,
                              (T00 / T)**(np.log(2) / np.log(T1 / T00)) - 1))
        for _ in range(12):   # Householder; converges in 2-4, extra passes cost little
            tt, y = _tof(x, lam)
            e = 1 - x * x
            d1 = (3 * tt * x - 2 + 2 * lam**3 * x / y) / e
            d2 = (3 * tt + 5 * x * d1 + 2 * (1 - lam**2) * lam**3 / y**3) / e
            d3 = (7 * x * d2 + 8 * d1 - 6 * (1 - lam**2) * lam**5 * x / y**5) / e
            f = tt - T
            dx = f * (d1 * d1 - f * d2 / 2) / (d1 * (d1 * d1 - f * d2) + d3 * f * f / 6)
            dx = np.where(np.isfinite(dx), dx, 0.0)
            x = np.maximum(x - dx, -0.999999)
        tt, y = _tof(x, lam)
        ok = (np.abs(tt - T) < 1e-8 * T) & (tof > 0) & (hn > 1e-9)
        gam = np.sqrt(mu * s / 2)
        rho = (R1 - R2) / chord
        sig = np.sqrt(np.maximum(0, 1 - rho**2))
        vr1 = gam * ((lam * y - x) - rho * (lam * y + x)) / R1
        vr2 = -gam * ((lam * y - x) + rho * (lam * y + x)) / R2
        vt = gam * sig * (y + lam * x)
        v1 = vr1 * i1 + vt / R1 * it1
        v2 = vr2 * i2 + vt / R2 * it2
    return v1, v2, ok


def min_sun_distance(r1, v1, r2, v2, mu):
    """Closest approach to the Sun on the arc from (r1, v1) to (r2, v2), under one revolution."""
    R1, R2 = np.sqrt((r1**2).sum(0)), np.sqrt((r2**2).sum(0))
    h2 = (np.cross(r1, v1, axis=0)**2).sum(0)
    en = (v1**2).sum(0) / 2 - mu / R1
    ecc = np.sqrt(np.maximum(0, 1 + 2 * en * h2 / mu**2))
    peri = h2 / mu / (1 + ecc)
    through = ((r1 * v1).sum(0) < 0) & ((r2 * v2).sum(0) > 0)
    # inbound at both ends, or outbound at both ends, but still through perihelion
    wrap = ((r1 * v1).sum(0) < 0) == ((r2 * v2).sum(0) < 0)
    swing = np.where((r1 * v1).sum(0) > 0, R2 < R1, R2 > R1) & wrap
    return np.where(through | swing, peri, np.minimum(R1, R2))
