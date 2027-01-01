//! Trips that start and end in orbit around their bodies, for the search for the earliest arrival.
//!
//! The solvers fly from one body's motion to the other's, outside their gravity.  This adds what comes before and after:
//! the burn out of an orbit, and the one into an orbit, which is the same flown backward.  A ship burns along its path
//! until it has the speed it needs far away.  A strong engine does that in one short burn, deep in the body's gravity.
//! A weak one winds its way out over many turns and gains nothing from being low.  Both follow from the same sums, done
//! once for each engine and orbit: along a single burn, the speed left over far away grows with the delta-v spent.
//!
//! A strong ship in a high orbit may instead drop down first, to burn close to the body.  From a moon, it may also pass
//! other moons on the way: see hops.rs.
use crate::assist::{route_cost, Plan, Search};
use crate::bodies::{Orbits, Sky};
use crate::hops::{self, Hop, Passes};
use crate::moons::{Moon, MOONS};
use crate::thrust::{burn_up, Direct, Task};

/// Where a ship is at one end of a trip, next to the body that the search knows
#[derive(Clone, Copy, Debug)]
pub struct Berth {
    pub body: usize,
    /// Size of its orbit around that body, m.  0 if it only matches the body's motion, far outside its gravity.
    pub radius: f64,
    /// Set if it is at a moon of that body, whose orbit the radius is then
    pub moon: Option<Nest>,
}

/// A place at a moon
#[derive(Clone, Copy, Debug)]
pub struct Nest {
    /// Index in MOONS
    pub id: usize,
    /// GM of the moon, m^3/s^2
    pub mu: f64,
    /// Size of the orbit around it, m.  0 if the ship only matches its motion.
    pub radius: f64,
}

impl Berth {
    /// At a moon, seen from beyond its planet.  `radius`: of an orbit around the moon, or 0
    pub fn moon(moon: &Moon, radius: f64) -> Berth {
        let id = MOONS.iter().position(|m| m.name == moon.name).unwrap_or(0);
        Berth { body: moon.planet, radius: moon.axis, moon: Some(Nest { id, mu: moon.mu, radius }) }
    }

    /// Whether the ship starts or ends deep in the body's gravity
    pub fn deep(&self) -> bool {
        self.radius > 0.0
    }
}

/// A way out of an orbit
#[derive(Clone)]
struct Way {
    /// Speed far away, and the delta-v for it, m/s, both rising
    table: Vec<(f64, f64)>,
    /// Time to fall toward the body first, s
    fall: f64,
    /// For a way past other moons, one for each row of the table
    hops: Vec<Hop>,
    /// It is flown on dates already known, so that its time is all there is.
    dated: bool,
}

/// Follows a burn along the path from a circular orbit, or from the lowest point of a fall, in units where the body's
/// pull, the distance and the speed of a circular orbit there are 1.  `speed`: at the start.
fn burn_out(accel: f64, speed: f64) -> Vec<(f64, f64)> {
    /// Below this share of the body's pull, orbits stay round.
    const GENTLE: f64 = 1e-3;
    let (mut r, mut out, mut round, mut spent) = (1.0, 0.0, speed, 0.0);
    if accel < GENTLE && speed == 1.0 {
        r = (GENTLE / accel).sqrt();
        round = 1.0 / r.sqrt();
        spent = 1.0 - round;
        out = 2.0 * accel * r * r.sqrt();
    }
    // rates of distance, and of speed outward and around
    let rate = |r: f64, out: f64, round: f64| {
        let size = (out * out + round * round).sqrt();
        (out, round * round / r - 1.0 / (r * r) + accel * out / size, accel * round / size - out * round / r)
    };
    let mut table = Vec::new();
    for _ in 0..200_000 {
        let speed2 = out * out + round * round;
        let left = speed2 - 2.0 / r;
        if left >= 0.0 {
            table.push((if table.is_empty() { 0.0 } else { left.sqrt() }, spent));
            if 2.0 / r < 1e-3 * speed2 {
                break;
            }
        }
        let speed = speed2.sqrt();
        let step = 0.04 * (r / speed).min(speed / accel).min(r * r.sqrt());
        let a = rate(r, out, round);
        let b = rate(r + 0.5 * step * a.0, out + 0.5 * step * a.1, round + 0.5 * step * a.2);
        let c = rate(r + 0.5 * step * b.0, out + 0.5 * step * b.1, round + 0.5 * step * b.2);
        let d = rate(r + step * c.0, out + step * c.1, round + step * c.2);
        r += step / 6.0 * (a.0 + 2.0 * (b.0 + c.0) + d.0);
        out += step / 6.0 * (a.1 + 2.0 * (b.1 + c.1) + d.1);
        round += step / 6.0 * (a.2 + 2.0 * (b.2 + c.2) + d.2);
        spent += step * accel;
    }
    table
}

impl Way {
    /// Straight out of a circular orbit
    fn straight(mu: f64, radius: f64, accel: f64) -> Way {
        let speed = (mu / radius).sqrt();
        let table = burn_out(accel * radius * radius / mu, 1.0);
        Way { table: table.into_iter().map(|(v, dv)| (v * speed, dv * speed)).collect(), fall: 0.0, hops: Vec::new(), dated: false }
    }

    /// Down to `low` first, if the engine is strong enough to brake for that in a small part of the fall.
    /// It comes with the delta-v to brake.
    fn dive(mu: f64, radius: f64, low: f64, accel: f64) -> Option<(Way, f64)> {
        let axis = 0.5 * (radius + low);
        let fall = std::f64::consts::PI * (axis * axis * axis / mu).sqrt();
        let slow = (mu * low / (radius * axis)).sqrt();
        let brake = (mu / radius).sqrt() - slow;
        if !(low < 0.99 * radius && brake / accel < 0.05 * fall) {
            return None;
        }
        let speed = (mu / low).sqrt();
        let table = burn_out(accel * low * low / mu, slow * radius / low / speed);
        Some((Way { table: table.into_iter().map(|(v, dv)| (v * speed, brake + dv * speed)).collect(), fall, hops: Vec::new(), dated: false }, brake))
    }

    /// The same from an orbit around a moon.  Each speed up to now relative to the moon is now what the ship has once
    /// it is out of the moon's gravity.  `first`: how much of that comes in the first burn, if not all
    fn from_moon(mut self, moon: &Way, first: Option<f64>) -> Way {
        for (_, dv) in self.table.iter_mut() {
            let near = first.unwrap_or(*dv);
            *dv += moon.cost(near) - near;
        }
        self
    }

    /// Past other moons
    fn hopping(hops: Vec<Hop>) -> Way {
        Way { table: hops.iter().map(|h| (h.speed, h.dv)).collect(), fall: 0.0, hops, dated: false }
    }

    /// Past other moons on known dates, for about this speed far away
    fn dated(&Known { speed, dv, slope, time, passes }: &Known) -> Way {
        let hop = |share: f64| Hop { speed: speed * (1.0 + share), dv: dv + slope * share * speed, time, passes };
        Way { dated: true, ..Way::hopping(vec![hop(-0.3), hop(0.3)]) }
    }

    /// The time without a burn on the way to some speed, s, and the moons passed
    fn coast(&self, speed: f64) -> (f64, Passes) {
        let at = self.table.partition_point(|p| p.0 < speed);
        self.hops.get(at).or(self.hops.last()).map_or((self.fall, Passes::default()), |hop| (hop.time, hop.passes))
    }

    fn cost(&self, speed: f64) -> f64 {
        let at = self.table.partition_point(|p| p.0 < speed);
        match (at.checked_sub(1).and_then(|i| self.table.get(i)), self.table.get(at)) {
            (Some(a), Some(b)) => a.1 + (b.1 - a.1) * (speed - a.0) / (b.0 - a.0).max(1e-9),
            (None, Some(b)) => b.1,
            // far out, speed grows as fast as delta-v
            (Some(a), None) => a.1 + speed - a.0,
            (None, None) => speed,
        }
    }

    fn speed(&self, cost: f64) -> f64 {
        let at = self.table.partition_point(|p| p.1 < cost);
        match (at.checked_sub(1).and_then(|i| self.table.get(i)), self.table.get(at)) {
            (Some(a), Some(b)) => a.0 + (b.0 - a.0) * (cost - a.1) / (b.1 - a.1).max(1e-9),
            (None, Some(_)) => 0.0,
            (Some(a), None) => a.0 + cost - a.1,
            (None, None) => cost.max(0.0),
        }
    }
}

/// The orbit at one end of a trip
#[derive(Clone)]
pub struct Mooring {
    body: usize,
    /// Acceleration there
    accel: f64,
    exhaust: f64,
    /// Light speed
    c: f64,
    /// Straight out, then by diving if that is possible, then past other moons.  Empty if there is nothing to orbit.
    ways: Vec<Way>,
    /// The ship arrives here at any speed, and doesn't stay.
    passed: bool,
}

impl Mooring {
    fn new(sky: &Sky, Berth { body, radius, moon }: Berth, accel: f64, task: &Task) -> Mooring {
        let mut ways = Vec::new();
        if let (true, Some(Orbits { mu, usual, .. })) = (radius > 0.0, sky.orbits(body)) {
            let out = moon.filter(|m| m.radius > 0.0).map(|m| Way::straight(m.mu, m.radius, accel));
            let straight = Way::straight(mu, radius, accel);
            ways.push(match &out {
                Some(out) => straight.from_moon(out, None),
                None => straight,
            });
            ways.extend(Way::dive(mu, radius, usual, accel).map(|(way, brake)| match &out {
                Some(out) => way.from_moon(out, Some(brake)),
                None => way,
            }));
            if let Some(nest) = moon {
                ways.extend(hops::ways(&MOONS[nest.id], nest.radius, accel).into_iter().map(Way::hopping));
            }
        }
        Mooring { body, accel, exhaust: task.exhaust, c: task.c, ways, passed: false }
    }

    /// Without the ways that take too long for what they save, on a trip of about this length and budget.  With less
    /// delta-v a trip takes longer by about the same share.
    fn quick(&self, length: f64, budget: f64) -> Mooring {
        let plain = self.ways.first();
        let speed = plain.map_or(0.0, |way| way.speed(0.5 * budget));
        let cost = plain.map_or(0.0, |way| way.cost(speed));
        let worth = |way: &Way| {
            let time = way.coast(speed).0;
            if way.hops.is_empty() { time <= 0.02 * length } else { time < (cost - way.cost(speed)) / budget * length }
        };
        // if the straight way is too dear, any other will do
        let keep = |way: &&Way| way.dated || (cost > 0.9 * budget && !way.hops.is_empty()) || worth(way);
        Mooring { ways: self.ways.iter().filter(keep).cloned().collect(), ..self.clone() }
    }

    /// The way to start from: straight out, or the cheapest past other moons if the budget doesn't allow that
    fn first_way(&self, budget: f64) -> usize {
        let costs = self.ways.iter().enumerate().filter(|(_, way)| !way.hops.is_empty()).map(|(i, way)| (i, way.cost(1.0)));
        match self.ways.first() {
            Some(way) if way.cost(1.0) > 0.9 * budget => costs.min_by(|a, b| a.1.total_cmp(&b.1)).map_or(0, |c| c.0),
            _ => 0,
        }
    }

    fn cheapest(&self, speed: f64) -> Option<&Way> {
        self.ways.iter().min_by(|a, b| a.cost(speed).total_cmp(&b.cost(speed)))
    }

    pub fn deep(&self) -> bool {
        !self.ways.is_empty()
    }

    /// Delta-v to leave at `speed`, or to stop from it
    pub fn cost(&self, speed: f64) -> f64 {
        if self.passed {
            return 0.0;
        }
        self.cheapest(speed).map_or(speed, |way| way.cost(speed))
    }

    /// The highest speed for this cost, or 0
    pub fn speed(&self, cost: f64) -> f64 {
        self.ways.iter().map(|way| way.speed(cost)).max_by(f64::total_cmp).unwrap_or(cost.max(0.0))
    }

    /// How much longer it takes than the same change of speed away from the body
    fn time(&self, way: &Way, speed: f64) -> f64 {
        let burn = |dv: f64| burn_up(dv / self.c, self.accel, self.exhaust, self.c).0;
        way.coast(speed).0 + if way.dated { 0.0 } else { (burn(way.cost(speed)) - burn(speed)).max(0.0) }
    }

    fn end(&self, way: Option<usize>, speed: f64) -> End {
        if self.passed {
            return End { dv: speed, ..End::default() };
        }
        let way = match way {
            Some(i) => self.ways.get(i).or(self.ways.first()),
            None => self.cheapest(speed),
        };
        way.map_or(End { dv: speed, ..End::default() }, |way| {
            let (fall, passes) = way.coast(speed);
            End { dv: way.cost(speed), time: self.time(way, speed), fall, passes }
        })
    }
}

/// What one end of a trip takes
#[derive(Clone, Copy, Default)]
pub struct End {
    /// All its delta-v, m/s
    pub dv: f64,
    /// Time before the trip the solver knows, or after it, s
    pub time: f64,
    /// The part of that without a burn
    pub fall: f64,
    /// Moons passed in it, from the moon outward
    pub passes: Passes,
}

/// A way past other moons whose dates are known
#[derive(Clone, Copy)]
pub struct Known {
    /// Far away, m/s
    pub speed: f64,
    pub dv: f64,
    /// How much more a little more speed costs
    pub slope: f64,
    pub time: f64,
    pub passes: Passes,
}

/// The orbits at both ends
pub struct Moorings([Mooring; 2]);

impl Moorings {
    pub fn new(sky: &Sky, ends: [Berth; 2], task: &Task) -> Moorings {
        let first = Mooring::new(sky, ends[0], task.accel, task);
        if !task.stops {
            let last = Mooring { body: ends[1].body, accel: task.accel, exhaust: task.exhaust, c: task.c, ways: Vec::new(), passed: true };
            return Moorings([first, last]);
        }
        // The ship is lighter at the end.  This takes it that the last burn is half over.
        let least = Mooring::new(sky, ends[1], task.accel, task).cost(0.0);
        let light = ((task.budget - 0.5 * least).max(0.0) / task.exhaust).min(600.0).exp();
        Moorings([first, Mooring::new(sky, ends[1], task.accel * light, task)])
    }

    /// The same for trips that take about `length` with instant burns.  Falling from a high orbit around a light body can
    /// take years, so only falls that are short next to the trip are worth their time.
    pub fn for_length(&self, length: f64, budget: f64) -> Moorings {
        Moorings([0, 1].map(|i| self.0[i].quick(length, budget)))
    }

    /// Without flybys of moons, or with just these at the ends that have some
    pub fn with(&self, known: [Option<Known>; 2]) -> Moorings {
        Moorings([0, 1].map(|i| {
            let m = &self.0[i];
            let ways = match &known[i] {
                Some(known) => vec![Way::dated(known)],
                None => m.ways.iter().filter(|way| way.hops.is_empty()).cloned().collect(),
            };
            Mooring { ways, ..m.clone() }
        }))
    }

    /// Acceleration at one end
    pub fn accel(&self, end: usize) -> f64 {
        self.0[end].accel
    }

    /// The delta-v at an end without flybys of moons
    pub fn plain(&self, end: usize, speed: f64) -> f64 {
        self.0[end].ways.iter().filter(|way| way.hops.is_empty()).map(|way| way.cost(speed)).fold(f64::INFINITY, f64::min)
    }

    pub fn at(&self, body: usize) -> Option<&Mooring> {
        self.0.iter().find(|m| m.body == body)
    }

    /// The longest it may take to get away in `route_cost`'s way
    pub fn longest_start(&self) -> f64 {
        let m = &self.0[0];
        m.ways.iter().map(|way| m.time(way, 0.0)).fold(0.0, f64::max)
    }

    /// The task left for a solver that knows nothing of orbits, if `share` of its delta-v goes into the first burn.
    fn rest(&self, task: &Task, ways: [Option<usize>; 2], share: f64) -> Option<Task> {
        let [a, b] = &self.0;
        let ends = |budget: f64| (a.end(ways[0], share * budget), b.end(ways[1], (1.0 - share) * budget));
        let total = |budget: f64| {
            let (first, last) = ends(budget);
            first.dv + last.dv
        };
        if total(1.0) > task.budget {
            return None;
        }
        let (mut low, mut high) = (1.0, 2.0 * task.budget);
        while total(high) < task.budget && high < 100.0 * task.budget {
            high *= 2.0;
        }
        for _ in 0..50 {
            let middle = 0.5 * (low + high);
            if total(middle) > task.budget { high = middle } else { low = middle }
        }
        let first = ends(low).0;
        let spent = (first.dv - share * low).max(0.0);
        Some(Task { t0: task.t0 + first.time, budget: low, accel: task.accel * (spent / task.exhaust).min(600.0).exp(), ..*task })
    }

    fn first_ways(&self, task: &Task) -> [Option<usize>; 2] {
        [0, 1].map(|i| Some(self.0[i].first_way(task.budget)))
    }

    /// Roughly the same
    pub fn rough(&self, task: &Task) -> Option<Task> {
        self.rest(task, self.first_ways(task), if task.stops { 0.5 } else { 1.0 })
    }

    /// Solves a trip so that it and its orbits fit the budget together.  `solve` returns a trip with the delta-v of its
    /// first and last burns, all it uses, and its length.
    pub fn fit<T>(&self, task: &Task, mut solve: impl FnMut(&Task) -> Option<(T, Burns)>) -> Option<(Task, T, [End; 2])> {
        let straight = self.first_ways(task);
        let mut best: Option<(f64, (Task, T, [End; 2]))> = None;
        let mut ways = straight;
        for turn in 0..2 {
            let mut share = if task.stops { 0.5 } else { 1.0 };
            let mut aim = task.budget;
            let mut fitted = None;
            for step in 0..5 {
                let Some(one) = self.rest(&Task { budget: aim, ..*task }, ways, share) else { break };
                let Some((trip, burns)) = solve(&one) else { break };
                let ends = [self.0[0].end(ways[0], burns.first), self.0[1].end(ways[1], burns.last)];
                let total = burns.all - burns.first - burns.last + ends[0].dv + ends[1].dv;
                let idle = burns.all < 0.99 * one.budget; // the engine is the limit
                if task.stops {
                    share = (burns.first / (burns.first + burns.last).max(1e-9)).clamp(0.01, 0.99);
                }
                let fits = total <= 1.001 * task.budget && (idle || total >= 0.997 * task.budget);
                // at first it is mostly the share that is off
                if step > 0 && (total > task.budget || !idle) {
                    aim *= task.budget / total;
                }
                if total < 1.01 * task.budget {
                    fitted = Some((one, trip, ends, burns, idle));
                }
                if fits {
                    break;
                }
            }
            let Some((one, trip, ends, burns, idle)) = fitted else { break };
            let length = one.t0 - task.t0 + burns.arrive + ends[1].time;
            // Would another way save more time than it takes?  With less delta-v a trip takes longer by about the same share.
            for (i, speed) in [burns.first, burns.last].into_iter().enumerate() {
                let m = &self.0[i];
                if !idle {
                    let worth = |way: &Way| way.cost(speed) / task.budget * burns.arrive + way.coast(speed).0;
                    let all = m.ways.iter().map(worth).enumerate();
                    ways[i] = Some(all.min_by(|a, b| a.1.total_cmp(&b.1)).map_or(0, |w| w.0));
                }
            }
            if best.as_ref().is_none_or(|b| length < b.0) {
                best = Some((length, (one, trip, ends)));
            }
            if turn == 0 && ways == straight {
                break;
            }
        }
        best.map(|b| b.1)
    }

    /// What the ends take of a trip with instant burns
    pub fn of_plan(&self, on: &Search, route: &[usize], plan: &Plan) -> [End; 2] {
        let mut costs = Vec::new();
        route_cost(on, route, plan, |part| costs.push(part.dv));
        let end = |m: &Mooring, cost: Option<&f64>| m.end(None, m.speed(cost.copied().unwrap_or(0.0)));
        [end(&self.0[0], costs.first()), end(&self.0[1], costs.last())]
    }
}

/// The cheapest ways past other moons at the ends of a trip, for a search that has all the time in the world
pub struct Detours([(usize, Option<Way>); 2]);

impl Detours {
    /// None if there are none
    pub fn new(ends: [Berth; 2], task: &Task) -> Option<Detours> {
        let way = |end: Berth, stays: bool| {
            let nest = end.moon.filter(|_| stays)?;
            hops::ways(&MOONS[nest.id], nest.radius, task.accel).pop().map(Way::hopping)
        };
        let both = [(ends[0].body, way(ends[0], true)), (ends[1].body, way(ends[1], task.stops))];
        both.iter().any(|b| b.1.is_some()).then_some(Detours(both))
    }

    fn at(&self, body: usize) -> Option<&Way> {
        self.0.iter().find(|end| end.0 == body).and_then(|end| end.1.as_ref())
    }

    pub fn cost(&self, body: usize, speed: f64) -> f64 {
        self.at(body).map_or(f64::INFINITY, |way| way.cost(speed))
    }

    pub fn speed(&self, body: usize, cost: f64) -> f64 {
        self.at(body).map_or(0.0, |way| way.speed(cost))
    }

    /// The most time they take at each end, s
    pub fn longest(&self) -> [f64; 2] {
        [0, 1].map(|i| self.0[i].1.iter().flat_map(|way| &way.hops).map(|hop| hop.time).fold(0.0, f64::max))
    }

    /// What an end takes that costs `dv` and has this speed far away
    pub fn end(&self, body: usize, speed: f64, dv: f64) -> End {
        match self.at(body) {
            Some(way) if way.cost(speed) < 1.0001 * dv => {
                let (fall, passes) = way.coast(speed);
                End { dv, time: fall, fall, passes }
            }
            _ => End { dv, ..End::default() },
        }
    }
}

/// The delta-v of a trip's burns, m/s, and its arrival after its task's date, s
pub struct Burns {
    pub first: f64,
    pub last: f64,
    pub all: f64,
    pub arrive: f64,
}

impl Burns {
    /// From phases in order: whether each burns, and its delta-v.  A burn may come in parts.
    pub fn new(phases: &[(bool, f64)], arrive: f64) -> Burns {
        let sum = |list: &mut dyn Iterator<Item = &(bool, f64)>| list.take_while(|p| p.0).map(|p| p.1).sum::<f64>();
        let (first, last) = (sum(&mut phases.iter()), sum(&mut phases.iter().rev()));
        let all = phases.iter().map(|p| p.1).sum::<f64>();
        // without a coast it is one burn, half for each end
        if phases.iter().all(|p| p.0) { Burns { first: 0.5 * all, last: 0.5 * all, all, arrive } } else { Burns { first, last, all, arrive } }
    }

    pub fn of(direct: &Direct) -> Burns {
        match &direct.full {
            Some(full) => {
                let phases: Vec<(bool, f64)> = full.phases.iter().map(|p| (p.burns, if p.burns { p.dv } else { 0.0 })).collect();
                Burns::new(&phases, full.delay + full.tof)
            }
            None => Burns { first: direct.seed.dv1, last: direct.seed.dv2, all: direct.seed.dv1 + direct.seed.dv2, arrive: direct.seed.tof },
        }
    }
}
