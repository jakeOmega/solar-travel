//! Refines a route found on a grid of dates into the earliest arrival nearby that fits the budget.
//!
//! With the arrival date held, the least delta-v is a smooth problem in the other dates and the burns, except where
//! a burn vanishes: the cost is a sum of lengths, each with a sharp corner at zero, and the best trips sit in
//! those corners.  So the corners are rounded off, by less and less, and each step is solved by BFGS.
use crate::assist::{price, route_cost, Bend, Burn, Plan, Search, NEVER};
use crate::bodies::{AU, DAY, MU_SUN, SUN};
use crate::flybys::kepler;
use crate::lambert::lambert;
use crate::vector::{vec3, Vec3};

/// How far the corners are rounded off, m/s
const ROUNDING: [f64; 3] = [100.0, 15.0, 2.0];
/// Units of the search: days for dates, AU for places
const DAYS: f64 = 10.0;
const PLACE: f64 = 0.05;

/// A trip's numbers without its arrival date, for the search.
fn pack(on: &Search, plan: &Plan) -> Vec<f64> {
    let day = |t: f64| (t - on.earliest) / DAY / DAYS;
    let mut z: Vec<f64> = plan.dates[..plan.dates.len() - 1].iter().map(|&t| day(t)).collect();
    for burn in &plan.burns {
        let p = burn.place / (PLACE * AU);
        z.extend_from_slice(&[day(burn.t), p.x, p.y, p.z]);
    }
    z
}

fn unpack(on: &Search, z: &[f64], arrive: f64, like: &mut Plan) {
    let date = |x: f64| on.earliest + x * DAYS * DAY;
    let last = like.dates.len() - 1;
    for (date_, &x) in like.dates.iter_mut().zip(&z[..last]) {
        *date_ = date(x);
    }
    like.dates[0] = on.pins[0].unwrap_or(like.dates[0].max(on.earliest));
    like.dates[last] = arrive;
    for (burn, x) in like.burns.iter_mut().zip(z[last..].chunks_exact(4)) {
        burn.t = date(x[0]);
        burn.place = vec3(x[1], x[2], x[3]) * (PLACE * AU);
    }
}

/// The cost of a trip with its corners rounded off by `soft` m/s.
fn smooth_cost(on: &Search, route: &[usize], plan: &Plan, soft: f64) -> f64 {
    let round = |x2: f64| (x2 + soft * soft).sqrt() - soft;
    price(on, route, plan, |part, a: Vec3, b: Vec3, bend: Option<&Bend>| match bend {
        None => {
            let change = round((b - a).dot(b - a));
            part.body.map_or(change, |body| on.end(body, change))
        }
        Some(bend) => {
            on.trimmed(soft_bend(bend, a.norm(), b.norm(), soft))
        }
    })
}

/// The burn at a flyby between two speeds, with its corners rounded off by `soft` m/s.
pub fn soft_bend(bend: &Bend, na: f64, nb: f64, soft: f64) -> f64 {
    let round = |x2: f64| (x2 + soft * soft).sqrt() - soft;
    let slow = na.min(nb);
    let edge = soft / slow.max(1.0);
    let short = 0.5 * (bend.short + (bend.short * bend.short + edge * edge).sqrt());
    let apart = round(bend.gain * bend.gain) + 2.0 * slow * (0.5 * short).sin();
    if bend.short > 0.0 { apart.min(round(na * na + nb * nb - 2.0 * na * nb * bend.short.cos())) } else { apart }
}

/// BFGS with slopes by differences, until three steps in a row gain less than `enough`.  Returns the least f found.
pub fn descend(f: &mut impl FnMut(&[f64]) -> f64, x: &mut Vec<f64>, steps: usize, enough: f64) -> f64 {
    let n = x.len();
    let mut here = f(x);
    if n == 0 || here >= NEVER {
        return here;
    }
    let slope = |f: &mut dyn FnMut(&[f64]) -> f64, x: &[f64], here: f64| -> Vec<f64> {
        let mut y = x.to_vec();
        (0..n).map(|k| {
            let h = 1e-5;
            y[k] = x[k] + h;
            let up = f(&y);
            y[k] = x[k] - h;
            let down = f(&y);
            y[k] = x[k];
            match (up < NEVER, down < NEVER) {
                (true, true) => (up - down) / (2.0 * h),
                (true, false) => (up - here) / h,
                (false, true) => (here - down) / h,
                _ => 0.0,
            }
        }).collect()
    };
    let dot = |a: &[f64], b: &[f64]| -> f64 { a.iter().zip(b).map(|(a, b)| a * b).sum() };
    let mut g = slope(f, x, here);
    let mut inverse = vec![vec![0.0; n]; n];
    let mut fresh = true;
    let mut calm = 0;
    for _ in 0..steps {
        if fresh {
            // the first step moves everything together by at most a tenth of a unit
            let size = 0.1 / dot(&g, &g).sqrt().max(1e-9);
            for (i, row) in inverse.iter_mut().enumerate() {
                row.fill(0.0);
                row[i] = size;
            }
        }
        let mut way: Vec<f64> = inverse.iter().map(|row| -dot(row, &g)).collect();
        let down = dot(&way, &g);
        if !(down < 0.0) {
            if fresh {
                break;
            }
            fresh = true;
            continue;
        }
        let longest = way.iter().fold(0.0, |m: f64, w| m.max(w.abs()));
        if longest > 2.0 {
            way.iter_mut().for_each(|w| *w *= 2.0 / longest);
        }
        let down = dot(&way, &g);
        let mut share = 1.0;
        let mut next = None;
        for _ in 0..25 {
            let y: Vec<f64> = x.iter().zip(&way).map(|(x, w)| x + share * w).collect();
            let there = f(&y);
            if there <= here + 1e-4 * share * down {
                next = Some((y, there));
                break;
            }
            share *= 0.4;
        }
        let Some((y, there)) = next else {
            if fresh {
                break;
            }
            fresh = true;
            continue;
        };
        let gained = here - there;
        let after = slope(f, &y, there);
        let s: Vec<f64> = y.iter().zip(x.iter()).map(|(a, b)| a - b).collect();
        let d: Vec<f64> = after.iter().zip(&g).map(|(a, b)| a - b).collect();
        let sd = dot(&s, &d);
        if sd > 1e-12 {
            if fresh {
                let size = sd / dot(&d, &d);
                for (i, row) in inverse.iter_mut().enumerate() {
                    row[i] = size;
                }
            }
            let hd: Vec<f64> = inverse.iter().map(|row| dot(row, &d)).collect();
            let grow = (1.0 + dot(&d, &hd) / sd) / sd;
            for i in 0..n {
                for j in 0..n {
                    inverse[i][j] += grow * s[i] * s[j] - (hd[i] * s[j] + s[i] * hd[j]) / sd;
                }
            }
        }
        fresh = false;
        (*x, here, g) = (y, there, after);
        calm = if gained < enough { calm + 1 } else { 0 };
        if calm == 3 {
            break;
        }
    }
    here
}

/// The earliest arrival found near `start`, before `latest`; or, if nothing there fits the budget, the last trip tried.
fn slide(on: &Search, route: &[usize], start: &Plan, latest: f64) -> Result<Plan, Plan> {
    let mut plan = start.clone();
    let last = plan.dates.len() - 1;
    let mut z = pack(on, &plan);
    let mut arrive = start.arrive();
    let mut best: Option<Plan> = None;
    let mut trial = plan.clone();
    let mut under = false;
    let mut lost = false;
    let mut step: f64 = 0.0;
    for turn in 0..25 {
        // later turns start close to the answer
        for &soft in &ROUNDING[usize::from(turn > 0)..] {
            if on.stop.asked() {
                return Err(plan);
            }
            let mut f = |z: &[f64]| {
                unpack(on, z, arrive, &mut trial);
                smooth_cost(on, route, &trial, soft)
            };
            lost = descend(&mut f, &mut z, 100, 0.005 * soft) >= NEVER;
            if lost {
                break;
            }
        }
        if lost {
            // too large a step
            step *= 0.5;
            if step.abs() < 0.02 * DAY {
                break;
            }
            arrive -= step;
            continue;
        }
        unpack(on, &z, arrive, &mut plan);
        let cost = route_cost(on, route, &plan, |_| {});
        if cost <= on.budget && best.as_ref().is_none_or(|b| arrive < b.arrive()) {
            best = Some(plan.clone());
        }
        // how fast the cost falls if the trip may take longer
        let h = 0.01 * DAY;
        let mut at = |arrive: f64| {
            plan.dates[last] = arrive;
            smooth_cost(on, route, &plan, ROUNDING[ROUNDING.len() - 1])
        };
        let fall = (at(arrive - h) - at(arrive + h)) / (2.0 * h);
        plan.dates[last] = arrive;
        let over = cost - (on.budget - 0.3);
        let most = if under { 0.03 } else { 0.06 } * (arrive - on.earliest);
        // where the cost no longer falls with time, a trip under budget can still come sooner
        step = if fall > 1e-9 { (over / fall).clamp(-most, most) } else if over < 0.0 { -most } else { break };
        under |= over < 0.0;
        if cost > on.budget {
            step = step.max(0.01 * DAY); // so that it ends within the budget
        } else if step.abs() < 0.02 * DAY || over.abs() < 0.3 {
            break;
        }
        if step > 0.0 && arrive + step > latest {
            break;
        }
        arrive += step;
    }
    best.ok_or(plan)
}

/// The earliest arrival found near `start`, before `latest`, with burns added to legs where they help.
pub fn polish(on: &Search, route: &[usize], start: &Plan, latest: f64) -> Option<Plan> {
    let mut best = slide(on, route, start, latest);
    // too far off for one more burn to make up
    let hopeless = match &best {
        Ok(plan) => plan.arrive() > latest + 0.05 * (latest - on.earliest),
        Err(plan) => route_cost(on, route, plan, |_| {}) > on.budget + 500.0,
    };
    if hopeless {
        return None;
    }
    for leg in 0..route.len() - 1 {
        let (Ok(now) | Err(now)) = &best;
        if now.burns.iter().any(|b| b.leg == leg) || now.turns.get(leg).is_some_and(|t| t.full > 0) {
            continue;
        }
        let Some(more) = add_burn(on, route, now, leg) else { continue };
        let better = slide(on, route, &more, latest);
        let helps = match (&best, &better) {
            (Ok(old), Ok(new)) => old.arrive() - new.arrive() > 2e-3 * (old.arrive() - on.earliest),
            (Err(old), Err(new)) => route_cost(on, route, new, |_| {}) < route_cost(on, route, old, |_| {}) - 10.0,
            (old, new) => old.is_err() && new.is_ok(),
        };
        if helps {
            best = better;
        }
    }
    best.ok()
}

/// The cheapest trip found near `start` that arrives by `latest`, and its delta-v.  Every date may move.
/// With `more`, burns are added to legs where they help.
pub fn cheapen(on: &Search, route: &[usize], start: &Plan, latest: f64, more: bool) -> (f64, Plan) {
    let mut best = settle(on, route, start, latest, false);
    if !more {
        return best;
    }
    for leg in 0..route.len() - 1 {
        let now = &best.1;
        if now.burns.iter().any(|b| b.leg == leg) || now.turns.get(leg).is_some_and(|t| t.full > 0) {
            continue;
        }
        let Some(more) = add_burn(on, route, now, leg) else { continue };
        let better = settle(on, route, &more, latest, false);
        if better.0 < best.0 - 10.0 {
            best = better;
        }
    }
    best
}

/// `cheapen` with the burns it has.  `held` keeps the departure where it is.
pub fn settle(on: &Search, route: &[usize], start: &Plan, latest: f64, held: bool) -> (f64, Plan) {
    // Dates and places move in steps that suit the distance from the Sun: 10 days and 0.05 AU at Earth.
    let pace = |r: f64| (r / AU).powf(1.5) * DAYS * DAY;
    let last = start.dates.len() - 1;
    let paces: Vec<f64> = route.iter().zip(&start.dates).map(|(&body, &t)| {
        // the Sun's spots hold still, so what counts there is the other end
        pace(on.sky.place(if body > SUN { route[if body == route[0] { last } else { 0 }] } else { body }, t).norm())
    }).collect();
    let sizes: Vec<f64> = start.burns.iter().map(|b| b.place.norm()).collect();
    let mut z = vec![0.0; start.dates.len() + 4 * start.burns.len()];
    let unpack = |z: &[f64], plan: &mut Plan| {
        for (i, date) in plan.dates.iter_mut().enumerate() {
            *date = start.dates[i] + z[i] * paces[i];
        }
        plan.dates[0] = on.pins[0].unwrap_or(if held { start.dates[0] } else { plan.dates[0].max(on.earliest) });
        plan.dates[last] = on.pins[1].unwrap_or(plan.dates[last].min(latest));
        for (i, burn) in plan.burns.iter_mut().enumerate() {
            let x = &z[last + 1 + 4 * i..];
            burn.t = start.burns[i].t + x[0] * pace(sizes[i]);
            burn.place = start.burns[i].place + vec3(x[1], x[2], x[3]) * (PLACE * sizes[i]);
        }
    };
    let mut trial = start.clone();
    let mut best = (route_cost(on, route, start, |_| {}), start.clone());
    for soft in ROUNDING {
        if on.stop.asked() {
            break;
        }
        let mut f = |z: &[f64]| {
            unpack(z, &mut trial);
            smooth_cost(on, route, &trial, soft)
        };
        descend(&mut f, &mut z, 200, 0.005 * soft);
        unpack(&z, &mut trial);
        let cost = route_cost(on, route, &trial, |_| {});
        if cost < best.0 {
            best = (cost, trial.clone());
        }
    }
    best
}

/// The same trip with a burn of nothing halfway along one leg.
fn add_burn(on: &Search, route: &[usize], plan: &Plan, leg: usize) -> Option<Plan> {
    let (t1, t2) = (plan.dates[leg], plan.dates[leg + 1]);
    let (r1, r2) = (on.sky.place(route[leg], t1), on.sky.place(route[leg + 1], t2));
    let (v, _) = lambert(r1, r2, t2 - t1, MU_SUN, false)?;
    let half = 0.5 * (t2 - t1);
    let (place, _) = kepler(r1, v, half)?;
    let mut more = plan.clone();
    let at = more.burns.iter().position(|b| b.leg > leg).unwrap_or(more.burns.len());
    more.burns.insert(at, Burn { leg, t: t1 + half, place });
    Some(more)
}
