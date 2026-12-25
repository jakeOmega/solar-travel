"""Checks against outside references. Run: python -m pytest -q  (or python test_solver.py)"""
import numpy as np
from scipy.integrate import solve_ivp
import thrust
from assist import flyby_cost, norm, search, best_on_route
from ephem import AU, BODIES, C, DAY, G0, MU_SUN, date, state
from lambert import lambert
from thrust import solve

T0 = date(2026, 12, 24)


def test_lambert_against_numerical_orbits():
    rng = np.random.default_rng(1)
    for i in range(100):
        r1, r2 = rng.normal(size=3), rng.normal(size=3) * rng.uniform(.3, 5)
        T = 10**rng.uniform(-2, 1.5)
        a, b, ok = lambert(r1, r2, T, 1.0, retro=bool(i % 2))
        s = solve_ivp(lambda t, y: np.r_[y[3:], -y[:3] / np.linalg.norm(y[:3])**3], (0, T),
                      np.r_[r1, a], rtol=1e-11, atol=1e-12, method="DOP853")
        assert ok and np.linalg.norm(s.y[:3, -1] - r2) < 1e-7 * np.linalg.norm(r2)


def test_voyager_2_flybys():
    """Encounter dates alone must reproduce near-unpowered flybys at the real distances."""
    tour = [("earth", date(1977, 8, 20)), ("jupiter", date(1979, 7, 9, 22.5)),
            ("saturn", date(1981, 8, 26, 3.4)), ("uranus", date(1986, 1, 24, 18.0)),
            ("neptune", date(1989, 8, 25, 4.0))]
    real = {"jupiter": 7.217e8, "saturn": 1.61e8, "uranus": 1.07e8}
    S = [state(b, t) for b, t in tour]
    legs = [lambert(S[i][0], S[i + 1][0], tour[i + 1][1] - tour[i][1], MU_SUN) for i in range(4)]
    for i in (1, 2, 3):
        a, b = legs[i - 1][1] - S[i][1], legs[i][0] - S[i][1]
        rp = flyby_cost(a, b, tour[i][0], exact=True)[1]
        assert abs(norm(a) / norm(b) - 1) < 0.015
        assert abs(rp / real[tour[i][0]] - 1) < 0.05


def test_accel_limited_matches_closed_form_without_gravity():
    """Two fixed points at rest, no Sun: tof = 2 (c/A) sinh(acosh(1 + A d / 2 c^2))."""
    ends = {"earth": np.array([AU, 0, 0]), "neptune": np.array([0, 30 * AU, 0])}
    keep = thrust.state, thrust.MU_SUN
    thrust.state = lambda b, t: (np.multiply.outer(ends[b], np.ones(np.shape(t))),
                                 np.zeros((3,) + np.shape(t)))
    thrust.MU_SUN = 1e15             # too weak to matter; exactly 0 has no Lambert arc
    try:
        d = np.linalg.norm(ends["neptune"] - ends["earth"])
        for g in (3, 100, 1000):
            A = g * G0
            s = solve("earth", "neptune", 0.0, A, 1e9, sun_min=0.0, flip=0.01)
            exact = 2 * C / A * np.sinh(np.arccosh(1 + A * d / 2 / C**2))
            assert s["converged"] and 0 <= s["tof"] / exact - 1 < 2e-4   # 1% coast costs 5e-5
            B = 0.4 * 2 * C * np.arccosh(1 + A * d / 2 / C**2)
            s = solve("earth", "neptune", 0.0, A, B, sun_min=0.0)
            ph = B / 2 / C
            burn = C / A * np.sinh(ph)
            x = C**2 / A * (np.cosh(ph) - 1)
            exact = 2 * burn + (d - 2 * x) / (C * np.tanh(ph))
            assert s["converged"] and abs(s["tof"] / exact - 1) < 1e-6
    finally:
        thrust.state, thrust.MU_SUN = keep


def test_solution_reintegrates_independently():
    """Fly the answer with a different integrator, code and units (metres, seconds)."""
    for dst, g, B, isp, wait, tol in (
            ("neptune", 3, 1e7, np.inf, None, 2e-7), ("jupiter", 1000, 1e8, np.inf, None, 2e-7),
            ("mars", 0.1, 1e5, np.inf, None, 2e-7), ("mars", 0.1, 8e3, 900, 900 * DAY, 2e-7),
            ("neptune", 0.02, 3e7, 1e6, None, 5e-6), ("mars", 1e-4, 1.9e4, 5000, None, 5e-6)):
        A, ve = g * G0, isp * G0
        s = solve("earth", dst, T0, A, B, ve=ve, wait=wait)
        assert s["converged"]
        t1 = T0 + s["delay"]
        L, V, T = s["scale"]
        r, v = state("earth", t1)
        u = v / np.sqrt(1 - v @ v / C**2)
        p0, q0, m0 = s["costate0"]
        y = np.concatenate([r, u, p0 / T, q0, [0.0, m0]])

        g0 = A

        def f(t, y, on):
            r, u, p, q = y[:3], y[3:6], y[6:9], y[9:12]
            A = g0 * np.exp(y[12] / ve)      # constant thrust on a ship that gets lighter
            g = np.sqrt(1 + u @ u / C**2)
            R = np.linalg.norm(r)
            W = np.sqrt(q @ q + (q @ u)**2 / C**2)
            n = q / g + (1 - 1 / g) * u * (u @ q) / max(u @ u, 1e-30)   # rest-frame direction
            n = n / np.linalg.norm(n)
            thr = on * A * (n / g + (1 - 1 / g) * u * (u @ n) / max(u @ u, 1e-30))
            du = -MU_SUN * r / R**3 + thr
            dp = MU_SUN * (q / R**3 - 3 * r * (r @ q) / R**5)
            # gradient of p.v + thrust term in u, by central difference
            def h(w):
                gg = np.sqrt(1 + w @ w / C**2)
                return p @ w / gg + on * A * (np.sqrt(q @ q + (q @ w)**2 / C**2) - y[13]) / gg
            e = 1e4
            dq = -np.array([(h(u + e * k) - h(u - e * k)) / (2 * e) for k in np.eye(3)])
            return np.concatenate([u / g, du, dp, dq, [on * A / g, on * A / g * (W - y[13]) / ve]])

        t = 0.0
        for on, dur in ((1, s["burn1"]), (0, s["coast"]), (1, s["burn2"])):
            k = solve_ivp(f, (t, t + dur), y, args=(on,), rtol=1e-10, method="DOP853",
                          atol=np.r_[[1.0] * 3, [1e-6] * 3, [1e-20] * 3, [1e-13] * 3, 1e-6, 1e-13])
            t, y = t + dur, k.y[:, -1]
        rt, vt = state(dst, t1 + s["tof"])
        miss, dv = np.linalg.norm(y[:3] - rt), np.linalg.norm(y[3:6] / np.sqrt(1 + y[3:6] @ y[3:6] / C**2) - vt)
        print(dst, "miss %.1f km, %.3f m/s of %.0f km/s" % (miss / 1e3, dv, s["dv"] / 1e3))
        assert miss < tol * L and dv < 1e-5 * s["dv"] and abs(y[12] / s["dv"] - 1) < 1e-6


def test_falling_mass_without_gravity():
    """Burn times and distances against the rocket equation, integrated step by step."""
    for phi, A, isp in ((0.5, 30.0, 2e7), (1e-3, 0.01, 3e4), (3e-5, 1.0, 450)):
        ve = isp * G0
        w = np.linspace(0, phi, 200001)
        a = A * np.exp(w * C / ve)
        mid = lambda y: (0.5 * (y[1:] + y[:-1]) * np.diff(w)).sum()
        for (t, x), v in ((thrust.burn_up(phi, A, ve), w), (thrust.burn_down(phi, A, ve), phi - w)):
            assert abs(t / mid(C / a * np.cosh(v)) - 1) < 1e-6
            assert abs(x / mid(C * C / a * np.sinh(v)) - 1) < 1e-6


def test_regimes_join():
    A = 3 * G0
    cap = solve("earth", "jupiter", T0, A, 1e9)
    below = solve("earth", "jupiter", T0, A, 0.98 * cap["dv"])
    assert cap["regime"] == "acceleration-limited" and below["regime"] == "burn-coast-burn"
    assert 0 < below["tof"] / cap["tof"] - 1 < 2e-3
    tofs = [solve("earth", "jupiter", T0, A, b * 1e3)["tof"] for b in (30, 50, 100, 300, 1e3, 3e3, 8e3)]
    assert all(a > b for a, b in zip(tofs, tofs[1:]))


def test_earth_mars_window():
    g = [T0 + np.arange(0, 900, 5) * DAY, T0 + np.arange(5, 1300, 5) * DAY]
    c, d = search(["earth", "mars"], g)
    assert 5.4e3 < c.min() < 6.2e3          # ideal Hohmann transfer is 5.6 km/s


def test_jupiter_flyby_opens_saturn():
    kw = dict(start=T0, budget=14e3, window=800 * DAY, horizon=14 * 365 * DAY, steps=(10, 20))
    assert best_on_route(["earth", "saturn"], **kw) is None
    r = best_on_route(["earth", "jupiter", "saturn"], **kw)
    assert r is not None and r[2] <= 14e3


def test_plan_finds_the_cheap_mars_window():
    from plan import plan
    best = plan("earth", "mars", T0, 6e3, 3 * G0)[0]
    assert best["kind"] == "wait, then direct" and 690 * DAY < best["depart"] - T0 < 740 * DAY


def test_plan_keeps_a_much_faster_path_on_the_same_date():
    """The full solve misses the quick path here, and the instant-burn search finds it."""
    from plan import plan
    r = plan("mercury", "venus", date(2026, 12, 25), 1e5, 3 * G0)
    assert r[0]["arrive"] - date(2026, 12, 25) < 40 * DAY


def test_instant_burns_never_beat_the_acceleration_limit():
    """Burns fill this trip, so the instant-burn search must not offer its 12 day one."""
    from plan import plan
    A = 0.05 * G0
    r = plan("earth", "neptune", T0, 1e8, A)
    d = np.linalg.norm(state("neptune", T0)[0] - state("earth", T0)[0])
    assert r and all(f["arrive"] - T0 > 0.98 * 2 * np.sqrt(d / A) for f in r)


def test_small_bodies():
    """Distances from the Sun that do not come from the orbits used to build the table."""
    dist = lambda b, t: norm(state(b, t)[0]) / AU
    t = T0 + np.arange(-70, 200, 0.25) * 365.25 * DAY
    # Dawn reached Vesta in July 2011 and Ceres in March 2015: aphelion and near aphelion
    assert abs(dist("ceres", date(2015, 3, 6)) - 2.86) < 0.03
    # perihelion passages: Sedna 2076, Haumea 2133
    y = 2000 + t / DAY / 365.25
    assert abs(y[dist("sedna", t).argmin()] - 2076) < 1.5 and abs(dist("sedna", t).min() - 76.2) < 0.4
    assert abs(y[dist("haumea", t).argmin()] - 2133) < 2
    # velocity is the slope of position
    for b in ("vesta", "eris"):
        h = 3600.0
        v = (state(b, T0 + h)[0] - state(b, T0 - h)[0]) / (2 * h)
        assert norm(v - state(b, T0)[1]) < 0.01
    assert np.isnan(state("eris", date(2500, 1, 1))[0]).all()


if __name__ == "__main__":
    import sys, time
    for k, f in list(globals().items()):
        if k.startswith("test_") and (not sys.argv[1:] or any(a in k for a in sys.argv[1:])):
            t = time.time(); f(); print("ok  %-55s %.1fs" % (k, time.time() - t), flush=True)
