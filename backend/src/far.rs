//! Trips to and from the stars, and with weak engines to and from the gravity lens focus.
//!
//! thrust.rs finds the best steering along with the trip, which goes wrong over such distances: from beside the
//! Sun, the smallest change of course becomes a miss by light years.  Far from the Sun the best steering is
//! also dull.  Each burn points one way, so this looks for two directions, two burn times and the coast
//! between them, with the Sun's pull and relativity all along, starting from the fast model.  It flies the first
//! half forward from the origin and the second half backward from the destination, and makes them meet.
//!
//! A ship that doesn't stop has no second burn.  What is unknown instead is its velocity on arrival.
//!
//! An engine weaker than the Sun's pull where it starts first pushes straight ahead, which takes it around the
//! Sun and outward in a spiral.  Once it is the stronger one, the same search takes over.
use crate::bodies::*;
use crate::stop::Stop;
use crate::thrust::{best_seed, largest, seed, Direct, Full, Phase, Seed, Task, FLIP};
use crate::vector::{solve_linear, Vec3};

/// Position, gamma v, delta-v used and ship time, in SI units
#[derive(Clone, Copy)]
struct Ship {
    r: Vec3,
    u: Vec3,
    dv: f64,
    clock: f64,
}

/// Rates of change.  `push` is the direction of the thrust, a unit vector, as in thrust.rs.
fn rate(x: &Ship, task: &Task, push: Option<Vec3>) -> Ship {
    let g = (1.0 + x.u.dot(x.u) / (task.c * task.c)).sqrt();
    let r2 = x.r.dot(x.r);
    let mut d = Ship { r: x.u / g, u: x.r * (-MU_SUN / (r2 * r2.sqrt())), dv: 0.0, clock: 1.0 / g };
    if let Some(q) = push {
        let a = task.accel * (x.dv / task.exhaust).min(600.0).exp();
        let along = q.dot(x.u) / task.c;
        d.u = d.u + (q + x.u * (along / task.c)) * (a / (g * (1.0 + along * along).sqrt()));
        d.dv = a / g;
    }
    d
}

fn step(x: &Ship, h: f64, task: &Task, push: Option<Vec3>) -> Ship {
    let after = |d: &Ship, h: f64| Ship { r: x.r + d.r * h, u: x.u + d.u * h, dv: x.dv + d.dv * h, clock: x.clock + d.clock * h };
    let k1 = rate(x, task, push);
    let k2 = rate(&after(&k1, h / 2.0), task, push);
    let k3 = rate(&after(&k2, h / 2.0), task, push);
    let k4 = rate(&after(&k3, h), task, push);
    Ship {
        r: x.r + (k1.r + k2.r * 2.0 + k3.r * 2.0 + k4.r) * (h / 6.0),
        u: x.u + (k1.u + k2.u * 2.0 + k3.u * 2.0 + k4.u) * (h / 6.0),
        dv: x.dv + (k1.dv + 2.0 * k2.dv + 2.0 * k3.dv + k4.dv) * (h / 6.0),
        clock: x.clock + (k1.clock + 2.0 * k2.clock + 2.0 * k3.clock + k4.clock) * (h / 6.0),
    }
}

/// Longest step that suits the Sun's pull at a place, s
fn pace(x: &Ship) -> f64 {
    let r = x.r.norm();
    0.04 * (r * (r / MU_SUN).sqrt()).min(r / x.u.norm().max(1.0))
}

const MOST_STEPS: usize = 4000;
/// Fewest steps in a phase
const LEAST_STEPS: f64 = 60.0;

/// Flies for `time`, or backward if that is negative, and gives the steps it took as shares of that.
fn paced(mut x: Ship, time: f64, task: &Task, push: Option<Vec3>) -> (Ship, Vec<f64>) {
    let (mut left, mut steps) = (1.0, Vec::new());
    while left > 0.0 {
        let most = (pace(&x) / time.abs()).min(1.0 / LEAST_STEPS);
        // no sliver at the end
        let share = if left < 1.5 * most || steps.len() + 1 >= MOST_STEPS { left } else { most };
        x = step(&x, share * time, task, push);
        steps.push(share);
        left = if share == left { 0.0 } else { left - share };
    }
    (x, steps)
}

/// Two directions of thrust, not of unit length, the lengths of burn, coast and burn as shares of the time
/// scale, and the delta-v used in all as a share of the budget.  If the ship doesn't stop, its velocity on arrival,
/// as a share of the speed scale, comes in place of the second direction.
const UNKNOWNS: usize = 10;
type Unknowns = [f64; UNKNOWNS];

struct Aim<'a> {
    sky: &'a Sky,
    task: &'a Task,
    start: Ship,
    /// When it leaves `start`, s after J2000
    from: f64,
    /// Scales of time, length and speed
    time: f64,
    length: f64,
    speed: f64,
    /// The engine, not the budget, is the limit.
    limited: bool,
    /// Step shares of the first burn and half of the coast, then of the second burn and half, going backward
    grid: [[Vec<f64>; 2]; 2],
}

/// A unit vector
fn direction(z: &Unknowns, at: usize) -> Vec3 {
    let d = Vec3 { x: z[at], y: z[at + 1], z: z[at + 2] };
    d / d.norm()
}

impl Aim<'_> {
    /// Where each half begins, and its burn and coast.
    fn halves(&self, z: &Unknowns) -> [(Ship, [(f64, Option<Vec3>); 2]); 2] {
        let (r, v) = self.sky.state(self.task.destination, self.from + (z[6] + z[7] + z[8]) * self.time);
        let (u, push) = if self.task.stops {
            (v / (1.0 - v.dot(v) / (self.task.c * self.task.c)).sqrt(), direction(z, 3))
        } else {
            let u = Vec3 { x: z[3], y: z[4], z: z[5] } * self.speed;
            (u, u / u.norm())
        };
        let end = Ship { r, u, dv: z[9] * self.task.budget, clock: 0.0 };
        let coast = 0.5 * z[7] * self.time;
        [(self.start, [(z[6] * self.time, Some(direction(z, 0))), (coast, None)]),
            (end, [(-z[8] * self.time, Some(push)), (-coast, None)])]
    }

    /// Fits the steps to a guess.
    fn fit(&mut self, z: &Unknowns) {
        for (half, (mut x, phases)) in self.halves(z).into_iter().enumerate() {
            for (i, (time, push)) in phases.into_iter().enumerate() {
                (x, self.grid[half][i]) = paced(x, time, self.task, push);
            }
        }
    }

    /// How far the halves are from meeting.  `keep` sees each point after the first of a half.
    fn miss(&self, z: &Unknowns, keep: &mut dyn FnMut(usize, &Ship)) -> Unknowns {
        let [ahead, back] = self.halves(z);
        let mut ends = [ahead.0, back.0];
        for (half, (_, phases)) in [ahead, back].into_iter().enumerate() {
            for (i, (time, push)) in phases.into_iter().enumerate() {
                for share in &self.grid[half][i] {
                    ends[half] = step(&ends[half], share * time, self.task, push);
                    keep(half, &ends[half]);
                }
            }
        }
        let [a, b] = ends;
        let (dr, du) = ((a.r - b.r) / self.length, (a.u - b.u) / self.speed);
        let last = if self.limited { z[7] - FLIP * (z[6] + z[7] + z[8]) } else { z[9] - 1.0 };
        let size = |at: usize| z[at] * z[at] + z[at + 1] * z[at + 1] + z[at + 2] * z[at + 2] - 1.0;
        [dr.x, dr.y, dr.z, du.x, du.y, du.z, last, size(0), if self.task.stops { size(3) } else { z[8] / SLIVER - 1.0 }, (a.dv - b.dv) / self.task.budget]
    }

    /// Newton's method with step halving.
    fn solve(&mut self, mut z: Unknowns, stop: &Stop) -> Option<Unknowns> {
        let quiet = &mut |_: usize, _: &Ship| {};
        for _ in 0..40 {
            if stop.asked() {
                return None;
            }
            self.fit(&z);
            let here = self.miss(&z, quiet);
            let err = largest(&here);
            if err < 1e-11 {
                return Some(z);
            }
            if !err.is_finite() {
                return None;
            }
            let mut slopes = [[0.0; UNKNOWNS]; UNKNOWNS];
            for i in 0..UNKNOWNS {
                let h = 1e-6 * z[i].abs().max(if i < 6 { 1e-2 } else { 0.0 });
                let mut beside = |h: f64| {
                    let mut moved = z;
                    moved[i] += h;
                    self.miss(&moved, quiet)
                };
                let (up, down) = (beside(h), beside(-h));
                for k in 0..UNKNOWNS {
                    slopes[k][i] = (up[k] - down[k]) / (2.0 * h);
                }
            }
            let change = solve_linear(slopes, here)?;
            let mut share = 1.0;
            loop {
                let mut next = z;
                for i in 0..UNKNOWNS {
                    next[i] -= share * change[i];
                }
                if next[6..].iter().all(|&x| x > 0.0) && largest(&self.miss(&next, quiet)) < err * (1.0 - 0.1 * share) {
                    z = next;
                    break;
                }
                share *= 0.5;
                if share < 1e-3 {
                    // rounding leaves no more to gain
                    return if err < CLOSE { Some(z) } else { None };
                }
            }
        }
        None
    }
}

/// The second burn of a ship that doesn't stop, as a share of the time scale
const SLIVER: f64 = 1e-12;
/// Largest gap of an accepted answer: the halves meet far from everything, so this shows nowhere.
const CLOSE: f64 = 1e-8;

/// The trip that the fast model's answer leads to.  `spiral`: what the ship did before, if anything, with the time
/// that took.
fn refine(sky: &Sky, task: &Task, delay: f64, seed: &Seed, spiral: Option<(f64, Vec<Ship>)>, stop: &Stop) -> Option<Full> {
    let (r, v) = sky.state(task.origin, task.t0 + delay);
    let leaving = Ship { r, u: v / (1.0 - v.dot(v) / (task.c * task.c)).sqrt(), dv: 0.0, clock: 0.0 };
    let (before, early) = spiral.unwrap_or_default();
    let start = *early.last().unwrap_or(&leaving);
    let coast = (seed.tof - seed.b1 - seed.b2).max(FLIP * seed.tof);
    let time = seed.tof;
    let from = task.t0 + delay + before;
    let length = (sky.place(task.destination, from + time) - start.r).norm();
    let used = (start.dv + seed.dv1 + seed.dv2) / task.budget;
    let mut aim = Aim {
        sky, task, start, from, time, length, speed: (length / time).min(task.c),
        limited: seed.coast <= 1.05 * FLIP * seed.tof && used < 1.0 - 1e-3,
        grid: Default::default(),
    };
    let share = |t: f64| (t / time).max(SLIVER);
    let (d1, mut d2) = seed.pushes();
    if !task.stops {
        d2 = seed.w2 / ((1.0 - seed.w2.dot(seed.w2) / (task.c * task.c)).sqrt() * aim.speed);
    }
    let mut z = [d1.x, d1.y, d1.z, d2.x, d2.y, d2.z, share(seed.b1), share(coast), share(seed.b2), used];
    for round in 0.. {
        z = aim.solve(z, stop)?;
        let wrong = if aim.limited { z[9] > 1.0 + 1e-9 } else { z[7] < 0.999 * FLIP * (z[6] + z[7] + z[8]) };
        if !wrong {
            break;
        }
        if round == 2 {
            return None;
        }
        aim.limited = !aim.limited;
    }
    let mut halves = [Vec::new(), Vec::new()];
    aim.miss(&z, &mut |half, x| halves[half].push(*x));
    let [ahead, mut back] = halves;
    let turn = ahead[aim.grid[0][0].len() - 1].dv;
    let middle = ahead[ahead.len() - 1].clock - back[back.len() - 1].clock;
    // the last point of this half is the middle, which the first half has too
    back.pop();
    back.reverse();
    back.push(aim.halves(&z)[1].0);
    let mut path: Vec<(Vec3, Vec3, f64)> = early.iter().chain(&ahead).map(|x| (x.r, x.u, x.clock)).collect();
    path.extend(back.iter().map(|x| (x.r, x.u, x.clock + middle)));
    let mut phases = Vec::new();
    if !early.is_empty() {
        phases.push(Phase { time: before, dv: start.dv, burns: true, steps: early.len() });
    }
    let [[burn1, coast1], [burn2, coast2]] = &aim.grid;
    let total = z[9] * task.budget;
    phases.push(Phase { time: z[6] * time, dv: turn - start.dv, burns: true, steps: burn1.len() });
    phases.push(Phase { time: z[7] * time, dv: 0.0, burns: false, steps: coast1.len() + coast2.len() });
    if task.stops {
        phases.push(Phase { time: z[8] * time, dv: total - turn, burns: true, steps: burn2.len() });
    } else {
        path.truncate(path.len() - burn2.len());
    }
    Some(Full {
        delay,
        tof: before + (z[6] + z[7] + z[8]) * time,
        phases,
        ship_time: middle,
        accel_limited: aim.limited,
        searched: false,
        most_coast_switch: 1.0,
        path,
    })
}

/// The best date for the fast model: `best_seed`, then ever smaller steps from there.
fn date(sky: &Sky, task: &Task, window: f64, stop: &Stop) -> Option<(f64, Seed)> {
    let (mut delay, mut best) = best_seed(sky, task, window, stop)?;
    let mut size = 8.0 * DAY;
    while size > 0.2 * DAY && !stop.asked() {
        let mut moved = false;
        for to in [delay - size, delay + size] {
            if !(0.0..=window).contains(&to) {
                continue;
            }
            if let Some(s) = seed(sky, &Task { t0: task.t0 + to, ..*task }, task.sun_min, 80) {
                if to + s.tof < delay + best.tof {
                    (delay, best, moved) = (to, s, true);
                    break;
                }
            }
        }
        if !moved {
            size /= 3.0;
        }
    }
    Some((delay, best))
}

/// Whether it is a trip to or from the gravity lens focus with an engine too weak for thrust.rs.  spiral.rs needs
/// an orbit at both ends, and the focus has none.
pub fn weak_to_focus(sky: &Sky, task: &Task) -> bool {
    let near = sky.place(task.origin, task.t0).norm().min(sky.place(task.destination, task.t0).norm());
    (task.origin == FAR || task.destination == FAR) && task.accel < MU_SUN / (near * near)
}

/// The direct trip, at once or on the best date within `wait` seconds.
pub fn solve(sky: &Sky, task: &Task, wait: Option<f64>, stop: &Stop) -> Option<Direct> {
    let near = sky.place(task.origin, task.t0).norm();
    if task.accel < MU_SUN / (near * near) {
        return spiral(sky, task, wait.unwrap_or(0.0), stop);
    }
    let (delay, seed) = match wait {
        Some(window) => date(sky, task, window, stop)?,
        // going around the Sun can cost centuries, so a path close by it only gets a warning
        None => (0.0, seed(sky, task, task.sun_min, 600).or_else(|| seed(sky, task, 0.0, 600))?),
    };
    let full = refine(sky, task, delay, &seed, None, stop);
    // a long burn bends the path more than the fast model knows, so it may still pass too close to the Sun
    let clear = |f: &Full| f.closest() > 0.99 * task.sun_min * AU;
    if let (Some(window), Some(close)) = (wait, &full) {
        let mut later = delay;
        while !clear(close) && later < window.min(delay + 60.0 * DAY) && !stop.asked() {
            later += 2.0 * DAY;
            let Some(near) = crate::thrust::seed(sky, &Task { t0: task.t0 + later, ..*task }, task.sun_min, 600) else { continue };
            if let Some(full) = refine(sky, task, later, &near, None, stop).filter(clear) {
                return Some(Direct { seed: near, full: Some(full) });
            }
        }
    }
    Some(Direct { full, seed })
}

/// Where a ship is once it has pushed straight ahead until its engine is twice as strong as the Sun's pull,
/// with the time that takes and the way there.  None if it runs out of budget.
fn wind_out(sky: &Sky, task: &Task, t: f64) -> Option<(f64, Vec<Ship>)> {
    let (r, v) = sky.state(task.origin, t);
    let mut x = Ship { r, u: v, dv: 0.0, clock: 0.0 };
    let (mut time, mut path) = (0.0, Vec::new());
    while task.accel * (x.dv / task.exhaust).exp() < 2.0 * MU_SUN / x.r.dot(x.r) {
        if x.dv > task.budget || path.len() > 100_000 {
            return None;
        }
        let h = pace(&x);
        x = step(&x, h, task, Some(x.u / x.u.norm()));
        time += h;
        path.push(x);
    }
    Some((time, path))
}

/// The trip of an engine weaker than the Sun's pull at the start.
fn spiral(sky: &Sky, task: &Task, window: f64, stop: &Stop) -> Option<Direct> {
    let count = if window > 0.0 { 40 } else { 0 };
    let mut best: Option<Direct> = None;
    for i in 0..=count {
        if stop.asked() {
            return None;
        }
        let delay = window * i as f64 / count.max(1) as f64;
        let Some((time, path)) = wind_out(sky, task, task.t0 + delay) else { continue };
        let Some(&x) = path.last() else { continue };
        // the rest is a trip of its own, for a lighter ship
        let rest = Task {
            t0: task.t0 + delay + time, accel: task.accel * (x.dv / task.exhaust).exp(), budget: task.budget - x.dv, ..*task
        };
        let g = (1.0 + x.u.dot(x.u) / (task.c * task.c)).sqrt();
        let Some(near) = Seed::free(sky, &rest, x.r, x.u / g) else { continue };
        let Some(full) = refine(sky, task, delay, &near, Some((time, path)), stop) else { continue };
        let arrival = |d: &Direct| d.full.as_ref().map_or(f64::INFINITY, |f| f.delay + f.tof);
        let new = Direct { seed: near, full: Some(full) };
        if best.as_ref().is_none_or(|b| arrival(&new) < arrival(b)) {
            best = Some(new);
        }
    }
    best
}
