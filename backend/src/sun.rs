//! Trips to and from the Sun.
//!
//! A ship can't stop at the Sun, so such a trip starts or ends on a circular orbit SUN_ORBIT from it,
//! moving with that orbit, as other trips match the motion of a body.  The orbit lies in the plane of
//! the other body's own.  Any place on it will do, so this tries places all round and keeps the soonest.
use crate::bodies::*;
use crate::plan::{plan as plan_one, Found};
use crate::stop::Stop;
use crate::thrust::{burn_up, solve, Direct, Task};

/// Every how many places to look first, before the ones next to the best
const COARSE: usize = 3;

/// When a direct trip arrives, s after t0.  Infinite if it dives closer to the Sun than the orbit: `solve` allows
/// that when a body lies behind the Sun, but here another place on the orbit is always clear.
fn length(direct: &Direct) -> f64 {
    let Some(full) = &direct.full else { return direct.seed.tof };
    let clear = full.path.iter().all(|(r, _, _)| r.norm() > 0.98 * SUN_ORBIT * AU);
    if clear { full.delay + full.tof } else { f64::INFINITY }
}

/// Like plan::plan, for a task with SUN at one end.  Each trip comes with the task it solves, which
/// names a place on the orbit instead of SUN.
pub fn plan(sky: &Sky, task: &Task, wait: bool, stop: &Stop, report: &mut dyn FnMut(&Task, Found)) {
    let at = |spot: usize| {
        let mut one = *task;
        // rounding must not put the orbit itself out of bounds
        one.sun_min = task.sun_min.min(0.99 * SUN_ORBIT);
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
    let from = 0.75 * facts(other).axis.min(facts(VENUS).axis);
    let round = (MU_SUN / (SUN_ORBIT * AU)).sqrt();
    if task.budget < round * ((2.0 * from / (from + SUN_ORBIT)).sqrt() - 1.0) {
        return;
    }
    let mut best: Option<(f64, usize)> = None;
    let mut look = |spot: usize| {
        if let Some(direct) = solve(sky, &at(spot), None, stop) {
            if length(&direct) < best.map_or(f64::INFINITY, |b| b.0) {
                best = Some((length(&direct), spot));
            }
        }
        best
    };
    let mut found = None;
    for spot in (0..SPOTS).step_by(COARSE) {
        found = look(spot);
    }
    if let Some((_, middle)) = found {
        for near in 1..COARSE {
            look(middle + near);
            found = look(middle + SPOTS - near);
        }
    }

    // Then everything else that may arrive sooner, from the best place on.
    let first = found.map_or(0, |b| b.1);
    let mut soonest = f64::INFINITY;
    let burning = burn_up(task.budget / C, task.accel, task.exhaust).0;
    // A wait or a flyby seldom helps when there is a direct trip, since the orbit is open on any date.
    let turns = if found.is_some() { 4 } else { 12 };
    for step in (0..SPOTS).step_by(SPOTS / turns) {
        if stop.asked() {
            return;
        }
        let one = at(first + step);
        plan_one(sky, &one, wait, soonest, stop, &mut |trip| {
            let (time, lead) = match &trip {
                Found::Direct(direct) => (length(direct), 0.0),
                // instant burns flatter a trip by up to its burn time
                Found::Patched { plan, .. } => (plan.arrive() - task.t0, burning.max(1e-3 * soonest)),
            };
            if time < soonest && (soonest.is_infinite() || time < soonest - lead) {
                soonest = time;
                report(&one, trip);
            }
        });
    }
}
