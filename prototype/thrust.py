"""Finite-thrust, relativistic, minimum-time rendezvous (indirect single shooting).

State r, u (u = gamma v), costates p (position), q (velocity), used delta-v b, ship time s.
Thrust gives constant proper acceleration A along the optimal direction.  With
W = sqrt(q.q + (q.u)^2/c^2) and the budget multiplier scaled to 1, the ship thrusts while
W > 1, so W = 1 marks both switches.  Structure is burn, coast, burn.
"""
import numpy as np
from ephem import AU, DAY, MU_SUN, C, state
from lambert import lambert, min_sun_distance

LONGEST = 120000 * DAY     # about 330 years; the small-body table ends in 2470


def rhs(x, A, mu, c):
    r, u, p, q = x[0:3], x[3:6], x[6:9], x[9:12]
    c2 = c * c
    g2 = 1 + (u * u).sum(0) / c2
    g = np.sqrt(g2)
    R2 = (r * r).sum(0)
    k = mu / (R2 * np.sqrt(R2))
    pu, qu = (p * u).sum(0), (q * u).sum(0)
    d = np.empty_like(x)
    d[0:3] = u / g
    d[3:6] = -k * r
    d[6:9] = k * (q - 3 * r * (r * q).sum(0) / R2)
    d[9:12] = -p / g + pu * u / (c2 * g * g2)
    d[12] = 0.0
    d[13] = 1 / g
    if A:
        W = np.sqrt((q * q).sum(0) + qu * qu / c2)
        d[3:6] += A * (q + u * qu / c2) / (g * W)
        d[9:12] += -A * (qu * q / (c2 * W * g) - (W - 1) * u / (c2 * g * g2))
        d[12] = A / g
    return d


def rk4(x, T, n, A, mu, c, keep=None):
    """n: number of equal steps, or an array of step fractions."""
    for w in (np.full(n, 1.0 / n) if isinstance(n, int) else n):
        h = T * w
        k1 = rhs(x, A, mu, c)
        k2 = rhs(x + h / 2 * k1, A, mu, c)
        k3 = rhs(x + h / 2 * k2, A, mu, c)
        k4 = rhs(x + h * k3, A, mu, c)
        x = x + h / 6 * (k1 + 2 * k2 + 2 * k3 + k4)
        if keep is not None:
            keep.append(x)
    return x


def W_of(x, c):
    q, u = x[9:12], x[3:6]
    return np.sqrt((q * q).sum(0) + (q * u).sum(0)**2 / c**2)


def centroid_lambert(org, dst, t0, eff, A, retro=False, iters=4):
    """Fast model: each burn replaced by an impulse at its effective instant.

    A burn to rapidity phi at proper acceleration A lags an instant jump by
    (c/A) tanh(phi/2), so the arc between the two instants is a plain Lambert arc
    lasting `eff`, and the trip lasts eff + lag1 + lag2.  Working from eff rather than
    from the trip time keeps the model explicit right up to the acceleration limit.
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
        lag1 = np.minimum(C / A * np.tanh(d1 / C / 2), eff)
        lag2 = C / A * np.tanh(d2 / C / 2)
    b1, b2 = C / A * np.sinh(d1 / C), C / A * np.sinh(d2 / C)
    tof = eff + lag1 + lag2
    return dict(eff=eff, tof=tof, dv1=d1, dv2=d2, dv=d1 + d2, coast=tof - b1 - b2, b1=b1,
                b2=b2, e1=e1 / n1, e2=e2 / n2, w1=w1, r1=r1, ok=ok,
                sun=min_sun_distance(r1, w1, r2, w2, MU_SUN))


def seed(org, dst, t0, A, budget, sun_min=0.1, flip=0.01, n=600, tmax=None):
    """Shortest trip whose centroid-Lambert cost fits the budget. None if there is none.

    Also covers the acceleration-limited case, where the coast shrinks to
    its floor, `flip` times the trip, first.
    """
    r1, r2 = state(org, t0)[0], state(dst, t0)[0]
    d = np.linalg.norm(r2 - r1)
    lo = 0.3 * np.sqrt(d / A + (d / C)**2)
    hi = tmax or 4 * np.pi * np.sqrt((0.5 * (np.linalg.norm(r2) + np.linalg.norm(r1)))**3 / MU_SUN)
    hi = min(hi, LONGEST)
    best = None
    for retro in (False, True):
        def score(e):
            m = centroid_lambert(org, dst, t0, e, A, retro)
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
    m = centroid_lambert(org, dst, t0, best[1], A, best[2])
    out = {k: v[..., 0] for k, v in m.items()}
    out["retro"] = best[2]
    return out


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


def solve(org, dst, t0, A, budget, sun_min=0.1, flip=0.01, start=None, nb=40, nc=300,
          tol=1e-9, itmax=40):
    """Refine the seed to a full finite-thrust optimum.

    flip: smallest coast as a fraction of the trip (time to turn the ship over); it
    replaces the budget equation when acceleration, not budget, is the limit.
    """
    sd = start or seed(org, dst, t0, A, budget, sun_min, flip)
    if sun_min > 0 and start is None:
        # A fast trip whose straight path merely grazes the keep-out sphere needs a small
        # bend, not another orbit.  Fly the unconstrained path; result["sun"] shows it.
        free = seed(org, dst, t0, A, budget, 0.0, flip)
        if free and free["tof"] < 30 * DAY and (sd is None or free["tof"] < 0.95 * sd["tof"]):
            sd = free
    if sd is None:
        return None
    r0, v0 = state(org, t0)
    L = np.linalg.norm(state(dst, t0 + sd["tof"])[0] - r0)
    T = np.sqrt(L / A)
    V = L / T
    mu, c = MU_SUN / (L * V * V), C / V
    r0, u0 = r0 / L, v0 / V / np.sqrt(1 - (v0 @ v0) / C**2)
    bud = budget / V
    b1, b2 = max(sd["b1"] / T, 1e-9), max(sd["b2"] / T, 1e-9)
    tc = max(sd["tof"] / T - b1 - b2, flip * sd["tof"] / T)

    # costates that point the primer along each burn, through the linear coast map
    x = np.zeros((14, 7))
    x[0:3] = (sd["r1"] / L)[:, None]
    gam = 1 / np.sqrt(1 - (sd["w1"] @ sd["w1"]) / C**2)
    x[3:6] = (sd["w1"] / V * gam)[:, None]
    x[6:12, 0:6] = np.eye(6)
    steps = coast_grid(x[0:6, 0], tc, nc, mu)
    M = rk4(x, tc, steps, 0.0, mu, c)[9:12]
    q1 = sd["e1"] / gam                # W = 1 at both ends of the coast
    p = np.linalg.solve(M[:, 0:3], sd["e2"] / gam - M[:, 3:6] @ q1)
    z = np.concatenate([p, sd["e1"] + p * C / V * np.tanh(sd["dv1"] / C), [b1, tc, b2]])

    def run(Z, keep=None):
        x = np.zeros((14, Z.shape[1]))
        x[0:3], x[3:6] = r0[:, None], u0[:, None]
        x[6:12] = Z[0:6]
        x1 = rk4(x, Z[6], nb, 1.0, mu, c, keep)
        x2 = rk4(x1, Z[7], steps, 0.0, mu, c, keep)
        x3 = rk4(x2, Z[8], nb, 1.0, mu, c, keep)
        tf = Z[6] + Z[7] + Z[8]
        rt, vt = state(dst, t0 + tf * T)
        g = 1 / np.sqrt(1 - (vt**2).sum(0) / C**2)
        F = np.empty((9, Z.shape[1]))
        F[0:3] = x3[0:3] - rt / L
        F[3:6] = x3[3:6] - vt * g / V
        F[6] = W_of(x1, c) - 1
        F[7] = W_of(x2, c) - 1
        F[8] = Z[7] - flip * tf if limited else x3[12] / min(bud, 1) - bud / min(bud, 1)
        return F, x3

    def newton(z):
        F, x3 = run(z[:, None])
        f = F[:, 0]
        for it in range(itmax):
            err = np.abs(f).max()
            if err < tol:
                break
            h = 1e-7 * np.maximum(np.abs(z), 1e-3)
            J = (run(z[:, None] + np.diag(h))[0] - run(z[:, None] - np.diag(h))[0]) / (2 * h)
            try:
                dz = np.linalg.solve(J, -f)
            except np.linalg.LinAlgError:
                return z, x3[:, 0], np.inf, it
            s = 1.0
            while s > 1e-4:
                zn = z + s * dz
                if (zn[6:9] > 0).all():
                    Fn, xn = run(zn[:, None])
                    if np.isfinite(Fn).all() and np.abs(Fn).max() < err * (1 - 0.1 * s):
                        break
                s *= 0.5
            else:
                break
            z, f, x3 = zn, Fn[:, 0], xn
        return z, x3[:, 0], np.abs(f).max(), it

    limited = sd["dv"] < budget * (1 - 1e-6) and sd["coast"] <= 1.05 * flip * sd["tof"]
    z1, xf, err, it = newton(z)
    if err < 1e-6:                     # check the regime guess against the answer
        tf = z1[6:9].sum()
        if limited and xf[12] > bud * (1 + 1e-9):
            limited = False
            z1, xf, err, it = newton(z1)
        elif not limited and z1[7] < flip * tf:
            limited = True
            z1, xf, err, it = newton(z1)
    tf = z1[6:9].sum()
    path = []
    run(z1[:, None], path)
    P = np.array(path)[:, :, 0]
    Wc = W_of(P[nb:nb + nc].T, c)
    return dict(tof=tf * T, burn1=z1[6] * T, coast=z1[7] * T, burn2=z1[8] * T, dv=xf[12] * V,
                ship_time=xf[13] * T, regime="acceleration-limited" if limited else "burn-coast-burn",
                converged=err < 1e-6, err=err, iters=it, seed_tof=sd["tof"], seed=sd,
                peak_speed=C * np.max(np.sqrt(1 - 1 / (1 + (P[:, 3:6]**2).sum(1) / c**2))),
                sun=np.sqrt((P[:, 0:3]**2).sum(1)).min() * L / AU,
                max_coast_W=Wc.max(), costate0=(z1[0:3], z1[3:6]), path=P, scale=(L, V, T))
