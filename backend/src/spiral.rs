//! Trips with engines so weak that the ship circles the Sun on the way, once or many times.
//!
//! thrust.rs assumes one burn at each end, which such trips don't have.  This solves the same problem, the
//! earliest arrival, for any number of burns: the engine runs wherever that is worth its propellant.
//! It is indirect single shooting too, on the state r, v with costates p, q, but
//!
//! - it starts at the end of the trip that is farther from the Sun, flying backward in time if that is the
//!   arrival.  From there small changes stay small, while the other way round a spiral magnifies them;
//! - it aims at the other end's orbit first, then at the place on that orbit, one whole turn more or less at a
//!   time, and keeps the soonest;
//! - with W = |q| the throttle is 1 / (1 + (m / W)^sharp), which nears on and off as `sharp` grows.  Any throttle
//!   from 0 to 1 is one the ship can fly, so this costs a little time and never breaks a limit.
//!
//! Coasting along with the origin counts as waiting there, so the best departure date comes out by itself.
//! Relativity is left out: the speeds are at most a few thousandths of light speed.
use crate::bodies::{sun_spot, Sky, AU, FAR, MU_SUN, SUN};
use crate::stop::Stop;
use crate::thrust::{Task, LONGEST};
use crate::vector::{solve_linear, vec3, Vec3};
use std::f64::consts::{PI, TAU};

/// r, v, p, q, m, delta-v, time
const STATE: usize = 15;
type State = [f64; STATE];
/// Where the budget multiplier, the delta-v used and the time are in it
const M: usize = 12;
const DV: usize = 13;
const T: usize = 14;

/// Costates p and q at the start, p times a time that makes it about as large as q
const UNKNOWNS: usize = 9;
type Unknowns = [f64; UNKNOWNS];
/// Length of the path in the steps' own measure
const LENGTH: usize = 6;
/// m at the start if there is a budget, otherwise the delta-v used
const SPENT: usize = 7;
const TIME: usize = 8;
/// The place on the orbit among the elements
const PLACE: usize = 5;
/// Largest miss of an answer
const CLOSE: f64 = 1e-8;

fn get(x: &State, at: usize) -> Vec3 {
    vec3(x[at], x[at + 1], x[at + 2])
}

fn put(x: &mut State, at: usize, v: Vec3) {
    (x[at], x[at + 1], x[at + 2]) = (v.x, v.y, v.z);
}

/// ICRF to ecliptic axes, where the elements stay well away from their singular plane.
fn tilt(r: Vec3) -> Vec3 {
    let (sin, cos) = (84381.448_f64 / 3600.0).to_radians().sin_cos();
    vec3(r.x, cos * r.y + sin * r.z, cos * r.z - sin * r.y)
}

/// Modified equinoctial elements p, f, g, h, k, L of an orbit around a Sun of GM 1.
fn elements(r: Vec3, v: Vec3) -> [f64; 6] {
    let h = r.cross(v);
    let size = h.norm();
    let up = h / size;
    let (a, b) = (-up.y / (1.0 + up.z), up.x / (1.0 + up.z));
    let s = 1.0 + a * a + b * b;
    let f = vec3(1.0 - b * b + a * a, 2.0 * a * b, -2.0 * b) / s;
    let g = vec3(2.0 * a * b, 1.0 + b * b - a * a, 2.0 * a) / s;
    let e = v.cross(h) - r / r.norm();
    [size * size, e.dot(f), e.dot(g), a, b, r.dot(g).atan2(r.dot(f))]
}

/// Back to ICRF axes
fn untilt(r: Vec3) -> Vec3 {
    let (sin, cos) = (84381.448_f64 / 3600.0).to_radians().sin_cos();
    vec3(r.x, cos * r.y - sin * r.z, cos * r.z + sin * r.y)
}

fn wrap(angle: f64) -> f64 {
    angle - TAU * (angle / TAU).round()
}

/// An orbit's elements given as costates for r and v there.
fn costates(r: Vec3, v: Vec3, wish: &[f64; 6]) -> (Vec3, Vec3) {
    let base = elements(r, v);
    let value = |r: Vec3, v: Vec3| {
        let e = elements(r, v);
        (0..6).map(|k| wish[k] * if k == PLACE { wrap(e[k] - base[k]) } else { e[k] - base[k] }).sum::<f64>()
    };
    let axes = [vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0)];
    let (hr, hv) = (1e-5 * r.norm(), 1e-5 * v.norm());
    let p = axes.map(|a| (value(r + a * hr, v) - value(r - a * hr, v)) / (2.0 * hr));
    let q = axes.map(|a| (value(r, v + a * hv) - value(r, v - a * hv)) / (2.0 * hv));
    (vec3(p[0], p[1], p[2]), vec3(q[0], q[1], q[2]))
}

#[derive(Clone, Copy)]
struct Answer {
    z: Unknowns,
    /// The solver's `pace` that p in it goes with
    pace: f64,
    err: f64,
}

/// What is asked for, which the search changes little by little.
#[derive(Clone, Copy)]
struct Goal {
    /// None: any budget will do
    budget: Option<f64>,
    /// How far ahead of the body at the end to come out, rad.  None: anywhere on its orbit.
    ahead: Option<f64>,
    /// Departure after the task's date
    delay: f64,
    /// One over the exhaust speed
    lighter: f64,
    /// Size of the orbit at the start, as a share of the real one
    size: f64,
    /// Acceleration, as a multiple of the real one
    push: f64,
    /// A miss of the conditions to aim for instead of 0
    off: Unknowns,
    sharp: f64,
}

/// The trip to the orbit at the end, for constant acceleration and any budget
const REAL: Goal = Goal {
    budget: None, ahead: None, delay: 0.0, lighter: 0.0, size: 1.0, push: 1.0, off: [0.0; UNKNOWNS], sharp: SOFT,
};

struct Shooting<'a> {
    sky: &'a Sky,
    stop: &'a Stop,
    task: &'a Task,
    /// It starts at the arrival.
    backward: bool,
    length: f64,
    speed: f64,
    time: f64,
    accel: f64,
    goal: Goal,
    /// Largest step
    step: f64,
    /// Fixes the scale of the costates
    unit: [f64; 6],
    /// What p is multiplied by among the unknowns
    pace: f64,
    /// Steps of the flights, which stay the same while solving, so that small changes have small effects
    steps: usize,
    /// The last answer on the way when `follow` fails, and how far it was
    partial: Option<(Answer, f64)>,
    /// Work allowed in one call of `follow`
    patience: usize,
    /// Work allowed in all
    most: usize,
    /// Evaluations of `rate` so far
    work: std::cell::Cell<usize>,
}

/// Dormand and Prince's fifth-order method
const NODES: [&[f64]; 6] = [
    &[],
    &[1.0 / 5.0],
    &[3.0 / 40.0, 9.0 / 40.0],
    &[44.0 / 45.0, -56.0 / 15.0, 32.0 / 9.0],
    &[19372.0 / 6561.0, -25360.0 / 2187.0, 64448.0 / 6561.0, -212.0 / 729.0],
    &[9017.0 / 3168.0, -355.0 / 33.0, 46732.0 / 5247.0, 49.0 / 176.0, -5103.0 / 18656.0],
];
const WEIGHTS: [f64; 6] = [35.0 / 384.0, 0.0, 500.0 / 1113.0, 125.0 / 192.0, -2187.0 / 6784.0, 11.0 / 84.0];

impl Shooting<'_> {
    fn throttle(&self, w: f64, m: f64) -> f64 {
        if m <= 0.0 { 1.0 } else { 1.0 / (1.0 + (self.goal.sharp * (m / w).ln()).min(600.0).exp()) }
    }

    /// Rates of change along the path, whose measure advances about 1.4 per radian of a circular orbit.
    fn rate(&self, x: &State) -> State {
        let (r, v, p, q, m) = (get(x, 0), get(x, 3), get(x, 6), get(x, 9), x[M]);
        let r2 = r.dot(r);
        let n = r2.sqrt();
        let k = 1.0 / (r2 * n);
        let lighter = self.goal.lighter;
        let a = self.accel * self.goal.push * (lighter * x[DV]).clamp(-60.0, 60.0).exp();
        let w = q.norm().max(1e-300);
        // short steps near the Sun, at speed, under strong thrust, and while the thrust turns round
        let pace = 1.0 / (k + v.dot(v) / r2 + a / n + p.dot(p) / (w * w)).sqrt();
        let on = a * self.throttle(w, m);
        let mut d = [0.0; STATE];
        put(&mut d, 0, v * pace);
        put(&mut d, 3, (r * -k + q * (on / w)) * pace);
        put(&mut d, 6, (q - r * (3.0 * r.dot(q) / r2)) * (k * pace));
        put(&mut d, 9, p * -pace);
        d[M] = if self.goal.budget.is_some() { on * lighter * (w - m) * pace } else { 0.0 };
        d[DV] = on * pace;
        d[T] = pace;
        d
    }

    /// A body's place and speed on the way, in this solver's units and axes.
    fn body(&self, start: bool, time: f64) -> (Vec3, Vec3) {
        let arrival = start == self.backward;
        let (body, late) = if arrival { (self.task.destination, time) } else { (self.task.origin, 0.0) };
        let (r, v) = self.sky.state(body, self.task.t0 + (self.goal.delay + late) * self.time);
        (tilt(r / self.length), tilt(v / self.speed))
    }

    /// Where the ship is at the start, on an orbit of the goal's size.
    fn place(&self, time: f64) -> (Vec3, Vec3) {
        let (r, v) = self.body(true, time);
        (r * self.goal.size, v / self.goal.size.sqrt())
    }

    fn start(&self, z: &Unknowns) -> State {
        let mut x = [0.0; STATE];
        let (r, v) = self.place(z[TIME]);
        put(&mut x, 0, r);
        put(&mut x, 3, v);
        for i in 0..3 {
            x[6 + i] = z[i] / self.pace;
            x[9 + i] = z[3 + i];
        }
        match self.goal.budget {
            Some(budget) => {
                x[M] = z[SPENT];
                x[DV] = if self.backward { budget } else { 0.0 };
            }
            None => x[DV] = if self.backward { z[SPENT] } else { 0.0 },
        }
        x[T] = if self.backward { z[TIME] } else { 0.0 };
        x
    }

    /// One step.
    fn advance(&self, x: &State, h: f64) -> State {
        let mut k = [[0.0; STATE]; 6];
        for stage in 0..6 {
            let mut y = *x;
            for (j, a) in NODES[stage].iter().enumerate() {
                for i in 0..STATE {
                    y[i] += h * a * k[j][i];
                }
            }
            k[stage] = self.rate(&y);
        }
        let mut y = *x;
        for i in 0..STATE {
            for j in 0..6 {
                y[i] += h * WEIGHTS[j] * k[j][i];
            }
        }
        y
    }

    fn fly(&self, z: &Unknowns, mut keep: impl FnMut(&State)) -> State {
        self.work.set(self.work.get() + 6 * self.steps);
        let h = z[LENGTH] / self.steps as f64 * if self.backward { -1.0 } else { 1.0 };
        let mut x = self.start(z);
        for _ in 0..self.steps {
            x = self.advance(&x, h);
            keep(&x);
        }
        x
    }

    fn miss(&self, z: &Unknowns) -> Unknowns {
        let x = self.fly(z, |_| {});
        let (r, v) = (get(&x, 0), get(&x, 3));
        let at = elements(r, v);
        let (tr, tv) = self.body(false, z[TIME]);
        let to = elements(tr, tv);
        let mut f = [0.0; UNKNOWNS];
        f[0] = (at[0] / to[0]).ln();
        for i in 1..5 {
            f[i] = at[i] - to[i];
        }
        f[PLACE] = match self.goal.ahead {
            Some(ahead) => wrap(at[PLACE] - to[PLACE] - ahead),
            None => {
                // how much coming out elsewhere on the orbit would help
                let (p, q) = (get(&x, 6), get(&x, 9));
                let r2 = r.dot(r);
                (p.dot(v) - q.dot(r) / (r2 * r2.sqrt())) * r2 / (r.cross(v).norm() * q.norm() * v.norm())
            }
        };
        f[LENGTH] = self.unit.iter().zip(z).map(|(a, b)| a * b).sum::<f64>() - 1.0;
        let used = if self.backward { x[DV] } else { x[DV] - self.goal.budget.unwrap_or(z[SPENT]) };
        f[SPENT] = used / self.goal.budget.unwrap_or(z[SPENT].abs().max(1e-3));
        f[TIME] = (if self.backward { x[T] } else { x[T] - z[TIME] }) / z[TIME];
        for i in 0..UNKNOWNS {
            f[i] -= self.goal.off[i];
        }
        f
    }

    /// Fixes the scales and the number of steps from an answer near the wanted one.
    fn settle(&mut self, z: &mut Unknowns) {
        // p turns q round in about this time
        let r = self.place(z[TIME]).0.norm();
        let pace = (r * r.sqrt()).min(z[TIME]);
        let mut size = 0.0;
        for i in 0..6 {
            if i < 3 {
                z[i] *= pace / self.pace;
            }
            size += z[i] * z[i];
        }
        self.pace = pace;
        let root = size.sqrt();
        for i in 0..6 {
            z[i] /= root;
            self.unit[i] = z[i];
        }
        if self.goal.budget.is_some() {
            z[SPENT] /= root;
        }
        let want = (z[LENGTH] / self.step).clamp(24.0, 60000.0);
        // seldom changed, since each change moves the answers a little
        if !(self.steps as f64 >= want && self.steps as f64 <= 1.6 * want) {
            self.steps = (1.25 * want) as usize;
        }
    }

    /// Newton's method with step halving.
    fn newton(&mut self, mut z: Unknowns) -> Answer {
        self.settle(&mut z);
        let mut f = self.miss(&z);
        let mut seen: Vec<f64> = Vec::new();
        for i in 0..25 {
            let err = largest(&f);
            let stuck = i >= 5 && err > 0.3 * seen[i - 5];
            seen.push(err);
            if err < 0.01 * CLOSE || !err.is_finite() || stuck || self.spent() {
                break;
            }
            let goal = self.goal;
            let mut y = [0.0; WIDE];
            y[..UNKNOWNS].copy_from_slice(&z);
            let wide = self.slopes(&y, &|_| goal);
            let mut slopes = [[0.0; UNKNOWNS]; UNKNOWNS];
            for (row, from) in slopes.iter_mut().zip(&wide) {
                row.copy_from_slice(&from[..UNKNOWNS]);
            }
            let Some(step) = solve_linear(slopes, f) else { break };
            let mut share = 1.0;
            let mut better = None;
            while share > 0.01 {
                let mut next = z;
                for i in 0..UNKNOWNS {
                    next[i] -= share * step[i];
                }
                if [LENGTH, TIME].iter().all(|&i| next[i] > 0.2 * z[i] && next[i] < 5.0 * z[i]) {
                    let g = self.miss(&next);
                    if largest(&g) < err * (1.0 - 0.1 * share) {
                        better = Some((next, g));
                        break;
                    }
                }
                share *= 0.5;
            }
            let Some(next) = better else { break };
            (z, f) = next;
        }
        Answer { z, pace: self.pace, err: largest(&f) }
    }

    /// Changes the goal little by little and takes an answer along.  `change` gives the goal from 0, where
    /// `got` holds, to 1.  It follows the curve of answers by its own length, so it can go back for a while
    /// where the curve does.  If it gets lost, `partial` has the last answer.
    fn follow(&mut self, got: Answer, change: &dyn Fn(f64) -> Goal) -> Option<Answer> {
        let mut z = got.z;
        self.pace = got.pace;
        let mut y = [0.0; WIDE];
        let mut ahead = [0.0; WIDE];
        ahead[UNKNOWNS] = 1.0;
        let mut stride = 0.1;
        let mut most = 0.0_f64;
        self.partial = None;
        let enough = self.work.get() + self.patience;
        for _ in 0..300 {
            if self.spent() || self.work.get() > enough {
                return None;
            }
            self.goal = change(y[UNKNOWNS]);
            self.settle(&mut z);
            y[..UNKNOWNS].copy_from_slice(&z);
            // the curve's direction, in scaled unknowns
            let scale = scales(&y);
            let slopes = self.slopes(&y, change);
            let mut rows = [[0.0; WIDE]; WIDE];
            rows[..UNKNOWNS].copy_from_slice(&slopes);
            rows[UNKNOWNS] = ahead;
            for row in &mut rows[..UNKNOWNS] {
                for i in 0..WIDE {
                    row[i] *= scale[i];
                }
            }
            let mut right = [0.0; WIDE];
            right[UNKNOWNS] = 1.0;
            let Some(way) = solve_linear(rows, right) else { return None };
            let size = way.iter().map(|x| x * x).sum::<f64>().sqrt();
            if !size.is_finite() {
                return None;
            }
            ahead = way.map(|x| x / size);
            y = loop {
                let mut guess = y;
                for i in 0..WIDE {
                    guess[i] += stride * ahead[i] * scale[i];
                }
                if guess[UNKNOWNS] >= 1.0 {
                    // the end is in reach
                    let share = (1.0 - y[UNKNOWNS]) / (guess[UNKNOWNS] - y[UNKNOWNS]);
                    for i in 0..UNKNOWNS {
                        z[i] = y[i] + share * (guess[i] - y[i]);
                    }
                    self.goal = change(1.0);
                    let last = self.newton(z);
                    if last.err < CLOSE && (last.z[TIME] / z[TIME]).ln().abs() < 0.3 {
                        return Some(last);
                    }
                    self.goal = change(y[UNKNOWNS]);
                    z.copy_from_slice(&y[..UNKNOWNS]);
                    self.settle(&mut z);
                } else if let Some((new, rounds)) = self.correct(guess, &ahead, &scale, &slopes, change) {
                    if rounds <= 3 {
                        stride *= 1.8;
                    }
                    break new;
                }
                stride *= 0.35;
                if stride < 1e-5 {
                    return None;
                }
            };
            z.copy_from_slice(&y[..UNKNOWNS]);
            if y[UNKNOWNS] > most {
                most = y[UNKNOWNS];
                self.partial = Some((Answer { z, pace: self.pace, err: 0.0 }, most));
            }
            if y[UNKNOWNS] < -0.2 {
                break;
            }
        }
        None
    }

    fn wide_miss(&mut self, y: &Wide, change: &dyn Fn(f64) -> Goal) -> Unknowns {
        self.goal = change(y[UNKNOWNS]);
        let mut z: Unknowns = [0.0; UNKNOWNS];
        z.copy_from_slice(&y[..UNKNOWNS]);
        self.miss(&z)
    }

    fn slopes(&mut self, y: &Wide, change: &dyn Fn(f64) -> Goal) -> [Wide; UNKNOWNS] {
        let mut slopes = [[0.0; WIDE]; UNKNOWNS];
        let scale = scales(y);
        for i in 0..WIDE {
            let h = 1e-6 * scale[i];
            let mut moved = *y;
            moved[i] = y[i] + h;
            let up = self.wide_miss(&moved, change);
            moved[i] = y[i] - h;
            let down = self.wide_miss(&moved, change);
            for k in 0..UNKNOWNS {
                slopes[k][i] = (up[k] - down[k]) / (2.0 * h);
            }
        }
        slopes
    }

    /// Newton's method back to the curve, at right angles to it.
    fn correct(
        &mut self, guess: Wide, ahead: &Wide, scale: &Wide, slopes: &[Wide; UNKNOWNS], change: &dyn Fn(f64) -> Goal,
    ) -> Option<(Wide, usize)> {
        let mut y = guess;
        let mut slopes = *slopes;
        let mut before = f64::INFINITY;
        for round in 0..8 {
            let f = self.wide_miss(&y, change);
            let err = largest(&f);
            if err < CLOSE {
                return Some((y, round));
            }
            if !(err < 0.7 * before) || err > 1.0 {
                return None;
            }
            // the slopes at the last point do while they work
            if err > 0.05 * before || round == 1 && err > 1e-4 {
                slopes = self.slopes(&y, change);
            }
            before = err;
            let mut rows = [[0.0; WIDE]; WIDE];
            rows[..UNKNOWNS].copy_from_slice(&slopes);
            for i in 0..WIDE {
                rows[UNKNOWNS][i] = ahead[i] / scale[i];
            }
            let mut right = [0.0; WIDE];
            right[..UNKNOWNS].copy_from_slice(&f);
            let step = solve_linear(rows, right)?;
            for i in 0..WIDE {
                y[i] -= step[i];
            }
            if !(y[LENGTH] > 0.3 * guess[LENGTH] && y[TIME] > 0.3 * guess[TIME]) {
                return None;
            }
        }
        None
    }

    /// Costates that turn each element toward the ones wanted, and a length from the change of speed.
    fn guess(&self) -> Option<Unknowns> {
        let (r, v) = self.place(0.0);
        let (er, ev) = self.body(false, 0.0);
        let (here, there) = (elements(r, v), elements(er, ev));
        let (from, to) = if self.backward { (there, here) } else { (here, there) };
        // fastest changes at unit acceleration, averaged round the orbit
        let root = here[0].sqrt();
        let rates = [2.0 * here[0] * root, 1.5 * root, 1.5 * root, 0.3 * root, 0.3 * root];
        let mut wish = [0.0; 6];
        for i in 0..5 {
            wish[i] = (to[i] - from[i]) / (rates[i] * rates[i]);
        }
        // Edelbaum's change of speed between circular orbits, and a share for their shapes
        let (v0, v1) = (1.0 / from[0].sqrt(), 1.0 / to[0].sqrt());
        let turn = 2.0 * ((from[3] - to[3]).powi(2) + (from[4] - to[4]).powi(2)).sqrt().atan();
        let stretch = 0.6 * ((from[1] - to[1]).powi(2) + (from[2] - to[2]).powi(2)).sqrt() * v0.min(v1);
        let dv = (v0 * v0 + v1 * v1 - 2.0 * v0 * v1 * (PI / 2.0 * turn).min(PI).cos()).max(0.0).sqrt() + stretch;
        let time = dv / (self.accel * self.goal.push);
        let mut z = [0.0; UNKNOWNS];
        z[TIME] = time;
        z[SPENT] = dv;
        let (r, v) = self.place(time);
        let (p, q) = costates(r, v, &wish);
        let size = q.norm();
        for (i, x) in [p.x, p.y, p.z].into_iter().enumerate() {
            z[i] = x * self.pace / size;
        }
        for (i, x) in [q.x, q.y, q.z].into_iter().enumerate() {
            z[3 + i] = x / size;
        }
        let mut x = self.start(&z);
        let way = if self.backward { -1.0 } else { 1.0 };
        while (x[T] - if self.backward { time } else { 0.0 }) * way < time {
            x = self.advance(&x, self.step * way);
            z[LENGTH] += self.step;
            if !(z[LENGTH] < 1e4) {
                return None;
            }
        }
        Some(z)
    }
}

/// The unknowns and how far a change of the goal has come
const WIDE: usize = UNKNOWNS + 1;
type Wide = [f64; WIDE];

/// Sizes of the unknowns
fn scales(y: &Wide) -> Wide {
    let mut out = [1.0; WIDE];
    out[LENGTH] = y[LENGTH];
    out[TIME] = y[TIME];
    out[SPENT] = y[SPENT].abs().max(1e-2);
    out
}

fn largest(f: &Unknowns) -> f64 {
    f.iter().fold(0.0, |most: f64, v| if v.is_finite() { most.max(v.abs()) } else { f64::INFINITY })
}

/// A trip with any number of burns.
pub struct Spiral {
    /// Departure after t0, s
    pub delay: f64,
    /// Burns and coasts in turn
    pub phases: Vec<Phase>,
    /// After each step from the departure: time since then, position, velocity.  SI units, ICRF axes.
    pub path: Vec<(f64, Vec3, Vec3)>,
    /// The engine, not the budget, is the limit.
    pub limited: bool,
    /// Where it starts, if not at the place its task names
    pub start: Option<(Vec3, Vec3)>,
}

#[derive(Clone, Copy)]
pub struct Phase {
    pub burns: bool,
    /// Points of the path in it
    pub steps: usize,
    pub time: f64,
    pub dv: f64,
}

impl Spiral {
    /// Arrival after t0, s
    pub fn arrival(&self) -> f64 {
        self.delay + self.path.last().map_or(0.0, |p| p.0)
    }
}

/// Work allowed for one trip, in evaluations of `rate`.  This many take about 12 s.  To the orbit around the Sun it
/// is a sixth of this, as thrust.rs mostly manages those.
const MOST_WORK: usize = 200_000_000;
/// Easier trips to start from: how strong the engine is, and how far out the farther orbit is, on a logarithmic
/// scale where 0 is its real place and 1 the nearer orbit's.  In the order of how often they lead somewhere.
const STARTS: [(f64, f64); 17] = [
    (4.0, 0.75), (1.0, 0.7), (8.0, 0.85), (2.0, 0.75), (16.0, 0.8), (8.0, 0.6), (1.0, 0.9), (4.0, 0.9), (0.5, 0.75),
    (32.0, 0.8), (16.0, 0.9), (2.0, 0.5), (1.0, 0.5), (4.0, 0.6), (0.5, 0.9), (1.0, 0.0), (8.0, 0.95),
];
/// Sharpness of the throttle while searching and in the end
const SOFT: f64 = 20.0;
const HARD: f64 = 100.0;

/// The engine's push at the end nearer the Sun, as a share of the Sun's pull there, below which this is worth trying
const WEAK: f64 = 0.5;

/// The earliest arrival of a trip that may have the Sun at one end, if its engine is weak.  It comes with the task
/// it solves, which names a place on the orbit around the Sun instead of SUN.
pub fn plan(sky: &Sky, task: &Task, wait: bool, stop: &Stop) -> Option<(Task, Spiral)> {
    if task.origin.max(task.destination) >= FAR {
        return None; // no orbit to aim for
    }
    let mut one = *task;
    if task.origin == SUN {
        one.origin = sun_spot(task.destination, 0);
    } else if task.destination == SUN {
        one.destination = sun_spot(task.origin, 0);
    }
    let sun = task.origin == SUN || task.destination == SUN;
    let near = sky.facts(task.origin).axis.min(sky.facts(task.destination).axis) * AU;
    let far = sky.facts(task.origin).axis.max(sky.facts(task.destination).axis);
    // on the way from the Sun to the outer planets even a weak engine is soon the stronger one, and this fails
    if task.accel > WEAK * MU_SUN / (near * near) || sun && far > 5.0 {
        return None;
    }
    // changes of speed between circular orbits of the same sizes; for the real ones it takes a similar amount
    let (r0, r1) = (sky.facts(task.origin).axis, sky.facts(task.destination).axis);
    let change = |r: f64| (MU_SUN / (r * AU)).sqrt() * ((2.0 * (r0 + r1 - r) / (r0 + r1)).sqrt() - 1.0).abs();
    if task.budget < 0.5 * (change(r0) + change(r1)) {
        return None;
    }
    let trip = solve(sky, &one, wait, sun, stop)?;
    // the orbit around the Sun lies at the limit itself, if not a little inside
    let clear = trip.path.iter().all(|p| p.1.norm() > 0.98 * near.min(task.sun_min * AU));
    (clear && trip.arrival() < LONGEST).then_some((one, trip))
}

/// The earliest arrival for a weak engine.  `wait` allows trips that only work with a later departure.
/// `anywhere`: any place on the orbit of the body nearer the Sun will do.
fn solve(sky: &Sky, task: &Task, wait: bool, anywhere: bool, stop: &Stop) -> Option<Spiral> {
    let far = |body: usize| sky.place(body, task.t0).norm();
    let (r0, r1) = (far(task.origin), far(task.destination));
    let length = r0.max(r1);
    let speed = (MU_SUN / length).sqrt();
    let mut s = Shooting {
        sky,
        stop,
        task,
        backward: r1 > r0,
        length,
        speed,
        time: length / speed,
        accel: task.accel * length / (speed * speed),
        goal: REAL,
        step: 0.25,
        unit: [0.0; 6],
        pace: 1.0,
        steps: 0,
        partial: None,
        patience: 0,
        most: if anywhere { MOST_WORK / 6 } else { MOST_WORK },
        work: Default::default(),
    };
    for (patience, starts) in [(6_000_000, &STARTS[..]), (40_000_000, &STARTS[..6])] {
        s.patience = patience;
        for &(push, part) in starts {
            if s.spent() {
                return None;
            }
            let Some(free) = s.to_the_orbit((r0.min(r1) / length).powf(part), push) else { continue };
            let Some((got, on)) = s.real_ship(free) else {
                // other ways to start end up at the same trip to the orbit, so the budget is most likely too small
                break;
            };
            let found = if anywhere { Some((got, on)) } else { s.meet_on_budget(got, on, wait) };
            if let Some(trip) = found.and_then(|(got, on)| s.finish(got, on, wait)) {
                return Some(trip);
            }
        }
    }
    None
}

impl Shooting<'_> {
    fn spent(&self) -> bool {
        self.stop.asked() || self.work.get() > self.most
    }

    /// The soonest trip to the other orbit, anywhere on it, for constant acceleration and any budget.
    ///
    /// It solves a trip between nearer orbits first, starting `size` times as far from the Sun as the real one,
    /// with `push` times the acceleration, and moves on from there.
    fn to_the_orbit(&mut self, size: f64, push: f64) -> Option<Answer> {
        let easy = Goal { size, push, ..REAL };
        self.goal = easy;
        self.pace = 1.0;
        self.steps = 0;
        let z = self.guess()?;
        let mut got = self.newton(z);
        if got.err > CLOSE {
            self.goal = easy;
            self.pace = 1.0;
            let mut z = z;
            self.settle(&mut z);
            // where the guess does lead, and from there to the orbit
            let off = self.miss(&z);
            if largest(&off) > 3.0 {
                return None;
            }
            let start = Answer { z, pace: self.pace, err: 0.0 };
            got = self.follow(start, &|x| Goal { off: off.map(|o| o * (1.0 - x)), ..easy })?;
        }
        if size != 1.0 || push != 1.0 {
            got = self.follow(got, &|x| Goal { size: size.powf(1.0 - x), push: push.powf(1.0 - x), ..REAL })?;
        }
        self.goal = REAL;
        Some(got)
    }

    /// The same with the ship's own exhaust speed and budget.
    fn real_ship(&mut self, got: Answer) -> Option<(Answer, Goal)> {
        let lighter = self.speed / self.task.exhaust;
        let budget = self.task.budget / self.speed;
        let (mut on, mut got) = (self.goal, got);
        if got.z[SPENT] > budget {
            got = self.limit(got, on, budget)?;
            on.budget = Some(budget);
        }
        if lighter > 0.0 {
            got = self.follow(got, &|x| Goal { lighter: lighter * x, ..on })?;
            on.lighter = lighter;
        }
        self.within_budget(got, on)
    }

    /// The same trip on the ship's budget, if it takes more than that.
    fn within_budget(&mut self, mut got: Answer, mut on: Goal) -> Option<(Answer, Goal)> {
        let budget = self.task.budget / self.speed;
        if on.budget.is_none() && got.z[SPENT] > budget {
            // a budget that is just too small hardly tells which way to change
            let mut spend = budget;
            got = self.limit(got, on, spend).or_else(|| {
                spend *= 0.99;
                self.limit(got, on, spend)
            })?;
            on.budget = Some(spend);
        }
        Some((got, on))
    }

    /// Meets the body at the end instead of only reaching its orbit.
    fn meet(&mut self, mut got: Answer, on: Goal, wait: bool) -> Option<(Answer, Goal)> {
        let gap = self.gap(&mut got, on);
        // leaving later moves the gap down at this rate
        let turn = |start: bool| {
            let (r, v) = self.body(start, 0.0);
            (2.0 / r.norm() - v.dot(v)).powf(1.5)
        };
        let slip = turn(false) - turn(true);
        let later = if (gap > 0.0) == (slip > 0.0) { gap } else { gap - TAU * gap.signum() };
        let mut best: Option<(Answer, Goal)> = None;
        let sooner = |best: &mut Option<(Answer, Goal)>, new: Answer, on: Goal| {
            if best.is_none_or(|(b, g)| new.z[TIME] + on.delay < b.z[TIME] + g.delay) {
                *best = Some((new, on));
            }
        };
        let met = Goal { ahead: Some(0.0), ..on };
        // dawdle or speed up on the way, until the gap is a whole turn or none
        let other = later - TAU * later.signum();
        let dawdled = self.follow(got, &|x| Goal { ahead: Some(gap - later * x), ..on });
        for new in [dawdled, self.follow(got, &|x| Goal { ahead: Some(gap - other * x), ..on })].into_iter().flatten() {
            sooner(&mut best, new, met);
        }
        if dawdled.is_none() && later.is_finite() {
            // leave when the gap is none, then bring the departure forward as far as that goes
            if let Some((new, delay)) = self.after_waiting(got, on, later / slip, slip) {
                let there = Goal { delay, ..met };
                if wait {
                    sooner(&mut best, new, there);
                }
                match self.follow(new, &|x| Goal { delay: delay * (1.0 - x), ..met }) {
                    Some(now) => sooner(&mut best, now, met),
                    None if wait => {
                        if let Some((part, x)) = self.partial {
                            sooner(&mut best, part, Goal { delay: delay * (1.0 - x), ..met });
                        }
                    }
                    None => {}
                }
            }
        }
        best
    }

    /// Meets the body without spending more than the ship has.
    fn meet_on_budget(&mut self, got: Answer, on: Goal, wait: bool) -> Option<(Answer, Goal)> {
        // catching up with the body may take more than the budget
        let found = self.meet(got, on, wait).and_then(|(got, on)| self.within_budget(got, on));
        if found.is_some() || on.budget.is_some() {
            return found;
        }
        // A budget below what the trip to the orbit takes makes the ship coast at times, which leaves it free to
        // dawdle.  Then allow more again, as far as that goes.
        let budget = self.task.budget / self.speed;
        let least = 0.97 * got.z[SPENT];
        let thrifty = self.limit(got, on, least)?;
        let (got, on) = self.meet(thrifty, Goal { budget: Some(least), ..on }, wait)?;
        let more = |x: f64| Goal { budget: Some(least * (budget / least).powf(x)), ..on };
        match self.follow(got, &more) {
            Some(all) => Some((all, more(1.0))),
            None => Some(self.partial.map_or((got, on), |(part, x)| (part, more(x)))),
        }
    }

    /// The departure for which the trip to the orbit meets the body too, from a first guess of it.
    fn after_waiting(&mut self, mut got: Answer, on: Goal, first: f64, slip: f64) -> Option<(Answer, f64)> {
        let (mut from, mut to) = (0.0, first);
        for _ in 0..4 {
            got = self.follow(got, &|x| Goal { delay: from + (to - from) * x, ..on })?;
            from = to;
            let left = self.gap(&mut got, Goal { delay: to, ..on });
            if left.abs() < 0.01 {
                let new = self.follow(got, &|x| Goal { delay: to, ahead: Some(left * (1.0 - x)), ..on })?;
                return Some((new, to));
            }
            to = (to + left / slip).max(0.0);
        }
        None
    }

    /// How far ahead of the body the ship comes out, rad.
    fn gap(&mut self, got: &mut Answer, on: Goal) -> f64 {
        self.goal = on;
        self.pace = got.pace;
        self.settle(&mut got.z);
        got.pace = self.pace;
        let (r, v) = self.body(false, got.z[TIME]);
        let x = self.fly(&got.z, |_| {});
        wrap(elements(get(&x, 0), get(&x, 3))[PLACE] - elements(r, v)[PLACE])
    }

    /// From an answer for any budget to one for this, which is smaller.
    fn limit(&mut self, got: Answer, on: Goal, budget: f64) -> Option<Answer> {
        self.goal = on;
        self.pace = got.pace;
        let mut z = got.z;
        self.settle(&mut z);
        let mut least = f64::INFINITY;
        self.fly(&z, |x| least = least.min(get(x, 9).norm()));
        // turn the engine down a little where it does least
        let whole = z[SPENT];
        self.goal.budget = Some(whole);
        z[SPENT] = 0.9 * least;
        let mut first = 0.0;
        for _ in 0..20 {
            let x = self.fly(&z, |_| {});
            first = if self.backward { whole - x[DV] } else { x[DV] };
            if first > budget {
                break;
            }
            z[SPENT] *= 0.85;
        }
        self.goal.budget = Some(first);
        let off = self.miss(&z);
        let start = Answer { z, pace: self.pace, err: 0.0 };
        self.follow(start, &|x| Goal {
            budget: Some(first * (budget / first).powf(x)),
            off: off.map(|o| o * (1.0 - x)),
            ..on
        })
    }

    /// Solves once more with a sharp throttle and fine steps, and writes the trip down.  `wait`: coasting along
    /// with the origin counts as waiting there.
    fn finish(&mut self, mut got: Answer, on: Goal, wait: bool) -> Option<Spiral> {
        let mut last = on;
        if on.budget.is_some() {
            if let Some(sharp) = self.follow(got, &|x| Goal { sharp: SOFT * (HARD / SOFT).powf(x), ..on }) {
                got = sharp;
                last.sharp = HARD;
            }
        }
        let coarse = self.step;
        self.step = 0.4 * coarse;
        self.goal = last;
        self.pace = got.pace;
        let fine = self.newton(got.z);
        self.step = coarse;
        if fine.err > CLOSE {
            return None;
        }
        let z = fine.z;
        let start = self.start(&z);
        let mut states = vec![start];
        self.fly(&z, |x| states.push(*x));
        if self.backward {
            states.reverse();
        }
        // Where the throttle can't be made sharp, the budget is only just enough, and the engine runs for long at a
        // small part of its thrust.
        let running = if on.budget.is_some() && last.sharp < HARD { 0.003 } else { 0.5 };
        let burns = |x: &State| self.throttle(get(x, 9).norm(), x[M]) > running;
        if !states.iter().any(burns) {
            return None;
        }
        let mut waited = 0.0;
        if wait {
            let idle = states.iter().skip(1).take_while(|x| !burns(x)).count();
            waited = states[idle][T] - states[0][T];
            states.drain(..idle);
        }
        let first = states[0];
        let mut out = Spiral {
            delay: (last.delay + waited) * self.time,
            phases: Vec::new(),
            path: Vec::new(),
            limited: last.budget.is_none(),
            start: Some((untilt(get(&first, 0)) * self.length, untilt(get(&first, 3)) * self.speed)),
        };
        for pair in states.windows(2) {
            let (a, b) = (&pair[0], &pair[1]);
            let on = burns(b);
            let step = Phase { burns: on, steps: 1, time: (b[T] - a[T]) * self.time, dv: (b[DV] - a[DV]) * self.speed };
            match out.phases.last_mut() {
                Some(p) if p.burns == on => {
                    p.steps += 1;
                    p.time += step.time;
                    p.dv += step.dv;
                }
                _ => out.phases.push(step),
            }
            let place = untilt(get(b, 0)) * self.length;
            out.path.push(((b[T] - first[T]) * self.time, place, untilt(get(b, 3)) * self.speed));
        }
        // the little that the engine still does in a coast goes with the burn before it
        for i in 1..out.phases.len() {
            if !out.phases[i].burns {
                out.phases[i - 1].dv += std::mem::take(&mut out.phases[i].dv);
            }
        }
        Some(out)
    }
}
