//! Turns the solver's answers into the replies described in app/API.md.
//!
//! Lengths there are AU and km/s, times are days after the requested date, axes are the J2000 ecliptic.
use crate::assist::{route_cost, Part, Plan, Search};
use crate::bodies::*;
use crate::json::{Value, Writer};
use crate::lambert::lambert_turns;
use crate::least;
use crate::moor::{Burns, End, Moorings};
use crate::plan::{plan, Found};
use crate::spiral::{self, Spiral};
use crate::stop::Stop;
use crate::sun;
use crate::thrust::{burn_up, coast_grid, Direct, Flight, Full, Phase, Seed, Setting, Task, LONGEST_FAR};
use crate::vector::{linspace, vec3, Vec3};

const FIRST_DATE: &str = "1950-01-01";
const LAST_DATE: &str = "2130-12-31";
/// km/s
const BUDGETS: (f64, f64) = (1.0, 1e6);
/// g
const ACCELERATIONS: (f64, f64) = (0.01, 1e5);
/// A ship described by its engine: specific impulse in s, thrust in N, mass without propellant in t, and
/// propellant mass over that.  The highest specific impulse is that of light.
const ENGINE: [(&str, (f64, f64)); 4] = [
    ("isp_s", (100.0, 30570322.0)),
    ("thrust_n", (0.001, 1e12)),
    ("dry_t", (0.001, 1e9)),
    ("propellant_ratio", (0.01, 1000.0)),
];
/// Its acceleration with full tanks, g
const START: (f64, f64) = (5e-6, 1e5);
const MOST_DAYS: f64 = 120000.0;
/// Deadlines for the least delta-v, days
const DEADLINES: (f64, f64) = (30.0, 109575.0);
/// Keep-out distance from the Sun, AU
const SUN_MIN: f64 = 0.1;

const NOT_NUMBERS: &str = "the solver failed: a trip came out with values that aren't numbers";

// ---- request checks ----

/// Seconds from J2000 at the start of a date written YYYY-MM-DD.
pub fn parse_date(text: Option<&str>) -> Result<f64, String> {
    let wrong = || "date must be YYYY-MM-DD".to_string();
    let text = text.ok_or_else(wrong)?;
    let shaped = text.len() == 10
        && text.bytes().enumerate().all(|(i, b)| if i == 4 || i == 7 { b == b'-' } else { b.is_ascii_digit() });
    if !shaped {
        return Err(wrong());
    }
    let part = |from: usize, to: usize| text[from..to].parse::<i64>().unwrap_or(0);
    let (year, month, day) = (part(0, 4), part(5, 7), part(8, 10));
    let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
    let last = match month {
        2 => if leap { 29 } else { 28 },
        4 | 6 | 9 | 11 => 30,
        1..=12 => 31,
        _ => 0,
    };
    if year < 1 || day < 1 || day > last {
        return Err(wrong());
    }
    // dates in this form sort as text
    if text < FIRST_DATE || text > LAST_DATE {
        return Err(format!("date must be between {FIRST_DATE} and {LAST_DATE}"));
    }
    Ok(seconds(year, month, day))
}

fn number(from: &Value, key: &str, (low, high): (f64, f64)) -> Result<f64, String> {
    match from.get(key) {
        Some(&Value::Number(n)) if n >= low && n <= high => Ok(n),
        _ => Err(format!("{key} must be a number from {low} to {high}")),
    }
}

/// A number with three digits that count.
fn brief(value: f64) -> String {
    let digits = 2.0 - value.abs().max(1e-12).log10().floor();
    format!("{value:.*}", digits.clamp(0.0, 14.0) as usize)
}

/// Delta-v budget, acceleration at departure and exhaust speed of a ship described by its engine.
fn read_ship(ship: &Value) -> Result<(f64, f64, f64), String> {
    let Value::Object(_) = ship else { return Err("ship must be an object".into()) };
    let mut values = [0.0; ENGINE.len()];
    for (value, (key, limits)) in values.iter_mut().zip(ENGINE) {
        *value = number(ship, key, limits)?;
    }
    let [isp, thrust, dry, ratio] = values;
    let exhaust = isp * G0;
    let budget = exhaust * ratio.ln_1p();
    let accel = thrust / (dry * 1e3 * (1.0 + ratio));
    let (km_s, start) = (budget / 1e3, accel / G0);
    if !(km_s >= BUDGETS.0 && km_s <= BUDGETS.1) {
        return Err(format!("this ship has {} km/s of delta-v; it must have {} to {}", brief(km_s), BUDGETS.0, BUDGETS.1));
    }
    if !(start >= START.0 && start <= START.1) {
        return Err(format!("this ship starts at {} g; it must start at {} to {} g", brief(start), START.0, START.1));
    }
    Ok((budget, accel, exhaust))
}

/// A checked trip request.
#[derive(Clone, Copy)]
pub struct Query {
    task: Task,
    may_wait: bool,
    least: Option<Least>,
    /// From and to orbits: see `Search`
    orbits: Option<[(usize, f64); 2]>,
}

/// A request for the least delta-v instead of the earliest arrival
#[derive(Clone, Copy)]
struct Least {
    /// Longest time from the date to arrival, s
    within: f64,
    flybys: bool,
    /// Longest route with flybys for a ship that leaves at once, in simple trips: see least.rs
    patience: f64,
    /// The largest burn at a flyby on those, m/s
    trim: f64,
}

impl Query {
    pub fn read(q: &Value) -> Result<Query, String> {
        let Value::Object(_) = q else { return Err("the request must be a JSON object".into()) };
        let text = |key: &str| match q.get(key) {
            Some(Value::Text(t)) => Some(t.as_str()),
            _ => None,
        };
        let body = |key: &str| {
            text(key).and_then(|name| if name == "sun" { Some(SUN) } else { find(name) }).ok_or_else(|| {
                let names: Vec<&str> = BODIES.iter().map(|b| b.name).chain(["sun"]).chain(DISTANT.iter().map(|d| d.facts.name)).collect();
                format!("{key} must be one of: {}", names.join(", "))
            })
        };
        let (origin, destination) = (body("origin")?, body("destination")?);
        if origin == destination {
            return Err("origin and destination must differ".into());
        }
        let mut t0 = parse_date(text("date"))?;
        if let Some(value) = q.get("start_day") {
            let last = parse_date(Some(LAST_DATE))? + DAY;
            match value {
                &Value::Number(day) if day >= 0.0 && t0 + day * DAY <= last => t0 += day * DAY,
                _ => return Err(format!("start_day must be a number of days from 0 to the end of {LAST_DATE}")),
            }
        }
        let choice = |key: &str, usual: bool| match q.get(key) {
            None => Ok(usual),
            Some(&Value::Bool(b)) => Ok(b),
            _ => Err(format!("{key} must be true or false")),
        };
        let may_wait = choice("may_wait", true)?;
        let orbit = |body: usize, key: &str| match (orbits(body), q.get(key)) {
            (Some(o), None) => Ok((body, o.usual)),
            (Some(o), Some(_)) => {
                let up = |r: f64| (r - facts(body).radius) / 1e3;
                Ok((body, facts(body).radius + number(q, key, (up(o.lowest).floor(), up(o.highest).ceil()))? * 1e3))
            }
            // the Sun's orbit and places beyond the planets
            (None, _) => Ok::<_, String>((body, 0.0)),
        };
        let ends = [orbit(origin, "origin_orbit_km")?, orbit(destination, "destination_orbit_km")?];
        let orbits = choice("low_orbits", false)?.then_some(ends);
        let least = match q.get("within_days") {
            None => None,
            Some(_) => {
                let within = number(q, "within_days", (DEADLINES.0, LONGEST_FAR / DAY))?.min(if is_star(origin) || is_star(destination) { f64::INFINITY } else { DEADLINES.1 });
                let patience = if q.get("flyby_patience").is_some() { number(q, "flyby_patience", (1.0, 4.0))? } else { 2.0 };
                let trim = if q.get("flyby_burn_km_s").is_some() { number(q, "flyby_burn_km_s", (0.1, 1000.0))? * 1e3 } else { 1000.0 };
                Some(Least { within: within * DAY, flybys: choice("flybys", true)?, patience, trim })
            }
        };
        let (budget, accel, exhaust) = match q.get("ship") {
            _ if least.is_some() => (0.0, number(q, "accel_g", ACCELERATIONS)? * G0, f64::INFINITY),
            Some(ship) => read_ship(ship)?,
            None => (number(q, "dv_km_s", BUDGETS)? * 1e3, number(q, "accel_g", ACCELERATIONS)? * G0, f64::INFINITY),
        };
        Ok(Query { task: Task { origin, destination, t0, accel, exhaust, budget, sun_min: SUN_MIN, stops: choice("stop", true)? }, may_wait, least, orbits })
    }

    /// Text that is the same for equal requests only.
    pub fn key(&self) -> String {
        let Task { origin, destination, t0, accel, exhaust, budget, stops, .. } = self.task;
        let least = self.least.map_or(String::new(), |l| format!(" {} {} {} {}", l.within, l.flybys, l.patience, l.trim));
        format!("{origin} {destination} {t0} {accel} {exhaust} {budget} {stops} {} {:?}{least}", self.may_wait, self.orbits)
    }
}

// ---- bodies ----

/// ICRF to J2000 ecliptic axes.
fn ecliptic(r: Vec3) -> Vec3 {
    let (sin, cos) = (84381.448_f64 / 3600.0).to_radians().sin_cos();
    vec3(r.x, cos * r.y + sin * r.z, cos * r.z - sin * r.y)
}

fn rounded(value: f64, digits: i32) -> f64 {
    let scale = 10f64.powi(digits);
    (value * scale).round_ties_even() / scale
}

fn write_vector(w: &mut Writer, r: Vec3, digits: i32) {
    w.list([r.x, r.y, r.z], |w, x| {
        w.number(rounded(x, digits));
    });
}

/// Osculating orbit: semi-major axis, eccentricity, and unit vectors to and past perihelion.
fn ellipse(sky: &Sky, body: usize, t: f64) -> (f64, f64, Vec3, Vec3) {
    let (r, v) = sky.state(body, t);
    let h = r.cross(v);
    let e = v.cross(h) / MU_SUN - r / r.norm();
    let a = 1.0 / (2.0 / r.norm() - v.dot(v) / MU_SUN);
    let p = e / e.norm();
    (a, e.norm(), p, (h / h.norm()).cross(p))
}

/// Spacing for cubic Hermite samples: 1/24 of a circular orbit at perihelion distance.
fn sample_days(sky: &Sky, body: usize) -> f64 {
    let (a, e, _, _) = ellipse(sky, body, 0.0);
    let nearest = a * (1.0 - e);
    let step = std::f64::consts::TAU * (nearest * nearest * nearest / MU_SUN).sqrt() / DAY / 24.0;
    step.min(400.0) // follows the Sun's own 12-year wobble
}

/// `build` names this version of the solver, since pages keep trips.
pub fn catalog(build: &str) -> String {
    let mut w = Writer::new();
    let range = |w: &mut Writer, (low, high): (f64, f64)| {
        w.list([low, high], |w, x| {
            w.number(x);
        });
    };
    w.raw("{\"solver\":\"rattle\",\"build\":").text(build).raw(",\"limits\":{\"date\":");
    w.list([FIRST_DATE, LAST_DATE], |w, x| {
        w.text(x);
    });
    w.raw(",\"dv_km_s\":");
    range(&mut w, BUDGETS);
    w.raw(",\"accel_g\":");
    range(&mut w, ACCELERATIONS);
    w.raw(",\"ship\":{");
    for (key, limits) in ENGINE {
        w.text(key).raw(":");
        range(&mut w, limits);
        w.raw(",");
    }
    w.raw("\"start_g\":");
    range(&mut w, START);
    w.raw("},\"within_days\":");
    range(&mut w, DEADLINES);
    w.raw(",\"any_days\":").number(LONGEST_FAR / DAY);
    w.raw("},\"sun_min_au\":").number(SUN_MIN);
    w.raw(",\"sun_orbit_au\":").number(SUN_ORBIT).raw(",\"bodies\":");
    let mut order: Vec<&Facts> = BODIES.iter().collect();
    order.sort_by(|a, b| a.axis.total_cmp(&b.axis));
    w.list(order, |w, b| {
        let (first, rest) = b.name.split_at(1);
        w.raw("{\"id\":").text(b.name).raw(",\"name\":").text(&(first.to_ascii_uppercase() + rest));
        w.raw(",\"radius_km\":").number(b.radius / 1e3).raw(",\"group\":").text(b.group);
        w.raw(",\"major\":").flag(b.major);
        if let Some(o) = find(b.name).and_then(orbits) {
            let up = |r: f64| (r - b.radius) / 1e3;
            w.raw(",\"orbit_km\":{\"usual\":").number(up(o.usual).round()).raw(",\"range\":");
            range(w, (up(o.lowest).ceil(), up(o.highest).floor()));
            w.raw("},\"gm_km3_s2\":").number(o.mu / 1e9);
        }
        w.raw("}");
    });
    w.raw(",\"no_stop\":true,\"distant\":");
    w.list(&DISTANT, |w, d| {
        w.raw("{\"id\":").text(d.facts.name).raw(",\"name\":").text(d.title);
        w.raw(",\"radius_km\":").number((d.facts.radius / 1e3).round()).raw(",\"group\":").text(d.facts.group);
        w.raw(",\"au\":").number(d.facts.axis.round()).raw(",\"major\":false}");
    });
    w.raw("}");
    w.out
}

/// `{"name": {"mercury": ..., ...}}`, with each body's part written by `one`.
fn by_body(name: &str, mut one: impl FnMut(&mut Writer, usize)) -> String {
    let mut w = Writer::new();
    w.raw("{").text(name).raw(":{");
    for (body, facts) in BODIES.iter().enumerate() {
        w.raw(if body > 0 { "," } else { "" }).text(facts.name).raw(":");
        one(&mut w, body);
    }
    w.raw("}}");
    w.out
}

pub fn ellipses(sky: &Sky, date: Option<&str>) -> Result<String, String> {
    let t = parse_date(date)?;
    Ok(by_body("orbits", |w, body| {
        let (a, e, p, q) = ellipse(sky, body, t);
        let count = (240.0 / (1.0 - e)) as usize + 1; // long ellipses need more points
        w.list(linspace(0.0, std::f64::consts::TAU, count), |w, turn| {
            let r = (p * (turn.cos() - e) + q * ((1.0 - e * e).sqrt() * turn.sin())) * (a / AU);
            write_vector(w, ecliptic(r), 6);
        });
    }))
}

/// Position and velocity samples, spaced for cubic Hermite interpolation, from `from` days after the date.
pub fn ephemeris(sky: &Sky, date: Option<&str>, days: Option<&str>, from: Option<&str>) -> Result<String, String> {
    let days: f64 = days.and_then(|d| d.parse().ok()).ok_or("days must be a number")?;
    let from: f64 = from.map_or(Some(0.0), |d| d.parse().ok()).ok_or("from must be a number")?;
    if !(from >= 0.0 && from <= LONGEST_FAR / DAY) {
        return Err(format!("from must be 0 to {}", LONGEST_FAR / DAY));
    }
    let t = parse_date(date)? + from * DAY;
    if !(days > 0.0 && days <= MOST_DAYS) {
        return Err(format!("days must be above 0 and at most {MOST_DAYS}"));
    }
    let mut text = by_body("bodies", |w, body| {
        let steps = (days / sample_days(sky, body)).ceil().max(1.0) as usize;
        let samples: Vec<(Vec3, Vec3)> =
            linspace(0.0, days, steps + 1).into_iter().map(|x| sky.state(body, t + x * DAY)).collect();
        w.raw("{\"step\":").number(days / steps as f64).raw(",\"pos\":");
        w.list(&samples, |w, s| write_vector(w, ecliptic(s.0) / AU, 8));
        w.raw(",\"vel\":");
        w.list(&samples, |w, s| write_vector(w, ecliptic(s.1) / AU * DAY, 10));
        w.raw("}");
    });
    // a straight line needs no samples
    let mut w = Writer::new();
    w.raw(",\"distant\":{");
    for (i, distant) in DISTANT.iter().enumerate() {
        let (r, v) = sky.state(FAR + i, t);
        w.raw(if i > 0 { "," } else { "" }).text(distant.facts.name).raw(":{\"pos\":");
        write_vector(&mut w, ecliptic(r) / AU, 6);
        w.raw(",\"vel\":");
        write_vector(&mut w, ecliptic(v) / AU * DAY, 12);
        w.raw("}");
    }
    w.raw("}}");
    text.pop();
    Ok(text + &w.out)
}

// ---- trips ----

/// A point of a path: day, position and velocity in SI and ICRF.
type Point = (f64, Vec3, Vec3);

struct Event {
    kind: &'static str,
    body: Option<usize>,
    day: f64,
    /// m/s
    dv: f64,
    /// s
    burn: f64,
    /// m
    altitude: Option<f64>,
}

struct Trip {
    kind: &'static str,
    via: Vec<usize>,
    model: &'static str,
    by_acceleration: bool,
    ship_days: f64,
    events: Vec<Event>,
    path: Vec<Point>,
    /// One per segment of the path
    thrust: Vec<bool>,
    /// If the ship doesn't stop
    pass: Option<Pass>,
}

/// How a ship that doesn't stop arrives, m/s
#[derive(Clone, Copy)]
struct Pass {
    /// Relative to the destination, before its gravity counts
    speed: f64,
    /// On hitting its surface, if its mass is known
    impact: Option<f64>,
}

impl Trip {
    /// Notes how fast a trip that solves `task` arrives, if the ship doesn't stop.
    fn passing(mut self, sky: &Sky, task: &Task) -> Trip {
        if let (false, Some(&(day, _, v))) = (task.stops, self.path.last()) {
            let sun = task.destination > SUN && task.destination < FAR;
            let w = if sun { Vec3::ZERO } else { sky.state(task.destination, task.t0 + day * DAY).1 };
            self.pass = Some(Pass::new(v, w, if sun { None } else { orbits(task.destination).map(|o| o.mu / facts(task.destination).radius) }));
        }
        self
    }

    /// None if any number in it isn't finite.
    fn line(&self) -> Option<String> {
        let (first, last) = (self.path.first()?, self.path.last()?);
        let peak = self.path.iter().map(|p| p.2.norm()).fold(0.0, f64::max) / 1e3;
        let sun = self.path.iter().map(|p| p.1.norm()).fold(f64::INFINITY, f64::min) / AU;
        let angle = |a: Vec3, b: Vec3| a.cross(b).norm().atan2(a.dot(b));
        let turns = self.path.windows(2).map(|p| angle(p[0].1, p[1].1)).sum::<f64>() / std::f64::consts::TAU;
        let mut w = Writer::new();
        w.raw("{\"trip\":{\"kind\":").text(self.kind).raw(",\"via\":");
        w.list(&self.via, |w, &b| {
            w.text(facts(b).name);
        });
        w.raw(",\"model\":").text(self.model);
        w.raw(",\"limited_by\":").text(if self.by_acceleration { "acceleration" } else { "budget" });
        w.raw(",\"depart_day\":").number(first.0.max(0.0)).raw(",\"arrive_day\":").number(last.0);
        w.raw(",\"ship_days\":").number(self.ship_days);
        w.raw(",\"dv_used_km_s\":").number(self.events.iter().map(|e| e.dv / 1e3).sum());
        if let Some(Pass { speed, impact }) = self.pass {
            w.raw(",\"arrive_speed_km_s\":").number(speed / 1e3);
            if let Some(impact) = impact {
                w.raw(",\"impact_speed_km_s\":").number(impact / 1e3);
            }
        }
        w.raw(",\"peak_speed_km_s\":").number(peak).raw(",\"sun_min_au\":").number(sun);
        w.raw(",\"sun_turns\":").number(rounded(turns, 3));
        w.raw(",\"inside_sun_limit\":").flag(sun < 0.99 * SUN_MIN).raw(",\"events\":");
        w.list(&self.events, |w, e| {
            w.raw("{\"type\":").text(e.kind).raw(",\"body\":");
            match e.body {
                Some(b) => w.text(facts(b).name),
                None => w.raw("null"),
            };
            w.raw(",\"day\":").number(e.day).raw(",\"dv_km_s\":").number(e.dv / 1e3);
            w.raw(",\"burn_days\":").number(e.burn / DAY).raw(",\"altitude_km\":");
            match e.altitude {
                Some(a) => w.number(a / 1e3),
                None => w.raw("null"),
            };
            w.raw("}");
        });
        w.raw(",\"path\":{\"day\":");
        w.list(&self.path, |w, p| {
            w.number(rounded(p.0, 7));
        });
        w.raw(",\"pos\":");
        w.list(&self.path, |w, p| write_vector(w, ecliptic(p.1) / AU, 8));
        w.raw(",\"speed_km_s\":");
        w.list(&self.path, |w, p| {
            w.number(rounded(p.2.norm() / 1e3, 4));
        });
        w.raw(",\"thrust\":");
        w.list(&self.thrust, |w, &t| {
            w.flag(t);
        });
        w.raw("}}}\n");
        if w.valid { Some(w.out) } else { None }
    }
}

impl Pass {
    /// From the velocities of the ship and the body, and the body's pull: its GM over its radius.
    fn new(v: Vec3, w: Vec3, pull: Option<f64>) -> Pass {
        let c2 = C * C;
        // relative velocity with relativity
        let (apart, across) = (v - w, v.cross(w));
        let speed = (apart.dot(apart) - across.dot(across) / c2).max(0.0).sqrt() / (1.0 - v.dot(w) / c2);
        // kinetic energy for each unit of mass, as a share of c^2, grows by the pull
        let gamma = 1.0 / (1.0 - speed * speed / c2).sqrt();
        let kinetic = gamma * gamma * speed * speed / c2 / (gamma + 1.0);
        let impact = |pull: f64| {
            let k = kinetic + pull / c2;
            C * (k * (k + 2.0)).sqrt() / (k + 1.0)
        };
        Pass { speed, impact: pull.map(impact) }
    }
}

/// Solves a request, giving each trip to `emit` as a line of the reply when it is found.
/// Err says why the solver failed.  After `stop` is asked, the answer means nothing.
pub fn trips(sky: &Sky, query: &Query, stop: &Stop, emit: &mut dyn FnMut(String)) -> Result<(), String> {
    let mut failed = false;
    let (task, orbits) = (&query.task, query.orbits);
    if let Some(Least { within, flybys, patience, trim }) = query.least {
        least::plan(sky, task, within, query.may_wait, flybys, patience, trim, orbits, stop, &mut |task, found| {
            if stop.asked() {
                return;
            }
            let trip = match &found {
                Found::Direct(Direct { full, .. }) => full.as_ref().map(|full| {
                    let mut trip = full_thrust(sky, task, full);
                    let on = Search { orbits, ..search(sky, task, stop) };
                    let last = trip.events.len() - 1;
                    for (i, body) in [(0, task.origin), (last, task.destination)] {
                        trip.events[i].dv = on.end(body, trip.events[i].dv);
                    }
                    trip
                }),
                Found::Patched { route, plan } => patched(&Search { orbits, ..search(sky, task, stop) }, task, route, plan),
            };
            match trip.and_then(|t| t.passing(sky, task).line()) {
                Some(line) => emit(line),
                None => failed = true,
            }
        });
        return if failed { Err(NOT_NUMBERS.into()) } else { Ok(()) };
    }
    let moorings = orbits.map(|ends| Moorings::new(ends, task));
    let moorings = moorings.as_ref();
    let whole = task;
    let mut soonest = f64::INFINITY; // arrival of a spiral, s
    // That search only knows trips that stop, which also get there.  The others may find a sooner one that doesn't.
    let weak = |task: &Task| {
        let (one, spiral) = spiral::plan(sky, &Task { stops: true, ..*task }, query.may_wait, stop)?;
        Some((Task { stops: task.stops, ..one }, spiral))
    };
    let spiral = match moorings {
        None => weak(task).map(|(one, spiral)| (one, spiral, None)),
        Some(m) => m.fit(task, |one| {
            let (one, spiral) = weak(one)?;
            let phases: Vec<(bool, f64)> = spiral.phases.iter().map(|p| (p.burns, if p.burns { p.dv } else { 0.0 })).collect();
            let burns = Burns::new(&phases, spiral.arrival());
            Some(((one, spiral), burns))
        }).map(|(_, (one, spiral), ends)| (one, spiral, Some(ends))),
    };
    if let Some((one, spiral, ends)) = spiral {
        match moored(sky, whole, &one, spiral_trip(sky, &one, &spiral).passing(sky, &one), ends).line() {
            Some(line) => emit(line),
            None => failed = true,
        }
        // nothing else gets more out of an engine that never stops
        if spiral.limited && task.stops && !failed {
            return Ok(());
        }
        soonest = one.t0 - whole.t0 + spiral.arrival() + ends.map_or(0.0, |e| e[1].time);
    }
    let burning = burn_up(task.budget / C, task.accel, task.exhaust).0;
    let mut report = |task: &Task, found: Found, ends: Option<[End; 2]>| {
        let after = ends.map_or(0.0, |e| e[1].time) - whole.t0;
        let worth_it = soonest.is_infinite() || match &found {
            Found::Direct(Direct { full, .. }) => {
                full.as_ref().is_some_and(|f| task.t0 + f.delay + f.tof + after < 0.999 * soonest) // no estimates
            }
            // instant burns flatter a trip by up to its burn time
            Found::Patched { plan, .. } => plan.arrive() + after < soonest - burning.max(1e-3 * soonest),
        };
        if stop.asked() || !worth_it {
            return;
        }
        let trip = match &found {
            Found::Direct(Direct { full: Some(full), .. }) => Some(full_thrust(sky, task, full)),
            Found::Direct(Direct { seed, .. }) => Some(estimate(sky, task, seed)),
            Found::Patched { route, plan } => patched(&Search { moorings, ..search(sky, task, stop) }, task, route, plan),
        };
        match trip.and_then(|t| moored(sky, whole, task, t.passing(sky, task), ends).line()) {
            Some(line) => emit(line),
            None => failed = true,
        }
    };
    if task.origin == SUN || task.destination == SUN {
        sun::plan(sky, task, moorings, query.may_wait, stop, &mut report);
    } else {
        plan(sky, task, moorings, query.may_wait, true, soonest, stop, &mut report);
    }
    if failed { Err(NOT_NUMBERS.into()) } else { Ok(()) }
}

/// Adds the way out of the first orbit and into the last to a trip that solves `one`.
fn moored(sky: &Sky, task: &Task, one: &Task, mut trip: Trip, ends: Option<[End; 2]>) -> Trip {
    let Some(ends) = ends else { return trip };
    // days since the task's own date
    let later = (one.t0 - task.t0) / DAY;
    trip.path.iter_mut().for_each(|p| p.0 += later);
    trip.events.iter_mut().for_each(|e| e.day += later);
    let last = trip.events.len() - 1;
    if trip.thrust.iter().all(|&t| t) {
        // one long burn, half for each end
        let half = 0.5 * (trip.events[0].burn + trip.events[last].burn);
        (trip.events[0].burn, trip.events[last].burn) = (half, half);
    }
    for (i, end) in [(0, ends[0]), (last, ends[1])] {
        trip.events[i].dv = end.dv;
        // instant burns are already timed by all their delta-v
        if trip.model != "impulsive" {
            trip.events[i].burn += end.time - end.fall;
        }
    }
    trip.ship_days += (ends[0].time + ends[1].time) / DAY;
    // the ship keeps its body company, drawn at the body's place
    let mut stay = |body: usize, from: f64, time: f64, first: bool| {
        let count = (time / DAY / sample_days(sky, body).max(0.01)).ceil().clamp(1.0, 400.0) as usize;
        let points = linspace(from, from + time / DAY, count + 1).into_iter().map(|day| {
            let (r, v) = sky.state(body, task.t0 + day * DAY);
            (day, r, v)
        });
        if first {
            trip.path.splice(0..0, points.take(count));
            trip.thrust.splice(0..0, std::iter::repeat_n(ends[0].fall == 0.0, count));
        } else {
            trip.path.extend(points.skip(1));
            trip.thrust.extend(std::iter::repeat_n(ends[1].fall == 0.0, count));
        }
    };
    if ends[0].time > 1.0 {
        let from = trip.events[0].day - ends[0].time / DAY;
        stay(one.origin, from, ends[0].time, true);
        trip.events[0].day = from.max(0.0);
    }
    if ends[1].time > 1.0 {
        stay(one.destination, trip.events[last].day, ends[1].time, false);
        trip.events[last].day += ends[1].time / DAY;
    }
    trip
}

fn ends(task: &Task, days: (f64, f64), dv: (f64, f64), burn: (f64, f64)) -> Vec<Event> {
    vec![
        Event { kind: "depart", body: Some(task.origin), day: days.0, dv: dv.0, burn: burn.0, altitude: None },
        Event { kind: "arrive", body: Some(task.destination), day: days.1, dv: dv.1, burn: burn.1, altitude: None },
    ]
}

fn full_thrust(sky: &Sky, task: &Task, full: &Full) -> Trip {
    let gamma = |u: Vec3| (1.0 + u.dot(u) / (C * C)).sqrt();
    let (r0, v0) = sky.state(task.origin, task.t0 + full.delay);
    let mut path: Vec<Point> = vec![(full.delay / DAY, r0, v0)];
    let mut thrust = Vec::with_capacity(full.path.len());
    let mut before = (1.0 / (1.0 - v0.dot(v0) / (C * C)).sqrt(), 0.0);
    let mut start = full.delay;
    let mut rest = &full.path[..];
    let mut events: Vec<Event> = Vec::new();
    let mut burning = false;
    for &Phase { time: length, dv, burns: powered, steps } in &full.phases {
        if powered {
            // a burn may come in two parts
            match events.last_mut().filter(|_| burning) {
                Some(event) => {
                    event.dv += dv;
                    event.burn += length;
                }
                None => events.push(Event { kind: "burn", body: None, day: start / DAY, dv, burn: length, altitude: None }),
            }
        }
        burning = powered;
        // the path stores ship time; dt = gamma ds, then pin each phase to its exact length
        let (phase, after) = rest.split_at(steps.min(rest.len()));
        rest = after;
        let mut t = 0.0;
        let mut times = Vec::with_capacity(steps);
        for &(_, u, ship) in phase {
            let here = (gamma(u), ship);
            t += 0.5 * (here.0 + before.0) * (here.1 - before.1);
            times.push(t);
            before = here;
        }
        for (&(r, u, _), time) in phase.iter().zip(times) {
            path.push(((start + time * length / t) / DAY, r, u / gamma(u)));
            thrust.push(powered);
        }
        start += length;
    }
    if !task.stops {
        events.push(Event { kind: "arrive", body: None, day: start / DAY, dv: 0.0, burn: 0.0, altitude: None });
    }
    if let [first, .., last] = &mut events[..] {
        (first.kind, first.body) = ("depart", Some(task.origin));
        (last.kind, last.body, last.day) = ("arrive", Some(task.destination), start / DAY);
    }
    Trip {
        kind: if full.delay < 0.5 * DAY { "direct" } else { "window" },
        via: Vec::new(),
        model: "full-thrust",
        by_acceleration: full.accel_limited,
        ship_days: full.ship_time / DAY,
        events,
        path,
        thrust,
        pass: None,
    }
}

/// A trip with any number of burns.  The first and the last belong to the ends if they happen there.
fn spiral_trip(sky: &Sky, task: &Task, spiral: &Spiral) -> Trip {
    let start = spiral.delay;
    let (r0, v0) = sky.state(task.origin, task.t0 + start);
    let mut path: Vec<Point> = vec![(start / DAY, r0, v0)];
    path.extend(spiral.path.iter().map(|&(t, r, v)| ((start + t) / DAY, r, v)));
    let mut events = ends(task, (start / DAY, spiral.arrival() / DAY), (0.0, 0.0), (0.0, 0.0));
    let mut thrust = Vec::with_capacity(spiral.path.len());
    let mut now = start;
    for (i, phase) in spiral.phases.iter().enumerate() {
        thrust.resize(thrust.len() + phase.steps, phase.burns);
        let end = events.len() - 1;
        if phase.burns {
            if i == 0 {
                (events[0].dv, events[0].burn) = (phase.dv, phase.time);
            } else if i + 1 == spiral.phases.len() {
                (events[end].dv, events[end].burn) = (phase.dv, phase.time);
            } else {
                let burn = Event { kind: "burn", body: None, day: now / DAY, dv: phase.dv, burn: phase.time, altitude: None };
                events.insert(end, burn);
            }
        }
        now += phase.time;
    }
    Trip {
        kind: if start < 0.5 * DAY { "direct" } else { "window" },
        via: Vec::new(),
        model: "full-thrust",
        by_acceleration: spiral.limited,
        ship_days: (spiral.arrival() - start) / DAY,
        events,
        path,
        thrust,
        pass: None,
    }
}

/// The refinement failed: draw the fast model's coasting arc between its two kicks.
fn estimate(sky: &Sky, task: &Task, seed: &Seed) -> Trip {
    let (r0, v0) = sky.state(task.origin, task.t0);
    let (r1, v1) = sky.state(task.destination, task.t0 + seed.tof);
    let mut path = vec![(0.0, r0, v0)];
    path.extend(coast(seed.r1, seed.w1, seed.eff).into_iter().map(|(t, r, v)| ((seed.lag1 + t) / DAY, r, v)));
    path.push((seed.tof / DAY, r1, if task.stops { v1 } else { seed.w2 }));
    let last = path.len() - 2;
    Trip {
        kind: "direct",
        via: Vec::new(),
        model: "estimate",
        by_acceleration: seed.coast <= 0.0105 * seed.tof,
        ship_days: seed.tof / DAY,
        events: ends(task, (0.0, seed.tof / DAY), (seed.dv1, seed.dv2), (seed.b1, seed.b2)),
        thrust: (0..=last).map(|i| i == 0 || i == last && task.stops).collect(),
        path,
        pass: None,
    }
}

/// Flies an unpowered arc.  Times are in seconds.
fn coast(r: Vec3, v: Vec3, time: f64) -> Vec<Point> {
    let length = r.norm();
    let speed = (MU_SUN / length).sqrt();
    let unit = length / speed;
    let start = Flight::coasting(r / length, v / speed);
    let steps = coast_grid(start.r, start.u, time / unit, 160, 1.0);
    let mut out = vec![(0.0, r, v)];
    let (mut share, mut i) = (0.0, 0);
    let on = Setting { mu: 1.0, c: f64::INFINITY, lighter: 0.0, sun: Vec3::ZERO };
    start.fly(time / unit, &steps, 0.0, &on, |x| {
        share += steps[i];
        i += 1;
        out.push((share * time, x.r * length, x.u * speed));
    });
    out
}

fn search<'a>(sky: &'a Sky, task: &Task, stop: &'a Stop) -> Search<'a> {
    Search {
        sky, stop, budget: task.budget, accel: task.accel, earliest: task.t0, sun_min: task.sun_min, orbits: None, trim: f64::INFINITY,
        moorings: None, passes: task.passes(),
    }
}

/// Waiting, flyby and mid-course trips: coasting arcs joined by instant burns.
fn patched(on: &Search, task: &Task, route: &[usize], plan: &Plan) -> Option<Trip> {
    let mut parts: Vec<Part> = Vec::new();
    route_cost(on, route, plan, |p| parts.push(p));
    let (first, last) = (*parts.first()?, *parts.last()?);
    let day = |t: f64| (t - task.t0) / DAY;
    let mut path = vec![(day(first.t), first.place, first.speed)];
    let mut thrust = Vec::new();
    let mut events = Vec::new();
    let mut spent = 0.0; // delta-v, which makes later burns shorter
    for (i, part) in parts.iter().enumerate() {
        let kind = match part.body {
            _ if i == 0 => "depart",
            _ if i + 1 == parts.len() => "arrive",
            None => "burn",
            Some(_) => "flyby",
        };
        let (burn, _) = burn_up(part.dv / C, task.accel * (spent / task.exhaust).exp(), task.exhaust);
        spent += part.dv;
        events.push(Event {
            kind,
            body: part.body,
            day: day(part.t).max(0.0),
            dv: part.dv,
            burn,
            altitude: part.body.and_then(|b| part.periapsis.map(|p| p - facts(b).radius)),
        });
        if let Some(next) = parts.get(i + 1) {
            let time = next.t - part.t;
            let (v, _) = lambert_turns(part.place, next.place, time, MU_SUN, false, part.turns)?;
            // the jump in speed at a stop is a burn, except at a flyby, where it is gravity
            for (j, (t, r, v)) in coast(part.place, v, time).into_iter().enumerate() {
                path.push((day(part.t + t), r, v));
                thrust.push(j == 0 && kind != "flyby");
            }
        }
    }
    if task.stops {
        path.push((day(last.t), last.place, last.speed));
        thrust.push(true);
    }
    Some(Trip {
        kind: if route.len() > 2 { "flyby" } else if plan.burns.is_empty() { "window" } else { "midcourse" },
        via: route[1..route.len() - 1].to_vec(),
        model: "impulsive",
        by_acceleration: false,
        ship_days: day(last.t) - day(first.t),
        events,
        path,
        thrust,
        pass: None,
    })
}
