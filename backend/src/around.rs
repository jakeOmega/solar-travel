//! Bends a direct trip around the Sun when it would pass too close.
//!
//! The best path that must keep a distance from the Sun touches that distance at one point.  There the
//! costate p jumps along the line from the Sun, by an unknown amount; the rest of the method is that of
//! thrust.rs.  A long burn bends the path by itself, but a fast coasting ship needs a burn on the way,
//! around the touch.  So a trip has up to six phases: burn, coast, burn, touch, burn, coast, burn.
//!
//! The path that ignores the limit solves the problem for a limit equal to its own closest approach.
//! From there the limit grows step by step to the real one, and phases come and go as needed.
//!
//! A ship that doesn't stop has no last burn.  Its phase keeps next to no length, and q ends at 0 instead of the speed
//! matching.
use crate::bodies::MU_SUN;
use crate::lambert::{lambert, POLE};
use crate::thrust::{burn_down, burn_up, coast_grid, costates, largest, Answer, Flight, Full, Phase, Shooting, FLIP, NOTHING};
use crate::vector::{solve_linear, vec3, Vec3};

const PHASES: usize = 6;

/// Costates p and q at departure, budget multiplier m at departure, lengths of the phases, p after the
/// touch.  The last follows from the others and the size of the jump, but a small error in it grows so
/// much along a coast that Newton's method does far better with it as an unknown.
const UNKNOWNS: usize = 7 + PHASES + 3;
/// Where the lengths of the phases are
const TIMES: std::ops::Range<usize> = 7..7 + PHASES;
type Unknowns = [f64; UNKNOWNS];

/// Integration steps in a phase, for the way to the answer and for the answer itself.
const STEPS: [usize; 2] = [80, 160];

/// Where the touch is.
#[derive(Clone, Copy, PartialEq)]
enum Shape {
    FirstBurn,
    Coast,
    LastBurn,
    /// In a burn of its own
    ExtraBurn,
    /// In a coast after the extra burn
    AfterExtra,
    /// In a coast before the extra burn
    BeforeExtra,
}

impl Shape {
    fn has(self, phase: usize) -> bool {
        match self {
            Shape::FirstBurn => phase >= 2,
            Shape::LastBurn => phase <= 3,
            Shape::Coast => phase != 2 && phase != 3,
            _ => true,
        }
    }

    /// Which phases are burns
    fn burns(self) -> [bool; PHASES] {
        match self {
            Shape::AfterExtra => [true, false, true, false, false, true],
            Shape::BeforeExtra => [true, false, false, true, false, true],
            _ => [true, false, true, true, false, true],
        }
    }

    /// The touch comes before this phase.
    fn touch(self) -> usize {
        match self {
            Shape::AfterExtra => 4,
            Shape::BeforeExtra => 2,
            _ => 3,
        }
    }

    /// Three burns.  Phases where one starts or ends; the ship thrusts where W > m.
    fn switches(self) -> Option<[usize; 4]> {
        match self {
            Shape::ExtraBurn => Some([0, 1, 3, 4]),
            Shape::AfterExtra => Some([0, 1, 2, 4]),
            Shape::BeforeExtra => Some([0, 2, 3, 4]),
            _ => None,
        }
    }
}

/// The costate p after the touch
fn after(z: &Unknowns) -> Vec3 {
    vec3(z[TIMES.end], z[TIMES.end + 1], z[TIMES.end + 2])
}

#[derive(Clone)]
struct Bent {
    z: Unknowns,
    shape: Shape,
    limited: bool,
    ends: [Flight; PHASES],
    /// How much p jumps away from the Sun, which is below 0 where the limit binds
    jump: f64,
    err: f64,
}

struct Bend<'a, 'b> {
    on: &'a Shooting<'b>,
    /// Distance of the touch from the Sun
    radius: f64,
    shape: Shape,
    limited: bool,
    /// Step shares of each phase
    steps: [Vec<f64>; PHASES],
    /// Fixes the scale of the costates
    unit: [f64; 6],
}

impl Bend<'_, '_> {
    /// How far the flight with these unknowns misses its conditions, the state after each phase, and the jump.
    fn miss(&self, z: &Unknowns, mut keep: impl FnMut(usize, &Flight)) -> (Unknowns, [Flight; PHASES], f64) {
        let on = self.on;
        let (p, q) = costates(z);
        let mut x = Flight { p, q, m: z[6], ..on.start };
        let mut ends = [x; PHASES];
        let mut touch = x;
        for phase in 0..PHASES {
            if phase == self.shape.touch() {
                touch = x;
                x.p = after(z);
            }
            if self.shape.has(phase) {
                let power = if self.shape.burns()[phase] { 1.0 } else { 0.0 };
                x = x.fly(z[TIMES.start + phase], &self.steps[phase], power, &on.on, |x| keep(phase, x));
            }
            ends[phase] = x;
        }
        let total: f64 = z[TIMES].iter().sum();
        let (dr, du) = on.gap(&x, total);
        let size: f64 = self.unit.iter().zip(z).map(|(a, b)| a * b).sum();
        let mut f = [0.0; UNKNOWNS];
        let end = if on.task.stops { du } else { x.q };
        f[..6].copy_from_slice(&[dr.x, dr.y, dr.z, end.x, end.y, end.z]);
        f[6] = size - 1.0;
        f[15] = touch.r.norm() - self.radius;
        f[7] = touch.r.dot(touch.u) / touch.r.norm();
        // spare budget is worth nothing
        f[8] = if self.limited { x.m } else { (x.dv - on.budget) / on.budget.min(1.0) };
        let w = |phase: usize| ends[phase].switch(on.on.c);
        let over = |phase: usize| w(phase) - ends[phase].m;
        if let Some(switches) = self.shape.switches() {
            for (k, phase) in switches.into_iter().enumerate() {
                f[9 + k] = over(phase);
            }
            if !on.task.stops {
                f[12] = z[TIMES.end - 1] - NOTHING;
            }
        } else {
            let (from, to) = if self.shape == Shape::LastBurn { (0, 1) } else if self.shape == Shape::Coast { (0, 4) } else { (3, 4) };
            f[9] = if on.task.stops { w(to) - w(from) } else { z[TIMES.end - 1] - NOTHING };
            f[10] = if self.limited { z[8] + z[11] - FLIP * total } else { over(from) };
            // the phases left out have no length
            for (k, phase) in (0..PHASES).filter(|&phase| !self.shape.has(phase)).enumerate() {
                f[11 + k] = z[TIMES.start + phase];
            }
        }
        // p may only jump along the line from the Sun
        let out = touch.r / touch.r.norm();
        let across = out.cross(touch.u);
        let across = across / across.norm().max(1e-30);
        let change = after(z) - touch.p;
        f[13] = change.dot(across);
        f[14] = change.dot(across.cross(out));
        (f, ends, change.dot(out))
    }

    /// Newton's method with step halving.
    fn solve(&mut self, mut z: Unknowns, enough: f64) -> Bent {
        let size: f64 = z[..6].iter().map(|x| x * x).sum();
        for i in 0..6 {
            self.unit[i] = z[i] / size;
        }
        let (mut f, mut ends, mut jump) = self.miss(&z, |_, _| {});
        let mut seen: Vec<f64> = Vec::new();
        for i in 0..30 {
            let err = largest(&f);
            let stuck = i >= 6 && err > 0.5 * seen[i - 6];
            seen.push(err);
            if err < enough || !err.is_finite() || stuck || self.on.stop.asked() {
                break;
            }
            let mut slopes = [[0.0; UNKNOWNS]; UNKNOWNS];
            for i in 0..UNKNOWNS {
                let h = 1e-7 * z[i].abs().max(1e-3);
                let beside = |h: f64| {
                    let mut moved = z;
                    moved[i] += h;
                    self.miss(&moved, |_, _| {}).0
                };
                let (up, down) = (beside(h), beside(-h));
                for k in 0..UNKNOWNS {
                    slopes[k][i] = (up[k] - down[k]) / (2.0 * h);
                }
            }
            let Some(step) = solve_linear(slopes, f) else { break };
            let mut share = 1.0;
            let mut better = None;
            while share > 1e-3 {
                let mut next = z;
                for i in 0..UNKNOWNS {
                    next[i] -= share * step[i];
                }
                // a phase may shrink a little past nothing, which tells that it has to go
                let total: f64 = next[TIMES].iter().sum();
                let extra = self.shape != Shape::ExtraBurn || next[9].min(next[10]) > -0.3 * (next[9] + next[10]);
                if extra && next[TIMES].iter().all(|&t| t > -0.2 * total) {
                    let (g, x, j) = self.miss(&next, |_, _| {});
                    if largest(&g) < err * (1.0 - 0.1 * share) {
                        better = Some((next, g, x, j));
                        break;
                    }
                }
                share *= 0.5;
            }
            let Some(next) = better else { break };
            (z, f, ends, jump) = next;
        }
        Bent { z, shape: self.shape, limited: self.limited, ends, jump, err: largest(&f) }
    }

    /// Spreads the steps of each phase: finer near the Sun.
    fn spread(&mut self, z: &Unknowns, count: usize) {
        let (p, q) = costates(z);
        let mut x = Flight { p, q, m: z[6], ..self.on.start };
        for phase in 0..PHASES {
            if phase == self.shape.touch() {
                x.p = after(z);
            }
            let time = z[TIMES.start + phase];
            let even = vec![1.0 / count as f64; count];
            self.steps[phase] = even;
            if !self.shape.has(phase) {
                continue;
            }
            if !self.shape.burns()[phase] {
                self.steps[phase] = coast_grid(x.r, x.u, time, count, self.on.on.mu);
                x = x.fly(time, &self.steps[phase], 0.0, &self.on.on, |_| {});
                continue;
            }
            // half the steps evenly, half by r^1.5
            let mut wanted = Vec::with_capacity(count);
            let mut far = x.r.norm();
            x = x.fly(time, &self.steps[phase], 1.0, &self.on.on, |x| {
                let r = x.r.norm();
                wanted.push((0.5 * (far + r)).powf(-1.5));
                far = r;
            });
            let sum: f64 = wanted.iter().sum();
            if !sum.is_finite() {
                continue;
            }
            // share of the steps used up at the end of each piece
            let mut used = 0.0;
            let mut marks = vec![0.0];
            for w in &wanted {
                used += 0.5 * w / sum + 0.5 / count as f64;
                marks.push(used);
            }
            let mut at = 0;
            let mut before = 0.0;
            let mut steps = Vec::with_capacity(count);
            for i in 1..=count {
                let goal = used * i as f64 / count as f64;
                while at + 1 < count && marks[at + 1] < goal {
                    at += 1;
                }
                let place = (at as f64 + (goal - marks[at]) / (marks[at + 1] - marks[at])) / count as f64;
                steps.push(place - before);
                before = place;
            }
            self.steps[phase] = steps;
        }
    }

    /// The phases that fit an answer better than its own, if any.  Err if the answer is too far from fitting any.
    fn reshape(&self, got: &Bent) -> Result<Option<(Unknowns, Shape, bool)>, ()> {
        let mut z = got.z;
        let total: f64 = z[TIMES].iter().sum();
        let none = 1e-9 * total;
        let mut shape = got.shape;
        let t = &mut z[TIMES];
        // without a last burn the ship coasts to the end
        if !self.on.task.stops && t[4] < -none {
            return Err(());
        }
        match got.shape {
            Shape::Coast if t[1] < -none => {
                shape = Shape::FirstBurn;
                (t[2], t[3], t[4]) = (t[0], 1e-4 * total, t[4] + t[1]);
                (t[0], t[1]) = (0.0, 0.0);
            }
            Shape::Coast if t[4] < -none => {
                shape = Shape::LastBurn;
                (t[1], t[2], t[3]) = (t[1] + t[4], 1e-4 * total, t[5]);
                (t[4], t[5]) = (0.0, 0.0);
            }
            Shape::FirstBurn if t[3] < -none => {
                shape = Shape::Coast;
                (t[0], t[1], t[2], t[3]) = (t[2], 1e-4 * total, 0.0, 0.0);
            }
            Shape::LastBurn if t[2] < -none => {
                shape = Shape::Coast;
                (t[4], t[5], t[2], t[3]) = (1e-4 * total, t[3], 0.0, 0.0);
            }
            Shape::ExtraBurn if t[2] + t[3] < 1e-6 * total => {
                shape = Shape::Coast;
                (t[2], t[3]) = (0.0, 0.0);
            }
            Shape::ExtraBurn if t[3] < -none => {
                shape = Shape::AfterExtra;
                (t[2], t[3], t[4]) = (t[2] + t[3], -t[3], t[4] + t[3]);
            }
            Shape::ExtraBurn if t[2] < -none => {
                shape = Shape::BeforeExtra;
                (t[1], t[2], t[3]) = (t[1] + t[2], -t[2], t[3] + t[2]);
            }
            Shape::AfterExtra if t[3] < -none => {
                shape = Shape::ExtraBurn;
                (t[2], t[3], t[4]) = (t[2] + t[3], -t[3], t[4] + t[3]);
            }
            Shape::BeforeExtra if t[2] < -none => {
                shape = Shape::ExtraBurn;
                (t[1], t[2], t[3]) = (t[1] + t[2], -t[2], t[3] + t[2]);
            }
            Shape::AfterExtra if t[2] < 1e-6 * total => {
                shape = Shape::Coast;
                (t[1], t[2], t[3]) = (t[1] + t[2] + t[3], 0.0, 0.0);
            }
            Shape::BeforeExtra if t[3] < 1e-6 * total => {
                shape = Shape::Coast;
                (t[4], t[2], t[3]) = (t[4] + t[2] + t[3], 0.0, 0.0);
            }
            Shape::ExtraBurn if t[1] < -none => {
                shape = Shape::FirstBurn;
                (t[0], t[1], t[2]) = (0.0, 0.0, t[0] + t[1] + t[2]);
            }
            Shape::ExtraBurn if t[4] < -none => {
                shape = Shape::LastBurn;
                (t[3], t[4], t[5]) = (t[3] + t[4] + t[5], 0.0, 0.0);
            }
            _ => {}
        }
        if shape != got.shape {
            return Ok(Some((z, shape, got.limited)));
        }
        let coast = z[8] + z[11];
        if got.limited && got.ends[PHASES - 1].dv > self.on.budget * (1.0 + 1e-9) {
            return Ok(Some((z, shape, false)));
        }
        if !got.limited && shape.switches().is_none() && coast < FLIP * total * (1.0 - 1e-9) {
            return Ok(Some((z, shape, true)));
        }
        if got.limited || shape.switches().is_some() {
            return Ok(None);
        }

        // Is thrust worth its price where the ship coasts, or not worth it where the ship burns?
        let c = self.on.on.c;
        let mut worth: [Vec<f64>; PHASES] = Default::default();
        self.miss(&z, |phase, x| worth[phase].push(x.switch(c) - x.m));
        // time from the start of a phase to the end of a step
        let time = |phase: usize, step: usize| z[TIMES.start + phase] * self.steps[phase][..=step].iter().sum::<f64>();
        let small = 1e-6;
        match shape {
            Shape::Coast => {
                let touch = worth[1].last().copied().unwrap_or(0.0);
                // The extra burn grows from nothing.  Much too late to start it here, so come in smaller steps.
                if touch > 0.1 * got.ends[0].m {
                    return Err(());
                }
                if touch > small {
                    let from = worth[1].iter().rposition(|&w| w < 0.0).unwrap_or(0);
                    let to = worth[4].iter().position(|&w| w < 0.0).unwrap_or(0);
                    let (before, after) = (z[8] - time(1, from), time(4, to));
                    z[8] -= before;
                    z[11] -= after;
                    (z[9], z[10]) = (before, after);
                    return Ok(Some((z, Shape::ExtraBurn, false)));
                }
            }
            Shape::FirstBurn => {
                let ends = (worth[2].iter().position(|&w| w < -small), worth[2].iter().rposition(|&w| w < -small));
                let (Some(from), Some(to)) = ends else { return Ok(None) };
                (z[7], z[8], z[9]) = (time(2, from), time(2, to) - time(2, from), z[9] - time(2, to));
                if z[8] > 0.0 && z[9] > 0.0 {
                    return Ok(Some((z, Shape::ExtraBurn, false)));
                }
            }
            Shape::LastBurn => {
                let ends = (worth[3].iter().position(|&w| w < -small), worth[3].iter().rposition(|&w| w < -small));
                let (Some(from), Some(to)) = ends else { return Ok(None) };
                (z[10], z[11], z[12]) = (time(3, from), time(3, to) - time(3, from), z[10] - time(3, to));
                if z[10] > 0.0 && z[11] > 0.0 {
                    return Ok(Some((z, Shape::ExtraBurn, false)));
                }
            }
            _ => {}
        }
        Ok(None)
    }

    /// Solves with whatever phases it takes.
    fn settle(&mut self, mut z: Unknowns, enough: f64) -> Option<Bent> {
        for _ in 0..6 {
            let got = self.solve(z, enough);
            if !(got.err < 1e-6) {
                return None;
            }
            let Some((next, shape, limited)) = self.reshape(&got).ok()? else { return Some(got) };
            (z, self.shape, self.limited) = (next, shape, limited);
            self.spread(&z, self.steps[0].len());
        }
        None
    }

    /// Moves the touch out to `radius`.
    fn grow(&mut self, mut got: Bent, radius: f64) -> Option<Bent> {
        let mut step = 0.2 * (radius - self.radius);
        let mut last: Option<(f64, Bent)> = None;
        let least = 1e-5 * step.abs();
        while self.radius < radius {
            if self.on.stop.asked() {
                return None;
            }
            let at = self.radius;
            let to = if at + 1.01 * step > radius { radius } else { at + step };
            let mut z = got.z;
            if let Some((before, old)) = &last {
                if old.shape == got.shape && old.limited == got.limited {
                    for i in 0..UNKNOWNS {
                        z[i] += (z[i] - old.z[i]) / (at - before) * (to - at);
                    }
                }
            }
            self.radius = to;
            let steps = self.steps.clone();
            match self.settle(z, 1e-8) {
                Some(new) => {
                    last = Some((at, std::mem::replace(&mut got, new)));
                    step *= 2.0;
                    self.spread(&got.z, STEPS[0]);
                }
                None => {
                    (self.radius, self.shape, self.limited, self.steps) = (at, got.shape, got.limited, steps);
                    step /= 3.0;
                    if step < least {
                        return None;
                    }
                }
            }
        }
        Some(got)
    }
}

impl Shooting<'_> {
    /// Unknowns for a trip with an extra burn at its closest point to the Sun, from instant burns and
    /// coasting arcs between their effective instants, as in the fast model.  `place` is about that point,
    /// `share` about its place in time, as a share of the trip, and `total` the time without it, s.
    /// `backward`: against the planets.  It moves the point to where the trip is shortest.
    fn aim(&self, place: Vec3, share: f64, total: f64, backward: bool) -> Option<(f64, Unknowns)> {
        let task = self.task;
        let leave = task.t0 + self.delay;
        struct Model {
            cost: f64,
            place: Vec3,
            r1: Vec3,
            w: [Vec3; 3],
            kicks: [Vec3; 3],
            burns: [f64; 3],
            arcs: [f64; 2],
        }
        let far = place.norm();
        let model = |mut place: Vec3, share: f64, total: f64| -> Option<Model> {
            let (mut lag1, mut lag2) = (0.0, 0.0);
            let mut out = None;
            for _ in 0..7 {
                let arcs = [share * total - lag1, (1.0 - share) * total - lag2];
                if !(arcs[0] > 0.0 && arcs[1] > 0.0) {
                    return None;
                }
                let (r1, v1) = self.sky.state(task.origin, leave + lag1);
                let (r2, v2) = self.sky.state(task.destination, leave + total - lag2);
                let (w1, x1) = lambert(r1, place, arcs[0], MU_SUN, backward)?;
                let (x2, w2) = lambert(place, r2, arcs[1], MU_SUN, backward)?;
                let kicks = [w1 - v1, x2 - x1, if task.stops { v2 - w2 } else { Vec3::ZERO }];
                if kicks.iter().any(|k| !(k.norm() < 0.99 * task.c)) {
                    return None;
                }
                let dv = kicks.map(|k| task.c * (k.norm() / task.c).atanh());
                let lighter = |used: f64| task.accel * (used / task.exhaust).min(60.0).exp();
                let (b1, d1) = burn_up(dv[0] / task.c, task.accel, task.exhaust, task.c);
                let (b2, d2) = burn_down(dv[2] / task.c, lighter(dv[0] + dv[1]), task.exhaust, task.c);
                lag1 = b1 - d1 / kicks[0].norm().max(1e-9);
                lag2 = b2 - d2 / kicks[2].norm().max(1e-9);
                let burns = [b1, dv[1] / lighter(dv[0]), b2];
                out = Some(Model { cost: dv.iter().sum(), place, r1, w: [w1, x2, w2], kicks, burns, arcs });
                // the ship has to pass the point neither coming closer nor going away
                let pass = x1 + x2;
                place = place - pass * (place.dot(pass) / pass.dot(pass));
                place = place * (far / place.norm());
            }
            out
        };
        // the shortest time that fits the budget
        let shortest = |place: Vec3, share: f64, from: f64, most: f64| -> Option<f64> {
            let fits = |total: f64| model(place, share, total).is_some_and(|m| m.cost <= task.budget);
            let (mut low, mut high) = (from, from);
            while !fits(high) {
                low = high;
                high *= 1.1;
                if high > most {
                    return None;
                }
            }
            while high - low > 1e-7 * high {
                let middle = 0.5 * (low + high);
                *(if fits(middle) { &mut high } else { &mut low }) = middle;
            }
            Some(high)
        };
        let side = place.cross(self.sky.place(task.destination, leave + total) - self.start.r * self.length);
        let up = side / side.norm();
        // a coarse look around, then ever smaller steps from the best
        let mut best: Option<(f64, Vec3, f64)> = None;
        for turn in [0.0, 0.5, -0.5, 1.2, -1.2] {
            for change in [0.0, 0.1, -0.1, 0.25, -0.25, 0.5, -0.5] {
                let to = place * f64::cos(turn) + up * (far * f64::sin(turn));
                let when = share + change * share.min(1.0 - share);
                let most = best.map_or(4.0 * total, |b| b.0);
                if best.is_some() && !model(to, when, most).is_some_and(|m| m.cost < task.budget) {
                    continue;
                }
                if let Some(time) = shortest(to, when, 0.98 * total, 1.2 * most) {
                    if time < most {
                        best = Some((time, to, when));
                    }
                }
            }
        }
        let (mut high, mut place, mut share) = best?;
        let mut step = 0.1;
        for _ in 0..200 {
            if step < 1e-4 || self.stop.asked() {
                break;
            }
            let mut better = false;
            for (x, y) in [(1.0, 0.0), (0.0, 0.2 * share.min(1.0 - share))] {
                for sign in [step, -step] {
                    let to = place + up * (x * sign * far);
                    let to = to * (far / to.norm());
                    let when = share + y * sign;
                    if !model(to, when, high * (1.0 - 1e-6)).is_some_and(|m| m.cost < task.budget) {
                        continue;
                    }
                    if let Some(time) = shortest(to, when, 0.9 * high, 1.2 * high).filter(|&t| t < high) {
                        (place, share, high) = (to, when, time);
                        better = true;
                        break;
                    }
                }
            }
            if !better {
                step *= 0.4;
            }
        }
        let Model { place, r1, w, kicks, burns, arcs, .. } = model(place, share, high)?;

        // W = m = 1 at every burn
        let toward = kicks.map(|k| k / k.norm().max(1e-9));
        let coast = |r: Vec3, w: Vec3| {
            let gamma = 1.0 / (1.0 - w.dot(w) / (task.c * task.c)).sqrt();
            (Flight::coasting(r / self.length, w * (gamma / self.speed)), gamma)
        };
        let ((x, g1), (y, g2)) = (coast(r1, w[0]), coast(place, w[1]));
        let times = arcs.map(|t| t / self.time);
        let first = coast_grid(x.r, x.u, times[0], STEPS[1], self.on.mu);
        let second = coast_grid(y.r, y.u, times[1], STEPS[1], self.on.mu);
        let p = x.primer(toward[0] / g1, toward[1] / g1, times[0], &first, &self.on)?;
        let after = y.primer(toward[1] / g2, toward[2] / g2, times[1], &second, &self.on)?;
        // W rises from m to the touch and falls back, which divides the burn there
        let rising = -Flight { p, q: toward[0] / g1, ..x }.fly(times[0], &first, 0.0, &self.on, |_| {}).p.dot(toward[1]);
        let falling = after.dot(toward[1]);
        let part = if rising > 0.0 && falling > 0.0 { falling / (rising + falling) } else { 0.5 };
        let q = toward[0] + p * (burns[0] / self.time);
        let size = (p.dot(p) + q.dot(q)).sqrt();
        let (p, q, after, t) = (p / size, q / size, after / size, burns.map(|b| b / self.time));
        let (there, total) = (share * high / self.time, high / self.time);
        let coasts = (there - t[0] - part * t[1], total - there - t[2] - (1.0 - part) * t[1]);
        if !(coasts.0 > 0.0 && coasts.1 > 0.0) {
            return None;
        }
        Some((high, [
            p.x, p.y, p.z, q.x, q.y, q.z, 1.0 / size,
            t[0], coasts.0, part * t[1], (1.0 - part) * t[1], coasts.1, t[2].max(NOTHING),
            after.x, after.y, after.z,
        ]))
    }

    /// Bends the path of an answer to stay `limit` from the Sun.  None if it can't.
    pub fn bend(&self, answer: &Answer, limit: f64) -> Option<Full> {
        let limit = limit / self.length;
        // the closest point, as the share of its phase
        let (mut near, mut count) = ((f64::INFINITY, 0), 0);
        let mut there = answer.end;
        self.miss(&answer.z, |x| {
            let r = x.r.norm();
            if r < near.0 {
                near = (r, count);
                there = *x;
            }
            count += 1;
        });
        let (burn, coast) = (&self.burn[0], &self.coast[0]);
        let spot = near.1;
        let (shape, share) = if spot < burn.len() {
            (Shape::FirstBurn, burn[..=spot].iter().sum::<f64>())
        } else if spot < burn.len() + coast.len() {
            (Shape::Coast, coast[..=spot - burn.len()].iter().sum())
        } else {
            (Shape::LastBurn, burn[..=spot - burn.len() - coast.len()].iter().sum())
        };
        let (p, q) = (&answer.z[..6], &answer.z[6..9]);
        let mut z = [0.0; UNKNOWNS];
        z[..6].copy_from_slice(p);
        z[6] = answer.z[9];
        z[TIMES.end..].copy_from_slice(&[there.p.x, there.p.y, there.p.z]);
        let (first, middle, last) = (q[0], q[1], q[2]);
        z[TIMES].copy_from_slice(&match shape {
            Shape::FirstBurn => [0.0, 0.0, first * share, first * (1.0 - share), middle, last],
            Shape::Coast => [first, middle * share, 0.0, 0.0, middle * (1.0 - share), last],
            _ => [first, middle, last * share, last * (1.0 - share), 0.0, 0.0],
        });
        let mut on = Bend {
            on: self,
            radius: near.0,
            shape,
            limited: self.limited,
            steps: Default::default(),
            unit: [0.0; 6],
        };
        // Most fast trips need an extra burn, which can be guessed at once.  Otherwise the limit has to grow.
        let total: f64 = z[TIMES].iter().sum();
        let before = z[TIMES][..3].iter().sum::<f64>() / total;
        let mut start = None;
        // If the guess leads nowhere, one for a point nearer the Sun may, and then the limit grows from there.
        for closer in if self.limited { &[][..] } else { &[1.0, 0.8, 0.6] } {
            let radius = closer * limit;
            if radius < 1.05 * near.0 || start.is_some() {
                break;
            }
            let place = there.r * (radius / near.0 * self.length);
            // past the Sun on the same side, or on the other
            let backward = there.r.cross(there.u).dot(POLE) < 0.0;
            let mut guesses: Vec<(f64, Unknowns)> = [(place, backward), (place * -1.0, !backward)]
                .into_iter()
                .filter_map(|(place, backward)| self.aim(place, before, total * self.time, backward))
                .collect();
            guesses.sort_by(|a, b| a.0.total_cmp(&b.0));
            for (_, z) in guesses {
                (on.radius, on.shape, on.limited) = (radius, Shape::ExtraBurn, false);
                on.spread(&z, STEPS[0]);
                start = on.settle(z, 1e-8).filter(|got| got.jump < 0.0).and_then(|got| on.grow(got, limit));
                if start.is_some() {
                    break;
                }
            }
        }
        if start.is_none() {
            (on.radius, on.shape, on.limited) = (near.0, shape, self.limited);
            on.spread(&z, STEPS[0]);
            start = on.settle(z, 1e-8);
        }
        let mut got = start?;
        // The path may come a little closer on either side of the touch, where a burn bends it sharply.
        let mut goal = limit;
        for round in 0..8 {
            got = on.grow(got, goal)?;
            if round > 0 || on.closest(&got) < limit * (1.0 - 1e-4) {
                goal *= limit / on.closest(&got);
            }
            if on.closest(&got) > limit * (1.0 - 1e-3) {
                break;
            }
        }
        on.spread(&got.z, STEPS[1]);
        let got = on.settle(got.z, 1e-9)?;
        if on.closest(&got) < 0.995 * limit { None } else { Some(on.full(&got)) }
    }
}

impl Bend<'_, '_> {
    fn closest(&self, got: &Bent) -> f64 {
        let mut near = f64::INFINITY;
        self.miss(&got.z, |_, x| near = near.min(x.r.norm()));
        near
    }

    fn full(&self, got: &Bent) -> Full {
        let on = self.on;
        let mut phases: Vec<Phase> = Vec::new();
        let mut path = Vec::new();
        let mut switch = 1.0_f64;
        let total: f64 = got.z[TIMES].iter().sum();
        // a phase may have shrunk to nothing
        let lasts = |phase: usize| self.shape.has(phase) && (phase + 1 < PHASES || on.task.stops) && got.z[TIMES.start + phase] > 1e-9 * total;
        self.miss(&got.z, |phase, x| {
            if !lasts(phase) {
                return;
            }
            path.push(on.point(x));
            if !self.shape.burns()[phase] {
                switch = switch.max(x.switch(on.on.c) / x.m);
            }
        });
        let mut before = 0.0;
        for phase in (0..PHASES).filter(|&phase| lasts(phase)) {
            let dv = got.ends[phase].dv * on.speed;
            phases.push(Phase {
                time: got.z[TIMES.start + phase] * on.time,
                steps: self.steps[phase].len(),
                burns: self.shape.burns()[phase],
                dv: dv - before,
            });
            before = dv;
        }
        Full {
            delay: on.delay,
            tof: phases.iter().map(|p| p.time).sum(),
            phases,
            ship_time: got.ends[PHASES - 1].ship * on.time,
            accel_limited: got.limited,
            // a wait or another way may be better
            searched: true,
            most_coast_switch: if got.limited { 1.0 } else { switch },
            path,
        }
    }
}
