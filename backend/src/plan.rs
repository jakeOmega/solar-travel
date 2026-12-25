//! One entry point for every budget.  The method is the one in prototype/plan.py.
use crate::assist::{best_on_route, midcourse, Plan, Search};
use crate::bodies::*;
use crate::stop::Stop;
use crate::thrust::{burn_up, seed, solve, Direct, Effort, Task, LONGEST};

pub enum Found {
    /// One burn at each end, with full thrust.  It may wait for the best date.
    Direct(Direct),
    /// Coasting arcs joined by instant burns: it waits, flies by other bodies, or burns on the way.
    Patched { route: Vec<usize>, plan: Plan },
}

/// Flyby bodies worth trying: everything between Venus and the farther end.
const INNER: [usize; 3] = [VENUS, EARTH, MARS];
const PASSED: [usize; 7] = [VENUS, EARTH, MARS, JUPITER, SATURN, URANUS, NEPTUNE];

fn routes(origin: usize, destination: usize) -> Vec<Vec<usize>> {
    let axis = |b: usize| facts(b).axis;
    let top = axis(origin).max(axis(destination));
    let mut out = vec![vec![origin, destination]];
    for b in PASSED {
        if b != origin && b != destination && axis(b) <= top {
            out.push(vec![origin, b, destination]);
        }
    }
    if axis(destination) > 5.0 && INNER.contains(&origin) {
        if origin != VENUS {
            out.push(vec![origin, VENUS, EARTH, destination]);
        }
        for b in [SATURN, URANUS] {
            if axis(b) < axis(destination) {
                out.push(vec![origin, JUPITER, b, destination]);
            }
        }
    }
    out
}

/// Time between repeats of the two bodies' relative position, s.
fn synodic(a: usize, b: usize) -> f64 {
    let rate = (facts(a).axis.powf(-1.5) - facts(b).axis.powf(-1.5)).abs();
    YEAR / rate.max(1e-3)
}

/// Reports each trip as it is found; the earliest arrival is the answer.
/// `latest` bounds the search, as the length of a trip already in hand, s.
///
/// The direct trip is solved with full thrust and relativity.  Its arrival caps the search: waiting,
/// a burn on the way or a flyby is worth trying only if it can arrive sooner.
pub fn plan(sky: &Sky, task: &Task, wait: bool, latest: f64, stop: &Stop, report: &mut dyn FnMut(Found)) {
    let Task { origin, destination, t0, accel, exhaust, budget, sun_min } = *task;
    let axis = |b: usize| facts(b).axis;
    let burning = burn_up(budget / C, accel, exhaust).0; // time to spend the whole budget
    // about how long good departure dates take to come round again: 2 years or less between inner
    // planets, but up to decades between two asteroids
    let again = synodic(origin, destination).min(15.0 * YEAR);
    // an economical trip to the edge of the system takes far longer than 15 years
    let size = 0.5 * (sky.place(origin, t0).norm() + sky.place(destination, t0).norm()) / AU;
    let mut horizon = (15.0 * YEAR).max(1.3 * 0.5 * size.powf(1.5) * YEAR).min(LONGEST).min(1.02 * latest);

    let mut found = None;
    if wait {
        // The date search further down treats burns as instant.  When they take a real share of the
        // trip, look for the best date with full thrust.
        let share_matters = match seed(sky, task, sun_min, 600) {
            Some(now) => now.tof > 30.0 * DAY && burning > 0.03 * now.tof,
            None => burning > 30.0 * DAY,
        };
        if share_matters {
            let window = (2.2 * YEAR).max(1.1 * again).min(5.0 * YEAR);
            found = solve(sky, task, Some(window), Effort::Full, stop).filter(|d| d.full.is_some());
        }
    }
    let arrives = |d: &Direct| d.full.as_ref().map_or(f64::INFINITY, |f| f.delay + f.tof);
    if found.as_ref().is_none_or(|d| d.full.as_ref().is_some_and(|f| f.searched)) {
        let now = solve(sky, task, None, Effort::Full, stop);
        if found.as_ref().is_none_or(|d| now.as_ref().is_some_and(|n| arrives(n) < arrives(d))) {
            found = now;
        }
    }
    if stop.asked() {
        return;
    }
    // departure and arrival of a fully solved trip
    let mut solved = None;
    let mut extra_burn = true;
    if let Some(direct) = found {
        let mut length = direct.seed.tof;
        if let Some(full) = &direct.full {
            length = full.delay + full.tof;
            solved = Some((t0 + full.delay, t0 + length));
            extra_burn = full.most_coast_switch > 1.001 || full.searched;
        }
        horizon = horizon.min(1.02 * length);
        report(Found::Direct(direct));
    }
    // Instant burns flatter a trip by up to its burn time, so a smaller lead over a fully solved
    // trip means nothing.  Nor does one under 0.1%, or under 5% for the same trip again: direct, and
    // leaving at practically the same time.
    let worth_it = |route: &[usize], plan: &Plan| {
        solved.is_none_or(|(depart, arrive)| {
            let same = route.len() == 2 && plan.burn.is_none() && (plan.dates[0] - depart).abs() < burning.max(DAY);
            let lead = burning.max(if same { 0.05 } else { 1e-3 } * (arrive - t0));
            plan.arrive() <= arrive - lead
        })
    };
    // The searches below treat burns as instant, which would break the acceleration limit when
    // spending the budget takes a real share of the trip.
    if horizon < 30.0 * DAY || burning > 0.1 * horizon {
        return;
    }
    let on = Search { sky, stop, budget, earliest: t0, sun_min };
    if extra_burn {
        if let Some(plan) = midcourse(&on, origin, destination, horizon, wait) {
            horizon = horizon.min(1.02 * (plan.arrive() - t0));
            if worth_it(&[origin, destination], &plan) {
                report(Found::Patched { route: vec![origin, destination], plan });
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
    for route in routes(origin, destination) {
        if stop.asked() {
            return;
        }
        if route.len() > 2 {
            horizon = horizon.min(15.0 * YEAR); // flybys need a fine grid of dates
        }
        let step = (horizon / DAY / 250.0).max(6.0);
        let steps = (step.min(10.0) * DAY, step * DAY);
        if let Some(plan) = best_on_route(&on, &route, window.min(0.8 * horizon), horizon, steps) {
            horizon = horizon.min(1.02 * (plan.arrive() - t0));
            if worth_it(&route, &plan) {
                report(Found::Patched { route, plan });
            }
        }
    }
}
