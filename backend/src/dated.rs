//! Fits a trip to the real dates of the moons that it passes.
//!
//! The searches for trips from or to a moon take it that other moons are where a flyby needs them: see hops.rs.  Once the
//! best such trip is known, meet.rs finds flybys with the moons where they are, for the direction and about the date that this
//! trip leaves or reaches the planet with.  Then the trip is solved again with the dates and the delta-v of those, and so on
//! until both fit.
use crate::assist::{price, route_cost, Plan, Search};
use crate::bodies::{orbits, Sky, DAY};
use crate::hops::Passes;
use crate::meet::{Ask, Found as Met};
use crate::moons::{World, MOONS};
use crate::moor::{Berth, Burns, End, Known, Moorings, Nest};
use crate::plan::{direct, Found};
use crate::polish::{polish, settle};
use crate::stop::Stop;
use crate::thrust::Task;
use crate::vector::Vec3;

/// Longest time the flybys at one end may take, s
const LONGEST: f64 = 250.0 * DAY;
/// What a day is worth where it costs the trip nothing, m/s
const IDLE: f64 = 1.0;

/// A trip on real dates
pub struct Dated {
    /// With the time at its start that flybys leave
    pub task: Task,
    pub found: Found,
    pub ends: [End; 2],
    /// Speeds far from the planets at both ends, m/s
    pub far: [f64; 2],
    pub stays: [Option<Stay>; 2],
    pub moorings: Moorings,
}

/// The flybys at one end
pub struct Stay {
    /// Indices in MOONS, and dates
    pub passes: Vec<(usize, f64)>,
    /// Date, place and velocity relative to the planet
    pub path: Vec<(f64, Vec3, Vec3)>,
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
    aim: f64,
    length: f64,
    off: (f64, f64),
    /// Real velocity far away
    far: Vec3,
    met: Option<Met>,
}

impl Tour {
    /// `start`: the earliest the ship can leave.  `edge`: when the trip leaves or reaches the planet, and `waits` whether
    /// it could just as well leave the moon sooner.  `pay`: what time is worth, m/s per s.
    fn new(end: &Berth, nest: &Nest, accel: f64, back: bool, far: Vec3, start: f64, edge: f64, waits: bool, pay: f64) -> Option<Tour> {
        let moon = &MOONS[nest.id];
        let world = World::new(end.body, orbits(end.body)?.usual, edge, &[moon]);
        let home = world.moons.iter().position(|m| m.name == moon.name)?;
        let idle = IDLE / DAY;
        // `zero`, `life`, `aim`, and the worth of time
        let (zero, life, aim, length, off) = if back {
            // that clock runs backward, so what is late there is too early for the ship
            (edge + LONGEST, LONGEST, LONGEST, pay, (pay, 4.0 * pay))
        } else if waits {
            let zero = start.max(edge - LONGEST);
            (zero, edge - zero, edge - zero, idle, (0.5 * pay, pay))
        } else {
            (start, 30.0 * DAY, 0.0, 0.1 * pay, (0.0, pay))
        };
        let (time, speed) = (world.time, world.speed());
        let rate = speed / time;
        Some(Tour {
            home, radius: nest.radius * world.length, accel: accel * rate, back, zero: zero * time, life: life * time, aim: aim * time,
            length: length * rate, off: (off.0 * rate, off.1 * rate), far, met: None, world,
        })
    }

    fn ask<'a>(&'a self, stop: &'a Stop) -> Ask<'a> {
        let Tour { home, radius, accel, back, zero, life, aim, length, off, far, .. } = *self;
        Ask { world: &self.world, home, radius, accel, far: self.world.inside(far) * self.world.speed(), back, zero, life, aim, length, off, stop }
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
        self.off = (firm, firm);
        self.met = self.ask(stop).again(&met);
        self.met.as_ref().map(|_| ())
    }

    fn known(&self) -> Option<Known> {
        let (met, w) = (self.met.as_ref()?, &self.world);
        Some(Known {
            speed: self.far.norm(), dv: met.dv / w.speed(), slope: met.slope, time: (met.home - met.planet).abs() / w.time,
            passes: {
                let passes = Passes::of(met.passes.iter().map(|p| self.moon(p.0)));
                // an end lists them from its moon outward
                if self.back { passes.reversed() } else { passes }
            },
        })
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
        Some(Stay {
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
            Some(Edges { leave, arrive, far: [out * (burns.first / out.norm()), into * (burns.last / into.norm().max(1e-9))], between: burns.all - burns.first - burns.last })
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
            moorings: Some(moorings), passes: whole.passes(), pins,
        }
    }
}

/// The trip with its flybys of moons on real dates.  `least`: the time within which it should use the least delta-v, if that
/// is the aim.  If there is none in reach, this gives what such flybys took on about these dates, for another try.
pub fn fit(sky: &Sky, whole: &Task, moorings: &Moorings, berths: &[Berth; 2], one: &Task, found: Found, ends: [End; 2], least: Option<f64>, stop: &Stop) -> Result<Dated, [Option<Known>; 2]> {
    let mut known = [None; 2];
    fitted(sky, whole, moorings, berths, one, found, ends, least, stop, &mut known).ok_or(known)
}

fn fitted(
    sky: &Sky, whole: &Task, moorings: &Moorings, berths: &[Berth; 2], one: &Task, found: Found, ends: [End; 2], least: Option<f64>, stop: &Stop,
    last: &mut [Option<Known>; 2],
) -> Option<Dated> {
    let about = About { sky, whole, one, stop };
    let mut now = edges(sky, &about.search(moorings, [None; 2], one.t0), one, &found)?;
    let worth = if least.is_some() { 5.0 * IDLE / DAY } else { whole.budget / (now.arrive - now.leave) };
    let waits = now.leave - whole.t0 - ends[0].time > 5.0 * DAY;
    let tour = |i: usize, now: &Edges| {
        let nest = berths[i].moon.filter(|_| !ends[i].passes.list().is_empty())?;
        let edge = [now.leave, now.arrive][i];
        Tour::new(&berths[i], &nest, moorings.accel(i), i == 1, now.far[i], whole.t0, edge, waits, worth)?.search(stop)
    };
    let mut tours = [tour(0, &now), tour(1, &now)];
    let want = [0, 1].map(|i| !ends[i].passes.list().is_empty());
    let mut found = found;
    let mut aim = whole.budget;
    let mut searched = 0;
    for _ in 0..8 {
        if stop.asked() || (0..2).any(|i| want[i] && tours[i].is_none()) {
            return None;
        }
        let known = [0, 1].map(|i| tours[i].as_ref().and_then(|t| t.known()));
        *last = known;
        let dates = [0, 1].map(|i| tours[i].as_ref().and_then(|t| t.dates()));
        let real = moorings.with(known);
        // leaving as late as before if nothing says otherwise
        let start = dates[0].map_or((now.leave - ends[0].time).max(whole.t0), |d| d.1);
        let mut pins = dates.map(|d| d.map(|d| d.0));
        let (task, next, took) = match &found {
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
                if pins[1].is_some() || least.is_some() {
                    let on = Search { budget: aim, ..about.search(&real, pins, earliest) };
                    let latest = least.map_or(f64::INFINITY, |within| whole.t0 + within - known[1].map_or(0.0, |k| k.time));
                    let (cost, cheap) = settle(&on, route, &begin, latest, false);
                    plan = (least.is_some() || cost < 1.002 * aim).then_some(cheap);
                }
                let plan = match plan {
                    Some(plan) => plan,
                    None => {
                        pins[1] = None; // too dear by then
                        let on = Search { budget: aim, ..about.search(&real, pins, earliest) };
                        polish(&on, route, &begin, begin.dates[0] + 1.5 * (begin.arrive() - begin.dates[0]))?
                    }
                };
                let on = about.search(&real, pins, earliest);
                let ends = real.of_plan(&on, route, &plan);
                let task = Task { origin: one.origin, destination: one.destination, sun_min: one.sun_min, ..*whole };
                (task, Found::Patched { route: route.clone(), plan }, ends)
            }
        };
        now = edges(sky, &about.search(&real, [None; 2], task.t0), &task, &next)?;
        found = next;
        // the moons at the far end have to fit the date the ship can be there
        if let Some((due, _)) = dates[1] {
            if now.arrive > due + 0.05 * DAY {
                searched += 1;
                if searched > 3 {
                    return None;
                }
                tours[1] = tour(1, &now);
                continue;
            }
        }
        let mut off: f64 = 0.0;
        let mut total = now.between + took[0].dv + took[1].dv;
        for i in 0..2 {
            let Some(tour) = tours[i].as_mut() else { continue };
            let before = tour.dates()?.0;
            tour.again(now.far[i], stop)?;
            let dv = tour.known()?.dv;
            total += dv - took[i].dv;
            off = off.max((tour.dates()?.0 - before).abs());
        }
        let done = least.is_some() || total < 1.002 * whole.budget;
        if done && off < 0.1 * DAY {
            let known = [0, 1].map(|i| tours[i].as_ref().and_then(|t| t.known()));
            let ends = [0, 1].map(|i| known[i].map_or(took[i], |k| End { dv: k.dv, time: k.time, fall: k.time, passes: k.passes }));
            let stays = [0, 1].map(|i| tours[i].as_ref().and_then(|t| t.stay()));
            return Some(Dated { task, found, ends, far: now.far.map(|v| v.norm()), stays, moorings: moorings.with(known) });
        }
        if !done {
            aim *= (whole.budget / total).powf(0.7);
        }
    }
    None
}
