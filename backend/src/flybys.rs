//! Finds routes past any number of planets, on a grid of dates.
//!
//! A leg between two bodies on two dates fixes the speed the ship arrives with, so the cheapest way to have
//! flown a leg is all a later one needs to know about the past.  Taking every body and date in order of date
//! therefore finds the cheapest chain of legs of any length, with no list of routes to try: that is `sweep`.
//! polish.rs then moves the dates off the grid.
//!
//! Legs may take several turns round the Sun.  One that returns to the planet it left may also have a burn at its
//! far end, where a small one changes the speed at the planet by several times as much.  Cassini's second pass of
//! Venus and Juno's of Earth were like that.
use crate::assist::{bend, flyby_cost, Burn, Plan, Search};
use crate::bodies::*;
use crate::lambert::{closest, lambert_turns, Turns};
use crate::polish::polish;
use crate::vector::Vec3;
use std::collections::{HashMap, HashSet};
use std::f64::consts::TAU;

/// Beyond this, AU, planets are too slow to come back to.
const INNER: f64 = 5.0;
/// Longest leg between inner planets, s
const INNER_LEG: f64 = 800.0 * DAY;
/// Longest time from the last departure to the last flyby of an inner planet, s
const INNER_TOUR: f64 = 6.0 * YEAR;
const MOST_TURNS: u8 = 2;
/// A slower ship is only keeping its planet company, m/s
const CRAWL: f64 = 2e3;
/// Speeds at a planet closer together than this count as one, m/s
const ALIKE: f64 = 300.0;
/// Cheapest arrivals kept at each planet and date
const KEPT: usize = 60;
/// Largest burn at the far end of a leg back to the same planet, m/s
const FAR_BURN: f64 = 1500.0;
/// Speed over the limit for each date to skip, m/s
const SKIP: f64 = 4e3;
/// The grid of dates can make a burn at a flyby look this much larger than it is, m/s.
const ROUGH: f64 = 1200.0;
/// Speed after the last flyby on the way to a destination that the ship only passes, at least, m/s
const FAST_PASS: f64 = 15e3;
/// Routes refined
const TRIES: usize = 25;

/// A body and the dates it is looked at
struct Place {
    body: usize,
    step: f64,
    dates: Vec<f64>,
    states: Vec<(Vec3, Vec3)>,
}

impl Place {
    fn new(on: &Search, body: usize, step: f64, end: f64) -> Place {
        let count = (end / step) as usize + 1;
        let dates: Vec<f64> = (0..count).map(|i| on.earliest + i as f64 * step).collect();
        let states = dates.iter().map(|&t| on.sky.state(body, t)).collect();
        Place { body, step, dates, states }
    }

    /// The first date from t on
    fn from(&self, t: f64) -> usize {
        ((t - self.dates[0]) / self.step).ceil().max(0.0) as usize
    }
}

/// A way to leave a body, and where that leads
#[derive(Clone, Copy)]
struct Leg {
    /// Index of the place it goes to, and of the date there
    to: usize,
    date: usize,
    turns: Turns,
    burn: Option<(f64, Vec3)>,
    /// Delta-v on the way
    extra: f64,
    /// Excess velocities at both ends, and their sizes
    out: Vec3,
    speed: f64,
    into: Vec3,
    into_speed: f64,
}

/// The cheapest way found to fly a leg.
#[derive(Clone, Copy)]
struct Label {
    leg: Leg,
    /// So far, m/s
    cost: f64,
    from: From,
    /// The ship has only been near the body it left.
    home: bool,
    /// What sets the route apart from others with the same last leg
    kind: Kind,
}

/// Where the leg starts, its turns, whether it has a burn, and the season the trip began in.
type Kind = (usize, Turns, bool, i64);

#[derive(Clone, Copy)]
enum From {
    Start(f64),
    Label(usize),
}

/// How closely to look
struct Grid {
    /// Dates in each planet's year
    dates: f64,
    /// Least and most time between them, s
    least: f64,
    most: f64,
}

impl Grid {
    /// For trips that reach `far` AU within `horizon`.  Those among the inner planets have fewer ways to go, but their
    /// dates matter more.
    fn new(far: f64, horizon: f64) -> Grid {
        let (dates, least) = if far < INNER && horizon < 2.5 * YEAR { (120.0, 1.5 * DAY) } else { (50.0, 4.0 * DAY) };
        Grid { dates, least, most: (horizon / 100.0).clamp(least, 30.0 * DAY) }
    }

    fn step(&self, sky: &Sky, body: usize) -> f64 {
        (sky.facts(body).axis.powf(1.5) * YEAR / self.dates).clamp(self.least, self.most)
    }
}

/// Trips that leave in the same 100 days count as one kind.
fn season(on: &Search, depart: f64) -> i64 {
    ((depart - on.earliest) / (100.0 * DAY)) as i64
}

/// Speed at the lowest safe point of a flyby
fn low_speed(pull: Pull, speed: f64) -> f64 {
    (speed * speed + 2.0 * pull.mu / pull.lowest).sqrt()
}

/// Coasting legs from a body to `there` that leave at up to `most` m/s and land by `latest`.  `prompt`: see `sweep`.
fn coasts(on: &Search, a: usize, t: f64, state: (Vec3, Vec3), to: usize, there: &Place, most: f64, latest: f64, prompt: bool, out: &mut Vec<Leg>) {
    let b = there.body;
    let (near, far) = (on.sky.facts(a).axis.min(on.sky.facts(b).axis), on.sky.facts(a).axis.max(on.sky.facts(b).axis));
    let inner = far < INNER;
    if a == b && (prompt || !inner) {
        return;
    }
    let longest = if inner { INNER_LEG } else { 0.8 * ((near + far) / 2.0).powf(1.5) * YEAR };
    let year = near.powf(1.5) * YEAR;
    // Speeds change smoothly along the dates, so far from a good one some can be skipped.
    let mut skip = [0; 2 * MOST_TURNS as usize + 2];
    for date in there.from(t + 20.0 * DAY)..there.dates.len() {
        let time = there.dates[date] - t;
        if time > longest || there.dates[date] > latest {
            break;
        }
        let (r2, v2) = there.states[date];
        let full = if inner && !prompt { ((time / year + 0.3) as u8).min(MOST_TURNS) } else { 0 };
        for (full, second) in (0..=full).flat_map(|f| [(f, false), (f, true)]) {
            let turns = Turns { full, second };
            let skip = &mut skip[2 * full as usize + second as usize];
            if full == 0 && second || *skip > date {
                continue;
            }
            let Some((x, y)) = lambert_turns(state.0, r2, time, MU_SUN, false, turns) else { continue };
            let (go, into) = (x - state.1, y - v2);
            let (speed, into_speed) = (go.norm(), into.norm());
            if speed > most + SKIP {
                *skip = date + 1 + (((speed - most) / SKIP) as usize).min(4);
            }
            if speed > most || (a == b && into_speed < CRAWL) || !(closest(state.0, x, r2, y, MU_SUN, full > 0) > on.sun_min * AU) {
                continue;
            }
            out.push(Leg { to, date, turns, burn: None, extra: 0.0, out: go, speed, into, into_speed });
        }
    }
}

/// Legs back to the same planet that leave at `speed` along its orbit, with a burn of up to `most` half an orbit later.
fn swings(on: &Search, t: f64, state: (Vec3, Vec3), to: usize, place: &Place, speed: f64, most: f64, latest: f64, out: &mut Vec<Leg>) {
    let (r, v) = state;
    for way in [1.0, -1.0] {
        let go = v * (way * speed / v.norm());
        let w = v + go;
        let axis = 1.0 / (2.0 / r.norm() - w.dot(w) / MU_SUN);
        if !(axis > 0.0 && axis < 3.0 * AU) {
            continue;
        }
        let orbit = TAU * (axis * axis * axis / MU_SUN).sqrt();
        let half = t + 0.5 * orbit;
        let Some((spot, coming)) = kepler(r, w, 0.5 * orbit) else { continue };
        if spot.norm() < on.sun_min * AU {
            continue;
        }
        for date in place.from(half + 0.25 * orbit)..place.dates.len() {
            let time = place.dates[date] - half;
            if time > 0.85 * orbit || place.dates[date] > latest {
                break;
            }
            let (r2, v2) = place.states[date];
            let Some((x, y)) = lambert_turns(spot, r2, time, MU_SUN, false, Turns::default()) else { continue };
            let extra = (x - coming).norm();
            if extra > most.min(FAR_BURN) || !(closest(spot, x, r2, y, MU_SUN, false) > on.sun_min * AU) {
                continue;
            }
            let into = y - v2;
            out.push(Leg { to, date, turns: Turns::default(), burn: Some((half, spot)), extra, out: go, speed, into, into_speed: into.norm() });
        }
    }
}

/// A route on the grid of dates
pub struct Way {
    pub route: Vec<usize>,
    pub plan: Plan,
    pub cost: f64,
}

/// Chains of legs past at least one planet that cost up to `slack` over the budget.  None if asked to stop.
/// A `prompt` ship can't pass time waiting for a planet: no leg goes once around the Sun, or back to where it began.
pub fn sweep(on: &Search, origin: usize, destination: usize, window: f64, horizon: f64, slack: f64, prompt: bool) -> Option<Vec<Way>> {
    let limit = on.budget + slack;
    let far = on.sky.facts(origin).axis.max(on.sky.facts(destination).axis);
    let grid = Grid::new(far, horizon);
    let mut places: Vec<Place> = Vec::new();
    for body in on.sky.flyers() {
        let axis = on.sky.facts(body).axis;
        // a ship that may arrive at any speed has nothing to gain from a first pass of its destination
        if (axis < INNER || axis < far) && on.passes != Some(body) {
            let end = if axis < INNER && !(prompt && on.sky.facts(origin).axis > INNER) { horizon.min(window + INNER_TOUR) } else { horizon };
            places.push(Place::new(on, body, grid.step(on.sky, body), end));
        }
    }
    let end = Place::new(on, destination, grid.step(on.sky, destination), horizon);
    let goal = places.len();

    // The last legs come first: the least speed any of them arrives with from some date on bounds what may be spent.
    let mut visits: Vec<(f64, usize, usize)> = Vec::new();
    for (p, place) in places.iter().enumerate() {
        visits.extend(place.dates.iter().enumerate().map(|(i, &t)| (t, p, i)));
    }
    visits.sort_by(|a, b| a.0.total_cmp(&b.0));
    let mut latest = on.earliest + horizon;
    // flybys can make a ship much faster than its engine, which is of use if it needn't stop
    let fastest_last = if on.passes == Some(destination) { limit.max(FAST_PASS) } else { limit };
    let mut last: Vec<Vec<Leg>> = Vec::with_capacity(visits.len());
    for &(t, p, i) in &visits {
        let mut legs = Vec::new();
        if places[p].body != destination {
            if on.stop.asked() {
                return None;
            }
            coasts(on, places[p].body, t, places[p].states[i], goal, &end, fastest_last, latest, prompt, &mut legs);
            legs.retain(|leg| on.end(destination, leg.into_speed) < limit);
        }
        last.push(legs);
    }
    let mut rest = vec![f64::INFINITY; visits.len() + 1];
    for n in (0..visits.len()).rev() {
        rest[n] = last[n].iter().map(|leg| on.end(destination, leg.into_speed)).fold(rest[n + 1], f64::min);
    }

    let mut labels: Vec<Label> = Vec::new();
    let mut waiting: Vec<Vec<Vec<usize>>> = places.iter().map(|p| vec![Vec::new(); p.dates.len()]).collect();
    let mut legs: Vec<Leg> = Vec::new();
    let start = Place::new(on, origin, grid.step(on.sky, origin), window);
    let most = limit - rest[0];
    let fastest = on.end_speed(origin, most);
    for (&t, &state) in start.dates.iter().zip(&start.states) {
        if on.stop.asked() {
            return None;
        }
        legs.clear();
        for (p, place) in places.iter().enumerate() {
            coasts(on, origin, t, state, p, place, fastest, latest, prompt, &mut legs);
            if place.body == origin && on.sky.facts(origin).axis < INNER && !prompt {
                let mut speed = CRAWL;
                while speed < fastest {
                    swings(on, t, state, p, place, speed, most - on.end(origin, speed), latest, &mut legs);
                    speed += 400.0;
                }
            }
        }
        for &leg in &legs {
            waiting[leg.to][leg.date].push(labels.len());
            labels.push(Label { leg, cost: on.end(origin, leg.speed) + leg.extra, from: From::Start(t), home: places[leg.to].body == origin, kind: (goal, leg.turns, leg.burn.is_some(), season(on, t)) });
        }
    }

    let mut ends: Vec<Label> = Vec::new();
    let mut seen = HashSet::new();
    let mut bests: Vec<(Kind, Label)> = Vec::new();
    for (n, &(t, p, i)) in visits.iter().enumerate() {
        if on.stop.asked() {
            return None;
        }
        let most = limit - rest[n];
        let mut here = std::mem::take(&mut waiting[p][i]);
        here.retain(|&x| labels[x].cost < most);
        if t > latest || here.is_empty() {
            continue;
        }
        let place = &places[p];
        let (body, state, pull) = (place.body, place.states[i], on.sky.facts(place.body).pull);
        // of ships that arrive alike, only the cheapest matters
        here.sort_by(|&x, &y| labels[x].cost.total_cmp(&labels[y].cost));
        seen.clear();
        here.retain(|&x| {
            let Label { leg: Leg { into, .. }, home, .. } = labels[x];
            let cell = |x: f64| (x / ALIKE).floor() as i32;
            seen.insert((cell(into.x), cell(into.y), cell(into.z), home))
        });
        here.truncate(KEPT);
        let arrived: Vec<(f64, f64, Label, usize)> =
            here.iter().map(|&x| (labels[x].cost, low_speed(pull, labels[x].leg.into_speed), labels[x], x)).collect();

        legs.clear();
        let fastest = arrived.iter().map(|a| low_speed(pull, 0.0).max(a.1 + most - a.0)).fold(0.0, f64::max);
        let fastest = (fastest * fastest - low_speed(pull, 0.0).powi(2)).max(0.0).sqrt();
        for (q, place) in places.iter().enumerate() {
            coasts(on, body, t, state, q, place, fastest, latest, prompt, &mut legs);
        }
        let mut speeds: Vec<f64> = Vec::new();
        if on.sky.facts(body).axis < INNER && !prompt {
            for (cost, _, label, _) in &arrived {
                let speed = label.leg.into_speed;
                if speeds.iter().all(|s| (s - speed).abs() > 400.0) {
                    speeds.push(speed);
                    swings(on, t, state, p, place, speed, most - cost, latest, &mut legs);
                }
            }
        }
        for leg in legs.iter().chain(&last[n]) {
            let after = if leg.to == goal { on.end(destination, leg.into_speed) } else { leg.extra };
            let bound = if leg.to == goal { limit } else { most };
            let low = low_speed(pull, leg.speed);
            // the best on any route to here, or on each if this is the last leg
            bests.clear();
            let mut enough = bound - after;
            for (cost, low_in, label, x) in &arrived {
                if *cost >= enough {
                    break;
                }
                if cost + (low_in - low).abs() >= enough {
                    continue;
                }
                let (into, size) = (label.leg.into, label.leg.into_speed);
                let burn = flyby_cost(into, size, leg.out, leg.speed, &bend(into, size, leg.out, leg.speed, pull, on.pull_accel(label.home, body), false));
                let total = cost + burn;
                if total >= enough || burn > on.trim + ROUGH {
                    continue;
                }
                let next = Label {
                    leg: *leg,
                    cost: total + after,
                    from: From::Label(*x),
                    home: label.home && leg.to < goal && places[leg.to].body == origin,
                    kind: (p, leg.turns, leg.burn.is_some(), label.kind.3),
                };
                if leg.to < goal {
                    enough = total;
                    bests.clear();
                    bests.push((label.kind, next));
                } else if let Some(best) = bests.iter_mut().find(|b| b.0 == label.kind) {
                    if next.cost < best.1.cost {
                        best.1 = next;
                    }
                } else {
                    bests.push((label.kind, next));
                }
            }
            if leg.to < goal {
                if let Some(&(_, label)) = bests.first() {
                    waiting[leg.to][leg.date].push(labels.len());
                    labels.push(label);
                }
                continue;
            }
            for &(_, label) in &bests {
                if label.cost <= on.budget {
                    // a longer trip with delta-v to spare may turn out shorter
                    latest = latest.min(on.earliest + 1.1 * (end.dates[leg.date] - on.earliest));
                }
                ends.push(label);
            }
        }
    }

    Some(ends.into_iter().filter(|e| end.dates[e.leg.date] <= latest).map(|last| {
        // back along the chain
        let mut chain = vec![last];
        let depart = loop {
            match chain[chain.len() - 1].from {
                From::Label(x) => chain.push(labels[x]),
                From::Start(t) => break t,
            }
        };
        chain.reverse();
        let mut route = vec![origin];
        let mut plan = Plan::simple(vec![depart], None);
        for (leg, Label { leg: Leg { to, date, turns, burn, .. }, .. }) in chain.into_iter().enumerate() {
            let place = places.get(to).unwrap_or(&end);
            route.push(place.body);
            plan.dates.push(place.dates[date]);
            plan.turns.push(turns);
            plan.burns.extend(burn.map(|(t, place)| Burn { leg, t, place }));
        }
        Way { route, plan, cost: last.cost }
    }).collect())
}

/// The earliest arrival past one or more planets, leaving within `window`.
pub fn best_flybys(on: &Search, origin: usize, destination: usize, window: f64, horizon: f64) -> Option<(Vec<usize>, Plan)> {
    let mut best: Option<(Vec<usize>, Plan)> = None;
    // The work grows faster than the time allowed, and the earliest arrival is wanted, so look at short trips first.
    for share in [0.25, 0.5, 1.0] {
        let most = share * horizon;
        if let Some(found) = within(on, origin, destination, window.min(0.8 * most), most, on.earliest + 1.1 * horizon) {
            if best.as_ref().is_none_or(|b| found.1.arrive() < b.1.arrive()) {
                best = Some(found);
            }
        }
        if best.as_ref().is_some_and(|b| b.1.arrive() - on.earliest <= most) {
            break;
        }
    }
    best
}

/// `best_flybys` for trips that are at most `horizon` long on the grid of dates, and arrive by `latest` in the end.
fn within(on: &Search, origin: usize, destination: usize, window: f64, horizon: f64, mut latest: f64) -> Option<(Vec<usize>, Plan)> {
    let slack = 1000.0 + 0.03 * on.budget;
    let ways = sweep(on, origin, destination, window, horizon, slack, false)?;
    // The grid makes a trip look dearer than it is, so those over budget may still turn out well, with more time.
    // Those under budget have time to gain.
    let score = |w: &Way| (w.plan.arrive() - on.earliest) * (1.0 + 0.1 * (w.cost - on.budget) / slack);
    // one start for each route and season to leave in
    let mut kinds: HashMap<(Vec<usize>, Vec<u8>, i64), usize> = HashMap::new();
    for (i, way) in ways.iter().enumerate() {
        let legs = way.plan.turns.iter().map(|t| 2 * t.full + t.second as u8).collect();
        let first = kinds.entry((way.route.clone(), legs, season(on, way.plan.dates[0]))).or_insert(i);
        if score(way) < score(&ways[*first]) {
            *first = i;
        }
    }
    let mut starts: Vec<usize> = kinds.into_values().collect();
    starts.sort_by(|&a, &b| score(&ways[a]).total_cmp(&score(&ways[b])).then(a.cmp(&b)));
    let mut best = None;
    for way in starts.into_iter().take(TRIES).map(|i| &ways[i]) {
        if let Some(plan) = polish(on, &way.route, &way.plan, latest) {
            if plan.arrive() < latest {
                latest = plan.arrive();
                best = Some((way.route.clone(), plan));
            }
        }
    }
    best
}

/// Where an ellipse leads after `time`.
pub fn kepler(r: Vec3, v: Vec3, time: f64) -> Option<(Vec3, Vec3)> {
    let n1 = r.norm();
    let a = 1.0 / (2.0 / n1 - v.dot(v) / MU_SUN);
    if !(a > 0.0) { return None }
    let (rate, root) = ((MU_SUN / (a * a * a)).sqrt(), (MU_SUN * a).sqrt());
    let (c0, s0) = (1.0 - n1 / a, r.dot(v) / root); // e cos E, e sin E
    let mean = rate * time;
    let mut x = mean;
    for _ in 0..50 {
        let f = x - c0 * x.sin() + s0 * (1.0 - x.cos()) - mean;
        let dx = f / (1.0 - c0 * x.cos() + s0 * x.sin());
        x -= dx;
        if dx.abs() < 1e-13 { break }
    }
    let (sin, cos) = x.sin_cos();
    let f = 1.0 - a / n1 * (1.0 - cos);
    let g = time - (x - sin) / rate;
    let place = r * f + v * g;
    let n2 = place.norm();
    let speed = r * (-root * sin / (n1 * n2)) + v * (1.0 - a / n2 * (1.0 - cos));
    if place.is_finite() && speed.is_finite() { Some((place, speed)) } else { None }
}
