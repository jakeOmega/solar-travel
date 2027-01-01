//! Flybys of other moons on the way from a moon out of its planet's gravity.
//!
//! The moons go round in days, so on a trip of months or years they can be taken to be wherever they are needed.  What is
//! left is a matter of speeds alone.  A ship passes a moon at some speed relative to it, which the flyby keeps, and at some
//! angle to the moon's own motion, which the flyby changes.  The two give the orbit around the planet, and so the speed and angle at
//! any other moon that it crosses.  From every such pair a ship can get to, this finds the cheapest way to leave the
//! moon for each speed far away from the planet.  Coming in from far away is the same flown backward.
//!
//! Orbits of moons count as round and in one plane.  Each leg takes one turn around the planet, which leaves some time to
//! meet the next moon.  The only burns are one at the first moon and one at the last pass of the planet.
use crate::bodies::{orbits, BODIES, AU, DAY, MU_SUN};
use crate::moons::{Moon, MOONS};
use std::f64::consts::{PI, TAU};

/// Most flybys on the way
pub const MOST: usize = 8;
/// What a day is worth to a ship that can choose, m/s
const PATIENCE: f64 = 5.0;
/// Sizes of the grid: speeds and angles at a moon, and speeds far away
const SPEEDS: usize = 120;
const ANGLES: usize = 45;
const ROWS: usize = 60;
/// The fastest pass of a moon looked at, over the moon's own speed
const FASTEST: f64 = 1.5;

/// Moons passed on the way, in order, as indices in MOONS
#[derive(Clone, Copy, Default)]
pub struct Passes {
    list: [usize; MOST],
    count: usize,
}

impl Passes {
    pub fn list(&self) -> &[usize] {
        &self.list[..self.count]
    }

    /// From indices in MOONS
    pub fn of(moons: impl Iterator<Item = usize>) -> Passes {
        let mut out = Passes::default();
        for moon in moons.take(MOST) {
            out.list[out.count] = moon;
            out.count += 1;
        }
        out
    }

    pub fn reversed(mut self) -> Passes {
        self.list[..self.count].reverse();
        self
    }
}

/// The cheapest way to have some speed far from the planet
#[derive(Clone, Copy)]
pub struct Hop {
    /// Far away, m/s
    pub speed: f64,
    /// Both burns, m/s
    pub dv: f64,
    /// From the first burn to the last, s
    pub time: f64,
    pub passes: Passes,
}

/// A ship leaving a moon, after a flyby or the first burn
#[derive(Clone, Copy)]
struct Label {
    moon: usize,
    /// Relative to the moon, and the angle to the moon's motion
    speed: f64,
    angle: f64,
    dv: f64,
    time: f64,
    /// Where it came from
    last: Option<usize>,
}

impl Label {
    fn worth(&self) -> f64 {
        self.dv + PATIENCE * self.time / DAY
    }
}

/// An orbit around the planet: energy, angular momentum, and the time for one turn or to get away
pub struct Path {
    pub energy: f64,
    pub spin: f64,
    /// Nearest and farthest from the planet
    pub low: f64,
    pub high: f64,
    pub time: f64,
}

pub fn path(mu: f64, r: f64, speed: f64, angle: f64) -> Path {
    let round = (mu / r).sqrt();
    let (ahead, out) = (round + speed * angle.cos(), speed * angle.sin());
    let energy = 0.5 * (ahead * ahead + out * out) - mu / r;
    let spin = ahead * r;
    let e = (1.0 + 2.0 * energy * spin * spin / (mu * mu)).max(0.0).sqrt();
    let low = spin * spin / mu / (1.0 + e);
    let (high, time) = if energy < 0.0 {
        let axis = -0.5 * mu / energy;
        (axis * (1.0 + e), TAU * (axis * axis * axis / mu).sqrt())
    } else {
        (f64::INFINITY, 4.0 * r / round)
    };
    Path { energy, spin, low, high, time }
}

/// The cheapest ways out from a moon with at most 1, 2, 3... flybys of it and others, by rising speed.  The ship starts in
/// an orbit of this size around it, or with its motion if that is 0.  Empty if there are no flybys to make, or the engine is too weak.
pub fn ways(home: &Moon, radius: f64, accel: f64) -> Vec<Vec<Hop>> {
    let planet = &BODIES[home.planet];
    let (mu, Some(close)) = (home.pull(), orbits(home.planet)) else { return Vec::new() };
    let inside = 0.2 * planet.axis * AU * (mu / (3.0 * MU_SUN)).cbrt(); // beyond this the Sun pulls too hard
    let moons: Vec<(usize, &Moon)> = MOONS.iter().enumerate().filter(|(_, m)| m.planet == home.planet && m.flyable() && m.joins(home)).collect();
    let Some(start) = MOONS.iter().position(|m| m.name == home.name) else { return Vec::new() };
    if moons.iter().all(|(i, _)| *i == start) || home.speed() * 0.2 / accel > 0.05 * home.month() * DAY {
        return Vec::new();
    }
    let cells = moons.len() * SPEEDS * ANGLES;
    let cell = |k: usize, speed: f64, angle: f64| {
        let i = (speed / (FASTEST * moons[k].1.speed()) * SPEEDS as f64) as usize;
        let j = ((angle / PI * ANGLES as f64) as usize).min(ANGLES - 1);
        if i < SPEEDS { Some((k * SPEEDS + i) * ANGLES + j) } else { None }
    };
    let leave = |speed: f64| if radius > 0.0 { (speed * speed + 2.0 * home.mu / radius).sqrt() - (home.mu / radius).sqrt() } else { speed };
    let mut all: Vec<Label> = Vec::new();
    for i in 1..=60 {
        let speed = 0.9 * home.speed() * (i as f64 / 60.0);
        for j in 0..=ANGLES {
            all.push(Label { moon: start, speed, angle: PI * j as f64 / ANGLES as f64, dv: leave(speed), time: 0.0, last: None });
        }
    }
    let fastest = (2.0 * mu / close.usual).sqrt();
    let mut rows: Vec<Option<(f64, f64, f64, usize)>> = vec![None; ROWS]; // worth, dv, time and label
    let mut best = vec![f64::INFINITY; cells];
    let mut out = Vec::new();
    let mut from = 0..all.len();
    for count in 1..=MOST {
        let mut fresh: Vec<Option<Label>> = vec![None; cells];
        for index in from.clone() {
            let label = all[index];
            let way = path(mu, MOONS[label.moon].axis, label.speed, label.angle);
            if way.spin <= 0.0 || way.low < close.usual || (way.energy < 0.0 && way.high > inside) {
                continue;
            }
            for (k, &(next, moon)) in moons.iter().enumerate() {
                let r = moon.axis;
                let ahead = way.spin / r;
                let out2 = 2.0 * (way.energy + mu / r) - ahead * ahead;
                if out2 < 0.0 || r < way.low {
                    continue;
                }
                let more = ahead - moon.speed();
                let speed = (out2 + more * more).sqrt().max(1.0);
                let angle = (more / speed).clamp(-1.0, 1.0).acos();
                let turn = 2.0 * (1.0 / (1.0 + moon.lowest() * speed * speed / moon.mu)).asin();
                // back at the same moon takes a whole number of turns of both
                let time = label.time + if next == label.moon { way.time + moon.month() * DAY } else { way.time };
                let steps = (turn / (PI / ANGLES as f64)).ceil().max(1.0) as i32;
                for step in -steps..=steps {
                    let angle = angle + turn * step as f64 / steps as f64;
                    if !(0.0..=PI).contains(&angle) {
                        continue;
                    }
                    let after = Label { moon: next, speed, angle, dv: label.dv, time, last: Some(index) };
                    let Some(at) = cell(k, speed, angle) else { continue };
                    if after.worth() < best[at] - 0.1 {
                        best[at] = after.worth();
                        fresh[at] = Some(after);
                    }
                }
            }
        }
        from = all.len()..all.len();
        for label in fresh.into_iter().flatten() {
            let index = all.len();
            all.push(label);
            let way = path(mu, MOONS[label.moon].axis, label.speed, label.angle);
            if way.spin <= 0.0 || way.low < close.usual || (way.energy < 0.0 && way.high > inside) {
                continue;
            }
            let deep = (2.0 * (way.energy + mu / way.low)).sqrt();
            let most = accel * way.low / deep; // what fits in while the ship is that near
            for (i, row) in rows.iter_mut().enumerate() {
                let speed = far(fastest, i);
                let burn = ((speed * speed + 2.0 * mu / way.low).sqrt() - deep).max(0.0);
                if burn > most {
                    break;
                }
                let (dv, time) = (label.dv + burn, label.time + way.time);
                let worth = dv + PATIENCE * time / DAY;
                if row.is_none_or(|r| worth < r.0) {
                    *row = Some((worth, dv, time, index));
                }
            }
        }
        from.end = all.len();
        if [1, 2, 3, 5, MOST].contains(&count) {
            let mut table: Vec<Hop> = Vec::new();
            for (i, row) in rows.iter().enumerate().rev() {
                let Some((_, dv, time, index)) = *row else { continue };
                let hop = Hop { speed: far(fastest, i), dv, time, passes: passed(&all, index) };
                // a way to a higher speed also does for a lower one
                table.push(match table.last() {
                    Some(above) if above.dv <= dv => Hop { speed: hop.speed, ..*above },
                    _ => hop,
                });
            }
            table.reverse();
            if !table.is_empty() {
                out.push(table);
            }
        }
    }
    out
}

fn far(fastest: f64, row: usize) -> f64 {
    fastest * (row as f64 / (ROWS - 1) as f64).powf(1.5)
}

/// The moons passed up to a label, without the one it started at
fn passed(all: &[Label], mut index: usize) -> Passes {
    let mut out = Passes::default();
    while let Some(last) = all[index].last {
        if out.count < MOST {
            out.list[out.count] = all[index].moon;
            out.count += 1;
        }
        index = last;
    }
    out.reversed()
}
