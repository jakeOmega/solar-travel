"""Finite-thrust, relativistic, minimum-time rendezvous (indirect single shooting).

State r, u (u = gamma v), costates p (position), q (velocity), used delta-v b, ship time s,
budget multiplier m.  Thrust gives proper acceleration A exp(b / ve) along the optimal
direction: the thrust is constant and the ship gets lighter, with exhaust speed ve.
ve = infinity is constant acceleration.  With W = sqrt(q.q + (q.u)^2/c^2) the ship thrusts
while W > m, so W = m marks both switches.  When the budget is not used up, the engine runs
except for the shortest allowed coast: then W is equal at both switches and m ends at 0.
Propellant burned early makes later burning stronger, so m grows during a burn.  The
costates and m share an arbitrary scale, fixed by their starting size: with a short coast
they differ by a large factor, and fixing m instead leaves Newton's method badly scaled.
Structure is burn, coast, burn.
"""
import numpy as np
from ephem import AU, DAY, MU_SUN, C, state
from lambert import lambert, min_sun_distance

LONGEST = 120000 * DAY     # about 330 years; the small-body table ends in 2470


def dot(a, b):
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


def rhs(x, A, mu, c, kap=0.0):
    """kap: 1 / ve in the units of x."""
    r, u, p, q = x[0:3], x[3:6], x[6:9], x[9:12]
    c2 = c * c
    g2 = 1 + dot(u, u) / c2
    g = np.sqrt(g2)
    R2 = dot(r, r)
    k = mu / (R2 * np.sqrt(R2))
    pu, qu = dot(p, u), dot(q, u)
    d = np.empty_like(x)
    d[0:3] = u / g
    d[3:6] = -k * r
    d[6:9] = k * (q - 3 * r * dot(r, q) / R2)
    d[9:12] = -p / g + pu * u / (c2 * g * g2)
    d[12] = 0.0
    d[13] = 1 / g
    d[14] = 0.0
    if A:
        A = A * np.exp(np.minimum(kap * x[12], 60.0))
        W = np.sqrt(dot(q, q) + qu * qu / c2)
        d[3:6] += A * (q + u * qu / c2) / (g * W)
        d[9:12] += -A * (qu * q / (c2 * W * g) - (W - x[14]) * u / (c2 * g * g2))
        d[12] = A / g
        d[14] = A / g * kap * (W - x[14])
    return d


def rk4(x, T, n, A, mu, c, keep=None, kap=0.0):
    """n: number of equal steps, or an array of step fractions."""
    for w in (np.full(n, 1.0 / n) if isinstance(n, int) else n):
        h = T * w
        k1 = rhs(x, A, mu, c, kap)
        k2 = rhs(x + h / 2 * k1, A, mu, c, kap)
        k3 = rhs(x + h / 2 * k2, A, mu, c, kap)
        k4 = rhs(x + h * k3, A, mu, c, kap)
        x = x + h / 6 * (k1 + 2 * k2 + 2 * k3 + k4)
        if keep is not None:
            keep.append(x)
    return x


def W_of(x, c):
    q, u = x[9:12], x[3:6]
    return np.sqrt((q * q).sum(0) + (q * u).sum(0)**2 / c**2)


def _grow(a, x):
    """Integral of exp(-a y) for y from 0 to x."""
    ax = a * x
    small = np.abs(ax) < 1e-12
    return np.where(small, x, -np.expm1(-ax) / np.where(small, 1.0, a))


def burn_up(phi, A, ve=np.inf):
    """Time and distance of a burn from rest to rapidity phi, starting at acceleration A."""
    k = C / ve
    p, m = _grow(k - 1, phi), _grow(k + 1, phi)
    return C / A * 0.5 * (p + m), C * C / A * 0.5 * (p - m)


def burn_down(phi, A, ve=np.inf):
    """The same from rapidity phi to rest; A is the acceleration when this burn starts."""
    k = C / ve
    p, m = np.exp(phi) * _grow(k + 1, phi), np.exp(-phi) * _grow(k - 1, phi)
    return C / A * 0.5 * (p + m), C * C / A * 0.5 * (p - m)


def centroid_lambert(org, dst, t0, eff, A, retro=False, iters=4, ve=np.inf):
    """Fast model: each burn replaced by an impulse at its effective instant.

    A burn taking time t and covering distance x lags an instant jump to its final speed v
    by t - x / v, which is (c/A) tanh(phi/2) at constant acceleration.  So the arc between
    the two instants is a plain Lambert arc lasting `eff`, and the trip lasts
    eff + lag1 + lag2.  Working from eff rather than from the trip time keeps the model
    explicit right up to the acceleration limit.
    Vectorised over eff.  dv values are rapidity * c.
    """
    eff = np.atleast_1d(np.asarray(eff, float))
    lag1 = np.zeros_like(eff)
    for _ in range(iters):
        r1, v1 = state(org, t0 + lag1)
        r2, v2 = state(dst, t0 + lag1 + eff)
        w1, w2, ok = lambert(r1, r2, eff, MU_SUN, retro=retro)
        e1, e2 = w1 - v1, v2 - w2
        n1 = np.sqrt((e1**2).sum(0))
        n2 = np.sqrt((e2**2).sum(0))
        ok &= (n1 < 0.9999 * C) & (n2 < 0.9999 * C)
        d1 = C * np.arctanh(np.minimum(n1 / C, 0.9999))
        d2 = C * np.arctanh(np.minimum(n2 / C, 0.9999))
        b1, x1 = burn_up(d1 / C, A, ve)
        b2, x2 = burn_down(d2 / C, A * np.exp(np.minimum(d1 / ve, 600.0)), ve)
        lag1 = np.minimum(b1 - x1 / np.maximum(C * np.tanh(d1 / C), 1e-9), eff)
        lag2 = b2 - x2 / np.maximum(C * np.tanh(d2 / C), 1e-9)
    tof = eff + lag1 + lag2
    return dict(eff=eff, tof=tof, dv1=d1, dv2=d2, dv=d1 + d2, coast=tof - b1 - b2, b1=b1,
                b2=b2, lag1=lag1, e1=e1 / n1, e2=e2 / n2, w1=w1, r1=r1, ok=ok,
                sun=min_sun_distance(r1, w1, r2, w2, MU_SUN))


def seed(org, dst, t0, A, budget, sun_min=0.1, flip=0.01, n=600, tmax=None, ve=np.inf):
    """Shortest trip whose centroid-Lambert cost fits the budget. None if there is none.

    Also covers the acceleration-limited case, where the coast shrinks to
    its floor, `flip` times the trip, first.
    """
    r1, r2 = state(org, t0)[0], state(dst, t0)[0]
    d = np.linalg.norm(r2 - r1)
    lo = 0.3 * np.sqrt(d / (A * np.exp(min(budget / ve, 600.0))) + (d / C)**2)
    hi = tmax or 4 * np.pi * np.sqrt((0.5 * (np.linalg.norm(r2) + np.linalg.norm(r1)))**3 / MU_SUN)
    hi = min(hi, LONGEST)
    best = None
    for retro in (False, True):
        def score(e):
            m = centroid_lambert(org, dst, t0, e, A, retro, ve=ve)
            g = m["ok"] & (m["dv"] <= budget) & (m["coast"] >= flip * m["tof"]) & (m["sun"] >= sun_min * AU)
            return np.where(g, m["tof"], np.inf)
        grid = np.geomspace(lo, hi, n)
        for _ in range(6):
            sc = score(grid)
            i = int(np.argmin(sc))
            if not np.isfinite(sc[i]):
                break
            e, tof = grid[i], sc[i]
            grid = np.linspace(grid[max(i - 1, 0)], grid[min(i + 1, len(grid) - 1)], 17)
        else:
            if best is None or tof < best[0]:
                best = (tof, e, retro)
    if best is None:
        return None
    m = centroid_lambert(org, dst, t0, best[1], A, best[2], ve=ve)
    out = {k: v[..., 0] for k, v in m.items()}
    out["retro"] = best[2]
    return out


def best_seed(org, dst, t0, A, budget, sun_min, flip, ve, window):
    """Earliest-arriving seed over departures up to `window` after t0: (delay, seed)."""
    best = None
    for x in np.arange(0, window + 1, max(25 * DAY, window / 60)):
        sd = seed(org, dst, t0 + x, A, budget, sun_min, flip, n=80, ve=ve)
        if sd and (best is None or x + sd["tof"] < best[0] + best[1]["tof"]):
            best = (x, sd)
    return best and (best[0], seed(org, dst, t0 + best[0], A, budget, sun_min, flip, ve=ve) or best[1])


def coast_grid(x0, tc, nc, mu):
    """Step fractions for the coast, spaced as r^1.5 along the seed orbit."""
    def f(y):
        r2 = y[0:3] @ y[0:3]
        w = r2**0.75
        return np.concatenate([y[3:6], -mu * y[0:3] / (r2 * np.sqrt(r2)), [1.0]]) * w
    def march(ds, stop):
        y, ts = np.concatenate([x0, [0.0]]), [0.0]
        while y[6] < tc and len(ts) <= stop:
            k1 = f(y); k2 = f(y + ds / 2 * k1); k3 = f(y + ds / 2 * k2); k4 = f(y + ds * k3)
            y = y + ds / 6 * (k1 + 2 * k2 + 2 * k3 + k4)
            ts.append(y[6])
        return np.array(ts)
    ds = min(0.05 / np.sqrt(mu), 0.1 * tc / (x0[0:3] @ x0[0:3])**0.75)
    ts = march(ds, 20000)
    s_total = len(ts) - 1 - (ts[-1] - tc) / (ts[-1] - ts[-2])
    grid = np.interp(np.linspace(0, s_total, nc + 1), np.arange(len(ts)), ts)
    return np.diff(grid) / grid[-1]


def solve(org, dst, t0, A, budget, sun_min=0.1, flip=0.01, start=None, nb=None, nc=300,
          tol=1e-9, itmax=40, ve=np.inf, wait=None):
    """Refine the seed to a full finite-thrust optimum.

    flip: smallest coast as a fraction of the trip (time to turn the ship over); it
    replaces the budget equation when acceleration, not budget, is the limit.
    wait: seconds after t0 within which to look for the best departure date.
    Waiting outside the gravity well is just coasting along the body's orbit, so W = m at
    departure when the date is best, and W > m means leaving earlier would help.
    The result's `delay` is the departure after t0.
    """
    delay = 0.0
    if wait:
        delay, sd = best_seed(org, dst, t0, A, budget, sun_min, flip, ve, wait) or (0.0, None)
    else:
        sd = start or seed(org, dst, t0, A, budget, sun_min, flip, ve=ve)
    if sun_min > 0 and start is None and not wait:
        # A fast trip whose straight path merely grazes the keep-out sphere needs a small
        # bend, not another orbit.  Fly the unconstrained path; result["sun"] shows it.
        free = seed(org, dst, t0, A, budget, 0.0, flip, ve=ve)
        if free and free["tof"] < 30 * DAY and (sd is None or free["tof"] < 0.95 * sd["tof"]):
            sd = free
    weak = sd is None                  # the fast model fails outright at very low thrust
    for k in (4, 16, 64):
        if sd is None:
            sd = seed(org, dst, t0, A * k, budget, sun_min, flip, ve=ve)
    if sd is None or (weak and sd["tof"] < 20 * DAY):
        return None
    r0, v0 = state(org, t0 + delay)
    L = np.linalg.norm(state(dst, t0 + delay + sd["tof"])[0] - r0)
    T = np.sqrt(L / A)
    V = L / T
    mu, c = MU_SUN / (L * V * V), C / V
    r0, u0 = r0 / L, v0 / V / np.sqrt(1 - (v0 @ v0) / C**2)
    bud, kap = budget / V, V / ve
    if nb is None:                     # long burns bend around the Sun and need finer steps
        near = min(np.linalg.norm(r0) * L, sd["sun"], np.linalg.norm(state(dst, t0 + delay + sd["tof"])[0]))
        nb = 40 if max(sd["b1"], sd["b2"]) * np.sqrt(MU_SUN / near**3) < 0.3 else 120

    def guess(sd):
        """Unknowns from the fast model: costates that point the primer along each burn,
        through the linear coast map.  Also the step fractions for the coast."""
        b1, b2 = max(sd["b1"] / T, 1e-9), max(sd["b2"] / T, 1e-9)
        tc = max(sd["tof"] / T - b1 - b2, flip * sd["tof"] / T)
        x = np.zeros((15, 7))
        x[0:3] = (sd["r1"] / L)[:, None]
        gam = 1 / np.sqrt(1 - (sd["w1"] @ sd["w1"]) / C**2)
        x[3:6] = (sd["w1"] / V * gam)[:, None]
        x[6:12, 0:6] = np.eye(6)
        steps = [coast_grid(x[0:6, 0], tc, n, mu) for n in (nc, nc // 3)]
        M = rk4(x, tc, steps[0], 0.0, mu, c)[9:12]
        q1 = sd["e1"] / gam            # W = m = 1 at both ends of the coast
        p = np.linalg.solve(M[:, 0:3], sd["e2"] / gam - M[:, 3:6] @ q1)
        z = np.concatenate([p, sd["e1"] + p * b1 / np.cosh(sd["dv1"] / C), [b1, tc, b2, 1.0]])
        z[[0, 1, 2, 3, 4, 5, 9]] /= np.linalg.norm(z[0:6])
        # when neither the budget nor the Sun binds, the smallest allowed coast does
        free = sd["dv"] < budget * (1 - 1e-3)
        return z, steps, free and (sd["coast"] <= 1.05 * flip * sd["tof"] or sd["sun"] > 1.5 * sun_min * AU)

    limited, steps, unit, power = False, None, None, 1.0   # power: thrust multiplier
    rough = False                      # coarse steps, for following an answer to low thrust

    def run(Z, keep=None):
        x = np.zeros((15, Z.shape[1]))
        x[0:3], x[3:6] = r0[:, None], u0[:, None]
        x[6:12] = Z[0:6]
        x[14] = Z[9]
        burn = nb // 2 if rough else nb
        x1 = rk4(x, Z[6], burn, power, mu, c, keep, kap)
        x2 = rk4(x1, Z[7], steps[rough], 0.0, mu, c, keep)
        x3 = rk4(x2, Z[8], burn, power, mu, c, keep, kap)
        tf = Z[6] + Z[7] + Z[8]
        rt, vt = state(dst, t0 + delay + tf * T)
        g = 1 / np.sqrt(1 - (vt**2).sum(0) / C**2)
        F = np.empty((10, Z.shape[1]))
        F[0:3] = x3[0:3] - rt / L
        F[3:6] = x3[3:6] - vt * g / V
        F[6] = x3[14] if limited else W_of(x1, c) - x1[14]    # spare budget is worth nothing
        F[7] = W_of(x2, c) - W_of(x1, c)
        F[8] = Z[7] - flip * tf if limited else x3[12] / min(bud, 1) - bud / min(bud, 1)
        F[9] = unit @ Z[0:6] - 1
        return F, x3

    def newton(z):
        def probe(z):
            """Misses, end state and Jacobian from one flight of neighbouring paths."""
            h = 1e-7 * np.maximum(np.abs(z), 1e-3)
            sides = [np.diag(h)] if rough else [np.diag(h), -np.diag(h)]
            F, x3 = run(z[:, None] + np.hstack([np.zeros((10, 1))] + sides))
            J = (F[:, 1:11] - (F[:, :1] if rough else F[:, 11:])) / (h if rough else 2 * h)
            return F[:, 0], x3[:, 0], J

        f, xf, J = probe(z)
        seen = []
        for it in range(itmax):
            err = np.abs(f).max()
            seen.append(err)
            if err < (1e-7 if rough else tol) or (it >= 6 and err > 0.5 * seen[it - 6]):   # done, or stuck
                break
            try:
                dz = np.linalg.solve(J, -f)
            except np.linalg.LinAlgError:
                return z, xf, np.inf, it
            s = 1.0
            while s > 1e-3:
                zn = z + s * dz
                if (zn[6:9] > 0).all():
                    new = probe(zn)
                    if np.isfinite(new[0]).all() and np.abs(new[0]).max() < err * (1 - 0.1 * s):
                        break
                s *= 0.5
            else:
                break
            z, (f, xf, J) = zn, new
        return z, xf, np.abs(f).max(), it

    def settle(z):
        """Newton's method, then check which limit binds against the answer."""
        nonlocal limited, unit
        for _ in range(3):
            unit = z[0:6] / np.linalg.norm(z[0:6])**2
            z, xf, err, it = newton(z)
            if err > 1e-6 or not np.isfinite(err):
                return z, xf, np.inf, it
            if limited and xf[12] > bud * (1 + 1e-9):
                limited = False
            elif not limited and z[7] < flip * z[6:9].sum() * (1 - 1e-9):
                limited = True
            else:
                break
        return z, xf, err, it

    def leave(at):
        nonlocal delay, r0, u0
        delay = at
        r, v = state(org, t0 + delay)
        r0, u0 = r / L, v / V / np.sqrt(1 - (v @ v) / C**2)

    def best_date(got, tol=0.2 * DAY, step=8 * DAY):
        """Move the departure to where W = m, re-solving from the last answer each time."""
        nonlocal limited
        early = lambda z: np.sqrt(z[3:6] @ z[3:6] + (z[3:6] @ u0)**2 / c**2) - z[9]
        lo = hi = None                 # (delay, slope, z) where leaving later / earlier helps
        for _ in range(40):
            g = early(got[0])
            here = (delay, g, got)
            lo, hi = (lo, here) if g > 0 else (here, hi)
            if lo and hi:
                if hi[0] - lo[0] < tol:
                    break
                f = np.clip(lo[1] / (lo[1] - hi[1]), 0.1, 0.9)
                to = lo[0] + f * (hi[0] - lo[0])
            else:
                to = delay + (step if g < 0 else -step)
                step *= 1.5
                to = min(max(to, 0.0), wait)
                if to == delay:
                    break
            was, regime = delay, limited
            leave(to)
            new = settle(got[0].copy())
            if new[2] > 1e-6:          # too far in one go
                leave(was)
                limited = regime
                step = abs(to - was) / 4
                if step < tol:
                    break
                if lo and hi:
                    lo, hi = (None, hi) if g > 0 else (lo, None)
                continue
            got = new
        return got

    def from_stronger():
        """Low thrust: the fast model is a poor start, so solve for a stronger engine and
        weaken it step by step, extrapolating from the last two answers."""
        nonlocal limited, steps, power
        for k in (4, 8, 32, 256, 1024) if wait else (2, 4, 8, 16, 32, 64, 256, 1024):
            power = float(k)
            if wait:
                at, near = best_seed(org, dst, t0, A * k, budget, sun_min, flip, ve, wait) or (0.0, None)
            else:
                at, near = 0.0, seed(org, dst, t0, A * k, budget, sun_min, flip, ve=ve)
            if near is None:
                continue
            leave(at)
            z, steps, limited = guess(near)
            got = settle(z)
            if got[2] < 1e-6:
                break
        else:
            return None
        if wait:
            got = best_date(got, 2 * DAY)
        last, step, dated = None, np.log(1.4), power
        while power > 1:
            at, was = np.log(power), (got, limited)
            step = min(step, at)
            z = got[0].copy()
            if last is not None:
                z += (z - last[1]) / (at - last[0]) * -step
                z[6:9] = np.maximum(z[6:9], 0.2 * got[0][6:9])
            power = np.exp(at - step) if step < at else 1.0
            new = settle(z)
            if new[2] > 1e-6 and not limited and got[0][7] < 5 * flip * got[0][6:9].sum():
                limited = True         # the coast is about to shrink to its floor
                new = settle(z)
            if new[2] < 1e-6:
                last, got, step = (at, got[0]), new, step * 1.5
                if wait and power < 0.7 * dated:
                    last, got, dated = None, best_date(got, 2 * DAY), power
            else:
                power, step, limited = np.exp(at), step / 3, was[1]
                if step < 0.01:
                    return None
        return got

    z, steps, limited = guess(sd)
    first = (z, None, np.inf, 0) if weak else settle(z)
    if first[2] > 1e-6 and sd["tof"] > 20 * DAY:
        rough = True
        found = from_stronger()
        if found and wait:
            found = best_date(found)
        rough, power = False, 1.0
        if found:
            first = settle(found[0])
    elif wait and first[2] < 1e-6:
        first = best_date(first)
    if weak and first[2] > 1e-6:
        return None
    z1, xf, err, it = first
    tf = z1[6:9].sum()
    path = []
    run(z1[:, None], path)
    P = np.array(path)[:, :, 0]
    Wc = W_of(P[nb - 1:nb + nc].T, c)
    return dict(tof=tf * T, delay=delay, burn1=z1[6] * T, coast=z1[7] * T, burn2=z1[8] * T, dv=xf[12] * V,
                ship_time=xf[13] * T, regime="acceleration-limited" if limited else "burn-coast-burn",
                converged=err < 1e-6, err=err, iters=it, seed_tof=sd["tof"], seed=sd,
                peak_speed=C * np.max(np.sqrt(1 - 1 / (1 + (P[:, 3:6]**2).sum(1) / c**2))),
                sun=np.sqrt((P[:, 0:3]**2).sum(1)).min() * L / AU,
                max_coast_W=Wc.max() / Wc[0], costate0=(z1[0:3], z1[3:6], z1[9]), path=P, scale=(L, V, T))
