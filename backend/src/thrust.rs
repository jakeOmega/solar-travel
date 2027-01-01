//! Finite-thrust, relativistic, minimum-time rendezvous, by indirect single shooting.
//!
//! The method is the one in prototype/thrust.py.  State: r, u (u = gamma v), costates p (position) and
//! q (velocity), delta-v used, ship time, budget multiplier m.  Thrust gives proper acceleration
//! A exp(dv / ve) along the optimal direction: the thrust is constant and the ship gets lighter, with
//! exhaust speed ve.  An infinite ve is constant acceleration.
//!
//! With W = sqrt(q.q + (q.u)^2/c^2), the ship thrusts while W > m, so W = m marks both switches of
//! burn, coast, burn.  When the budget is not used up, the engine runs except for the shortest
//! allowed coast: then W is equal at both switches and m ends at 0.  The costates and m share an
//! arbitrary scale, fixed by their starting size, which keeps Newton's method well scaled.
//!
//! A ship that doesn't stop has no use for a change of speed at the end, so q ends at 0 there and the second burn
//! is gone.  Its phase stays, with next to no length, so that the unknowns are the same.
use crate::bodies::{is_star, Sky, AU, DAY, MU_SUN, YEAR};
use crate::far;
use crate::lambert::{lambert, min_sun_distance};
use crate::stop::Stop;
use crate::vector::{geomspace, linspace, solve_linear, vec3, Vec3};

/// About 330 years; the position tables end in 2470.
pub const LONGEST: f64 = 120000.0 * DAY;
/// The same for a trip to or from a star.  Stars don't move in straight lines for much longer.
pub const LONGEST_FAR: f64 = 100000.0 * YEAR;
/// Smallest coast as a share of the trip, the time to turn the ship over.
pub const FLIP: f64 = 0.01;
/// Integration steps in the coast.
pub const COAST_STEPS: usize = 300;

/// What a flight needs to know, in its own units.
#[derive(Clone, Copy)]
pub struct Setting {
    pub mu: f64,
    pub c: f64,
    /// One over the exhaust speed
    pub lighter: f64,
    /// Where the Sun is, which is the origin except while looking for a way around it
    pub sun: Vec3,
}

#[derive(Clone, Copy)]
pub struct Flight {
    pub r: Vec3,
    pub u: Vec3,
    pub p: Vec3,
    pub q: Vec3,
    pub dv: f64,
    pub ship: f64,
    pub m: f64,
}

impl Flight {
    pub fn coasting(r: Vec3, u: Vec3) -> Flight {
        Flight { r, u, p: Vec3::ZERO, q: Vec3::ZERO, dv: 0.0, ship: 0.0, m: 0.0 }
    }

    fn after(&self, h: f64, rate: &Flight) -> Flight {
        Flight {
            r: self.r + rate.r * h,
            u: self.u + rate.u * h,
            p: self.p + rate.p * h,
            q: self.q + rate.q * h,
            dv: self.dv + rate.dv * h,
            ship: self.ship + rate.ship * h,
            m: self.m + rate.m * h,
        }
    }

    pub fn switch(&self, c: f64) -> f64 {
        let qu = self.q.dot(self.u);
        (self.q.dot(self.q) + qu * qu / (c * c)).sqrt()
    }

    /// Rates of change.  `power` is the acceleration of the full ship, 0 for a coast.
    fn rate(&self, power: f64, on: &Setting) -> Flight {
        let Flight { u, p, q, .. } = *self;
        let r = self.r - on.sun;
        let c2 = on.c * on.c;
        let g2 = 1.0 + u.dot(u) / c2;
        let g = g2.sqrt();
        let r2 = r.dot(r);
        let k = on.mu / (r2 * r2.sqrt());
        let (pu, qu) = (p.dot(u), q.dot(u));
        let mut d = Flight {
            r: u / g,
            u: r * -k,
            p: (q - r * (3.0 * r.dot(q) / r2)) * k,
            q: u * (pu / (c2 * g * g2)) - p / g,
            dv: 0.0,
            ship: 1.0 / g,
            m: 0.0,
        };
        if power > 0.0 {
            let a = power * (on.lighter * self.dv).min(60.0).exp();
            let w = (q.dot(q) + qu * qu / c2).sqrt();
            d.u = d.u + (q + u * (qu / c2)) * (a / (g * w));
            d.q = d.q - (q * (qu / (c2 * w * g)) - u * ((w - self.m) / (c2 * g * g2))) * a;
            d.dv = a / g;
            d.m = a / g * on.lighter * (w - self.m);
        }
        d
    }

    /// Flies for `time` in steps of the given shares of it, showing each point to `keep`.
    pub fn fly(self, time: f64, steps: &[f64], power: f64, on: &Setting, mut keep: impl FnMut(&Flight)) -> Flight {
        let mut x = self;
        for share in steps {
            let h = time * *share;
            let k1 = x.rate(power, on);
            let k2 = x.after(h / 2.0, &k1).rate(power, on);
            let k3 = x.after(h / 2.0, &k2).rate(power, on);
            let k4 = x.after(h, &k3).rate(power, on);
            x = x.after(h / 6.0, &k1).after(h / 3.0, &k2).after(h / 3.0, &k3).after(h / 6.0, &k4);
            keep(&x);
        }
        x
    }
}

impl Flight {
    /// The costate p with which q goes from one value to another along a coast.
    pub fn primer(self, from: Vec3, to: Vec3, time: f64, steps: &[f64], on: &Setting) -> Option<Vec3> {
        let across = |x: Flight| x.fly(time, steps, 0.0, on, |_| {}).q;
        let mut slopes = [[0.0; 3]; 3];
        for (i, axis) in [vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0)].into_iter().enumerate() {
            let q = across(Flight { p: axis, ..self });
            (slopes[0][i], slopes[1][i], slopes[2][i]) = (q.x, q.y, q.z);
        }
        let right = to - across(Flight { q: from, ..self });
        let p = solve_linear(slopes, [right.x, right.y, right.z])?;
        Some(vec3(p[0], p[1], p[2]))
    }
}

/// Integral of exp(-a y) for y from 0 to x.
fn grow(a: f64, x: f64) -> f64 {
    if (a * x).abs() < 1e-12 { x } else { -(-a * x).exp_m1() / a }
}

/// Time and distance of a burn from rest to a rapidity, starting at acceleration `a`.
pub fn burn_up(rapidity: f64, a: f64, exhaust: f64, c: f64) -> (f64, f64) {
    let k = c / exhaust;
    let (p, m) = (grow(k - 1.0, rapidity), grow(k + 1.0, rapidity));
    (c / a * 0.5 * (p + m), c * c / a * 0.5 * (p - m))
}

/// The same from a rapidity to rest.
pub fn burn_down(rapidity: f64, a: f64, exhaust: f64, c: f64) -> (f64, f64) {
    let k = c / exhaust;
    let (p, m) = (rapidity.exp() * grow(k + 1.0, rapidity), (-rapidity).exp() * grow(k - 1.0, rapidity));
    (c / a * 0.5 * (p + m), c * c / a * 0.5 * (p - m))
}

/// The fast model: each burn replaced by an impulse at its effective instant.
///
/// A burn taking time t and covering distance x lags an instant jump to its final speed v by t - x / v,
/// so the arc between the two instants is a plain Lambert arc lasting `eff`.  Delta-v is rapidity times c.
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
    /// How far the first burn's effective instant is behind departure, s
    pub lag1: f64,
    e1: Vec3,
    e2: Vec3,
    pub w1: Vec3,
    /// Velocity at the end of the arc
    pub w2: Vec3,
    pub r1: Vec3,
    pub sun: f64,
}

/// Where and when a trip goes, and what the ship can do.
#[derive(Clone, Copy)]
pub struct Task {
    pub origin: usize,
    pub destination: usize,
    pub t0: f64,
    /// Acceleration at departure
    pub accel: f64,
    /// Exhaust speed, which makes the acceleration rise as the ship gets lighter.  Infinite if it stays.
    pub exhaust: f64,
    pub budget: f64,
    /// Light speed: more than the real one in the scaled world of moons.rs
    pub c: f64,
    /// Keep-out distance from the Sun, AU
    pub sun_min: f64,
    /// It matches the destination's motion on arrival.  Otherwise it only has to get there, at any speed.
    pub stops: bool,
}

impl Task {
    /// To or from a star
    pub fn interstellar(&self) -> bool {
        is_star(self.origin) || is_star(self.destination)
    }

    /// The destination, if the ship doesn't stop there
    pub fn passes(&self) -> Option<usize> {
        (!self.stops).then_some(self.destination)
    }

    /// Longest trip to look for, s
    pub fn longest(&self) -> f64 {
        if self.interstellar() { LONGEST_FAR } else { LONGEST }
    }
}

/// How a coasting arc goes.
#[derive(Clone, Copy, PartialEq)]
enum Way {
    /// With the planets around the Sun
    Forward,
    Backward,
    /// As if the Sun had no pull
    Straight,
}

/// `start`: position and velocity to leave from, if not the origin's
fn fast_model(sky: &Sky, task: &Task, start: Option<(Vec3, Vec3)>, eff: f64, way: Way) -> Option<Seed> {
    let a = task.accel;
    let mut lag1 = 0.0;
    let mut out = None;
    for _ in 0..4 {
        let (r1, v1) = match start {
            Some((r, v)) => (r + v * lag1, v),
            None => sky.state(task.origin, task.t0 + lag1),
        };
        let (r2, v2) = sky.state(task.destination, task.t0 + lag1 + eff);
        let (w1, w2) = match way {
            Way::Straight => ((r2 - r1) / eff, (r2 - r1) / eff),
            _ => lambert(r1, r2, eff, MU_SUN, way == Way::Backward)?,
        };
        let (e1, e2) = (w1 - v1, if task.stops { v2 - w2 } else { Vec3::ZERO });
        let (n1, n2) = (e1.norm(), e2.norm());
        let kick = |n: f64| task.c * (n / task.c).min(0.9999).atanh();
        let (dv1, dv2) = (kick(n1), kick(n2));
        let (b1, x1) = burn_up(dv1 / task.c, a, task.exhaust, task.c);
        let (b2, x2) = burn_down(dv2 / task.c, a * (dv1 / task.exhaust).min(600.0).exp(), task.exhaust, task.c);
        lag1 = (b1 - x1 / (task.c * (dv1 / task.c).tanh()).max(1e-9)).min(eff);
        if !(n1 < 0.9999 * task.c && n2 < 0.9999 * task.c) {
            // too fast for this lag, though the next pass may find a slower arc
            out = None;
            continue;
        }
        let lag2 = b2 - x2 / (task.c * (dv2 / task.c).tanh()).max(1e-9);
        let tof = eff + lag1 + lag2;
        out = Some(Seed {
            eff, tof, dv1, dv2, coast: tof - b1 - b2, b1, b2, lag1, e1: e1 / n1, e2: if task.stops { e2 / n2 } else { e2 }, w1, w2, r1,
            sun: min_sun_distance(r1, w1, r2, w2, MU_SUN),
        });
    }
    out
}

/// Shortest trip whose fast-model cost fits the budget.  It also covers a trip limited by acceleration,
/// where the coast shrinks to its floor first.  `points`: trip times tried at first, normally 600.
pub fn seed(sky: &Sky, task: &Task, sun_min: f64, points: usize) -> Option<Seed> {
    seed_among(sky, task, None, sun_min, points, &[Way::Forward, Way::Backward])
}

impl Seed {
    /// The fast model without the Sun's pull, from a place and velocity in open space at the task's date.
    pub fn free(sky: &Sky, task: &Task, r: Vec3, v: Vec3) -> Option<Seed> {
        seed_among(sky, task, Some((r, v)), 0.0, 600, &[Way::Straight])
    }

    /// Directions of the two burns
    pub fn pushes(&self) -> (Vec3, Vec3) {
        (self.e1, self.e2)
    }
}

fn seed_among(
    sky: &Sky, task: &Task, start: Option<(Vec3, Vec3)>, sun_min: f64, points: usize, ways: &[Way],
) -> Option<Seed> {
    let (r1, r2) = (start.map_or_else(|| sky.place(task.origin, task.t0), |s| s.0), sky.place(task.destination, task.t0));
    let d = (r2 - r1).norm();
    let low = 0.3 * (d / (task.accel * (task.budget / task.exhaust).min(600.0).exp()) + (d / task.c) * (d / task.c)).sqrt();
    let mean = 0.5 * (r2.norm() + r1.norm());
    let high = (4.0 * std::f64::consts::PI * (mean * mean * mean / MU_SUN).sqrt()).min(task.longest());
    let mut best: Option<Seed> = None;
    for &way in ways {
        let mut grid = geomspace(low, high, points);
        let mut found = None;
        for _ in 0..6 {
            found = None;
            let mut at = 0;
            for (i, &eff) in grid.iter().enumerate() {
                let Some(m) = fast_model(sky, task, start, eff, way) else { continue };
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

/// The seed that arrives first among departures up to `window` from t0, with its delay.
pub fn best_seed(sky: &Sky, task: &Task, window: f64, stop: &Stop) -> Option<(f64, Seed)> {
    let step = if window < 300.0 * DAY { window / 40.0 } else { (25.0 * DAY).max(window / 60.0) };
    let later = |delay: f64| Task { t0: task.t0 + delay, ..*task };
    let mut best: Option<(f64, Seed)> = None;
    for i in 0..=(window / step) as usize {
        if stop.asked() {
            return None;
        }
        let delay = i as f64 * step;
        if let Some(s) = seed(sky, &later(delay), task.sun_min, 80) {
            if best.is_none_or(|(wait, b)| delay + s.tof < wait + b.tof) {
                best = Some((delay, s));
            }
        }
    }
    let (delay, rough) = best?;
    Some((delay, seed(sky, &later(delay), task.sun_min, 600).unwrap_or(rough)))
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

/// A trip with one burn at each end.
#[derive(Clone)]
pub struct Direct {
    /// It leaves at once.
    pub seed: Seed,
    /// None if the refinement failed, so that only the seed stands.
    pub full: Option<Full>,
}

/// A burn or a coast.
#[derive(Clone)]
pub struct Phase {
    pub time: f64,
    pub dv: f64,
    pub burns: bool,
    /// Points of the path in it
    pub steps: usize,
}

/// The refined optimum, in SI units.
#[derive(Clone)]
pub struct Full {
    /// Departure after t0
    pub delay: f64,
    /// From departure to arrival
    pub tof: f64,
    pub phases: Vec<Phase>,
    pub ship_time: f64,
    pub accel_limited: bool,
    /// The first guess failed and a longer search found this answer, which may not be the best there is.
    pub searched: bool,
    /// Above 1, another burn on the way would help.
    pub most_coast_switch: f64,
    /// After each step: position, gamma v, ship time
    pub path: Vec<(Vec3, Vec3, f64)>,
}

impl Full {
    /// Least distance from the Sun, m
    pub fn closest(&self) -> f64 {
        self.path.iter().map(|x| x.0.norm()).fold(f64::INFINITY, f64::min)
    }
}

/// Costates p and q at departure, lengths of the three phases, budget multiplier m at departure.
const UNKNOWNS: usize = 10;
type Unknowns = [f64; UNKNOWNS];
/// Length of the second burn of a ship that doesn't stop
pub const NOTHING: f64 = 1e-9;
/// Largest miss of an accepted answer.
const CLOSE: f64 = 1e-6;

/// Where Newton's method ended, and its largest miss.
#[derive(Clone, Copy)]
pub struct Answer {
    pub z: Unknowns,
    pub end: Flight,
    err: f64,
}

impl Answer {
    fn good(&self) -> bool {
        self.err < CLOSE
    }
}

fn even(n: usize) -> Vec<f64> {
    vec![1.0 / n as f64; n]
}

pub fn costates(z: &[f64]) -> (Vec3, Vec3) {
    (vec3(z[0], z[1], z[2]), vec3(z[3], z[4], z[5]))
}

/// An answer with what it was solved for, so that the search can go on from elsewhere and come back.
struct Found {
    answer: Answer,
    delay: f64,
    limited: bool,
    coast: [Vec<f64>; 2],
}

/// How far to go when the first guess doesn't lead to an answer.
#[derive(Clone, Copy, PartialEq)]
pub enum Effort {
    /// For comparing many trips.  Doesn't bend a path around the Sun.
    Light,
    /// Bends a path around the Sun, but searches no longer than Light.
    Bend,
    /// Tries every starting point there is, which can take seconds.
    Full,
}

/// Rounds of Newton's method allowed in the harder searches of one trip
const MOST_ROUNDS: usize = 500;

/// The boundary-value problem in units where the trip is about 1 long and the thrust is 1.
pub struct Shooting<'a> {
    pub sky: &'a Sky,
    pub stop: &'a Stop,
    pub task: &'a Task,
    /// How long after t0 it may leave, if the best departure date is wanted
    wait: Option<f64>,
    pub length: f64,
    pub speed: f64,
    pub time: f64,
    pub on: Setting,
    pub budget: f64,
    /// Step shares for burns and coasts: fine, then coarse for following an answer to low thrust
    pub burn: [Vec<f64>; 2],
    pub coast: [Vec<f64>; 2],
    rough: bool,
    /// Thrust multiplier
    power: f64,
    /// The engine, not the budget, is the limit.
    pub limited: bool,
    /// Fixes the scale of the costates
    unit: [f64; 6],
    pub delay: f64,
    pub start: Flight,
    effort: Effort,
    /// Rounds of Newton's method so far
    rounds: usize,
}

impl Shooting<'_> {
    /// Moves the departure.
    fn leave(&mut self, delay: f64) {
        let (r, v) = self.sky.state(self.task.origin, self.task.t0 + delay);
        self.delay = delay;
        self.start = Flight::coasting(r / self.length, v / (self.speed * (1.0 - v.dot(v) / (self.task.c * self.task.c)).sqrt()));
    }

    /// Unknowns from the fast model: costates that point the primer along each burn, through the
    /// linear coast map.  Also sets the coast's steps and guesses what limits the trip.
    fn guess(&mut self, seed: &Seed) -> Option<Unknowns> {
        let (b1, b2) = ((seed.b1 / self.time).max(1e-9), (seed.b2 / self.time).max(NOTHING));
        let tc = (seed.tof / self.time - b1 - b2).max(FLIP * seed.tof / self.time);
        let gam = 1.0 / (1.0 - seed.w1.dot(seed.w1) / (self.task.c * self.task.c)).sqrt();
        let after = Flight::coasting(seed.r1 / self.length, seed.w1 / self.speed * gam);
        self.coast = [COAST_STEPS, COAST_STEPS / 3].map(|n| coast_grid(after.r, after.u, tc, n, self.on.mu));
        // W = m = 1 at both ends of the coast, or W = 0 at the second if the ship doesn't stop
        let p = after.primer(seed.e1 / gam, seed.e2 / gam, tc, &self.coast[0], &self.on)?;
        let q = seed.e1 + p * (b1 / (seed.dv1 / self.task.c).cosh());
        let size = (p.dot(p) + q.dot(q)).sqrt();
        let (p, q) = (p / size, q / size);
        // when neither the budget nor the Sun binds, the smallest allowed coast does
        self.limited = seed.dv1 + seed.dv2 < self.task.budget * (1.0 - 1e-3)
            && (seed.coast <= 1.05 * FLIP * seed.tof || seed.sun > 1.5 * self.task.sun_min * AU);
        Some([p.x, p.y, p.z, q.x, q.y, q.z, b1, tc, b2, 1.0 / size])
    }

    /// Position and velocity relative to the destination, `total` after departure.
    pub fn gap(&self, x: &Flight, total: f64) -> (Vec3, Vec3) {
        let (r, v) = self.sky.state(self.task.destination, self.task.t0 + self.delay + total * self.time);
        (x.r - r / self.length, x.u - v / (self.speed * (1.0 - v.dot(v) / (self.task.c * self.task.c)).sqrt()))
    }

    /// Position, gamma v and ship time in SI units.
    pub fn point(&self, x: &Flight) -> (Vec3, Vec3, f64) {
        (x.r * self.length, x.u * self.speed, x.ship * self.time)
    }

    /// How far the flight with these unknowns misses its conditions.
    pub fn miss(&self, z: &Unknowns, mut keep: impl FnMut(&Flight)) -> (Unknowns, Flight) {
        let c = self.on.c;
        let (burn, coast) = (&self.burn[self.rough as usize], &self.coast[self.rough as usize]);
        let (p, q) = costates(z);
        let start = Flight { p, q, m: z[9], ..self.start };
        let x1 = start.fly(z[6], burn, self.power, &self.on, &mut keep);
        let x2 = x1.fly(z[7], coast, 0.0, &self.on, &mut keep);
        let x3 = x2.fly(z[8], burn, self.power, &self.on, &mut keep);
        let total = z[6] + z[7] + z[8];
        let (dr, du) = self.gap(&x3, total);
        let end = if self.task.stops { du } else { x3.q };
        let second = if self.task.stops { x2.switch(c) - x1.switch(c) } else { z[8] - NOTHING };
        // spare budget is worth nothing
        let (first, last) = if self.limited {
            (x3.m, z[7] - FLIP * total)
        } else {
            (x1.switch(c) - x1.m, (x3.dv - self.budget) / self.budget.min(1.0))
        };
        let size: f64 = self.unit.iter().zip(z).map(|(a, b)| a * b).sum();
        ([dr.x, dr.y, dr.z, end.x, end.y, end.z, first, second, last, size - 1.0], x3)
    }

    fn slopes(&self, z: &Unknowns, here: &Unknowns) -> [Unknowns; UNKNOWNS] {
        let mut slopes = [[0.0; UNKNOWNS]; UNKNOWNS];
        for i in 0..UNKNOWNS {
            let h = 1e-7 * z[i].abs().max(1e-3);
            let beside = |h: f64| {
                let mut moved = *z;
                moved[i] += h;
                self.miss(&moved, |_| {}).0
            };
            let up = beside(h);
            let (down, gap) = if self.rough { (*here, h) } else { (beside(-h), 2.0 * h) };
            for k in 0..UNKNOWNS {
                slopes[k][i] = (up[k] - down[k]) / gap;
            }
        }
        slopes
    }

    /// Newton's method with step halving.
    fn newton(&self, mut z: Unknowns) -> Answer {
        let (mut f, mut end) = self.miss(&z, |_| {});
        let mut seen: Vec<f64> = Vec::new();
        for i in 0..40 {
            let err = largest(&f);
            let stuck = i >= 6 && err > 0.5 * seen[i - 6];
            seen.push(err);
            if err < if self.rough { 1e-7 } else { 1e-9 } || !err.is_finite() || stuck || self.stop.asked() {
                break;
            }
            let Some(step) = solve_linear(self.slopes(&z, &f), f) else { return Answer { z, end, err: f64::INFINITY } };
            let mut share = 1.0;
            let mut better = None;
            while share > 1e-3 {
                let mut next = z;
                for i in 0..UNKNOWNS {
                    next[i] -= share * step[i];
                }
                if next[6] > 0.0 && next[7] > 0.0 && next[8] > 0.0 {
                    let (g, x) = self.miss(&next, |_| {});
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
        Answer { z, end, err: largest(&f) }
    }

    /// Newton's method, then a check of which limit binds against the answer.
    fn settle(&mut self, mut z: Unknowns) -> Answer {
        for round in 0.. {
            let size: f64 = z[..6].iter().map(|x| x * x).sum();
            for i in 0..6 {
                self.unit[i] = z[i] / size;
            }
            self.rounds += 1;
            let answer = self.newton(z);
            z = answer.z;
            let wrong = if self.limited {
                answer.end.dv > self.budget * (1.0 + 1e-9)
            } else {
                z[7] < FLIP * (z[6] + z[7] + z[8]) * (1.0 - 1e-9)
            };
            if !answer.good() || !wrong || round == 2 {
                return answer;
            }
            self.limited = !self.limited;
        }
        unreachable!()
    }

    /// Moves the departure to the best date, solving again from the last answer each time.
    ///
    /// Waiting outside the gravity well is just coasting along the body's orbit, so W = m at departure
    /// when the date is best, and W > m means that leaving earlier would help.
    fn best_date(&mut self, mut got: Answer, tolerance: f64) -> Answer {
        let Some(wait) = self.wait else { return got };
        let mut step = 8.0 * DAY;
        // delay and slope where leaving later helps, and where leaving earlier does
        let (mut low, mut high): (Option<(f64, f64)>, Option<(f64, f64)>) = (None, None);
        for _ in 0..40 {
            if self.stop.asked() {
                break;
            }
            let was = self.delay;
            let (p, q) = costates(&got.z);
            let slope = Flight { p, q, ..self.start }.switch(self.on.c) - got.z[9];
            let earlier = slope > 0.0;
            *(if earlier { &mut high } else { &mut low }) = Some((was, slope));
            let to = match (low, high) {
                (Some(l), Some(h)) => {
                    if h.0 - l.0 < tolerance {
                        break;
                    }
                    l.0 + (l.1 / (l.1 - h.1)).clamp(0.1, 0.9) * (h.0 - l.0)
                }
                _ => {
                    let to = (was + if earlier { -step } else { step }).clamp(0.0, wait);
                    step *= 1.5;
                    if to == was {
                        break;
                    }
                    to
                }
            };
            let limited = self.limited;
            self.leave(to);
            let new = self.settle(got.z);
            if new.good() {
                got = new;
                continue;
            }
            // too far in one go
            self.leave(was);
            self.limited = limited;
            step = (to - was).abs() / 4.0;
            if step < tolerance {
                break;
            }
            if low.is_some() && high.is_some() {
                *(if earlier { &mut low } else { &mut high }) = None;
            }
        }
        got
    }

    fn spent(&self) -> bool {
        self.stop.asked() || self.rounds > MOST_ROUNDS
    }

    /// Fits the steps of the coast to an answer, since its path may differ from the first guess.
    fn fit_steps(&mut self, z: &Unknowns) {
        let (p, q) = costates(z);
        let start = Flight { p, q, m: z[9], ..self.start };
        let x = start.fly(z[6], &self.burn[self.rough as usize], self.power, &self.on, |_| {});
        self.coast = [COAST_STEPS, COAST_STEPS / 3].map(|n| coast_grid(x.r, x.u, z[7], n, self.on.mu));
    }

    /// Changes the problem little by little and takes an answer along.  `change` sets the problem from
    /// 0, where `got` holds, to 1.  None if the answer is lost on the way.
    fn follow(&mut self, mut got: Answer, change: impl Fn(&mut Self, f64)) -> Option<Answer> {
        let (mut at, mut step) = (0.0, 0.2_f64);
        let mut last: Option<(f64, Unknowns)> = None;
        while at < 1.0 {
            if self.spent() {
                return None;
            }
            let limited = self.limited;
            let to = if at + step > 1.0 - 1e-9 { 1.0 } else { at + step };
            let mut z = got.z;
            if let Some((before, old)) = last {
                for i in 0..UNKNOWNS {
                    z[i] += (z[i] - old[i]) / (at - before) * (to - at);
                }
                for i in 6..9 {
                    z[i] = z[i].max(0.2 * got.z[i]);
                }
            }
            change(self, to);
            let new = self.settle(z);
            if new.good() {
                last = Some((at, got.z));
                (got, at) = (new, to);
                step *= 2.0;
                self.fit_steps(&got.z);
            } else {
                self.limited = limited;
                step /= 3.0;
                if step < 3e-3 {
                    return None;
                }
            }
        }
        Some(got)
    }

    fn found(&self, answer: Answer) -> Found {
        Found { answer, delay: self.delay, limited: self.limited, coast: self.coast.clone() }
    }

    fn go_to(&mut self, found: &Found) {
        self.leave(found.delay);
        self.limited = found.limited;
        self.coast = found.coast.clone();
    }

    /// Arrival after t0, s
    fn arrival(&self, found: &Found) -> f64 {
        let z = &found.answer.z;
        found.delay + (z[6] + z[7] + z[8]) * self.time
    }

    fn sooner(&self, a: Option<Found>, b: Option<Found>) -> Option<Found> {
        match (a, b) {
            (Some(a), Some(b)) => Some(if self.arrival(&b) < self.arrival(&a) { b } else { a }),
            (a, b) => a.or(b),
        }
    }

    /// Solves the trip as if the Sun had no pull, which is easy, then brings the pull in.
    ///
    /// On the way an answer can cease to exist, mostly when the path passes near the Sun, while the
    /// path on its other side goes on.  So this also brings the pull in with the Sun moved to either
    /// side of the path, and then moves the Sun back.
    fn around_the_sun(&mut self) -> Option<Found> {
        let pull = self.on.mu;
        let best = self.each_side(pull);
        self.on.mu = pull;
        self.on.sun = Vec3::ZERO;
        best
    }

    fn each_side(&mut self, pull: f64) -> Option<Found> {
        let task = Task { t0: self.task.t0 + self.delay, ..*self.task };
        let near = seed_among(self.sky, &task, None, 0.0, 600, &[Way::Straight])?;
        self.on.mu = 0.0;
        let z = self.guess(&near)?;
        let straight = Some(self.settle(z)).filter(Answer::good)?;
        let straight = self.found(straight);
        let mut closest = straight.answer.end;
        self.miss(&straight.answer.z, |x| {
            if x.r.norm() < closest.r.norm() {
                closest = *x;
            }
        });
        let out = closest.r - closest.u * (closest.r.dot(closest.u) / closest.u.dot(closest.u));
        let distance = out.norm();
        let room = 0.5 * self.start.r.norm().min(straight.answer.end.r.norm());
        let mut best = None;
        for aside in [0.0, distance + room, -room] {
            if aside != 0.0 && !(distance > 0.0 && distance < 2.0 * room) {
                continue;
            }
            self.go_to(&straight);
            let place = if aside == 0.0 { Vec3::ZERO } else { out * (aside / distance) };
            let mut got = self.follow(straight.answer, |s, x| {
                s.on.mu = pull * x;
                s.on.sun = place;
            });
            if aside != 0.0 {
                got = got.and_then(|got| self.follow(got, |s, x| s.on.sun = place * (1.0 - x)));
            }
            let new = got.map(|got| self.found(got));
            best = self.sooner(best, new);
        }
        best
    }

    /// Solves the trip for a date nearby and moves the date back.
    fn from_other_dates(&mut self) -> Option<Found> {
        let home = self.delay;
        for days in [2.0, -2.0, 4.0, -4.0, 7.0, -7.0, 11.0, -11.0, 16.0, -16.0, 22.0, -22.0, 30.0, -30.0] {
            if self.spent() {
                break;
            }
            self.leave(home + days * DAY);
            let Some(near) = self.around_the_sun() else { continue };
            self.go_to(&near);
            if let Some(got) = self.follow(near.answer, |s, x| s.leave(home + days * DAY * (1.0 - x))) {
                return Some(self.found(got));
            }
        }
        self.leave(home);
        None
    }

    /// For when the fast model's guess doesn't lead to an answer.
    fn search(&mut self) -> Option<Found> {
        let home = self.delay;
        self.rounds = 0;
        self.rough = true;
        let got = self.from_stronger().map(|got| self.best_date(got, 0.2 * DAY));
        self.rough = false;
        self.power = 1.0;
        let got = got.map(|got| self.settle(got.z)).filter(Answer::good);
        let mut best = got.map(|got| self.found(got));
        if self.effort != Effort::Full {
            return best;
        }
        // near the Sun the steps have to be finer, or an answer gets lost that is there
        self.burn[0] = even(2 * self.burn[0].len());
        self.rounds = 0;
        self.leave(home);
        let new = self.around_the_sun().map(|found| {
            self.go_to(&found);
            let got = self.best_date(found.answer, 0.2 * DAY);
            self.found(got)
        });
        best = self.sooner(best, new);
        if best.is_none() && self.wait.is_none() {
            self.leave(home);
            best = self.from_other_dates();
        }
        // once more with the final steps
        let best = best?;
        self.go_to(&best);
        let got = self.settle(best.answer.z);
        if got.good() { Some(self.found(got)) } else { None }
    }

    /// Low thrust: the fast model is a poor start, so solve for a stronger engine and weaken it step
    /// by step, extrapolating from the last two answers.
    fn from_stronger(&mut self) -> Option<Answer> {
        let powers: &[f64] = match self.wait {
            Some(_) => &[4.0, 8.0, 32.0, 256.0, 1024.0],
            None => &[2.0, 4.0, 8.0, 16.0, 32.0, 64.0, 256.0, 1024.0],
        };
        let mut got = powers.iter().find_map(|&power| {
            if self.stop.asked() {
                return None;
            }
            self.power = power;
            let strong = Task { accel: self.task.accel * power, ..*self.task };
            let (delay, near) = match self.wait {
                Some(wait) => best_seed(self.sky, &strong, wait, self.stop)?,
                None => (0.0, seed(self.sky, &strong, self.task.sun_min, 600)?),
            };
            self.leave(delay);
            let z = self.guess(&near)?;
            Some(self.settle(z)).filter(Answer::good)
        })?;
        got = self.best_date(got, 2.0 * DAY);
        let mut last: Option<(f64, Unknowns)> = None;
        let mut step = 1.4_f64.ln();
        let mut dated = self.power;
        while self.power > 1.0 {
            if self.spent() {
                return None;
            }
            let (was, limited) = (self.power, self.limited);
            let at = was.ln();
            step = step.min(at);
            let mut z = got.z;
            if let Some((before, old)) = last {
                for i in 0..UNKNOWNS {
                    z[i] += (z[i] - old[i]) / (before - at) * step;
                }
                for i in 6..9 {
                    z[i] = z[i].max(0.2 * got.z[i]);
                }
            }
            self.power = if step < at { (at - step).exp() } else { 1.0 };
            let mut new = self.settle(z);
            if !new.good() && !self.limited && got.z[7] < 5.0 * FLIP * (got.z[6] + got.z[7] + got.z[8]) {
                self.limited = true; // the coast is about to shrink to its floor
                new = self.settle(z);
            }
            if new.good() {
                last = Some((at, got.z));
                got = new;
                step *= 1.5;
                if self.wait.is_some() && self.power < 0.7 * dated {
                    last = None;
                    got = self.best_date(got, 2.0 * DAY);
                    dated = self.power;
                }
            } else {
                self.power = was;
                self.limited = limited;
                step /= 3.0;
                if step < if self.effort == Effort::Full { 1e-3 } else { 0.01 } {
                    return None;
                }
            }
        }
        Some(got)
    }
}

/// The largest size among the values, or infinity if one isn't finite.
pub fn largest(f: &[f64]) -> f64 {
    f.iter().fold(0.0, |most: f64, v| if v.is_finite() { most.max(v.abs()) } else { f64::INFINITY })
}

/// The direct trip: the fast model's answer, refined to a full finite-thrust optimum.
///
/// It leaves at once, or on the best date within `wait` seconds.
pub fn solve(sky: &Sky, task: &Task, wait: Option<f64>, effort: Effort, stop: &Stop) -> Option<Direct> {
    if task.interstellar() || far::weak_to_focus(sky, task) {
        return far::solve(sky, task, wait, stop);
    }
    let (delay, mut found) = match wait {
        Some(window) => match best_seed(sky, task, window, stop) {
            Some((delay, seed)) => (delay, Some(seed)),
            None => (0.0, None),
        },
        None => {
            let kept = seed(sky, task, task.sun_min, 600);
            // A fast trip whose straight path passes too close to the Sun needs a bend, not another orbit.
            // Start from the unconstrained path; if it can't be bent, the trip says how close it came.
            let free = seed(sky, task, 0.0, 600);
            // On a longer trip, only if the path does bend.
            if let (Effort::Full, Some(k), Some(f)) = (effort, kept, free) {
                if f.tof >= 30.0 * DAY && f.tof < 0.95 * k.tof {
                    let full = refine(sky, task, wait, Effort::Bend, stop, 0.0, &f, false);
                    if let Some(full) = full.filter(|b| b.tof < k.tof && b.closest() > 0.99 * task.sun_min * AU) {
                        return Some(Direct { seed: f, full: Some(full) });
                    }
                }
            }
            (0.0, match (kept, free) {
                (kept, Some(f)) if f.tof < 30.0 * DAY && kept.is_none_or(|k| f.tof < 0.95 * k.tof) => Some(f),
                (kept, _) => kept,
            })
        }
    };
    let weak = found.is_none(); // the fast model fails outright at very low thrust
    for stronger in [4.0, 16.0, 64.0] {
        found = found.or_else(|| seed(sky, &Task { accel: task.accel * stronger, ..*task }, task.sun_min, 600));
    }
    let seed = found?;
    if weak && seed.tof < 20.0 * DAY || stop.asked() {
        return None;
    }
    let full = refine(sky, task, wait, effort, stop, delay, &seed, weak);
    if weak && full.is_none() { None } else { Some(Direct { seed, full }) }
}

#[allow(clippy::too_many_arguments)]
fn refine(
    sky: &Sky, task: &Task, wait: Option<f64>, effort: Effort, stop: &Stop, delay: f64, seed: &Seed, weak: bool,
) -> Option<Full> {
    let r0 = sky.place(task.origin, task.t0 + delay);
    let r1 = sky.place(task.destination, task.t0 + delay + seed.tof);
    let length = (r1 - r0).norm();
    let time = (length / task.accel).sqrt();
    let speed = length / time;
    // long burns bend around the Sun and need finer steps
    let near = r0.norm().min(seed.sun).min(r1.norm());
    let steps = if seed.b1.max(seed.b2) * (MU_SUN / (near * near * near)).sqrt() < 0.3 { 40 } else { 120 };
    let mut shooting = Shooting {
        sky, stop, task, wait, length, speed, time,
        on: Setting { mu: MU_SUN / (length * speed * speed), c: task.c / speed, lighter: speed / task.exhaust, sun: Vec3::ZERO },
        budget: task.budget / speed,
        burn: [even(steps), even(steps / 2)],
        coast: [Vec::new(), Vec::new()],
        rough: false,
        power: 1.0,
        limited: false,
        unit: [0.0; 6],
        delay,
        start: Flight::coasting(Vec3::ZERO, Vec3::ZERO),
        effort,
        rounds: 0,
    };
    shooting.leave(delay);
    let mut answer = if weak {
        None
    } else {
        let z = shooting.guess(seed)?;
        Some(shooting.settle(z)).filter(Answer::good)
    };
    let searched = answer.is_none();
    if let Some(found) = answer {
        answer = Some(shooting.best_date(found, 0.2 * DAY));
    } else {
        let found = shooting.search()?;
        shooting.go_to(&found);
        answer = Some(found.answer);
    }
    let answer = answer?;
    let Answer { z, end, .. } = answer;
    let steps = shooting.burn[0].len();
    let mut points = Vec::with_capacity(2 * steps + COAST_STEPS);
    shooting.miss(&z, |x| points.push(*x));
    let sun = points.iter().map(|x| x.r.norm()).fold(f64::INFINITY, f64::min) * length;
    // The limit doesn't bind a path to or from a place inside it.
    let limit = (task.sun_min * AU).min(0.999 * r0.norm()).min(0.999 * r1.norm());
    if effort != Effort::Light && sun < 0.999 * limit {
        if let Some(bent) = shooting.bend(&answer, limit) {
            return Some(bent);
        }
    }
    // from the end of the first burn to the end of the coast
    let switches: Vec<f64> = points[steps - 1..steps + COAST_STEPS].iter().map(|x| x.switch(shooting.on.c)).collect();
    let dv1 = points[steps - 1].dv * speed;
    let phase = |i: usize, dv: f64, burns: bool| Phase {
        time: z[6 + i] * time, dv, burns, steps: if burns { steps } else { COAST_STEPS },
    };
    let mut phases = vec![phase(0, dv1, true), phase(1, 0.0, false)];
    if task.stops {
        phases.push(phase(2, end.dv * speed - dv1, true));
    } else {
        points.truncate(steps + COAST_STEPS);
    }
    Some(Full {
        delay: shooting.delay,
        tof: (z[6] + z[7] + z[8]) * time,
        phases,
        ship_time: end.ship * time,
        accel_limited: shooting.limited,
        searched,
        most_coast_switch: switches.iter().copied().fold(0.0, f64::max) / switches[0],
        path: points.iter().map(|x| shooting.point(x)).collect(),
    })
}
