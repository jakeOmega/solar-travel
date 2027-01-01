//! Trips to and from the Sun.
//!
//! A ship can't stop at the Sun, so such a trip starts or ends on a circular orbit SUN_ORBIT from it,
//! moving with that orbit, as other trips match the motion of a body.  The orbit lies in the plane of
//! the other body's own.  Any place on it will do, so this tries places all round and keeps the soonest.
//! A ship that doesn't stop only has to get that near.
use crate::bodies::*;
use crate::moor::{End, Moorings};
use crate::plan::{plan as plan_one, Found};
use crate::stop::Stop;
use crate::thrust::{burn_up, seed, solve, Direct, Effort, Task};

/// Every how many places to look first, before the ones next to the best
const COARSE: usize = 3;

/// When a direct trip arrives, s after t0.  Infinite if it dives closer to the Sun than the orbit: `solve` allows
/// that when a body lies behind the Sun, but here another place on the orbit is always clear.
fn length(sky: &Sky, direct: &Direct) -> f64 {
    let Some(full) = &direct.full else { return direct.seed.tof };
    let clear = full.path.iter().all(|(r, _, _)| r.norm() > 0.98 * sky.near * AU);
    if clear { full.delay + full.tof } else { f64::INFINITY }
}

/// Like plan::plan, for a task with SUN at one end.  Each trip comes with the task it solves, which
/// names a place on the orbit instead of SUN.
pub fn plan(
    sky: &Sky, task: &Task, moorings: Option<&Moorings>, wait: bool, stop: &Stop,
    report: &mut dyn FnMut(&Task, Found, Option<[End; 2]>),
) {
    let whole = task;
    // choosing a place on the orbit needs only a rough idea of what the other end takes
    let rough = match moorings {
        Some(m) => m.rough(task),
        None => Some(*task),
    };
    let Some(task) = &rough else { return };
    let at = |spot: usize| {
        let mut one = *task;
        // rounding must not put the orbit itself out of bounds
        one.sun_min = task.sun_min.min(0.99 * sky.near);
        if task.origin == SUN {
            one.origin = sun_spot(task.destination, spot);
        } else {
            one.destination = sun_spot(task.origin, spot);
        }
        one
    };
    // Joining the orbit from an arc that comes from farther out takes at least this burn, however the
    // ship got onto the arc.  No arc starts nearer than the inmost body it could come from.
    let other = if task.origin == SUN { task.destination } else { task.origin };
    let from = 0.75 * sky.facts(other).axis.min(sky.inmost());
    let round = (MU_SUN / (sky.near * AU)).sqrt();
    let joins = task.stops || task.origin == SUN;
    if joins && task.budget < round * ((2.0 * from / (from + sky.near)).sqrt() - 1.0) {
        return;
    }
    let mut best: Option<(f64, usize)> = None;
    // The fast model picks the place, which it does as well as a full solve and far quicker.  It fails at
    // very low thrust, where only the full solve will do.
    let mut look = |spot: usize, fully: bool| {
        let one = at(spot);
        let time = if fully {
            solve(sky, &one, None, Effort::Light, stop).map(|direct| length(sky, &direct))
        } else {
            seed(sky, &one, one.sun_min, 150).map(|s| s.tof)
        };
        if let Some(time) = time {
            if time < best.map_or(f64::INFINITY, |b| b.0) {
                best = Some((time, spot));
            }
        }
        best
    };
    let mut found = None;
    for fully in [false, true] {
        for spot in (0..SPOTS).step_by(COARSE) {
            found = look(spot, fully);
        }
        if let Some((_, middle)) = found {
            for near in 1..COARSE {
                look(middle + near, fully);
                found = look(middle + SPOTS - near, fully);
            }
            break;
        }
    }

    // The fast model is a little off about the best place when burns are a real share of the trip.
    let burning = burn_up(task.budget / task.c, task.accel, task.exhaust, task.c).0;
    if let Some((time, middle)) = found.filter(|b| burning > 0.01 * b.0) {
        let full = |spot: usize| solve(sky, &at(spot), None, Effort::Light, stop).map_or(f64::INFINITY, |d| length(sky, &d));
        let mut here = (full(middle), middle);
        if here.0.is_infinite() {
            here.0 = time;
        }
        for stride in [COARSE, 1] {
            for way in [stride, SPOTS - stride] {
                let start = here.1;
                while !stop.asked() {
                    let next = (here.1 + way) % SPOTS;
                    let there = full(next);
                    if there >= here.0 || next == start {
                        break;
                    }
                    here = (there, next);
                }
                if here.1 != start {
                    break;
                }
            }
        }
        found = Some(here);
    }

    // Then everything else that may arrive sooner, from the best place on.
    let first = found.map_or(0, |b| b.1);
    let mut soonest = f64::INFINITY;
    // A wait or a flyby seldom helps when there is a direct trip, since the orbit is open on any date,
    // and only if the budget is little more than the burn to join the orbit from far away.
    let ample = task.budget > 2.0 * round * (std::f64::consts::SQRT_2 - 1.0);
    let turns = if found.is_none() { 12 } else if ample { 1 } else { 4 };
    for (turn, step) in (0..SPOTS).step_by(SPOTS / turns).enumerate() {
        if stop.asked() {
            return;
        }
        let one = at(first + step);
        // flybys take most of the time, and leave some choice of where to join the orbit
        let one = Task { t0: whole.t0, accel: whole.accel, budget: whole.budget, ..one };
        plan_one(sky, &one, moorings, wait, turn % 4 == 0, soonest, stop, &mut |one, trip, ends| {
            let after = ends.map_or(0.0, |e| e[1].time) - whole.t0;
            let (time, lead) = match &trip {
                Found::Direct(direct) => (one.t0 + length(sky, direct) + after, 0.0),
                // instant burns flatter a trip by up to its burn time
                Found::Patched { plan, .. } => (plan.arrive() + after, burning.max(1e-3 * soonest)),
            };
            if time < soonest && (soonest.is_infinite() || time < soonest - lead) {
                soonest = time;
                report(one, trip, ends);
            }
        });
    }
}
