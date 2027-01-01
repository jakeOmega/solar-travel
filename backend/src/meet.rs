//! Real dates for the way from a moon out of its planet's gravity, or into it, with flybys of other moons or without.
//!
//! Without them only the time to leave is open, and how near the planet to pass on the way out, so a scan finds the best.
//!
//! hops.rs takes the moons to be wherever they are needed.  This finds flybys that work with the moons where they are, and
//! that leave the planet in the direction the rest of the trip needs.
//!
//! It works in the scaled sky of moons.rs.  From a moon and a date, each angle that a flyby can turn the ship to leads
//! to crossings of the other moons' orbits.  Where a moon goes from just ahead of the ship to just behind it from one
//! angle to the next, an angle in between meets it.  So flybys without burns are found one after another.  The speeds
//! alone, as in hops.rs, say how much each ship still needs at least, and only the most promising ones are followed
//! up.  At the end, the dates of the best ones move to where the burns are least.
//!
//! Coming in is the same flown backward in time.
use crate::assist::{bend, flyby_cost, NEVER};
use crate::bodies::{Pull, AU, BODIES, DAY, MU_SUN};
use crate::hops::{path, MOST};
use crate::lambert::{closest, lambert_turns, Turns};
use crate::moons::World;
use crate::polish::{descend, soft_bend};
use crate::stop::Stop;
use crate::vector::{vec3, Vec3};
use std::collections::HashMap;
use std::f64::consts::{PI, TAU};

/// The grid of speeds and angles, as in hops.rs
const SPEEDS: usize = 120;
const ANGLES: usize = 45;
const FASTEST: f64 = 1.5;
/// Ships followed after each flyby
const KEPT: usize = 250;
/// How much worse than the best they may look, m/s
const SLACK: f64 = 500.0;
/// Starts looked at while the first moon goes round
const STARTS: f64 = 12.0;
/// Times round the planet between two flybys
const TURNS: usize = 3;
/// Chains whose dates are refined
const TRIES: usize = 16;

/// What to look for.  All in the units of the scaled sky.
pub struct Ask<'a> {
    pub world: &'a World,
    /// The moon at this end, as an index in the world
    pub home: usize,
    /// Size of the orbit around it, or 0
    pub radius: f64,
    pub accel: f64,
    /// The ship's velocity far from the planet
    pub far: Vec3,
    /// Whether it comes in
    pub back: bool,
    /// When the clock of this search starts.  It runs backward for a ship that comes in.
    pub zero: f64,
    /// The latest start from the moon on that clock, and the first and last without flybys
    pub life: f64,
    pub span: (f64, f64),
    /// Whether to look for flybys of moons
    pub flybys: bool,
    /// The ship gets to its moon at any speed
    pub free: bool,
    /// When the ship should pass the planet for the last time, on that clock
    pub aim: f64,
    /// What time is worth, m/s per s: from the moon to that pass, and from there to `aim` if it is before or after that
    pub length: f64,
    pub off: (f64, f64),
    pub stop: &'a Stop,
}

#[derive(Clone, Copy)]
enum Leg {
    /// An arc to where the next moon is at that time
    Arc(Turns),
    /// Back to the same moon at the same place, after this many turns of the moon and the ship.  The angle is that
    /// of the ship's velocity around the moon's, and the speed is relative to the moon.
    Again { months: u32, turns: u32, angle: f64, speed: f64 },
}

/// The way from the last moon to open space
#[derive(Clone, Copy)]
enum Exit {
    /// Without a burn, past the planet or not
    Glide { past: bool },
    /// With a burn at this distance from the planet, going round one way or the other
    Dip { low: f64, turned: bool },
}

#[derive(Clone)]
struct Chain {
    start: f64,
    /// Each with the moon it leads to, and the time of arrival
    legs: Vec<(usize, f64, Leg)>,
    exit: Exit,
}

/// A ship as it gets to a moon
#[derive(Clone, Copy)]
struct Node {
    moon: usize,
    t: f64,
    /// Relative to the moon
    into: Vec3,
    dv: f64,
    start: f64,
    leg: Leg,
    last: Option<usize>,
    /// What it may cost in the end
    hope: f64,
}

/// A way found between a moon and open space, with the flybys on it and their dates
#[derive(Clone)]
pub struct Found {
    chain: Chain,
    /// The moons passed, as indices in the world, and the times, as the ship meets them
    pub passes: Vec<(usize, f64)>,
    /// When the ship leaves or reaches its moon, and when it passes the planet for the last or first time
    pub home: f64,
    pub planet: f64,
    pub dv: f64,
    /// How much more a little more speed far away costs
    pub slope: f64,
    /// Time, place and velocity from the planet
    pub path: Vec<(f64, Vec3, Vec3)>,
}

/// The least a ship still needs after meeting a moon at some speed and angle, for each number of flybys: delta-v with the
/// worth of its time, and the time
struct Hopes {
    /// For a ship that gets there, and for one that leaves
    near: Vec<Vec<(f64, f64)>>,
    after: Vec<Vec<(f64, f64)>>,
}

/// Time since the lowest point of an orbit, at this angle from it
fn since_low(e: f64, low: f64, angle: f64) -> f64 {
    let half = (0.5 * angle).tan();
    if e < 1.0 {
        let axis = low / (1.0 - e);
        let x = 2.0 * (((1.0 - e) / (1.0 + e)).sqrt() * half).atan();
        (axis * axis * axis / MU_SUN).sqrt() * (x - e * x.sin())
    } else {
        let e = e.max(1.0 + 1e-9);
        let axis = low / (e - 1.0);
        let x = 2.0 * (((e - 1.0) / (e + 1.0)).sqrt() * half).clamp(-0.999999999, 0.999999999).atanh();
        (axis * axis * axis / MU_SUN).sqrt() * (e * x.sinh() - x)
    }
}

fn wrapped(angle: f64) -> f64 {
    angle - TAU * (angle / TAU).round()
}

impl Ask<'_> {
    fn state(&self, moon: usize, t: f64) -> (Vec3, Vec3) {
        if self.back {
            let (r, v) = self.world.state(moon, self.zero - t);
            (r, v * -1.0)
        } else {
            self.world.state(moon, self.zero + t)
        }
    }

    /// What missing the time aimed at is worth
    fn missed(&self, end: f64) -> f64 {
        let late = end - self.aim;
        if late > 0.0 { late * self.off.1 } else { -late * self.off.0 }
    }

    fn away(&self) -> Vec3 {
        if self.back { self.far * -1.0 } else { self.far }
    }

    fn near(&self) -> f64 {
        self.world.facts[self.world.moons.len()].axis * AU
    }

    /// Farther out the Sun pulls too hard
    fn inside(&self) -> f64 {
        let planet = &BODIES[self.world.planet];
        0.2 * planet.axis * AU * (planet.pull.mu / (3.0 * MU_SUN)).cbrt() * self.world.length
    }

    fn month(&self, moon: usize) -> f64 {
        self.world.moons[moon].month() * DAY * self.world.time
    }

    fn speed(&self, moon: usize) -> f64 {
        (MU_SUN / (self.world.facts[moon].axis * AU)).sqrt()
    }

    fn pull(&self, moon: usize) -> Pull {
        self.world.facts[moon].pull
    }

    /// Delta-v from the orbit around the first moon to this speed
    fn leave(&self, speed: f64) -> f64 {
        if self.free {
            0.0
        } else if self.radius > 0.0 {
            let w = self.world;
            let deep = w.moons[self.home].mu * w.length * w.speed() * w.speed() / self.radius;
            (speed * speed + 2.0 * deep).sqrt() - deep.sqrt()
        } else {
            speed
        }
    }

    fn turn(&self, moon: usize, speed: f64) -> f64 {
        let pull = self.pull(moon);
        2.0 * (1.0 / (1.0 + pull.lowest * speed * speed / pull.mu)).asin()
    }

    fn cell(&self, moon: usize, speed: f64, angle: f64) -> Option<usize> {
        let i = (speed / (FASTEST * self.speed(moon)) * SPEEDS as f64) as usize;
        let j = ((angle.abs() / PI * ANGLES as f64) as usize).min(ANGLES - 1);
        (i < SPEEDS).then_some((moon * SPEEDS + i) * ANGLES + j)
    }

    fn hopes(&self, moons: &[usize]) -> Hopes {
        let cells = self.world.moons.len() * SPEEDS * ANGLES;
        let (near, inside, far) = (self.near(), self.inside(), self.far.norm());
        let mut first = vec![(f64::INFINITY, 0.0); cells];
        let mut ways: Vec<Vec<(usize, f64)>> = vec![Vec::new(); cells];
        let spot = |cell: usize| {
            let (moon, i, j) = (cell / ANGLES / SPEEDS, cell / ANGLES % SPEEDS, cell % ANGLES);
            (moon, (i as f64 + 0.5) / SPEEDS as f64 * FASTEST * self.speed(moon), (j as f64 + 0.5) / ANGLES as f64 * PI)
        };
        let all: Vec<usize> = (0..cells).filter(|c| moons.contains(&(c / ANGLES / SPEEDS)) || c / ANGLES / SPEEDS == self.home).collect();
        for &at in &all {
            let (moon, speed, angle) = spot(at);
            let way = path(MU_SUN, self.world.facts[moon].axis * AU, speed, angle);
            if way.spin <= 0.0 || way.low < near || (way.energy < 0.0 && way.high > inside) {
                continue;
            }
            let burn = (far * far + 2.0 * MU_SUN / way.low).sqrt() - (2.0 * (way.energy + MU_SUN / way.low)).sqrt();
            let time = 0.5 * way.time;
            first[at] = (burn.max(0.0) + self.length * time, time);
            for &next in moons {
                let r = self.world.facts[next].axis * AU;
                let ahead = way.spin / r;
                let out2 = 2.0 * (way.energy + MU_SUN / r) - ahead * ahead;
                if out2 < 0.0 || r < way.low {
                    continue;
                }
                let more = ahead - self.speed(next);
                let speed = (out2 + more * more).sqrt().max(1.0);
                let time = if next == moon { way.time.max(self.month(moon)) } else { 0.7 * way.time };
                ways[at].extend(self.cell(next, speed, (more / speed).clamp(-1.0, 1.0).acos()).map(|c| (c, time)));
            }
        }
        // the best angle a flyby can turn to
        let turned = |after: &[(f64, f64)]| {
            let mut out = vec![(f64::INFINITY, 0.0); cells];
            for &at in &all {
                let (moon, speed, _) = spot(at);
                if self.pull(moon).mu > 0.0 {
                    let reach = (self.turn(moon, speed) / PI * ANGLES as f64).ceil() as usize;
                    let (row, j) = (at - at % ANGLES, at % ANGLES);
                    for other in &after[row + j.saturating_sub(reach)..=row + (j + reach).min(ANGLES - 1)] {
                        if other.0 < out[at].0 {
                            out[at] = *other;
                        }
                    }
                }
            }
            out
        };
        let (mut near, mut after) = (vec![turned(&first)], vec![first]);
        for k in 1..MOST {
            let mut more = after[0].clone();
            for &at in &all {
                for &(next, time) in &ways[at] {
                    let (worth, rest) = near[k - 1][next];
                    if worth + self.length * time < more[at].0 {
                        more[at] = (worth + self.length * time, rest + time);
                    }
                }
            }
            near.push(turned(&more));
            after.push(more);
        }
        Hopes { near, after }
    }

    /// What a ship may cost in the end
    fn hope(&self, dv: f64, start: f64, t: f64, rest: (f64, f64)) -> f64 {
        dv + self.length * (t - start) + rest.0 + self.missed(t + rest.1)
    }

    /// Ways from a moon at these angles, in its plane, to the moons that the ship meets on them.  Each comes with the
    /// velocity relative to the moon at both ends.  `exact`: only ways that leave at just this speed.
    fn onward(&self, moon: usize, t: f64, speed: f64, angles: (f64, f64), moons: &[usize], exact: bool, out: &mut Vec<(usize, f64, Leg, Vec3, Vec3)>) {
        let (r, v) = self.state(moon, t);
        let (n, size) = (r.norm(), v.norm());
        let pole = r.cross(v);
        let pole = pole / pole.norm();
        let (ahead, side) = (v / size, v.cross(pole) / size);
        let east = pole.cross(r / n);
        let (near, inside) = (self.near(), self.inside());
        let lead: Vec<f64> = moons.iter().map(|&m| {
            let place = self.state(m, t).0;
            place.dot(east).atan2(place.dot(r) / n)
        }).collect();
        let count = ((angles.1 - angles.0) / 0.05).ceil().clamp(6.0, 130.0) as usize;
        // how far the ship is ahead of each moon at each crossing, at the last angle
        let mut old: Vec<Option<(f64, f64)>> = vec![None; moons.len() * 2 * TURNS];
        let mut fresh = old.clone();
        for step in 0..=count {
            let angle = angles.0 + (angles.1 - angles.0) * step as f64 / count as f64;
            fresh.fill(None);
            let ship = v + (ahead * angle.cos() + side * angle.sin()) * speed;
            let (up, over) = (ship.dot(r) / n, ship.dot(east));
            let energy = 0.5 * (up * up + over * over) - MU_SUN / n;
            let spin = over * n;
            let wide = spin * spin / MU_SUN;
            let e = (1.0 + 2.0 * energy * wide / MU_SUN).max(1e-12).sqrt();
            let low = wide / (1.0 + e);
            if over > 0.0 && low > near && (energy > 0.0 || wide / (1.0 - e) < inside) {
                let here = (up * spin / MU_SUN).atan2(wide / n - 1.0);
                let begun = since_low(e, low, here);
                let round = if energy < 0.0 { TAU * ((low / (1.0 - e)).powi(3) / MU_SUN).sqrt() } else { f64::INFINITY };
                for (m, &next) in moons.iter().enumerate() {
                    let cos = (wide / (self.world.facts[next].axis * AU) - 1.0) / e;
                    let pace = TAU / self.month(next);
                    for (s, sign) in [(0, -1.0), (1, 1.0)] {
                        let (there, same) = if next == moon && here.signum() == sign { (here, true) } else if cos.abs() < 1.0 { (sign * cos.acos(), false) } else { continue };
                        let mut time = since_low(e, low, there) - begun;
                        if same || time < 0.0 {
                            time += round;
                        }
                        for turn in 0..TURNS {
                            let time = time + if turn > 0 { turn as f64 * round } else { 0.0 };
                            if !time.is_finite() {
                                break;
                            }
                            fresh[(m * 2 + s) * TURNS + turn] = Some((wrapped(there - here - lead[m] - pace * time), time));
                        }
                    }
                }
            }
            for (i, (a, b)) in old.iter().zip(&fresh).enumerate() {
                let (&Some((a, ta)), &Some((b, tb))) = (a, b) else { continue };
                if a * b > 0.0 || (a - b).abs() > 2.0 || ta == tb {
                    continue;
                }
                let share = if a == b { 0.5 } else { a / (a - b) };
                let time = ta + (tb - ta) * share;
                let (next, turn) = (moons[i / TURNS / 2], i % TURNS);
                let guess = angle - (angles.1 - angles.0) / count as f64 * (1.0 - share);
                let go = (ahead * guess.cos() + side * guess.sin()) * speed;
                if next == moon && (i / TURNS % 2 == 1) == ((v + go).dot(r) > 0.0) {
                    // the same place again
                    let months = (time / self.month(moon)).round();
                    let turns = turn as u32 + 1;
                    let axis = (months * self.month(moon) / turns as f64 / TAU).powi(2).cbrt() * MU_SUN.cbrt();
                    let fast = 2.0 * MU_SUN / n - MU_SUN / axis;
                    let along = (fast - size * size - speed * speed) / (2.0 * size);
                    if months >= 1.0 && along.abs() < speed {
                        let angle: f64 = if guess.sin() >= 0.0 { 0.0 } else { PI };
                        let u = ahead * along + side * (angle.cos() * (speed * speed - along * along).sqrt());
                        out.push((next, t + months * self.month(moon), Leg::Again { months: months as u32, turns, angle, speed }, u, u));
                    }
                    continue;
                }
                if let Some((time, turns, go, into)) = self.meet((r, v), t, next, time, turn, go, exact.then_some(speed)) {
                    out.push((next, t + time, Leg::Arc(turns), go, into));
                }
            }
            std::mem::swap(&mut old, &mut fresh);
        }
    }

    /// The arc that gets to a moon about then and starts about like `go`, or at just this speed.
    fn meet(&self, (r, v): (Vec3, Vec3), t: f64, next: usize, time: f64, turn: usize, go: Vec3, speed: Option<f64>) -> Option<(f64, Turns, Vec3, Vec3)> {
        let arc = |time: f64, turns: Turns| {
            let (r2, v2) = self.state(next, t + time);
            let (a, b) = lambert_turns(r, r2, time, MU_SUN, self.back, turns)?;
            (closest(r, a, r2, b, MU_SUN, turns.full > 0) > 0.99 * self.near()).then_some((a - v, b - v2))
        };
        // the count of full turns in the angle may be one less than that of crossings
        let mut best: Option<(f64, Turns, Vec3, Vec3)> = None;
        for full in turn.saturating_sub(1)..=turn + 1 {
            for second in [false, true] {
                let turns = Turns { full: full as u8, second };
                if full == 0 && second {
                    continue;
                }
                if let Some((a, b)) = arc(time, turns) {
                    if best.as_ref().is_none_or(|x| (a - go).norm() < (x.2 - go).norm()) {
                        best = Some((time, turns, a, b));
                    }
                }
            }
        }
        let (mut time, turns, mut a, mut b) = best?;
        if (a - go).norm() > 0.3 * go.norm() + 500.0 {
            return None;
        }
        let Some(speed) = speed else { return Some((time, turns, a, b)) };
        let mut step = 0.002 * time;
        for _ in 0..6 {
            let miss = a.norm() - speed;
            if miss.abs() < 2.0 {
                break;
            }
            let slope = (arc(time + 1e-5 * time, turns)?.0.norm() - a.norm()) / (1e-5 * time);
            step = (-miss / slope).clamp(-10.0 * step.abs(), 10.0 * step.abs());
            time += step;
            (a, b) = arc(time, turns)?;
        }
        ((a.norm() - speed).abs() < 30.0).then_some((time, turns, a, b))
    }

    /// The velocity at r that leads to open space, the burn on the way, and the time to the planet
    fn leaves(&self, r: Vec3, exit: Exit) -> Option<(Vec3, f64, f64)> {
        let way = self.away();
        let (n, far) = (r.norm(), way.norm());
        let (up, to) = (r / n, way / far);
        match exit {
            Exit::Glide { past } => {
                let cos = up.dot(to);
                let size = (MU_SUN / (n * (1.0 + cos)) + 0.25 * far * far).sqrt() * if past { -1.0 } else { 1.0 };
                let v = to * (size + 0.5 * far) + up * (size - 0.5 * far);
                let spin = r.cross(v).norm();
                let wide = spin * spin / MU_SUN;
                let e = (1.0 + far * far * wide / MU_SUN).sqrt();
                let low = wide / (1.0 + e);
                let rise = v.dot(up);
                if !v.is_finite() || (rise < 0.0 && low < self.near()) {
                    return None;
                }
                Some((v, 0.0, -since_low(e, low, (rise * spin / MU_SUN).atan2(wide / n - 1.0))))
            }
            Exit::Dip { low, turned } => {
                let pole = up.cross(to) * if turned { -1.0 } else { 1.0 };
                let pole = pole / pole.norm();
                let bent = (-1.0 / (1.0 + low * far * far / MU_SUN)).acos();
                let dip = to * bent.cos() - pole.cross(to) * bent.sin();
                let angle = pole.dot(dip.cross(up)).atan2(dip.dot(up));
                let e = (n - low) / (low - n * angle.cos());
                if !(e > 0.0) || (e >= 1.0 && angle > 0.0) || (e < 1.0 && low * (1.0 + e) / (1.0 - e) > self.inside()) {
                    return None;
                }
                let spin = (MU_SUN * low * (1.0 + e)).sqrt();
                let v = up * (MU_SUN / spin * e * angle.sin()) + pole.cross(up) * (spin / n);
                let burn = (far * far + 2.0 * MU_SUN / low).sqrt() - (MU_SUN * (1.0 + e) / low).sqrt();
                let time = -since_low(e, low, angle);
                let time = if time < 0.0 { time + TAU * ((low / (1.0 - e)).powi(3) / MU_SUN).sqrt() } else { time };
                v.is_finite().then_some((v, burn, time))
            }
        }
    }

    /// A burn at the planet, with what doesn't fit in while the ship is deep down made dear
    fn deep_burn(&self, burn: f64, exit: Exit) -> f64 {
        let Exit::Dip { low, .. } = exit else { return burn };
        burn + 5.0 * (burn - self.accel * low / (2.0 * MU_SUN / low).sqrt()).max(0.0)
    }

    fn pass(&self, moon: usize, a: Vec3, b: Vec3, soft: f64) -> f64 {
        let (na, nb) = (a.norm(), b.norm());
        let bend = bend(a, na, b, nb, self.pull(moon), self.accel, true);
        if soft > 0.0 { soft_bend(&bend, na, nb, soft) } else { flyby_cost(a, na, b, nb, &bend) }
    }

    /// The best way out from a flyby
    fn exit(&self, node: &Node) -> Option<(f64, Exit)> {
        let best = self.best_exit(node.moon, node.t, node.start, |go| self.pass(node.moon, node.into, go, 0.0))?;
        Some((best.0 + node.dv, best.1))
    }

    /// The best way out from a moon, if a change to some speed relative to it costs `turn`
    fn best_exit(&self, moon: usize, t: f64, start: f64, turn: impl Fn(Vec3) -> f64) -> Option<(f64, Exit)> {
        let (r, v) = self.state(moon, t);
        let cost = |exit: Exit| {
            let (out, burn, time) = self.leaves(r, exit)?;
            let end = t + time;
            Some(turn(out - v) + self.deep_burn(burn.abs(), exit) + self.length * (end - start) + self.missed(end))
        };
        let mut best: Option<(f64, Exit)> = None;
        let mut keep = |exit: Exit| {
            let Some(x) = cost(exit) else { return false };
            let better = best.is_none_or(|b| x < b.0);
            if better {
                best = Some((x, exit));
            }
            better
        };
        keep(Exit::Glide { past: false });
        keep(Exit::Glide { past: true });
        let (near, n) = (self.near(), r.norm());
        for turned in [false, true] {
            let low = |x: f64| near * (n / near).powf(x);
            let mut at = None;
            for i in 0..12 {
                let x = i as f64 / 12.0;
                if keep(Exit::Dip { low: low(x), turned }) {
                    at = Some(x);
                }
            }
            if let Some(mut x) = at {
                let mut step = 0.5 / 12.0;
                while step > 1e-4 {
                    if keep(Exit::Dip { low: low((x + step).min(1.0)), turned }) {
                        x += step;
                    } else if x > step && keep(Exit::Dip { low: low(x - step), turned }) {
                        x -= step;
                    } else {
                        step *= 0.5;
                    }
                }
            }
        }
        best
    }

    /// Prices a chain with its corners rounded off by `soft`.  `keep` sees each stop: the moon, the time, the ship's
    /// velocity after it, and its delta-v.  The first is the start, and the last, without a moon, the planet.
    fn price(&self, chain: &Chain, soft: f64, mut keep: impl FnMut(Option<usize>, f64, Vec3, Vec3, f64)) -> f64 {
        let round = |x: f64| (x * x + soft * soft).sqrt() - soft;
        let (mut moon, mut t) = (self.home, chain.start);
        let (mut r, mut v) = self.state(moon, t);
        let mut into: Option<Vec3> = None;
        let mut total = 0.0;
        let mut stop = |moon: usize, t: f64, r: Vec3, into: Option<Vec3>, go: Vec3, ship: Vec3| {
            let dv = match into {
                None => self.leave(round(go.norm())),
                Some(into) => self.pass(moon, into, go, soft),
            };
            keep(Some(moon), t, r, ship, dv);
            dv
        };
        for &(next, due, leg) in &chain.legs {
            let (go, coming, t2);
            match leg {
                Leg::Arc(turns) => {
                    t2 = due;
                    if t2 - t < 0.02 * self.month(next).min(self.month(moon)) {
                        return NEVER;
                    }
                    let (r2, v2) = self.state(next, t2);
                    let Some((a, b)) = lambert_turns(r, r2, t2 - t, MU_SUN, self.back, turns) else { return NEVER };
                    let low = closest(r, a, r2, b, MU_SUN, turns.full > 0) / self.near();
                    total += 1e5 * (1.0 - low).max(0.0);
                    (go, coming) = (a - v, b - v2);
                    total += stop(moon, t, r, into, go, a);
                    (r, v) = (r2, v2);
                }
                Leg::Again { months, turns, angle, speed } => {
                    t2 = t + months as f64 * self.month(moon);
                    let size = v.norm();
                    let axis = (months as f64 * self.month(moon) / turns as f64 / TAU).powi(2).cbrt() * MU_SUN.cbrt();
                    let fast = 2.0 * MU_SUN / r.norm() - MU_SUN / axis;
                    let along = (fast - size * size - speed * speed) / (2.0 * size);
                    let pole = r.cross(v);
                    let pole = pole / pole.norm();
                    let side = v.cross(pole) / size;
                    if !(along.abs() < speed) {
                        return NEVER;
                    }
                    go = v * (along / size) + (side * angle.cos() + pole * angle.sin()) * (speed * speed - along * along).sqrt();
                    let spin = r.cross(v + go);
                    let wide = spin.dot(spin) / MU_SUN;
                    let low = wide / (1.0 + (1.0 - wide / axis).max(0.0).sqrt()) / self.near();
                    total += 1e5 * (1.0 - low).max(0.0);
                    total += stop(moon, t, r, into, go, v + go);
                    coming = go;
                    (r, v) = self.state(next, t2);
                }
            }
            (moon, t, into) = (next, t2, Some(coming));
        }
        let Some((out, burn, time)) = self.leaves(r, chain.exit) else { return NEVER };
        total += stop(moon, t, r, into, out - v, out);
        let end = t + time;
        let burn = round(burn);
        keep(None, end, Vec3::ZERO, Vec3::ZERO, burn);
        total += self.deep_burn(burn, chain.exit) + self.length * (end - chain.start) + round(self.missed(end));
        if total.is_finite() { total } else { NEVER }
    }

    /// Moves the dates to where the cost is least
    fn refine(&self, chain: &Chain) -> (f64, Chain) {
        let unit = |moon: usize| self.month(moon) / 36.0;
        let mut z = vec![0.0; 2 * chain.legs.len() + 2];
        let near = self.near();
        // times are kept as steps from the flyby before, so that moving one moves the rest along
        let mut steps = Vec::new();
        let mut t = chain.start;
        for leg in &chain.legs {
            steps.push(leg.1 - t);
            t = leg.1;
        }
        let low = |low: f64, x: f64| near + (low - near + x * 0.03 * near).max(0.0);
        let unpack = |z: &[f64], out: &mut Chain| {
            out.start = (chain.start + z[0] * unit(self.home)).max(0.0);
            let mut t = out.start;
            for (i, leg) in out.legs.iter_mut().enumerate() {
                let (x, y) = (z[2 * i + 2], z[2 * i + 3]);
                match (&chain.legs[i].2, &mut leg.2) {
                    (Leg::Again { angle: a, speed: s, .. }, Leg::Again { angle, speed, .. }) => {
                        *angle = a + 0.1 * x;
                        *speed = s + 300.0 * y;
                        t += steps[i];
                    }
                    _ => t += steps[i] + x * unit(leg.0),
                }
                leg.1 = t;
            }
            if let (Exit::Dip { low: l, .. }, Exit::Dip { low: at, .. }) = (&chain.exit, &mut out.exit) {
                *at = low(*l, z[1]);
            }
        };
        let mut trial = chain.clone();
        let mut best = (self.price(chain, 0.0, |_, _, _, _, _| {}), chain.clone());
        for soft in [100.0, 15.0, 2.0] {
            if self.stop.asked() {
                break;
            }
            let mut f = |z: &[f64]| {
                unpack(z, &mut trial);
                self.price(&trial, soft, |_, _, _, _, _| {})
            };
            descend(&mut f, &mut z, 150, 0.005 * soft);
            unpack(&z, &mut trial);
            let cost = self.price(&trial, 0.0, |_, _, _, _, _| {});
            if cost < best.0 {
                best = (cost, trial.clone());
            }
        }
        best
    }

    /// The best way found between the moon and open space, or None
    pub fn search(&self) -> Option<Found> {
        let straight = self.straight();
        let passing = if self.flybys { self.passing() } else { None };
        let (_, chain) = [straight, passing].into_iter().flatten().filter(|b| b.0 < NEVER).min_by(|a, b| a.0.total_cmp(&b.0))?;
        Some(self.told(&chain))
    }

    /// The best one without flybys: only when to leave is open, and how near to pass the planet
    fn straight(&self) -> Option<(f64, Chain)> {
        let step = self.month(self.home) / 72.0;
        let count = ((self.span.1 - self.span.0) / step).clamp(0.0, 2000.0) as usize;
        let ways: Vec<Option<(f64, f64, Exit)>> = (0..=count).map(|i| {
            let t = self.span.0 + i as f64 * step;
            self.best_exit(self.home, t, t, |go| self.leave(go.norm())).map(|(cost, exit)| (cost, t, exit))
        }).collect();
        let cost = |i: usize| ways.get(i).copied().flatten().map_or(f64::INFINITY, |w| w.0);
        // the valleys, deepest first
        let mut low: Vec<(f64, f64, Exit)> = (0..ways.len()).filter(|&i| cost(i) <= cost(i + 1) && (i == 0 || cost(i) <= cost(i - 1))).filter_map(|i| ways[i]).collect();
        low.sort_by(|a, b| a.0.total_cmp(&b.0));
        low.into_iter().take(4).map(|(_, start, exit)| self.refine(&Chain { start, legs: Vec::new(), exit })).min_by(|a, b| a.0.total_cmp(&b.0))
    }

    /// The best one with flybys
    fn passing(&self) -> Option<(f64, Chain)> {
        let world = self.world;
        let home = world.moons[self.home];
        let moons: Vec<usize> = (0..world.moons.len()).filter(|&m| world.facts[m].pull.mu > 0.0 && world.moons[m].joins(home)).collect();
        let hopes = self.hopes(&moons);
        let slack = SLACK * world.speed();
        let mut nodes: Vec<Node> = Vec::new();
        let mut ends: Vec<(f64, usize, Exit)> = Vec::new();
        let mut legs = Vec::new();
        // the start
        let most = &hopes.after[MOST - 1];
        let speeds: Vec<(f64, Vec<(f64, f64)>)> = (1..=40).map(|i| {
            let speed = 0.9 * self.speed(self.home) * i as f64 / 40.0;
            let cells = (0..ANGLES).filter_map(|j| self.cell(self.home, speed, (j as f64 + 0.5) / ANGLES as f64 * PI));
            (speed, cells.map(|c| most[c]).filter(|c| c.0.is_finite()).collect())
        }).collect();
        let hoped = |speed: f64, t: f64, ways: &[(f64, f64)]| ways.iter().map(|&way| self.hope(self.leave(speed), t, t, way)).fold(f64::INFINITY, f64::min);
        let times: Vec<f64> = (0..=(self.life / (self.month(self.home) / STARTS)) as usize).map(|i| i as f64 * self.month(self.home) / STARTS).collect();
        let least = times.iter().step_by(6).flat_map(|&t| speeds.iter().map(move |s| (t, s))).map(|(t, s)| hoped(s.0, t, &s.1)).fold(f64::INFINITY, f64::min);
        let mut fresh: Vec<Node> = Vec::new();
        for &t in &times {
            if self.stop.asked() {
                return None;
            }
            for (speed, ways) in &speeds {
                let speed = *speed;
                if hoped(speed, t, ways) > least + slack {
                    continue;
                }
                legs.clear();
                self.onward(self.home, t, speed, (-PI, PI), &moons, false, &mut legs);
                for &(moon, t2, leg, go, into) in &legs {
                    let dv = self.leave(go.norm());
                    let Some(rest) = self.rest(&hopes, MOST - 1, moon, t2, into) else { continue };
                    fresh.push(Node { moon, t: t2, into, dv, start: t, leg, last: None, hope: self.hope(dv, t, t2, rest) });
                }
            }
        }
        for count in 1..=MOST {
            // the most promising, but not many that are alike
            fresh.sort_by(|a, b| a.hope.total_cmp(&b.hope));
            let bar = fresh.first().map_or(0.0, |n| n.hope) + slack;
            let mut alike: HashMap<(usize, i64, i64, bool), u32> = HashMap::new();
            let mut from = nodes.len()..nodes.len();
            for node in fresh.drain(..) {
                if from.end - from.start >= KEPT || node.hope > bar {
                    break;
                }
                let (r, _) = self.state(node.moon, node.t);
                let key = (node.moon, (node.t / self.month(node.moon) * 12.0) as i64, (node.into.norm() / self.speed(node.moon) * 40.0) as i64, node.into.dot(r) > 0.0);
                let seen = alike.entry(key).or_insert(0);
                if *seen >= 2 {
                    continue;
                }
                *seen += 1;
                nodes.push(node);
                from.end += 1;
            }
            for at in from.clone() {
                if self.stop.asked() {
                    return None;
                }
                let node = nodes[at];
                ends.extend(self.exit(&node).map(|(cost, exit)| (cost, at, exit)));
                if count == MOST {
                    continue;
                }
                let (speed, angle) = (node.into.norm(), self.angle(node.moon, node.t, node.into));
                let turn = self.turn(node.moon, speed);
                legs.clear();
                self.onward(node.moon, node.t, speed, (angle - turn, angle + turn), &moons, true, &mut legs);
                for &(moon, t, leg, go, into) in &legs {
                    let Some(rest) = self.rest(&hopes, MOST - 1 - count, moon, t, into) else { continue };
                    let dv = node.dv + self.pass(node.moon, node.into, go, 0.0);
                    fresh.push(Node { moon, t, into, dv, start: node.start, leg, last: Some(at), hope: self.hope(dv, node.start, t, rest) });
                }
            }
        }
        ends.sort_by(|a, b| a.0.total_cmp(&b.0));
        let mut best: Option<(f64, Chain)> = None;
        let mut tried: HashMap<(Vec<usize>, i64), u32> = HashMap::new();
        let mut tries = 0;
        for (_, at, exit) in ends {
            let mut legs = Vec::new();
            let mut next = Some(at);
            let mut start = 0.0;
            while let Some(i) = next {
                let n = nodes[i];
                legs.push((n.moon, n.t, n.leg));
                (next, start) = (n.last, n.start);
            }
            legs.reverse();
            let key = (legs.iter().map(|l| l.0).collect(), (start / self.month(self.home)) as i64);
            let seen = tried.entry(key).or_insert(0);
            *seen += 1;
            if *seen > 2 {
                continue;
            }
            let found = self.refine(&Chain { start, legs, exit });
            if best.as_ref().is_none_or(|b| found.0 < b.0) {
                best = Some(found);
            }
            tries += 1;
            if tries == TRIES || self.stop.asked() {
                break;
            }
        }
        best
    }

    /// The same flybys for a slightly different speed far away
    pub fn again(&self, found: &Found) -> Option<Found> {
        let (cost, chain) = self.refine(&found.chain);
        (cost < NEVER).then(|| self.told(&chain))
    }

    /// How the cost changes with the velocity far away
    pub fn lean(&self, found: &Found) -> Vec3 {
        let h = 20.0;
        let slope = |way: Vec3| {
            let at = |far: Vec3| Ask { far, ..*self }.price(&found.chain, 0.0, |_, _, _, _, _| {});
            (at(self.far + way * h) - at(self.far - way * h)) / (2.0 * h)
        };
        vec3(slope(vec3(1.0, 0.0, 0.0)), slope(vec3(0.0, 1.0, 0.0)), slope(vec3(0.0, 0.0, 1.0)))
    }

    /// The least a ship needs from here with so many more flybys after this one
    fn rest(&self, hopes: &Hopes, left: usize, moon: usize, t: f64, into: Vec3) -> Option<(f64, f64)> {
        let rest = hopes.near[left][self.cell(moon, into.norm(), self.angle(moon, t, into))?];
        rest.0.is_finite().then_some(rest)
    }

    /// The angle of a velocity relative to a moon to the moon's own, positive outward
    fn angle(&self, moon: usize, t: f64, u: Vec3) -> f64 {
        let (r, v) = self.state(moon, t);
        let size = (u.dot(v) / u.norm() / v.norm()).clamp(-1.0, 1.0).acos();
        if u.dot(v.cross(r.cross(v))) < 0.0 { -size } else { size }
    }

    fn told(&self, chain: &Chain) -> Found {
        let mut stops = Vec::new();
        self.price(chain, 0.0, |moon, t, r, v, dv| stops.push((moon, t, r, v, dv)));
        let real = |t: f64| if self.back { self.zero - t } else { self.zero + t };
        let last = stops.len() - 1;
        let dv = stops.iter().map(|s| s.4).sum::<f64>();
        let mut passes: Vec<(usize, f64)> = stops[1..last].iter().filter_map(|s| Some((s.0?, real(s.1)))).collect();
        let mut path: Vec<(f64, Vec3, Vec3)> = Vec::new();
        for leg in stops[..last].windows(2) {
            path.extend(arc(leg[0].1, leg[0].2, leg[0].3, leg[1].1 - leg[0].1));
        }
        // past the planet, and on until it lets go
        let (way, out) = (self.away(), stops[last - 1]);
        let (far, planet) = (way.norm(), stops[last].1);
        let beyond = 1.5 * self.inside() / far;
        let deep = match chain.exit {
            Exit::Glide { .. } => {
                path.extend(arc(out.1, out.2, out.3, planet.max(out.1) + beyond - out.1));
                out.2.norm()
            }
            Exit::Dip { low, .. } => {
                let legs = arc(out.1, out.2, out.3, planet - out.1);
                let burn = legs.last().copied();
                path.extend(legs);
                if let Some((t, r, v)) = burn {
                    let fast = (far * far + 2.0 * MU_SUN / low).sqrt();
                    path.extend(arc(t, r, v * (fast / v.norm()), beyond));
                }
                low
            }
        };
        for p in path.iter_mut() {
            p.0 = real(p.0);
            p.2 = if self.back { p.2 * -1.0 } else { p.2 };
        }
        if self.back {
            passes.reverse();
            path.reverse();
        }
        let slope = far / (far * far + 2.0 * MU_SUN / deep).sqrt();
        Found { chain: chain.clone(), passes, home: real(chain.start), planet: real(planet), dv, slope, path }
    }
}

/// Points on a coasting path, close together where it bends most
fn arc(t: f64, r: Vec3, v: Vec3, time: f64) -> Vec<(f64, Vec3, Vec3)> {
    let mut out = vec![(t, r, v)];
    let (mut r, mut v, mut done) = (r, v, 0.0);
    let pull = |r: Vec3| r * (-MU_SUN / r.norm().powi(3));
    while done < time && out.len() < 3000 {
        let n = r.norm();
        // small steps of Runge and Kutta's method, and a point after every few
        for _ in 0..4 {
            let n = r.norm();
            let step = (0.02 * n / v.norm().max((MU_SUN / n).sqrt())).min(time - done);
            let (a, va) = (pull(r), v);
            let (b, vb) = (pull(r + va * (0.5 * step)), v + a * (0.5 * step));
            let (c, vc) = (pull(r + vb * (0.5 * step)), v + b * (0.5 * step));
            let (d, vd) = (pull(r + vc * step), v + c * step);
            r = r + (va + (vb + vc) * 2.0 + vd) * (step / 6.0);
            v = v + (a + (b + c) * 2.0 + d) * (step / 6.0);
            done += step;
            if done >= time {
                break;
            }
        }
        if !(n > 0.0 && r.is_finite()) {
            break;
        }
        out.push((t + done, r, v));
    }
    out
}
