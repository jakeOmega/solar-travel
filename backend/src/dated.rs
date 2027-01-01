//! Fits a trip to where the moons at its ends, and those that it passes, really are.
//!
//! The searches for trips from or to a moon take it that the moon is at the best place on its orbit, and that others are where
//! a flyby needs them: see moor.rs and hops.rs.  Once the best such trips are known, meet.rs finds ways out or in with the moons
//! where they are, for the direction and about the date that the trip leaves or reaches the planet with.  Then the trip is
//! solved again with the dates and the delta-v of those, and so on until both fit.
//!
//! A moon's orbit may be tilted far from the direction that the trip needs, which a ship with little delta-v pays a lot for.  So
//! a trip of instant burns also moves its dates and burns to where that costs less: see `Slant`.
use crate::assist::{price, route_cost, Plan, Search, Slant};
use crate::bodies::{orbits, Sky, DAY};
use crate::hops::Passes;
use crate::meet::{Ask, Found as Met};
use crate::moons::{World, MOONS};
use crate::moor::{Berth, Burns, End, Known, Moorings, Nest};
use crate::plan::{direct, Found};
use crate::polish::{cheapen, polish, settle};
use crate::stop::Stop;
use crate::thrust::Task;
use crate::vector::Vec3;

/// Longest time the flybys at one end may take, s
const LONGEST: f64 = 250.0 * DAY;
/// What a day is worth where it costs the trip nothing, m/s
const IDLE: f64 = 1.0;

/// What a day too early for the ship costs, m/s per s
const EARLY: f64 = 1000.0 / DAY;

/// How fast the slope of what a moon takes changes with the direction, at first, 1/(m/s)
const BEND: f64 = 1.0 / 6000.0;

/// A trip on real dates
pub struct Dated {
    /// With the time at its start that flybys leave
    pub task: Task,
    pub found: Found,
    pub ends: [End; 2],
    pub stays: [Option<Stay>; 2],
    pub moorings: Moorings,
    /// Delta-v in all, m/s, and when the ship gets there
    all: f64,
    arrive: f64,
}

impl Dated {
    fn cost(&self, least: bool) -> f64 {
        if least { self.all } else { self.arrive }
    }
}

/// The flybys at one end
pub struct Stay {
    /// Indices in MOONS, and dates
    pub passes: Vec<(usize, f64)>,
    /// Date, place and velocity relative to the planet
    pub path: Vec<(f64, Vec3, Vec3)>,
    /// When the ship leaves or reaches its moon
    pub home: f64,
    /// The ship's speed relative to the moon before its gravity counts, m/s
    pub speed: f64,
}

/// What `meet` was asked at one end, and what it found
struct Tour {
    world: World,
    home: usize,
    radius: f64,
    accel: f64,
    back: bool,
    zero: f64,
    life: f64,
    span: (f64, f64),
    flybys: bool,
    free: bool,
    aim: f64,
    length: f64,
    off: (f64, f64),
    /// Real velocity far away
    far: Vec3,
    met: Option<Met>,
}

/// What counts when looking for a way from or to a moon
struct Rules {
    /// The earliest the ship can leave, and the latest it can arrive
    start: f64,
    due: f64,
    /// Whether it could just as well leave the moon sooner
    waits: bool,
    /// Whether it may stay for more than one turn of the moon
    may_wait: bool,
    /// Whether to look for flybys of other moons
    flybys: bool,
    /// It gets to the moon at any speed
    free: bool,
    /// What time is worth, and what it costs to have to be there sooner, m/s per s
    pay: f64,
    early: f64,
    /// How many times more than that it costs to be off the date that suits the rest of the trip
    strict: f64,
}

impl Tour {
    /// `edge`: when the trip leaves or reaches the planet.
    fn new(end: &Berth, nest: &Nest, accel: f64, back: bool, far: Vec3, edge: f64, rules: Rules) -> Option<Tour> {
        let Rules { start, due, waits, may_wait, flybys, free, pay, early, strict } = rules;
        let moon = &MOONS[nest.id];
        let world = World::new(end.body, orbits(end.body)?.usual, edge, &[moon]);
        let home = world.moons.iter().position(|m| m.name == moon.name)?;
        let idle = IDLE / DAY;
        // `zero`, `life`, `aim`, and the worth of time
        let (zero, life, aim, length, off) = if back {
            // that clock runs backward, so what is late there is too early for the ship
            let zero = (edge + LONGEST).min(due.max(edge));
            (zero, LONGEST, zero - edge, pay, (pay, (4.0 * pay).max(early)))
        } else if waits {
            let zero = start.max(edge - LONGEST);
            (zero, edge - zero, edge - zero, idle, (0.5 * pay, pay))
        } else {
            let month = moon.month() * DAY;
            (start, if may_wait { (30.0 * DAY).max(1.1 * month) } else { month }, 0.0, 0.1 * pay, (0.0, pay))
        };
        let month = moon.month() * DAY;
        let span = if aim > 0.0 { ((aim - 1.2 * month).max(0.0), aim + 0.7 * month) } else { (0.0, life) };
        let off = (strict * off.0, strict * off.1);
        let (time, speed) = (world.time, world.speed());
        let rate = speed / time;
        Some(Tour {
            home, radius: nest.radius * world.length, accel: accel * rate, back, zero: zero * time, life: life * time,
            span: (span.0 * time, span.1 * time), flybys, free, aim: aim * time,
            length: length * rate, off: (off.0 * rate, off.1 * rate), far, met: None, world,
        })
    }

    fn ask<'a>(&'a self, stop: &'a Stop) -> Ask<'a> {
        let Tour { home, radius, accel, back, zero, life, span, flybys, free, aim, length, off, far, .. } = *self;
        Ask { world: &self.world, home, radius, accel, far: self.world.inside(far) * self.world.speed(), back, zero, life, span, flybys, free, aim, length, off, stop }
    }

    fn search(mut self, stop: &Stop) -> Option<Tour> {
        self.met = self.ask(stop).search();
        self.met.is_some().then_some(self)
    }

    /// The same flybys at about the same time, for a trip that has changed a little
    fn again(&mut self, far: Vec3, stop: &Stop) -> Option<()> {
        self.far = far;
        let met = self.met.take()?;
        self.aim = (met.planet - self.zero).abs();
        let firm = 200.0 / DAY * self.world.speed() / self.world.time;
        self.off = (firm.max(self.off.0), firm.max(self.off.1));
        self.met = self.ask(stop).again(&met).or_else(|| self.ask(stop).search());
        self.met.as_ref().map(|_| ())
    }

    fn known(&self) -> Option<Known> {
        let (met, w) = (self.met.as_ref()?, &self.world);
        Some(Known {
            speed: self.far.norm(), dv: met.dv / w.speed(), slope: met.slope, time: if self.back { met.home - met.planet } else { met.planet - met.home } / w.time,
            passes: {
                let passes = Passes::of(met.passes.iter().map(|p| self.moon(p.0)));
                // an end lists them from its moon outward
                if self.back { passes.reversed() } else { passes }
            },
        })
    }

    /// How the delta-v depends on the direction
    fn slant(&self, bend: f64, stop: &Stop) -> Option<Slant> {
        let met = self.met.as_ref()?;
        let pull = self.world.real(Vec3::ZERO, self.ask(stop).lean(met)).1 * self.world.speed();
        (!self.free && pull.norm() < 20.0).then(|| Slant { far: self.far, pull: pull - self.far * (met.slope / self.far.norm()), bend: bend * pull.norm().max(1.0) })
    }

    fn moon(&self, inside: usize) -> usize {
        MOONS.iter().position(|m| m.name == self.world.moons[inside].name).unwrap_or(0)
    }

    /// Date of the pass of the planet, and of being at the moon
    fn dates(&self) -> Option<(f64, f64)> {
        self.met.as_ref().map(|m| (m.planet / self.world.time, m.home / self.world.time))
    }

    fn stay(&self) -> Option<Stay> {
        let met = self.met.as_ref()?;
        let time = self.world.time;
        let home = met.home / time;
        let ship = if self.back { met.path.last() } else { met.path.first() }?;
        Some(Stay {
            home,
            speed: (self.world.real(ship.1, ship.2).1 - self.world.moons[self.home].state(home / DAY).1).norm(),
            passes: met.passes.iter().map(|&(m, t)| (self.moon(m), t / time)).collect(),
            path: met.path.iter().map(|&(t, r, v)| {
                let (r, v) = self.world.real(r, v);
                (t / time, r, v)
            }).collect(),
        })
    }
}

/// What the ends of a trip look like from beyond the planets there
struct Edges {
    leave: f64,
    arrive: f64,
    /// Velocities relative to the planets
    far: [Vec3; 2],
    /// Delta-v away from both, m/s
    between: f64,
}

fn edges(sky: &Sky, on: &Search, task: &Task, found: &Found) -> Option<Edges> {
    match found {
        Found::Direct(direct) => {
            let full = direct.full.as_ref()?;
            let burns = Burns::of(direct);
            let (leave, arrive) = (task.t0 + full.delay, task.t0 + full.delay + full.tof);
            let first: usize = full.phases.iter().take_while(|p| p.burns).map(|p| p.steps).sum();
            let last: usize = full.phases.iter().rev().take_while(|p| p.burns).map(|p| p.steps).sum();
            let count = full.path.len();
            // without a coast, halfway
            let (first, last) = if first >= count { (count / 2, count / 2) } else { (first, last) };
            let out = full.path.get(first.checked_sub(1)?)?.1 - sky.state(task.origin, leave).1;
            let into = full.path.get(count.checked_sub(last + 1)?)?.1 - sky.state(task.destination, arrive).1;
            let into = if task.stops { into * (burns.last / into.norm().max(1e-9)) } else { full.path.last()?.1 - sky.state(task.destination, arrive).1 };
            Some(Edges { leave, arrive, far: [out * (burns.first / out.norm()), into], between: burns.all - burns.first - burns.last })
        }
        Found::Patched { route, plan } => {
            let mut changes: Vec<(Vec3, Vec3)> = Vec::new();
            price(on, route, plan, |_, a, b, _| {
                changes.push((a, b));
                0.0
            });
            let mut costs = Vec::new();
            route_cost(on, route, plan, |part| costs.push(part.dv));
            let (first, last) = (changes.first()?, changes.last()?);
            let between = costs.get(1..costs.len() - 1)?.iter().sum();
            Some(Edges { leave: plan.dates[0], arrive: plan.arrive(), far: [first.1 - first.0, last.0 - last.1], between })
        }
    }
}

/// What all searches here have in common
struct About<'a> {
    sky: &'a Sky,
    whole: &'a Task,
    one: &'a Task,
    stop: &'a Stop,
}

impl<'a> About<'a> {
    fn search(&self, moorings: &'a Moorings, pins: [Option<f64>; 2], earliest: f64) -> Search<'a> {
        let About { sky, whole, one, stop } = *self;
        Search {
            sky, stop, budget: whole.budget, accel: whole.accel, earliest, sun_min: one.sun_min, orbits: None, detours: None, trim: f64::INFINITY,
            moorings: Some(moorings), passes: whole.passes(), pins, slants: [None; 2],
        }
    }
}

/// Whether a trip goes by where the moon at one of its ends is.  An engine so weak that it takes many turns of the moon to get
/// away can start from anywhere on its orbit.
pub fn counts(berth: &Berth, accel: f64) -> bool {
    berth.moon.is_some_and(|nest| {
        let moon = &MOONS[nest.id];
        0.2 * moon.speed() / accel < 0.05 * moon.month() * DAY
    })
}

/// The trip from and to moons where they really are, with flybys of others if `ends` has some.  `least`: the time within which
/// it should use the least delta-v, if that is the aim.  If there is none in reach, this gives what such flybys took on about
/// these dates, for another try.
pub fn fit(
    sky: &Sky, whole: &Task, moorings: &Moorings, berths: &[Berth; 2], one: &Task, found: &Found, ends: [End; 2], least: Option<f64>, may_wait: bool, stop: &Stop,
) -> Result<Dated, [Option<Known>; 2]> {
    let mut known = [None; 2];
    // how much a day off the best date costs differs a lot, above all with flybys of planets
    let strict: &[f64] = if matches!(found, Found::Patched { .. }) { &[1.0, 12.0] } else { &[1.0] };
    strict.iter().filter_map(|&strict| {
        let dated = fitted(sky, whole, moorings, berths, one, found, ends, least, may_wait, strict, stop, &mut known)?;
        Some(dated)
    }).min_by(|a, b| a.cost(least.is_some()).total_cmp(&b.cost(least.is_some()))).ok_or(known)
}

fn fitted(
    sky: &Sky, whole: &Task, moorings: &Moorings, berths: &[Berth; 2], one: &Task, first: &Found, ends: [End; 2], least: Option<f64>, may_wait: bool, strict: f64, stop: &Stop,
    last: &mut [Option<Known>; 2],
) -> Option<Dated> {
    let about = About { sky, whole, one, stop };
    let mut now = edges(sky, &about.search(moorings, [None; 2], one.t0), one, first)?;
    let worth = if least.is_some() { 5.0 * IDLE / DAY } else { whole.budget / (now.arrive - now.leave) };
    if least.is_some() && matches!(first, Found::Direct(_)) {
        return None; // those don't come with a budget to fit
    }
    let waits = now.leave - whole.t0 - ends[0].time > 5.0 * DAY;
    let want = [0, 1].map(|i| counts(&berths[i], moorings.accel(i)));
    // `sure`: whether that date is from a trip that knows what its ends take
    let tour = |i: usize, now: &Edges, sure: bool| {
        let nest = berths[i].moon.filter(|_| want[i])?;
        let edge = [now.leave, now.arrive][i];
        let rules = Rules {
            start: whole.t0, due: whole.t0 + least.unwrap_or(f64::INFINITY), waits, may_wait, flybys: !ends[i].passes.list().is_empty(),
            free: i == 1 && !whole.stops, pay: worth, early: if least.is_none() && sure { EARLY } else { 0.0 }, strict,
        };
        Tour::new(&berths[i], &nest, moorings.accel(i), i == 1, now.far[i], edge, rules)?.search(stop)
    };
    let mut tours = [tour(0, &now, false), tour(1, &now, false)];
    let mut found: Option<Found> = None;
    // First the rest of the trip moves to where it suits the moons at the ends better.
    let mut bend = BEND;
    if let (Found::Patched { route, plan }, false) = (first, ends.iter().any(|e| !e.passes.list().is_empty())) {
        // less is better: the delta-v, or the arrival with what being over the budget would cost
        let worth_of = |now: &Edges, dv: f64| if least.is_some() { dv } else { now.arrive + (dv - whole.budget).max(0.0) / worth };
        let total = |now: &Edges, tours: &[Option<Tour>; 2], ends: &[End; 2]| {
            let dv = |i: usize| if want[i] { tours[i].as_ref().and_then(|t| t.known()).map_or(f64::INFINITY, |k| k.dv) } else { ends[i].dv };
            now.between + dv(0) + dv(1)
        };
        let mut plan = plan.clone();
        let mut score = worth_of(&now, total(&now, &tours, &ends));
        for _ in 0..5 {
            if stop.asked() || (0..2).any(|i| want[i] && tours[i].is_none()) {
                break;
            }
            let known = [0, 1].map(|i| tours[i].as_ref().and_then(|t| t.known()));
            let real = moorings.with(known);
            let slants = [0, 1].map(|i| tours[i].as_ref().and_then(|t| t.slant(bend, stop)));
            let on = Search { slants, ..about.search(&real, [None; 2], whole.t0 + real.longest_start()) };
            let next = match least {
                Some(within) => Some(cheapen(&on, route, &plan, whole.t0 + within - known[1].map_or(0.0, |k| k.time), true).1),
                None => polish(&on, route, &plan, plan.dates[0] + 1.5 * (plan.arrive() - plan.dates[0])),
            };
            let Some(next) = next else { break };
            let took = real.of_plan(&on, route, &next);
            let there = Found::Patched { route: route.clone(), plan: next.clone() };
            let Some(then) = edges(sky, &about.search(&real, [None; 2], one.t0), one, &there) else { break };
            let fresh = [tour(0, &then, false), tour(1, &then, false)];
            let better = worth_of(&then, total(&then, &fresh, &took));
            let gain = score - better;
            if gain > 0.0 {
                (now, tours, plan, found, score) = (then, fresh, next, Some(there), better);
            } else {
                bend *= 5.0;
            }
            if gain.abs() < if least.is_some() { 10.0 } else { 0.05 * DAY } {
                break;
            }
        }
    }
    let mut aim = whole.budget;
    let mut searched = 0;
    // with what the far end really takes, the ship may get there earlier than the date that its moons were first looked up for
    let mut open = false;
    let mut best: Option<Dated> = None;
    for _ in 0..10 {
        if stop.asked() || (0..2).any(|i| want[i] && tours[i].is_none()) {
            break;
        }
        let known = [0, 1].map(|i| tours[i].as_ref().and_then(|t| t.known()));
        *last = known;
        let dates = [0, 1].map(|i| tours[i].as_ref().and_then(|t| t.dates()));
        let real = moorings.with(known);
        // leaving as late as before if nothing says otherwise
        let start = dates[0].map_or((now.leave - ends[0].time).max(whole.t0), |d| d.1);
        let mut pins = dates.map(|d| d.map(|d| d.0));
        if open {
            pins[1] = None;
        }
        let solved = (|| Some(match found.as_ref().unwrap_or(first) {
            Found::Direct(_) => {
                let solve = |budget: f64| real.fit(&Task { t0: start, budget, sun_min: one.sun_min, origin: one.origin, destination: one.destination, ..*whole }, |one| {
                    let found = direct(sky, one, false, stop)?;
                    let burns = Burns::of(&found);
                    Some((found, burns))
                });
                let arrives = |t: &Task, d: &crate::thrust::Direct| d.full.as_ref().map(|f| t.t0 + f.delay + f.tof);
                let mut got = solve(aim)?;
                if let Some(due) = pins[1] {
                    // with less delta-v the ship comes later, to be there on time
                    let (mut budget, mut slope) = (aim, None);
                    for _ in 0..5 {
                        let here = arrives(&got.0, &got.1)?;
                        if (here - due).abs() < 0.02 * DAY || (here > due && budget >= aim) {
                            break;
                        }
                        let fall = slope.unwrap_or((here - got.0.t0) / budget);
                        let next = (budget - (due - here) / fall).clamp(0.5 * budget, aim);
                        let more = solve(next)?;
                        let there = arrives(&more.0, &more.1)?;
                        let steep = (there - here) / (budget - next);
                        slope = (steep.is_finite() && steep > 0.0).then_some(steep);
                        (budget, got) = (next, more);
                    }
                }
                let (task, trip, ends) = got;
                (task, Found::Direct(trip), ends)
            }
            Found::Patched { route, plan } => {
                let mut begin = plan.clone();
                let last = begin.dates.len() - 1;
                begin.dates[0] = pins[0].unwrap_or(begin.dates[0]);
                begin.dates[last] = pins[1].unwrap_or(begin.dates[last]);
                let earliest = pins[0].unwrap_or(whole.t0 + real.longest_start());
                let mut plan: Option<Plan> = None;
                let slants = [0, 1].map(|i| tours[i].as_ref().filter(|_| least.is_some()).and_then(|t| t.slant(bend, stop)));
                if pins[1].is_some() || least.is_some() {
                    let on = Search { budget: aim, slants, ..about.search(&real, pins, earliest) };
                    let latest = least.map_or(f64::INFINITY, |within| whole.t0 + within - known[1].map_or(0.0, |k| k.time));
                    let (cost, cheap) = settle(&on, route, &begin, latest, false);
                    plan = (least.is_some() || cost < 1.002 * aim).then_some(cheap);
                }
                let plan = match plan {
                    Some(plan) => plan,
                    None => {
                        pins[1] = None; // too dear by then
                        let on = Search { budget: aim, slants, ..about.search(&real, pins, earliest) };
                        polish(&on, route, &begin, begin.dates[0] + 1.5 * (begin.arrive() - begin.dates[0]))?
                    }
                };
                let on = about.search(&real, pins, earliest);
                let ends = real.of_plan(&on, route, &plan);
                let task = Task { origin: one.origin, destination: one.destination, sun_min: one.sun_min, ..*whole };
                (task, Found::Patched { route: route.clone(), plan }, ends)
            }
        }))();
        let Some((task, next, took)) = solved else { break };
        now = edges(sky, &about.search(&real, [None; 2], task.t0), &task, &next)?;
        if open {
            open = false;
            tours[1] = tour(1, &now, true);
            found = Some(next);
            continue;
        }
        // the moons at the far end have to fit the date the ship can be there
        if let Some((due, _)) = dates[1] {
            if (now.arrive - due).abs() > 0.05 * DAY {
                searched += 1;
                if searched > 4 {
                    break;
                }
                tours[1] = tour(1, &now, true);
                found = Some(next);
                continue;
            }
        }
        let mut off: f64 = 0.0;
        let mut total = now.between + took[0].dv + took[1].dv;
        for i in 0..2 {
            let Some(tour) = tours[i].as_mut() else { continue };
            let before = tour.dates()?.0;
            if tour.again(now.far[i], stop).is_none() {
                return best;
            }
            let dv = tour.known()?.dv;
            total += dv - took[i].dv;
            off = off.max((tour.dates()?.0 - before).abs());
        }
        let done = least.is_some() || total < 1.002 * whole.budget;
        if done && off < 0.1 * DAY {
            let known = [0, 1].map(|i| tours[i].as_ref().and_then(|t| t.known()));
            let ends = [0, 1].map(|i| known[i].map_or(took[i], |k| End { dv: k.dv, time: k.time, fall: k.time, passes: k.passes }));
            let stays = [0, 1].map(|i| tours[i].as_ref().and_then(|t| t.stay()));
            let dated = Dated {
                task, found: next.clone(), ends, stays, moorings: moorings.with(known), all: total, arrive: now.arrive + ends[1].time,
            };
            let gain = best.as_ref().map_or(f64::INFINITY, |b| b.cost(least.is_some()) - dated.cost(least.is_some()));
            if gain <= 0.0 {
                break;
            }
            best = Some(dated);
            if least.is_some() && gain > 20.0 {
                // each round knows better how the delta-v depends on the direction
                found = Some(next);
                continue;
            }
            if least.is_some() || tours[1].is_none() || total > 0.98 * whole.budget || searched > 3 {
                break;
            }
            searched += 1;
            (open, aim) = (true, whole.budget);
        }
        found = Some(next);
        if !done {
            aim *= (whole.budget / total).powf(0.7);
        }
    }
    best
}
