//! One entry point for every budget.  The method is the one in prototype/plan.py.
use crate::assist::{best_on_route, midcourse, Plan, Search};
use crate::bodies::*;
use crate::stop::Stop;
use crate::thrust::{solve, Direct, Task, LONGEST};

pub enum Found {
    /// Leaves on the date itself.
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
/// The direct trip leaving now is solved with full thrust and relativity.  Its arrival caps the
/// search: waiting, a burn on the way or a flyby is worth trying only if it can arrive sooner.
pub fn plan(sky: &Sky, task: &Task, wait: bool, latest: f64, stop: &Stop, report: &mut dyn FnMut(Found)) {
    let Task { origin, destination, t0, accel, budget, sun_min } = *task;
    let axis = |b: usize| facts(b).axis;
    // an economical trip to the edge of the system takes far longer than 15 years
    let size = 0.5 * (sky.place(origin, t0).norm() + sky.place(destination, t0).norm()) / AU;
    let mut horizon = (15.0 * YEAR).max(1.3 * 0.5 * size.powf(1.5) * YEAR).min(LONGEST).min(1.02 * latest);

    // Instant burns flatter a trip by up to its burn time, so a smaller lead over a fully solved
    // trip means nothing.  Nor does one under 0.1%.
    let mut beat = f64::INFINITY;
    let mut extra_burn = true;
    if let Some(direct) = solve(sky, task, stop) {
        if stop.asked() {
            return;
        }
        if let Some(full) = &direct.full {
            beat = t0 + full.tof - (budget / accel).max(1e-3 * full.tof);
            extra_burn = full.most_coast_switch > 1.001;
        }
        horizon = horizon.min(1.02 * direct.full.as_ref().map_or(direct.seed.tof, |f| f.tof));
        report(Found::Direct(direct));
    }
    // The searches below treat burns as instant, which would break the acceleration limit when
    // spending the budget takes a real share of the trip.
    if horizon < 30.0 * DAY || budget / accel > 0.1 * horizon {
        return;
    }
    let on = Search { sky, stop, budget, earliest: t0, sun_min };
    if extra_burn {
        if let Some(plan) = midcourse(&on, origin, destination, horizon, wait) {
            horizon = horizon.min(1.02 * (plan.arrive() - t0));
            if plan.arrive() <= beat {
                report(Found::Patched { route: vec![origin, destination], plan });
            }
        }
    }
    if !wait {
        return;
    }
    let mut window = 2.2 * YEAR;
    if axis(origin).max(axis(destination)) < 5.0 {
        // good dates recur each synodic period: 2 years or less between inner planets, but up to
        // decades between two asteroids
        let again = synodic(origin, destination).min(15.0 * YEAR);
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
            if plan.arrive() <= beat {
                report(Found::Patched { route, plan });
            }
        }
    }
}
