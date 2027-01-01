//! Very weak engines near a planet, which wind their way between orbits over many turns.
//!
//! spiral.rs follows every turn of such a trip, which it can't do for hundreds of them.  But then each turn is close to a
//! circle that slowly grows or shrinks, and the best steering is known (Edelbaum 1961): push along the path all the way,
//! and turn the plane meanwhile.  The delta-v depends only on the two orbits.
//!
//! From low over a planet to a moon far out, an engine can be weak at first and strong later.  Then this does the way up to
//! where the engine starts to matter, and spiral.rs or thrust.rs the rest.
use crate::bodies::*;
use crate::spiral::{self, Phase, Spiral};
use crate::stop::Stop;
use crate::thrust::{self, Effort, Full, Task};
use crate::vector::Vec3;
use std::f64::consts::{PI, TAU};

/// Engines up to this share of the planet's pull keep orbits round enough.
const GENTLE: f64 = 0.1;
/// Below this share next to the planet, other methods fail.
const LOW: f64 = 0.05;
/// The same where another solver takes over, in the order to try them
const HANDOVERS: [f64; 3] = [1.0 / 15.0, 1.0 / 6.0, 1.0 / 3.0];
/// Points on each turn, and most on a whole trip
const POINTS: f64 = 24.0;
const MOST_POINTS: f64 = 20000.0;

fn pull(r: f64) -> f64 {
    MU_SUN / (r * r)
}

/// A way between two circular orbits
struct Winding {
    /// Time, position and velocity
    path: Vec<(f64, Vec3, Vec3)>,
    time: f64,
    dv: f64,
}

fn unit(a: Vec3) -> Vec3 {
    a / a.norm()
}

/// Turns a vector about a unit vector.
fn turned(a: Vec3, about: Vec3, angle: f64) -> Vec3 {
    let (sin, cos) = angle.sin_cos();
    a * cos + about.cross(a) * sin + about * (about.dot(a) * (1.0 - cos))
}

/// Delta-v between circular orbits with these speeds and this angle between their planes
fn edelbaum(v0: f64, v1: f64, tilt: f64) -> f64 {
    (v0 * v0 + v1 * v1 - 2.0 * v0 * v1 * (0.5 * PI * tilt).cos()).max(0.0).sqrt()
}

/// Winds from a place `from` on an orbit with the pole `pole` to one of size `to` with the pole `last`.  `coast`: time
/// spent without thrust halfway.
fn wind(task: &Task, from: Vec3, pole: Vec3, to: f64, last: Vec3, coast: f64) -> Winding {
    let r0 = from.norm();
    let (v0, v1) = ((MU_SUN / r0).sqrt(), (MU_SUN / to).sqrt());
    let axis = pole.cross(last);
    let tilt = axis.norm().atan2(pole.dot(last));
    let axis = if tilt > 1e-9 { unit(axis) } else { Vec3::ZERO };
    let dv = edelbaum(v0, v1, tilt);
    // speed on the circle once this much of the delta-v is spent
    let along = (v0 - v1 * (0.5 * PI * tilt).cos()) / dv;
    let speed = |spent: f64| (v0 * v0 - 2.0 * v0 * spent * along + spent * spent).sqrt();
    let (mut angle, mut t, mut spent, mut idle) = (0.0, 0.0, 0.0, coast);
    // where it is, as an angle from `from` in a plane that turns
    let mut marks = vec![(0.0, 0.0, 0.0)];
    while spent < dv {
        let rate = speed(spent).powi(3) / MU_SUN;
        let mut time = TAU / POINTS / rate;
        if spent >= 0.5 * dv && idle > 0.0 {
            time = time.min(idle);
            idle -= time;
        } else {
            let accel = task.accel * (spent / task.exhaust).min(600.0).exp();
            time = time.min((dv - spent) / accel);
            spent = if time * accel >= 0.999999 * (dv - spent) { dv } else { spent + time * accel };
        }
        angle += rate * time;
        t += time;
        marks.push((t, angle, spent));
    }
    let skip = (marks.len() as f64 / MOST_POINTS).ceil().max(1.0) as usize;
    let end = marks.len() - 1;
    let path = marks.into_iter().enumerate().filter(|(i, _)| i % skip == 0 || *i == end).map(|(_, (t, angle, spent))| {
        let turn = |a: Vec3| if tilt > 1e-9 { turned(a, axis, tilt * spent / dv) } else { a };
        let (r, v) = (turn(turned(unit(from), pole, angle)), speed(spent));
        (t, r * (MU_SUN / (v * v)), turn(pole).cross(r) * v)
    }).collect();
    Winding { path, time: t, dv }
}

impl Winding {
    /// Bends the first or last turn so that it meets a body, whose orbit is not quite round.
    fn meet(&mut self, (r, v): (Vec3, Vec3), at_end: bool) {
        let (_, r0, v0) = self.path[if at_end { self.path.len() - 1 } else { 0 }];
        let turn = (TAU * r0.norm() / v0.norm()).min(0.5 * self.time);
        for (t, place, speed) in self.path.iter_mut() {
            let share = 1.0 - (if at_end { self.time - *t } else { *t }) / turn;
            if share > 0.0 {
                let share = share * share * (3.0 - 2.0 * share);
                *place = *place + (r - r0) * share;
                *speed = *speed + (v - v0) * share;
            }
        }
    }

    fn trip(self, delay: f64) -> Spiral {
        let (_, r, v) = self.path[0];
        let phase = Phase { burns: true, steps: self.path.len() - 1, time: self.time, dv: self.dv };
        Spiral { delay, phases: vec![phase], path: self.path[1..].to_vec(), limited: true, start: Some((r, v)) }
    }
}

/// How far one place on an orbit is ahead of another, rad
fn ahead(a: Vec3, b: Vec3, pole: Vec3) -> f64 {
    pole.dot(b.cross(a)).atan2(a.dot(b))
}

/// Between two moons, if the engine is weak all the way
fn between(sky: &Sky, task: &Task, wait: bool) -> Option<Spiral> {
    let sizes = [task.origin, task.destination].map(|b| sky.facts(b).axis * AU);
    if task.accel > GENTLE * pull(sizes[0].max(sizes[1])) {
        return None;
    }
    let circle = |body: usize, t: f64, size: f64| {
        let (r, v) = sky.state(body, t);
        (unit(r) * size, unit(r.cross(v)))
    };
    let [n0, n1] = sizes.map(|r| (MU_SUN / (r * r * r)).sqrt());
    let half = {
        let v = 0.5 * ((MU_SUN / sizes[0]).sqrt() + (MU_SUN / sizes[1]).sqrt());
        v * v * v / MU_SUN
    };
    let (mut delay, mut coast, mut length) = (0.0, 0.0, 0.0);
    for turn in 0..12 {
        let start = task.t0 + delay;
        let (from, pole) = circle(task.origin, start, sizes[0]);
        let last = circle(task.destination, start + length, sizes[1]).1;
        let mut way = wind(task, from, pole, sizes[1], last, coast);
        if way.dv > task.budget {
            return None;
        }
        length = way.time;
        let goal = sky.state(task.destination, start + length);
        let off = ahead(way.path[way.path.len() - 1].1, goal.0, last);
        if turn > 2 && off.abs() < 1e-3 || turn == 11 {
            if off.abs() > 0.05 {
                return None;
            }
            way.meet(sky.state(task.origin, start), false);
            way.meet(goal, true);
            let mut trip = way.trip(delay);
            trip.path.iter_mut().for_each(|p| p.0 = p.0.min(length));
            return Some(trip);
        }
        // Setting off later puts the ship ahead at the rate of its first orbit, less that of the goal.
        let (time, rate) = if wait { (&mut delay, n0 - n1) } else { (&mut coast, half - n1) };
        *time -= off / rate;
        if *time < 0.0 {
            *time += TAU / rate.abs();
        }
    }
    None
}

/// Between an orbit close to the planet and a moon.  The ship may join or leave that orbit anywhere.
fn beside(sky: &Sky, task: &Task, wait: bool, stop: &Stop) -> Option<Spiral> {
    let up = task.origin > SUN;
    let moon = if up { task.destination } else { task.origin };
    let (near, far) = (sky.near * AU, sky.facts(moon).axis * AU);
    if task.accel < GENTLE * pull(far) {
        let (r, v) = sky.state(moon, task.t0);
        let pole = unit(r.cross(v));
        let size = if up { near } else { far };
        let mut way = wind(task, unit(r) * size, pole, if up { far } else { near }, pole, 0.0);
        if way.dv > task.budget {
            return None;
        }
        if up {
            let goal = sky.state(moon, task.t0 + way.time);
            // it starts wherever it has to
            let off = ahead(way.path[way.path.len() - 1].1, goal.0, pole);
            for (_, r, v) in way.path.iter_mut() {
                (*r, *v) = (turned(*r, pole, -off), turned(*v, pole, -off));
            }
            way.meet(goal, true);
        } else {
            way.meet((r, v), false);
        }
        return Some(way.trip(0.0));
    }
    let trips = HANDOVERS.iter().filter_map(|share| handed_over(sky, task, (MU_SUN * share / task.accel).sqrt().min(0.6 * far), wait, stop));
    trips.min_by(|a, b| a.arrival().total_cmp(&b.arrival()))
}

/// The rest of a trip that one of the other solvers can do, between an orbit around the planet and a moon
fn rest_of(sky: &Sky, task: &Task, wait: bool, stop: &Stop) -> Option<Spiral> {
    if let Some((_, trip)) = spiral::plan(sky, task, wait, stop) {
        return Some(trip);
    }
    let arrival = |full: &Full| full.delay + full.tof;
    let clear = |full: &Full| full.closest() > 0.98 * task.sun_min * AU;
    let tried = |spot: usize, effort: Effort| {
        let mut one = *task;
        if task.origin == SUN { one.origin = sun_spot(task.destination, spot) } else { one.destination = sun_spot(task.origin, spot) }
        thrust::solve(sky, &one, None, effort, stop)?.full.filter(clear).map(|full| (one, full))
    };
    let (one, full) = (0..SPOTS).step_by(3).filter_map(|spot| tried(spot, Effort::Light)).min_by(|a, b| arrival(&a.1).total_cmp(&arrival(&b.1)))?;
    let mut trip = Spiral {
        delay: full.delay, phases: Vec::new(), path: Vec::new(), limited: full.accel_limited,
        start: Some(sky.state(one.origin, one.t0 + full.delay)),
    };
    let (mut at, mut time, mut clock) = (0, 0.0, 0.0);
    for phase in &full.phases {
        let points = full.path.get(at..at + phase.steps)?;
        // speeds are far below light's, so the ship's clock will do
        let span = points.last()?.2 - clock;
        for &(r, u, ship) in points {
            trip.path.push((time + (ship - clock) * phase.time / span, r, u / (1.0 + u.dot(u) / (task.c * task.c)).sqrt()));
        }
        trip.phases.push(Phase { burns: phase.burns, steps: phase.steps, time: phase.time, dv: if phase.burns { phase.dv } else { 0.0 } });
        (at, time, clock) = (at + phase.steps, time + phase.time, clock + span);
    }
    Some(trip)
}

/// `beside` with another solver beyond an orbit of size `middle`
fn handed_over(sky: &Sky, task: &Task, middle: f64, wait: bool, stop: &Stop) -> Option<Spiral> {
    let up = task.origin > SUN;
    let moon = if up { task.destination } else { task.origin };
    let near = sky.near * AU;
    let speed = |r: f64| (MU_SUN / r).sqrt();
    let low = speed(near) - speed(middle);
    if middle < 1.2 * near || low > task.budget {
        return None;
    }
    let higher = sky.with_near(middle / AU, task.t0);
    let lighter = |dv: f64| task.accel * (dv / task.exhaust).min(600.0).exp();
    let end = |path: &[(f64, Vec3, Vec3)], first: bool| {
        let &(_, r, v) = if first { path.first()? } else { path.last()? };
        Some((unit(r) * middle, unit(r.cross(v))))
    };
    let (origin, destination) = if up { (SUN, moon) } else { (moon, SUN) };
    let rest = Task { origin, destination, budget: task.budget - low, sun_min: middle / AU, ..*task };
    if !up {
        let mut trip = rest_of(&higher, &rest, wait, stop)?;
        let used: f64 = trip.phases.iter().filter(|p| p.burns).map(|p| p.dv).sum();
        let (from, pole) = end(&trip.path, false)?;
        let down = wind(&Task { accel: lighter(used), ..*task }, from, pole, near, pole, 0.0);
        let time = trip.arrival() - trip.delay;
        trip.phases.push(Phase { burns: true, steps: down.path.len() - 1, time: down.time, dv: down.dv });
        trip.path.extend(down.path[1..].iter().map(|&(t, r, v)| (time + t, r, v)));
        return Some(trip);
    }
    // how long the way up takes doesn't depend on where it starts
    let (r, v) = sky.state(moon, task.t0);
    let pole = unit(r.cross(v));
    let time = wind(task, unit(r) * near, pole, middle, pole, 0.0).time;
    let rest = rest_of(&higher, &Task { t0: task.t0 + time, accel: lighter(low), ..rest }, wait, stop)?;
    let (to, pole) = end(&rest.path, true)?;
    let mut way = wind(task, unit(to) * near, pole, middle, pole, 0.0);
    let off = ahead(way.path[way.path.len() - 1].1, to, pole);
    for (_, r, v) in way.path.iter_mut() {
        (*r, *v) = (turned(*r, pole, -off), turned(*v, pole, -off));
    }
    let mut trip = way.trip(rest.delay);
    trip.phases.extend(rest.phases);
    trip.path.extend(rest.path.iter().map(|&(t, r, v)| (time + t, r, v)));
    trip.limited = rest.limited;
    Some(trip)
}

/// Whether the engine is so weak next to the planet that only this can solve the trip
pub fn alone(sky: &Sky, task: &Task) -> bool {
    sky.world().is_some() && (task.origin == SUN || task.destination == SUN) && task.accel < LOW * pull(sky.near * AU)
}

/// The trip of a very weak engine around a planet, or None if it isn't for this.  It comes with the task it solves, which
/// names a place on the orbit around the planet instead of SUN.  `after`: whether spiral.rs has failed already.
pub fn plan(sky: &Sky, task: &Task, wait: bool, after: bool, stop: &Stop) -> Option<(Task, Spiral)> {
    sky.world()?;
    let mut one = *task;
    if task.origin == SUN {
        one.origin = sun_spot(task.destination, 0);
    } else if task.destination == SUN {
        one.destination = sun_spot(task.origin, 0);
    }
    let trip = if task.origin == SUN || task.destination == SUN {
        if after { None } else { alone(sky, task).then(|| beside(sky, &one, wait, stop))? }
    } else if after {
        between(sky, &one, wait)
    } else {
        None
    };
    trip.map(|trip| (one, trip))
}
