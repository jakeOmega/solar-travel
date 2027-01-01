//! The least delta-v that takes a ship from one body to another by a deadline.
//!
//! With years to spare, burns are short next to the trip, so this treats them as instant and moves the dates, and any
//! burns on the way, to wherever the total is lowest.  Close deadlines need faster ships whose burns take a real share of
//! the trip.  Those go to thrust.rs, trying one budget after another.
use crate::assist::{route_cost, Burn, Plan, Search, NEVER};
use crate::bodies::*;
use crate::flybys::{sweep, Way};
use crate::lambert::{lambert, min_sun_distance, POLE};
use crate::plan::{synodic, Found};
use crate::moor::{Berth, Detours};
use crate::polish::{cheapen, settle};
use crate::stop::Stop;
use crate::thrust::{burn_up, solve, Direct, Effort, Task};
use crate::vector::{geomspace, linspace, Vec3};
use std::collections::HashMap;
use std::f64::consts::TAU;

/// Burns longer than this share of the trip count as slow.
const SLOW: f64 = 0.02;
/// Departures looked at for routes with flybys, and the longest such route, s
const FLYBY_WINDOW: f64 = 5.0 * YEAR;
const FLYBY_LONGEST: f64 = 40.0 * YEAR;
/// The grid of dates makes routes look about this much dearer than they are, m/s.
const ROUGH: f64 = 600.0;
/// Faster ships have nothing to gain from flybys, m/s.
const FLYBY_MOST: f64 = 1e5;
/// Routes with flybys refined
const TRIES: usize = 16;
/// The same for trips that leave at once, where each is quicker to refine
const PROMPT_TRIES: usize = 60;
/// Burns at flybys, m/s, small enough that those trips are found easily
const TIGHT: f64 = 1000.0;

/// Half the period of an ellipse that spans both distances, s
fn half_ellipse(a: f64, b: f64) -> f64 {
    0.5 * TAU * ((0.5 * (a + b)).powi(3) / MU_SUN).sqrt()
}

/// A body's year at distance r, s
fn year_at(r: f64) -> f64 {
    TAU * (r * r * r / MU_SUN).sqrt()
}

/// Trips that must leave at once may take this many times half such an ellipse.
const PATIENCE: f64 = 4.0;

/// Delta-v of a coast from one body to another.
fn coast_cost(on: &Search, ends: (usize, usize), leave: f64, arrive: f64) -> f64 {
    arc_cost(on, ends, on.sky.state(ends.0, leave), on.sky.state(ends.1, arrive), arrive - leave)
}

/// `coast_cost` with the places and velocities of the ends known.
fn arc_cost(on: &Search, ends: (usize, usize), (r1, v1): (Vec3, Vec3), (r2, v2): (Vec3, Vec3), time: f64) -> f64 {
    match lambert(r1, r2, time, MU_SUN, false) {
        Some((a, b)) if min_sun_distance(r1, a, r2, b, MU_SUN) > on.sun_min * AU => {
            on.end(ends.0, (a - v1).norm()) + on.end(ends.1, (b - v2).norm())
        }
        _ => NEVER,
    }
}

/// The best coasts on a grid of dates, cheapest first, at most `most` and from different times.
fn coasts(on: &Search, ends: (usize, usize), limit: f64, most: usize) -> Vec<(f64, Plan)> {
    let start = on.earliest;
    let (r1, r2) = (on.sky.place(ends.0, start).norm(), on.sky.place(ends.1, start).norm());
    let top = limit.min(2.0 * half_ellipse(r1, r2));
    // The faster body's place decides most, so its dates are close together and the trip's length need not be.
    // The Sun's spots hold still, so for them it is the other body.
    let year = |body: usize, r: f64| if body > SUN { f64::INFINITY } else { year_at(r) };
    let leaving = year(ends.0, r1) <= year(ends.1, r2);
    let turn = year(ends.0, r1).min(year(ends.1, r2));
    let count = (30.0 * limit / turn).clamp(60.0, 12000.0) as usize;
    let mut found: Vec<(f64, f64, f64)> = Vec::new();
    for anchor in linspace(0.0, limit, count) {
        if on.stop.asked() {
            return Vec::new();
        }
        let mut best = (NEVER, 0.0, 0.0);
        for length in linspace(0.25 * top, top, 36) {
            let (leave, arrive) = if leaving { (anchor, anchor + length) } else { (anchor - length, anchor) };
            if leave < -1.0 || arrive > limit + 1.0 {
                continue;
            }
            let (leave, arrive) = (start + leave.max(0.0), start + arrive.min(limit));
            let cost = coast_cost(on, ends, leave, arrive);
            if cost < best.0 {
                best = (cost, leave, arrive);
            }
        }
        if best.0 < NEVER {
            found.push(best);
        }
    }
    found.sort_by(|a, b| a.0.total_cmp(&b.0));
    let mut kept: Vec<(f64, f64, f64)> = Vec::new();
    for one in found {
        if kept.len() < most && kept.iter().all(|k| (k.1 - one.1).abs() + (k.2 - one.2).abs() > 0.15 * turn.min(limit)) {
            kept.push(one);
        }
    }
    kept.into_iter().map(|(cost, leave, arrive)| (cost, Plan::simple(vec![leave, arrive], None))).collect()
}

/// The cheapest coast that leaves at once, in under one turn around the Sun, with no burn on the way.
/// With a burn on the way or more turns, a ship could loiter near its origin until the planets line up, for next to
/// nothing.  Then the date would hardly matter.
/// `ways` are pairs of ends to choose from: one, or one for each place on the Sun's orbit.  Also returns which it chose.
fn at_once(on: &Search, ways: &[(usize, usize)], limit: f64) -> Option<(f64, Plan, usize)> {
    let start = on.earliest;
    let &(origin, target) = ways.first()?;
    let top = limit.min(PATIENCE * half_ellipse(on.sky.place(origin, start).norm(), on.sky.place(target, start).norm()));
    // short trips change fastest with their length, and the target goes around many times in a long one
    let turn = if target > SUN { f64::INFINITY } else { year_at(on.sky.facts(target).axis * AU) };
    let quick = geomspace(1e-3 * top, top, 300);
    let steady = linspace(0.0, top, (60.0 * top / turn).clamp(300.0, 60000.0) as usize);
    let mut lengths: Vec<f64> = quick.into_iter().chain(steady).filter(|&t| t > 0.0).collect();
    lengths.sort_by(|a, b| a.total_cmp(b));
    let last = lengths.len() - 1;
    // looking up a planet takes much longer than the rest, so it is done once for all ways
    let planet: Option<Vec<(Vec3, Vec3)>> = (target < SUN).then(|| {
        lengths.iter().map_while(|&t| if on.stop.asked() { None } else { Some(on.sky.state(target, start + t)) }).collect()
    });
    let mut dips: Vec<(f64, usize, usize)> = Vec::new();
    for (way, &(origin, target)) in ways.iter().enumerate() {
        if on.stop.asked() {
            return None;
        }
        let from = on.sky.state(origin, start);
        let costs: Vec<f64> = lengths.iter().enumerate().map(|(i, &t)| {
            let to = planet.as_ref().map_or_else(|| on.sky.state(target, start + t), |p| p[i]);
            arc_cost(on, (origin, target), from, to, t)
        }).collect();
        dips.extend((0..=last).filter(|&i| {
            costs[i] < NEVER && (i == 0 || costs[i] <= costs[i - 1]) && (i == last || costs[i] <= costs[i + 1])
        }).map(|i| (costs[i], way, i)));
    }
    dips.sort_by(|a, b| a.0.total_cmp(&b.0));
    let mut best: Option<(f64, f64, usize)> = None;
    for (rough, way, i) in dips.into_iter().take(6) {
        let mut keep = |cost: f64, length: f64| {
            if cost < NEVER && best.is_none_or(|b| cost < b.0) {
                best = Some((cost, length, way));
            }
        };
        keep(rough, lengths[i]);
        // golden section
        let (mut low, mut high) = (lengths[i.saturating_sub(1)], lengths[(i + 1).min(last)]);
        let share = 0.5 * (5.0_f64.sqrt() - 1.0);
        for _ in 0..25 {
            let (a, b) = (high - share * (high - low), low + share * (high - low));
            let (at_a, at_b) = (coast_cost(on, ways[way], start, start + a), coast_cost(on, ways[way], start, start + b));
            keep(at_a, a);
            keep(at_b, b);
            if at_a < at_b { high = b } else { low = a }
        }
    }
    best.map(|(cost, length, way)| (cost, Plan::simple(vec![start, start + length], None), way))
}

/// Starting points with a burn far from both ends: near the Sun to gain speed, or far out to change course cheaply.
fn detours(on: &Search, ends: (usize, usize), limit: f64, most: usize) -> Vec<(f64, Plan)> {
    let start = on.earliest;
    let mut found: Vec<(f64, Plan)> = Vec::new();
    let turn = |body: usize| if body > SUN { 0.0 } else { year_at(on.sky.place(body, start).norm()) };
    for leave in linspace(0.0, (0.5 * limit).min(turn(ends.0).max(turn(ends.1))), 24) {
        if on.stop.asked() {
            return Vec::new();
        }
        let leave = start + leave;
        let (r0, v0) = on.sky.state(ends.0, leave);
        let far = on.sky.place(ends.1, leave).norm();
        let ahead = r0 - POLE * r0.dot(POLE);
        let ahead = ahead / ahead.norm();
        let side = POLE.cross(ahead);
        let mut best: Option<(f64, Plan)> = None;
        for radius in geomspace(1.05 * on.sun_min * AU, 3.0 * far.max(r0.norm()), 10) {
            for twelfth in 1..12 {
                let (sin, cos) = (TAU * twelfth as f64 / 12.0).sin_cos();
                let place: Vec3 = (ahead * cos + side * sin) * radius;
                for first in [0.5, 0.8, 1.1, 1.5] {
                    let burn = leave + first * half_ellipse(r0.norm(), radius);
                    let left = start + limit - burn;
                    if !(left > 5.0 * DAY) {
                        continue;
                    }
                    let Some((a, coming)) = lambert(r0, place, burn - leave, MU_SUN, false) else { continue };
                    let paid = on.end(ends.0, (a - v0).norm());
                    if best.as_ref().is_some_and(|b| paid >= b.0) || !(min_sun_distance(r0, a, place, coming, MU_SUN) > on.sun_min * AU) {
                        continue;
                    }
                    for second in [0.4, 0.7, 1.0, 1.4, f64::INFINITY] {
                        let time = left.min(second * half_ellipse(radius, far));
                        let (r, v) = on.sky.state(ends.1, burn + time);
                        let Some((c, d)) = lambert(place, r, time, MU_SUN, false) else { continue };
                        let cost = paid + (c - coming).norm() + on.end(ends.1, (d - v).norm());
                        if best.as_ref().is_none_or(|b| cost < b.0) && min_sun_distance(place, c, r, d, MU_SUN) > on.sun_min * AU {
                            best = Some((cost, Plan::simple(vec![leave, burn + time], Some(Burn { leg: 0, t: burn, place }))));
                        }
                    }
                }
            }
        }
        found.extend(best);
    }
    found.sort_by(|a, b| a.0.total_cmp(&b.0));
    found.truncate(most);
    found
}

/// The cheapest trip found without flybys that arrives within `limit`.
fn direct(on: &Search, ends: (usize, usize), limit: f64) -> Option<(f64, Plan)> {
    let latest = on.earliest + limit;
    let mut best: Option<(f64, Plan)> = None;
    let mut keep = |found: (f64, Plan)| {
        if found.0 < NEVER && best.as_ref().is_none_or(|b| found.0 < b.0) {
            best = Some(found);
        }
    };
    let route = [ends.0, ends.1];
    let mut near: Vec<(f64, Plan)> = coasts(on, ends, limit, 8).iter().map(|(_, plan)| cheapen(on, &route, plan, latest, false)).collect();
    near.sort_by(|a, b| a.0.total_cmp(&b.0));
    for (_, plan) in near.iter().take(3) {
        keep(cheapen(on, &route, plan, latest, true));
    }
    near.into_iter().take(1).for_each(&mut keep);
    for (_, plan) in detours(on, ends, limit, 5) {
        keep(cheapen(on, &route, &plan, latest, false));
    }
    best
}

/// The same trip out of `Sky::reversed`, or into it.
fn turned(plan: &Plan, sum: f64) -> Plan {
    let legs = plan.dates.len() - 1;
    let burns = plan.burns.iter().rev().map(|b| Burn { leg: legs - 1 - b.leg, t: sum - b.t, place: mirrored(b.place) });
    Plan {
        dates: plan.dates.iter().rev().map(|t| sum - t).collect(),
        burns: burns.collect(),
        turns: plan.turns.iter().rev().copied().collect(),
    }
}

/// The cheapest route past other planets that costs under `most`.
fn flybys(on: &Search, ends: (usize, usize), limit: f64, most: f64) -> Option<(f64, Vec<usize>, Plan)> {
    let horizon = limit.min(FLYBY_LONGEST);
    let window = FLYBY_WINDOW.min(0.8 * horizon);
    // `sweep` looks for tours of the inner planets in the first years only.  That is where they belong on the way out.
    // On the way in they come last, so then it looks at the way out in a sky that runs backward.
    let sum = 2.0 * on.earliest + horizon;
    let back = on.sky.reversed(sum);
    let outward = on.sky.facts(ends.0).axis <= on.sky.facts(ends.1).axis;
    let mut ways: Vec<Way> = Vec::new();
    // The work grows fast with the delta-v allowed, so start low.
    for share in [0.4, 0.65, 1.0] {
        let bound = share * most + ROUGH;
        // with no budget, `sweep` doesn't favour early arrivals
        ways = if outward {
            sweep(&Search { budget: 0.0, ..*on }, ends.0, ends.1, window, horizon, bound, false)?
        } else {
            let found = sweep(&Search { budget: 0.0, sky: &back, ..*on }, ends.1, ends.0, window, horizon, bound, false)?;
            let out = |way: Way| Way { route: way.route.into_iter().rev().collect(), plan: turned(&way.plan, sum), cost: way.cost };
            found.into_iter().map(out).collect()
        };
        if ways.iter().any(|way| way.cost < share * most) {
            break;
        }
    }
    // one start for each route and season
    let mut kinds: HashMap<(&[usize], i64), usize> = HashMap::new();
    for (i, way) in ways.iter().enumerate() {
        let first = kinds.entry((&way.route, ((way.plan.dates[0] - on.earliest) / (200.0 * DAY)) as i64)).or_insert(i);
        if way.cost < ways[*first].cost {
            *first = i;
        }
    }
    let mut starts: Vec<usize> = kinds.into_values().collect();
    starts.sort_by(|&a, &b| ways[a].cost.total_cmp(&ways[b].cost).then(a.cmp(&b)));
    let latest = on.earliest + limit;
    let mut near: Vec<(f64, usize, Plan)> = Vec::new();
    for i in starts.into_iter().take(TRIES) {
        let (cost, plan) = cheapen(on, &ways[i].route, &ways[i].plan, latest, false);
        near.push((cost, i, plan));
    }
    near.sort_by(|a, b| a.0.total_cmp(&b.0));
    near.into_iter().take(4).map(|(_, i, plan)| {
        let (cost, plan) = cheapen(on, &ways[i].route, &plan, latest, true);
        (cost, ways[i].route.clone(), plan)
    }).filter(|f| f.0 < most).min_by(|a, b| a.0.total_cmp(&b.0))
}

/// The cheapest route past other planets that leaves at once and costs under `most`.
/// Such a ship could still pass the time until the planets line up, then burn hard at one of them, which comes to launching
/// late.  So no burn at a flyby may be over `trim`, no leg goes once around the Sun or back to the planet it left, and there are no burns
/// away from planets.  The trip may take `patience` times as long as half an ellipse.
fn flybys_at_once(on: &Search, ends: (usize, usize), limit: f64, most: f64, patience: f64, trim: f64) -> Option<(f64, Vec<usize>, Plan)> {
    let size = |body: usize| on.sky.facts(body).axis * AU;
    let horizon = limit.min(patience * half_ellipse(size(ends.0), size(ends.1)));
    let on = &Search { trim, ..*on };
    let allowed = trim;
    let mut ways: Vec<Way> = Vec::new();
    for share in [0.4, 0.65, 1.0] {
        ways = sweep(&Search { budget: 0.0, ..*on }, ends.0, ends.1, 0.0, horizon, share * most + ROUGH, true)?;
        if ways.iter().any(|way| way.cost < share * most) {
            break;
        }
    }
    // one start for each route and season of its first flyby
    let mut kinds: HashMap<(&[usize], i64), usize> = HashMap::new();
    for (i, way) in ways.iter().enumerate() {
        let first = kinds.entry((&way.route, ((way.plan.dates[1] - on.earliest) / (60.0 * DAY)) as i64)).or_insert(i);
        if way.cost < ways[*first].cost {
            *first = i;
        }
    }
    let mut starts: Vec<usize> = kinds.into_values().collect();
    starts.sort_by(|&a, &b| ways[a].cost.total_cmp(&ways[b].cost).then(a.cmp(&b)));
    starts.into_iter().take(PROMPT_TRIES).map(|i| {
        let route = &ways[i].route;
        let mut plan = ways[i].plan.clone();
        let mut trim = allowed;
        // the search only makes larger burns dear, so aim lower until none is too large
        for _ in 0..6 {
            let on = Search { trim, ..*on };
            let (cost, better) = settle(&on, route, &plan, on.earliest + horizon, true);
            plan = better;
            if cost > 1.5 * most || on.stop.asked() {
                break;
            }
            let (mut largest, mut stop) = (0.0_f64, 0);
            let cost = route_cost(&Search { trim: f64::INFINITY, ..on }, route, &plan, |part| {
                if stop > 0 && stop < route.len() - 1 {
                    largest = largest.max(part.dv);
                }
                stop += 1;
            });
            if largest <= 1.02 * allowed {
                return (cost, route.clone(), plan);
            }
            trim = (trim - 1.5 * (largest - allowed)).max(0.0);
        }
        (NEVER, route.clone(), plan)
    }).filter(|f| f.0 < most).min_by(|a, b| a.0.total_cmp(&b.0))
}

/// The lowest budget that arrives in time with full thrust, starting from what instant burns would need.
fn with_thrust(sky: &Sky, task: &Task, limit: f64, guess: f64, may_wait: bool, stop: &Stop) -> Option<Direct> {
    let mut best: Option<Direct> = None;
    // on the way to a star only the planet's own motion matters
    let window = if task.interstellar() { (1.1 * synodic(sky, task.origin, task.destination)).min(0.5 * limit) } else { 0.5 * limit };
    let mut fits = |budget: f64| {
        let one = Task { budget, ..*task };
        for wait in [None, Some(window)].into_iter().take(if may_wait { 2 } else { 1 }) {
            let found = solve(sky, &one, wait, Effort::Full, stop);
            let clear = |d: &Direct| d.full.as_ref().is_some_and(|f| f.delay + f.tof <= limit && f.closest() > 0.99 * task.sun_min * AU);
            if let Some(found) = found.filter(clear) {
                best = Some(found);
                return true;
            }
        }
        false
    };
    let (mut low, mut high) = (0.0, guess);
    if fits(high) {
        // slow trips to the stars are not always solved, so one that fails doesn't rule out those below it
        let misses = if task.interstellar() { 4 } else { 1 };
        while low == 0.0 && high > 100.0 {
            match (1..=misses).map(|i| 0.75_f64.powi(i) * high).find(|&budget| fits(budget)) {
                Some(budget) => high = budget,
                None => low = 0.75 * high,
            }
        }
    } else {
        let mut grow = 1.03;
        loop {
            low = high;
            high *= grow;
            grow = (grow * grow).min(1.5);
            // past some point the acceleration, not the budget, decides
            if low > task.c.min(30.0 * guess) || stop.asked() {
                return None;
            }
            if fits(high) {
                break;
            }
        }
    }
    while high - low > 1e-3 * high && !stop.asked() {
        let middle = 0.5 * (low + high);
        if fits(middle) { high = middle } else { low = middle }
    }
    best
}

/// Delta-v of a trip with full thrust, with what the orbits at its ends add
fn thrust_cost(on: &Search, task: &Task, direct: &Direct) -> f64 {
    let burns: Vec<f64> = direct.full.iter().flat_map(|f| &f.phases).filter(|p| p.burns).map(|p| p.dv).collect();
    let extra = |body: usize, dv: Option<&f64>| dv.map_or(0.0, |&dv| on.end(body, dv) - dv);
    let last = if task.stops { extra(task.destination, burns.last()) } else { 0.0 };
    burns.iter().sum::<f64>() + extra(task.origin, burns.first()) + last
}

/// Reports trips that arrive within `limit` of the task's date, each cheaper than the last.  The task's budget is ignored.
/// Unless it `may_wait`, the ship leaves at once: see `at_once` and `flybys_at_once`, which `patience` and `trim` are for.
/// Each comes with the task it solves, which names a place on the Sun's orbit instead of SUN.
pub fn plan(sky: &Sky, task: &Task, limit: f64, may_wait: bool, flybys_too: bool, patience: f64, trim: f64, orbits: Option<[Berth; 2]>, detours: Option<&Detours>, stop: &Stop, report: &mut dyn FnMut(&Task, Found)) {
    let on = Search { sky, stop, budget: 0.0, accel: task.accel, earliest: task.t0, sun_min: task.sun_min, orbits, detours, trim: f64::INFINITY, moorings: None, passes: task.passes(), pins: [None; 2], slants: [None; 2] };
    let sun = task.origin == SUN || task.destination == SUN;
    let at = |spot: usize| {
        let mut one = *task;
        if task.origin == SUN {
            one.origin = sun_spot(task.destination, spot);
        } else if task.destination == SUN {
            one.destination = sun_spot(task.origin, spot);
        }
        // rounding must not put the orbit itself out of bounds
        one.sun_min = if sun { task.sun_min.min(0.99 * sky.near) } else { task.sun_min };
        one
    };
    // Speeding up, and slowing down again unless the ship only passes, for a straight line that takes the whole time
    let straight = |one: &Task| {
        let apart = (sky.place(one.destination, one.t0) - sky.place(one.origin, one.t0)).norm();
        (if task.stops { 2.0 } else { 1.0 }) * task.c * (apart / limit / task.c).min(0.999).atanh()
    };
    if task.interstellar() {
        let tries = if sun { 12 } else { 1 };
        let found = (0..tries).filter_map(|i| {
            let one = at(i * SPOTS / tries);
            let found = with_thrust(sky, &one, limit, straight(&one) + 5e4, may_wait, stop)?;
            Some((thrust_cost(&on, &one, &found), one, found))
        }).min_by(|a, b| a.0.total_cmp(&b.0));
        if let Some((_, one, found)) = found {
            report(&one, Found::Direct(found));
        }
        return;
    }
    let search = |one: &Task| Search { sun_min: one.sun_min, ..on };
    let mut one = at(0);
    let found = if !may_wait {
        let ways: Vec<Task> = (0..if sun { SPOTS } else { 1 }).map(at).collect();
        let ends: Vec<(usize, usize)> = ways.iter().map(|w| (w.origin, w.destination)).collect();
        at_once(&search(&one), &ends, limit).map(|(cost, plan, way)| {
            one = ways[way];
            (cost, plan)
        })
    } else if sun {
        // which place on the orbit is best hardly matters when the date is free, so look at some first
        let mut spots: Vec<(f64, usize)> = (0..SPOTS).step_by(6).filter_map(|spot| {
            let one = at(spot);
            coasts(&search(&one), (one.origin, one.destination), limit, 1).first().map(|c| (c.0, spot))
        }).collect();
        spots.sort_by(|a, b| a.0.total_cmp(&b.0));
        let Some(&(_, spot)) = spots.first() else { return };
        let tried = [0, 3, SPOTS - 3].map(|by| {
            let one = at(spot + by);
            (direct(&search(&one), (one.origin, one.destination), limit), one)
        });
        let best = tried.into_iter().filter_map(|(found, one)| found.map(|f| (f, one))).min_by(|a, b| a.0.0.total_cmp(&b.0.0));
        best.map(|(found, best)| {
            one = best;
            found
        })
    } else {
        direct(&search(&one), (one.origin, one.destination), limit)
    };
    if stop.asked() {
        return;
    }
    // A ship in a hurry flies nearly straight, past the Sun on either side.  Instant burns only look at one.
    let size = |body: usize| if body > SUN { sky.near * AU } else { sky.place(body, task.t0).norm() };
    let hurry = limit < 0.6 * half_ellipse(size(one.origin), size(one.destination));
    let slow = found.as_ref().is_none_or(|(cost, plan)| {
        burn_up(cost / task.c, task.accel, task.exhaust, task.c).0 > SLOW * (plan.arrive() - plan.dates[0])
    });
    if hurry || slow {
        let guess = found.as_ref().map_or(f64::INFINITY, |f| f.0).min(straight(&one) + 1e4);
        if let Some(full) = with_thrust(sky, &one, limit, guess, may_wait, stop) {
            let cost = thrust_cost(&on, &one, &full);
            if slow || found.as_ref().is_none_or(|f| cost < f.0) {
                report(&one, Found::Direct(full));
                return;
            }
        }
        if slow {
            return;
        }
    }
    let Some((most, plan)) = found else { return };
    report(&one, Found::Patched { route: vec![one.origin, one.destination], plan });
    if !flybys_too || limit < 0.5 * YEAR || stop.asked() {
        return;
    }
    let (on, ends, most) = (search(&one), (one.origin, one.destination), most.min(FLYBY_MOST));
    let found = if may_wait {
        flybys(&on, ends, limit, most)
    } else {
        // room for larger burns brings up so many more routes that good ones with small burns can get lost
        let tight = if trim > TIGHT { flybys_at_once(&on, ends, limit, most, patience, TIGHT) } else { None };
        let loose = flybys_at_once(&on, ends, limit, most, patience, trim);
        tight.into_iter().chain(loose).min_by(|a, b| a.0.total_cmp(&b.0))
    };
    if let Some((_, route, plan)) = found {
        report(&one, Found::Patched { route, plan });
    }
}
