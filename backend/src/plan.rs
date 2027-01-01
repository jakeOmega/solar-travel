//! One entry point for every budget.  The method is the one in prototype/plan.py.
use crate::assist::{best_window, midcourse, Plan, Search};
use crate::bodies::*;
use crate::flybys::best_flybys;
use crate::moor::{Burns, End, Moorings};
use crate::stop::Stop;
use crate::thrust::{burn_up, seed, solve, Direct, Effort, Task};

#[derive(Clone)]
pub enum Found {
    /// One burn at each end, with full thrust.  It may wait for the best date.
    Direct(Direct),
    /// Coasting arcs joined by instant burns: it waits, flies by other bodies, or burns on the way.
    Patched { route: Vec<usize>, plan: Plan },
}

/// Time between repeats of the two bodies' relative position, s.
pub fn synodic(sky: &Sky, a: usize, b: usize) -> f64 {
    let rate = (sky.facts(a).axis.powf(-1.5) - sky.facts(b).axis.powf(-1.5)).abs();
    YEAR / rate.max(1e-3)
}

/// Reports each trip as it is found; the earliest arrival is the answer.  With each comes the task it solves, which is
/// not quite the one given if it starts and ends in orbits, and what those take.
/// `latest` bounds the search, as the length of a trip already in hand, s.  `flybys` allows them.
///
/// The direct trip is solved with full thrust and relativity.  Its arrival caps the search: waiting,
/// a burn on the way or a flyby is worth trying only if it can arrive sooner.
pub fn plan(
    sky: &Sky, task: &Task, moorings: Option<&Moorings>, wait: bool, flybys: bool, latest: f64, stop: &Stop,
    report: &mut dyn FnMut(&Task, Found, Option<[End; 2]>),
) {
    let Some(moorings) = moorings else {
        let found = direct(sky, task, wait, stop);
        return others(sky, task, None, wait, flybys, latest, found.map(|d| (*task, d, None)), stop, report);
    };
    let found = moorings.fit(task, |one| {
        let found = direct(sky, one, wait, stop)?;
        let burns = Burns::of(&found);
        Some((found, burns))
    });
    others(sky, task, Some(moorings), wait, flybys, latest, found.map(|(one, d, ends)| (one, d, Some(ends))), stop, report);
}

/// The direct trip, on the date or on the best one after it.
pub fn direct(sky: &Sky, task: &Task, wait: bool, stop: &Stop) -> Option<Direct> {
    let Task { origin, destination, accel, exhaust, budget, sun_min, .. } = *task;
    let burning = burn_up(budget / task.c, accel, exhaust, task.c).0; // time to spend the whole budget
    // about how long good departure dates take to come round again: 2 years or less between inner
    // planets, but up to decades between two asteroids
    let again = synodic(sky, origin, destination).min(15.0 * YEAR);
    let mut found = None;
    if wait {
        // The date search further down treats burns as instant.  When they take a real share of the
        // trip, look for the best date with full thrust.
        let share_matters = match seed(sky, task, sun_min, 600) {
            Some(now) => now.tof > 30.0 * DAY && burning > 0.03 * now.tof,
            None => burning > 30.0 * DAY,
        };
        if share_matters || task.interstellar() {
            // on the way to a star only the origin's own motion matters
            let window = if task.interstellar() { 1.1 * again } else { (2.2 * YEAR).max(1.1 * again).min(5.0 * YEAR) };
            found = solve(sky, task, Some(window), Effort::Full, stop).filter(|d| d.full.is_some());
        }
    }
    let arrives = |d: &Direct| d.full.as_ref().map_or(f64::INFINITY, |f| f.delay + f.tof);
    // The search for the best date keeps to dates when the Sun is out of the way, but bending the path
    // around the Sun may be sooner than waiting.
    let sooner_now = |d: &Direct| {
        d.full.as_ref().is_some_and(|f| f.delay > 0.0) && seed(sky, task, 0.0, 600).is_some_and(|s| s.tof < arrives(d))
    };
    if found.as_ref().is_none_or(|d| d.full.as_ref().is_some_and(|f| f.searched) || sooner_now(d)) {
        let now = solve(sky, task, None, Effort::Full, stop);
        let clear = |d: &Direct| d.full.as_ref().is_some_and(|f| f.closest() > 0.99 * sun_min * AU);
        // A short trip whose path had to bend, or couldn't: waiting a few days for a clear way may be sooner.
        let blocked = wait && now.as_ref().is_some_and(|d| arrives(d) < 100.0 * DAY && d.seed.sun < 1.01 * sun_min * AU);
        if blocked && found.is_none() {
            let window = now.as_ref().map_or(0.0, |d| if clear(d) { arrives(d) } else { 2.0 * arrives(d) });
            found = solve(sky, task, Some(window), Effort::Full, stop).filter(clear);
        }
        if found.as_ref().is_none_or(|d| now.as_ref().is_some_and(|n| arrives(n) < arrives(d) && (clear(n) || !clear(d)))) {
            found = now;
        }
    }
    found
}

/// The rest of `plan`, once the direct trip is known, with the task it solves and what its ends take.
fn others(
    sky: &Sky, task: &Task, moorings: Option<&Moorings>, wait: bool, flybys: bool, latest: f64,
    found: Option<(Task, Direct, Option<[End; 2]>)>, stop: &Stop, report: &mut dyn FnMut(&Task, Found, Option<[End; 2]>),
) {
    if stop.asked() {
        return;
    }
    let Task { origin, destination, accel, exhaust, budget, sun_min, .. } = *task;
    let length = found.as_ref().map_or(5.0 * YEAR, |(_, d, _)| d.full.as_ref().map_or(d.seed.tof, |f| f.tof));
    let moorings = moorings.map(|m| m.for_length(length, budget));
    let moorings = moorings.as_ref();
    // time to get out of the orbit first
    let t0 = task.t0 + moorings.map_or(0.0, |m| m.longest_start());
    let axis = |b: usize| sky.facts(b).axis;
    let burning = burn_up(budget / task.c, accel, exhaust, task.c).0;
    let again = synodic(sky, origin, destination).min(15.0 * YEAR);
    // an economical trip to the edge of the system takes far longer than 15 years
    let size = 0.5 * (sky.place(origin, t0).norm() + sky.place(destination, t0).norm()) / AU;
    let mut horizon = (15.0 * YEAR).max(1.3 * 0.5 * size.powf(1.5) * YEAR).min(task.longest()).min(1.02 * latest);
    // departure and arrival of a fully solved trip
    let mut solved = None;
    let mut extra_burn = true;
    if let Some((one, direct, ends)) = found {
        let mut length = direct.seed.tof;
        if let Some(full) = &direct.full {
            length = full.delay + full.tof;
            solved = Some((one.t0 + full.delay, one.t0 + length + ends.map_or(0.0, |e| e[1].time)));
            extra_burn = full.most_coast_switch > 1.001 || full.searched;
        }
        horizon = horizon.min(1.02 * length);
        report(&one, Found::Direct(direct), ends);
    }
    let on = Search { sky, stop, budget, accel, earliest: t0, sun_min, orbits: None, detours: None, trim: f64::INFINITY, moorings, passes: task.passes(), pins: [None; 2], slants: [None; 2] };
    let ends = |route: &[usize], plan: &Plan| moorings.map(|m| m.of_plan(&on, route, plan));
    // Instant burns flatter a trip by up to its burn time, so a smaller lead over a fully solved
    // trip means nothing.  Nor does one under 0.1%, or under 5% for the same trip again: direct, and
    // leaving at practically the same time.
    let worth_it = |route: &[usize], plan: &Plan| {
        solved.is_none_or(|(depart, arrive)| {
            let same = route.len() == 2 && plan.burns.is_empty() && (plan.dates[0] - depart).abs() < burning.max(DAY);
            let lead = burning.max(if same { 0.05 } else { 1e-3 } * (arrive - t0));
            plan.arrive() + ends(route, plan).map_or(0.0, |e| e[1].time) <= arrive - lead
        })
    };
    // The searches below look at dates too far apart for a trip of centuries.
    if task.interstellar() {
        return;
    }
    // The searches below treat burns as instant, which would break the acceleration limit when
    // spending the budget takes a real share of the trip.
    if horizon < 30.0 * DAY || burning > 0.1 * horizon {
        return;
    }
    // Unless the direct trip shows that an extra burn would improve it, only a wholly different way is of use, such as one
    // past the Sun when the bodies lie badly.  That should save a good deal of time.
    let most = if extra_burn { horizon } else { 0.95 / 1.02 * horizon };
    if most > 30.0 * DAY {
        if let Some(plan) = midcourse(&on, origin, destination, most, wait) {
            horizon = horizon.min(1.02 * (plan.arrive() - t0));
            if worth_it(&[origin, destination], &plan) {
                let ends = ends(&[origin, destination], &plan);
                report(task, Found::Patched { route: vec![origin, destination], plan }, ends);
            }
        }
    }
    if !wait {
        return;
    }
    let mut window = 2.2 * YEAR;
    if axis(origin).max(axis(destination)) < 5.0 {
        window = window.max(1.1 * again);
        let hohmann = 0.5 * ((axis(origin) + axis(destination)) / 2.0).powf(1.5) * YEAR;
        // keeps the date grid fine when that is enough to cover every window
        horizon = horizon.min((5.0 * YEAR).max(1.3 * again + 1.5 * hohmann));
    }
    let step = (horizon / DAY / 250.0).max(6.0);
    let steps = (step.min(10.0) * DAY, step * DAY);
    let route = [origin, destination];
    if let Some(plan) = best_window(&on, &route, window.min(0.8 * horizon), horizon, steps) {
        horizon = horizon.min(1.02 * (plan.arrive() - t0));
        if worth_it(&route, &plan) {
            let ends = ends(&route, &plan);
            report(task, Found::Patched { route: route.to_vec(), plan }, ends);
        }
    }
    if stop.asked() || !flybys {
        return;
    }
    if let Some((route, plan)) = best_flybys(&on, origin, destination, window, horizon.min(15.0 * YEAR)) {
        if worth_it(&route, &plan) {
            let ends = ends(&route, &plan);
            report(task, Found::Patched { route, plan }, ends);
        }
    }
}
