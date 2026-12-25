//! Finite-thrust, relativistic, minimum-time rendezvous, by indirect single shooting.
//!
//! The method is the one in prototype/thrust.py.  State: r, u (u = gamma v), costates p (position) and
//! q (velocity), delta-v used, ship time.  Thrust gives constant proper acceleration along the
//! optimal direction.  With W = sqrt(q.q + (q.u)^2/c^2), the ship thrusts while W > 1, so W = 1
//! marks both switches of burn, coast, burn.
use crate::bodies::{Sky, AU, C, DAY, MU_SUN};
use crate::lambert::{lambert, min_sun_distance};
use crate::stop::Stop;
use crate::vector::{geomspace, linspace, solve_linear, vec3, Vec3};

/// About 330 years; the position tables end in 2470.
pub const LONGEST: f64 = 120000.0 * DAY;
/// Smallest coast as a share of the trip, the time to turn the ship over.
const FLIP: f64 = 0.01;
/// Integration steps in each burn and in the coast.
pub const BURN_STEPS: usize = 40;
pub const COAST_STEPS: usize = 300;

#[derive(Clone, Copy)]
pub struct Flight {
    pub r: Vec3,
    pub u: Vec3,
    p: Vec3,
    q: Vec3,
    pub dv: f64,
    pub ship: f64,
}

impl Flight {
    pub fn coasting(r: Vec3, u: Vec3) -> Flight {
        Flight { r, u, p: Vec3::ZERO, q: Vec3::ZERO, dv: 0.0, ship: 0.0 }
    }

    fn after(&self, h: f64, rate: &Flight) -> Flight {
        Flight {
            r: self.r + rate.r * h,
            u: self.u + rate.u * h,
            p: self.p + rate.p * h,
            q: self.q + rate.q * h,
            dv: self.dv + rate.dv * h,
            ship: self.ship + rate.ship * h,
        }
    }

    fn switch(&self, c: f64) -> f64 {
        let qu = self.q.dot(self.u);
        (self.q.dot(self.q) + qu * qu / (c * c)).sqrt()
    }

    /// Rates of change.  Accelerations are scaled so that thrust is 1.
    fn rate(&self, thrusting: bool, mu: f64, c: f64) -> Flight {
        let Flight { r, u, p, q, .. } = *self;
        let c2 = c * c;
        let g2 = 1.0 + u.dot(u) / c2;
        let g = g2.sqrt();
        let r2 = r.dot(r);
        let k = mu / (r2 * r2.sqrt());
        let (pu, qu) = (p.dot(u), q.dot(u));
        let mut d = Flight {
            r: u / g,
            u: r * -k,
            p: (q - r * (3.0 * r.dot(q) / r2)) * k,
            q: u * (pu / (c2 * g * g2)) - p / g,
            dv: 0.0,
            ship: 1.0 / g,
        };
        if thrusting {
            let w = (q.dot(q) + qu * qu / c2).sqrt();
            d.u = d.u + (q + u * (qu / c2)) / (g * w);
            d.q = d.q - (q * (qu / (c2 * w * g)) - u * ((w - 1.0) / (c2 * g * g2)));
            d.dv = 1.0 / g;
        }
        d
    }

    /// Flies for `time` in steps of the given shares of it, showing each point to `keep`.
    pub fn fly(self, time: f64, steps: &[f64], thrusting: bool, mu: f64, c: f64, mut keep: impl FnMut(&Flight)) -> Flight {
        let mut x = self;
        for share in steps {
            let h = time * *share;
            let k1 = x.rate(thrusting, mu, c);
            let k2 = x.after(h / 2.0, &k1).rate(thrusting, mu, c);
            let k3 = x.after(h / 2.0, &k2).rate(thrusting, mu, c);
            let k4 = x.after(h, &k3).rate(thrusting, mu, c);
            x = x.after(h / 6.0, &k1).after(h / 3.0, &k2).after(h / 3.0, &k3).after(h / 6.0, &k4);
            keep(&x);
        }
        x
    }
}

/// The fast model: each burn replaced by an impulse at its effective instant.
///
/// A burn to rapidity phi at proper acceleration A lags an instant jump by (c/A) tanh(phi/2), so the
/// arc between the two instants is a plain Lambert arc lasting `eff`.  Delta-v is rapidity times c.
#[derive(Clone, Copy)]
pub struct Seed {
    pub eff: f64,
    pub tof: f64,
    pub dv1: f64,
    pub dv2: f64,
    pub coast: f64,
    /// Burn times, s
    pub b1: f64,
    pub b2: f64,
    e1: Vec3,
    e2: Vec3,
    pub w1: Vec3,
    pub r1: Vec3,
    sun: f64,
}

/// Where and when a trip goes, and what the ship can do.
#[derive(Clone, Copy)]
pub struct Task {
    pub origin: usize,
    pub destination: usize,
    pub t0: f64,
    pub accel: f64,
    pub budget: f64,
    /// Keep-out distance from the Sun, AU
    pub sun_min: f64,
}

fn fast_model(sky: &Sky, task: &Task, eff: f64, retro: bool) -> Option<Seed> {
    let a = task.accel;
    let mut lag1 = 0.0;
    let mut out = None;
    for _ in 0..4 {
        let (r1, v1) = sky.state(task.origin, task.t0 + lag1);
        let (r2, v2) = sky.state(task.destination, task.t0 + lag1 + eff);
        let (w1, w2) = lambert(r1, r2, eff, MU_SUN, retro)?;
        let (e1, e2) = (w1 - v1, v2 - w2);
        let (n1, n2) = (e1.norm(), e2.norm());
        let kick = |n: f64| C * (n / C).min(0.9999).atanh();
        let (dv1, dv2) = (kick(n1), kick(n2));
        lag1 = (C / a * (dv1 / C / 2.0).tanh()).min(eff);
        if !(n1 < 0.9999 * C && n2 < 0.9999 * C) {
            // too fast for this lag, though the next pass may find a slower arc
            out = None;
            continue;
        }
        let lag2 = C / a * (dv2 / C / 2.0).tanh();
        let (b1, b2) = (C / a * (dv1 / C).sinh(), C / a * (dv2 / C).sinh());
        let tof = eff + lag1 + lag2;
        out = Some(Seed {
            eff, tof, dv1, dv2, coast: tof - b1 - b2, b1, b2, e1: e1 / n1, e2: e2 / n2, w1, r1,
            sun: min_sun_distance(r1, w1, r2, w2, MU_SUN),
        });
    }
    out
}

/// Shortest trip whose fast-model cost fits the budget.  It also covers a trip limited by acceleration,
/// where the coast shrinks to its floor first.
fn seed(sky: &Sky, task: &Task, sun_min: f64) -> Option<Seed> {
    let (r1, r2) = (sky.place(task.origin, task.t0), sky.place(task.destination, task.t0));
    let d = (r2 - r1).norm();
    let low = 0.3 * (d / task.accel + (d / C) * (d / C)).sqrt();
    let mean = 0.5 * (r2.norm() + r1.norm());
    let high = (4.0 * std::f64::consts::PI * (mean * mean * mean / MU_SUN).sqrt()).min(LONGEST);
    let mut best: Option<Seed> = None;
    for retro in [false, true] {
        let mut grid = geomspace(low, high, 600);
        let mut found = None;
        for _ in 0..6 {
            found = None;
            let mut at = 0;
            for (i, &eff) in grid.iter().enumerate() {
                let Some(m) = fast_model(sky, task, eff, retro) else { continue };
                let fits = m.dv1 + m.dv2 <= task.budget && m.coast >= FLIP * m.tof && m.sun >= sun_min * AU;
                if fits && found.is_none_or(|b: Seed| m.tof < b.tof) {
                    found = Some(m);
                    at = i;
                }
            }
            if found.is_none() {
                break;
            }
            grid = linspace(grid[at.saturating_sub(1)], grid[(at + 1).min(grid.len() - 1)], 17);
        }
        if let Some(m) = found {
            if best.is_none_or(|b| m.tof < b.tof) {
                best = Some(m);
            }
        }
    }
    best
}

/// Step shares for a coast, spaced as r^1.5 along the orbit from (r, v).
pub fn coast_grid(r: Vec3, v: Vec3, time: f64, n: usize, mu: f64) -> Vec<f64> {
    let rate = |r: Vec3, v: Vec3| {
        let r2 = r.dot(r);
        let w = r2.powf(0.75);
        (v * w, r * (-mu / (r2 * r2.sqrt()) * w), w)
    };
    let ds = (0.05 / mu.sqrt()).min(0.1 * time / r.dot(r).powf(0.75));
    let (mut r, mut v, mut t) = (r, v, 0.0);
    let mut times = vec![0.0];
    while t < time && times.len() <= 20000 {
        let k1 = rate(r, v);
        let k2 = rate(r + k1.0 * (ds / 2.0), v + k1.1 * (ds / 2.0));
        let k3 = rate(r + k2.0 * (ds / 2.0), v + k2.1 * (ds / 2.0));
        let k4 = rate(r + k3.0 * ds, v + k3.1 * ds);
        r = r + (k1.0 + k2.0 * 2.0 + k3.0 * 2.0 + k4.0) * (ds / 6.0);
        v = v + (k1.1 + k2.1 * 2.0 + k3.1 * 2.0 + k4.1) * (ds / 6.0);
        t += (k1.2 + 2.0 * k2.2 + 2.0 * k3.2 + k4.2) * (ds / 6.0);
        times.push(t);
    }
    if times.len() < 2 {
        return vec![1.0 / n as f64; n];
    }
    let last = times.len() - 1;
    let end = last as f64 - (times[last] - time) / (times[last] - times[last - 1]);
    let at = |s: f64| {
        if !(s < last as f64) {
            return times[last];
        }
        let i = s.max(0.0) as usize;
        times[i] + (s - i as f64) * (times[i + 1] - times[i])
    };
    let grid: Vec<f64> = linspace(0.0, end, n + 1).into_iter().map(at).collect();
    (0..n).map(|i| (grid[i + 1] - grid[i]) / grid[n]).collect()
}

/// A direct trip that leaves at once.
pub struct Direct {
    pub seed: Seed,
    /// None if the refinement failed, so that only the seed stands.
    pub full: Option<Full>,
}

/// The refined optimum, in SI units.
pub struct Full {
    pub tof: f64,
    pub burn1: f64,
    pub coast: f64,
    pub burn2: f64,
    pub dv: f64,
    pub dv1: f64,
    pub ship_time: f64,
    pub accel_limited: bool,
    /// Above 1, another burn on the way would help.
    pub most_coast_switch: f64,
    /// After each step: position, gamma v, ship time
    pub path: Vec<(Vec3, Vec3, f64)>,
}

const UNKNOWNS: usize = 9;
type Unknowns = [f64; UNKNOWNS];

/// The boundary-value problem in units where the trip is about 1 long and thrust is 1.
struct Shooting<'a> {
    sky: &'a Sky,
    task: &'a Task,
    length: f64,
    speed: f64,
    time: f64,
    mu: f64,
    c: f64,
    budget: f64,
    start: Flight,
    burn: Vec<f64>,
    coast: Vec<f64>,
}

impl Shooting<'_> {
    /// How far the flight with these costates and phase lengths misses its conditions.
    fn miss(&self, z: &Unknowns, limited: bool, mut keep: impl FnMut(&Flight)) -> (Unknowns, Flight) {
        let (mu, c) = (self.mu, self.c);
        let start = Flight { p: vec3(z[0], z[1], z[2]), q: vec3(z[3], z[4], z[5]), ..self.start };
        let x1 = start.fly(z[6], &self.burn, true, mu, c, &mut keep);
        let x2 = x1.fly(z[7], &self.coast, false, mu, c, &mut keep);
        let x3 = x2.fly(z[8], &self.burn, true, mu, c, &mut keep);
        let total = z[6] + z[7] + z[8];
        let (r, v) = self.sky.state(self.task.destination, self.task.t0 + total * self.time);
        let dr = x3.r - r / self.length;
        let du = x3.u - v / (self.speed * (1.0 - v.dot(v) / (C * C)).sqrt());
        let scale = self.budget.min(1.0);
        let last = if limited { z[7] - FLIP * total } else { (x3.dv - self.budget) / scale };
        ([dr.x, dr.y, dr.z, du.x, du.y, du.z, x1.switch(c) - 1.0, x2.switch(c) - 1.0, last], x3)
    }

    /// Newton's method with step halving.  Returns the best point, where it ends and its largest miss.
    fn newton(&self, mut z: Unknowns, limited: bool, stop: &Stop) -> (Unknowns, Flight, f64) {
        let (mut f, mut end) = self.miss(&z, limited, |_| {});
        for _ in 0..40 {
            let err = largest(&f);
            if err < 1e-9 || !err.is_finite() || stop.asked() {
                break;
            }
            let mut slopes = [[0.0; UNKNOWNS]; UNKNOWNS];
            for i in 0..UNKNOWNS {
                let h = 1e-7 * z[i].abs().max(1e-3);
                let (mut up, mut down) = (z, z);
                up[i] += h;
                down[i] -= h;
                let (a, b) = (self.miss(&up, limited, |_| {}).0, self.miss(&down, limited, |_| {}).0);
                for k in 0..UNKNOWNS {
                    slopes[k][i] = (a[k] - b[k]) / (2.0 * h);
                }
            }
            let Some(step) = solve_linear(slopes, f) else { return (z, end, f64::INFINITY) };
            let mut share = 1.0;
            let mut better = None;
            while share > 1e-4 {
                let mut next = z;
                for i in 0..UNKNOWNS {
                    next[i] -= share * step[i];
                }
                if next[6] > 0.0 && next[7] > 0.0 && next[8] > 0.0 {
                    let (g, x) = self.miss(&next, limited, |_| {});
                    if largest(&g) < err * (1.0 - 0.1 * share) {
                        better = Some((next, g, x));
                        break;
                    }
                }
                share *= 0.5;
            }
            let Some(next) = better else { break };
            (z, f, end) = next;
        }
        (z, end, largest(&f))
    }
}

/// The largest size among the values, or infinity if one isn't finite.
fn largest(f: &Unknowns) -> f64 {
    f.iter().fold(0.0, |most: f64, v| if v.is_finite() { most.max(v.abs()) } else { f64::INFINITY })
}

/// The direct trip leaving at once: the fast model's answer, refined to a full finite-thrust optimum.
pub fn solve(sky: &Sky, task: &Task, stop: &Stop) -> Option<Direct> {
    let kept = seed(sky, task, task.sun_min);
    // A fast trip whose straight path merely grazes the keep-out sphere needs a small bend, not
    // another orbit.  Fly the unconstrained path; the trip says how close to the Sun it came.
    let free = seed(sky, task, 0.0);
    let seed = match (kept, free) {
        (kept, Some(f)) if f.tof < 30.0 * DAY && kept.is_none_or(|k| f.tof < 0.95 * k.tof) => f,
        (kept, _) => kept?,
    };
    Some(Direct { full: refine(sky, task, &seed, stop), seed })
}

fn refine(sky: &Sky, task: &Task, seed: &Seed, stop: &Stop) -> Option<Full> {
    let (r0, v0) = sky.state(task.origin, task.t0);
    let length = (sky.place(task.destination, task.t0 + seed.tof) - r0).norm();
    let time = (length / task.accel).sqrt();
    let speed = length / time;
    let (mu, c) = (MU_SUN / (length * speed * speed), C / speed);
    let budget = task.budget / speed;
    let (b1, b2) = ((seed.b1 / time).max(1e-9), (seed.b2 / time).max(1e-9));
    let tc = (seed.tof / time - b1 - b2).max(FLIP * seed.tof / time);

    // costates that point the primer along each burn, through the linear coast map
    let gam = 1.0 / (1.0 - seed.w1.dot(seed.w1) / (C * C)).sqrt();
    let after = Flight::coasting(seed.r1 / length, seed.w1 / speed * gam);
    let coast = coast_grid(after.r, after.u, tc, COAST_STEPS, mu);
    let mut slopes = [[0.0; 3]; 3];
    for (i, axis) in [vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0)].into_iter().enumerate() {
        let q = Flight { p: axis, ..after }.fly(tc, &coast, false, mu, c, |_| {}).q;
        (slopes[0][i], slopes[1][i], slopes[2][i]) = (q.x, q.y, q.z);
    }
    let q1 = seed.e1 / gam; // W = 1 at both ends of the coast
    let right = seed.e2 / gam - Flight { q: q1, ..after }.fly(tc, &coast, false, mu, c, |_| {}).q;
    let p = solve_linear(slopes, [right.x, right.y, right.z])?;
    let q = seed.e1 + vec3(p[0], p[1], p[2]) * (c * (seed.dv1 / C).tanh());
    let first = [p[0], p[1], p[2], q.x, q.y, q.z, b1, tc, b2];

    let u0 = v0 / (speed * (1.0 - v0.dot(v0) / (C * C)).sqrt());
    let shooting = Shooting {
        sky, task, length, speed, time, mu, c, budget, coast,
        start: Flight::coasting(r0 / length, u0),
        burn: vec![1.0 / BURN_STEPS as f64; BURN_STEPS],
    };
    let mut limited = seed.dv1 + seed.dv2 < task.budget * (1.0 - 1e-6) && seed.coast <= 1.05 * FLIP * seed.tof;
    let (mut z, mut end, mut err) = shooting.newton(first, limited, stop);
    if err < 1e-6 {
        // check the guess of what limits the trip against the answer
        let wrong = if limited { end.dv > budget * (1.0 + 1e-9) } else { z[7] < FLIP * (z[6] + z[7] + z[8]) };
        if wrong {
            limited = !limited;
            (z, end, err) = shooting.newton(z, limited, stop);
        }
    }
    if !(err < 1e-6) {
        return None;
    }
    let mut points = Vec::with_capacity(2 * BURN_STEPS + COAST_STEPS);
    shooting.miss(&z, limited, |x| points.push(*x));
    let coasting = &points[BURN_STEPS..BURN_STEPS + COAST_STEPS];
    Some(Full {
        tof: (z[6] + z[7] + z[8]) * time,
        burn1: z[6] * time,
        coast: z[7] * time,
        burn2: z[8] * time,
        dv: end.dv * speed,
        dv1: points[BURN_STEPS - 1].dv * speed,
        ship_time: end.ship * time,
        accel_limited: limited,
        most_coast_switch: coasting.iter().map(|x| x.switch(c)).fold(0.0, f64::max),
        path: points.iter().map(|x| (x.r * length, x.u * speed, x.ship * time)).collect(),
    })
}
