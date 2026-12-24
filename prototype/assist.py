"""Low delta-v search: departure windows, planetary flybys, deep-space burns.

Impulsive patched conics.  A route is a list of bodies; the search is a shortest path
over (leave body k at date i, reach body k+1 at date j).  A leg fixes the arrival
velocity, so the best cost of reaching the next leg depends only on this one and the
dynamic programme is exact on the date grid, for any number of flybys.
"""
import numpy as np
from ephem import AU, BODIES, DAY, MU_SUN, state
from lambert import lambert, min_sun_distance


def norm(a):
    return np.sqrt((a * a).sum(0))


def end_cost(vinf, body, orbit):
    """orbit None: match the body's velocity far from it. Else radius of a circular orbit, m."""
    if orbit is None:
        return vinf
    mu = BODIES[body][1]
    return np.sqrt(vinf**2 + 2 * mu / orbit) - np.sqrt(mu / orbit)


def flyby_cost(a, b, body, exact=False):
    """Delta-v to turn incoming excess velocity a into outgoing b at `body`."""
    _, mu, _, rmin = BODIES[body]
    na, nb = norm(a), norm(b)
    turn = np.arccos(np.clip((a * b).sum(0) / (na * nb), -1, 1))
    f = lambda r: np.arcsin(1 / (1 + r * na**2 / mu)) + np.arcsin(1 / (1 + r * nb**2 / mu))
    # periapsis from the mean speed; exact for an unpowered flyby
    rp = mu / (na * nb) * (1 / np.sin(np.maximum(turn, 1e-6) / 2) - 1)
    if exact:
        lo, hi = np.full_like(rp, rmin), np.maximum(rp * 10, 10 * rmin)
        for _ in range(60):
            mid = np.sqrt(lo * hi)
            big = f(mid) > turn
            lo, hi = np.where(big, mid, lo), np.where(big, hi, mid)
        rp = np.sqrt(lo * hi)
    short = np.maximum(0, turn - f(rmin))          # turn the planet cannot supply
    r = np.maximum(rp, rmin)
    burn = np.abs(np.sqrt(na**2 + 2 * mu / r) - np.sqrt(nb**2 + 2 * mu / r))
    push = np.sqrt(np.maximum(0, na**2 + nb**2 - 2 * na * nb * np.cos(short)))
    return np.where(short > 0, push, burn), r


def search(route, grids, orbits=(None, None), sun_min=0.1, max_leg=None):
    """Cheapest cost by arrival date.  grids[k]: dates (s) at which route[k] may be visited.

    Returns cost (len(grids[-1]),) and dates (len(route), len(grids[-1])).
    One search serves every budget: read off the first date whose cost fits.
    """
    n = len(route)
    st = [state(b, g) for b, g in zip(route, grids)]
    back = []
    C = vin = None
    for k in range(n - 1):
        gi, gj = grids[k], grids[k + 1]
        tof = gj[None, :] - gi[:, None]
        r1 = np.broadcast_to(st[k][0][:, :, None], (3,) + tof.shape)
        r2 = np.broadcast_to(st[k + 1][0][:, None, :], (3,) + tof.shape)
        mask = tof > 5 * DAY
        if max_leg is not None:
            mask &= tof < max_leg[k]
        I, J = np.nonzero(mask)
        a, b, ok = lambert(r1[:, I, J], r2[:, I, J], tof[I, J], MU_SUN)
        ok &= min_sun_distance(r1[:, I, J], a, r2[:, I, J], b, MU_SUN) > sun_min * AU
        vo = np.full((3,) + tof.shape, np.nan)
        vi = np.full((3,) + tof.shape, np.nan)
        vo[:, I, J] = np.where(ok, a, np.nan)
        vi[:, I, J] = np.where(ok, b, np.nan)
        vo -= st[k][1][:, :, None]
        vi -= st[k + 1][1][:, None, :]
        if k == 0:
            C = end_cost(norm(vo), route[0], orbits[0])
            C = np.where(np.isfinite(C), C, np.inf)
        else:
            new = np.full(tof.shape, np.inf)
            arg = np.zeros(tof.shape, int)
            for j in range(len(gi)):              # j: date of this flyby
                src = np.nonzero(np.isfinite(C[:, j]))[0]
                dst = np.nonzero(np.isfinite(vo[0, j]))[0]
                if not len(src) or not len(dst):
                    continue
                f, _ = flyby_cost(vin[:, src, j][:, :, None], vo[:, j, dst][:, None, :], route[k])
                tot = C[src, j][:, None] + f
                m = np.argmin(tot, 0)
                new[j, dst] = tot[m, np.arange(len(dst))]
                arg[j, dst] = src[m]
            C = new
            back.append(arg)
        vin = vi
    end = end_cost(norm(vin), route[-1], orbits[1])
    tot = np.where(np.isfinite(end), C + end, np.inf)
    i = np.argmin(tot, 0)
    cost = tot[i, np.arange(tot.shape[1])]
    dates = np.zeros((n, len(grids[-1])))
    dates[-1] = grids[-1]
    dates[-2] = grids[-2][i]
    nxt, cur = np.arange(len(grids[-1])), i
    for k in range(n - 3, -1, -1):
        prev = back[k][cur, nxt]
        dates[k] = grids[k][prev]
        nxt, cur = cur, prev
    return cost, dates


def route_cost(route, dates, free=(), orbits=(None, None), sun_min=0.1, detail=False):
    """Cost of one fully specified route.

    free: deep-space burns as (leg index, date, position vector), in date order.
    """
    dates = np.asarray(dates, float)
    nodes = [(dates[k], k, None) for k in range(len(route))]
    nodes += [(t, None, np.asarray(x, float)) for _, t, x in free]
    nodes.sort(key=lambda z: z[0])
    if nodes[0][1] != 0 or nodes[-1][1] != len(route) - 1 or any(
            b[0] - a[0] < 0.05 * DAY for a, b in zip(nodes, nodes[1:])):
        return (1e9, None) if detail else 1e9
    total, parts, vprev = 0.0, [], None
    for i, (t, k, x) in enumerate(nodes):
        r, v = state(route[k], t) if k is not None else (x, None)
        if i + 1 < len(nodes):
            t2, k2, x2 = nodes[i + 1]
            r2 = state(route[k2], t2)[0] if k2 is not None else x2
            a, b, ok = lambert(r, r2, t2 - t, MU_SUN)
            if not ok or not np.isfinite(a).all():
                return (1e9, None) if detail else 1e9
            sun = min_sun_distance(r, a, r2, b, MU_SUN) / AU
            total += 1e6 * max(0.0, sun_min - sun)**1 if sun < sun_min else 0.0
        if k == 0:
            c = float(end_cost(norm(a - v), route[0], orbits[0])); rp = None
        elif k == len(route) - 1:
            c = float(end_cost(norm(vprev - v), route[-1], orbits[1])); rp = None
        elif k is not None:
            c, rp = flyby_cost(vprev - v, a - v, route[k], exact=True)
            c, rp = float(c), float(rp)
        else:
            c, rp = float(norm(a - vprev)), None
        total += c
        parts.append((t, route[k] if k is not None else "burn", c, rp))
        if i + 1 < len(nodes):
            vprev = b
    return (total, parts) if detail else total


def nelder_mead(f, x, step, iters=2000, tol=1e-9):
    n = len(x)
    S = [np.array(x, float)] + [np.array(x, float) + step[i] * np.eye(n)[i] for i in range(n)]
    F = [f(s) for s in S]
    for _ in range(iters):
        o = np.argsort(F)
        S, F = [S[i] for i in o], [F[i] for i in o]
        if F[-1] - F[0] < tol * (abs(F[0]) + 1e-12):
            break
        c = sum(S[:-1]) / n
        xr = 2 * c - S[-1]; fr = f(xr)
        if fr < F[0]:
            xe = 3 * c - 2 * S[-1]; fe = f(xe)
            S[-1], F[-1] = (xe, fe) if fe < fr else (xr, fr)
        elif fr < F[-2]:
            S[-1], F[-1] = xr, fr
        else:
            xc = 0.5 * (c + (xr if fr < F[-1] else S[-1])); fc = f(xc)
            if fc < min(fr, F[-1]):
                S[-1], F[-1] = xc, fc
            else:
                S = [S[0]] + [0.5 * (s + S[0]) for s in S[1:]]
                F = [F[0]] + [f(s) for s in S[1:]]
    i = int(np.argmin(F))
    return S[i], F[i]


def cheapest(route, dates, arrive, earliest, free=(), orbits=(None, None), sun_min=0.1,
             fixed_departure=False):
    """Least delta-v with the arrival date held at `arrive`; dates and free burns move."""
    k0 = 1 if fixed_departure else 0
    nd = len(route) - 1 - k0

    def unpack(z):
        d = np.concatenate([dates[:k0], np.asarray(z[:nd]) * DAY + earliest, [arrive]])
        fr = [(0, z[nd + 4 * m] * DAY + earliest, np.array(z[nd + 4 * m + 1:nd + 4 * m + 4]) * AU)
              for m in range(len(free))]
        return d, fr

    def f(z):
        d, fr = unpack(z)
        if d[0] < earliest - 1:
            return 1e9
        return route_cost(route, d, fr, orbits, sun_min)

    z = list((np.asarray(dates[k0:-1]) - earliest) / DAY)
    step = [3.0] * nd
    for _, t, x in free:
        z += [(t - earliest) / DAY] + list(np.asarray(x) / AU)
        step += [3.0, 0.02, 0.02, 0.02]
    if not z:
        return dates, free, f(z)
    best = f(z)
    for _ in range(12):                 # restarts: the simplex collapses in curved valleys
        z, c = nelder_mead(f, z, step, iters=250 * len(z))
        if best - c < 0.05:             # m/s
            best = min(best, c)
            break
        best = c
        step = [s * 0.5 for s in step]
    d, fr = unpack(z)
    return d, fr, best


def earliest_arrival(route, dates, budget, earliest, free=(), rounds=30, **kw):
    """Slide the arrival date down while the re-optimised cost still fits the budget."""
    dates = np.asarray(dates, float)
    d, fr, c = cheapest(route, dates, dates[-1], earliest, free, **kw)
    if c > budget:
        return None
    good, bad, step = (d, fr, c), None, 0.02 * (d[-1] - earliest)
    for _ in range(rounds):
        t = good[0][-1] - step if bad is None else 0.5 * (good[0][-1] + bad)
        if bad is not None and good[0][-1] - bad < 0.02 * DAY:
            break
        scale = (t - earliest) / (good[0][-1] - earliest)
        g = good[0].copy(); g[-1] = t
        if t <= g[-2]:
            bad = t; continue
        r = cheapest(route, g, t, earliest, good[1], **kw)
        if r[2] <= budget:
            good = r
        else:
            bad = t
    return good


POLE = np.array([0.0, -0.397777, 0.917482])


def midcourse_grid(org, dst, t0, budgets, horizon, orbits=(None, None), sun_min=0.1):
    """Coarse search for leaving at t0 with one burn on the way, often near the Sun.

    The burn is placed on a polar grid in the ecliptic.  Returns, per budget, the
    earliest hit as (arrival, burn date, burn position) or None.
    """
    r0, v0 = state(org, t0)
    e1 = r0 - POLE * (r0 @ POLE)
    e1 /= norm(e1)
    e2 = np.cross(POLE, e1)
    ang = np.radians(np.arange(40, 330, 10.0))
    rad = np.array([1.05 * sun_min, 0.2, 0.4, 0.7, 1.1]) * AU
    tb = np.geomspace(15, 260, 24) * DAY
    X = np.stack([e1[i] * np.cos(ang)[:, None, None] + e2[i] * np.sin(ang)[:, None, None]
                  for i in range(3)]) * rad[None, None, :, None]
    X = np.broadcast_to(X, (3, len(ang), len(rad), len(tb))).reshape(3, -1)
    TB = np.broadcast_to(tb, (len(ang), len(rad), len(tb))).reshape(-1)
    R0 = np.broadcast_to(r0[:, None], X.shape)
    a, b, ok = lambert(R0, X, TB, MU_SUN)
    ok &= min_sun_distance(R0, a, X, b, MU_SUN) > 0.99 * sun_min * AU
    c1 = end_cost(norm(a - v0[:, None]), org, orbits[0])
    keep = ok & (c1 < 1.05 * max(budgets))
    X, TB, b, c1 = X[:, keep], TB[keep], b[:, keep], c1[keep]
    out = [None] * len(budgets)
    for T in np.geomspace(30, horizon / DAY, 110) * DAY:
        rt, vt = state(dst, t0 + T)
        m = T - TB > 5 * DAY
        if not m.any():
            continue
        Rt = np.broadcast_to(rt[:, None], X[:, m].shape)
        a2, b2, ok2 = lambert(X[:, m], Rt, T - TB[m], MU_SUN)
        s2 = min_sun_distance(X[:, m], a2, Rt, b2, MU_SUN)
        c = c1[m] + norm(a2 - b[:, m]) + end_cost(norm(b2 - vt[:, None]), dst, orbits[1])
        c = np.where(ok2 & (s2 > 0.99 * sun_min * AU), c, np.inf)
        i = int(np.argmin(c))
        for j, B in enumerate(budgets):
            if out[j] is None and c[i] <= 1.03 * B:
                out[j] = (t0 + T, t0 + TB[m][i], X[:, m][:, i])
        if all(o is not None for o in out):
            break
    return out


def midcourse(org, dst, t0, budget, horizon, wait=True, **kw):
    """Earliest arrival with one burn on the way; None if the budget cannot do it."""
    g = midcourse_grid(org, dst, t0, [budget], horizon, **kw)[0]
    if g is None:
        return None
    for f in (1.0, 1.05, 1.12, 1.25):
        r = earliest_arrival([org, dst], [t0, t0 + (g[0] - t0) * f], budget, t0,
                             [(0, g[1], g[2])], fixed_departure=not wait, **kw)
        if r:
            return r
    return None


def best_on_route(route, start, budget, window, horizon, steps=(8.0, 12.0), tries=4, **kw):
    """Grid search plus refinement for one flyby route, departing within `window` of start."""
    n = len(route)
    # each flyby may fall anywhere up to its share of the horizon; arrival anywhere
    grids = [start + np.arange(0, window, steps[0] * DAY)]
    for k in range(1, n):
        top = horizon if k == n - 1 else window + (horizon - window) * k / (n - 1)
        grids.append(start + np.arange(steps[1] * DAY, top, steps[1] * DAY))
    cost, dates = search(route, grids, **kw)
    first = np.nonzero(cost <= budget + 400.0)[0]
    if not len(first):
        return None
    sure = np.nonzero(cost <= budget)[0]
    last = sure[0] if len(sure) else first[-1]
    span = first[first <= last]
    for i in span[np.unique(np.linspace(0, len(span) - 1, tries).astype(int))]:
        r = earliest_arrival(route, dates[:, i], budget, start, **kw)
        if r:
            return r
    return None
