//! Low delta-v search: departure windows, planetary flybys and burns on the way.
//!
//! The method is the one in prototype/assist.py: impulsive patched conics.  A route is a list of
//! bodies, and the search is a shortest path over (leave body k at date i, reach body k+1 at date j).
//! A leg fixes the arrival velocity, so this is exact on the date grid for any number of flybys.
use crate::bodies::{Pull, Sky, AU, BODIES, DAY, MU_SUN};
use crate::lambert::{lambert, min_sun_distance, POLE};
use crate::stop::Stop;
use crate::vector::{geomspace, linspace, vec3, Vec3};

/// The cost of a trip that can't be flown.
const NEVER: f64 = 1e9;

/// A burn away from any body.
#[derive(Clone, Copy)]
pub struct Burn {
    pub t: f64,
    pub place: Vec3,
}

/// A trip as its dates at each body of its route, with at most one burn on the way.
#[derive(Clone)]
pub struct Plan {
    pub dates: Vec<f64>,
    pub burn: Option<Burn>,
}

impl Plan {
    pub fn arrive(&self) -> f64 {
        self.dates[self.dates.len() - 1]
    }
}

/// One stop of a costed trip.
#[derive(Clone, Copy)]
pub struct Part {
    pub t: f64,
    /// None for a burn on the way
    pub body: Option<usize>,
    pub place: Vec3,
    /// The body's velocity, or zero for a burn on the way
    pub speed: Vec3,
    pub dv: f64,
    /// Closest approach of a flyby, m from the centre
    pub periapsis: Option<f64>,
}

/// What a search is about, apart from its route.
#[derive(Clone, Copy)]
pub struct Search<'a> {
    pub sky: &'a Sky,
    pub stop: &'a Stop,
    pub budget: f64,
    /// Nothing leaves before this.
    pub earliest: f64,
    /// Keep-out distance from the Sun, AU
    pub sun_min: f64,
}

/// Delta-v to turn incoming excess velocity a into outgoing b, given their sizes, and the flyby radius.
fn flyby_cost(a: Vec3, na: f64, b: Vec3, nb: f64, pull: Pull, exact: bool) -> (f64, f64) {
    let Pull { mu, lowest } = pull;
    let turn = (a.dot(b) / (na * nb)).clamp(-1.0, 1.0).acos();
    let most = |r: f64| (1.0 / (1.0 + r * na * na / mu)).asin() + (1.0 / (1.0 + r * nb * nb / mu)).asin();
    let limit = most(lowest);
    if turn > limit {
        // the planet can't supply all of the turn
        let push = (na * na + nb * nb - 2.0 * na * nb * (turn - limit).cos()).max(0.0).sqrt();
        return (push, lowest);
    }
    // periapsis from the mean speed; exact for an unpowered flyby
    let mut r = mu / (na * nb) * (1.0 / (turn.max(1e-6) / 2.0).sin() - 1.0);
    if exact {
        let (mut low, mut high) = (lowest, (r * 10.0).max(10.0 * lowest));
        for _ in 0..60 {
            let mid = (low * high).sqrt();
            if most(mid) > turn { low = mid } else { high = mid }
        }
        r = (low * high).sqrt();
    }
    let r = r.max(lowest);
    let burn = ((na * na + 2.0 * mu / r).sqrt() - (nb * nb + 2.0 * mu / r).sqrt()).abs();
    (burn, r)
}

/// An arc between two dates, as excess velocities at its ends.
#[derive(Clone, Copy)]
struct Leg {
    out: Vec3,
    out_size: f64,
    into: Vec3,
    into_size: f64,
}

/// Cheapest cost by arrival date, with the dates that give it.  grids[k]: when route[k] may be visited.
/// Costs above `limit` are left infinite.  None if asked to stop.
fn search(on: &Search, route: &[usize], grids: &[Vec<f64>], limit: f64) -> Option<Vec<(f64, Vec<f64>)>> {
    let ends = |k: usize| -> Vec<(Vec3, Vec3)> { grids[k].iter().map(|&t| on.sky.state(route[k], t)).collect() };
    // best[i][j]: cheapest way to arrive at date j having left the body before at date i
    let mut best: Vec<Vec<f64>> = Vec::new();
    let mut legs: Vec<Vec<Option<Leg>>> = Vec::new();
    let mut back: Vec<Vec<Vec<usize>>> = Vec::new();
    let mut from = ends(0);
    for k in 0..route.len() - 1 {
        let to = ends(k + 1);
        let mut next: Vec<Vec<Option<Leg>>> = Vec::with_capacity(from.len());
        for (i, &(r1, v1)) in from.iter().enumerate() {
            if on.stop.asked() {
                return None;
            }
            next.push(to.iter().enumerate().map(|(j, &(r2, v2))| {
                let tof = grids[k + 1][j] - grids[k][i];
                if !(tof > 5.0 * DAY) {
                    return None;
                }
                let (a, b) = lambert(r1, r2, tof, MU_SUN, false)?;
                if !(min_sun_distance(r1, a, r2, b, MU_SUN) > on.sun_min * AU) {
                    return None;
                }
                let (out, into) = (a - v1, b - v2);
                Some(Leg { out, out_size: out.norm(), into, into_size: into.norm() })
            }).collect());
        }
        if k == 0 {
            best = next.iter().map(|row| row.iter().map(|leg| match leg {
                Some(leg) if leg.out_size <= limit => leg.out_size,
                _ => f64::INFINITY,
            }).collect()).collect();
        } else {
            let mut cost = vec![vec![f64::INFINITY; to.len()]; from.len()];
            let mut source = vec![vec![0; to.len()]; from.len()];
            for j in 0..from.len() {
                if on.stop.asked() {
                    return None;
                }
                for (i, row) in legs.iter().enumerate() {
                    let (so_far, Some(before)) = (best[i][j], row[j]) else { continue };
                    if !so_far.is_finite() {
                        continue;
                    }
                    for (l, after) in next[j].iter().enumerate() {
                        let Some(after) = after else { continue };
                        // a flyby costs at least the difference of the two speeds at its lowest point
                        let turn = flyby_cost(before.into, before.into_size, after.out, after.out_size, BODIES[route[k]].pull, false).0;
                        let total = so_far + turn;
                        if total < cost[j][l] && total <= limit {
                            cost[j][l] = total;
                            source[j][l] = i;
                        }
                    }
                }
            }
            best = cost;
            back.push(source);
        }
        legs = next;
        from = to;
    }
    let last = grids.len() - 1;
    Some((0..grids[last].len()).map(|j| {
        let (mut least, mut at) = (f64::INFINITY, 0);
        for (i, row) in legs.iter().enumerate() {
            let Some(leg) = row[j] else { continue };
            let total = best[i][j] + leg.into_size;
            if total < least {
                (least, at) = (total, i);
            }
        }
        let mut dates = vec![0.0; grids.len()];
        dates[last] = grids[last][j];
        let (mut after, mut here) = (j, at);
        for k in (0..last).rev() {
            dates[k] = grids[k][here];
            if k > 0 {
                let before = back[k - 1][here][after];
                (after, here) = (here, before);
            }
        }
        (least, dates)
    }).collect())
}

/// Costs one fully specified trip, showing each stop to `keep`.  NEVER if it can't be flown.
pub fn route_cost(on: &Search, route: &[usize], plan: &Plan, mut keep: impl FnMut(Part)) -> f64 {
    let count = route.len() + if plan.burn.is_some() { 1 } else { 0 };
    // the burn comes on the first leg
    let node = |i: usize| -> (f64, Option<usize>) {
        match plan.burn {
            Some(burn) if i == 1 => (burn.t, None),
            Some(_) if i > 1 => (plan.dates[i - 1], Some(route[i - 1])),
            _ => (plan.dates[i], Some(route[i])),
        }
    };
    for i in 1..count {
        if !(node(i).0 - node(i - 1).0 >= 0.05 * DAY) {
            return NEVER;
        }
    }
    let place = |i: usize| -> (Vec3, Vec3) {
        match (node(i), plan.burn) {
            ((t, Some(body)), _) => on.sky.state(body, t),
            (_, Some(burn)) => (burn.place, Vec3::ZERO),
            _ => (Vec3::ZERO, Vec3::ZERO),
        }
    };
    let mut total = 0.0;
    let mut arriving = Vec3::ZERO;
    let (mut r, mut v) = place(0);
    for i in 0..count {
        let (t, body) = node(i);
        let mut leaving = Vec3::ZERO;
        let mut next = (Vec3::ZERO, Vec3::ZERO);
        let mut coming = Vec3::ZERO;
        if i + 1 < count {
            next = place(i + 1);
            let Some((a, b)) = lambert(r, next.0, node(i + 1).0 - t, MU_SUN, false) else { return NEVER };
            let sun = min_sun_distance(r, a, next.0, b, MU_SUN) / AU;
            if sun < on.sun_min {
                total += 1e6 * (on.sun_min - sun);
            }
            (leaving, coming) = (a, b);
        }
        let (dv, periapsis) = if i == 0 {
            ((leaving - v).norm(), None)
        } else if i + 1 == count {
            ((arriving - v).norm(), None)
        } else if let Some(body) = body {
            let (a, b) = (arriving - v, leaving - v);
            let (dv, r) = flyby_cost(a, a.norm(), b, b.norm(), BODIES[body].pull, true);
            (dv, Some(r))
        } else {
            ((leaving - arriving).norm(), None)
        };
        total += dv;
        keep(Part { t, body, place: r, speed: v, dv, periapsis });
        arriving = coming;
        (r, v) = next;
    }
    if total.is_finite() { total } else { NEVER }
}

/// Nelder and Mead's simplex search for the least f.
fn nelder_mead(f: &impl Fn(&[f64]) -> f64, x: &[f64], step: &[f64], stop: &Stop) -> (Vec<f64>, f64) {
    let n = x.len();
    let mut points: Vec<(Vec<f64>, f64)> = Vec::with_capacity(n + 1);
    points.push((x.to_vec(), f(x)));
    for i in 0..n {
        let mut p = x.to_vec();
        p[i] += step[i];
        let cost = f(&p);
        points.push((p, cost));
    }
    for _ in 0..250 * n {
        points.sort_by(|a, b| a.1.total_cmp(&b.1));
        if points[n].1 - points[0].1 < 1e-9 * (points[0].1.abs() + 1e-12) || stop.asked() {
            break;
        }
        let centre: Vec<f64> = (0..n).map(|k| points[..n].iter().map(|p| p.0[k]).sum::<f64>() / n as f64).collect();
        let along = |from: &[f64], share: f64| -> Vec<f64> { (0..n).map(|k| centre[k] + share * (from[k] - centre[k])).collect() };
        let mirrored = along(&points[n].0, -1.0);
        let cost = f(&mirrored);
        if cost < points[0].1 {
            let further = along(&points[n].0, -2.0);
            let better = f(&further);
            points[n] = if better < cost { (further, better) } else { (mirrored, cost) };
        } else if cost < points[n - 1].1 {
            points[n] = (mirrored, cost);
        } else {
            let closer = along(if cost < points[n].1 { &mirrored } else { &points[n].0 }, 0.5);
            let found = f(&closer);
            if found < cost.min(points[n].1) {
                points[n] = (closer, found);
            } else {
                let best = points[0].0.clone();
                for p in points[1..].iter_mut() {
                    for k in 0..n {
                        p.0[k] = 0.5 * (p.0[k] + best[k]);
                    }
                    p.1 = f(&p.0);
                }
            }
        }
    }
    let mut least = 0;
    for i in 1..points.len() {
        if points[i].1 < points[least].1 {
            least = i;
        }
    }
    points.swap_remove(least)
}

/// Least delta-v with the arrival date held: the other dates and the burn move.
fn cheapest(on: &Search, route: &[usize], plan: &Plan, leaves_now: bool) -> (Plan, f64) {
    let held = if leaves_now { 1 } else { 0 };
    let moving = route.len() - 1 - held;
    let unpack = |z: &[f64]| {
        let mut dates = plan.dates.clone();
        for k in 0..moving {
            dates[held + k] = z[k] * DAY + on.earliest;
        }
        let burn = plan.burn.map(|_| Burn {
            t: z[moving] * DAY + on.earliest,
            place: vec3(z[moving + 1], z[moving + 2], z[moving + 3]) * AU,
        });
        Plan { dates, burn }
    };
    let f = |z: &[f64]| {
        let p = unpack(z);
        if p.dates[0] < on.earliest - 0.1 { NEVER } else { route_cost(on, route, &p, |_| {}) }
    };
    let mut z: Vec<f64> = (0..moving).map(|k| (plan.dates[held + k] - on.earliest) / DAY).collect();
    let mut step = vec![3.0; moving];
    if let Some(burn) = plan.burn {
        let p = burn.place / AU;
        z.extend_from_slice(&[(burn.t - on.earliest) / DAY, p.x, p.y, p.z]);
        step.extend_from_slice(&[3.0, 0.02, 0.02, 0.02]);
    }
    let mut best = f(&z);
    if z.is_empty() {
        return (plan.clone(), best);
    }
    for _ in 0..12 {
        // restarts, since the simplex collapses in curved valleys
        let (found, cost) = nelder_mead(&f, &z, &step, on.stop);
        z = found;
        let gain = best - cost;
        best = if gain < 0.05 { best.min(cost) } else { cost };
        if gain < 0.05 {
            break;
        }
        for s in step.iter_mut() {
            *s *= 0.5;
        }
    }
    (unpack(&z), best)
}

/// The earliest arrival found near a starting trip.
///
/// One slide ends where the simplex search fails to fit a slightly shorter trip into the budget,
/// which can be too early: a last-bit change in the arithmetic then moves the answer by 10%.
/// Starting again from the answer, with fresh steps, gets past most of those.
fn earliest_arrival(on: &Search, route: &[usize], start: &Plan, leaves_now: bool) -> Option<Plan> {
    let mut best = slide(on, route, start, leaves_now)?;
    for _ in 0..10 {
        let Some(next) = slide(on, route, &best, leaves_now) else { break };
        let gain = best.arrive() - next.arrive();
        if gain > 0.0 {
            best = next;
        }
        if gain < 1e-3 * (best.arrive() - on.earliest) {
            break;
        }
    }
    Some(best)
}

/// Slides the arrival date down while the cost, optimised again, still fits the budget.
fn slide(on: &Search, route: &[usize], start: &Plan, leaves_now: bool) -> Option<Plan> {
    let (mut good, cost) = cheapest(on, route, start, leaves_now);
    if cost > on.budget {
        return None;
    }
    let step = 0.02 * (good.arrive() - on.earliest);
    let mut bad: Option<f64> = None;
    for _ in 0..30 {
        if on.stop.asked() {
            return None;
        }
        let t = match bad {
            Some(bad) if good.arrive() - bad < 0.02 * DAY => break,
            Some(bad) => 0.5 * (good.arrive() + bad),
            None => good.arrive() - step,
        };
        let last = good.dates.len() - 1;
        if t <= good.dates[last - 1] {
            bad = Some(t);
            continue;
        }
        let mut sooner = good.clone();
        sooner.dates[last] = t;
        let (plan, cost) = cheapest(on, route, &sooner, leaves_now);
        if cost <= on.budget { good = plan } else { bad = Some(t) }
    }
    Some(good)
}

/// Coarse search for leaving at once with one burn on the way, often near the Sun.
/// The burn is placed on a polar grid in the ecliptic.  Gives the first arrival that fits.
fn midcourse_grid(on: &Search, origin: usize, destination: usize, horizon: f64) -> Option<(f64, Burn)> {
    let t0 = on.earliest;
    let (r0, v0) = on.sky.state(origin, t0);
    let e1 = r0 - POLE * r0.dot(POLE);
    let e1 = e1 / e1.norm();
    let e2 = POLE.cross(e1);
    let mut burns: Vec<(Burn, Vec3, f64)> = Vec::new();
    for tenth in 4..33 {
        let angle = (10.0 * tenth as f64).to_radians();
        for radius in [1.05 * on.sun_min, 0.2, 0.4, 0.7, 1.1] {
            let place = (e1 * angle.cos() + e2 * angle.sin()) * (radius * AU);
            for days in geomspace(15.0, 260.0, 24) {
                let Some((a, b)) = lambert(r0, place, days * DAY, MU_SUN, false) else { continue };
                let cost = (a - v0).norm();
                if min_sun_distance(r0, a, place, b, MU_SUN) > 0.99 * on.sun_min * AU && cost < 1.05 * on.budget {
                    burns.push((Burn { t: days * DAY, place }, b, cost));
                }
            }
        }
    }
    for days in geomspace(30.0, horizon / DAY, 110) {
        if on.stop.asked() {
            return None;
        }
        let time = days * DAY;
        let (r, v) = on.sky.state(destination, t0 + time);
        let mut best: Option<(f64, Burn)> = None;
        for &(burn, coming, first) in &burns {
            if !(time - burn.t > 5.0 * DAY) {
                continue;
            }
            let Some((a, b)) = lambert(burn.place, r, time - burn.t, MU_SUN, false) else { continue };
            let cost = first + (a - coming).norm() + (b - v).norm();
            if cost < best.map_or(f64::INFINITY, |b| b.0) && min_sun_distance(burn.place, a, r, b, MU_SUN) > 0.99 * on.sun_min * AU {
                best = Some((cost, burn));
            }
        }
        if let Some((cost, burn)) = best {
            if cost <= 1.03 * on.budget {
                return Some((t0 + time, Burn { t: t0 + burn.t, ..burn }));
            }
        }
    }
    None
}

/// Earliest arrival with one burn on the way.
pub fn midcourse(on: &Search, origin: usize, destination: usize, horizon: f64, wait: bool) -> Option<Plan> {
    let (arrive, burn) = midcourse_grid(on, origin, destination, horizon)?;
    // all four starts, since they can end in different valleys
    [1.0, 1.05, 1.12, 1.25]
        .into_iter()
        .filter_map(|longer| {
            let start = Plan { dates: vec![on.earliest, on.earliest + (arrive - on.earliest) * longer], burn: Some(burn) };
            earliest_arrival(on, &[origin, destination], &start, !wait)
        })
        .min_by(|a, b| a.arrive().total_cmp(&b.arrive()))
}

/// start, start + step and so on, before start + end.
fn dates(start: f64, first: f64, end: f64, step: f64) -> Vec<f64> {
    let count = ((end - first) / step).ceil().max(0.0) as usize;
    (0..count).map(|i| start + first + i as f64 * step).collect()
}

/// Grid search plus refinement for one route, leaving within `window`.  steps: spacing of departures, and of the rest.
pub fn best_on_route(on: &Search, route: &[usize], window: f64, horizon: f64, steps: (f64, f64)) -> Option<Plan> {
    let last = route.len() - 1;
    // each flyby may fall anywhere up to its share of the horizon; arrival anywhere
    let mut grids = vec![dates(on.earliest, 0.0, window, steps.0)];
    for k in 1..=last {
        let top = if k == last { horizon } else { window + (horizon - window) * k as f64 / last as f64 };
        grids.push(dates(on.earliest, steps.1, top, steps.1));
    }
    let found = search(on, route, &grids, on.budget + 400.0)?;
    let first: Vec<usize> = (0..found.len()).filter(|&i| found[i].0 <= on.budget + 400.0).collect();
    let sure = first.iter().copied().find(|&i| found[i].0 <= on.budget).or(first.last().copied())?;
    let span: Vec<usize> = first.into_iter().filter(|&i| i <= sure).collect();
    let mut tried = None;
    for at in linspace(0.0, (span.len() - 1) as f64, 4) {
        let i = span[at as usize];
        if tried == Some(i) {
            continue;
        }
        tried = Some(i);
        let start = Plan { dates: found[i].1.clone(), burn: None };
        if let Some(plan) = earliest_arrival(on, route, &start, false) {
            return Some(plan);
        }
    }
    None
}
