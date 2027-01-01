//! Low delta-v search: departure windows, planetary flybys and burns on the way.
//!
//! The method is the one in prototype/assist.py: impulsive patched conics.  A route is a list of
//! bodies with a date at each.  This file prices routes and searches the ones without flybys; flybys.rs
//! searches the rest and polish.rs refines them.
use crate::bodies::{Orbits, Pull, Sky, AU, DAY, MU_SUN};
use crate::lambert::{closest, lambert, lambert_turns, min_sun_distance, Turns, POLE};
use crate::moor::{Berth, Detours, Moorings};
use crate::stop::Stop;
use crate::vector::{geomspace, linspace, vec3, Vec3};

impl Search<'_> {
    /// What a burn at a flyby counts for in a search, with what is over `trim` made dear.
    pub fn trimmed(&self, dv: f64) -> f64 {
        dv + 10.0 * (dv - self.trim).max(0.0)
    }

    /// Acceleration for `bend`.  `home` marks a ship that has only been near the body it left.  Leaving is paid for
    /// far from that body, and falling back to burn deep in its gravity would get round that.  So would slowing down
    /// deep in the gravity of the body it is going to, ahead of arriving.
    pub fn pull_accel(&self, home: bool, body: usize) -> f64 {
        let deep = || match (self.moorings.and_then(|m| m.at(body)), self.orbits.and_then(|ends| ends.into_iter().find(|end| end.body == body))) {
            (Some(mooring), _) => mooring.deep(),
            (None, Some(end)) => end.deep(),
            (None, None) => false,
        };
        if home && !deep() { 0.0 } else { self.accel }
    }

    /// Delta-v to leave a body at `speed` relative to it, or to stop there: from far outside its gravity, or from an orbit.
    pub fn end(&self, body: usize, speed: f64) -> f64 {
        if self.passes == Some(body) {
            return 0.0;
        }
        if let Some(mooring) = self.moorings.and_then(|m| m.at(body)) {
            return mooring.cost(speed);
        }
        let ways = self.climbs(body);
        let cost = ways.iter().flatten().map(|way| way.cost(speed)).min_by(f64::total_cmp).unwrap_or(speed);
        self.detours.map_or(cost, |d| cost.min(d.cost(body, speed)))
    }

    /// The highest speed that `end` gives for this cost, or 0 if it is too little to get away.
    pub fn end_speed(&self, body: usize, cost: f64) -> f64 {
        if self.passes == Some(body) {
            return if cost < 0.0 { 0.0 } else { cost + self.fastest_pass(body) };
        }
        if let Some(mooring) = self.moorings.and_then(|m| m.at(body)) {
            return mooring.speed(cost);
        }
        let ways = self.climbs(body);
        let speed = ways.iter().flatten().map(|way| way.speed(cost)).max_by(f64::total_cmp).unwrap_or(cost.max(0.0));
        self.detours.map_or(speed, |d| speed.max(d.speed(body, cost)))
    }

    /// About the highest speed past a body, next to it, of a ship that fell toward the Sun from far out, m/s
    pub fn fastest_pass(&self, body: usize) -> f64 {
        2.42 * (MU_SUN / self.sky.place(body, self.earliest).norm()).sqrt()
    }

    /// If trips start and end in orbits, the two ways out of one: straight from it, or by first dropping down to pass
    /// close to the body and burning there, which pays for fast trips from high orbits.
    fn climbs(&self, body: usize) -> [Option<Climb>; 2] {
        let end = self.orbits.and_then(|ends| ends.into_iter().find(|end| end.body == body && end.deep()));
        let (Some(Berth { radius, moon, .. }), Some(Orbits { mu, usual, .. })) = (end, self.sky.orbits(body)) else { return [None; 2] };
        // `drop` is the burn to fall from the orbit to r, and `there` the speed on getting to r
        let climb = |mu: f64, r: f64, drop: f64, there: f64| {
            let away = (2.0 * mu / r).sqrt();
            Climb { away, escape: drop + away - there, most: self.accel * 2.0 * r / away, lift: None }
        };
        // out of an orbit around a moon first
        let lift = moon.filter(|m| m.radius > 0.0).map(|m| {
            let Climb { away, escape, most, .. } = climb(m.mu, m.radius, 0.0, (m.mu / m.radius).sqrt());
            Lift { away, escape, most }
        });
        let round = (mu / radius).sqrt();
        let falls = usual < radius;
        let slow = (2.0 * mu * usual / (radius * (radius + usual))).sqrt();
        let drop = |dv: f64| lift.map_or(dv, |lift| lift.cost(dv));
        [Some(Climb { lift, ..climb(mu, radius, 0.0, round) }), falls.then(|| climb(mu, usual, drop(round - slow), slow * radius / usual))]
    }
}

/// A way out of an orbit.  The ship first works up to escape speed, in several passes if it is weak.  The rest of the
/// burn counts for more while the ship is still deep down, as in `bend`.
#[derive(Clone, Copy)]
struct Climb {
    /// Escape speed where it burns, m/s
    away: f64,
    /// Delta-v up to that speed
    escape: f64,
    /// How much more fits in while deep down
    most: f64,
    /// The way out of a moon's gravity, which the burn starts in
    lift: Option<Lift>,
}

/// The same for a moon
#[derive(Clone, Copy)]
struct Lift {
    away: f64,
    escape: f64,
    most: f64,
}

impl Climb {
    fn cost(&self, speed: f64) -> f64 {
        let cost = Lift { away: self.away, escape: self.escape, most: self.most }.cost(speed);
        self.lift.map_or(cost, |lift| lift.cost(cost))
    }

    fn speed(&self, cost: f64) -> f64 {
        let left = self.lift.map_or(cost, |lift| lift.speed(cost));
        Lift { away: self.away, escape: self.escape, most: self.most }.speed(left)
    }
}

impl Lift {
    /// Delta-v to be going at `speed` far away
    fn cost(&self, speed: f64) -> f64 {
        let change = (speed * speed + self.away * self.away).sqrt() - self.away;
        if change <= self.most { self.escape + change } else { self.escape + self.most + speed - far_speed(self.away, self.most) }
    }

    fn speed(&self, cost: f64) -> f64 {
        let left = (cost - self.escape).max(0.0);
        if left <= self.most { far_speed(self.away, left) } else { far_speed(self.away, self.most) + left - self.most }
    }
}

/// Speed far away after passing escape speed by this much.
fn far_speed(away: f64, extra: f64) -> f64 {
    (extra * (extra + 2.0 * away)).sqrt()
}

/// The cost of a trip that can't be flown.
pub const NEVER: f64 = 1e9;

/// A burn away from any body.
#[derive(Clone, Copy)]
pub struct Burn {
    /// It comes between this stop of the route and the next.
    pub leg: usize,
    pub t: f64,
    pub place: Vec3,
}

/// A trip as its dates at each body of its route, with at most one burn between each two.
#[derive(Clone)]
pub struct Plan {
    pub dates: Vec<f64>,
    /// In the order they are made
    pub burns: Vec<Burn>,
    /// Turns round the Sun on each leg.  Those with a burn, and any not listed, take under one.
    pub turns: Vec<Turns>,
}

impl Plan {
    pub fn simple(dates: Vec<f64>, burn: Option<Burn>) -> Plan {
        Plan { dates, burns: burn.into_iter().collect(), turns: Vec::new() }
    }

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
    /// Turns round the Sun before the next stop
    pub turns: Turns,
}

/// What a search is about, apart from its route.
#[derive(Clone, Copy)]
pub struct Search<'a> {
    pub sky: &'a Sky,
    pub stop: &'a Stop,
    pub budget: f64,
    /// Acceleration at departure, m/s^2.  Burns are instant except that a weak engine can't use a flyby's gravity.
    pub accel: f64,
    /// Nothing leaves before this.
    pub earliest: f64,
    /// Keep-out distance from the Sun, AU
    pub sun_min: f64,
    /// The bodies at the ends and the size of the orbit around each, m.  None if trips start and end outside their gravity.
    /// This takes any amount of time to get in and out of them for granted.
    pub orbits: Option<[Berth; 2]>,
    /// Ways past other moons that go with `orbits`
    pub detours: Option<&'a Detours>,
    /// The largest burn allowed at a flyby, m/s.  More counts many times over.
    pub trim: f64,
    /// The same as `orbits` where time matters
    pub moorings: Option<&'a Moorings>,
    /// The destination, if the ship may arrive there at any speed
    pub passes: Option<usize>,
    /// Dates to leave and to arrive, if the moons at that end have set them
    pub pins: [Option<f64>; 2],
    /// How what the moons at an end take depends on the direction
    pub slants: [Option<Slant>; 2],
}

/// What it takes to leave or reach a moon in one direction rather than another, about a velocity that is known
#[derive(Clone, Copy)]
pub struct Slant {
    /// Velocity relative to the planet, far away
    pub far: Vec3,
    /// How the delta-v changes with it, apart from what the speed does
    pub pull: Vec3,
    /// And with the square of the distance from it, 1/(m/s)
    pub bend: f64,
}

impl Slant {
    fn more(&self, far: Vec3) -> f64 {
        let off = far - self.far;
        self.pull.dot(off) + self.bend * off.dot(off)
    }
}

/// A flyby whose size of burn and turn beyond the planet's reach are still apart.
#[derive(Clone, Copy)]
pub struct Bend {
    /// Delta-v for the change in speed
    pub gain: f64,
    /// Turn still missing at the lowest safe flyby, radians; negative if there is some to spare
    pub short: f64,
    pub periapsis: f64,
}

/// The flyby that turns incoming excess velocity a into outgoing b, given their sizes.
///
/// A burn deep in a planet's gravity changes the speed far away by more than its own size.  Only what `accel` gives
/// while the ship is that near counts so, and the rest is priced far away.
pub fn bend(a: Vec3, na: f64, b: Vec3, nb: f64, pull: Pull, accel: f64, exact: bool) -> Bend {
    let Pull { mu, lowest } = pull;
    let turn = (a.dot(b) / (na * nb)).clamp(-1.0, 1.0).acos();
    let most = |r: f64| (1.0 / (1.0 + r * na * na / mu)).asin() + (1.0 / (1.0 + r * nb * nb / mu)).asin();
    let short = turn - most(lowest);
    let mut r = lowest;
    if short < 0.0 {
        // periapsis from the mean speed; exact for an unpowered flyby
        r = mu / (na * nb) * (1.0 / (turn.max(1e-6) / 2.0).sin() - 1.0);
        if exact {
            let (mut low, mut high) = (lowest, (r * 10.0).max(10.0 * lowest));
            for _ in 0..60 {
                let mid = (low * high).sqrt();
                if most(mid) > turn { low = mid } else { high = mid }
            }
            r = (low * high).sqrt();
        }
        r = r.max(lowest);
    }
    let fall = 2.0 * mu / r;
    let deep = (na * na + fall).sqrt();
    let change = (nb * nb + fall).sqrt() - deep;
    let most = accel * 2.0 * r / deep;
    let mut gain = change.abs();
    if gain > most {
        let reached = deep + change.clamp(-most, most);
        gain = most + (nb - (reached * reached - fall).max(0.0).sqrt()).abs();
    }
    Bend { gain, short, periapsis: r }
}

/// Delta-v of a flyby: a burn at closest approach, and another far away for any turn that is missing,
/// or one far away for both.
pub fn flyby_cost(a: Vec3, na: f64, b: Vec3, nb: f64, bend: &Bend) -> f64 {
    if bend.short <= 0.0 || a == b {
        return bend.gain;
    }
    let both = (na * na + nb * nb - 2.0 * na * nb * bend.short.cos()).max(0.0).sqrt();
    both.min(bend.gain + 2.0 * na.min(nb) * (0.5 * bend.short).sin())
}

/// Cheapest cost by arrival date for a coast from one body to another, with the best departure.
/// Costs above `limit` are left infinite.  None if asked to stop.
fn search(on: &Search, ends: (usize, usize), leave: &[f64], arrive: &[f64], limit: f64) -> Option<Vec<(f64, f64)>> {
    let to: Vec<(Vec3, Vec3)> = arrive.iter().map(|&t| on.sky.state(ends.1, t)).collect();
    let mut best = vec![(f64::INFINITY, 0.0); arrive.len()];
    for &start in leave {
        if on.stop.asked() {
            return None;
        }
        let (r1, v1) = on.sky.state(ends.0, start);
        for ((&end, &(r2, v2)), best) in arrive.iter().zip(&to).zip(best.iter_mut()) {
            if !(end - start > 5.0 * DAY) {
                continue;
            }
            let Some((a, b)) = lambert(r1, r2, end - start, MU_SUN, false) else { continue };
            let out = (a - v1).norm();
            let paid = on.end(ends.0, out);
            let total = paid + on.end(ends.1, (b - v2).norm());
            if paid <= limit && total < best.0 && min_sun_distance(r1, a, r2, b, MU_SUN) > on.sun_min * AU {
                *best = (total, start);
            }
        }
    }
    Some(best)
}

/// Costs one fully specified trip, showing each stop to `keep`.  NEVER if it can't be flown.
/// The total is more than the stops add up to if a flyby takes a larger burn than allowed.
pub fn route_cost(on: &Search, route: &[usize], plan: &Plan, mut keep: impl FnMut(Part)) -> f64 {
    price(on, route, plan, |part, a, b, bend| {
        let mut part = part;
        part.dv = match bend {
            Some(bend) => flyby_cost(a, a.norm(), b, b.norm(), bend),
            None => part.body.map_or((b - a).norm(), |body| on.end(body, (b - a).norm())),
        };
        keep(part);
        if bend.is_some() { on.trimmed(part.dv) } else { part.dv }
    })
}

/// Adds up what `cost` makes of each stop: the change from one velocity to another, and the bend if it is a flyby.
pub fn price(on: &Search, route: &[usize], plan: &Plan, mut cost: impl FnMut(Part, Vec3, Vec3, Option<&Bend>) -> f64) -> f64 {
    let mut total = 0.0;
    let mut arriving = Vec3::ZERO;
    let last = route.len() - 1;
    let mut burns = plan.burns.iter().peekable();
    // from here on the ship only comes near the body it is going to
    let there = route.iter().rposition(|&b| b != route[last]).map_or(0, |i| i + 1);
    let (mut r, mut v) = on.sky.state(route[0], plan.dates[0]);
    let (mut t, mut body, mut at, mut home) = (plan.dates[0], Some(route[0]), 0, true);
    loop {
        let mut part = Part { t, body, place: r, speed: v, dv: 0.0, periapsis: None, turns: Turns::default() };
        if at == last && body.is_some() {
            total += cost(part, arriving, v, None) + on.slants[1].map_or(0.0, |s| s.more(arriving - v));
            break;
        }
        // the next stop: a burn on this leg, or the next body
        let next = burns.next_if(|b| b.leg == at && body.is_some());
        let (t2, (r2, v2)) = match next {
            Some(burn) => (burn.t, (burn.place, Vec3::ZERO)),
            None => (plan.dates[at + 1], on.sky.state(route[at + 1], plan.dates[at + 1])),
        };
        if !(t2 - t >= 0.05 * DAY) {
            return NEVER;
        }
        if next.is_none() && body.is_some() {
            part.turns = plan.turns.get(at).copied().unwrap_or_default();
        }
        let Some((out, coming)) = lambert_turns(r, r2, t2 - t, MU_SUN, false, part.turns) else { return NEVER };
        let sun = closest(r, out, r2, coming, MU_SUN, part.turns.full > 0) / AU;
        if sun < on.sun_min {
            total += 1e6 * (on.sun_min - sun);
        }
        total += match body {
            Some(_) if at == 0 => cost(part, v, out, None) + on.slants[0].map_or(0.0, |s| s.more(out - v)),
            Some(body) => {
                let (a, b) = (arriving - v, out - v);
                home &= body == route[0];
                let bend = bend(a, a.norm(), b, b.norm(), on.sky.facts(body).pull, on.pull_accel(home || at >= there, body), true);
                part.periapsis = Some(bend.periapsis);
                cost(part, a, b, Some(&bend))
            }
            None => cost(part, arriving, out, None),
        };
        arriving = coming;
        (t, r, v) = (t2, r2, v2);
        body = if next.is_some() { None } else { at += 1; Some(route[at]) };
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
        let burn = plan.burns.first().map(|_| Burn {
            leg: 0,
            t: z[moving] * DAY + on.earliest,
            place: vec3(z[moving + 1], z[moving + 2], z[moving + 3]) * AU,
        });
        Plan::simple(dates, burn)
    };
    let f = |z: &[f64]| {
        let p = unpack(z);
        if p.dates[0] < on.earliest - 0.1 { NEVER } else { route_cost(on, route, &p, |_| {}) }
    };
    let mut z: Vec<f64> = (0..moving).map(|k| (plan.dates[held + k] - on.earliest) / DAY).collect();
    let mut step = vec![3.0; moving];
    if let Some(burn) = plan.burns.first() {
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
                let cost = on.end(origin, (a - v0).norm());
                if min_sun_distance(r0, a, place, b, MU_SUN) > 0.99 * on.sun_min * AU && cost < 1.05 * on.budget {
                    burns.push((Burn { leg: 0, t: days * DAY, place }, b, cost));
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
            let cost = first + (a - coming).norm() + on.end(destination, (b - v).norm());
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
            let start = Plan::simple(vec![on.earliest, on.earliest + (arrive - on.earliest) * longer], Some(burn));
            earliest_arrival(on, &[origin, destination], &start, !wait)
        })
        .min_by(|a, b| a.arrive().total_cmp(&b.arrive()))
}

/// start, start + step and so on, before start + end.
fn dates(start: f64, first: f64, end: f64, step: f64) -> Vec<f64> {
    let count = ((end - first) / step).ceil().max(0.0) as usize;
    (0..count).map(|i| start + first + i as f64 * step).collect()
}

/// Earliest arrival by waiting for a good date and coasting there, leaving within `window`.
/// steps: spacing of departures and of arrivals.
pub fn best_window(on: &Search, route: &[usize; 2], window: f64, horizon: f64, steps: (f64, f64)) -> Option<Plan> {
    let leave = dates(on.earliest, 0.0, window, steps.0);
    let arrive = dates(on.earliest, steps.1, horizon, steps.1);
    let found = search(on, (route[0], route[1]), &leave, &arrive, on.budget + 400.0)?;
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
        let start = Plan::simple(vec![found[i].1, arrive[i]], None);
        if let Some(plan) = earliest_arrival(on, route, &start, false) {
            return Some(plan);
        }
    }
    None
}
